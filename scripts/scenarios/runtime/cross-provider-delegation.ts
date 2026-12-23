import fs from "node:fs";
import path from "node:path";
import {
  getModelPolicy,
  updateAgentProfiles,
  updateModelPolicy,
} from "../../../src/main/settings/application-settings-persistence";
import { CODEX_BINDING } from "../../../src/shared/agents/codex";
import { setModelOn } from "../../../src/shared/model-policy";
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

export { scriptedRuntimeRoot as crossProviderRuntimeRoot } from "./scripted-claude";

/** Installed only in an owned seed home, before any Electron writer opens its local stores. */
export const prepareCrossProviderDelegationRuntime = async (input: {
  readonly nodexHome: string;
  readonly spaceId: string;
  readonly manifest: ScenarioManifest;
  readonly clock?: "manual" | "realtime";
}): Promise<void> => {
  const root = scriptedRuntimeRoot(input.nodexHome);
  fs.mkdirSync(path.join(root, "gates"), { recursive: true });
  const parentSession = input.manifest.entityIdsByKey?.parentSession;
  const releaseNotesSession = input.manifest.entityIdsByKey?.releaseNotesSession;
  if (!parentSession || !releaseNotesSession) throw new Error("Lumen Session identities missing");
  const claude = scriptedClaudeProfile(root, "lumen-claude");
  const openCodeBinding = { driver: "opencode", instanceId: "lumen-opencode" } as const;
  const openCodeModel = "opencode/glm-5.3-flash-free";
  const children = [
    {
      key: "webauthn",
      step: "Add the WebAuthn routes",
      title: "WebAuthn routes",
      durationMs: 12_000,
      task: "Add WebAuthn registration and assertion routes under app/api/auth/webauthn, with a challenge store that expires after five minutes. Leave password sign-in untouched.",
      target: {
        providerInstanceId: "codex",
        model: "gpt-6.1-sol",
        options: { reasoningEffort: "xhigh" },
      },
      file: "app/api/auth/webauthn/README.md",
      summary:
        "Added WebAuthn registration and assertion routes with five-minute challenges. Password sign-in is unchanged.",
    },
    {
      key: "credentials",
      step: "Migrate credentials for existing accounts",
      title: "Credentials migration",
      durationMs: 6_000,
      task: "Add a credentials table for passkeys and backfill a row for every existing account, in one reversible migration.",
      target: {
        providerInstanceId: "codex",
        model: "gpt-6.1-sol",
        options: { reasoningEffort: "high" },
      },
      file: "migrations/passkey-credentials.md",
      summary: "Added a reversible credentials migration with an account backfill.",
      followUp: {
        key: "credentials-down",
        durationMs: 5_000,
        task: "Also add a standalone down migration for rollback.",
        file: "migrations/passkey-credentials-down.md",
        summary: "Added a standalone down migration for rolling back passkey credentials.",
      },
    },
    {
      key: "docs",
      step: "Document passkey sign-in",
      title: "Passkey docs",
      durationMs: 20_000,
      task: "Document passkey sign-in for users and admins, and when the password fallback goes away.",
      target: {
        providerInstanceId: openCodeBinding.instanceId,
        model: openCodeModel,
      },
      file: "docs/passkeys.md",
      summary:
        "Documented passkey setup, recovery, and the password fallback rollout for users and admins.",
    },
    {
      key: "tests",
      step: "Cover sign-in with tests",
      title: "Sign-in tests",
      durationMs: 8_000,
      task: "Add sign-in tests for passkey registration, assertion, challenge expiry, and password fallback.",
      target: {
        providerInstanceId: "codex",
        model: "gpt-6.1-sol",
        options: { reasoningEffort: "high" },
      },
      file: "tests/passkey-plan.md",
      summary:
        "Sign-in tests failed: the fixture browser does not expose a WebAuthn authenticator.",
      fail: true,
    },
  ];
  fs.writeFileSync(
    path.join(root, "plan.json"),
    JSON.stringify(
      {
        scenario: "passkeys",
        clock: input.clock ?? "realtime",
        goal: "People can sign in to Lumen with a passkey, and passwords keep working.",
        ownStep: "Build the sign-in UI and session flow",
        lastStep: "Walk through sign-in end to end",
        children,
        parentSession,
        releaseNotesSession,
        manifest: input.manifest,
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(
    path.join(root, "scenario-manifest.json"),
    JSON.stringify(input.manifest, null, 2),
  );
  const environment = { NODEX_TEST_CROSS_PROVIDER_HOME: root };
  installScriptedAgentPeer(path.join(root, "claude"), "cross-provider-peer.mjs", environment);
  installScriptedAgentPeer(path.join(root, "opencode"), "scripted-opencode-agent.mjs", environment);
  prepareScenarioCodexAppServerRuntimeSync(
    root,
    scriptedRuntimeSource("cross-provider-peer.mjs"),
    undefined,
    environment,
  );
  const settings = scriptedRuntimeSettings(input.nodexHome);
  updateAgentProfiles({ driver: claude.driver, instances: [claude] }, settings);
  updateAgentProfiles(
    {
      driver: openCodeBinding.driver,
      instances: [
        {
          driver: openCodeBinding.driver,
          settings: { profileDirectory: path.join(root, "opencode-home"), serverUrl: null },
          id: openCodeBinding.instanceId,
          displayName: "OpenCode",
          enabled: true,
          binaryPath: path.join(root, "opencode"),
          environment: [],
        },
      ],
    },
    settings,
  );
  updateModelPolicy(
    setModelOn(getModelPolicy(settings), openCodeBinding, openCodeModel, true),
    settings,
  );
  await seedScriptedComposerChoices(input, [
    [parentSession, scriptedClaudeSelection(claude.id)],
    [
      releaseNotesSession,
      {
        binding: CODEX_BINDING,
        model: "gpt-6.1-sol",
        options: [{ id: "reasoningEffort", value: "high" }],
      },
    ],
  ]);
};
