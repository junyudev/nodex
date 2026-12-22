import { ProviderInstanceId } from "@nodex/runtime-contracts";
import { compareSemverVersions } from "@nodex/runtime-shared/semver";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as ProcessRunner from "../processRunner.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";

/** A download of a few hundred megabytes on a slow connection still finishes in this. */
const UPDATE_TIMEOUT = "15 minutes";
const MAX_OUTPUT_BYTES = 64 * 1024;
const MAX_EXPLANATION_CHARS = 300;

export const Request = Schema.Struct({
  id: Schema.String,
  method: Schema.Literal("providers.update"),
  input: Schema.Struct({ instanceId: ProviderInstanceId }),
});

export class ProviderUpdateError extends Schema.TaggedError<ProviderUpdateError>()(
  "ProviderUpdateError",
  { message: Schema.String },
) {}

/** Updaters color their output for terminals. */
const ANSI_SEQUENCE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

/** Why the updater says it stopped: the error it names, otherwise its last words. */
const explanation = (output: string) => {
  const lines = output
    .replace(ANSI_SEQUENCE, "")
    .split(/[\r\n]+/)
    .map((line) => line.replace(/^npm (?:error|ERR!)\s*/, "").trim())
    .filter((line) => line && !line.startsWith("A complete log of this run"));
  return (lines.find((line) => /^\w*Error:/i.test(line)) ?? lines.at(-1))?.slice(
    0,
    MAX_EXPLANATION_CHARS,
  );
};

/**
 * Updates the installation an Agent runs on, with the tool that installed it. The outcome is the
 * version the Agent reports afterwards, not the exit code: an updater can succeed without changing
 * anything.
 */
export const make = Effect.fn("ProviderUpdate.make")(function* () {
  const providers = yield* ProviderRegistry;
  const processes = yield* ProcessRunner.make();
  // Agents can share a package manager, so updates run one at a time.
  const lane = yield* Semaphore.make(1);
  const read = (instanceId: ProviderInstanceId) =>
    providers.getProviders.pipe(
      Effect.map((all) => all.find((provider) => provider.instanceId === instanceId)),
    );

  const update = Effect.fn("ProviderUpdate.update")(function* (
    instanceId: ProviderInstanceId,
    requestedVersion: string | null,
  ) {
    const before = yield* read(instanceId);
    if (!before?.installed || !before.version)
      return yield* new ProviderUpdateError({ message: "This Agent isn’t installed." });
    // Another request updated the same installation while this one waited its turn.
    if (requestedVersion && before.version !== requestedVersion) return { version: before.version };
    const maintenance = (id: ProviderInstanceId, fresh: boolean) =>
      providers.getProviderMaintenanceCapabilitiesForInstance(id, before.driver, { fresh });
    // Ownership is read again: the installation may have moved since the update was offered.
    const action = (yield* maintenance(instanceId, true)).update;
    if (!action)
      return yield* new ProviderUpdateError({
        message: "Nodex can’t update this installation. Use the tool that installed it.",
      });
    const sharing = yield* Effect.filter(
      (yield* providers.getProviders).filter((provider) => provider.driver === before.driver),
      (provider) =>
        maintenance(provider.instanceId, false).pipe(
          Effect.map(
            (other) =>
              provider.instanceId === instanceId || other.update?.command === action.command,
          ),
        ),
    );
    const startedAt = DateTime.formatIso(yield* DateTime.now);
    const mark = (running: boolean) =>
      Effect.forEach(
        sharing,
        (provider) =>
          providers.setProviderMaintenanceActionState({
            instanceId: provider.instanceId,
            action: "update",
            state: running
              ? { status: "running", startedAt, finishedAt: null, message: null, output: null }
              : null,
          }),
        { discard: true },
      );
    return yield* Effect.gen(function* () {
      yield* mark(true);
      const result = yield* processes
        .run({
          command: action.executable,
          args: action.args,
          ...(action.env ? { env: action.env } : {}),
          timeout: UPDATE_TIMEOUT,
          maxOutputBytes: MAX_OUTPUT_BYTES,
          outputMode: "truncate",
        })
        .pipe(Effect.result);
      yield* Effect.forEach(
        sharing,
        (provider) => providers.refreshInstance(provider.instanceId, { fresh: true }),
        { concurrency: "unbounded", discard: true },
      );
      const version = (yield* read(instanceId))?.version ?? null;
      const latest = before.versionAdvisory?.latestVersion;
      if (
        version &&
        (compareSemverVersions(version, before.version!) > 0 ||
          (latest && compareSemverVersions(version, latest) >= 0))
      )
        return { version };
      if (result._tag === "Failure") {
        yield* Effect.logWarning("Agent update could not run", { errorTag: result.failure._tag });
        return yield* new ProviderUpdateError({
          message:
            result.failure._tag === "ProcessTimeoutError"
              ? "The update took too long and was stopped."
              : `Nodex couldn’t run ${action.command}.`,
        });
      }
      return yield* new ProviderUpdateError({
        message:
          explanation(result.success.stderr) ??
          explanation(result.success.stdout) ??
          `${action.command} finished without updating.`,
      });
    }).pipe(Effect.ensuring(mark(false)));
  });

  return {
    execute: Effect.fn("ProviderUpdate.execute")(function* (request: typeof Request.Type) {
      const { instanceId } = request.input;
      const requested = (yield* read(instanceId))?.version ?? null;
      return yield* lane.withPermits(1)(update(instanceId, requested));
    }),
  };
});
