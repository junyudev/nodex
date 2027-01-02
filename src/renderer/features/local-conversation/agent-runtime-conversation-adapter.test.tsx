import { questionDraftStore } from "./question-draft-store";
import { act, fireEvent, render, renderHook, waitFor } from "@testing-library/react";
import { StrictMode, useEffect, useState, type PropsWithChildren } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type {
  AgentHistoryPage,
  AgentSnapshot,
  AgentTurnItem,
} from "@nodex/agent-runtime/contracts";
import type { AgentRuntimeSessionEvent } from "../../../shared/agent-runtime-api";
import type { PersistedAtomMutation } from "../../../shared/ipc-api";
import { agentRuntimeRuntime } from "../../lib/agent-runtime-runtime";
import {
  agentRuntimeRow,
  agentRuntimeSnapshotFixture,
} from "../../../shared/testing/agent-runtime-snapshot";
import { workspaceSessionCommands } from "../../lib/workspace-catalog-commands";
import {
  createAgentRuntimeConversationRuntime,
  createAgentRuntimeStageActions,
  projectAgentRuntimeConnection,
  useAgentRuntimeConversationAdapter,
  type AgentRuntimeProvider,
} from "./agent-runtime-conversation-adapter";
import {
  outgoingMessageOwner,
  OutgoingMessageWithdrawnError,
  projectOutgoingFollowUps,
} from "../conversation-launch/outgoing-message-owner";
import { outgoingMessageOutbox } from "../conversation-launch/outgoing-message-outbox";
import {
  acquireAgentRuntimeConversationOwner,
  coolWarmConversations,
  isResidentAgentRuntimeChild,
  AgentRuntimeConversationOwner,
} from "./agent-runtime-conversation-owner";
import { MaitaiProvider, createMaitaiStore } from "../../lib/maitai";
import { clearPersistedAtomStoreForTests } from "../../lib/persisted-atom-store";
import * as presentation from "../../lib/codex-turn-presentation";
import { TestQueryProvider } from "../../test/query";
import { NodexTooltipProvider } from "../../components/ui/tooltip";
import { ConversationRuntimeContext } from "./conversation-runtime";
import { CodexTranscriptReadOwnerContext } from "./normalized-transcript-hooks";
import { ConversationMarkdownSourceProvider } from "./view/conversation-markdown-source";
import { MarkdownCore } from "./view/shared/markdown/markdown-core";
import { CodexThreadSettingsProvider } from "../../lib/use-codex-thread-settings";
import { CodexServiceTierSettingsProvider } from "../../lib/use-codex-service-tier-settings";
import { CODEX_DEFAULT_SERVICE_TIER_STORAGE_KEY } from "../../lib/codex-service-tier-settings";
import { openCodeSetupRuntime } from "../../lib/opencode-setup-runtime";
import type { OpenCodeSetupState } from "../../../shared/opencode-setup";
import { readyExecutable, setupState } from "../opencode-setup/opencode-setup.test-fixtures";
import { supportsConversationProviderControl } from "./conversation-provider-controls";
import { DEFAULT_MODEL_POLICY, setModelOn, type ModelPolicy } from "../../../shared/model-policy";
import { AgentSettingsNavigationProvider } from "../../lib/agent-settings-navigation";
import { renderWithMaitai } from "../../test/thread-maitai";
import { LocalConversationTestQueryProvider } from "./view/local-conversation-test-query.test-fixtures";
import { connectedReviewDiffPanelTestHelpers } from "./view/connected-review-diff-panel";
import { LocalConversationTurnEntry } from "./view/local-conversation-turn-entry";
import { selectNormalizedConversationTurnEntries } from "./normalized-transcript-selectors";
import {
  isCodexRealtimeTimelineEntry,
  projectNormalizedTimelineEntries,
} from "./projection/normalized-timeline-entries";

vi.mock("../../lib/agent-runtime-settings", async () => {
  const { DEFAULT_AGENT_RUNTIME_SETTINGS } = await import("../../../shared/agent-runtime-settings");
  const readSettings = async () => ({
    ...DEFAULT_AGENT_RUNTIME_SETTINGS,
    defaultRuntimeMode: "approval-required" as const,
  });
  return {
    agentRuntimeSettingsQueryOptions: () => ({
      queryKey: ["settings", "agent-runtime"],
      queryFn: readSettings,
    }),
  };
});

it("keeps the queued message across lag or read failure until the page proves its admission", async () => {
  const target = { sessionId: "queue-receipt-session", threadId: "queue-receipt-thread" };
  const outgoing = outgoingMessageOwner.begin({
    originProjectId: null,
    originSessionId: target.sessionId,
    threadId: target.threadId,
    followUp: "queue",
    prompt: "Message twenty-six",
  });
  const queueMessage = vi
    .spyOn(agentRuntimeRuntime, "queueMessage")
    .mockResolvedValue({ sequence: 26 });
  try {
    const actions = createAgentRuntimeStageActions({
      target: () => target,
      owner: () => null,
      prepare: async (text) => ({ text }),
    });
    await actions.onEnqueueQueuedFollowUp!(target.threadId, "Message twenty-six", {
      submissionIdentity: {
        clientUserMessageId: outgoing.clientUserMessageId,
        startedAtMs: outgoing.acceptedAt,
      },
    });
    const pending = outgoingMessageOwner
      .getSnapshot()
      .submissions.find((row) => row.launchId === outgoing.launchId)!;
    expect(pending.queueAdmissionSequence).toBe(26);
    const page = (revision?: number, present = false) =>
      projectOutgoingFollowUps({
        followUps: [{ ...pending, queueVisible: true }],
        turns: [],
        ...(revision === undefined ? {} : { durableQueueRevision: revision }),
        durableQueue: present
          ? [{ clientUserMessageId: pending.clientUserMessageId, mature: true }]
          : [],
      });
    expect(page(25).outgoingQueue).toHaveLength(1);
    expect(page().outgoingQueue).toHaveLength(1);
    expect(page(26, true)).toMatchObject({
      outgoingQueue: [],
      retire: [pending.clientUserMessageId],
    });
    expect(page(26)).toMatchObject({ outgoingQueue: [], retire: [pending.clientUserMessageId] });
  } finally {
    queueMessage.mockRestore();
    outgoingMessageOwner.complete(outgoing.launchId);
  }
});

it("Stop takes back an opening its chat has not received, and the steer that waits for it", async () => {
  const target = { sessionId: "stop-admission-session", threadId: "stop-admission-thread" };
  const opening = outgoingMessageOwner.begin({
    originProjectId: null,
    originSessionId: target.sessionId,
    threadId: target.threadId,
    prompt: "Opening",
  });
  const steer = outgoingMessageOwner.begin({
    originProjectId: null,
    originSessionId: target.sessionId,
    threadId: target.threadId,
    followUp: "steer",
    prompt: "Dependent steer",
    steerTarget: { turnId: null, clientUserMessageId: opening.clientUserMessageId },
  });
  // Main holds the message while its computer is busy, until the person takes it back.
  let refuse!: (error: Error) => void;
  const handedOver = new Promise<never>((_, reject) => {
    refuse = reject;
  });
  handedOver.catch(() => {});
  let received!: () => void;
  const inMain = new Promise<void>((resolve) => {
    received = resolve;
  });
  const message = vi.spyOn(agentRuntimeRuntime, "message").mockImplementation(() => {
    received();
    return handedOver;
  });
  const withdraw = vi.spyOn(outgoingMessageOutbox, "withdraw").mockImplementation(async () => {
    refuse(new Error("Taken back"));
    return { withdrawn: true };
  });
  const actions = createAgentRuntimeStageActions({
    target: () => target,
    owner: () => null,
    prepare: async (text) => ({ text }),
  });
  try {
    const openingSend = actions.onSendPrompt!("Opening", {
      submissionIdentity: {
        clientUserMessageId: opening.clientUserMessageId,
        startedAtMs: opening.acceptedAt,
      },
    });
    openingSend.catch(() => {});
    await inMain;
    let ready!: () => void;
    const steerSend = actions.onSteerPrompt!({
      prompt: "Dependent steer",
      expectedOpeningMessageId: opening.clientUserMessageId,
      submissionIdentity: {
        clientUserMessageId: steer.clientUserMessageId,
        startedAtMs: steer.acceptedAt,
      },
      ready: new Promise<void>((resolve) => {
        ready = resolve;
      }),
    });
    await actions.onInterruptTurn!();
    ready();
    await steerSend;
    await expect(openingSend).rejects.toBeInstanceOf(OutgoingMessageWithdrawnError);
    expect(withdraw).toHaveBeenCalledWith({ ...target, messageId: opening.clientUserMessageId });
    expect(message).toHaveBeenCalledTimes(1);
    expect(
      outgoingMessageOwner.getSnapshot().submissions.find((row) => row.launchId === steer.launchId)
        ?.failure,
    ).not.toBeNull();
  } finally {
    message.mockRestore();
    withdraw.mockRestore();
    outgoingMessageOwner.complete(opening.launchId);
    outgoingMessageOwner.complete(steer.launchId);
  }
});

function RuntimeWorkbench({ children }: PropsWithChildren) {
  const [store] = useState(createMaitaiStore);
  return (
    <TestQueryProvider>
      <MaitaiProvider store={store}>{children}</MaitaiProvider>
    </TestQueryProvider>
  );
}

// Account supply is an independent Main projection; catalog behavior uses a deterministic observation.
const nodexSupply = vi.hoisted(() => ({ available: true }));
const policyState = vi.hoisted(() => ({
  settings: { nodexOff: false, exceptions: [], agentsMayChooseCredit: false } as ModelPolicy,
  updateSettings: vi.fn<(value: ModelPolicy) => Promise<void>>(),
}));
vi.mock("../model-policy/model-policy", () => ({ useModelPolicy: () => policyState }));
vi.mock("../nodex-account/use-nodex-account", () => ({
  useNodexAccount: () => ({
    snapshot: {
      modelStatus: {
        models: ["gpt-6.1-sol", "claude-opus-5-5"].map((id) => ({
          id,
          available: nodexSupply.available,
        })),
      },
    },
    act: () => {},
  }),
}));
const instances = [] as const;
const provider = {
  instanceId: "codex",
  driver: "codex",
  displayName: "Codex",
  enabled: true,
  installed: true,
  status: "ready",
  auth: { status: "authenticated" },
  models: [{ slug: "model", name: "Model", isDefault: true, isCustom: false, capabilities: null }],
  skills: [],
  slashCommands: [],
} as unknown as AgentRuntimeProvider;
const snapshot = agentRuntimeSnapshotFixture();
beforeEach(() => {
  nodexSupply.available = true;
  policyState.settings = DEFAULT_MODEL_POLICY;
  policyState.updateSettings.mockImplementation(async (value) => {
    policyState.settings = value;
  });
  vi.spyOn(agentRuntimeRuntime, "composerSkills").mockResolvedValue([]);
  vi.spyOn(agentRuntimeRuntime, "readWindowsSandbox").mockResolvedValue({
    generation: "sandbox:ready",
    status: "ready",
    mode: null,
    failure: null,
    allowedModes: ["elevated", "unelevated"],
  });
  // The Profile-wide activity feed is read once per attachment and shared by every adapter.
  vi.spyOn(agentRuntimeRuntime, "connection").mockResolvedValue({
    status: "ready",
    generation: "generation",
  });
  vi.spyOn(agentRuntimeRuntime, "activity").mockResolvedValue({
    sequence: 1,
    complete: true,
    items: [
      {
        sessionId: "background-session",
        threadId: "engine-thread",
        status: "background",
        activeRunId: null,
        pendingRequestCount: 0,
        backgroundTasks: [
          {
            threadId: "engine-thread",
            threadTitle: null,
            taskId: "shell",
            kind: "command",
            description: "Serve docs preview",
            command: "pnpm docs:dev",
            startedAt: "2026-10-15T00:00:00.000Z",
            runId: null,
          },
        ],
        providerInstanceId: "codex",
        model: "model",
        updatedAt: "2026-10-15T00:00:00Z",
      },
    ],
  });
  vi.spyOn(presentation, "captureCodexTurnPresentation").mockResolvedValue(undefined);
  vi.spyOn(agentRuntimeRuntime, "readQueuePage").mockResolvedValue({
    snapshotSequence: 1,
    entries: [],
    nextCursor: null,
    nextRunId: null,
  });
  vi.spyOn(agentRuntimeRuntime, "readQueuedPreview").mockResolvedValue(null);
  vi.spyOn(agentRuntimeRuntime, "readRunMessage").mockResolvedValue(null);
});
afterEach(() => {
  coolWarmConversations();
  vi.restoreAllMocks();
  outgoingMessageOwner.dispose();
  clearPersistedAtomStoreForTests();
});

const codexModel = (slug: string, isDefault = false) => ({
  slug,
  name: slug.toUpperCase(),
  isCustom: false,
  ...(isDefault ? { isDefault: true } : {}),
  capabilities: {
    optionDescriptors: [
      {
        id: "reasoningEffort",
        label: "Reasoning",
        type: "select" as const,
        options: ["low", "medium", "high"].map((id) => ({ id, label: id })),
        currentValue: "medium",
      },
      {
        id: "serviceTier",
        label: "Service Tier",
        type: "select" as const,
        options: [
          { id: "default", label: "Standard", isDefault: true },
          { id: "fast", label: "Fast" },
        ],
        currentValue: "default",
      },
    ],
  },
});
const codexProvider = {
  ...provider,
  models: [codexModel("gpt", true), codexModel("gpt-mini")],
} as unknown as AgentRuntimeProvider;

describe("Agent Runtime composer readiness", () => {
  const signedOutCodex: AgentRuntimeProvider = {
    ...provider,
    status: "error",
    auth: { status: "unauthenticated" },
    models: [],
  };
  const wrapper = ({ children }: PropsWithChildren) => (
    <RuntimeWorkbench>
      <AgentSettingsNavigationProvider openAgentSettings={() => {}}>
        {children}
      </AgentSettingsNavigationProvider>
    </RuntimeWorkbench>
  );
  const mountChat = (started: boolean) => {
    const sessionId = started ? "readiness-started" : "readiness-draft";
    const conversation = {
      sessionId,
      projectId: "project",
      threadId: "engine-thread",
      snapshot: agentRuntimeSnapshotFixture({
        thread: { modelSelection: { instanceId: "codex", model: "gpt" } },
      }),
    };
    vi.spyOn(agentRuntimeRuntime, "control").mockResolvedValue(conversation);
    vi.spyOn(agentRuntimeRuntime, "read").mockResolvedValue(conversation);
    vi.spyOn(agentRuntimeRuntime, "subscribe").mockResolvedValue(() => {});
    return renderHook(
      () =>
        useAgentRuntimeConversationAdapter({
          sessionId,
          sessionUnread: false,
          executionRef: started ? { runtimeId: "engine", threadId: "engine-thread" } : null,
          projectId: "project",
          modelProjectId: "project",
          instances,
          onRefresh: async () => {},
          onOpenThread: () => {},
        }),
      { wrapper },
    );
  };

  it("keeps the Antigravity profile and sends its advertised thinking option with the next message", async () => {
    const binding = { driver: "antigravity" as const, instanceId: "work" };
    const configured = [{ binding, label: "Work", enabled: true }];
    const instanceId = binding.instanceId!;
    const modelSelection = { instanceId, model: "gemini" };
    const antigravity: AgentRuntimeProvider = {
      ...provider,
      instanceId,
      driver: "antigravity",
      auth: { status: "unknown" },
      status: "warning",
      showInteractionModeToggle: false,
      supportedRuntimeModes: ["approval-required", "full-access"],
      models: [
        {
          slug: "gemini",
          name: "Gemini",
          isCustom: false,
          capabilities: {
            inputModalities: ["text", "image"],
            optionDescriptors: [
              {
                id: "thinking_level",
                role: "reasoning",
                label: "Thinking level",
                type: "select",
                currentValue: "low",
                options: [
                  { id: "low", label: "Low" },
                  { id: "high", label: "High" },
                ],
              },
            ],
          },
        },
      ],
    };
    vi.spyOn(agentRuntimeRuntime, "catalog").mockResolvedValue([antigravity, provider]);
    const sessionId = "antigravity-ready";
    const send = vi.spyOn(agentRuntimeRuntime, "message").mockResolvedValue({ sequence: 1 });
    const conversation = {
      sessionId,
      projectId: "project",
      threadId: "engine-thread",
      snapshot: agentRuntimeSnapshotFixture({
        thread: { modelSelection },
      }),
    };
    vi.spyOn(agentRuntimeRuntime, "control").mockResolvedValue(conversation);
    vi.spyOn(agentRuntimeRuntime, "read").mockResolvedValue(conversation);
    vi.spyOn(agentRuntimeRuntime, "subscribe").mockResolvedValue(() => {});
    const openSettings = vi.fn();
    const { result, unmount } = renderHook(
      () =>
        useAgentRuntimeConversationAdapter({
          sessionId,
          sessionUnread: false,
          executionRef: { runtimeId: "engine", threadId: "engine-thread" },
          projectId: "project",
          modelProjectId: "project",
          instances: configured,
          onRefresh: async () => {},
          onOpenThread: () => {},
        }),
      {
        wrapper: ({ children }) => (
          <RuntimeWorkbench>
            <AgentSettingsNavigationProvider openAgentSettings={openSettings}>
              {children}
            </AgentSettingsNavigationProvider>
          </RuntimeWorkbench>
        ),
      },
    );
    await waitFor(() => expect(result.current.state.connection).toBe("ready"));
    await waitFor(() => expect(result.current.selectedEffort).toBe("low"));
    expect(result.current.provider.notice).toBeNull();
    expect(result.current.modes).toEqual([]);
    expect(result.current.supportedRuntimeModes).toEqual(["approval-required", "full-access"]);
    expect(result.current.provider.controls?.images).toBe(true);
    await act(async () =>
      result.current.provider.modelCatalog?.changeConfig?.("thinking_level", "high"),
    );
    expect(result.current.selectedEffort).toBe("high");
    expect(result.current.provider.modelCatalog?.selected).toMatchObject({
      binding,
      model: "gemini",
      options: [{ id: "thinking_level", value: "high" }],
    });
    await act(async () =>
      result.current.actions.onSendPrompt?.("Check the notes", {
        promptInput: {
          text: "Check the notes",
          fileAttachments: [
            { label: "notes.pdf", path: "/test/notes.pdf", fsPath: "/test/notes.pdf" },
          ],
        },
      }),
    );
    expect(send.mock.calls[0]?.[0].message).toMatchObject({
      modelSelection: { ...modelSelection, options: [{ id: "thinking_level", value: "high" }] },
      uploads: [{ name: "notes.pdf", path: "/test/notes.pdf" }],
    });

    vi.mocked(agentRuntimeRuntime.catalog).mockResolvedValue([
      { ...antigravity, models: [{ ...antigravity.models[0]!, slug: "another-model" }] },
      provider,
    ]);
    await act(async () => result.current.provider.modelCatalog?.reload?.());
    await waitFor(() =>
      expect(result.current.provider.notice?.title).toBe(
        "That model is no longer available. Choose another model.",
      ),
    );
    expect(result.current.selectedModel).toBe("gemini");
    await act(async () => result.current.provider.notice?.actions?.[0]?.run());
    expect(openSettings).toHaveBeenCalledExactlyOnceWith("antigravity", "work");
    await act(async () => unmount());
  });

  it("offers Codex sign-in and WorkBuddy setup to an unstarted chat", async () => {
    vi.spyOn(agentRuntimeRuntime, "catalog").mockResolvedValue([signedOutCodex]);
    const { result, unmount } = mountChat(false);
    await waitFor(() => expect(result.current.provider.modelCatalog?.loading).toBe(false));
    expect(result.current.provider.modelCatalog?.selected).toEqual({
      binding: { driver: "codex", instanceId: "codex" },
      model: "",
    });
    expect(result.current.provider.notice).toMatchObject({ title: "Connect an agent to start" });
    expect(result.current.provider.modelCatalog?.setups).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "codex", label: "Codex", hint: "Sign in" }),
        expect.objectContaining({ kind: "workbuddy", label: "Connect WorkBuddy", hint: "Install" }),
      ]),
    );
    await act(async () => unmount());
  });

  const unresponsiveCodex: AgentRuntimeProvider = {
    ...codexProvider,
    status: "error",
    issue: "unresponsive",
  };

  it("waits for Check again to refresh unresponsive Codex before clearing a started chat's notice", async () => {
    let resolveRefresh!: (providers: AgentRuntimeProvider[]) => void;
    const refreshedCatalog = {
      promise: new Promise<AgentRuntimeProvider[]>((resolve) => {
        resolveRefresh = resolve;
      }),
      resolve: (providers: AgentRuntimeProvider[]) => resolveRefresh(providers),
    };
    const catalog = vi
      .spyOn(agentRuntimeRuntime, "catalog")
      .mockResolvedValueOnce([unresponsiveCodex])
      .mockReturnValue(refreshedCatalog.promise);
    const { result, unmount } = mountChat(true);
    await waitFor(() => expect(result.current.state.connection).toBe("ready"));
    await waitFor(() =>
      expect(result.current.provider.notice).toMatchObject({
        title: "Codex didn’t respond in time",
        tone: "warning",
      }),
    );
    const actions = result.current.provider.notice!.actions!;
    expect(actions.map(({ label }) => label)).toEqual(["Check again"]);
    const checkAgain = actions.find(({ label }) => label === "Check again")!;
    let settled = false;
    let checking: Promise<void> | undefined;
    await act(async () => {
      checking = Promise.resolve(checkAgain.run()).then(() => {
        settled = true;
      });
      await Promise.resolve();
    });
    expect(catalog).toHaveBeenLastCalledWith({ refresh: true });
    expect(settled).toBe(false);
    expect(result.current.provider.notice?.title).toBe("Codex didn’t respond in time");
    await act(async () => {
      refreshedCatalog.resolve([codexProvider]);
      await checking;
    });
    expect(settled).toBe(true);
    await waitFor(() => expect(result.current.provider.notice).toBeNull());
    await act(async () => unmount());
  });

  it("shows a catalog load failure ahead of a started Agent's readiness notice", async () => {
    const catalog = vi.spyOn(agentRuntimeRuntime, "catalog").mockResolvedValue([unresponsiveCodex]);
    const { result, unmount } = mountChat(true);
    await waitFor(() => expect(result.current.state.connection).toBe("ready"));
    await waitFor(() =>
      expect(result.current.provider.notice?.title).toBe("Codex didn’t respond in time"),
    );
    catalog.mockRejectedValueOnce(new Error("Agent catalog is offline"));
    await act(async () => {
      void result.current.provider
        .notice!.actions!.find(({ label }) => label === "Check again")!
        .run();
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(result.current.provider.notice).toMatchObject({
        title: "Couldn’t load Agents",
        tone: "danger",
        detail: "Agent catalog is offline",
      }),
    );
    await act(async () => unmount());
  });
});

describe("Agent Runtime failed-provider settings", () => {
  it.each(["configured", "missing-configuration", "codex", "no-window-navigation"] as const)(
    "keeps the failed Agent's settings authority with %s",
    async (scenario) => {
      const binding = { driver: "claudeAgent" as const, instanceId: "failed-settings" };
      const instanceId = binding.instanceId!;
      const modelSelection = {
        instanceId: scenario === "codex" ? "codex" : instanceId,
        model: "model",
      };
      const failedSnapshot = agentRuntimeSnapshotFixture({
        thread: { modelSelection, activeProviderThreadId: "provider-thread" },
        projection: {
          runs: [
            agentRuntimeRow("runs", {
              id: "failed-run",
              ordinal: 1,
              status: "failed",
              modelSelection,
            }),
          ],
          providerThreads: [
            agentRuntimeRow("providerThreads", {
              id: "provider-thread",
              appThreadId: "engine-thread",
              providerInstanceId: modelSelection.instanceId,
              providerSessionId: null,
              nativeThreadRef: { driver: "claudeAgent", nativeId: "native", strength: "strong" },
            }),
          ],
        },
      });
      const sessionId = `failed-settings-${scenario}`;
      const configuredInstances =
        scenario === "missing-configuration" ? [] : [{ binding, label: "Claude", enabled: true }];
      const conversation = {
        sessionId,
        projectId: "project",
        threadId: "engine-thread",
        snapshot: failedSnapshot,
      };
      vi.spyOn(agentRuntimeRuntime, "catalog").mockResolvedValue([
        provider,
        { ...provider, instanceId, driver: "claudeAgent", displayName: "Claude" },
      ]);
      vi.spyOn(agentRuntimeRuntime, "control").mockResolvedValue(conversation);
      vi.spyOn(agentRuntimeRuntime, "read").mockResolvedValue(conversation);
      vi.spyOn(agentRuntimeRuntime, "subscribe").mockResolvedValue(() => {});
      const openAgentSettings = vi.fn();
      const wrapper = ({ children }: PropsWithChildren) => (
        <RuntimeWorkbench>
          {scenario === "no-window-navigation" ? (
            children
          ) : (
            <AgentSettingsNavigationProvider openAgentSettings={openAgentSettings}>
              {children}
            </AgentSettingsNavigationProvider>
          )}
        </RuntimeWorkbench>
      );
      const { result, unmount } = renderHook(
        () => {
          const adapter = useAgentRuntimeConversationAdapter({
            sessionId,
            sessionUnread: false,
            executionRef: { runtimeId: "engine", threadId: "engine-thread" },
            projectId: "project",
            modelProjectId: "project",
            instances: configuredInstances,
            onRefresh: async () => {},
            onOpenThread: () => {},
          });
          const transcript = adapter.runtime.transcriptReadOwner?.("engine-thread");
          useEffect(() => transcript?.subscribeStructure(() => {}), [transcript]);
          return adapter;
        },
        { wrapper },
      );
      await waitFor(() => expect(result.current.state.connection).toBe("ready"));
      await waitFor(() => expect(result.current.provider.modelCatalog?.loading).toBe(false));
      if (scenario === "configured") {
        await act(async () => {
          await result.current.provider.modelCatalog!.choose({
            binding: { driver: "codex", instanceId: "codex" },
            model: "model",
          });
        });
        expect(result.current.runtime.kind).toBe("codex");
        await act(async () => {
          result.current.actions.onManageFailedProvider!("failed-run");
        });
        expect(openAgentSettings).toHaveBeenCalledExactlyOnceWith("claude");
      } else {
        expect(result.current.actions.onManageFailedProvider).toBeUndefined();
        expect(openAgentSettings).not.toHaveBeenCalled();
      }
      await act(async () => unmount());
    },
  );
});

describe("Agent Runtime response fork entrypoint", () => {
  it.each(["claude", "opencode"] as const)(
    "forks a completed %s response from its exact Run and opens the accepted Session",
    async (kind) => {
      const binding = { driver: kind === "claude" ? "claudeAgent" : kind, instanceId: "fork-test" };
      const instanceId = binding.instanceId;
      if (!instanceId) throw new Error("Expected the configured Agent Instance");
      const configured = [{ binding, label: kind, enabled: true }];
      const sessionId = `${kind}-response-fork`;
      const answer: AgentTurnItem = {
        id: `${kind}-answer`,
        threadId: "engine-thread",
        runId: `${kind}-completed-run`,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "completed",
        title: null,
        startedAt: "2026-10-14T00:00:00Z",
        completedAt: "2026-10-14T00:00:00Z",
        updatedAt: "2026-10-14T00:00:00Z",
        type: "assistant_message",
        messageId: `${kind}-message`,
        text: "The review is complete.",
        streaming: false,
      };
      const conversation = {
        sessionId,
        projectId: "project",
        threadId: "engine-thread",
        snapshot: {
          ...snapshot,
          projection: {
            ...snapshot.projection,
            thread: {
              ...snapshot.projection.thread,
              modelSelection: { instanceId, model: "model" },
            },
            runs: [
              {
                id: answer.runId!,
                threadId: answer.threadId,
                ordinal: 1,
                providerInstanceId: instanceId,
                modelSelection: { instanceId, model: "model" },
                providerThreadId: null,
                userMessageId: `${kind}-user-message`,
                rootNodeId: null,
                activeAttemptId: null,
                status: "completed" as const,
                requestedAt: "2026-10-14T00:00:00Z",
                startedAt: "2026-10-14T00:00:00Z",
                completedAt: "2026-10-14T00:00:00Z",
                checkpointId: null,
                contextHandoffId: null,
              },
            ],
            visibleTurnItems: [
              {
                position: 0,
                visibility: "local" as const,
                sourceThreadId: answer.threadId,
                sourceItemId: answer.id,
                item: answer,
              },
            ],
          },
        },
      };
      vi.spyOn(agentRuntimeRuntime, "catalog").mockResolvedValue([
        { ...provider, instanceId, driver: kind, displayName: kind },
      ]);
      vi.spyOn(agentRuntimeRuntime, "control").mockResolvedValue(conversation);
      vi.spyOn(agentRuntimeRuntime, "read").mockResolvedValue(conversation);
      vi.spyOn(agentRuntimeRuntime, "subscribe").mockResolvedValue(() => {});
      const accepted = {
        sourceSessionId: sessionId,
        sessionId: `${kind}-fork`,
        projectId: "project",
        threadId: "fork-thread",
        relocation: null,
      };
      const fork = vi.spyOn(agentRuntimeRuntime, "fork").mockResolvedValue(accepted);
      const onOpenThread = vi.fn();
      const { result, unmount } = renderHook(
        () => {
          const adapter = useAgentRuntimeConversationAdapter({
            sessionId,
            sessionUnread: false,
            executionRef: { runtimeId: "engine", threadId: "engine-thread" },
            projectId: "project",
            modelProjectId: "project",
            instances: configured,
            onRefresh: async () => {},
            onOpenThread,
          });
          const transcript = adapter.runtime.transcriptReadOwner!("engine-thread");
          useEffect(() => transcript?.subscribeStructure(() => {}), [transcript]);
          return { adapter, transcript };
        },
        { wrapper: RuntimeWorkbench },
      );
      await waitFor(() => {
        expect(result.current.adapter.state.connection).toBe("ready");
        expect(result.current.transcript?.readStructure()?.turns).toHaveLength(1);
        expect(
          result.current.transcript?.readItem(
            JSON.stringify(["agent-run", answer.threadId, answer.runId]),
            answer.id,
          ),
        ).toMatchObject({ type: "agentMessage", text: answer.text });
      });
      const { adapter, transcript } = result.current;
      if (!transcript) throw new Error("Expected Runtime transcript");
      const structure = transcript.readStructure()!;
      const { entries } = projectNormalizedTimelineEntries({
        owner: transcript,
        structure,
        entries: selectNormalizedConversationTurnEntries({
          owner: transcript,
          structure,
          conversation: adapter.state.view,
        }),
      });
      const entry = entries[0];
      if (!entry || isCodexRealtimeTimelineEntry(entry))
        throw new Error("Expected completed response entry");
      const view = renderWithMaitai(
        <NodexTooltipProvider>
          <ConversationRuntimeContext value={adapter.runtime}>
            <CodexTranscriptReadOwnerContext value={transcript}>
              <LocalConversationTurnEntry
                conversationId="engine-thread"
                entry={entry}
                cwd="/workspace"
                canEditTurnUserPrefix={false}
                canForkTurn={adapter.state.view!.capabilityFlags.canForkFromTurn}
                onForkTurnMessage={adapter.actions.onForkFromTurn}
              />
            </CodexTranscriptReadOwnerContext>
          </ConversationRuntimeContext>
        </NodexTooltipProvider>,
        { wrapper: LocalConversationTestQueryProvider },
      );
      try {
        const action = await view.findByRole("button", { name: "Fork chat from here" });
        expect(action.hasAttribute("disabled")).toBe(false);
        await act(async () => {
          fireEvent.click(action);
          await Promise.resolve();
        });
        await waitFor(() => expect(fork).toHaveBeenCalledOnce());
        expect(fork.mock.calls[0]![0]).toMatchObject({
          source: { sessionId, threadId: "engine-thread" },
          sourceRunId: answer.runId,
          environment: "same-directory",
        });
        expect(onOpenThread).toHaveBeenCalledWith(
          accepted.threadId,
          expect.objectContaining({ runtimeSessionId: accepted.sessionId }),
        );
      } finally {
        await act(async () => {
          view.unmount();
          unmount();
        });
      }
    },
  );
});

function SavedSettingsWorkbench({ children }: PropsWithChildren) {
  return (
    <RuntimeWorkbench>
      <CodexThreadSettingsProvider>
        <CodexServiceTierSettingsProvider>{children}</CodexServiceTierSettingsProvider>
      </CodexThreadSettingsProvider>
    </RuntimeWorkbench>
  );
}

const mountDraft = (
  sessionId: string,
  agents: Parameters<typeof useAgentRuntimeConversationAdapter>[0]["instances"] = instances,
) =>
  renderHook(
    () =>
      useAgentRuntimeConversationAdapter({
        sessionId,
        sessionUnread: false,
        projectId: "project",
        modelProjectId: "project",
        instances: agents,
        onRefresh: async () => {},
        onOpenThread: () => {},
      }),
    { wrapper: SavedSettingsWorkbench },
  );

it("shows one installation status when an earlier provider sharing the Component is off", async () => {
  const pendingClaude: AgentRuntimeProvider = {
    ...provider,
    instanceId: `nodex_claude_${"a".repeat(32)}`,
    source: "nodex",
    driver: "claudeAgent",
    installed: false,
    installationSource: { kind: "component", id: "claude-code" },
    componentUnavailableReason: "installing",
  };
  vi.spyOn(agentRuntimeRuntime, "catalog").mockResolvedValue([
    provider,
    { ...pendingClaude, instanceId: `nodex_claude_${"b".repeat(32)}`, enabled: false },
    pendingClaude,
    { ...pendingClaude, instanceId: `nodex_claude_${"c".repeat(32)}` },
  ]);

  const { result, unmount } = mountDraft("draft-with-installing-claude");
  await waitFor(() => expect(result.current.provider.modelCatalog?.loading).toBe(false));
  expect(
    result.current.provider.modelCatalog?.setups?.filter(({ kind }) => kind === "claudeAgent"),
  ).toEqual([expect.objectContaining({ kind: "claudeAgent", label: "Installing Claude Code…" })]);
  await act(async () => unmount());
});

describe("Agent Runtime Codex controls", () => {
  afterEach(() => {
    localStorage.removeItem(CODEX_DEFAULT_SERVICE_TIER_STORAGE_KEY);
  });

  it("starts a new chat from the model, effort and speed an earlier new chat chose", async () => {
    vi.spyOn(agentRuntimeRuntime, "catalog").mockResolvedValue([codexProvider]);
    const launch = vi
      .spyOn(agentRuntimeRuntime, "launch")
      .mockResolvedValue({ sessionId: "next-draft", projectId: "project", threadId: "thread" });
    vi.spyOn(agentRuntimeRuntime, "control").mockResolvedValue({
      sessionId: "next-draft",
      projectId: "project",
      threadId: "thread",
      snapshot,
    });
    vi.spyOn(agentRuntimeRuntime, "subscribe").mockResolvedValue(() => {});
    const first = mountDraft("first-draft");
    await waitFor(() => expect(first.result.current.selectedModel).toBe("gpt"));
    await act(async () => {
      await first.result.current.actions.onIntelligenceSelectionChange!({
        kind: "codex",
        model: "gpt-mini",
        reasoningEffort: "high",
        serviceTier: "fast",
      });
    });
    await act(async () => first.unmount());

    const { result, unmount } = mountDraft("next-draft");
    await waitFor(() => expect(result.current.selectedModel).toBe("gpt-mini"));
    expect(result.current.selectedEffort).toBe("high");
    expect(result.current.provider.serviceTier).toBe("fast");
    expect(result.current.runtimeMode).toBe("approval-required");
    await act(async () => {
      await result.current.actions.onRuntimeModeChange!("full-access");
    });
    expect(result.current.runtimeMode).toBe("full-access");
    await act(async () => {
      await result.current.actions.onStartThreadForSession!({
        projectId: "project",
        sessionId: "next-draft",
        prompt: "Go",
      });
    });
    expect(launch.mock.calls[0]![0].runtimeMode).toBe("full-access");
    const launched = launch.mock.calls[0]![0].modelSelection;
    expect(launched).toMatchObject({ instanceId: "codex", model: "gpt-mini" });
    expect(new Map(launched.options?.map(({ id, value }) => [id, value]))).toEqual(
      new Map([
        ["reasoningEffort", "high"],
        ["serviceTier", "fast"],
      ]),
    );
    await act(async () => unmount());
  });

  it("runs the new-chat Ultrafast default at priority on a Fast-only model", async () => {
    const priorityProvider = {
      ...codexProvider,
      models: codexProvider.models.map((model) => ({
        ...model,
        capabilities: {
          ...model.capabilities,
          optionDescriptors: model.capabilities?.optionDescriptors?.map((option) =>
            option.id === "serviceTier" && option.type === "select"
              ? {
                  ...option,
                  options: option.options.map((tier) =>
                    tier.id === "fast" ? { ...tier, id: "priority" } : tier,
                  ),
                }
              : option,
          ),
        },
      })),
    } as AgentRuntimeProvider;
    vi.spyOn(agentRuntimeRuntime, "catalog").mockResolvedValue([priorityProvider]);
    const launch = vi
      .spyOn(agentRuntimeRuntime, "launch")
      .mockResolvedValue({ sessionId: "next-fast", projectId: "project", threadId: "thread" });
    vi.spyOn(agentRuntimeRuntime, "control").mockResolvedValue({
      sessionId: "next-fast",
      projectId: "project",
      threadId: "thread",
      snapshot,
    });
    vi.spyOn(agentRuntimeRuntime, "subscribe").mockResolvedValue(() => {});
    const first = mountDraft("first-fast");
    await waitFor(() => expect(first.result.current.selectedModel).toBe("gpt"));
    expect(first.result.current.provider.serviceTier).toBeNull();
    await act(async () => {
      await first.result.current.actions.onIntelligenceSelectionChange!({
        kind: "codex",
        model: "gpt",
        reasoningEffort: first.result.current.selectedEffort,
        serviceTier: "fast",
      });
    });
    expect(first.result.current.provider.serviceTier).toBe("fast");
    expect(localStorage.getItem(CODEX_DEFAULT_SERVICE_TIER_STORAGE_KEY)).toBe("fast");
    await act(async () => first.unmount());

    localStorage.setItem(CODEX_DEFAULT_SERVICE_TIER_STORAGE_KEY, "ultrafast");
    const { result, unmount } = mountDraft("next-fast");
    await waitFor(() => expect(result.current.provider.serviceTier).toBe("fast"));
    await act(async () => {
      await result.current.actions.onStartThreadForSession!({
        projectId: "project",
        sessionId: "next-fast",
        prompt: "Go",
      });
    });
    expect(launch.mock.calls[0]![0].modelSelection.options).toContainEqual({
      id: "serviceTier",
      value: "priority",
    });
    expect(launch.mock.calls[0]![0].modelSelection.options).not.toContainEqual(
      expect.objectContaining({ id: "reasoningEffort" }),
    );
    await act(async () => unmount());
  });

  it("waits for the Agent catalog when a first message outruns it", async () => {
    let resolveCatalog: (providers: AgentRuntimeProvider[]) => void = () => {};
    vi.spyOn(agentRuntimeRuntime, "catalog").mockReturnValue(
      new Promise((resolve) => {
        resolveCatalog = resolve;
      }),
    );
    const launch = vi
      .spyOn(agentRuntimeRuntime, "launch")
      .mockResolvedValue({ sessionId: "early-draft", projectId: "project", threadId: "thread" });
    vi.spyOn(agentRuntimeRuntime, "control").mockResolvedValue({
      sessionId: "early-draft",
      projectId: "project",
      threadId: "thread",
      snapshot,
    });
    vi.spyOn(agentRuntimeRuntime, "subscribe").mockResolvedValue(() => {});
    const { result, unmount } = renderHook(
      () =>
        useAgentRuntimeConversationAdapter({
          sessionId: "early-draft",
          sessionUnread: false,
          projectId: "project",
          modelProjectId: "project",
          instances,
          onRefresh: async () => {},
          onOpenThread: () => {},
        }),
      { wrapper: SavedSettingsWorkbench },
    );
    let started: Promise<void> | undefined;
    await act(async () => {
      started = result.current.actions.onStartThreadForSession!({
        projectId: "project",
        sessionId: "early-draft",
        prompt: "Go",
      });
      await Promise.resolve();
    });
    // The message is already shown; only its launch waits for a model.
    expect(outgoingMessageOwner.getSnapshot().submissions.map(({ prompt }) => prompt)).toEqual([
      "Go",
    ]);
    expect(launch).not.toHaveBeenCalled();
    await act(async () => {
      resolveCatalog([codexProvider]);
      await started;
    });
    expect(launch.mock.calls[0]![0].modelSelection).toMatchObject({
      instanceId: "codex",
      model: "gpt",
    });
    await act(async () => unmount());
  });

  it("starts a chat moved to another Project there, once its move lands", async () => {
    vi.spyOn(agentRuntimeRuntime, "catalog").mockResolvedValue([codexProvider]);
    const launch = vi
      .spyOn(agentRuntimeRuntime, "launch")
      .mockResolvedValue({ sessionId: "early-draft", projectId: "other", threadId: "thread" });
    vi.spyOn(agentRuntimeRuntime, "control").mockResolvedValue({
      sessionId: "early-draft",
      projectId: "other",
      threadId: "thread",
      snapshot,
    });
    vi.spyOn(agentRuntimeRuntime, "subscribe").mockResolvedValue(() => {});
    let landMove: () => void = () => {};
    const moveLanded = new Promise<void>((resolve) => {
      landMove = resolve;
    });
    const { result, unmount } = renderHook(
      () =>
        useAgentRuntimeConversationAdapter({
          sessionId: "early-draft",
          sessionUnread: false,
          // The chat's own projection has not caught up with its move yet.
          projectId: "project",
          modelProjectId: "other",
          instances,
          onRefresh: async () => {},
          onOpenThread: () => {},
          projectMoveLanded: () => moveLanded,
        }),
      { wrapper: SavedSettingsWorkbench },
    );
    let started: Promise<void> | undefined;
    await act(async () => {
      started = result.current.actions.onStartThreadForSession!({
        projectId: "other",
        sessionId: "early-draft",
        prompt: "Go",
      });
      await Promise.resolve();
    });
    expect(launch).not.toHaveBeenCalled();
    await act(async () => {
      landMove();
      await started;
    });
    // The same chat starts: no other draft is made for the chosen Project.
    expect(launch).toHaveBeenCalledOnce();
    expect(launch.mock.calls[0]![0]).toMatchObject({
      sessionId: "early-draft",
      projectId: "other",
    });
    await act(async () => unmount());
  });

  it("launches a first message once its default Agent is checked, not every Agent", async () => {
    // Another Agent's first check never finishes; the whole catalog stays pending.
    const catalog = vi
      .spyOn(agentRuntimeRuntime, "catalog")
      .mockImplementation((input) =>
        input?.instanceIds ? Promise.resolve([codexProvider]) : new Promise(() => {}),
      );
    const launch = vi
      .spyOn(agentRuntimeRuntime, "launch")
      .mockResolvedValue({ sessionId: "early-draft", projectId: "project", threadId: "thread" });
    vi.spyOn(agentRuntimeRuntime, "control").mockResolvedValue({
      sessionId: "early-draft",
      projectId: "project",
      threadId: "thread",
      snapshot,
    });
    vi.spyOn(agentRuntimeRuntime, "subscribe").mockResolvedValue(() => {});
    const { result, unmount } = renderHook(
      () =>
        useAgentRuntimeConversationAdapter({
          sessionId: "early-draft",
          sessionUnread: false,
          projectId: "project",
          modelProjectId: "project",
          instances,
          onRefresh: async () => {},
          onOpenThread: () => {},
        }),
      { wrapper: SavedSettingsWorkbench },
    );
    await act(async () => {
      await result.current.actions.onStartThreadForSession!({
        projectId: "project",
        sessionId: "early-draft",
        prompt: "Go",
      });
    });
    expect(catalog).toHaveBeenCalledWith({ instanceIds: ["codex"] });
    expect(launch.mock.calls[0]![0].modelSelection).toMatchObject({
      instanceId: "codex",
      model: "gpt",
    });
    await act(async () => unmount());
  });

  it("keeps overlapping chat launches on their independently selected speed", async () => {
    vi.spyOn(agentRuntimeRuntime, "catalog").mockResolvedValue([codexProvider]);
    let finishFirst!: () => void;
    const firstLaunch = new Promise<void>((resolve) => {
      finishFirst = resolve;
    });
    const launch = vi.spyOn(agentRuntimeRuntime, "launch").mockImplementation(async (request) => {
      if (request.sessionId === "fast-draft") await firstLaunch;
      return { sessionId: request.sessionId, projectId: "project", threadId: request.sessionId };
    });
    vi.spyOn(agentRuntimeRuntime, "control").mockResolvedValue({
      sessionId: "launched",
      projectId: "project",
      threadId: "engine-thread",
      snapshot,
    });
    vi.spyOn(agentRuntimeRuntime, "subscribe").mockResolvedValue(() => {});
    const mount = (sessionId: string) =>
      renderHook(
        () =>
          useAgentRuntimeConversationAdapter({
            sessionId,
            sessionUnread: false,
            projectId: "project",
            modelProjectId: "project",
            instances,
            onRefresh: async () => {},
            onOpenThread: () => {},
          }),
        { wrapper: SavedSettingsWorkbench },
      );
    const fast = mount("fast-draft");
    let pendingLaunch: Promise<void> | undefined;
    let standard: ReturnType<typeof mount> | undefined;
    try {
      await waitFor(() => expect(fast.result.current.selectedModel).toBe("gpt"));
      await act(async () => {
        await fast.result.current.actions.onIntelligenceSelectionChange!({
          kind: "codex",
          model: "gpt",
          reasoningEffort: "high",
          serviceTier: "fast",
        });
        pendingLaunch = fast.result.current.actions.onStartThreadForSession!({
          projectId: "project",
          sessionId: "fast-draft",
          prompt: "Fast task",
        });
      });
      await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
      standard = mount("standard-draft");
      const current = standard;
      await waitFor(() => expect(current.result.current.selectedModel).toBe("gpt"));
      await act(async () => {
        await current.result.current.actions.onIntelligenceSelectionChange!({
          kind: "codex",
          model: "gpt",
          reasoningEffort: "high",
          serviceTier: null,
        });
      });
      expect(fast.result.current.provider.serviceTier).toBe("fast");
      expect(current.result.current.provider.serviceTier).toBeNull();
      await act(async () => {
        await current.result.current.actions.onStartThreadForSession!({
          projectId: "project",
          sessionId: "standard-draft",
          prompt: "Standard task",
        });
        finishFirst();
        await pendingLaunch;
      });
      expect(
        launch.mock.calls.map(([request]) => ({
          sessionId: request.sessionId,
          tier: request.modelSelection.options?.find((option) => option.id === "serviceTier")
            ?.value,
        })),
      ).toEqual([
        { sessionId: "fast-draft", tier: "fast" },
        { sessionId: "standard-draft", tier: "default" },
      ]);
    } finally {
      await act(async () => {
        finishFirst();
        await pendingLaunch;
        fast.unmount();
        standard?.unmount();
      });
    }
  });

  it("carries Ultrafast down to Fast and then selects Standard on a model without speeds", async () => {
    const withUltrafast = codexModel("gpt", true);
    const standard = codexModel("standard");
    const catalog = {
      ...codexProvider,
      models: [
        {
          ...withUltrafast,
          capabilities: {
            ...withUltrafast.capabilities,
            optionDescriptors: withUltrafast.capabilities.optionDescriptors.map((descriptor) =>
              descriptor.id === "serviceTier"
                ? {
                    ...descriptor,
                    options: [...descriptor.options, { id: "ultrafast", label: "Ultrafast" }],
                  }
                : descriptor,
            ),
          },
        },
        codexModel("gpt-mini"),
        {
          ...standard,
          capabilities: {
            ...standard.capabilities,
            optionDescriptors: standard.capabilities.optionDescriptors.filter(
              ({ id }) => id !== "serviceTier",
            ),
          },
        },
      ],
    };
    localStorage.setItem(CODEX_DEFAULT_SERVICE_TIER_STORAGE_KEY, "ultrafast");
    vi.spyOn(agentRuntimeRuntime, "catalog").mockResolvedValue([catalog]);
    const { result, unmount } = mountDraft("speed-switch");
    try {
      await waitFor(() => expect(result.current.provider.serviceTier).toBe("ultrafast"));
      await act(async () => result.current.actions.onModelChange!("gpt-mini"));
      expect(result.current.provider.serviceTier).toBe("fast");
      await act(async () => result.current.actions.onModelChange!("standard"));
      expect(result.current.provider.modelCatalog?.selected.options).toContainEqual({
        id: "serviceTier",
        value: "default",
      });
      expect(localStorage.getItem(CODEX_DEFAULT_SERVICE_TIER_STORAGE_KEY)).toBe("ultrafast");
    } finally {
      await act(async () => unmount());
    }
  });

  it("restores each chat's pending speed despite other chats and a Fast catalog default", async () => {
    const fastCatalog = {
      ...codexProvider,
      models: codexProvider.models.map((model) => ({
        ...model,
        capabilities: {
          ...model.capabilities,
          optionDescriptors: model.capabilities?.optionDescriptors?.map((option) =>
            option.id === "serviceTier" ? { ...option, currentValue: "fast" } : option,
          ),
        },
      })),
    } as AgentRuntimeProvider;
    vi.spyOn(agentRuntimeRuntime, "catalog").mockResolvedValue([fastCatalog]);
    vi.spyOn(agentRuntimeRuntime, "control").mockImplementation(async (target) => ({
      ...target,
      projectId: "project",
      threadId: target.threadId!,
      snapshot: agentRuntimeSnapshotFixture({
        thread: {
          id: target.threadId!,
          modelSelection: {
            instanceId: "codex",
            model: "gpt",
            options: [
              { id: "reasoningEffort", value: "high" },
              { id: "serviceTier", value: target.threadId === "speed-a" ? "fast" : "default" },
            ],
          },
        },
      }),
    }));
    vi.spyOn(agentRuntimeRuntime, "subscribe").mockResolvedValue(() => {});
    const message = vi.spyOn(agentRuntimeRuntime, "message").mockResolvedValue({ sequence: 1 });
    const mount = (threadId: string) =>
      renderHook(
        () =>
          useAgentRuntimeConversationAdapter({
            sessionId: `session-${threadId}`,
            sessionUnread: false,
            executionRef: { runtimeId: "engine", threadId },
            projectId: "project",
            modelProjectId: "project",
            instances,
            onRefresh: async () => {},
            onOpenThread: () => {},
          }),
        { wrapper: SavedSettingsWorkbench },
      );
    for (const [threadId, tier] of [
      ["speed-a", null],
      ["speed-b", "fast"],
    ] as const) {
      const chat = mount(threadId);
      try {
        await waitFor(() => expect(chat.result.current.state.connection).toBe("ready"));
        await waitFor(() => expect(chat.result.current.provider.modelCatalog?.loading).toBe(false));
        expect(chat.result.current.provider.serviceTier).toBe(
          threadId === "speed-a" ? "fast" : null,
        );
        await act(async () => {
          await chat.result.current.actions.onIntelligenceSelectionChange!({
            kind: "codex",
            model: "gpt",
            reasoningEffort: "high",
            serviceTier: tier,
          });
        });
        expect(chat.result.current.provider.serviceTier).toBe(tier);
      } finally {
        await act(async () => chat.unmount());
      }
    }
    for (const [threadId, tier] of [
      ["speed-a", null],
      ["speed-b", "fast"],
    ] as const) {
      const chat = mount(threadId);
      try {
        await waitFor(() => expect(chat.result.current.state.connection).toBe("ready"));
        await waitFor(() => expect(chat.result.current.provider.modelCatalog?.loading).toBe(false));
        expect(chat.result.current.provider.serviceTier).toBe(tier);
        await act(async () => {
          await chat.result.current.actions.onSendPrompt!("Continue");
        });
        expect(message.mock.lastCall?.[0]).toMatchObject({
          sessionId: `session-${threadId}`,
          threadId,
          message: {
            modelSelection: {
              instanceId: "codex",
              model: "gpt",
              options: [
                { id: "reasoningEffort", value: "high" },
                { id: "serviceTier", value: tier ?? "default" },
              ],
            },
          },
        });
      } finally {
        await act(async () => chat.unmount());
      }
    }
  });

  it("names a bound chat by its Session, not by the prompt its engine Thread started from", async () => {
    vi.spyOn(agentRuntimeRuntime, "catalog").mockResolvedValue([codexProvider]);
    vi.spyOn(agentRuntimeRuntime, "control").mockResolvedValue({
      sessionId: "titled-session",
      projectId: "project",
      threadId: "engine-thread",
      snapshot,
    });
    vi.spyOn(agentRuntimeRuntime, "subscribe").mockResolvedValue(() => {});
    const { result, rerender, unmount } = renderHook(
      ({ sessionTitle }: { sessionTitle: string }) =>
        useAgentRuntimeConversationAdapter({
          sessionId: "titled-session",
          sessionUnread: false,
          sessionTitle,
          executionRef: { runtimeId: "engine", threadId: "engine-thread" },
          projectId: "project",
          modelProjectId: "project",
          instances,
          onRefresh: async () => {},
          onOpenThread: () => {},
        }),
      { wrapper: SavedSettingsWorkbench, initialProps: { sessionTitle: "Fix the login" } },
    );
    await waitFor(() => expect(result.current.state.connection).toBe("ready"));
    expect(snapshot.projection.thread.title).not.toBe("Fix the login");
    expect(result.current.summary?.threadName).toBe("Fix the login");
    rerender({ sessionTitle: "Renamed in the sidebar" });
    expect(result.current.summary?.threadName).toBe("Renamed in the sidebar");
    await act(async () => unmount());
  });

  it("carries model, effort and speed to the next message as one choice under Codex's own option ids", async () => {
    vi.spyOn(agentRuntimeRuntime, "catalog").mockResolvedValue([codexProvider]);
    vi.spyOn(agentRuntimeRuntime, "control").mockResolvedValue({
      sessionId: "codex-session",
      projectId: "project",
      threadId: "engine-thread",
      snapshot: agentRuntimeSnapshotFixture({
        thread: { modelSelection: { instanceId: "codex", model: "gpt" } },
      }),
    });
    vi.spyOn(agentRuntimeRuntime, "subscribe").mockResolvedValue(() => {});
    const message = vi.spyOn(agentRuntimeRuntime, "message").mockResolvedValue({ sequence: 1 });
    const { result, unmount } = renderHook(
      () =>
        useAgentRuntimeConversationAdapter({
          sessionId: "codex-session",
          sessionUnread: false,
          executionRef: { runtimeId: "engine", threadId: "engine-thread" },
          projectId: "project",
          modelProjectId: "project",
          instances,
          onRefresh: async () => {},
          onOpenThread: () => {},
        }),
      { wrapper: SavedSettingsWorkbench },
    );
    await waitFor(() => expect(result.current.state.connection).toBe("ready"));
    await waitFor(() => expect(result.current.provider.modelCatalog?.loading).toBe(false));
    await act(async () => {
      await result.current.actions.onReasoningEffortChange!("high");
    });
    expect(result.current.selectedEffort).toBe("high");
    await act(async () => {
      await result.current.actions.onIntelligenceSelectionChange!({
        kind: "codex",
        model: "gpt-mini",
        reasoningEffort: "low",
        serviceTier: "fast",
      });
    });
    // Choosing changes nothing in the chat until a message uses the choice.
    expect(message).not.toHaveBeenCalled();
    expect(result.current.selectedModel).toBe("gpt-mini");
    await act(async () => {
      await result.current.actions.onSendPrompt!("Continue");
    });
    expect(message.mock.calls[0]![0].message.modelSelection).toEqual({
      instanceId: "codex",
      model: "gpt-mini",
      options: [
        { id: "reasoningEffort", value: "low" },
        { id: "serviceTier", value: "fast" },
      ],
    });
    expect(result.current.provider.controls?.goals).toBe(false);
    await act(async () => unmount());
  });
});

describe("Mods in a chat's messages", () => {
  const originalApi = window.api;
  afterEach(() => {
    window.api = originalApi;
  });

  it("leaves a Mod switched off in a chat out of its first message and the ones after it", async () => {
    let revision = 0;
    const mods = ["translate", "keep-out"].map((id) => ({
      id,
      name: id,
      glyphUrl: null,
      logoUrl: null,
      hides: [],
      rewrites: true,
    }));
    window.api = {
      on: () => () => {},
      invoke: async (channel, input) => {
        if (channel === "agent-plugins:message-mods") return { ok: true, value: mods };
        if (channel === "persisted-atom:sync-request") return { revision, values: {} };
        if (channel === "persisted-atom:update")
          return {
            ...(input as PersistedAtomMutation),
            revision: ++revision,
            originRendererId: "a",
          };
        return null;
      },
    };
    const conversation = {
      sessionId: "mods-chat",
      projectId: "project",
      threadId: "engine-thread",
      snapshot: agentRuntimeSnapshotFixture({
        thread: { modelSelection: { instanceId: "codex", model: "gpt" } },
      }),
    };
    vi.spyOn(agentRuntimeRuntime, "catalog").mockResolvedValue([codexProvider]);
    vi.spyOn(agentRuntimeRuntime, "control").mockResolvedValue(conversation);
    vi.spyOn(agentRuntimeRuntime, "subscribe").mockResolvedValue(() => {});
    const launch = vi.spyOn(agentRuntimeRuntime, "launch").mockResolvedValue(conversation);
    const message = vi.spyOn(agentRuntimeRuntime, "message").mockResolvedValue({ sequence: 1 });
    const { result, rerender, unmount } = renderHook(
      ({ started }) =>
        useAgentRuntimeConversationAdapter({
          sessionId: "mods-chat",
          sessionUnread: false,
          ...(started ? { executionRef: { runtimeId: "engine", threadId: "engine-thread" } } : {}),
          projectId: "project",
          modelProjectId: "project",
          instances,
          onRefresh: async () => {},
          onOpenThread: () => {},
        }),
      { wrapper: SavedSettingsWorkbench, initialProps: { started: false } },
    );
    await waitFor(() => expect(result.current.provider.messageMods?.mods).toHaveLength(2));
    await waitFor(() => expect(result.current.selectedModel).toBe("gpt"));
    await act(async () => result.current.provider.messageMods!.setOn("translate", false));
    expect(result.current.provider.messageMods!.without).toEqual(["translate"]);
    await act(async () => {
      await result.current.actions.onStartThreadForSession!({
        projectId: "project",
        sessionId: "mods-chat",
        prompt: "Go",
      });
    });
    expect(launch.mock.calls[0]![0].message.withoutMods).toEqual(["translate"]);

    rerender({ started: true });
    await waitFor(() => expect(result.current.state.connection).toBe("ready"));
    await act(async () => {
      await result.current.actions.onSendPrompt!("Continue");
    });
    expect(message.mock.calls[0]![0].message.withoutMods).toEqual(["translate"]);

    await act(async () => result.current.provider.messageMods!.setOn("translate", true));
    await act(async () => {
      await result.current.actions.onSendPrompt!("And again");
    });
    expect(message.mock.calls[1]![0].message).not.toHaveProperty("withoutMods");
    await act(async () => unmount());
  });
});

describe("Agent Runtime Agent switching", () => {
  const claudeBinding = { driver: "claudeAgent" as const, instanceId: "switch-claude" };
  const claudeId = claudeBinding.instanceId!;
  const configured = [{ binding: claudeBinding, enabled: true, label: "Claude" }];
  const claudeProvider = {
    ...provider,
    instanceId: claudeId,
    driver: "claudeAgent",
    displayName: "Claude",
    models: [{ slug: "sonnet", name: "Sonnet", isCustom: false, capabilities: null }],
  } as unknown as AgentRuntimeProvider;
  const finishedCodex = (
    runStatus: AgentSnapshot["projection"]["runs"][number]["status"],
    modelSelection: AgentSnapshot["projection"]["thread"]["modelSelection"] = {
      instanceId: "codex",
      model: "model",
    },
  ) =>
    agentRuntimeSnapshotFixture({
      thread: { activeProviderThreadId: "provider-thread", modelSelection },
      projection: {
        runs: [
          agentRuntimeRow("runs", {
            id: "run",
            ordinal: 1,
            status: runStatus,
            providerThreadId: "provider-thread",
            modelSelection: { instanceId: "codex", model: "model" },
          }),
        ],
        providerThreads: [
          agentRuntimeRow("providerThreads", {
            id: "provider-thread",
            appThreadId: "engine-thread",
            providerInstanceId: "codex",
            providerSessionId: null,
            nativeThreadRef: { driver: "codex", nativeId: "native", strength: "strong" },
          }),
        ],
      },
    });
  const mount = (initial: AgentSnapshot) => {
    vi.spyOn(agentRuntimeRuntime, "catalog").mockResolvedValue([provider, claudeProvider]);
    vi.spyOn(agentRuntimeRuntime, "control").mockResolvedValue({
      sessionId: "switch-session",
      projectId: "project",
      threadId: "engine-thread",
      snapshot: initial,
    });
    const listeners: Array<(event: AgentRuntimeSessionEvent) => void> = [];
    vi.spyOn(agentRuntimeRuntime, "subscribe").mockImplementation(async (_input, listener) => {
      listeners.push(listener);
      return () => {};
    });
    const hook = renderHook(
      () =>
        useAgentRuntimeConversationAdapter({
          sessionId: "switch-session",
          sessionUnread: false,
          executionRef: { runtimeId: "engine", threadId: "engine-thread" },
          projectId: "project",
          modelProjectId: "project",
          instances: configured,
          onRefresh: async () => {},
          onOpenThread: () => {},
        }),
      { wrapper: RuntimeWorkbench },
    );
    let sequence = initial.snapshotSequence;
    const switchThread = async (modelSelection: { instanceId: string; model: string }) => {
      sequence += 1;
      await act(async () => {
        for (const listener of listeners)
          listener({
            type: "event",
            subscriptionId: "subscription",
            sessionId: "switch-session",
            threadId: "engine-thread",
            event: {
              sequence,
              event: {
                type: "thread.provider-switched",
                threadId: "engine-thread",
                providerInstanceId: modelSelection.instanceId,
                occurredAt: "2026-10-20T00:00:00Z",
                payload: { ...initial.projection.thread, modelSelection },
              },
            },
          } as unknown as AgentRuntimeSessionEvent);
        await Promise.resolve();
      });
    };
    return { ...hook, switchThread };
  };
  const claudeEntry = (result: {
    current: ReturnType<typeof useAgentRuntimeConversationAdapter>;
  }) =>
    result.current.provider.modelCatalog!.entries.find(
      (entry) => entry.binding.driver === "claudeAgent",
    )!;

  it("continues a finished Codex chat on Claude from the next message, then follows the chat", async () => {
    const message = vi.spyOn(agentRuntimeRuntime, "message").mockResolvedValue({ sequence: 1 });
    const { result, unmount, switchThread } = mount(finishedCodex("completed"));
    await waitFor(() => expect(result.current.state.connection).toBe("ready"));
    await waitFor(() => expect(result.current.provider.modelCatalog?.loading).toBe(false));
    expect(claudeEntry(result).unavailableReason).toBeUndefined();
    await act(async () => {
      await result.current.provider.modelCatalog!.choose(claudeEntry(result).selection);
    });
    // The Composer now speaks for Claude; the chat itself is unchanged until a message uses it.
    expect(result.current.provider.kind).toBe("claudeAgent");
    expect(result.current.selectedModel).toBe("sonnet");
    expect(message).not.toHaveBeenCalled();
    await act(async () => {
      await result.current.actions.onSendPrompt!("Continue with Claude");
    });
    expect(message.mock.calls[0]![0].message).toMatchObject({
      text: "Continue with Claude",
      modelSelection: { instanceId: claudeId, model: "sonnet" },
    });
    await switchThread({ instanceId: claudeId, model: "sonnet" });
    await act(async () => {
      await result.current.actions.onSendPrompt!("Keep going");
    });
    // The applied choice is spent: later messages carry nothing and the chat's own Agent applies.
    expect(message.mock.calls[1]![0].message.modelSelection).toBeUndefined();
    await switchThread({ instanceId: "codex", model: "model" });
    expect(result.current.provider.kind).toBe("codex");
    await act(async () => unmount());
  });

  it("restores a model's own options after a round trip and keeps the chat's choice across restart", async () => {
    vi.spyOn(agentRuntimeRuntime, "catalog").mockResolvedValue([codexProvider, claudeProvider]);
    vi.spyOn(agentRuntimeRuntime, "control").mockResolvedValue({
      sessionId: "switch-session",
      projectId: "project",
      threadId: "engine-thread",
      snapshot: finishedCodex("completed", { instanceId: "codex", model: "gpt" }),
    });
    vi.spyOn(agentRuntimeRuntime, "subscribe").mockResolvedValue(() => {});
    const useChat = () =>
      useAgentRuntimeConversationAdapter({
        sessionId: "switch-session",
        sessionUnread: false,
        executionRef: { runtimeId: "engine", threadId: "engine-thread" },
        projectId: "project",
        modelProjectId: "project",
        instances: configured,
        onRefresh: async () => {},
        onOpenThread: () => {},
      });
    const first = renderHook(useChat, { wrapper: SavedSettingsWorkbench });
    const { result } = first;
    await waitFor(() => expect(result.current.state.connection).toBe("ready"));
    await waitFor(() => expect(result.current.provider.modelCatalog?.loading).toBe(false));
    await act(async () => {
      await result.current.actions.onReasoningEffortChange!("high");
    });
    await act(async () => {
      await result.current.provider.modelCatalog!.choose(claudeEntry(result).selection);
    });
    expect(result.current.provider.kind).toBe("claudeAgent");
    const gptEntry = result.current.provider.modelCatalog!.entries.find(
      (entry) => entry.binding.driver === "codex" && entry.model.id === "gpt",
    )!;
    await act(async () => {
      await result.current.provider.modelCatalog!.choose(gptEntry.selection);
    });
    // Coming back to Codex starts from the effort last chosen for that model.
    expect(result.current.selectedEffort).toBe("high");
    await act(async () => {
      await result.current.provider.modelCatalog!.choose(claudeEntry(result).selection);
    });
    await act(async () => first.unmount());
    // A new window store reads the same persisted choice, as after a restart.
    const reopened = renderHook(useChat, { wrapper: SavedSettingsWorkbench });
    await waitFor(() => expect(reopened.result.current.state.connection).toBe("ready"));
    await waitFor(() => expect(reopened.result.current.provider.kind).toBe("claudeAgent"));
    await act(async () => reopened.unmount());
  });

  it("keeps other Agents listed but unavailable while a reply starts without its session", async () => {
    const { result, unmount } = mount(finishedCodex("starting"));
    await waitFor(() => expect(result.current.state.connection).toBe("ready"));
    await waitFor(() => expect(result.current.provider.modelCatalog?.loading).toBe(false));
    const entry = claudeEntry(result);
    expect(entry.unavailableReason).toBe(
      "Wait for the current reply to start, then choose another Agent.",
    );
    await expect(result.current.provider.modelCatalog!.choose(entry.selection)).rejects.toThrow(
      entry.unavailableReason,
    );
    expect(result.current.provider.kind).toBe("codex");
    await act(async () => unmount());
  });
});

describe("Agent Runtime new chat memory", () => {
  const claudeBinding = { driver: "claudeAgent" as const, instanceId: "memory-claude" };
  const claudeId = claudeBinding.instanceId!;
  const configured = [{ binding: claudeBinding, enabled: true, label: "Claude" }];
  const claudeProvider = {
    ...provider,
    instanceId: claudeId,
    driver: "claudeAgent",
    displayName: "Claude",
    models: [
      { slug: "opus", name: "Opus", isCustom: false, isDefault: true, capabilities: null },
      { slug: "sonnet", name: "Sonnet", isCustom: false, capabilities: null },
    ],
  } as unknown as AgentRuntimeProvider;
  const entryFor = (
    result: { current: ReturnType<typeof useAgentRuntimeConversationAdapter> },
    model: string,
  ) => result.current.provider.modelCatalog!.entries.find((entry) => entry.model.id === model)!;
  const choose = async (
    result: { current: ReturnType<typeof useAgentRuntimeConversationAdapter> },
    model: string,
  ) => {
    await waitFor(() => expect(result.current.provider.modelCatalog?.loading).toBe(false));
    await act(async () => {
      await result.current.provider.modelCatalog!.choose(entryFor(result, model).selection);
    });
  };
  const allAgents = () =>
    vi.spyOn(agentRuntimeRuntime, "catalog").mockResolvedValue([codexProvider, claudeProvider]);

  afterEach(() => {
    localStorage.removeItem(CODEX_DEFAULT_SERVICE_TIER_STORAGE_KEY);
  });

  it("starts on Codex until a choice is made, then on that choice on any Agent", async () => {
    allAgents();
    const first = mountDraft("memory-first", configured);
    await waitFor(() => expect(first.result.current.selectedModel).toBe("gpt"));
    expect(first.result.current.provider.kind).toBe("codex");
    await choose(first.result, "sonnet");
    await act(async () => first.unmount());

    const next = mountDraft("memory-next", configured);
    await waitFor(() => expect(next.result.current.provider.modelCatalog?.loading).toBe(false));
    expect(next.result.current.provider.kind).toBe("claudeAgent");
    expect(next.result.current.selectedModel).toBe("sonnet");
    await act(async () => next.unmount());
  });

  it("keeps a started chat's choice, speed included, out of later new chats", async () => {
    allAgents();
    vi.spyOn(agentRuntimeRuntime, "control").mockResolvedValue({
      sessionId: "memory-chat",
      projectId: "project",
      threadId: "engine-thread",
      snapshot: agentRuntimeSnapshotFixture({
        thread: { modelSelection: { instanceId: "codex", model: "gpt" } },
      }),
    });
    vi.spyOn(agentRuntimeRuntime, "subscribe").mockResolvedValue(() => {});
    const draft = mountDraft("memory-draft", configured);
    await choose(draft.result, "gpt-mini");
    await act(async () => draft.unmount());

    const chat = renderHook(
      () =>
        useAgentRuntimeConversationAdapter({
          sessionId: "memory-chat",
          sessionUnread: false,
          executionRef: { runtimeId: "engine", threadId: "engine-thread" },
          projectId: "project",
          modelProjectId: "project",
          instances: configured,
          onRefresh: async () => {},
          onOpenThread: () => {},
        }),
      { wrapper: SavedSettingsWorkbench },
    );
    await waitFor(() => expect(chat.result.current.state.connection).toBe("ready"));
    await waitFor(() => expect(chat.result.current.provider.modelCatalog?.loading).toBe(false));
    await act(async () => {
      await chat.result.current.actions.onIntelligenceSelectionChange!({
        kind: "codex",
        model: "gpt",
        reasoningEffort: "high",
        serviceTier: "fast",
      });
    });
    await choose(chat.result, "sonnet");
    expect(chat.result.current.selectedModel).toBe("sonnet");
    expect(localStorage.getItem(CODEX_DEFAULT_SERVICE_TIER_STORAGE_KEY)).toBeNull();
    await act(async () => chat.unmount());

    const next = mountDraft("memory-after-chat", configured);
    await waitFor(() => expect(next.result.current.selectedModel).toBe("gpt-mini"));
    expect(next.result.current.provider.serviceTier).toBeNull();
    await act(async () => next.unmount());
  });

  it("lets a draft keep its own choice while later choices move the memory", async () => {
    allAgents();
    const earlier = mountDraft("memory-earlier", configured);
    await choose(earlier.result, "gpt-mini");
    const later = mountDraft("memory-later", configured);
    await choose(later.result, "sonnet");
    await waitFor(() => expect(earlier.result.current.selectedModel).toBe("gpt-mini"));
    const fresh = mountDraft("memory-fresh", configured);
    await waitFor(() => expect(fresh.result.current.selectedModel).toBe("sonnet"));
    await act(async () => {
      earlier.unmount();
      later.unmount();
      fresh.unmount();
    });
  });

  it("shows the remembered choice until the catalog answers, and keeps it through an outage", async () => {
    const catalog = allAgents();
    const first = mountDraft("memory-seed", configured);
    await choose(first.result, "sonnet");
    await act(async () => first.unmount());

    let answer: (providers: AgentRuntimeProvider[]) => void = () => {};
    catalog.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const loading = mountDraft("memory-loading", configured);
    await waitFor(() => expect(loading.result.current.selectedModel).toBe("sonnet"));
    expect(loading.result.current.provider.modelCatalog?.loading).toBe(true);
    expect(loading.result.current.provider.kind).toBe("claudeAgent");
    // Claude is gone from what the catalog answers, so this chat starts on Codex instead.
    await act(async () => {
      answer([codexProvider]);
      await Promise.resolve();
    });
    await waitFor(() => expect(loading.result.current.selectedModel).toBe("gpt"));
    expect(loading.result.current.provider.kind).toBe("codex");
    await act(async () => loading.unmount());

    // The memory survives, so the Agent's return brings the choice back.
    catalog.mockResolvedValue([codexProvider, claudeProvider]);
    const returned = mountDraft("memory-returned", configured);
    await waitFor(() => expect(returned.result.current.provider.modelCatalog?.loading).toBe(false));
    expect(returned.result.current.selectedModel).toBe("sonnet");
    await act(async () => returned.unmount());
  });

  it("launches an early first message on the remembered Agent as soon as that Agent is checked", async () => {
    const catalog = allAgents();
    const first = mountDraft("memory-early-seed", configured);
    await choose(first.result, "sonnet");
    await act(async () => first.unmount());

    catalog.mockImplementation((input) =>
      input?.instanceIds ? Promise.resolve([claudeProvider]) : new Promise(() => {}),
    );
    const launch = vi.spyOn(agentRuntimeRuntime, "launch").mockResolvedValue({
      sessionId: "memory-early",
      projectId: "project",
      threadId: "thread",
    });
    vi.spyOn(agentRuntimeRuntime, "control").mockResolvedValue({
      sessionId: "memory-early",
      projectId: "project",
      threadId: "thread",
      snapshot,
    });
    vi.spyOn(agentRuntimeRuntime, "subscribe").mockResolvedValue(() => {});
    const { result, unmount } = mountDraft("memory-early", configured);
    await waitFor(() => expect(result.current.selectedModel).toBe("sonnet"));
    await act(async () => {
      await result.current.actions.onStartThreadForSession!({
        projectId: "project",
        sessionId: "memory-early",
        prompt: "Go",
      });
    });
    expect(catalog).toHaveBeenCalledWith({ instanceIds: [claudeId] });
    expect(launch.mock.calls[0]![0].modelSelection).toMatchObject({
      instanceId: claudeId,
      model: "sonnet",
    });
    await act(async () => unmount());
  });

  it("remembers a credit model the person chose, for the next Composer they see", async () => {
    const nodexProvider = {
      ...provider,
      source: "nodex",
      displayName: "Nodex",
      instanceId: `nodex_codex_${"a".repeat(32)}`,
      models: [{ ...provider.models[0]!, slug: "gpt-6.1-sol", name: "GPT-6.1 Sol" }],
    } as AgentRuntimeProvider;
    vi.spyOn(agentRuntimeRuntime, "catalog").mockResolvedValue([codexProvider, nodexProvider]);
    const first = mountDraft("memory-credit");
    await choose(first.result, "gpt-6.1-sol");
    await act(async () => first.unmount());

    const next = mountDraft("memory-credit-next");
    await waitFor(() => expect(next.result.current.provider.modelCatalog?.loading).toBe(false));
    expect(next.result.current.provider.modelCatalog!.selected.binding.instanceId).toBe(
      nodexProvider.instanceId,
    );
    await act(async () => next.unmount());
  });
});

describe("Agent Runtime background work", () => {
  it("lists the Session's background tasks and stops or reads them through the Runtime", async () => {
    vi.spyOn(agentRuntimeRuntime, "catalog").mockResolvedValue([provider]);
    vi.spyOn(agentRuntimeRuntime, "control").mockResolvedValue({
      sessionId: "background-session",
      projectId: "project",
      threadId: "engine-thread",
      snapshot,
    });
    vi.spyOn(agentRuntimeRuntime, "subscribe").mockResolvedValue(() => {});
    const stopBackground = vi
      .spyOn(agentRuntimeRuntime, "stopBackground")
      .mockResolvedValue({ stopping: ["shell"] });
    vi.spyOn(agentRuntimeRuntime, "backgroundOutput").mockResolvedValue({
      text: "ready on :4321",
      truncated: true,
      totalBytes: 9000,
    });
    const { result, unmount } = renderHook(
      () =>
        useAgentRuntimeConversationAdapter({
          sessionId: "background-session",
          sessionUnread: false,
          executionRef: { runtimeId: "engine", threadId: "engine-thread" },
          projectId: "project",
          modelProjectId: "project",
          instances,
          onRefresh: async () => {},
          onOpenThread: () => {},
        }),
      { wrapper: RuntimeWorkbench },
    );
    // The composer no longer carries a background status line.
    await waitFor(() =>
      expect(result.current.provider.backgroundTasks?.tasks).toEqual([
        {
          id: "shell",
          kind: "command",
          label: "Serve docs preview",
          command: "pnpm docs:dev",
          owner: null,
          startedAtMs: Date.parse("2026-10-15T00:00:00.000Z"),
          stoppable: true,
          canStop: true,
          stopping: false,
        },
      ]),
    );
    expect(result.current.provider.notice).toBeNull();
    await expect(result.current.provider.backgroundTasks!.readOutput!("shell")).resolves.toEqual({
      text: "ready on :4321",
      truncated: true,
    });
    await act(async () => {
      await result.current.provider.backgroundTasks!.stop!("shell");
    });
    expect(stopBackground).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "background-session",
        threadId: "engine-thread",
        taskIds: ["shell"],
      }),
    );
    await waitFor(() =>
      expect(result.current.provider.backgroundTasks?.tasks[0]?.stopping).toBe(true),
    );
    await act(async () => unmount());
  });
});

describe("Agent Runtime conversation adapter", () => {
  it.each(["root", "child"] as const)(
    "projects Session unread changes only onto its root chat while viewing the %s",
    async (kind) => {
      const threadId = kind === "root" ? "engine-thread" : "child-thread";
      const sessionId = `unread-${kind}-session`;
      const conversation = {
        sessionId,
        threadId,
        projectId: "project",
        snapshot: {
          ...snapshot,
          projection: {
            ...snapshot.projection,
            thread: {
              ...snapshot.projection.thread,
              id: threadId,
              lineage: {
                ...snapshot.projection.thread.lineage,
                parentThreadId: kind === "child" ? "engine-thread" : null,
              },
            },
          },
        },
      };
      vi.spyOn(agentRuntimeRuntime, "catalog").mockResolvedValue([provider]);
      const control = vi.spyOn(agentRuntimeRuntime, "control").mockResolvedValue(conversation);
      const subscribe = vi.spyOn(agentRuntimeRuntime, "subscribe").mockResolvedValue(() => {});
      const { result, rerender, unmount } = renderHook(
        ({ unread }) =>
          useAgentRuntimeConversationAdapter({
            sessionId,
            sessionUnread: unread,
            executionRef: { runtimeId: "engine", threadId: "engine-thread" },
            threadId,
            projectId: "project",
            modelProjectId: "project",
            instances,
            onRefresh: async () => {},
            onOpenThread: () => {},
          }),
        { wrapper: RuntimeWorkbench, initialProps: { unread: true } },
      );
      try {
        await waitFor(() => expect(result.current.state.connection).toBe("ready"));
        expect(result.current.summary?.hasUnreadTurn).toBe(kind === "root");
        const runtime = result.current.runtime;
        const execution = runtime.read(threadId);
        await act(async () => rerender({ unread: false }));
        expect(result.current.summary?.hasUnreadTurn).toBe(false);
        await act(async () => rerender({ unread: true }));
        expect(result.current.summary?.hasUnreadTurn).toBe(kind === "root");
        expect(result.current.runtime).toBe(runtime);
        expect(runtime.read(threadId)).toBe(execution);
        expect(control).toHaveBeenCalledOnce();
        expect(subscribe).toHaveBeenCalledOnce();
      } finally {
        await act(async () => unmount());
      }
    },
  );

  it.each(["root", "child"] as const)(
    "admits a Session read only for its hydrated root while viewing the %s",
    async (kind) => {
      const threadId = kind === "root" ? "engine-thread" : "child-thread";
      const target = { sessionId: "read-session", threadId };
      vi.spyOn(agentRuntimeRuntime, "control").mockResolvedValue({
        ...target,
        projectId: "project",
        snapshot: {
          ...snapshot,
          projection: {
            ...snapshot.projection,
            thread: {
              ...snapshot.projection.thread,
              id: threadId,
              lineage: {
                ...snapshot.projection.thread.lineage,
                parentThreadId: kind === "child" ? "engine-thread" : null,
              },
            },
          },
        },
      });
      vi.spyOn(agentRuntimeRuntime, "subscribe").mockResolvedValue(() => {});
      const markUnread = vi.spyOn(workspaceSessionCommands, "markUnread").mockResolvedValue({
        commitSeq: 1,
        value: {
          id: target.sessionId,
          projectId: "project",
          noThreadFallbackTitle: "Task",
          displayTitle: "Task",
          activityAt: 0,
          managed: false,
          pinned: false,
          pinnedOrder: null,
          archived: false,
          archivedAt: null,
          snooze: null,
          wokeAt: null,
          pageTurn: null,
          canManage: true,
          canStop: true,
          unread: false,
          thread: null,
          executionRef: { runtimeId: "engine", threadId: "engine-thread" },
          createdAt: snapshot.projection.thread.createdAt,
          updatedAt: snapshot.projection.thread.updatedAt,
        },
      });
      const owner = new AgentRuntimeConversationOwner(target);
      const runtime = createAgentRuntimeConversationRuntime("codex", target, owner);
      await runtime.markRead(threadId);
      expect(markUnread).not.toHaveBeenCalled();
      const release = owner.retain();
      try {
        await owner.resume();
        await runtime.markRead("unrelated-thread");
        expect(markUnread).not.toHaveBeenCalled();
        await runtime.markRead(threadId);
        if (kind === "child") {
          expect(markUnread).not.toHaveBeenCalled();
          return;
        }
        expect(markUnread).toHaveBeenCalledExactlyOnceWith(target.sessionId, { unread: false });
      } finally {
        release();
      }
    },
  );

  it("opens the latest patch in Review by reading its withheld item from the bound chat", async () => {
    const target = { sessionId: "review-session", threadId: "engine-thread" };
    const file = { operation: "modify", path: "src/app.ts", additions: 1, deletions: 1 };
    const item = agentRuntimeRow("turnItems", {
      type: "file_change",
      threadId: target.threadId,
      id: "edit",
      runId: "editing-run",
      ordinal: 1,
      status: "completed",
      fileName: file.path,
      changes: [file],
      outputOmitted: true,
      updatedAt: snapshot.projection.updatedAt,
    });
    const row = agentRuntimeRow("visibleTurnItems", {
      sourceThreadId: target.threadId,
      sourceItemId: item.id,
      visibility: "local",
      position: 0,
      item,
    });
    vi.spyOn(agentRuntimeRuntime, "read").mockResolvedValue({
      ...target,
      projectId: "project",
      snapshot: agentRuntimeSnapshotFixture({ projection: { visibleTurnItems: [row] } }),
    });
    vi.spyOn(agentRuntimeRuntime, "subscribe").mockResolvedValue(() => {});
    vi.spyOn(agentRuntimeRuntime, "item").mockImplementation(async (address) => {
      if (
        address.threadId !== target.threadId ||
        address.sourceThreadId !== item.threadId ||
        address.itemId !== item.id ||
        item.type !== "file_change"
      )
        return null;
      return {
        ...item,
        outputOmitted: false,
        changes: [{ ...file, diff: "@@ -1 +1 @@\n-old\n+updated" }],
      };
    });
    const owner = new AgentRuntimeConversationOwner(target);
    const runtime = createAgentRuntimeConversationRuntime("codex", target, owner);
    const { result, unmount } = renderHook(() =>
      connectedReviewDiffPanelTestHelpers.useReviewDiffs(runtime, target.threadId, null, null),
    );
    try {
      await waitFor(() =>
        expect(result.current.conversationProjection.lastTurnPatch).toContain("+updated"),
      );
      expect(result.current.conversationProjection.lastTurnId).toBe("editing-run");
    } finally {
      await act(async () => unmount());
      owner.dispose();
    }
  });

  it("routes history to its bound Thread and keeps page failures out of attachment state", async () => {
    const target = { sessionId: "history-session", threadId: "engine-thread" };
    const read = vi.spyOn(agentRuntimeRuntime, "read").mockResolvedValue({
      ...target,
      projectId: "project",
      snapshot: { ...snapshot, historyCursor: "older", hasMoreHistory: true },
    });
    vi.spyOn(agentRuntimeRuntime, "subscribe").mockResolvedValue(() => {});
    const failure = new Error("Page unavailable");
    const history = vi
      .spyOn(agentRuntimeRuntime, "history")
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce({
        snapshotSequence: 1,
        items: [],
        nextCursor: null,
        hasMoreHistory: false,
      });
    const owner = new AgentRuntimeConversationOwner(target);
    const release = owner.readOwner.subscribeStructure(() => {});
    try {
      await owner.resume();
      const runtime = createAgentRuntimeConversationRuntime("codex", target, owner);
      const gap = owner.readOwner.readStructure()?.timeline?.find((entry) => entry.kind === "gap");
      if (gap?.kind !== "gap" || !gap.newerBoundary) throw new Error("Expected older history");
      const boundary = gap.newerBoundary;
      expect(runtime.history!("foreign-thread")).toBeNull();
      expect(history).not.toHaveBeenCalled();
      const historyPort = runtime.history!(target.threadId)!;
      await expect(historyPort.loadBoundary(boundary)).rejects.toBe(failure);
      expect(runtime.attachment(target.threadId)).toEqual({ status: "attached" });
      expect(owner.getSnapshot().error).toBeNull();
      await expect(historyPort.loadBoundary(boundary)).resolves.toBe("applied");
      expect(history).toHaveBeenLastCalledWith({ ...target, cursor: "older" });
      expect(history).toHaveBeenCalledTimes(2);
      expect(read).toHaveBeenCalledOnce();
    } finally {
      release();
    }
  });

  it("retires the bound history port when its reader reconnects even while an old page is pending", async () => {
    const target = { sessionId: "history-session", threadId: "engine-thread" };
    vi.spyOn(agentRuntimeRuntime, "read").mockResolvedValue({
      ...target,
      projectId: "project",
      snapshot: { ...snapshot, historyCursor: "older", hasMoreHistory: true },
    });
    let notify!: (event: AgentRuntimeSessionEvent) => void;
    vi.spyOn(agentRuntimeRuntime, "subscribe").mockImplementation(async (_target, listener) => {
      notify = listener;
      return () => {};
    });
    let completeOld!: (page: AgentHistoryPage) => void;
    const oldPage = new Promise<AgentHistoryPage>((resolve) => {
      completeOld = resolve;
    });
    const complete: AgentHistoryPage = {
      snapshotSequence: 1,
      items: [],
      nextCursor: null,
      hasMoreHistory: false,
    };
    const history = vi
      .spyOn(agentRuntimeRuntime, "history")
      .mockReturnValueOnce(oldPage)
      .mockResolvedValueOnce(complete);
    const owner = new AgentRuntimeConversationOwner(target);
    const runtime = createAgentRuntimeConversationRuntime("codex", target, owner);
    expect(runtime.history!(target.threadId)).toBeNull();
    const release = owner.readOwner.subscribeStructure(() => {});
    try {
      await owner.resume();
      const oldPort = runtime.history!(target.threadId)!;
      const oldGap = owner.readOwner
        .readStructure()
        ?.timeline?.find((entry) => entry.kind === "gap");
      if (oldGap?.kind !== "gap" || !oldGap.newerBoundary)
        throw new Error("Expected older history");
      const pending = oldPort.loadBoundary(oldGap.newerBoundary);
      await waitFor(() => expect(history).toHaveBeenCalledOnce());
      notify({ type: "reset-required", ...target, reason: "delivery-gap" });
      expect(runtime.history!(target.threadId)).toBeNull();
      await owner.resume();
      const gap = owner.readOwner.readStructure()?.timeline?.find((entry) => entry.kind === "gap");
      if (gap?.kind !== "gap" || !gap.newerBoundary) throw new Error("Expected older history");
      const currentPort = runtime.history!(target.threadId)!;
      expect(currentPort).not.toBe(oldPort);
      await expect(oldPort.loadBoundary(gap.newerBoundary)).resolves.toBe("stale");
      expect(history).toHaveBeenCalledOnce();
      await expect(currentPort.loadBoundary(gap.newerBoundary)).resolves.toBe("applied");
      expect(history).toHaveBeenCalledTimes(2);
      completeOld(complete);
      await expect(pending).resolves.toBe("stale");
    } finally {
      completeOld(complete);
      release();
    }
  });

  it("shares Claude draft intent across presentations and restores unsupported preferences on switching back", async () => {
    const binding = { driver: "claudeAgent" as const, instanceId: "intent-claude" };
    const configured = [{ binding, enabled: true, label: "Claude" }];
    const claude = {
      ...provider,
      instanceId: binding.instanceId!,
      driver: "claudeAgent",
      displayName: "Claude",
      slashCommands: [
        {
          name: "code-review",
          description: "Review changes",
          input: { hint: "[pull request]" },
          aliases: ["review"],
          builtin: true,
        },
        { name: "scan" },
      ],
      models: [
        {
          slug: "full",
          name: "Full",
          isCustom: false,
          capabilities: {
            optionDescriptors: [
              {
                id: "effort",
                label: "Effort",
                type: "select",
                options: ["low", "high", "max"].map((id) => ({ id, label: id })),
              },
              { id: "fastMode", label: "Speed", type: "boolean" },
              { id: "thinking", label: "Thinking", type: "boolean" },
              {
                id: "contextWindow",
                label: "Context",
                type: "select",
                options: [{ id: "1m", label: "1M" }],
              },
            ],
          },
        },
        {
          slug: "small",
          name: "Small",
          isCustom: false,
          capabilities: {
            optionDescriptors: [
              {
                id: "effort",
                label: "Effort",
                type: "select",
                options: [{ id: "low", label: "Low" }],
              },
            ],
          },
        },
      ],
    } as AgentRuntimeProvider;
    vi.spyOn(agentRuntimeRuntime, "catalog").mockResolvedValue([claude]);
    const useDraft = () =>
      useAgentRuntimeConversationAdapter({
        sessionId: "shared-claude-intent-draft",
        sessionUnread: false,
        projectId: "project",
        modelProjectId: "project",
        instances: configured,
        onRefresh: async () => {},
        onOpenThread: () => {},
      });
    const main = renderHook(useDraft, { wrapper: RuntimeWorkbench });
    const dock = renderHook(useDraft, { wrapper: RuntimeWorkbench });
    await waitFor(() => expect(main.result.current.selectedModel).toBe("full"));
    expect(main.result.current.provider.commands).toEqual([
      {
        name: "code-review",
        description: "Review changes",
        inputHint: "[pull request]",
        aliases: ["review"],
      },
      { name: "scan", description: "", inputHint: null, aliases: [] },
    ]);
    await act(async () => {
      await main.result.current.provider.nativeIntelligence!.change({
        effort: "max",
        fast: true,
        thinking: false,
        context: "1m",
      });
    });
    await waitFor(() => expect(dock.result.current.selectedEffort).toBe("max"));
    await waitFor(() =>
      expect(dock.result.current.provider.nativeIntelligence!.selected).toMatchObject({
        fast: true,
        thinking: false,
        context: "1m",
      }),
    );
    await act(async () => {
      await main.result.current.provider.modelCatalog!.choose({ binding, model: "small" });
    });
    expect(dock.result.current.selectedEffort).toBe("low");
    expect(dock.result.current.provider.nativeIntelligence!.selected).toMatchObject({
      fast: false,
      thinking: undefined,
      context: undefined,
    });
    await act(async () => {
      await dock.result.current.provider.modelCatalog!.choose({ binding, model: "full" });
    });
    expect(main.result.current.selectedEffort).toBe("max");
    expect(main.result.current.provider.nativeIntelligence!.selected).toMatchObject({
      fast: true,
      thinking: false,
      context: "1m",
    });
    await act(async () => {
      main.unmount();
      dock.unmount();
    });
    const reopened = renderHook(useDraft, { wrapper: RuntimeWorkbench });
    await waitFor(() => expect(reopened.result.current.selectedModel).toBe("full"));
    expect(reopened.result.current.selectedEffort).toBe("max");
    expect(reopened.result.current.provider.nativeIntelligence!.selected).toMatchObject({
      fast: true,
      thinking: false,
      context: "1m",
    });
    await act(async () => reopened.unmount());
  });
  it("publishes a child's keyed transcript after StrictMode releases and reuses its render lease", async () => {
    vi.spyOn(agentRuntimeRuntime, "catalog").mockResolvedValue([provider]);
    const answer: AgentTurnItem = {
      id: "strict-child-answer",
      threadId: "strict-child-thread",
      runId: "strict-child-run",
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      status: "completed",
      title: null,
      startedAt: "2026-10-14T00:00:00Z",
      completedAt: "2026-10-14T00:00:00Z",
      updatedAt: "2026-10-14T00:00:00Z",
      type: "assistant_message",
      messageId: "strict-answer",
      text: "The child completed its review.\n\n[Other](thread://other)",
      streaming: false,
    };
    const child = {
      sessionId: "strict-root-session",
      projectId: "project",
      threadId: "strict-child-thread",
      snapshot: {
        ...snapshot,
        projection: {
          ...snapshot.projection,
          thread: {
            ...snapshot.projection.thread,
            id: "strict-child-thread",
            lineage: {
              rootThreadId: "root-thread",
              parentThreadId: "root-thread",
              relationshipToParent: "subagent" as const,
            },
          },
          visibleTurnItems: [
            {
              position: 0,
              visibility: "local" as const,
              sourceThreadId: answer.threadId,
              sourceItemId: answer.id,
              item: answer,
            },
          ],
        },
      },
    };
    vi.spyOn(agentRuntimeRuntime, "control").mockResolvedValue(child);
    const read = vi.spyOn(agentRuntimeRuntime, "read").mockResolvedValue(child);
    const observers = new Set<() => void>();
    vi.spyOn(agentRuntimeRuntime, "subscribe").mockImplementation(async () => {
      const release = () => observers.delete(release);
      observers.add(release);
      return release;
    });
    const onOpenThread = vi.fn();
    const wrapper = ({ children }: PropsWithChildren) => (
      <StrictMode>
        <RuntimeWorkbench>{children}</RuntimeWorkbench>
      </StrictMode>
    );
    const useChildConversation = () => {
      const adapter = useAgentRuntimeConversationAdapter({
        sessionId: child.sessionId,
        sessionUnread: false,
        executionRef: { runtimeId: "engine", threadId: "root-thread" },
        threadId: child.threadId,
        projectId: "project",
        modelProjectId: "project",
        instances,
        onRefresh: async () => {},
        onOpenThread,
      });
      const transcript = adapter.runtime.transcriptReadOwner!(child.threadId);
      useEffect(() => transcript?.subscribeStructure(() => {}), [transcript]);
      return { adapter, transcript };
    };
    const { result, unmount } = renderHook(useChildConversation, { wrapper });
    await waitFor(() => {
      expect(result.current.adapter.state.connection).toBe("ready");
      expect(result.current.transcript?.readStructure()).not.toBeNull();
      expect(
        result.current.transcript?.readItem(
          JSON.stringify(["agent-run", answer.threadId, answer.runId]),
          answer.id,
        ),
      ).toMatchObject({ type: "agentMessage", text: answer.text });
    });
    const source = result.current.adapter.runtime.contentSource!(child.threadId);
    expect(source?.isCurrent()).toBe(true);
    // The real Runtime reader supplies the new token presenter without any native registry context.
    const markdown = render(
      <RuntimeWorkbench>
        <TestQueryProvider>
          <NodexTooltipProvider>
            <ConversationRuntimeContext value={result.current.adapter.runtime}>
              <CodexTranscriptReadOwnerContext value={result.current.transcript}>
                <ConversationMarkdownSourceProvider
                  projectId="project"
                  hostId="local"
                  threadId={child.threadId}
                  cwd="/workspace"
                  workspaceRoot="/workspace"
                  onOpenThread={result.current.adapter.actions.onOpenThread}
                >
                  <MarkdownCore
                    dialect="conversation"
                    content={answer.text}
                    nativeSource={{
                      kind: "item",
                      entityKey: JSON.stringify(["agent-run", answer.threadId, answer.runId]),
                      itemId: answer.id,
                    }}
                  />
                </ConversationMarkdownSourceProvider>
              </CodexTranscriptReadOwnerContext>
            </ConversationRuntimeContext>
          </NodexTooltipProvider>
        </TestQueryProvider>
      </RuntimeWorkbench>,
    );
    const link = await markdown.findByRole("button", { name: "Other" });
    await act(async () => {
      fireEvent.click(link);
      await Promise.resolve();
    });
    expect(onOpenThread).toHaveBeenCalledWith(
      "other",
      expect.objectContaining({ runtimeSessionId: child.sessionId, hostId: "local" }),
    );
    await act(async () => {
      markdown.unmount();
      await Promise.resolve();
    });
    expect(result.current.adapter.runtime.attachment(child.threadId)).toEqual({
      status: "attached",
    });
    // Someone is looking at the child, so its read is waited on.
    expect(read).toHaveBeenCalledExactlyOnceWith(
      { sessionId: child.sessionId, threadId: child.threadId },
      { background: false },
    );
    expect(observers.size).toBe(1);
    const concurrent = acquireAgentRuntimeConversationOwner({
      sessionId: child.sessionId,
      threadId: child.threadId,
    });
    expect(concurrent.owner.readOwner).toBe(result.current.transcript);
    let releaseConcurrent: () => void = () => {};
    await act(async () => {
      releaseConcurrent = concurrent.retain();
      await concurrent.owner.resume();
    });
    expect(read).toHaveBeenCalledTimes(1);
    expect(observers.size).toBe(1);
    await act(async () => {
      releaseConcurrent();
    });
    const transcript = result.current.transcript;
    await act(async () => {
      unmount();
      await Promise.resolve();
    });
    // A conversation the window just left stays current, so returning shows it with no reads.
    expect(observers.size).toBe(1);
    expect(transcript?.readStructure()).not.toBeNull();
    // Only its owning Session and root may show the transcript ahead of inspection.
    expect(isResidentAgentRuntimeChild(child, "root-thread")).toBe(true);
    expect(isResidentAgentRuntimeChild(child, "other-root")).toBe(false);
    expect(isResidentAgentRuntimeChild({ ...child, sessionId: "other" }, "root-thread")).toBe(
      false,
    );
    const back = renderHook(useChildConversation, { wrapper });
    expect(back.result.current.transcript).toBe(transcript);
    expect(back.result.current.adapter.state.connection).toBe("ready");
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => {
      back.unmount();
      await Promise.resolve();
    });
    expect(observers.size).toBe(1);
    await act(async () => {
      coolWarmConversations();
      await Promise.resolve();
    });
    expect(observers.size).toBe(0);
    expect(source?.isCurrent()).toBe(false);
    expect(isResidentAgentRuntimeChild(child, "root-thread")).toBe(false);
    expect(transcript?.readStructure()).toBeNull();
    expect(
      transcript?.readItem(JSON.stringify(["agent-run", answer.threadId, answer.runId]), answer.id),
    ).toBeNull();
  });
  it("retries a child read through its root Session and releases only the child's bounded owner", async () => {
    vi.spyOn(agentRuntimeRuntime, "catalog").mockResolvedValue([provider]);
    const read = vi.spyOn(agentRuntimeRuntime, "read");
    const control = vi
      .spyOn(agentRuntimeRuntime, "control")
      .mockRejectedValueOnce(new Error("History unavailable"))
      .mockResolvedValue({
        sessionId: "root-session",
        projectId: "project",
        threadId: "child-thread",
        snapshot: {
          ...snapshot,
          projection: {
            ...snapshot.projection,
            thread: { ...snapshot.projection.thread, id: "child-thread" },
          },
        },
      });
    const release = vi.fn();
    vi.spyOn(agentRuntimeRuntime, "subscribe").mockResolvedValue(release);
    const open = vi.fn();
    const { result, unmount } = renderHook(
      () =>
        useAgentRuntimeConversationAdapter({
          sessionId: "root-session",
          sessionUnread: false,
          executionRef: { runtimeId: "engine", threadId: "root-thread" },
          threadId: "child-thread",
          projectId: "project",
          modelProjectId: "project",
          instances,
          onRefresh: async () => {},
          onOpenThread: open,
        }),
      { wrapper: RuntimeWorkbench },
    );
    await waitFor(() => expect(result.current.state.connection).toBe("failed"));
    await act(async () => {
      await result.current.runtime.loadHistory("root-thread");
    });
    expect(control).toHaveBeenCalledTimes(1);
    await act(async () => {
      await result.current.runtime.loadHistory("child-thread");
    });
    await waitFor(() => expect(result.current.state.connection).toBe("ready"));
    expect(read).not.toHaveBeenCalled();
    expect(control).toHaveBeenCalledTimes(2);
    expect(control).toHaveBeenLastCalledWith(
      { sessionId: "root-session", threadId: "child-thread" },
      { background: false },
    );
    expect(result.current.runtime.read("root-thread")).toBeNull();
    await act(async () => {
      await result.current.actions.onOpenThread!("grandchild-thread", { hostId: "local" });
    });
    expect(open).toHaveBeenCalledWith("grandchild-thread", {
      hostId: "local",
      runtimeSessionId: "root-session",
    });
    await act(async () => {
      unmount();
      await Promise.resolve();
    });
    expect(release).toHaveBeenCalledOnce();
  });

  it("promotes the existing Session without reading transcript bodies and releases its observer", async () => {
    vi.spyOn(agentRuntimeRuntime, "catalog").mockResolvedValue([provider]);
    const launch = vi
      .spyOn(agentRuntimeRuntime, "launch")
      .mockResolvedValue({ sessionId: "draft", projectId: "project", threadId: "engine-thread" });
    const read = vi.spyOn(agentRuntimeRuntime, "read");
    const control = vi.spyOn(agentRuntimeRuntime, "control").mockResolvedValue({
      sessionId: "draft",
      projectId: "project",
      threadId: "engine-thread",
      snapshot,
    });
    const release = vi.fn();
    vi.spyOn(agentRuntimeRuntime, "subscribe").mockResolvedValue(release);
    const open = vi.fn();
    const refresh = vi.fn(async () => {});
    const { result, unmount } = renderHook(
      () =>
        useAgentRuntimeConversationAdapter({
          sessionId: "draft",
          sessionUnread: false,
          projectId: "project",
          modelProjectId: "project",
          instances,
          onRefresh: refresh,
          onOpenThread: open,
        }),
      { wrapper: RuntimeWorkbench },
    );
    await waitFor(() => expect(result.current.selectedModel).toBe("model"));
    await act(async () => {
      await result.current.actions.onStartThreadForSession!({
        projectId: "project",
        sessionId: "draft",
        prompt: "Build it",
      });
    });
    await waitFor(() => expect(result.current.state.connection).toBe("ready"));
    expect(launch.mock.calls[0]![0]).toMatchObject({
      sessionId: "draft",
      projectId: "project",
      message: { text: "Build it" },
    });
    // The Session it started from attaches in place; starting never navigates.
    expect(open).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(control).toHaveBeenCalledTimes(1);
    expect(result.current.runtime.read("engine-thread")?.threadId).toBe("engine-thread");
    await act(async () => {
      unmount();
      await Promise.resolve();
    });
    expect(release).toHaveBeenCalledOnce();
  });
});

describe("Agent Runtime image capabilities", () => {
  const imageProvider = {
    ...provider,
    models: [
      {
        slug: "vision",
        name: "Vision",
        isCustom: false,
        isDefault: true,
        capabilities: { optionDescriptors: [], inputModalities: ["text", "image"] },
      },
      {
        slug: "text",
        name: "Text",
        isCustom: false,
        capabilities: { optionDescriptors: [], inputModalities: ["text"] },
      },
      { slug: "unknown", name: "Unknown", isCustom: true, capabilities: null },
    ],
  } as unknown as AgentRuntimeProvider;

  it("uses the next message's model for image controls and refuses images before sending", async () => {
    vi.spyOn(agentRuntimeRuntime, "catalog").mockResolvedValue([imageProvider]);
    vi.spyOn(agentRuntimeRuntime, "control").mockResolvedValue({
      sessionId: "image-capability-session",
      projectId: "project",
      threadId: "engine-thread",
      snapshot: {
        ...snapshot,
        projection: {
          ...snapshot.projection,
          thread: {
            ...snapshot.projection.thread,
            modelSelection: { instanceId: "codex", model: "vision" },
          },
        },
      },
    });
    vi.spyOn(agentRuntimeRuntime, "subscribe").mockResolvedValue(() => {});
    const send = vi.spyOn(agentRuntimeRuntime, "message").mockResolvedValue({ sequence: 1 });
    const { result, unmount } = renderHook(
      () =>
        useAgentRuntimeConversationAdapter({
          sessionId: "image-capability-session",
          sessionUnread: false,
          executionRef: { runtimeId: "engine", threadId: "engine-thread" },
          projectId: "project",
          modelProjectId: "project",
          instances,
          onRefresh: async () => {},
          onOpenThread: () => {},
        }),
      { wrapper: RuntimeWorkbench },
    );
    await waitFor(() => expect(result.current.state.connection).toBe("ready"));
    await waitFor(() => expect(result.current.provider.modelCatalog?.loading).toBe(false));
    expect(supportsConversationProviderControl(result.current.provider, "images")).toBe(true);
    const entries = result.current.provider.modelCatalog!.entries;
    expect(entries.find((entry) => entry.model.id === "text")?.model.inputModalities).toEqual([
      "text",
    ]);
    expect(
      entries.find((entry) => entry.model.id === "unknown")?.model.inputModalities,
    ).not.toContain("image");
    const images = [{ source: "data:image/png;base64,aGVsbG8=" }];
    for (const model of ["text", "unknown"]) {
      await act(async () => {
        await result.current.provider.modelCatalog!.choose({
          binding: { driver: "codex", instanceId: "codex" },
          model,
        });
      });
      expect(supportsConversationProviderControl(result.current.provider, "images")).toBe(false);
      await act(async () => {
        await expect(
          result.current.actions.onSendPrompt!("Inspect this", {
            promptInput: { text: "Inspect this", images },
          }),
        ).rejects.toThrow(model === "text" ? "does not support image" : "has not reported image");
      });
      expect(send).not.toHaveBeenCalled();
    }
    await act(async () => {
      await result.current.actions.onSendPrompt!("Text still works");
    });
    expect(send.mock.calls[0]![0].message.modelSelection).toMatchObject({
      instanceId: "codex",
      model: "unknown",
    });
    await act(async () => {
      await result.current.provider.modelCatalog!.choose({
        binding: { driver: "codex", instanceId: "codex" },
        model: "vision",
      });
    });
    await act(async () => {
      await result.current.actions.onSendPrompt!("Inspect this", {
        promptInput: { text: "Inspect this", images },
      });
    });
    expect(send.mock.calls[1]![0].message.images).toEqual(images);
    await act(async () => unmount());
  });
});

describe("Host OpenCode setup", () => {
  it("reloads the catalog once OpenCode is ready without replacing the chosen model", async () => {
    const binding = {
      driver: "opencode",
      instanceId: "opencode_c2rJrNSkj15MORZec1QoCBQISQyVH6s-6y_wSMvOUJw",
    } as const;
    const missingOpenCode = {
      ...provider,
      instanceId: binding.instanceId,
      driver: "opencode",
      displayName: "OpenCode",
      installed: false,
      status: "error",
      models: [],
    } as unknown as AgentRuntimeProvider;
    const readyOpenCode = {
      ...missingOpenCode,
      installed: true,
      status: "ready",
      models: [
        { slug: "opencode/glm-free", name: "GLM Free", isCustom: false, capabilities: null },
      ],
    } as unknown as AgentRuntimeProvider;
    const catalog = vi
      .spyOn(agentRuntimeRuntime, "catalog")
      .mockResolvedValue([codexProvider, missingOpenCode]);
    const publishSetup = new Set<(state: OpenCodeSetupState) => void>();
    vi.spyOn(openCodeSetupRuntime, "read").mockResolvedValue(setupState(1));
    vi.spyOn(openCodeSetupRuntime, "subscribe").mockImplementation((listener) => {
      publishSetup.add(listener);
      return () => {
        publishSetup.delete(listener);
      };
    });
    const configured = [
      { binding, label: "OpenCode", enabled: true, usesHostExecutable: true },
    ] as const;
    const { result, unmount } = renderHook(
      () =>
        useAgentRuntimeConversationAdapter({
          sessionId: "opencode-setup-draft",
          sessionUnread: false,
          projectId: "project",
          modelProjectId: "project",
          instances: configured,
          onRefresh: async () => {},
          onOpenThread: () => {},
        }),
      { wrapper: SavedSettingsWorkbench },
    );
    await waitFor(() => {
      const modelCatalog = result.current.provider.modelCatalog;
      expect(modelCatalog?.loading).toBe(false);
      expect(modelCatalog?.setups?.find(({ kind }) => kind === binding.driver)?.hint).toBe(
        "Install",
      );
    });
    await act(async () => {
      await result.current.provider.modelCatalog!.choose({
        binding: { driver: "codex", instanceId: "codex" },
        model: "gpt-mini",
      });
    });
    expect(result.current.selectedModel).toBe("gpt-mini");

    catalog.mockResolvedValue([codexProvider, readyOpenCode]);
    await act(async () => {
      for (const publish of publishSetup)
        publish(
          setupState(2, {
            executable: readyExecutable(),
            installation: { phase: "succeeded", log: { lines: [], progress: 1 } },
          }),
        );
    });
    // OpenCode's models start off, so a search is what brings this one back.
    await waitFor(() =>
      expect(
        result.current.provider.modelCatalog?.off?.entries.map((entry) => entry.model.id),
      ).toContain("opencode/glm-free"),
    );
    expect(catalog).toHaveBeenLastCalledWith({ refresh: true });
    expect(
      result.current.provider.modelCatalog?.setups?.some(({ kind }) => kind === binding.driver),
    ).toBe(false);
    expect(result.current.selectedModel).toBe("gpt-mini");
    await act(async () => unmount());
  });
});

it("offers a model's reasoning control as its effort levels, never as an option row", async () => {
  const binding = { driver: "opencode", instanceId: "reasoning-options" } as const;
  const model = "model";
  const openCode: AgentRuntimeProvider = {
    ...provider,
    instanceId: binding.instanceId!,
    driver: "opencode",
    models: [
      {
        ...provider.models[0]!,
        slug: model,
        capabilities: {
          optionDescriptors: [
            {
              id: "variant",
              role: "reasoning",
              label: "Reasoning",
              type: "select",
              options: [
                { id: "low", label: "Low" },
                { id: "xhigh", label: "Xhigh" },
              ],
            },
            {
              id: "agent",
              label: "Agent",
              type: "select",
              options: [{ id: "build", label: "Build" }],
            },
          ],
        },
      },
    ],
  };
  policyState.settings = setModelOn(DEFAULT_MODEL_POLICY, openCode, model, true);
  vi.spyOn(agentRuntimeRuntime, "catalog").mockResolvedValue([openCode]);
  const { result, unmount } = renderHook(
    () =>
      useAgentRuntimeConversationAdapter({
        sessionId: "opencode-reasoning-draft",
        sessionUnread: false,
        projectId: "project",
        modelProjectId: "project",
        instances: [{ binding, label: "OpenCode", enabled: true }],
        onRefresh: async () => {},
        onOpenThread: () => {},
      }),
    { wrapper: RuntimeWorkbench },
  );
  await waitFor(() =>
    expect(result.current.provider.modelCatalog?.configOptions?.map(({ id }) => id)).toEqual([
      "agent",
    ]),
  );
  expect(
    result.current.models
      .find((entry) => entry.id === model)
      ?.supportedReasoningEfforts.map(({ reasoningEffort }) => reasoningEffort),
  ).toEqual(["low", "xhigh"]);
  await act(async () => unmount());
});

describe("Agent Runtime imported native history", () => {
  it.each([
    {
      capabilities: { canLoad: true, canResume: false },
      description:
        "Send a message to continue. ACP personal will try to restore the earlier messages.",
    },
    {
      capabilities: { canLoad: false, canResume: true },
      description:
        "Send a message to continue. ACP personal keeps the earlier context, but its messages can't be shown here.",
    },
  ])(
    "explains history the Agent hasn't restored yet ($capabilities)",
    async ({ capabilities, description }) => {
      const binding = { driver: "acpRegistry" as const, instanceId: "acp-personal" };
      const instanceId = binding.instanceId!;
      const modelSelection = { instanceId, model: "default" };
      const imported = agentRuntimeSnapshotFixture({
        thread: { modelSelection, activeProviderThreadId: "imported-thread" },
        projection: {
          providerThreads: [
            agentRuntimeRow("providerThreads", {
              id: "imported-thread",
              appThreadId: "engine-thread",
              providerInstanceId: instanceId,
              providerSessionId: null,
              status: "not_loaded",
              nativeThreadRef: { driver: "acpRegistry", nativeId: "native", strength: "strong" },
              nativeMetadata: { nativeImport: capabilities },
            }),
          ],
        },
      });
      const conversation = {
        sessionId: "imported-session",
        projectId: "project",
        threadId: "engine-thread",
        snapshot: imported,
      };
      vi.spyOn(agentRuntimeRuntime, "catalog").mockResolvedValue([
        provider,
        { ...provider, instanceId, driver: "acpRegistry", displayName: "ACP personal" },
      ]);
      vi.spyOn(agentRuntimeRuntime, "control").mockResolvedValue(conversation);
      vi.spyOn(agentRuntimeRuntime, "read").mockResolvedValue(conversation);
      vi.spyOn(agentRuntimeRuntime, "subscribe").mockResolvedValue(() => {});
      const { result, unmount } = renderHook(
        () => {
          const adapter = useAgentRuntimeConversationAdapter({
            sessionId: "imported-session",
            sessionUnread: false,
            executionRef: { runtimeId: "engine", threadId: "engine-thread" },
            projectId: "project",
            modelProjectId: "project",
            instances: [{ binding, label: "ACP personal", enabled: true }],
            onRefresh: async () => {},
            onOpenThread: () => {},
          });
          const transcript = adapter.runtime.transcriptReadOwner?.("engine-thread");
          useEffect(() => transcript?.subscribeStructure(() => {}), [transcript]);
          return adapter;
        },
        { wrapper: RuntimeWorkbench },
      );
      await waitFor(() =>
        expect(result.current.provider.emptyHistory).toEqual({
          title: "Imported from ACP personal",
          description,
        }),
      );
      await act(async () => unmount());
    },
  );
});

describe("Agent Runtime sent-message editing capabilities", () => {
  it.each([
    { driver: "opencode", supportsConversationRollback: true, editable: true },
    { driver: "acpRegistry", supportsConversationRollback: undefined, editable: false },
    { driver: "acpRegistry", supportsConversationRollback: false, editable: false },
  ])(
    "requires an explicit historical rewind capability: $driver/$supportsConversationRollback",
    async ({ driver, supportsConversationRollback, editable }) => {
      const binding =
        driver === "opencode"
          ? { driver: "opencode" as const, instanceId: "edit-capability-agent" }
          : { driver: "acpRegistry" as const, instanceId: "edit-capability-agent" };
      const instanceId = binding.instanceId!;
      vi.spyOn(agentRuntimeRuntime, "catalog").mockResolvedValue([
        {
          ...provider,
          instanceId,
          driver,
          supportsConversationRollback,
        } as AgentRuntimeProvider,
      ]);
      vi.spyOn(agentRuntimeRuntime, "control").mockResolvedValue({
        sessionId: "edit-capability-session",
        projectId: "project",
        threadId: "engine-thread",
        snapshot: agentRuntimeSnapshotFixture({
          thread: { modelSelection: { instanceId, model: "model" } },
        }),
      });
      vi.spyOn(agentRuntimeRuntime, "subscribe").mockResolvedValue(() => {});
      const { result, unmount } = renderHook(
        () =>
          useAgentRuntimeConversationAdapter({
            sessionId: "edit-capability-session",
            sessionUnread: false,
            executionRef: { runtimeId: "engine", threadId: "engine-thread" },
            projectId: "project",
            modelProjectId: "project",
            instances: [{ binding, enabled: true, label: "Editing capability test" }],
            onRefresh: async () => {},
            onOpenThread: () => {},
          }),
        { wrapper: RuntimeWorkbench },
      );
      try {
        await waitFor(() => expect(result.current.state.connection).toBe("ready"));
        await waitFor(() => expect(result.current.provider.modelCatalog?.loading).toBe(false));
        await waitFor(() =>
          expect(result.current.state.view?.capabilityFlags.canEditUserTurns).toBe(editable),
        );
      } finally {
        await act(async () => unmount());
      }
    },
  );
});

describe("Agent Runtime effective image capability", () => {
  it("refreshes image support after a live ACP handshake without replacing the model's options", async () => {
    const binding = { driver: "acpRegistry" as const, instanceId: "live-image-negotiation" };
    const instanceId = binding.instanceId!;
    const sessionId = "live-image-negotiation-session";
    const options = [{ id: "effort", value: "high" }];
    const liveProvider = (inputModalities?: ("text" | "image")[]) =>
      ({
        ...provider,
        instanceId,
        driver: "acpRegistry",
        models: [
          {
            slug: "model",
            name: "Model",
            isCustom: false,
            capabilities: {
              ...(inputModalities ? { inputModalities } : {}),
              optionDescriptors: [
                {
                  id: "effort",
                  label: "Effort",
                  type: "select",
                  options: [{ id: "high", label: "High" }],
                },
              ],
            },
          },
        ],
      }) as AgentRuntimeProvider;
    let catalog = liveProvider();
    vi.spyOn(agentRuntimeRuntime, "catalog").mockImplementation(async () => [catalog]);
    vi.spyOn(agentRuntimeRuntime, "control").mockResolvedValue({
      sessionId,
      projectId: "project",
      threadId: "engine-thread",
      snapshot: {
        ...snapshot,
        projection: {
          ...snapshot.projection,
          thread: {
            ...snapshot.projection.thread,
            modelSelection: { instanceId, model: "model", options },
          },
        },
      },
    });
    const listeners = new Set<(event: AgentRuntimeSessionEvent) => void>();
    vi.spyOn(agentRuntimeRuntime, "subscribe").mockImplementation(async (_input, listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    });
    const send = vi.spyOn(agentRuntimeRuntime, "message").mockResolvedValue({ sequence: 1 });
    const configured = [{ binding, enabled: true, label: "ACP" }];
    const { result, unmount } = renderHook(
      () =>
        useAgentRuntimeConversationAdapter({
          sessionId,
          sessionUnread: false,
          executionRef: { runtimeId: "engine", threadId: "engine-thread" },
          projectId: "project",
          modelProjectId: "project",
          instances: configured,
          onRefresh: async () => {},
          onOpenThread: () => {},
        }),
      { wrapper: RuntimeWorkbench },
    );
    const handshake = async (sequence: number) => {
      await act(async () => {
        for (const listener of listeners)
          listener({
            type: "event",
            subscriptionId: "live-images",
            sessionId,
            threadId: "engine-thread",
            event: {
              sequence,
              commandId: null,
              event: {
                id: `handshake:${sequence}`,
                type: sequence === 2 ? "provider-session.attached" : "provider-session.updated",
                threadId: "engine-thread",
                occurredAt: "2026-10-22T00:00:00.000Z",
                payload: {
                  id: "live-acp-session",
                  providerInstanceId: instanceId,
                  driver: "acpRegistry",
                  status: "ready",
                  cwd: "/workspace",
                  model: "model",
                  capabilities: { sessions: { supportsProviderSwitchingViaHandoff: true } },
                  createdAt: "2026-10-22T00:00:00.000Z",
                  updatedAt: `2026-10-22T00:00:0${sequence}.000Z`,
                  lastError: null,
                },
              },
            },
          } as unknown as AgentRuntimeSessionEvent);
        await Promise.resolve();
      });
    };
    const promptInput = {
      text: "Inspect this",
      images: [{ source: "data:image/png;base64,aW1hZ2U=" }],
    };
    try {
      await waitFor(() => expect(result.current.state.connection).toBe("ready"));
      await waitFor(() => expect(result.current.provider.modelCatalog?.loading).toBe(false));
      expect(result.current.provider.controls?.images).toBe(false);
      expect(result.current.provider.imageInputUnavailableReason).toContain("has not reported");
      catalog = liveProvider(["text", "image"]);
      await handshake(2);
      await waitFor(() => expect(result.current.provider.controls?.images).toBe(true));
      expect(result.current.provider.modelCatalog?.selected.options).toEqual(options);
      await act(async () => {
        await result.current.actions.onSendPrompt!(promptInput.text, { promptInput });
      });
      expect(send).toHaveBeenCalledOnce();
      catalog = liveProvider(["text"]);
      await handshake(3);
      await waitFor(() => expect(result.current.provider.controls?.images).toBe(false));
      expect(result.current.provider.modelCatalog?.selected.options).toEqual(options);
      await act(async () => {
        await expect(
          result.current.actions.onSendPrompt!(promptInput.text, { promptInput }),
        ).rejects.toThrow("does not support image");
      });
      expect(send).toHaveBeenCalledOnce();
    } finally {
      await act(async () => unmount());
    }
  });

  it("edits a queued vision message after choosing a text-only model for the next message", async () => {
    const sessionId = "queued-image-capability-session";
    const imageProvider = {
      ...provider,
      models: [
        {
          slug: "vision",
          name: "Vision",
          isCustom: false,
          capabilities: { inputModalities: ["text", "image"] },
        },
        {
          slug: "text-only",
          name: "Text only",
          isCustom: false,
          capabilities: { inputModalities: ["text"] },
        },
      ],
    } as AgentRuntimeProvider;
    const conversation = {
      sessionId,
      projectId: "project",
      threadId: "engine-thread",
      snapshot: agentRuntimeSnapshotFixture({
        thread: { modelSelection: { instanceId: "codex", model: "vision" } },
        projection: {
          runs: [
            agentRuntimeRow("runs", {
              id: "queued-vision-run",
              threadId: "engine-thread",
              ordinal: 1,
              providerInstanceId: "codex",
              providerThreadId: null,
              rootNodeId: null,
              activeAttemptId: null,
              userMessageId: "queued-vision-message",
              modelSelection: { instanceId: "codex", model: "vision" },
              status: "queued",
              requestedAt: "2026-10-22T00:00:00.000Z",
              startedAt: null,
              completedAt: null,
              checkpointId: null,
              contextHandoffId: null,
            }),
          ],
        },
      }),
    };
    vi.spyOn(agentRuntimeRuntime, "catalog").mockResolvedValue([imageProvider]);
    vi.spyOn(agentRuntimeRuntime, "control").mockResolvedValue(conversation);
    vi.spyOn(agentRuntimeRuntime, "read").mockResolvedValue(conversation);
    vi.spyOn(agentRuntimeRuntime, "subscribe").mockResolvedValue(() => {});
    vi.mocked(agentRuntimeRuntime.readQueuePage).mockResolvedValue({
      snapshotSequence: 1,
      entries: [
        {
          runId: "queued-vision-run",
          userMessageId: "queued-vision-message",
          userItemId: "queued-vision-item",
          queuePosition: 1,
          held: false,
          requestedAt: "2026-10-22T00:00:00.000Z",
        },
      ],
      nextCursor: null,
      nextRunId: null,
    });
    vi.mocked(agentRuntimeRuntime.readQueuedPreview).mockResolvedValue({
      threadId: "engine-thread",
      runId: "queued-vision-run",
      messageId: "queued-vision-message",
      text: "Inspect this",
      images: [],
      pastedTexts: [],
    });
    vi.mocked(agentRuntimeRuntime.readRunMessage).mockResolvedValue({
      id: "queued-vision-message",
      threadId: "engine-thread",
      role: "user",
      runId: "queued-vision-run",
      nodeId: null,
      streaming: false,
      text: "Inspect this",
      attachments: [],
      createdAt: "2026-10-22T00:00:00.000Z",
      updatedAt: "2026-10-22T00:00:00.000Z",
      createdBy: "user",
      creationSource: "web",
    });
    const edit = vi.spyOn(agentRuntimeRuntime, "queue").mockResolvedValue({ sequence: 1 });
    const { result, unmount } = renderHook(
      () =>
        useAgentRuntimeConversationAdapter({
          sessionId,
          sessionUnread: false,
          executionRef: { runtimeId: "engine", threadId: "engine-thread" },
          projectId: "project",
          modelProjectId: "project",
          instances,
          onRefresh: async () => {},
          onOpenThread: () => {},
        }),
      { wrapper: RuntimeWorkbench },
    );
    let releaseTranscript: (() => void) | undefined;
    try {
      await waitFor(() => expect(result.current.state.connection).toBe("ready"));
      await waitFor(() => expect(result.current.provider.modelCatalog?.loading).toBe(false));
      await act(async () => {
        releaseTranscript = result.current.runtime
          .transcriptReadOwner?.("engine-thread")
          ?.subscribeStructure(() => {});
        await Promise.resolve();
      });
      await waitFor(() =>
        expect(result.current.state.view?.queuedFollowUps?.entries[0]?.followUpId).toBe(
          "queued-vision-run",
        ),
      );
      await act(async () => {
        await result.current.provider.modelCatalog!.choose({
          binding: { driver: "codex", instanceId: "codex" },
          model: "text-only",
        });
      });
      expect(result.current.provider.controls?.images).toBe(false);
      const images = [{ source: "data:image/png;base64,aW1hZ2U=" }];
      await act(async () => {
        await expect(
          result.current.actions.onReplaceQueuedFollowUp!(
            "engine-thread",
            "queued-vision-run",
            1,
            "Inspect this updated image",
            { promptInput: { text: "Inspect this updated image", images } },
          ),
        ).resolves.toBe(true);
      });
      expect(edit).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "edit",
          runId: "queued-vision-run",
          message: expect.objectContaining({ text: "Inspect this updated image", images }),
        }),
      );
      expect(edit.mock.calls[0]![0]).toHaveProperty("message");
      const edited = edit.mock.calls[0]![0];
      expect(edited.action === "edit" && edited.message.modelSelection).toBeUndefined();
      expect(result.current.selectedModel).toBe("text-only");
    } finally {
      await act(async () => {
        releaseTranscript?.();
        unmount();
      });
    }
  });
});

describe("Agent Runtime sent-image edit admission", () => {
  it.each([
    { currentModel: "vision", configuredModel: "text-only", accepted: false },
    { currentModel: "text-only", configuredModel: "vision", accepted: true },
  ])(
    "checks the configured $configuredModel model before rewinding a sent image from $currentModel",
    async ({ currentModel, configuredModel, accepted }) => {
      const sessionId = `sent-image-edit-${configuredModel}`;
      const target = { sessionId, threadId: "engine-thread" };
      const providers = [
        {
          ...provider,
          supportsConversationRollback: true,
          models: [
            {
              slug: "vision",
              name: "Vision",
              isCustom: false,
              capabilities: { inputModalities: ["text", "image"] },
            },
            {
              slug: "text-only",
              name: "Text only",
              isCustom: false,
              capabilities: { inputModalities: ["text"] },
            },
          ],
        },
      ] as AgentRuntimeProvider[];
      vi.spyOn(agentRuntimeRuntime, "catalog").mockResolvedValue(providers);
      vi.spyOn(agentRuntimeRuntime, "control").mockResolvedValue({
        ...target,
        projectId: "project",
        snapshot: {
          ...snapshot,
          projection: {
            ...snapshot.projection,
            thread: {
              ...snapshot.projection.thread,
              modelSelection: { instanceId: "codex", model: currentModel },
            },
          },
        },
      });
      vi.spyOn(agentRuntimeRuntime, "subscribe").mockResolvedValue(() => {});
      const images = [{ source: "/attachments/chart.png", caption: "chart.png" }];
      const acquired = acquireAgentRuntimeConversationOwner(target);
      vi.spyOn(acquired.owner, "readSentMessage").mockResolvedValue({
        message: {
          id: "sent-image-message",
          threadId: target.threadId,
          runId: "sent-image-run",
          nodeId: null,
          role: "user",
          text: "Inspect this",
          attachments: [
            {
              type: "image",
              id: "sent-image-attachment",
              name: "chart.png",
              mimeType: "image/png",
              sizeBytes: 10,
            },
          ],
          streaming: false,
          createdBy: "user",
          creationSource: "web",
          createdAt: "2026-10-22T00:00:00.000Z",
          updatedAt: "2026-10-22T00:00:00.000Z",
        },
        images,
      });
      const send = vi.spyOn(agentRuntimeRuntime, "rewriteMessage");
      if (accepted) send.mockResolvedValue({ sequence: 1 });
      else send.mockRejectedValue(new Error("This model does not support image attachments."));
      const { result, unmount } = renderHook(
        () =>
          useAgentRuntimeConversationAdapter({
            sessionId,
            sessionUnread: false,
            executionRef: { runtimeId: "engine", threadId: target.threadId },
            projectId: "project",
            modelProjectId: "project",
            instances,
            onRefresh: async () => {},
            onOpenThread: () => {},
          }),
        { wrapper: RuntimeWorkbench },
      );
      // This is the same raw config form accepted by splitCodexPromptAgentConfigLines.
      const message = `:agent-config{model="${configuredModel}"}\nInspect this again`;
      try {
        await waitFor(() => expect(result.current.state.connection).toBe("ready"));
        await waitFor(() => expect(result.current.provider.modelCatalog?.loading).toBe(false));
        await act(async () => {
          const editing = result.current.actions.onEditUserTurn!({
            threadId: target.threadId,
            turnId: "sent-image-run",
            message,
            images,
          });
          if (accepted) await editing;
          else await expect(editing).rejects.toThrow("does not support image");
        });
        if (accepted) {
          expect(send).toHaveBeenCalledOnce();
          expect(send).toHaveBeenCalledWith(
            expect.objectContaining({
              ...target,
              message: expect.objectContaining({ images }),
            }),
          );
        } else {
          expect(send).not.toHaveBeenCalled();
        }
      } finally {
        await act(async () => unmount());
      }
    },
  );
});

it.each([false, true])(
  "preserves the remaining request identity after partial admission (in-flight edit: %s)",
  async (editFirst) => {
    vi.spyOn(questionDraftStore, "flush").mockResolvedValue();
    const target = { sessionId: `question-batch-session-${editFirst}`, threadId: "engine-thread" };
    const at = snapshot.projection.thread.createdAt;
    const question = (
      id: string,
      ordinal: number,
    ): Extract<AgentTurnItem, { type: "user_input_request" }> => ({
      id,
      threadId: target.threadId,
      runId: null,
      nodeId: `${id}:node`,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal,
      status: "waiting",
      title: null,
      startedAt: at,
      completedAt: null,
      updatedAt: at,
      type: "user_input_request",
      requestId: id,
      responseMode: "message",
      questions: [{ id: "q", header: "Question", question: `Answer ${id}?`, options: [] }],
    });
    const questions = [question("first", 1), question("second", 2)];
    vi.spyOn(agentRuntimeRuntime, "read").mockResolvedValue({
      ...target,
      projectId: "project",
      snapshot: agentRuntimeSnapshotFixture({
        projection: {
          visibleTurnItems: questions.map((item, position) => ({
            position,
            visibility: "local",
            sourceThreadId: target.threadId,
            sourceItemId: item.id,
            item,
          })),
        },
      }),
    });
    vi.spyOn(agentRuntimeRuntime, "subscribe").mockResolvedValue(() => {});
    const owner = new AgentRuntimeConversationOwner(target);
    let ids: string[] = [];
    const respond = vi
      .spyOn(agentRuntimeRuntime, "respond")
      .mockImplementationOnce(async () => {
        if (editFirst) owner.asyncQuestions.setDraft(target.threadId, ids[0]!, "Revised Alpha");
        return { sequence: 2 };
      })
      .mockRejectedValueOnce(new Error("Second request outcome unknown"))
      .mockResolvedValue({ sequence: 3 });
    const release = owner.readOwner.subscribeStructure(() => {});
    try {
      await owner.resume();
      const port = createAgentRuntimeConversationRuntime("codex", target, owner).asyncQuestions!;
      ids = Object.keys(owner.asyncQuestions.read(target.threadId).questions);
      questions.forEach((item) => owner.asyncQuestions.receive(target.threadId, item.id));
      owner.asyncQuestions.setDraft(target.threadId, ids[0]!, "Alpha");
      owner.asyncQuestions.setDraft(target.threadId, ids[1]!, "Beta");
      owner.asyncQuestions.select(target.threadId, ids[1]!);
      await expect(owner.asyncQuestions.submit(target.threadId, port.deliver)).rejects.toThrow(
        "Second request outcome unknown",
      );
      expect(owner.asyncQuestions.read(target.threadId).openIds).toEqual(
        editFirst ? ids : [ids[1]],
      );
      await owner.asyncQuestions.submit(target.threadId, port.deliver);
      expect(respond.mock.calls.map(([input]) => input.requestId)).toEqual(
        editFirst ? ["first", "second", "first", "second"] : ["first", "second", "second"],
      );
      const secondAttempts = respond.mock.calls.filter(([input]) => input.requestId === "second");
      expect(secondAttempts[0]?.[0].submissionId).toBeTypeOf("string");
      expect(secondAttempts[1]?.[0].submissionId).toBe(secondAttempts[0]?.[0].submissionId);
      if (editFirst) {
        expect(respond.mock.calls[2]?.[0].answers).toEqual({ q: "Revised Alpha" });
        expect(respond.mock.calls[2]?.[0].submissionId).not.toBe(
          respond.mock.calls[0]?.[0].submissionId,
        );
      }
    } finally {
      release();
      owner.dispose();
    }
  },
);

it("separates off models, preserves provider switches, and enables only non-credit choices", async () => {
  const credit: AgentRuntimeProvider = {
    ...provider,
    source: "nodex",
    instanceId: `nodex_codex_${"a".repeat(32)}`,
    models: [{ ...provider.models[0]!, slug: "gpt-6.1-sol", name: "GPT-6.1 Sol" }],
  };
  const local = {
    ...provider,
    models: [...provider.models, { ...provider.models[0]!, slug: "extra", name: "Extra" }],
  };
  policyState.settings = setModelOn(
    setModelOn(DEFAULT_MODEL_POLICY, local, provider.models[0]!.slug, false),
    credit,
    "gpt-6.1-sol",
    false,
  );
  vi.spyOn(agentRuntimeRuntime, "catalog").mockResolvedValue([local, credit]);
  const { result, unmount, rerender } = renderHook(
    () =>
      useAgentRuntimeConversationAdapter({
        sessionId: "policy-draft",
        sessionUnread: false,
        projectId: "project",
        modelProjectId: "project",
        instances,
        onRefresh: async () => {},
        onOpenThread: () => {},
      }),
    { wrapper: RuntimeWorkbench },
  );
  await waitFor(() => expect(result.current.provider.modelCatalog?.off?.count).toBe(2));
  const catalog = result.current.provider.modelCatalog!;
  expect(catalog.entries.map((entry) => entry.model.id)).toEqual(["extra"]);
  expect(catalog.off?.entries.map((entry) => entry.model.id)).toEqual([
    provider.models[0]!.slug,
    "gpt-6.1-sol",
  ]);
  const creditEntry = catalog.off!.entries.find((entry) => entry.spendsCredit)!;
  await expect(catalog.off!.choose(creditEntry.selection)).rejects.toThrow("Settings → Agents");
  const localEntry = catalog.off!.entries.find((entry) => !entry.spendsCredit)!;
  await act(async () => {
    await catalog.off!.choose(localEntry.selection);
    rerender();
  });
  await waitFor(() =>
    expect(result.current.provider.modelCatalog?.selected.model).toBe(provider.models[0]!.slug),
  );
  // Turning the chosen model off again leaves the chat on it, marked off.
  await act(async () => {
    policyState.settings = setModelOn(policyState.settings, local, provider.models[0]!.slug, false);
    rerender();
  });
  await waitFor(() =>
    expect(result.current.provider.modelCatalog?.currentModelOff?.code).toBe("model_off"),
  );
  await act(async () => unmount());
});

it("filters Nodex choices by policy and keeps an off model selected in its own chat", async () => {
  const managed = [
    {
      ...provider,
      source: "nodex",
      displayName: "Nodex",
      instanceId: `nodex_codex_${"a".repeat(32)}`,
      models: [{ ...provider.models[0]!, slug: "gpt-6.1-sol", name: "GPT-6.1 Sol" }],
    },
    {
      ...provider,
      source: "nodex",
      driver: "claudeAgent",
      displayName: "Nodex",
      instanceId: `nodex_claude_${"a".repeat(32)}`,
      models: [{ ...provider.models[0]!, slug: "claude-opus-5-5", name: "Claude Opus 5.5" }],
    },
  ] as AgentRuntimeProvider[];
  vi.spyOn(agentRuntimeRuntime, "catalog").mockResolvedValue([provider, ...managed]);
  const { result, unmount, rerender } = renderHook(
    () =>
      useAgentRuntimeConversationAdapter({
        sessionId: "nodex-draft",
        sessionUnread: false,
        projectId: "project",
        modelProjectId: "project",
        instances,
        onRefresh: async () => {},
        onOpenThread: () => {},
      }),
    { wrapper: RuntimeWorkbench },
  );
  await waitFor(() => expect(result.current.provider.modelCatalog?.entries).toHaveLength(3));
  for (const instance of managed) {
    const entry = result.current.provider.modelCatalog!.entries.find(
      (entry) => entry.binding.instanceId === instance.instanceId,
    )!;
    expect(entry.label).toBe("Nodex");
    await act(async () => {
      await result.current.provider.modelCatalog!.choose(entry.selection);
    });
    await waitFor(() =>
      expect(result.current.provider.modelCatalog!.selected.binding.instanceId).toBe(
        instance.instanceId,
      ),
    );
  }
  nodexSupply.available = false;
  await act(async () => rerender());
  const unavailable = result.current.provider.modelCatalog!.entries.find(
    (entry) => entry.model.id === "gpt-6.1-sol",
  )!;
  expect(unavailable.unavailableReason).toBe("Temporarily unavailable");
  await expect(result.current.provider.modelCatalog!.choose(unavailable.selection)).rejects.toThrow(
    "Temporarily unavailable",
  );

  const claude = managed[1]!;
  await act(async () => {
    nodexSupply.available = true;
    policyState.settings = setModelOn(DEFAULT_MODEL_POLICY, claude, "claude-opus-5-5", false);
    rerender();
  });
  await waitFor(() => {
    const catalog = result.current.provider.modelCatalog!;
    expect(catalog.selected).toMatchObject({
      binding: { instanceId: claude.instanceId },
      model: "claude-opus-5-5",
    });
    expect(catalog.currentModelOff?.title).toBe("Claude Opus 5.5 on Nodex is off");
    expect(catalog.currentModelOff?.turnOn).toBeUndefined();
  });

  await act(async () => {
    const catalog = result.current.provider.modelCatalog!;
    const local = catalog.entries.find(
      (entry) => entry.binding.instanceId === provider.instanceId,
    )!;
    await catalog.choose(local.selection);
    policyState.settings = { ...policyState.settings, nodexOff: true };
    rerender();
  });
  await waitFor(() => {
    const catalog = result.current.provider.modelCatalog!;
    expect(catalog.entries.map((entry) => entry.binding.instanceId)).toEqual([provider.instanceId]);
    expect(catalog.off?.entries).toEqual([]);
  });
  await act(async () => unmount());
});

describe("Runtime native approvals", () => {
  const at = "2026-10-15T00:00:00.000Z";
  const makeConversation = (supportsFeedback = false) => {
    const approval: AgentTurnItem = {
      id: "approval-item",
      threadId: "engine-thread",
      runId: "original-run",
      nodeId: "approval-node",
      providerThreadId: "provider-thread",
      providerTurnId: "provider-turn",
      parentItemId: null,
      nativeItemRef: { driver: "codex", nativeId: "tool", strength: "strong" },
      ordinal: 2,
      type: "approval_request",
      status: "waiting",
      title: null,
      startedAt: at,
      updatedAt: at,
      completedAt: null,
      requestId: "exact-request",
      requestKind: "command",
      prompt: "echo private",
      options: [
        { decision: "accept", label: "Approve" },
        { decision: "decline", label: "Decline" },
      ],
    };
    const tool: AgentTurnItem = {
      ...approval,
      id: "tool-item",
      nodeId: "tool-node",
      ordinal: 1,
      type: "command_execution",
      status: "running",
      input: "echo private",
    };
    return {
      sessionId: "approval-session",
      projectId: "project",
      threadId: "engine-thread",
      snapshot: agentRuntimeSnapshotFixture({
        projection: {
          runs: [
            agentRuntimeRow("runs", {
              id: "original-run",
              threadId: "engine-thread",
              ordinal: 1,
              status: "waiting",
              modelSelection: { instanceId: "codex", model: "model" },
            }),
          ],
          runtimeRequests: [
            agentRuntimeRow("runtimeRequests", {
              id: "exact-request",
              nodeId: "approval-node",
              kind: "command",
              status: "pending",
              createdAt: at,
              resolvedAt: null,
              responseCapability: {
                type: "live",
                providerSessionId: "physical-session",
                supportsFeedback,
              },
            }),
          ],
          visibleTurnItems: [tool, approval].map((item, position) => ({
            item,
            position,
            sourceThreadId: item.threadId,
            sourceItemId: item.id,
            visibility: "local" as const,
          })),
        },
      }),
    };
  };

  it("renders the pending approval outside folded work and responds to the exact original request", async () => {
    const conversation = makeConversation();
    vi.spyOn(agentRuntimeRuntime, "read").mockResolvedValue(conversation);
    vi.spyOn(agentRuntimeRuntime, "control").mockResolvedValue(conversation);
    vi.spyOn(agentRuntimeRuntime, "subscribe").mockResolvedValue(() => {});
    const respond = vi.spyOn(agentRuntimeRuntime, "respond").mockResolvedValue({ sequence: 1 });
    const owner = new AgentRuntimeConversationOwner({
      sessionId: conversation.sessionId,
      threadId: conversation.threadId,
    });
    const release = owner.readOwner.subscribeStructure(() => {});
    await owner.resume();
    const runtime = createAgentRuntimeConversationRuntime(
      "codex",
      { sessionId: conversation.sessionId, threadId: conversation.threadId },
      owner,
    );
    const entry = selectNormalizedConversationTurnEntries({
      owner: owner.readOwner,
      structure: owner.readOwner.readStructure()!,
      conversation: owner.getSnapshot().view,
    })[0]!;
    const view = renderWithMaitai(
      <NodexTooltipProvider>
        <ConversationRuntimeContext value={runtime}>
          <CodexTranscriptReadOwnerContext value={owner.readOwner}>
            <LocalConversationTurnEntry
              conversationId={conversation.threadId}
              entry={entry}
              cwd="/workspace"
              canEditTurnUserPrefix={false}
              canForkTurn={false}
              persistedCollapsed
            />
          </CodexTranscriptReadOwnerContext>
        </ConversationRuntimeContext>
      </NodexTooltipProvider>,
      { wrapper: LocalConversationTestQueryProvider },
    );
    try {
      const button = await view.findByRole("button", { name: "Approve" });
      expect(view.getAllByText("echo private")).toHaveLength(1);
      expect(view.getByRole("group", { name: "Command approval" })).toBeTruthy();
      await act(async () => {
        fireEvent.click(button);
        await Promise.resolve();
      });
      await waitFor(() =>
        expect(respond).toHaveBeenCalledWith({
          sessionId: "approval-session",
          threadId: "engine-thread",
          requestId: "exact-request",
          runId: "original-run",
          decision: "accept",
        }),
      );
    } finally {
      view.unmount();
      release();
      owner.dispose();
    }
  });

  it.each([false, true])(
    "sending declines before steering, with feedback supported: %s",
    async (supportsFeedback) => {
      const conversation = makeConversation(supportsFeedback);
      vi.spyOn(agentRuntimeRuntime, "catalog").mockResolvedValue([provider]);
      vi.spyOn(agentRuntimeRuntime, "read").mockResolvedValue(conversation);
      vi.spyOn(agentRuntimeRuntime, "control").mockResolvedValue(conversation);
      vi.spyOn(agentRuntimeRuntime, "subscribe").mockResolvedValue(() => {});
      const calls: string[] = [];
      const respond = vi.spyOn(agentRuntimeRuntime, "respond").mockImplementation(async () => {
        calls.push("decline");
        return { sequence: 1 };
      });
      const message = vi.spyOn(agentRuntimeRuntime, "message").mockImplementation(async () => {
        calls.push("steer");
        return { sequence: 1 };
      });
      const { result, unmount } = renderHook(
        () => {
          const adapter = useAgentRuntimeConversationAdapter({
            sessionId: conversation.sessionId,
            sessionUnread: false,
            executionRef: { runtimeId: "engine", threadId: conversation.threadId },
            projectId: "project",
            modelProjectId: "project",
            instances,
            onRefresh: async () => {},
            onOpenThread: async () => {},
          });
          const reader = adapter.runtime.transcriptReadOwner!(conversation.threadId);
          useEffect(() => reader?.subscribeStructure(() => {}), [reader]);
          return adapter;
        },
        { wrapper: RuntimeWorkbench },
      );
      try {
        await waitFor(() =>
          expect(result.current.owner?.approvals.getSnapshot().pending).toHaveLength(1),
        );
        expect(result.current.provider.runtimeMode).toBe("full-access");
        expect(result.current.defaultRuntimeMode).toBe("approval-required");
        await act(async () => {
          await result.current.actions.onSendPrompt!("Use the public file");
        });
        expect(respond).toHaveBeenCalledWith(
          expect.objectContaining({
            requestId: "exact-request",
            runId: "original-run",
            decision: "decline",
            ...(supportsFeedback ? { feedback: "Use the public file" } : {}),
          }),
        );
        expect(calls).toEqual(supportsFeedback ? ["decline"] : ["decline", "steer"]);
        if (!supportsFeedback)
          expect(message).toHaveBeenCalledWith(
            expect.objectContaining({
              intent: "steer",
              message: expect.objectContaining({ text: "Use the public file" }),
            }),
          );
      } finally {
        unmount();
      }
    },
  );
});

it("changes a started chat's execution mode through Main without changing its stored selection locally", async () => {
  const conversation = {
    sessionId: "mode-session",
    projectId: "project",
    threadId: "engine-thread",
    snapshot: agentRuntimeSnapshotFixture({ thread: { runtimeMode: "auto" } }),
  };
  vi.spyOn(agentRuntimeRuntime, "catalog").mockResolvedValue([
    { ...provider, supportedRuntimeModes: ["approval-required", "full-access"] },
  ]);
  vi.spyOn(agentRuntimeRuntime, "control").mockResolvedValue(conversation);
  vi.spyOn(agentRuntimeRuntime, "subscribe").mockResolvedValue(() => {});
  const setModes = vi.spyOn(agentRuntimeRuntime, "setModes").mockResolvedValue({ changed: true });
  const { result, unmount } = renderHook(
    () =>
      useAgentRuntimeConversationAdapter({
        sessionId: conversation.sessionId,
        sessionUnread: false,
        executionRef: { runtimeId: "engine", threadId: conversation.threadId },
        projectId: "project",
        modelProjectId: "project",
        instances,
        onRefresh: async () => {},
        onOpenThread: async () => {},
      }),
    { wrapper: RuntimeWorkbench },
  );
  try {
    await waitFor(() =>
      expect(result.current.supportedRuntimeModes).toEqual(["approval-required", "full-access"]),
    );
    expect(result.current.runtimeMode).toBe("approval-required");
    expect(result.current.state.conversation?.snapshot.projection.thread.runtimeMode).toBe("auto");
    await act(async () => {
      await result.current.actions.onRuntimeModeChange!("full-access");
    });
    expect(setModes).toHaveBeenCalledWith({
      sessionId: "mode-session",
      threadId: "engine-thread",
      requestId: expect.any(String),
      runtimeMode: "full-access",
    });
    expect(result.current.state.conversation?.snapshot.projection.thread.runtimeMode).toBe("auto");
  } finally {
    unmount();
  }
});

it("keeps the composer connected while execution is unresponsive", () => {
  expect(projectAgentRuntimeConnection({ status: "unresponsive", generation: "slow" })).toEqual(
    projectAgentRuntimeConnection({ status: "ready", generation: "slow" }),
  );
});
