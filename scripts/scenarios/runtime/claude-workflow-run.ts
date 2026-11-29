import fs from "node:fs";
import path from "node:path";
import { updateAgentProfiles } from "../../../src/main/settings/application-settings-persistence";
import type { ScenarioManifest } from "../contracts";
import { prepareScenarioCodexAppServerRuntimeSync } from "./agent-runtime-fixture";
import {
  installScriptedPeer,
  scriptedClaudeProfile,
  scriptedClaudeSelection,
  scriptedRuntimeRoot,
  scriptedRuntimeSettings,
  scriptedRuntimeSource,
  seedScriptedComposerChoices,
} from "./scripted-claude";

/** Install the credential-free peers before Electron opens the seeded Profile. */
export async function prepareClaudeWorkflowRunRuntime(input: {
  readonly nodexHome: string;
  readonly spaceId: string;
  readonly manifest: ScenarioManifest;
  readonly clock?: "manual" | "realtime";
}): Promise<void> {
  const releaseSession = input.manifest.entityIdsByKey?.releaseSession;
  const docsSession = input.manifest.entityIdsByKey?.docsSession;
  if (!releaseSession || !docsSession) throw new Error("Lumen Session identities missing");
  const root = scriptedRuntimeRoot(input.nodexHome);
  fs.mkdirSync(path.join(root, "gates"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "plan.json"),
    JSON.stringify({ scenario: "workflow", clock: input.clock ?? "realtime" }),
  );
  for (const source of ["claude-workflow-peer.mjs", "claude-workflow-scenes.mjs"]) {
    fs.copyFileSync(scriptedRuntimeSource(source), path.join(root, source));
  }
  const release = scriptedClaudeProfile(root, "lumen-claude");
  const docs = scriptedClaudeProfile(root, "lumen-claude-docs", "claude-docs");
  installScriptedPeer(root, "claude", "cross-provider-peer.mjs");
  installScriptedPeer(root, "claude-docs", "cross-provider-peer.mjs");
  const codex = installScriptedPeer(root, "codex", "cross-provider-peer.mjs");
  prepareScenarioCodexAppServerRuntimeSync(root, codex);
  updateAgentProfiles(
    { driver: "claudeAgent", instances: [release, docs] },
    scriptedRuntimeSettings(input.nodexHome),
  );
  await seedScriptedComposerChoices(input, [
    [releaseSession, scriptedClaudeSelection(release.id)],
    [docsSession, scriptedClaudeSelection(docs.id)],
  ]);
}
