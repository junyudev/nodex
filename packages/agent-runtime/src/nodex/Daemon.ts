import { GitDraftError } from "../textGeneration/GitDraftError.ts";
import { ModelPolicyError } from "./ModelPolicy.ts";
import * as Schema from "effect/Schema";
import { acpFailure } from "./AcpFailures.ts";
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
import { readAgentRuntimeBootstrap } from "./Bootstrap.ts";
import { encodeJsonLine, jsonLines } from "./JsonLines.ts";
import { agentRuntimeRequestClass, isAgentRuntimeCancellableRequest } from "./WatchedReads.ts";
import { startRuntimeWatchdog } from "../platform/node/RuntimeWatchdog.ts";
import * as ServerConfig from "../config.ts";
import * as NodePathLayer from "@effect/platform-node/NodePath";
import type {
  AgentRuntimeConfiguration,
  AgentRuntimeNotification,
  AgentRuntimeRequestClass,
} from "./Interface.ts";
import type { AgentRuntimeStartupFailureFrame } from "./ProcessLifecycle.ts";

/** The failure's own tag, so the host can tell engine errors apart without parsing text. */
const errorIdentity = (
  error: unknown,
): {
  readonly tag?: string;
  readonly reason?: string;
  readonly code?: string;
  readonly retryable?: boolean;
  readonly message?: string;
} => {
  let current = error;
  for (let depth = 0; depth < 16 && current instanceof Error; depth++, current = current.cause) {
    if (Schema.is(ModelPolicyError)(current) || Schema.is(GitDraftError)(current))
      return { tag: current._tag, code: current.code, message: current.message, retryable: false };
  }
  for (const candidate of [error, error instanceof Error ? error.cause : undefined])
    if (
      typeof candidate === "object" &&
      candidate !== null &&
      "_tag" in candidate &&
      typeof candidate._tag === "string"
    )
      return {
        tag: candidate._tag,
        ...("reason" in candidate && typeof candidate.reason === "string"
          ? { reason: candidate.reason }
          : {}),
      };
  return {};
};

export async function runAgentRuntimeProcess(): Promise<void> {
  /** Per request class. */
  const MAX_ACTIVE_REQUESTS = 32;
  const MAX_WAITING_REQUESTS = 128;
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
      disposal ??= runtime.dispose().finally(watchdog.stop);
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
    const active = new Set<Promise<void>>();
    // Each class has its own slots, so background work never holds the ones a person needs.
    const running: Record<AgentRuntimeRequestClass, number> = { interactive: 0, background: 0 };
    const waiting: unknown[] = [];
    const classOf = (request: unknown) =>
      agentRuntimeRequestClass((request as { readonly class?: unknown } | null)?.class);
    const nextWaiting = (requestClass: AgentRuntimeRequestClass) => {
      const index = waiting.findIndex((value) => classOf(value) === requestClass);
      return index < 0 ? undefined : waiting.splice(index, 1)[0];
    };
    // AbortSignals belong at this Node ingress; the Runtime owns scoped interruption below it.
    const cancellableRequests = new Map<string, AbortController>();
    try {
      const service = await runtime.runPromise(AgentRuntime);
      const bridge = await runtime.runPromise(HostBridge);
      await write({ type: "ready", identity: service.identity });
      ready = true;
      const observing = new Map<string, Promise<unknown>>();
      const isObservation = (method: string | undefined) =>
        method === "events.observe" || method === "execution.observe";
      const execute = async (request: unknown) => {
        const envelope = request as {
          readonly id?: string;
          readonly method?: string;
          readonly input?: { readonly subscriptionId?: unknown };
        };
        const abort =
          isAgentRuntimeCancellableRequest(envelope?.method) && typeof envelope.id === "string"
            ? new AbortController()
            : undefined;
        if (abort) cancellableRequests.set(envelope.id!, abort);
        try {
          const subscriptionId = envelope?.input?.subscriptionId;
          if (envelope?.method === "events.unobserve" && typeof subscriptionId === "string") {
            // An abandoned observe can still be queued or running when its release arrives.
            const queued = waiting.findIndex((value) => {
              const candidate = value as { readonly id?: string; readonly method?: string } | null;
              return candidate?.id === subscriptionId && isObservation(candidate.method);
            });
            if (queued >= 0) {
              waiting.splice(queued, 1);
              await write({
                id: subscriptionId,
                success: false,
                error: { message: "Observation cancelled" },
              });
            }
            await observing.get(subscriptionId)?.catch(() => {});
          }
          const operation = runtime.runPromise(service.handle(request), { signal: abort?.signal });
          const observeId = isObservation(envelope?.method) ? envelope.id : undefined;
          if (observeId !== undefined) observing.set(observeId, operation);
          const output = await operation.finally(() => {
            if (observeId !== undefined) observing.delete(observeId);
          });
          if (envelope?.method === "shutdown") await dispose();
          await write({ id: envelope?.id ?? "", success: true, output });
        } catch (error) {
          const identity = errorIdentity(error);
          const acp =
            envelope?.method?.startsWith("acp.") || envelope?.method?.startsWith("providers.auth.")
              ? acpFailure(error)
              : undefined;
          await write({
            id: envelope?.id ?? "",
            success: false,
            error: {
              message: acp?.message ?? (error instanceof Error ? error.message : String(error)),
              ...(acp ? { acp } : {}),
              ...identity,
            },
          });
        } finally {
          if (abort && cancellableRequests.get(envelope.id!) === abort)
            cancellableRequests.delete(envelope.id!);
        }
      };
      const launch = (request: unknown) => {
        const requestClass = classOf(request);
        running[requestClass] += 1;
        const task = execute(request)
          .catch((error) => {
            process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
            return dispose();
          })
          .finally(() => {
            active.delete(task);
            running[requestClass] -= 1;
            const next =
              closing || running[requestClass] >= MAX_ACTIVE_REQUESTS
                ? undefined
                : nextWaiting(requestClass);
            if (next !== undefined) launch(next);
            else watchdog.queue(active.size, waiting.length);
          });
        active.add(task);
        watchdog.queue(active.size, waiting.length);
      };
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
          cancellableRequests.get(request.id)?.abort();
          const index = waiting.findIndex((value) => {
            const queued = value as { readonly id?: string; readonly method?: string } | null;
            return queued?.id === request.id && isAgentRuntimeCancellableRequest(queued?.method);
          });
          if (index >= 0) {
            waiting.splice(index, 1);
            await write({
              id: request.id,
              success: false,
              error: { message: "Request cancelled" },
            });
          }
          continue;
        }
        // Observer release cannot be refused by the work queue, even when normal slots are full.
        if (request?.method === "events.unobserve") {
          launch(request);
          continue;
        }
        if (request?.method === "shutdown") {
          closing = true;
          launch(request);
          continue;
        }
        if (closing) {
          await write({
            id: request?.id ?? "",
            success: false,
            error: { message: "Agent Runtime is shutting down." },
          });
          continue;
        }
        if (running[classOf(request)] < MAX_ACTIVE_REQUESTS) {
          launch(request);
          continue;
        }
        if (waiting.length < MAX_WAITING_REQUESTS) {
          waiting.push(request);
          watchdog.queue(active.size, waiting.length);
          continue;
        }
        await write({
          id: request?.id ?? "",
          success: false,
          error: { message: "Agent Runtime command queue is full." },
        });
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
      await Promise.allSettled(active);
    }
  }
}
