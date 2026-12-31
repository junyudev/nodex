import { execFileAsync } from "./child-stdio-errors";
import { MainConfig } from "../../app/MainConfig";
import {
  killWindowsPty,
  observePtyErrors,
  waitForWindowsPtyPid,
} from "@nodex/agent-runtime/windows-pty";
import type * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as pty from "node-pty";
import { TERMINAL_OUTPUT_CHUNK_CAPACITY } from "../../runtime-limits";
import {
  collectDescendantPids,
  parseUnixProcessTreeOutput,
} from "../../process-telemetry/process-table";

export class TerminalPtyError extends Schema.TaggedError<TerminalPtyError>()("TerminalPtyError", {
  operation: Schema.String,
  cause: Schema.Defect(),
}) {}

export interface TerminalPtyConfig {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly cols: number;
  readonly rows: number;
}

export interface TerminalPtyExit {
  readonly exitCode: number | null;
  readonly signal: number | null;
}

export interface TerminalPtyHandle {
  readonly pid: number;
  /** Ends after the last native data callback on process exit. */
  readonly output: Stream.Stream<string>;
  readonly exit: Effect.Effect<TerminalPtyExit>;
  readonly write: (data: string) => Effect.Effect<void, TerminalPtyError>;
  readonly resize: (cols: number, rows: number) => Effect.Effect<void, TerminalPtyError>;
  readonly kill: Effect.Effect<void, TerminalPtyError>;
  readonly prepareForRestart: Effect.Effect<void>;
}

export class TerminalPty extends Context.Service<
  TerminalPty,
  {
    readonly spawn: (
      config: TerminalPtyConfig,
      /** A long-lived owner can finish reaping shells after their views close. */
      releaseScope?: Scope.Scope,
    ) => Effect.Effect<TerminalPtyHandle, TerminalPtyError, Scope.Scope>;
  }
>()("nodex/main/platform/node/TerminalPty") {}

const ptyError = (operation: string, cause: unknown) => new TerminalPtyError({ operation, cause });

async function killDarwinPtyTree(native: pty.IPty): Promise<void> {
  try {
    const { stdout } = await execFileAsync("/bin/ps", ["-ax", "-o", "pid=,ppid="], {
      timeout: 5_000,
    });
    const descendants = collectDescendantPids(parseUnixProcessTreeOutput(stdout), [
      { pid: native.pid, includeRoot: false },
    ]);
    let failure: unknown;
    for (const pid of descendants.reverse()) {
      try {
        process.kill(pid, "SIGKILL");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") failure ??= error;
      }
    }
    if (failure !== undefined) throw failure;
  } finally {
    native.kill("SIGKILL");
  }
}

const waitForPtyExit = Effect.fnUntraced(function* (
  native: pty.IPty,
  reaped: Deferred.Deferred<void>,
  mode: "hangup" | "restartTree" | "windows",
) {
  if (Deferred.isDoneUnsafe(reaped)) return;
  // ConPTY already terminates the tree and can flush output for one second.
  if (mode === "hangup") {
    yield* Deferred.await(reaped).pipe(Effect.timeoutOption("300 millis"));
    if (Deferred.isDoneUnsafe(reaped)) return;
    native.kill("SIGKILL");
  }
  yield* Deferred.await(reaped).pipe(
    Effect.timeoutOrElse({
      duration: mode === "windows" ? "1250 millis" : "300 millis",
      orElse: () =>
        Effect.logWarning("Terminal process exit was not observed", { pid: native.pid }),
    }),
  );
});

export const live = Layer.effect(
  TerminalPty,
  Effect.gen(function* () {
    const hostConfig = yield* MainConfig;
    return TerminalPty.of({
      spawn: (config, releaseScope) =>
        Effect.gen(function* () {
          const output = yield* Queue.bounded<string, Cause.Done>(TERMINAL_OUTPUT_CHUNK_CAPACITY);
          const exit = yield* Deferred.make<TerminalPtyExit>();
          // A transport error ends the stream even if the child is still alive.
          const reaped = yield* Deferred.make<void>();
          const runCallback = yield* FiberSet.makeRuntime();
          let pendingOffers = 0;
          let restarting = false;
          let paused = false;
          let exited = false;
          let transportFailure: TerminalPtyError | undefined;
          let released = false;
          let terminationRequested = false;
          const terminate = (native: pty.IPty) => {
            if (hostConfig.platform !== "win32") {
              native.kill();
              return;
            }
            // A transport error can race an explicit kill and the scope finalizer.
            if (terminationRequested) return;
            terminationRequested = true;
            killWindowsPty(native);
          };
          const process = yield* Effect.acquireRelease(
            Effect.try({
              try: () => {
                const native = pty.spawn(config.command, [...config.args], {
                  name: "xterm-256color",
                  cols: config.cols,
                  rows: config.rows,
                  cwd: config.cwd,
                  env: { ...config.env },
                });
                observePtyErrors(native, (operation, cause) => {
                  if (transportFailure || released || exited) return;
                  const error = ptyError(operation, cause);
                  transportFailure = error;
                  exited = true;
                  runCallback(Effect.logWarning("Terminal transport failed", error));
                  try {
                    terminate(native);
                  } catch (cause) {
                    runCallback(
                      Effect.logWarning("Could not terminate the failed terminal", cause),
                    );
                  }
                  Deferred.doneUnsafe(exit, Effect.succeed({ exitCode: null, signal: null }));
                  Queue.endUnsafe(output);
                });
                const dataSubscription = native.onData((data) => {
                  if (exited) return;
                  // A read in flight when the stream pauses waits in line, so output never reorders.
                  if (pendingOffers > 0 || !Queue.offerUnsafe(output, data)) {
                    pendingOffers += 1;
                    runCallback(
                      Queue.offer(output, data).pipe(
                        Effect.ensuring(
                          Effect.sync(() => {
                            pendingOffers -= 1;
                          }),
                        ),
                      ),
                    );
                  }
                  if (paused || !Queue.isFullUnsafe(output)) return;
                  paused = true;
                  native.pause();
                });
                const exitSubscription = native.onExit(({ exitCode, signal }) => {
                  Deferred.doneUnsafe(reaped, Effect.void);
                  if (released || exited) return;
                  exited = true;
                  Deferred.doneUnsafe(
                    exit,
                    Effect.succeed({
                      exitCode: Number.isFinite(exitCode) ? exitCode : null,
                      signal: typeof signal === "number" && Number.isFinite(signal) ? signal : null,
                    }),
                  );
                  Queue.endUnsafe(output);
                });
                return { native, dataSubscription, exitSubscription };
              },
              catch: (cause) => ptyError("spawn", cause),
            }),
            ({ native, dataSubscription, exitSubscription }) =>
              Effect.gen(function* () {
                released = true;
                dataSubscription.dispose();
                const mode =
                  hostConfig.platform === "win32"
                    ? "windows"
                    : restarting && hostConfig.platform === "darwin"
                      ? "restartTree"
                      : "hangup";
                if (mode === "restartTree" && !Deferred.isDoneUnsafe(reaped)) {
                  yield* Effect.tryPromise({
                    try: () => killDarwinPtyTree(native),
                    catch: (cause) => ptyError("restart", cause),
                  }).pipe(
                    Effect.catch((error) =>
                      Effect.logWarning(
                        "Could not terminate all processes in the old terminal",
                        error,
                      ),
                    ),
                  );
                } else if (mode === "windows" || !Deferred.isDoneUnsafe(reaped)) {
                  try {
                    terminate(native);
                  } catch {
                    /* The process may already have exited. */
                  }
                }
                yield* Queue.shutdown(output);
                yield* Deferred.succeed(exit, { exitCode: null, signal: null });
                // Only the private exit acknowledgement remains active after release.
                const wait = waitForPtyExit(native, reaped, mode).pipe(
                  Effect.ensuring(Effect.sync(() => exitSubscription.dispose())),
                );
                if (restarting || !releaseScope || Deferred.isDoneUnsafe(reaped))
                  return yield* wait;
                yield* Effect.forkIn(wait, releaseScope, {
                  startImmediately: true,
                  uninterruptible: true,
                });
              }),
          );
          if (hostConfig.platform === "win32")
            yield* waitForWindowsPtyPid(process.native).pipe(
              Effect.mapError((cause) => ptyError("spawn", cause)),
              Effect.raceFirst(
                Deferred.await(exit).pipe(
                  Effect.flatMap(({ exitCode }) =>
                    Effect.fail(
                      transportFailure ??
                        ptyError(
                          "spawn",
                          new Error(
                            `Windows PTY exited before its PID was available (exit code ${exitCode}).`,
                          ),
                        ),
                    ),
                  ),
                ),
              ),
            );
          return {
            pid: process.native.pid,
            output: Stream.fromQueue(output).pipe(
              Stream.tap(() =>
                Effect.sync(() => {
                  if (
                    !paused ||
                    exited ||
                    Queue.sizeUnsafe(output) > TERMINAL_OUTPUT_CHUNK_CAPACITY / 2
                  )
                    return;
                  paused = false;
                  process.native.resume();
                }),
              ),
            ),
            exit: Deferred.await(exit),
            write: (data) =>
              Effect.try({
                try: () => {
                  if (transportFailure) throw transportFailure.cause;
                  process.native.write(data);
                },
                catch: (cause) => ptyError("write", cause),
              }),
            resize: (cols, rows) =>
              Effect.try({
                try: () => process.native.resize(cols, rows),
                catch: (cause) => ptyError("resize", cause),
              }),
            prepareForRestart: Effect.sync(() => {
              restarting = true;
            }),
            kill: Effect.try({
              try: () => terminate(process.native),
              catch: (cause) => ptyError("kill", cause),
            }),
          };
        }),
    });
  }),
);
