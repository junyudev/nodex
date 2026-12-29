// @effect-diagnostics nodeBuiltinImport:off -- owns the signed Desktop Tool stdio process boundary
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import {
  Client,
  ReadBuffer,
  isJSONRPCErrorResponse,
  isJSONRPCResultResponse,
  serializeMessage,
  type JSONRPCMessage,
  type RequestId,
  type Transport,
} from "@modelcontextprotocol/client";
import type { ElicitRequest, ElicitResult } from "@modelcontextprotocol/sdk/types.js";
import type { HostDesktopTools } from "@nodex/provider-core/server/ExecutionHost";

import { spawnDesktopReplProcess } from "./ReplProcess.ts";

/** The protocol revision whose requests can name the chat they belong to. */
const leaseProtocol = "2026-07-28";
const leaseExtension = "codex/connection-lease";

export interface ReplOptions {
  readonly home: string;
  readonly server: HostDesktopTools["server"];
  readonly environment: NodeJS.ProcessEnv;
  readonly cwd: string | null;
  /** Whether several chats lease this REPL. Otherwise one chat owns the process. */
  readonly shared: boolean;
  readonly elicit: (params: ElicitRequest["params"], signal: AbortSignal) => Promise<ElicitResult>;
}

/**
 * MCP's stock stdio transport adds ambient environment defaults and only kills its direct
 * child. This boundary owns MCP framing and closes the host launch tree through a POSIX
 * process group or the Windows launcher’s kill-on-close job.
 */
function desktopToolTransport(
  options: ReplOptions,
): Transport & { readonly scratchRoot: string | undefined } {
  let child: ChildProcessWithoutNullStreams | undefined;
  let stop: (() => Promise<void>) | undefined;
  let scratchRoot: string | undefined;
  let closing: Promise<void> | undefined;
  let notifiedClosed = false;
  let cancelTimedOut = false;
  const notifyClosed = () => {
    if (notifiedClosed) return;
    notifiedClosed = true;
    transport.onclose?.();
  };
  // An oversized message ends the process, and other chats may share it. One result can carry
  // several screenshots, so leave them room.
  const buffer = new ReadBuffer({ maxBufferSize: 256 * 1024 * 1024 });
  const cancellationAcks = new Map<RequestId, { done: Promise<void>; resolve: () => void }>();
  const windows = process.platform === "win32";
  const transport: Transport & { readonly scratchRoot: string | undefined } = {
    get scratchRoot() {
      return scratchRoot;
    },
    async start() {
      const launched = await spawnDesktopReplProcess(options.home, {
        command: options.server.command,
        args: options.server.args,
        cwd: options.cwd ?? undefined,
        // Windows launches in a closed environment: only what the host declared.
        env: windows ? options.server.env : { ...options.environment, ...options.server.env },
      });
      // A close that arrived during the launch found nothing to stop.
      if (closing) {
        await launched.stop();
        throw new Error("Desktop Tool transport closed");
      }
      child = launched.child;
      stop = launched.stop;
      scratchRoot = launched.scratchRoot;
      // Runtime diagnostics can contain code or private configuration; never relay stderr.
      child.stderr.resume();
      child.stdin.on("error", (error) => transport.onerror?.(error));
      child.stdout.on("error", (error) => transport.onerror?.(error));
      child.stdout.on("data", (chunk: Buffer) => {
        try {
          buffer.append(chunk);
          for (
            let message = buffer.readMessage();
            message !== null;
            message = buffer.readMessage()
          ) {
            if (
              (isJSONRPCResultResponse(message) || isJSONRPCErrorResponse(message)) &&
              message.id !== undefined
            ) {
              cancellationAcks.get(message.id)?.resolve();
              cancellationAcks.delete(message.id);
            }
            // The REPL answers lease requests with a bare object, which the client refuses.
            if (options.shared && isJSONRPCResultResponse(message))
              message.result = { resultType: "complete", ...message.result };
            transport.onmessage?.(message);
          }
        } catch {
          transport.onerror?.(new Error("Invalid Desktop Tool MCP message"));
          void transport.close();
        }
      });
      void launched.exit.then(() => {
        notifyClosed();
        void transport.close();
      });
      await launched.spawned;
    },
    send(message: JSONRPCMessage) {
      return new Promise<void>((resolve, reject) => {
        if (!child || closing) return reject(new Error("Desktop Tool transport closed"));
        // A shared REPL never answers a cancelled request.
        if (
          !options.shared &&
          "method" in message &&
          message.method === "notifications/cancelled"
        ) {
          const id = message.params?.requestId;
          if (typeof id === "string" || typeof id === "number") {
            let acknowledge = () => {};
            const done = new Promise<void>((resolve) => {
              acknowledge = resolve;
            });
            const ack = { done, resolve: acknowledge };
            cancellationAcks.set(id, ack);
            if (windows) {
              void Promise.race([done, delay(1_000)]).then(() => {
                if (closing || cancellationAcks.get(id) !== ack) return;
                cancelTimedOut = true;
                void transport.close();
              });
            }
            // Never retain acknowledgments forever if a crashed child cannot answer.
            if (cancellationAcks.size > 64)
              cancellationAcks.delete(cancellationAcks.keys().next().value!);
          }
        }
        child.stdin.write(serializeMessage(message), (error) =>
          error ? reject(error) : resolve(),
        );
      });
    },
    close() {
      if (closing) return closing;
      closing = Promise.resolve().then(async () => {
        // Cancellation notifications are written before close. EOF alone leaves active kernels
        // alive, so the process owner ends the whole tree.
        if (!cancelTimedOut && cancellationAcks.size > 0) {
          await Promise.race([
            Promise.all([...cancellationAcks.values()].map((ack) => ack.done)),
            delay(1_000),
          ]);
        }
        cancellationAcks.clear();
        child?.stdin.end();
        try {
          await stop?.();
        } finally {
          buffer.clear();
          notifyClosed();
        }
      });
      return closing;
    },
  };
  return transport;
}

/** One launched REPL and the client that speaks to it. It never restarts. */
export function connectRepl(options: ReplOptions) {
  const transport = desktopToolTransport(options);
  const gone = new AbortController();
  // The client chains this callback, so requests that fail with the process find it gone.
  // oxlint-disable-next-line unicorn/prefer-add-event-listener -- MCP transports use a callback
  transport.onclose = () => gone.abort();
  const client = new Client(
    { name: "nodex-desktop-tools", version: "1" },
    {
      capabilities: {
        elicitation: { form: {} },
        ...(options.shared ? { extensions: { [leaseExtension]: {} } } : {}),
      },
      versionNegotiation: { mode: options.shared ? { pin: leaseProtocol } : "legacy" },
    },
  );
  // Only an unshared REPL asks this way. A shared one asks through the result of the call.
  client.setRequestHandler("elicitation/create", (request, { mcpReq }) =>
    options.elicit(request.params as ElicitRequest["params"], mcpReq.signal),
  );
  const ready = client.connect(transport, { timeout: 30_000 }).catch((error: unknown) => {
    void transport.close();
    throw error;
  });
  // A REPL closed while it starts must not surface as an unhandled rejection.
  ready.catch(() => {});
  return {
    client,
    ready,
    live: () => !gone.signal.aborted,
    gone: gone.signal,
    scratchRoot: () => transport.scratchRoot,
    /** Stops the process tree and removes its scratch directory. */
    close: () => {
      gone.abort();
      return transport.close();
    },
  };
}
