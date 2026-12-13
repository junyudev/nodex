import fs from "node:fs";
import path from "node:path";
import { updateAgentProfiles } from "../../../src/main/settings/application-settings-persistence";
import type { ScenarioManifest } from "../contracts";
import { prepareScenarioCodexAppServerRuntimeSync } from "./agent-runtime-fixture";
import { installScriptedAgentPeer, scriptedRuntimeSource } from "./scripted-agent-peer";
import {
  scriptedClaudeProfile,
  scriptedClaudeSelection,
  scriptedRuntimeRoot,
  scriptedRuntimeSettings,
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
  const release = scriptedClaudeProfile(root, "lumen-claude");
  const docs = scriptedClaudeProfile(root, "lumen-claude-docs", "claude-docs");
  const environment = { NODEX_TEST_CROSS_PROVIDER_HOME: root };
  for (const name of ["claude", "claude-docs"])
    installScriptedAgentPeer(path.join(root, name), "cross-provider-peer.mjs", environment);
  prepareScenarioCodexAppServerRuntimeSync(
    root,
    scriptedRuntimeSource("cross-provider-peer.mjs"),
    undefined,
    environment,
  );
  updateAgentProfiles(
    { driver: "claudeAgent", instances: [release, docs] },
    scriptedRuntimeSettings(input.nodexHome),
  );
  await seedScriptedComposerChoices(input, [
    [releaseSession, scriptedClaudeSelection(release.id)],
    [docsSession, scriptedClaudeSelection(docs.id)],
  ]);
}
