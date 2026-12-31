import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import {
  AGENT_RUNTIME_NATIVE_BUILD_TIMEOUT_MS,
  agentRuntimeNativeBuildEnvironment,
  materializeAgentRuntimeNative,
} from "./agent-runtime-native";
import { verifyWindowsArchitectureClosure } from "./windows-pe.mjs";

vi.mock("./standalone-node-runtime", () => ({
  assertStandaloneNodeRuntime: () => ({
    executable: process.execPath,
    version: process.versions.node,
  }),
}));

test.skipIf(process.platform !== "win32")(
  "loads a private matching Windows N-API closure independently of Electron",
  () => {
    const root = mkdtempSync(join(tmpdir(), "nodex-windows-pty-"));
    const require = createRequire(import.meta.url);
    try {
      writeFileSync(join(root, "package.json"), "{}");
      writeFileSync(join(root, "pnpm-lock.yaml"), "fixture");
      mkdirSync(join(root, "node_modules"));
      for (const name of ["node-pty", "node-gyp"])
        symlinkSync(
          dirname(require.resolve(`${name}/package.json`)),
          join(root, "node_modules", name),
          "junction",
        );
      const native = materializeAgentRuntimeNative(root);
      expect(native.node.architecture).toBe(process.arch);
      expect(materializeAgentRuntimeNative(root)).toEqual(native);
      const files = verifyWindowsArchitectureClosure(
        native.packageRoot,
        process.arch as "x64" | "arm64",
        { nodeHost: process.execPath },
      );
      expect(files).toEqual(
        expect.arrayContaining([
          "build/Release/conpty/OpenConsole.exe",
          "build/Release/conpty/conpty.dll",
          "build/Release/winpty-agent.exe",
          "build/Release/winpty.dll",
        ]),
      );
      execFileSync(process.execPath, ["-e", "require(process.argv[1])", native.packageRoot]);
      const environment = agentRuntimeNativeBuildEnvironment(native.node, {
        PATH: "other",
        npm_config_runtime: "electron",
        NODE_OPTIONS: "--require=foreign.cjs",
      });
      expect(environment.npm_config_runtime).toBeUndefined();
      expect(environment.NODE_OPTIONS).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  AGENT_RUNTIME_NATIVE_BUILD_TIMEOUT_MS,
);
