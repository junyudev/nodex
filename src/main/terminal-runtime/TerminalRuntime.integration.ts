import { spawnSync } from "node:child_process";
import { ASYNC_WAIT_TIMEOUT_MS } from "../../../config/test-timeouts";
import { testLayer } from "../app/MainConfig";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { assert, it } from "@effect/vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  buildTerminalEnvironment,
  TerminalEnvironment,
} from "../platform/node/TerminalEnvironment";
import * as ProcessTelemetry from "../platform/node/ProcessTelemetry";
import * as TerminalPty from "../platform/node/TerminalPty";
import { TerminalSessions } from "./TerminalSessions";
import * as TerminalRuntimeLive from "./TerminalRuntimeLive";

it.live.skipIf(process.platform === "win32")(
  "observes shell readiness, cwd output, and exit through a real Electron PTY",
  () =>
    Effect.gen(function* () {
      const cwd = yield* Effect.acquireRelease(
        Effect.sync(() => mkdtempSync(path.join(tmpdir(), "nodex-native-pty-"))),
        (directory) => Effect.sync(() => rmSync(directory, { force: true, recursive: true })),
      );
      yield* Effect.sync(() =>
        writeFileSync(path.join(cwd, "shellrc"), 'PS1="__NODEX_PTY_READY__ "\nunset HISTFILE\n'),
      );
      // This ABI/lifecycle contract owns its shell. Personal startup files and prompts are not inputs.
      const environment = Layer.succeed(
        TerminalEnvironment,
        TerminalEnvironment.of({
          availableShells: Effect.succeed([]),
          resolve: (input) =>
            Effect.succeed({
              sessionId: input.sessionId,
              conversationId: null,
              projectSessionId: null,
              title: null,
              command: "/bin/sh",
              args: [
                "-c",
                [
                  "printf '__NODEX_PTY_STARTING__:%s\\n' \"${NO_COLOR-unset}\"",
                  "IFS= read -r startup",
                  '[ "$startup" = "__NODEX_PTY_CONTINUE__" ] || exit 64',
                  'exec /bin/bash --noprofile --rcfile "$HOME/shellrc" -i',
                ].join("\n"),
              ],
              cwd,
              env: buildTerminalEnvironment(
                { HOME: cwd, PATH: "/usr/bin:/bin", TERM: "dumb", NO_COLOR: "1" },
                process.platform,
              ),
              cols: 80,
              rows: 24,
            }),
        }),
      );
      const context = yield* Layer.build(
        TerminalRuntimeLive.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              environment,
              ProcessTelemetry.live,
              TerminalPty.live.pipe(Layer.provide(testLayer({ platform: process.platform }))),
            ),
          ),
        ),
      );
      const sessions = Context.get(context, TerminalSessions);
      const output = yield* Ref.make("");
      const starting = yield* Deferred.make<void>();
      const ready = yield* Deferred.make<void>();
      const commandCompleted = yield* Deferred.make<void>();
      const exited = yield* Deferred.make<void>();
      const sessionId = "terminal-native-contract";
      const events = yield* sessions.subscribe;
      yield* Effect.forkScoped(
        events.pipe(
          Stream.runForEach((event) =>
            Effect.gen(function* () {
              if (event.payload.sessionId !== sessionId) return;
              if (event.channel === "terminal-exit") {
                yield* Deferred.succeed(exited, undefined);
                return;
              }
              if (event.channel !== "terminal-data" && event.channel !== "terminal-init-log")
                return;
              const observed = yield* Ref.updateAndGet(output, (current) =>
                event.channel === "terminal-init-log"
                  ? event.payload.data
                  : current + event.payload.data,
              );
              if (observed.includes("__NODEX_PTY_STARTING__"))
                yield* Deferred.succeed(starting, undefined);
              if (observed.includes("__NODEX_PTY_READY__"))
                yield* Deferred.succeed(ready, undefined);
              if (observed.includes(`__NODEX_PTY_CWD__:${cwd}`))
                yield* Deferred.succeed(commandCompleted, undefined);
            }),
          ),
        ),
      );
      const waitForNative = Effect.fn("TerminalRuntimeIntegration.waitForNative")(
        (signal: Deferred.Deferred<void>, label: string) =>
          Deferred.await(signal).pipe(
            Effect.timeoutOrElse({
              duration: "5 seconds",
              orElse: () =>
                Effect.gen(function* () {
                  const snapshot = yield* sessions.getSessionSnapshot(sessionId);
                  const observed = yield* Ref.get(output);
                  return yield* Effect.die(
                    new Error(
                      `Timed out waiting for ${label}: ${JSON.stringify({
                        observed,
                        buffered: snapshot?.buffer,
                        exited: snapshot?.exited,
                        exitCode: snapshot?.exitCode,
                      })}`,
                    ),
                  );
                }),
            }),
          ),
      );
      const owner = { webContentsId: 41, windowSessionId: "terminal-native-window" };
      const created = yield* sessions.create(owner, {
        sessionId,
        cwd,
        size: { cols: 80, rows: 24 },
      });
      assert.strictEqual(created.status, "acquired");
      if (created.status !== "acquired") return;
      assert.isNumber(created.snapshot.osPid);

      yield* waitForNative(starting, "PTY startup");
      assert.include(yield* Ref.get(output), "__NODEX_PTY_STARTING__:unset");
      assert.isFalse(yield* Deferred.isDone(ready));
      yield* sessions.write(owner, sessionId, "__NODEX_PTY_CONTINUE__\r");
      yield* waitForNative(ready, "interactive shell readiness");
      yield* sessions.write(owner, sessionId, `printf '%s:%s\\n' '__NODEX_PTY_CWD__' "$PWD"\r`);
      yield* waitForNative(commandCompleted, "PTY cwd output");
      yield* sessions.write(owner, sessionId, "exit\r");
      yield* waitForNative(exited, "PTY exit");
      const snapshot = yield* sessions.getSessionSnapshot(sessionId);
      assert.strictEqual(snapshot?.exitCode, 0);
      assert.isTrue(snapshot?.exited);
      assert.isNull(snapshot?.osPid);
    }),
);

// A worker tears down its Node environment on exit. Hold its event loop until waitpid has
// reaped the shell so the native exit callback is queued when cleanup starts.
it.live.skipIf(process.platform === "win32")(
  "exits cleanly with native PTY callbacks pending during environment cleanup",
  () =>
    Effect.sync(() => {
      const worker = `
        const shell = require("node-pty").spawn("/bin/sh", ["-c", "exit 0"], { env: { PATH: "/usr/bin:/bin" } });
        shell.onExit(() => {});
        require("node:child_process").execFileSync("/bin/sh", [
          "-c", 'while kill -0 "$1" 2>/dev/null; do :; done', "wait", String(shell.pid)
        ], { timeout: ${ASYNC_WAIT_TIMEOUT_MS} });
        process.exit(0);
      `;
      const child = spawnSync(
        process.execPath,
        [
          "-e",
          `
          const { Worker } = require("node:worker_threads");
          for (let i = 0; i < 3; i++) {
            new Worker(${JSON.stringify(worker)}, { eval: true }).on("exit", code => {
              if (code !== 0) process.exitCode = code;
            });
          }
        `,
        ],
        {
          encoding: "utf8",
          timeout: ASYNC_WAIT_TIMEOUT_MS,
          env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        },
      );
      assert.equal(child.status, 0, child.error?.message ?? child.signal ?? child.stderr);
    }),
);

for (const [behavior, trap] of [
  ["finishes its hang-up handler", "sleep 0.05; exit 0"],
  ["ignores the hang-up", ""],
] as const) {
  it.live.skipIf(process.platform === "win32")(
    `reaps a shell that ${behavior} before releasing its PTY`,
    () =>
      Effect.gen(function* () {
        const terminal = yield* TerminalPty.TerminalPty;
        const pid = yield* Effect.scoped(
          Effect.gen(function* () {
            const handle = yield* terminal.spawn({
              command: "/bin/sh",
              args: ["-c", `trap '${trap}' HUP; echo ready; read -r line`],
              cwd: tmpdir(),
              env: { PATH: "/bin:/usr/bin" },
              cols: 80,
              rows: 24,
            });
            const first = yield* Stream.runHead(handle.output);
            assert.equal(first._tag, "Some");
            return handle.pid;
          }),
        );
        try {
          process.kill(pid, 0);
        } catch (error) {
          assert.equal((error as NodeJS.ErrnoException).code, "ESRCH");
          return;
        }
        process.kill(pid, "SIGKILL");
        assert.fail("The shell was still alive after its PTY was released");
      }).pipe(
        Effect.provide(
          TerminalPty.live.pipe(Layer.provide(testLayer({ platform: process.platform }))),
        ),
      ),
  );
}
