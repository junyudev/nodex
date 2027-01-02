// @effect-diagnostics nodeBuiltinImport:off
import { Console } from "node:console";
import { workerData } from "node:worker_threads";
import { restoreChildNodeOptions } from "./NodeStartup.ts";

// Standard output carries the Host protocol, so every diagnostic shares stderr, including native SDK
// helpers loaded below. Both steps run before any engine module loads or starts a child.
globalThis.console = new Console({ stdout: process.stderr, stderr: process.stderr });
restoreChildNodeOptions(process.env);

/** Internal ACP tool helpers stay off the full engine startup path. */
const command = process.argv[2];
if (workerData?.kind === "session-search-index") {
  const { runSessionSearchWorker } = await import("../persistence/SessionSearchWorkerEntry.ts");
  await runSessionSearchWorker(workerData.filename);
} else if (workerData?.kind === "external-history") {
  const { runExternalHistoryWorker } =
    await import("../external-history/ExternalHistoryWorkerEntry.ts");
  await runExternalHistoryWorker(workerData);
} else if (command === "acp-mcp-bridge" || command === "acp-mcp-call") {
  const { runAcpMcpCliFastPath } = await import("../mcp/AcpMcpStdioBridge.ts");
  await runAcpMcpCliFastPath(command, process.argv.slice(3));
} else {
  const { runAgentRuntimeProcess } = await import("./Daemon.ts");
  await runAgentRuntimeProcess();
  // The Runtime closed everything it owns. A timer or connection a library left behind must not
  // keep the process running with nobody to answer to.
  process.exit();
}
