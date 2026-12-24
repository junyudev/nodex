import { join } from "node:path";
import type { AgentRuntimeOperations } from "@nodex/agent-runtime/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

type Providers = AgentRuntimeOperations["providers.read"]["output"];

const Snapshot = Schema.Struct({
  version: Schema.Literal(1),
  identity: Schema.String,
  providers: Schema.Array(Schema.Unknown),
});
/**
 * Keep model choices across restarts without turning a transient failure, or an update that ends
 * with its process, into a saved fact.
 */
const cacheableProviders = (providers: Providers): Providers =>
  providers.map(({ updateState: _updateState, ...provider }) => {
    if (!provider.issue) return provider;
    const { issue: _issue, message: _message, usageLimits: _usage, ...catalog } = provider;
    return {
      ...catalog,
      checkPending: true,
      installed: false,
      version: null,
      status: "warning",
      auth: { status: "unknown" },
    };
  });

const decodeSnapshot = Schema.decodeUnknownEffect(Schema.fromJsonString(Snapshot));

interface Stored {
  readonly identity: string;
  readonly encoded: string;
  readonly providers: Providers;
}

/**
 * The provider catalog a live execution process last served. Model pickers, launch defaults and
 * provider checks read it while the process is stopped, so showing a chat never starts execution
 * just to list models. A running process always answers live, and an explicit refresh always
 * reaches the process. The snapshot is valid only for the identity it was recorded under: the
 * engine build that encoded its rows and the provider declaration it describes.
 */
export const make = Effect.fn("AgentRuntimeProviderCatalog.make")(function* (options: {
  readonly home: string;
  /** Changes whenever the engine build or the declared providers change. */
  readonly identity: Effect.Effect<string, unknown>;
  /** True while an execution process can answer with live provider state. */
  readonly running: Effect.Effect<boolean, unknown>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = join(options.home, "provider-catalog.json");
  const writes = yield* Semaphore.make(1);
  const memory = yield* Ref.make<Stored | null>(null);
  const served = yield* PubSub.sliding<Providers>(1);
  const invalidations = yield* PubSub.sliding<void>(1);
  const stored = Effect.gen(function* () {
    const kept = yield* Ref.get(memory);
    if (kept) return kept;
    const encoded = yield* fs.readFileString(path);
    const snapshot = yield* decodeSnapshot(encoded);
    // The identity binds the engine build that encoded these rows.
    const loaded = {
      identity: snapshot.identity,
      encoded,
      providers: cacheableProviders(snapshot.providers as Providers),
    };
    yield* Ref.set(memory, loaded);
    return loaded;
  });
  /** The kept catalog when it still describes the current declaration, running or not. */
  const saved = Effect.gen(function* () {
    const identity = yield* options.identity;
    const snapshot = yield* stored;
    return snapshot.identity === identity ? snapshot.providers : null;
  }).pipe(Effect.catchCause(() => Effect.succeed(null)));
  return {
    /** The catalog to serve without starting execution, or null when only a live read will do. */
    lastKnown: Effect.gen(function* () {
      if (yield* options.running) return null;
      return yield* saved;
    }).pipe(Effect.catchCause(() => Effect.succeed(null))),
    /** The kept catalog even while a process runs, for observers that must not reach it. */
    saved,
    invalidate: PubSub.publish(invalidations, undefined).pipe(Effect.asVoid),
    invalidations: Stream.fromPubSub(invalidations),
    /** Every whole catalog a live process serves, as it is served. */
    served: Stream.fromPubSub(served),
    /** Keeps what a live process just served for the next stopped read. */
    record: (providers: Providers) =>
      writes
        .withPermits(1)(
          Effect.gen(function* () {
            yield* PubSub.publish(served, providers);
            const identity = yield* options.identity;
            const cacheable = cacheableProviders(providers);
            const encoded = JSON.stringify({ version: 1, identity, providers: cacheable });
            if ((yield* Ref.get(memory))?.encoded === encoded) return;
            const temporary = `${path}.tmp`;
            yield* fs.makeDirectory(options.home, { recursive: true });
            yield* fs.writeFileString(temporary, encoded, { mode: 0o600 });
            yield* fs.rename(temporary, path);
            yield* Ref.set(memory, { identity, encoded, providers: cacheable });
          }),
        )
        .pipe(
          Effect.catchCause(() =>
            Effect.logWarning("The provider catalog could not be kept for the next launch"),
          ),
        ),
  };
});

/**
 * Keeps the models an Agent offers in step with its account's plan, which decides them. The kept
 * catalog names the plan it was read under, so a plan bought since then, even while Nodex was
 * closed, reads it again. An answer that still describes the old plan is asked for again, less
 * and less often; after that the regular checks and the next launch take over.
 */
export const followAccountPlan = <E>(options: {
  readonly instanceId: string;
  /** The plan the account has now, or null while nothing names it. */
  readonly plans: Stream.Stream<string | null>;
  readonly kept: Effect.Effect<Providers | null>;
  /** Asks the Agent which models its account offers, and keeps the answer. */
  readonly read: Effect.Effect<Providers, E>;
}): Effect.Effect<void> => {
  const outdated = (providers: Providers | null, plan: string) => {
    const row = providers?.find(({ instanceId }) => instanceId === options.instanceId);
    return row?.enabled === true && (row.auth.plan !== plan || row.modelsProvisional === true);
  };
  const follow = (plan: string) =>
    Effect.gen(function* () {
      // Nothing kept means the next read asks the Agent anyway.
      if (!outdated(yield* options.kept, plan)) return;
      if (outdated(yield* options.read, plan))
        return yield* Effect.fail("The answer still describes another plan");
    }).pipe(
      Effect.retry({ schedule: Schedule.exponential("30 seconds"), times: 5 }),
      Effect.catchCause((cause) =>
        Effect.logWarning("An Agent's models could not be read for its account's new plan").pipe(
          Effect.annotateLogs({ instanceId: options.instanceId, cause }),
        ),
      ),
    );
  return options.plans.pipe(
    Stream.changes,
    // A newer plan, or signing out, ends the attempts for the one before it.
    Stream.switchMap((plan) =>
      plan === null ? Stream.empty : Stream.fromEffectDrain(follow(plan)),
    ),
    Stream.runDrain,
  );
};
