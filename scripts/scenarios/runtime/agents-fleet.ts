import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  updateAgentProfiles,
  updateAgentRuntimeSettings,
} from "../../../src/main/settings/application-settings-persistence";
import type { AgentRuntimeLaunch } from "../../../src/shared/agent-runtime-api";
import { createUuidV7 } from "../../../src/shared/uuid-v7";
import type { ScenarioManifest } from "../contracts";
import { FLEET_SCENARIO_ID, fleetChats, fleetId, fleetWork } from "../scenarios/agents-fleet";
import { prepareScenarioCodexAppServerRuntimeSync } from "./agent-runtime-fixture";
import { installScriptedAgentPeer, scriptedRuntimeSource } from "./scripted-agent-peer";
import {
  scriptedClaudeProfile,
  scriptedRuntimeRoot,
  scriptedRuntimeSettings,
} from "./scripted-claude";

const models = {
  claude: {
    instanceId: "fleet-claude",
    model: "claude-opus-5-5",
    options: [{ id: "effort", value: "high" }],
  },
  codex: {
    instanceId: "codex",
    model: "gpt-6.1-sol",
    options: [{ id: "reasoningEffort", value: "high" }],
  },
};

export function prepareFleet(nodexHome: string, manifest: ScenarioManifest) {
  const root = scriptedRuntimeRoot(nodexHome);
  fs.mkdirSync(root, { recursive: true });
  const plan = {
    scenario: "fleet",
    clock: "manual",
    chats: fleetChats,
    work: fleetWork,
    models,
    relay: fleetId(manifest, "Relay"),
  };
  fs.writeFileSync(path.join(root, "plan.json"), JSON.stringify(plan));
  const environment = { NODEX_TEST_CROSS_PROVIDER_HOME: root };
  installScriptedAgentPeer(path.join(root, "claude"), "cross-provider-peer.mjs", environment);
  prepareScenarioCodexAppServerRuntimeSync(
    root,
    scriptedRuntimeSource("cross-provider-peer.mjs"),
    undefined,
    environment,
  );
  const settings = scriptedRuntimeSettings(nodexHome);
  updateAgentProfiles(
    { driver: "claudeAgent", instances: [scriptedClaudeProfile(root, models.claude.instanceId)] },
    settings,
  );
  // The throughput investigation starts two automatic chats. Only the first can run.
  updateAgentRuntimeSettings({ automaticWorkAtOnce: 1 }, settings);
}

// The Core seed runs before Electron. Only the workbench can launch live, supervised Runs.
export async function launchFleet(home: string, manifest: ScenarioManifest, signal: AbortSignal) {
  const { discoverTarget, withWorkbench } = await import("../../capture");
  // Electron can spend minutes compiling before it publishes the endpoint.
  // Supervision aborts this wait if the development instance exits.
  const discover = async () => {
    while (true) {
      signal.throwIfAborted();
      try {
        return await discoverTarget(home);
      } catch {
        await delay(500, undefined, { signal });
      }
    }
  };
  const target = await discover();
  if (target.seed !== FLEET_SCENARIO_ID) throw new Error("Expected a scripted fleet home");
  await withWorkbench(target, async (page) => {
    const { waitForNodexWindowInitialization } = await import("../harness/electron-e2e-harness");
    await waitForNodexWindowInitialization(page);
    for (const chat of fleetChats) {
      signal.throwIfAborted();
      const result = await page.evaluate(
        async (input) => window.api!.invoke("agent-runtime:session:launch", input),
        {
          sessionId: fleetId(manifest, chat.title),
          launchId: createUuidV7(),
          acceptedAt: Date.now(),
          projectId: chat.project ? fleetId(manifest, chat.project) : null,
          title: chat.title,
          interactionMode: "default" as const,
          runtimeMode: "approval-required" as const,
          modelSelection: models[chat.agent],
          message: { messageId: createUuidV7(), text: chat.title },
        } satisfies AgentRuntimeLaunch,
      );
      if (typeof result !== "object" || result === null || !("threadId" in result))
        throw new Error(`Fleet launch failed for ${chat.title}: ${JSON.stringify(result)}`);
    }
    console.log("Fleet chats launched. Open Aerial view from the Library Inbox.");
  });
}
