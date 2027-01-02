import { fileURLToPath } from "node:url";
import * as Effect from "effect/Effect";
import type { acquireAgentRuntimeProcess } from "./AgentRuntimeProcess";

type Host = Parameters<typeof acquireAgentRuntimeProcess>[0]["host"];

/** Node options reach the execution process only as arguments, never from its environment. */
export const sourceNodeArguments = [`--import=${import.meta.resolve("tsx")}`] as const;

/** Runs Agent execution from source instead of its built bundle. */
export const agentRuntimeSourceLaunch = {
  executable: process.execPath,
  entryPath: fileURLToPath(
    new URL("../../../../packages/agent-runtime/src/nodex/entry.ts", import.meta.url),
  ),
  nodeArguments: sourceNodeArguments,
} as const;

/** A Host without Mods: a message passes its check as it was sent, and `host` answers the rest. */
export const hostWithoutMods =
  (host: Host): Host =>
  (request) =>
    request.operation === "message.check"
      ? Effect.succeed({ text: request.message.text, parts: request.message.parts })
      : host(request);
