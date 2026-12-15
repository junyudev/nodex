import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

export interface ScriptShellInput {
  readonly command: string;
  readonly cwd: string;
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly timeoutMs: number;
  /** Kept from the start of stdout and the end of stderr; the rest is read and dropped. */
  readonly maxOutputBytes: number;
}

/** How one shell command ended. Nothing here fails: every ending is an outcome. */
export type ScriptShellOutcome =
  | {
      readonly kind: "exited";
      readonly code: number;
      readonly stdout: string;
      readonly stdoutTruncated: boolean;
      readonly stderr: string;
    }
  | { readonly kind: "signaled"; readonly signal: string; readonly stderr: string }
  | { readonly kind: "timed_out"; readonly stderr: string }
  | { readonly kind: "unavailable"; readonly message: string };

/** Runs one command in the platform shell: `/bin/sh -c` on POSIX, `%ComSpec% /d /s /c` on Windows. */
export class ScriptShell extends Context.Service<
  ScriptShell,
  { readonly run: (input: ScriptShellInput) => Effect.Effect<ScriptShellOutcome> }
>()("nodex/main/platform/ScriptShell") {}

const appendBounded = (kept: Uint8Array[], size: number, chunk: Uint8Array, maximum: number) => {
  const room = maximum - size;
  if (room <= 0) return { size, truncated: true };
  kept.push(chunk.byteLength > room ? chunk.subarray(0, room) : chunk);
  return { size: size + Math.min(room, chunk.byteLength), truncated: chunk.byteLength > room };
};

const decode = (chunks: readonly Uint8Array[]) =>
  new TextDecoder("utf-8", { fatal: false }).decode(Buffer.concat(chunks));

const run = (
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
  input: ScriptShellInput,
): Effect.Effect<ScriptShellOutcome> => {
  const stdout: Uint8Array[] = [];
  let stdoutSize = 0;
  let stdoutTruncated = false;
  // The newest stderr explains a failure, so stderr keeps its tail.
  let stderr = new Uint8Array(0);
  const stderrText = () => decode([stderr]);
  return Effect.scoped(
    Effect.gen(function* () {
      const child = yield* spawner.spawn(
        ChildProcess.make(input.command, [], {
          cwd: input.cwd,
          env: { ...input.environment },
          extendEnv: false,
          shell: true,
          // POSIX children lead their own process group, so a timeout stops the whole script.
          forceKillAfter: Duration.seconds(2),
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
          windowsHide: true,
        }),
      );
      const [, , code] = yield* Effect.all(
        [
          child.stdout.pipe(
            Stream.runForEach((chunk) =>
              Effect.sync(() => {
                const next = appendBounded(stdout, stdoutSize, chunk, input.maxOutputBytes);
                stdoutSize = next.size;
                stdoutTruncated ||= next.truncated;
              }),
            ),
          ),
          child.stderr.pipe(
            Stream.runForEach((chunk) =>
              Effect.sync(() => {
                const joined = Buffer.concat([stderr, chunk]);
                stderr = joined.subarray(Math.max(0, joined.byteLength - input.maxOutputBytes));
              }),
            ),
          ),
          child.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      return {
        kind: "exited",
        code: Number(code),
        stdout: decode(stdout),
        stdoutTruncated,
        stderr: stderrText(),
      } satisfies ScriptShellOutcome;
    }),
  ).pipe(
    Effect.timeoutOrElse({
      duration: Duration.millis(input.timeoutMs),
      orElse: () => Effect.succeed({ kind: "timed_out", stderr: stderrText() } as const),
    }),
    Effect.catch((error) => {
      const message = error.message || String(error);
      const signal = /signal: '([A-Z0-9]+)'/.exec(message)?.[1];
      return Effect.succeed<ScriptShellOutcome>(
        signal
          ? { kind: "signaled", signal, stderr: stderrText() }
          : { kind: "unavailable", message },
      );
    }),
  );
};

/** Every child belongs to the caller's interruption boundary and is stopped with it. */
export const layer: Layer.Layer<ScriptShell, never, ChildProcessSpawner.ChildProcessSpawner> =
  Layer.effect(
    ScriptShell,
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      return ScriptShell.of({ run: (input) => run(spawner, input) });
    }),
  );
