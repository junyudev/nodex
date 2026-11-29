import fs from "node:fs";
import path from "node:path";
import type { output } from "zod";
import { makePersistedAtomStore } from "../../../src/main/local-store/persisted-atoms";
import type { ApplicationSettingsDocumentSource } from "../../../src/main/settings/application-settings-persistence";
import {
  AGENT_RUNTIME_COMPOSER_CHOICES_STORAGE_KEY,
  agentRuntimeChoiceKey,
  AgentRuntimeComposerChoiceSchema,
  AgentRuntimeComposerSelectionSchema,
} from "../../../src/shared/agent-runtime-composer-choice-storage";
import type { AgentProfileInput } from "../../../src/shared/agents/profiles";
import { spaceStorageKeyFor } from "../../../src/shared/space-personal-state";
import type { ScenarioManifest } from "../contracts";

export const scriptedRuntimeRoot = (nodexHome: string): string =>
  path.join(path.dirname(nodexHome), "scripted-agent-runtime");

export const scriptedRuntimeSource = (name: string): string =>
  path.resolve("scripts/scenarios/runtime", name);

export function installScriptedPeer(root: string, name: string, source: string): string {
  const executable = path.join(root, name);
  const body = fs.readFileSync(scriptedRuntimeSource(source), "utf8").replace(/^#![^\n]*\n/u, "");
  fs.writeFileSync(
    executable,
    `#!${process.execPath}\nprocess.env.NODEX_TEST_CROSS_PROVIDER_HOME = ${JSON.stringify(root)};\n${body}`,
    { mode: 0o755 },
  );
  return executable;
}

export const scriptedRuntimeSettings = (nodexHome: string): ApplicationSettingsDocumentSource => ({
  settingsPath: path.join(nodexHome, "config.toml"),
  environment: {},
});

export const scriptedClaudeProfile = (
  root: string,
  id: string,
  binaryName = "claude",
): AgentProfileInput<"claudeAgent"> => ({
  driver: "claudeAgent",
  settings: { configDirectory: path.join(root, "claude-home"), customModels: [] },
  id,
  displayName: "Claude Code",
  enabled: true,
  binaryPath: path.join(root, binaryName),
  environment: [],
});

type ComposerSelection = output<typeof AgentRuntimeComposerSelectionSchema>;

export const scriptedClaudeSelection = (instanceId: string): ComposerSelection => ({
  binding: { driver: "claudeAgent", instanceId },
  model: "claude-opus-5-5",
  options: [{ id: "effort", value: "high" }],
});

export async function seedScriptedComposerChoices(
  input: { nodexHome: string; spaceId: string; manifest: ScenarioManifest },
  choices: ReadonlyArray<readonly [sessionId: string, selection: ComposerSelection]>,
): Promise<void> {
  const atoms = makePersistedAtomStore(input.nodexHome);
  // Personal Space windows use the Core Library identity and an empty Member coordinate.
  atoms.update({
    key: spaceStorageKeyFor(
      { spaceId: input.spaceId, memberId: null },
      AGENT_RUNTIME_COMPOSER_CHOICES_STORAGE_KEY,
    ),
    value: Object.fromEntries(
      choices.map(([sessionId, selection]) => [
        agentRuntimeChoiceKey.draft(sessionId, input.manifest.projectId),
        AgentRuntimeComposerChoiceSchema.parse({ selection }),
      ]),
    ),
  });
  await atoms.whenDurable();
}
