import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { AgentRuntimeOperations } from "@nodex/agent-runtime/contracts";
import {
  DEFAULT_AGENT_RUNTIME_SETTINGS,
  type AgentRuntimeSettings,
} from "../../shared/agent-runtime-settings";
import type { PersistedAtomSnapshot } from "../../shared/ipc-api";
import { newSystemPrompt } from "../../shared/system-prompts";
import {
  agentRuntimeChoiceKey,
  agentRuntimeComposerChoicesAtom,
  agentRuntimeNewChatChoiceAtom,
  type AgentRuntimeComposerChoices,
} from "../features/local-conversation/agent-runtime-composer-choices";
import {
  MaitaiProvider,
  createMaitaiStore,
  disposeMaitaiStore,
  setMaitaiPersistenceTransport,
} from "./maitai";
import { agentRuntimeRuntime } from "./agent-runtime-runtime";
import { agentRuntimeSettingsQueryOptions } from "./agent-runtime-settings";
import { useAgentRuntimeSessionLaunch } from "./use-agent-runtime-session-launch";

type Provider = AgentRuntimeOperations["providers.read"]["output"][number];
const stores: ReturnType<typeof createMaitaiStore>[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) disposeMaitaiStore(store);
  vi.restoreAllMocks();
});

const binding = { driver: "opencode", instanceId: "work" } as const;
const instanceId = binding.instanceId!;
const model = {
  slug: "chosen",
  name: "Chosen",
  isDefault: true,
  isCustom: false,
  capabilities: null,
};
const provider = {
  instanceId,
  driver: "opencode",
  enabled: true,
  installed: true,
  status: "ready",
  models: [model],
  version: "2.0.0",
  auth: { status: "authenticated" },
  checkedAt: "2026-10-22T00:00:00.000Z",
  slashCommands: [],
  skills: [],
} satisfies Provider;

function setup(
  readSnapshot: () => Promise<PersistedAtomSnapshot>,
  providers: readonly Provider[] = [provider],
  settings: Partial<AgentRuntimeSettings> = {},
) {
  const store = createMaitaiStore();
  stores.push(store);
  setMaitaiPersistenceTransport(store, {
    readSnapshot,
    subscribe: () => () => {},
    mutate: vi.fn(),
  });
  vi.spyOn(agentRuntimeRuntime, "catalog").mockResolvedValue(providers);
  const launch = vi.spyOn(agentRuntimeRuntime, "launch").mockResolvedValue({
    sessionId: "draft",
    projectId: "project",
    threadId: "root",
  });
  const queryClient = new QueryClient();
  queryClient.setQueryData(agentRuntimeSettingsQueryOptions().queryKey, {
    ...DEFAULT_AGENT_RUNTIME_SETTINGS,
    ...settings,
  });
  const hook = renderHook(() => useAgentRuntimeSessionLaunch(), {
    wrapper: ({ children }: PropsWithChildren) => (
      <QueryClientProvider client={queryClient}>
        <MaitaiProvider store={store}>{children}</MaitaiProvider>
      </QueryClientProvider>
    ),
  });
  return { ...hook, launch };
}

const snapshot = (choices: AgentRuntimeComposerChoices): PersistedAtomSnapshot => ({
  revision: 1,
  values: { [agentRuntimeComposerChoicesAtom.storageKey]: choices },
});

it("waits for the draft's persisted Agent choice before launching and retains its mode and options", async () => {
  let finishRead!: (value: PersistedAtomSnapshot) => void;
  const read = new Promise<PersistedAtomSnapshot>((resolve) => {
    finishRead = resolve;
  });
  const { result, launch } = setup(
    () => read,
    [{ ...provider, instanceId: "codex", driver: "codex" }, provider],
  );
  const options = [{ id: "variant", value: "high" }];
  await act(async () => {
    const pending = result.current({
      sessionId: "draft",
      projectId: "project",
      prompt: "Page task",
    });
    await Promise.resolve();
    expect(launch).not.toHaveBeenCalled();
    finishRead(
      snapshot({
        [agentRuntimeChoiceKey.draft("draft", "project")]: {
          selection: { binding, model: "chosen", options },
          interactionMode: "plan",
        },
      }),
    );
    await pending;
  });
  expect(launch).toHaveBeenCalledWith(
    expect.objectContaining({
      modelSelection: { instanceId, model: "chosen", options },
      interactionMode: "plan",
    }),
  );
});

it("reads the target Session and Project choice instead of another draft's choice", async () => {
  const { result, launch } = setup(async () =>
    snapshot({
      [agentRuntimeChoiceKey.draft("draft", "other-project")]: {
        selection: { binding: { driver: "codex", instanceId: "codex" }, model: "missing" },
      },
      [agentRuntimeChoiceKey.draft("other-draft", "project")]: {
        selection: { binding: { driver: "codex", instanceId: "codex" }, model: "missing" },
      },
      [agentRuntimeChoiceKey.draft("draft", "project")]: {
        selection: { binding, model: "chosen" },
      },
    }),
  );
  await act(async () => {
    await result.current({ sessionId: "draft", projectId: "project", prompt: "Scheduled reply" });
  });
  expect(launch).toHaveBeenCalledWith(
    expect.objectContaining({ modelSelection: { instanceId, model: "chosen" } }),
  );
});

it("keeps an unavailable persisted choice explicit and does not silently switch Agents", async () => {
  const { result, launch } = setup(async () =>
    snapshot({
      [agentRuntimeChoiceKey.draft("draft", "project")]: {
        selection: { binding, model: "removed" },
      },
    }),
  );
  await act(async () => {
    await expect(
      result.current({ sessionId: "draft", projectId: "project", prompt: "Task" }),
    ).rejects.toThrow(/selected Agent.*unavailable/i);
  });
  expect(launch).not.toHaveBeenCalled();
});

it("does not launch a default Agent if the saved draft choice could not be read", async () => {
  const { result, launch } = setup(async () => {
    throw new Error("Choice read failed");
  });
  await act(async () => {
    await expect(
      result.current({ sessionId: "draft", projectId: "project", prompt: "Task" }),
    ).rejects.toThrow("Choice read failed");
  });
  expect(launch).not.toHaveBeenCalled();
});

it("starts a launch with no choice of its own from the remembered new chat choice", async () => {
  const { result, launch } = setup(
    async () => ({
      revision: 1,
      values: {
        [agentRuntimeNewChatChoiceAtom().storageKey]: {
          binding,
          model: "chosen",
          options: [{ id: "variant", value: "high" }],
        },
      },
    }),
    [{ ...provider, instanceId: "codex", driver: "codex" }, provider],
  );
  await act(async () => {
    await result.current({ sessionId: "draft", projectId: "project", prompt: "Page task" });
  });
  expect(launch).toHaveBeenCalledWith(
    expect.objectContaining({ modelSelection: { instanceId, model: "chosen" } }),
  );
});

it("never spends credit because a Composer once chose it: no picker shows this launch", async () => {
  const credit = `nodex_codex_${"a".repeat(32)}`;
  const { result, launch } = setup(
    async () => ({
      revision: 1,
      values: {
        [agentRuntimeNewChatChoiceAtom().storageKey]: {
          binding: { driver: "codex", instanceId: credit },
          model: "chosen",
        },
      },
    }),
    [
      { ...provider, instanceId: "codex", driver: "codex" },
      { ...provider, instanceId: credit, driver: "codex", source: "nodex" },
    ],
  );
  await act(async () => {
    await result.current({ sessionId: "draft", projectId: "project", prompt: "Page task" });
  });
  expect(launch).toHaveBeenCalledWith(
    expect.objectContaining({ modelSelection: { instanceId: "codex", model: "chosen" } }),
  );
});

it("starts on the Project's system prompt, unless the Agent can't or the person chose otherwise", async () => {
  const plain = { ...newSystemPrompt(), id: "plain", text: "Be brief." };
  const replacing = { ...provider, replacesSystemPrompt: true };
  const launched = async (agent: Provider, chosen?: string | null, projectDefault = plain.id) => {
    const { result, launch } = setup(
      async () =>
        snapshot({
          [agentRuntimeChoiceKey.unstarted("draft")]: { systemPromptId: chosen },
        }),
      [agent],
      { systemPrompts: [plain], projectSystemPrompts: { project: projectDefault } },
    );
    await act(async () => {
      await result.current({ sessionId: "draft", projectId: "project", prompt: "Page task" });
    });
    return launch.mock.calls.at(-1)?.[0].systemPromptId;
  };
  expect(await launched(replacing)).toBe(plain.id);
  expect(await launched(provider)).toBeUndefined();
  expect(await launched(replacing, null)).toBeUndefined();
  // Mods that can't be read hold back only a chat that may start on one of theirs.
  vi.spyOn(window.api!, "invoke").mockRejectedValue(new Error("Mods unavailable"));
  await expect(launched(replacing, undefined, "a-mod/editor")).rejects.toThrow("Mods unavailable");
  expect(await launched(replacing, plain.id, "a-mod/editor")).toBe(plain.id);
});
