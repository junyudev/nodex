import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as LayerMap from "effect/LayerMap";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { TerminalSessionSnapshot, TerminalSize } from "../../shared/types";
import { appendTextTail } from "../../shared/bounded-text";
import {
  advanceTerminalScreenMode,
  type TerminalScreenMode,
} from "../../shared/terminal-screen-mode";
import {
  TerminalPty,
  type TerminalPtyConfig,
  type TerminalPtyExit,
} from "../platform/node/TerminalPty";
import { MAIN_OBSERVATION_EVENT_CAPACITY, TERMINAL_OUTPUT_CHUNK_CAPACITY } from "../runtime-limits";

export const TERMINAL_RUNTIME_BUFFER_LIMIT = 16_000;

// A batch is capped at 72 KiB when encoded as UTF-8 (3 bytes per UTF-16 code unit).
const OUTPUT_FRAME_CHARS = 24 * 1_024;
const OUTPUT_FRAME_INTERVAL = Schedule.spaced("8 millis");

function splitOutputFrame(data: string): [string, ...string[]] {
  if (data.length <= OUTPUT_FRAME_CHARS) return [data];
  const frames: [string, ...string[]] = [""];
  for (let offset = 0; offset < data.length;) {
    let end = Math.min(data.length, offset + OUTPUT_FRAME_CHARS);
    const trailing = data.charCodeAt(end - 1);
    if (end < data.length && trailing >= 0xd800 && trailing <= 0xdbff) end--;
    if (offset === 0) frames[0] = data.slice(0, end);
    else frames.push(data.slice(offset, end));
    offset = end;
  }
  return frames;
}

const outputBatch = Sink.fold(
  () => ({ parts: [] as string[], length: 0 }),
  (batch) =>
    batch.length < OUTPUT_FRAME_CHARS && batch.parts.length < TERMINAL_OUTPUT_CHUNK_CAPACITY,
  (batch, data: string) => {
    batch.parts.push(data);
    batch.length += data.length;
    return Effect.succeed(batch);
  },
);

export class TerminalRuntimeError extends Schema.TaggedError<TerminalRuntimeError>()(
  "TerminalRuntimeError",
  {
    operation: Schema.String,
    sessionId: Schema.String,
    cause: Schema.Defect(),
  },
) {}

export interface TerminalRuntimeConfig extends TerminalPtyConfig {
  readonly sessionId: string;
  readonly conversationId: string | null;
  readonly projectSessionId: string | null;
  readonly title: string | null;
}

export type TerminalRuntimeEvent =
  | {
      readonly kind: "data";
      readonly sessionId: string;
      readonly data: string;
      readonly through: number;
    }
  | { readonly kind: "exit"; readonly sessionId: string; readonly exit: TerminalPtyExit };

export class TerminalRuntime extends Context.Service<
  TerminalRuntime,
  {
    readonly sessionId: string;
    readonly snapshot: SubscriptionRef.SubscriptionRef<TerminalSessionSnapshot>;
    readonly replay: Effect.Effect<{
      snapshot: TerminalSessionSnapshot;
      through: number;
      startMode: TerminalScreenMode;
    }>;
    readonly subscribe: Effect.Effect<Stream.Stream<TerminalRuntimeEvent>, never, Scope.Scope>;
    readonly exit: Effect.Effect<TerminalPtyExit>;
    readonly updateSnapshot: (
      update: (snapshot: TerminalSessionSnapshot) => TerminalSessionSnapshot,
    ) => Effect.Effect<void>;
    readonly write: (data: string) => Effect.Effect<void, TerminalRuntimeError>;
    readonly resize: (size: TerminalSize) => Effect.Effect<void, TerminalRuntimeError>;
    readonly kill: Effect.Effect<void, TerminalRuntimeError>;
    readonly prepareForRestart: Effect.Effect<void>;
  }
>()("nodex/main/terminal-runtime/TerminalRuntime") {}

export class TerminalRuntimeMap extends Context.Service<
  TerminalRuntimeMap,
  {
    readonly open: (
      config: TerminalRuntimeConfig,
    ) => Effect.Effect<TerminalRuntime["Service"], TerminalRuntimeError>;
    readonly runtime: (
      sessionId: string,
    ) => Effect.Effect<TerminalRuntime["Service"], TerminalRuntimeError>;
    readonly close: (sessionId: string) => Effect.Effect<void>;
  }
>()("nodex/main/terminal-runtime/TerminalRuntimeMap") {}

const normalizeSize = (size: TerminalSize): TerminalSize => ({
  cols: Math.max(1, Math.floor(size.cols)),
  rows: Math.max(1, Math.floor(size.rows)),
});

const runtimeLayer = (
  config: TerminalRuntimeConfig,
  releaseScope: Scope.Scope,
): Layer.Layer<TerminalRuntime, TerminalRuntimeError, TerminalPty> =>
  Layer.effect(
    TerminalRuntime,
    Effect.gen(function* () {
      const pty = yield* TerminalPty;
      const handle = yield* pty.spawn(config, releaseScope).pipe(
        Effect.mapError(
          (cause) =>
            new TerminalRuntimeError({
              operation: cause.operation,
              sessionId: config.sessionId,
              cause,
            }),
        ),
      );
      const snapshot = yield* SubscriptionRef.make<TerminalSessionSnapshot>({
        sessionId: config.sessionId,
        conversationId: config.conversationId,
        projectSessionId: config.projectSessionId,
        osPid: handle.pid,
        cpuPercent: null,
        rssKb: null,
        childProcessCount: null,
        processMetricsSampledAtMs: null,
        cwd: config.cwd,
        shell: config.command,
        title: config.title,
        backendKind: "local",
        buffer: "",
        truncated: false,
        exited: false,
        exitCode: null,
        viewLease: null,
      });
      const events = yield* PubSub.bounded<TerminalRuntimeEvent>(MAIN_OBSERVATION_EVENT_CAPACITY);
      let through = 0;
      let startMode: TerminalScreenMode = { alternate: null };
      const observe = handle.output.pipe(
        Stream.filter((data) => data.length > 0),
        Stream.aggregateWithin(outputBatch, OUTPUT_FRAME_INTERVAL),
        Stream.map(({ parts }) => splitOutputFrame(parts.join(""))),
        Stream.flattenArray,
        Stream.filter((data) => data.length > 0),
        Stream.runForEach((data) =>
          SubscriptionRef.update(snapshot, (current) => {
            through += data.length;
            const next = appendTextTail({
              current: current.buffer,
              delta: data,
              maxChars: TERMINAL_RUNTIME_BUFFER_LIMIT,
            });
            // Track the state immediately before the tail so replay can reconstruct both buffers.
            const discarded = current.buffer.length + data.length - next.text.length;
            if (discarded > 0) {
              const head = current.buffer.slice(0, discarded);
              startMode = advanceTerminalScreenMode(startMode, head);
              if (discarded > head.length)
                startMode = advanceTerminalScreenMode(
                  startMode,
                  data.slice(0, discarded - head.length),
                );
            }
            return {
              ...current,
              buffer: next.text,
              truncated: current.truncated || next.didTruncate,
            };
          }).pipe(
            Effect.andThen(() =>
              PubSub.publish(events, { kind: "data", sessionId: config.sessionId, data, through }),
            ),
          ),
        ),
        // Natural exit follows the final queued data through the same observation lane.
        Effect.andThen(handle.exit),
        Effect.tap((exit) =>
          SubscriptionRef.update(snapshot, (current) => ({
            ...current,
            exited: true,
            exitCode: exit.exitCode,
            osPid: null,
          })).pipe(
            Effect.andThen(
              PubSub.publish(events, { kind: "exit", sessionId: config.sessionId, exit }),
            ),
          ),
        ),
      );
      yield* Effect.forkScoped(observe);
      yield* Effect.addFinalizer(() => PubSub.shutdown(events));

      const requireRunning = Effect.fn("TerminalRuntime.requireRunning")(function* () {
        const current = yield* SubscriptionRef.get(snapshot);
        if (!current.exited) return;
        return yield* new TerminalRuntimeError({
          operation: "closed",
          sessionId: config.sessionId,
          cause: new Error("Terminal session has exited"),
        });
      });
      return TerminalRuntime.of({
        sessionId: config.sessionId,
        snapshot,
        replay: Effect.sync(() => ({
          snapshot: SubscriptionRef.getUnsafe(snapshot),
          through,
          startMode,
        })),
        subscribe: PubSub.subscribe(events).pipe(Effect.map(Stream.fromSubscription)),
        exit: handle.exit,
        updateSnapshot: (update) => SubscriptionRef.update(snapshot, update),
        write: (data) =>
          requireRunning().pipe(
            Effect.andThen(handle.write(data)),
            Effect.mapError((cause) =>
              cause instanceof TerminalRuntimeError
                ? cause
                : new TerminalRuntimeError({
                    operation: "write",
                    sessionId: config.sessionId,
                    cause,
                  }),
            ),
          ),
        resize: (size) => {
          const normalized = normalizeSize(size);
          return requireRunning().pipe(
            Effect.andThen(handle.resize(normalized.cols, normalized.rows)),
            Effect.mapError((cause) =>
              cause instanceof TerminalRuntimeError
                ? cause
                : new TerminalRuntimeError({
                    operation: "resize",
                    sessionId: config.sessionId,
                    cause,
                  }),
            ),
          );
        },
        prepareForRestart: handle.prepareForRestart,
        kill: requireRunning().pipe(
          Effect.andThen(handle.kill),
          Effect.mapError((cause) =>
            cause instanceof TerminalRuntimeError
              ? cause
              : new TerminalRuntimeError({
                  operation: "kill",
                  sessionId: config.sessionId,
                  cause,
                }),
          ),
        ),
      });
    }),
  );

const unavailable = (sessionId: string) =>
  new TerminalRuntimeError({
    operation: "lookup",
    sessionId,
    cause: new Error("Terminal session is not registered"),
  });

export const live: Layer.Layer<TerminalRuntimeMap, never, TerminalPty> = Layer.effect(
  TerminalRuntimeMap,
  Effect.gen(function* () {
    const configs = yield* Ref.make<ReadonlyMap<string, TerminalRuntimeConfig>>(new Map());
    // LayerMap releases keys sequentially. Start each hang-up on invalidation and join
    // outstanding shell exits together after the last key has been released.
    const releaseScope = yield* Scope.fork(yield* Effect.scope, "parallel");
    const runtimes = yield* LayerMap.make(
      (sessionId: string): Layer.Layer<TerminalRuntime, TerminalRuntimeError, TerminalPty> =>
        Layer.unwrap(
          Ref.get(configs).pipe(
            Effect.map((current) => {
              const config = current.get(sessionId);
              return config === undefined
                ? Layer.effect(TerminalRuntime, Effect.fail(unavailable(sessionId)))
                : runtimeLayer(config, releaseScope);
            }),
          ),
        ),
      { idleTimeToLive: Duration.infinity },
    );
    const runtime = Effect.fn("TerminalRuntimeMap.runtime")(
      (sessionId: string): Effect.Effect<TerminalRuntime["Service"], TerminalRuntimeError> =>
        Effect.scoped(runtimes.contextEffect(sessionId)).pipe(
          Effect.map((context) => Context.get(context, TerminalRuntime)),
        ),
    );
    const open = Effect.fn("TerminalRuntimeMap.open")((config: TerminalRuntimeConfig) =>
      Ref.modify(configs, (current) => {
        if (current.has(config.sessionId)) return [false, current] as const;
        const next = new Map(current);
        next.set(config.sessionId, config);
        return [true, next] as const;
      }).pipe(
        Effect.andThen((registered) =>
          runtime(config.sessionId).pipe(
            Effect.onError(() => {
              if (!registered) return Effect.void;
              return Ref.update(configs, (latest) => {
                if (latest.get(config.sessionId) !== config) return latest;
                const rolledBack = new Map(latest);
                rolledBack.delete(config.sessionId);
                return rolledBack;
              });
            }),
          ),
        ),
      ),
    );
    return TerminalRuntimeMap.of({
      open,
      runtime,
      close: (sessionId) =>
        Ref.update(configs, (current) => {
          const next = new Map(current);
          next.delete(sessionId);
          return next;
        }).pipe(Effect.andThen(runtimes.invalidate(sessionId))),
    });
  }),
);
