import * as Schema from "effect/Schema";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as LogLevel from "effect/LogLevel";
import * as References from "effect/References";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Application from "./Application.ts";
import { RuntimeHomeLeaseError } from "../platform/node/RuntimeHomeLease.ts";
import { AgentRuntime } from "./Service.ts";
import { HostBridge } from "./HostBridge.ts";
import { Readers } from "./Readers.ts";
import { makeRequestAdmission, type RequestOrigin } from "./RequestAdmission.ts";
import { readAgentRuntimeBootstrap } from "./Bootstrap.ts";
import { encodeJsonLine, jsonLines } from "./JsonLines.ts";
import { startRuntimeWatchdog } from "../platform/node/RuntimeWatchdog.ts";
import * as ServerConfig from "../config.ts";
import * as NodePathLayer from "@effect/platform-node/NodePath";
import type { AgentRuntimeConfiguration, AgentRuntimeNotification } from "./Interface.ts";
import {
  AGENT_RUNTIME_END_WITHIN_MS,
  type AgentRuntimeStartupFailureFrame,
} from "./ProcessLifecycle.ts";

export async function runAgentRuntimeProcess(): Promise<void> {
  const argument = (name: string): string | undefined => {
    const index = process.argv.indexOf(name);
    return index < 0 ? undefined : process.argv[index + 1];
  };
  const home = argument("--home");
  if (home === undefined || !NodePath.isAbsolute(home)) {
    process.stderr.write("An absolute --home is required for Agent Runtime.\n");
    process.exitCode = 1;
  } else {
    const healthFd = Number(argument("--health-fd"));
    const healthInterval = Number(argument("--health-interval-ms"));
    // Starts before anything that can block, so even a slow start is measured.
    const watchdog = startRuntimeWatchdog({
      healthFd: Number.isInteger(healthFd) && healthFd > 2 ? healthFd : null,
      intervalMs: Number.isInteger(healthInterval) && healthInterval > 0 ? healthInterval : 1_000,
      stallLogPath: NodePath.join(
        Effect.runSync(
          ServerConfig.deriveServerPaths(home, undefined, { baseDirIsExplicit: true }).pipe(
            Effect.provide(NodePathLayer.layer),
          ),
        ).logsDir,
        "event-loop-stalls.log",
      ),
      endWithinMs: AGENT_RUNTIME_END_WITHIN_MS,
    });
    const lines = jsonLines(process.stdin);
    // Every frame goes to the Host over stdout. Once that pipe breaks, no request can be
    // answered: stop as on stdin EOF, releasing the runtime home, rather than crash on the
    // stream's unhandled error event. A failed write still rejects its own frame.
    let hostLost = () => {};
    process.stdout.on("error", () => hostLost());
    const write = (value: unknown): Promise<void> =>
      new Promise((resolve, reject) => {
        process.stdout.write(encodeJsonLine(value), (error) => {
          if (error) reject(error);
          else resolve();
        });
      });
    const reportStartupFailure = (reason: AgentRuntimeStartupFailureFrame["reason"]) =>
      write({ type: "startup-failed", reason } satisfies AgentRuntimeStartupFailureFrame).catch(
        () => undefined,
      );
    let bootstrap: Awaited<ReturnType<typeof readAgentRuntimeBootstrap>>;
    try {
      bootstrap = await readAgentRuntimeBootstrap(lines);
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      await reportStartupFailure("bootstrap-rejected");
      process.exitCode = 1;
      process.stdin.destroy();
      return;
    }
    const configuration: AgentRuntimeConfiguration = {
      home,
      cwd: argument("--cwd") ?? process.cwd(),
      ...bootstrap,
    };
    const notify = (notification: AgentRuntimeNotification) =>
      Effect.tryPromise(() => write(notification)).pipe(Effect.orDie);
    const configuredLevel = process.env.NODEX_LOG_LEVEL?.trim().toLowerCase();
    const minimumLogLevel =
      configuredLevel === "silent"
        ? "None"
        : (LogLevel.values.find((level) => level.toLowerCase() === configuredLevel) ?? "Info");
    const runtime = ManagedRuntime.make(
      Application.layer(configuration, notify).pipe(
        Layer.provideMerge(Logger.layer([Logger.withConsoleError(Logger.formatLogFmt)])),
        Layer.provideMerge(Layer.succeed(References.MinimumLogLevel, minimumLogLevel)),
      ),
    );
    let ready = false;
    let closing = false;
    let disposal: Promise<void> | undefined;
    const dispose = () => {
      closing = true;
      process.stdin.destroy();
      watchdog.ending();
      disposal ??= runtime.dispose();
      return disposal;
    };
    hostLost = () => {
      void dispose();
    };
    process.once("SIGTERM", () => {
      void dispose();
    });
    process.once("SIGINT", () => {
      void dispose();
    });
    let admission: ReturnType<typeof makeRequestAdmission> | undefined;
    // The Host is the origin of every request on the private pipe.
    const host: RequestOrigin = { key: "host", reply: write };
    try {
      const service = await runtime.runPromise(AgentRuntime);
      const bridge = await runtime.runPromise(HostBridge);
      const readers = await runtime.runPromise(Readers);
      const requests = makeRequestAdmission({
        start: (request, origin, cancellable) => {
          const controller = cancellable ? new AbortController() : undefined;
          const work = runtime.runPromise(service.handle(request, origin.client), {
            signal: controller?.signal,
          });
          const shutdown = (request as { readonly method?: unknown } | null)?.method === "shutdown";
          return {
            result: shutdown
              ? work.then(async (output) => {
                  await dispose();
                  return output;
                })
              : work,
            cancel: controller ? () => controller.abort() : undefined,
          };
        },
        closing: () => closing,
        // Only the Host's pipe rejects a reply; without it no request can be answered.
        lost: (error) => {
          process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
          return dispose();
        },
        report: watchdog.queue,
      });
      admission = requests;
      await runtime.runPromise(
        readers.attach({
          runtimeId: service.identity.runtimeId,
          runtimeGeneration: service.identity.runtimeGeneration,
          admission: requests,
        }),
      );
      await write({ type: "ready", identity: service.identity });
      ready = true;
      for await (const line of { [Symbol.asyncIterator]: () => lines }) {
        let request: { readonly id?: string; readonly type?: string; readonly method?: string };
        try {
          request = JSON.parse(line);
        } catch (error) {
          await write({ id: "", success: false, error: { message: String(error) } });
          continue;
        }
        // Replies bypass the bounded command queue; commands may be waiting for these replies.
        if (request?.type === "host.result") {
          try {
            await runtime.runPromise(bridge.accept(request));
          } catch (error) {
            process.stderr.write(
              `Invalid host reply: ${error instanceof Error ? error.message : String(error)}\n`,
            );
          }
          continue;
        }
        // Cancellation bypasses the queue, including when every active slot is occupied.
        if (request?.type === "request.cancel" && typeof request.id === "string") {
          await requests.cancel(request.id, host);
          continue;
        }
        if (request?.method === "shutdown") {
          closing = true;
          requests.launch(request, host);
          continue;
        }
        await requests.submit(request, host);
      }
    } catch (error) {
      // Closing stdin interrupts its pending byte read when the Host keeps the pipe open.
      if (
        closing &&
        Schema.is(Schema.Struct({ code: Schema.Literal("ERR_STREAM_PREMATURE_CLOSE") }))(error)
      )
        return;
      process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
      if (error instanceof RuntimeHomeLeaseError && error.retryable) {
        const owner = error.conflict;
        await write({
          type: "runtime-home-busy",
          pid: owner?.pid ?? null,
          startedAt: owner?.startedAt ?? null,
        }).catch(() => undefined);
      } else if (!ready && !closing) {
        await reportStartupFailure("initialization-failed");
      }
      process.exitCode = 1;
    } finally {
      await dispose();
      await admission?.settled();
    }
  }
}
