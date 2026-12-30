// @effect-diagnostics nodeBuiltinImport:off -- spawned regression fixture
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as Effect from "effect/Effect";
import { acquire } from "../../platform/node/RuntimeHomeLease.ts";
import { makeReplPool } from "../ReplPool.ts";
import { reapDesktopReplProcesses } from "../ReplProcess.ts";

const [home, mode] = process.argv.slice(2) as [string, string];
const sessionId = "a".repeat(64);
const codexHome = join(home, "codex");
const activeExecs = join(codexHome, "node_repl", "active_execs");
const trace = join(home, "trace.jsonl");

await Effect.runPromise(
  Effect.scoped(
    acquire(home).pipe(
      Effect.andThen(Effect.promise(() => reapDesktopReplProcesses(home))),
      Effect.andThen(
        Effect.promise(async () => {
          if (mode === "replacement") return;
          const pool = makeReplPool({
            home,
            environment: {},
            shared: true,
            elicit: async () => ({ action: "decline" }),
          });
          const lease = pool.lease(
            {
              key: "fixture",
              command: process.execPath,
              args: [fileURLToPath(new URL("./repl.mjs", import.meta.url)), trace, "lifetime"],
              env: { CODEX_HOME: codexHome },
            },
            home,
          );
          await lease.ready;
          const scratchRoot = lease.scratchRoot();
          if (scratchRoot) await writeFile(join(scratchRoot, "fixture"), mode);
          const [started] = (await readFile(trace, "utf8")).split("\n");
          if (!started) throw new Error("Fixture REPL did not report its process IDs");
          const { pid: nodeReplPid, kernelPid } = JSON.parse(started) as {
            pid: number;
            kernelPid: number;
          };
          if (mode === "idle") process.send!({ nodeReplPid, kernelPid, scratchRoot });
          else {
            const call = lease.callTool(
              {
                name: "js",
                arguments: { code: "long" },
                _meta: { "x-codex-turn-metadata": { thread_id: sessionId } },
              },
              {
                onprogress: async () => {
                  await mkdir(activeExecs, { recursive: true });
                  await writeFile(
                    join(activeExecs, "fixture.json"),
                    JSON.stringify({ sessionId, nodeReplPid, kernelPid }),
                  );
                  process.send!({ nodeReplPid, kernelPid, scratchRoot });
                },
              },
            );
            await call;
          }
          await new Promise<void>(() => {});
        }),
      ),
    ),
  ),
);
