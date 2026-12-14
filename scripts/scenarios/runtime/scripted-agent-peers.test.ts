import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { afterAll, describe, expect, test } from "vite-plus/test";
import { ProviderDriverKind } from "../../../packages/agent-runtime/vendor/contracts/src/providerInstance";
import { parseGenericCliVersion } from "../../../packages/agent-runtime/vendor/provider-core/src/server/snapshotProbe";
import {
  BUNDLED_CLAUDE_MODEL_CATALOG,
  resolveClaudeUpdateRequiredModels,
} from "../../../packages/agent-runtime/src/provider/ClaudeModelCatalog";
import { BUNDLED_MODEL_MANIFEST } from "../../../packages/agent-runtime/src/provider/ModelManifest";
import { resolveProviderCompatibility } from "../../../packages/agent-runtime/src/provider/providerCompatibility";
import { installScriptedAgentPeer, type ScriptedAgentPeer } from "./scripted-agent-peer";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nodex-scripted-peers-"));
afterAll(() => fs.rmSync(directory, { recursive: true, force: true }));

/** Installs a peer the way scenarios do and reads its version the way Nodex probes it. */
const reportedVersion = (executable: string, peer: ScriptedAgentPeer) =>
  parseGenericCliVersion(
    execFileSync(installScriptedAgentPeer(path.join(directory, executable), peer), ["--version"], {
      encoding: "utf8",
    }),
  );

// Scripted peers are shebang executables for the POSIX hosts that run scenarios; Windows cannot
// execute them directly.
const onWindows = process.platform === "win32";

// Manual Electron specs drive these peers; a compatibility floor that left them behind would
// otherwise surface only as a model picker with nothing to choose, long after the floor moved.
// Skipped on Windows: the peers are POSIX shebang executables.
describe.skipIf(onWindows)("scripted Agent peers stand in for releases this Nodex runs", () => {
  test.each([
    ["claude", "scripted-claude-agent.mjs"],
    ["claude-cross-provider", "cross-provider-peer.mjs"],
  ] as const)("%s runs every current Claude model", (executable, peer) => {
    const version = reportedVersion(executable, peer);
    expect(
      resolveProviderCompatibility(
        BUNDLED_MODEL_MANIFEST.compatibility,
        ProviderDriverKind.make("claudeAgent"),
        version,
      )?.status,
    ).toBe("supported");
    expect(resolveClaudeUpdateRequiredModels(BUNDLED_CLAUDE_MODEL_CATALOG, version)).toEqual([]);
  });

  test.each([
    ["codex", "cross-provider-peer.mjs", "codex"],
    ["opencode", "scripted-opencode-agent.mjs", "opencode"],
  ] as const)("%s is never rated incompatible", (executable, peer, driver) => {
    const version = reportedVersion(executable, peer);
    expect(version).not.toBeNull();
    expect(
      resolveProviderCompatibility(
        BUNDLED_MODEL_MANIFEST.compatibility,
        ProviderDriverKind.make(driver),
        version,
      )?.status ?? "supported",
    ).toMatch(/^(?:supported|graceful)$/u);
  });
});

// The Agent SDK holds a session's first prompt until Claude Code confirms the launch fields it read
// from initialize, such as the MCP servers that carry Nodex's tools, and ends it otherwise.
// Skipped on Windows: the peers are POSIX shebang executables.
describe.skipIf(onWindows)("the Agent SDK Nodex ships runs the scripted Claude peers", () => {
  test.each(["scripted-claude-agent.mjs", "cross-provider-peer.mjs"] as const)(
    "%s takes a prompt sent with MCP servers and hooks",
    async (peer) => {
      const home = fs.mkdtempSync(path.join(directory, "sdk-"));
      fs.writeFileSync(path.join(home, "plan.json"), "{}");
      const executable = installScriptedAgentPeer(path.join(home, "claude"), peer, {
        CLAUDE_CONFIG_DIR: path.join(home, "config"),
        NODEX_TEST_CROSS_PROVIDER_HOME: home,
      });
      const messages = [];
      for await (const message of query({
        prompt: "Verify handoff through the Agent SDK",
        options: {
          pathToClaudeCodeExecutable: executable,
          cwd: home,
          mcpServers: { nodex_app: { type: "http", url: "http://127.0.0.1:9/mcp" } },
          hooks: { PreToolUse: [{ matcher: "mcp__nodex_app__.*", hooks: [async () => ({})] }] },
        },
      }))
        messages.push(message);
      expect(messages.at(-1)).toMatchObject({ type: "result", subtype: "success" });
    },
  );
});
