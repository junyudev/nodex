import { fileURLToPath } from "node:url";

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
