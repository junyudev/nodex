import { rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { nodeBuildOptimizationArguments } from "../config/node-build-optimization";
import { bundleAgentRuntime } from "./build-agent-runtime";
import { runVitePlus } from "./vite-plus-command";

const scriptPath = fileURLToPath(import.meta.url);

/** Bundles Electron's processes and the Node programs that ship beside Main. */
export function bundleElectronApplication(root: string): void {
  const run = (command: string, ...arguments_: readonly string[]) =>
    runVitePlus(["exec", command, ...arguments_], { cwd: root });
  const bundleProgram = (entry: string, format: string, target: string, output: string) =>
    run(
      "esbuild",
      entry,
      "--bundle",
      "--platform=node",
      `--format=${format}`,
      `--target=${target}`,
      ...nodeBuildOptimizationArguments("production"),
      `--outfile=${output}`,
    );
  run("electron-vite", "build", "--config", "config/electron.vite.config.ts", "--logLevel", "warn");
  // SSH hosts cannot load Electron's split Main chunks or its local
  // node_modules tree. Ship one content-addressable, dependency-contained Node
  // worker that can be copied to a trusted remote login over stdin.
  bundleProgram(
    "src/main/worktree-worker/stdio-entry.ts",
    "cjs",
    "node20",
    "out/main/remote-worktree-worker.cjs",
  );
  // The application MCP process uses bundled Node outside Electron, so its
  // entrypoint must contain its complete JavaScript dependency closure.
  bundleProgram(
    "packages/nodex-app-tools-mcp/src/main.ts",
    "esm",
    "node24",
    "out/main/app-tools/server.mjs",
  );
}

/**
 * Bundles all of the application's own JavaScript as a production build does, without the native
 * parts and packages it loads from beside itself. The result is for checking, not for running.
 */
if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  const root = path.resolve(path.dirname(scriptPath), "..");
  const agentRuntime = path.join(root, "out/agent-runtime");
  bundleElectronApplication(root);
  rmSync(agentRuntime, { force: true, recursive: true });
  bundleAgentRuntime({ root, mode: "production", output: agentRuntime });
}
