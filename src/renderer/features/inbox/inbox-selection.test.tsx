import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { useState, type ComponentProps, type ReactNode } from "react";
import { render, settleAsyncRender } from "@/test/dom";
import { createCommandKeymapState } from "../../../shared/command-keybindings";
import { DEFAULT_INBOX_SETTINGS, type InboxChat } from "../../../shared/inbox";
import type { Project } from "../../../shared/types";
import { readInboxSettings, updateInboxSettings } from "@/lib/inbox-runtime";
import type { FindPhase, FindRequest, FindResponse } from "../../../shared/find";
import { chatFindHit, findFixture } from "@/test/find-fixture";
import { agentRuntimeRuntime } from "@/lib/agent-runtime-runtime";
import { commandKeymapStateQueryOptions } from "@/lib/query-options";
import { agentRuntimeProvidersQueryOptions } from "@/lib/use-agent-runtime-providers";
import {
  InboxDispatchEditor,
  draftFromAction,
  type InboxDispatchDraft,
} from "./inbox-dispatch-editor";
import { InboxSettingsPage } from "./inbox-settings-page";
import {
  CLAUDE_INSTANCE,
  CLAUDE_INSTANCE_ID,
  claudeProvider,
  codexProvider,
  inboxAgentsFixture,
} from "./inbox-agents.test-support";

vi.mock("@/lib/inbox-runtime", () => ({
  readInboxSettings: vi.fn(),
  updateInboxSettings: vi.fn(),
}));
const { findSearch } = vi.hoisted(() => ({
  findSearch: vi.fn<(request: FindRequest, phase: FindPhase) => Promise<FindResponse>>(),
}));
vi.mock("@/lib/renderer-command", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/renderer-command")>();
  const invoke = original.invokeRendererQuery as (...args: unknown[]) => Promise<unknown>;
  return {
    ...original,
    invokeRendererQuery: (channel: string, ...args: unknown[]) =>
      channel === "find:search"
        ? findSearch(args[0] as FindRequest, args[1] as FindPhase)
        : invoke(channel, ...args),
  };
});

const { agentSettingsListeners } = vi.hoisted(() => ({
  agentSettingsListeners: new Set<() => void>(),
}));
const OPENCODE_INSTANCE = { driver: "opencode", instanceId: "work" } as const;
const OPENCODE_INSTANCE_ID = OPENCODE_INSTANCE.instanceId!;
vi.mock("@/lib/agent-runtime-runtime", () => ({ agentRuntimeRuntime: { catalog: vi.fn() } }));
vi.mock("@/features/local-conversation/use-agent-instances", () => ({
  useAgentInstances: () => ({
    instances: [
      { binding: CLAUDE_INSTANCE, label: "Work", enabled: true },
      { binding: OPENCODE_INSTANCE, label: "Work OpenCode", enabled: true },
    ],
    loading: false,
    error: null,
    refresh: () => {},
  }),
}));
// API key balances are another surface's concern; these Agents report none.
vi.mock("@/features/provider-keys/use-provider-key-usage-accounts", () => ({
  useProviderKeyUsageAccounts: () => null,
}));
vi.mock("@/lib/renderer-transport", () => ({
  resolveRendererTransport: () => ({
    subscribeAgentSettingsChanges: (listener: () => void) => {
      agentSettingsListeners.add(listener);
      return () => agentSettingsListeners.delete(listener);
    },
    subscribeModelPolicyChanges: () => () => {},
    subscribeCommandKeymapChanges: () => () => {},
  }),
}));

const renderQuery = (
  children: ReactNode,
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) => {
  client.setQueryData(commandKeymapStateQueryOptions().queryKey, createCommandKeymapState());
  return render(<QueryClientProvider client={client}>{children}</QueryClientProvider>);
};
/** The editor with an owner for its draft, as every message, selection and batch has one. */
function DispatchEditor({
  initial,
  ...props
}: { initial: InboxDispatchDraft } & Omit<
  ComponentProps<typeof InboxDispatchEditor>,
  "draft" | "onEdit"
>) {
  const [draft, setDraft] = useState(initial);
  return <InboxDispatchEditor {...props} draft={draft} onEdit={setDraft} />;
}
const click = async (name: string, role = "button") => {
  await act(async () => {
    fireEvent.click(screen.getByRole(role, { name }));
    await settleAsyncRender();
  });
};

const stepEffort = async (key: "ArrowLeft" | "ArrowRight") => {
  await act(async () => {
    fireEvent.keyDown(screen.getByRole("slider", { name: "Effort" }), { key });
    await settleAsyncRender();
  });
};

const chat = (sessionId: string, displayTitle: string): InboxChat => ({
  sessionId,
  displayTitle,
  projectId: "project:A",
  projectName: "Alpha",
  threadId: null,
  executionRef: null,
  status: null,
  unread: false,
  archived: false,
});
const provider = (
  instanceId: string,
  driver: Awaited<ReturnType<typeof agentRuntimeRuntime.catalog>>[number]["driver"],
  displayName: string,
): Awaited<ReturnType<typeof agentRuntimeRuntime.catalog>>[number] => ({
  instanceId,
  driver,
  displayName,
  enabled: true,
  installed: true,
  version: "1",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-10-18T00:00:00.000Z",
  models: [
    {
      slug: "precise-model",
      name: "Precise model",
      isCustom: false,
      isDefault: true,
      capabilities: {},
    },
  ],
  slashCommands: [],
  skills: [],
});

const deferredCatalog = () => {
  let resolve!: (providers: Awaited<ReturnType<typeof agentRuntimeRuntime.catalog>>) => void;
  const promise = new Promise<Awaited<ReturnType<typeof agentRuntimeRuntime.catalog>>>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

beforeEach(() => {
  vi.clearAllMocks();
  agentSettingsListeners.clear();
  vi.mocked(readInboxSettings).mockResolvedValue(DEFAULT_INBOX_SETTINGS);
  vi.mocked(agentRuntimeRuntime.catalog).mockResolvedValue([]);
  findSearch.mockImplementation(async (_request, phase) => findFixture(phase));
  vi.mocked(updateInboxSettings).mockImplementation(async (input) => ({
    ...DEFAULT_INBOX_SETTINGS,
    ...input,
  }));
});

describe("Inbox destination and Agent selection", () => {
  test("a new decision retains the canonical chat title before opening search", async () => {
    renderQuery(
      <DispatchEditor
        initial={{
          ...draftFromAction(
            { type: "send_to_chat", additions: [], sessionId: "session:old", prompt: "Continue" },
            "Continue",
          ),
          chat: chat("session:old", "Earlier research"),
        }}
        projects={[]}
        agents={inboxAgentsFixture()}
        onSubmit={vi.fn(async () => true)}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByText("Earlier research")).toBeTruthy();
    // Only the chat list is read ahead; the title needs no search.
    await waitFor(() =>
      expect(findSearch.mock.calls.map(([request, phase]) => [request.query, phase])).toEqual([
        ["", "complete"],
      ]),
    );
  });

  test("searches every chat once with its own Project's first and keeps a chosen chat visible", async () => {
    const match = (sessionId: string, title: string) =>
      chatFindHit({
        chat: {
          sessionId,
          threadId: `thread:${sessionId}`,
          projectId: "project:A",
          projectName: "Alpha",
          title,
          cwd: null,
          branch: null,
          pullRequests: [],
          pinned: false,
          pinnedOrder: null,
          unread: false,
          activity: "idle",
          createdAt: 1,
          recencyAt: 1,
        },
        titleRanges: [],
        hint: null,
        excerpt: null,
      });
    findSearch.mockImplementation(async (request, phase) =>
      findFixture(
        phase,
        request.query !== "old research"
          ? [match("session:new", "Today")]
          : phase === "instant"
            ? [match("session:old", "Research findings")]
            : [match("session:old", "Research findings"), match("session:history", "In history")],
      ),
    );
    const onSubmit = vi.fn(async () => true);
    renderQuery(
      <DispatchEditor
        initial={draftFromAction(
          { type: "send_to_chat", additions: [], sessionId: "session:new", prompt: "Continue" },
          "Continue",
        )}
        projects={[]}
        agents={inboxAgentsFixture()}
        inboxProjectId="project:A"
        onSubmit={onSubmit}
        onCancel={vi.fn()}
      />,
    );
    await click("Chat");
    await screen.findByRole("option", { name: /Today/ });
    await act(async () => {
      fireEvent.change(screen.getByRole("combobox", { name: "Search chats" }), {
        target: { value: "old research" },
      });
      await Promise.resolve();
    });
    // Message history follows the title matches once typing pauses.
    await screen.findByRole("option", { name: /In history/ });
    const option = screen.getByRole("option", { name: /Research findings/ });
    expect(findSearch.mock.calls.map(([request, phase]) => [request.query, phase])).toEqual([
      ["", "complete"],
      ["old research", "instant"],
      ["old research", "complete"],
    ]);
    for (const [request] of findSearch.mock.calls)
      expect(request).toMatchObject({
        place: { kind: "everywhere" },
        preferredProjectId: "project:A",
        startedChatsOnly: true,
      });
    await act(async () => {
      fireEvent.click(option);
      await settleAsyncRender();
    });
    expect(screen.getByRole("button", { name: "Chat" }).textContent).toContain("Research findings");
    await click("Send");
    // The chosen chat travels with the action, so the message can say where it went.
    expect(onSubmit).toHaveBeenCalledWith(
      { type: "send_to_chat", sessionId: "session:old", prompt: "Continue", additions: [] },
      expect.objectContaining({ sessionId: "session:old", displayTitle: "Research findings" }),
    );
  });

  test("a Project's message starts its chat in its own Project unless another is chosen", async () => {
    const projects = [
      { id: "project:A", name: "Nodex", lifecycle: "active" },
      { id: "project:B", name: "Site", lifecycle: "active" },
    ] as Project[];
    const onSubmit = vi.fn(async () => true);
    renderQuery(
      <DispatchEditor
        initial={draftFromAction({ type: "keep" }, "Fix the header")}
        projects={projects}
        agents={inboxAgentsFixture()}
        inboxProjectId="project:A"
        onSubmit={onSubmit}
        onCancel={vi.fn()}
      />,
    );
    await click("New chat", "radio");
    expect(screen.getByRole("button", { name: "Project" }).textContent).toContain("Nodex");
    await click("Project");
    await click("Site", "option");
    await click("Start chat");
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "new_chat",
        projectId: "project:B",
        prompt: "Fix the header",
      }),
      null,
    );
  });

  test("a hand-written new chat shows and changes what it runs on beside Start chat", async () => {
    const onSubmit = vi.fn(async () => true);
    renderQuery(
      <DispatchEditor
        initial={draftFromAction(
          {
            type: "new_chat",
            additions: [],
            projectId: null,
            prompt: "Compare both",
            agent: null,
          },
          "Compare both",
        )}
        projects={[]}
        agents={inboxAgentsFixture()}
        onSubmit={onSubmit}
        onCancel={vi.fn()}
      />,
    );
    await click("Runs on Codex · GPT-6 Astra · Medium");
    expect(screen.getByRole("slider", { name: "Effort" }).getAttribute("aria-valuetext")).toBe(
      "Medium",
    );
    await stepEffort("ArrowRight");
    await click("Start chat");
    expect(onSubmit).toHaveBeenCalledWith(
      {
        type: "new_chat",
        projectId: null,
        prompt: "Compare both",
        agent: {
          instanceId: "codex",
          model: "gpt-6-astra",
          reasoningEffort: "high",
          serviceTier: null,
        },
        worktree: null,
        additions: [],
      },
      null,
    );
  });

  test("a hand-written new chat in a Project says where it works, and changes it in the same menu", async () => {
    const onSubmit = vi.fn(async () => true);
    renderQuery(
      <DispatchEditor
        initial={draftFromAction(
          {
            type: "new_chat",
            additions: [],
            projectId: "project:A",
            prompt: "Compare both",
            agent: null,
          },
          "Compare both",
        )}
        projects={[{ id: "project:A", name: "Alpha", lifecycle: "active" } as Project]}
        agents={inboxAgentsFixture({
          settings: { ...DEFAULT_INBOX_SETTINGS, newChatsUseWorktrees: false },
        })}
        onSubmit={onSubmit}
        onCancel={vi.fn()}
      />,
    );
    // The Inbox's setting is where the chat works until this message chooses otherwise.
    await click("Runs on Codex · GPT-6 Astra · Medium · Local");
    await click("Use a worktree", "switch");
    expect(
      screen.getByRole("switch", { name: "Use a worktree" }).getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      screen.getByRole("button", { name: "Runs on Codex · GPT-6 Astra · Medium · Worktree" }),
    ).toBeTruthy();
    await click("Start chat");
    expect(onSubmit).toHaveBeenCalledWith(
      {
        type: "new_chat",
        projectId: "project:A",
        prompt: "Compare both",
        agent: null,
        worktree: true,
        additions: [],
      },
      null,
    );
  });

  test("a hand-written new chat leaves out what it runs on until the Inbox's settings arrive", async () => {
    const onSubmit = vi.fn(async () => true);
    renderQuery(
      <DispatchEditor
        initial={draftFromAction(
          { type: "new_chat", additions: [], projectId: null, prompt: "Compare both", agent: null },
          "Compare both",
        )}
        projects={[]}
        agents={inboxAgentsFixture({ settingsReady: false })}
        onSubmit={onSubmit}
        onCancel={vi.fn()}
      />,
    );
    // A default no one has read is never shown as the one the chat will start on.
    expect(screen.queryByRole("button", { name: /^Runs on/u })).toBeNull();
    await click("Start chat");
    expect(onSubmit).toHaveBeenCalledWith(
      {
        type: "new_chat",
        projectId: null,
        prompt: "Compare both",
        agent: null,
        worktree: null,
        additions: [],
      },
      null,
    );
  });

  test("saves how many suggestions run at once only when the number is left", async () => {
    vi.mocked(readInboxSettings).mockResolvedValue(DEFAULT_INBOX_SETTINGS);
    renderQuery(<InboxSettingsPage />);
    const limit = await screen.findByRole<HTMLInputElement>("spinbutton", {
      name: "Suggestions at once",
    });
    expect(limit.value).toBe("5");
    const type = async (value: string) => {
      await act(async () => {
        fireEvent.change(limit, { target: { value } });
        await settleAsyncRender();
      });
    };
    const leave = async () => {
      await act(async () => {
        fireEvent.blur(limit);
        await settleAsyncRender();
      });
    };

    await type("1");
    await type("12");
    expect(updateInboxSettings).not.toHaveBeenCalled();
    await leave();
    expect(updateInboxSettings).toHaveBeenLastCalledWith({ suggestionConcurrency: 12 });
    await waitFor(() => expect(limit.value).toBe("12"));

    // More than Nodex can run becomes the most it can, and an emptied field keeps what was saved.
    await type("40");
    await leave();
    expect(updateInboxSettings).toHaveBeenLastCalledWith({ suggestionConcurrency: 16 });
    await waitFor(() => expect(limit.value).toBe("16"));
    vi.mocked(updateInboxSettings).mockClear();
    await type("");
    await leave();
    expect(updateInboxSettings).not.toHaveBeenCalled();
    expect(limit.value).toBe("16");
  });

  test("saves routing preferences when they are left and keeps them through a failed save", async () => {
    renderQuery(<InboxSettingsPage />);
    const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Routing preferences",
    });
    const leave = async () => {
      await act(async () => {
        fireEvent.blur(field);
        await settleAsyncRender();
      });
    };
    await act(async () => {
      fireEvent.change(field, { target: { value: "UI work goes to Opus." } });
      await settleAsyncRender();
    });
    expect(updateInboxSettings).not.toHaveBeenCalled();

    vi.mocked(updateInboxSettings).mockRejectedValueOnce(new Error("offline"));
    await leave();
    expect(updateInboxSettings).toHaveBeenLastCalledWith({ instructions: "UI work goes to Opus." });
    // Nothing written is lost, so leaving the field again retries the same text.
    expect(field.value).toBe("UI work goes to Opus.");
    await leave();
    expect(updateInboxSettings).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(field.value).toBe("UI work goes to Opus."));
  });

  test("keeps an unavailable suggestion choice explicit and offers only Agents that can suggest", async () => {
    vi.mocked(readInboxSettings).mockResolvedValue({
      ...DEFAULT_INBOX_SETTINGS,
      suggestionAgent: {
        instanceId: "removed:account",
        model: "retired-model",
        reasoningEffort: null,
        serviceTier: null,
      },
    });
    const opencode = provider(OPENCODE_INSTANCE_ID, "opencode", "OpenCode");
    vi.mocked(agentRuntimeRuntime.catalog).mockResolvedValue([
      provider(CLAUDE_INSTANCE_ID, "claudeAgent", "Claude"),
      {
        ...opencode,
        models: [{ ...opencode.models[0]!, slug: "open-model-free", name: "Open model" }],
      },
    ]);
    renderQuery(<InboxSettingsPage />);
    const suggestion = await screen.findByRole("button", { name: "Suggestion model" });
    await waitFor(() => expect(suggestion.textContent).toBe("removed:account · Unavailable"));
    await click("Suggestion model");
    expect(screen.queryByRole("option", { name: /Open model/ })).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("option", { name: /Precise model/ }));
      await settleAsyncRender();
    });
    expect(updateInboxSettings).toHaveBeenLastCalledWith({
      suggestionAgent: {
        instanceId: CLAUDE_INSTANCE_ID,
        model: "precise-model",
        reasoningEffort: null,
        serviceTier: null,
      },
    });
    await waitFor(() => expect(suggestion.textContent).toBe("Work · Precise model"));
    // Any Agent can run the chats the Inbox starts.
    await click("New chat model");
    expect(screen.getByRole("option", { name: /Open model/ })).toBeTruthy();
  });

  test("chooses the Agent, model and effort of the Inbox's chats from the composer's menu", async () => {
    vi.mocked(agentRuntimeRuntime.catalog).mockResolvedValue([codexProvider(), claudeProvider()]);
    renderQuery(<InboxSettingsPage />);
    const trigger = await screen.findByRole("button", { name: "New chat model" });
    await waitFor(() => expect(trigger.textContent).toBe("GPT-6 Astra · MediumDefault"));
    await click("New chat model");
    await act(async () => {
      fireEvent.click(screen.getByRole("option", { name: /Opus 5\.5/ }));
      await settleAsyncRender();
    });
    expect(updateInboxSettings).toHaveBeenLastCalledWith({
      chatAgent: {
        instanceId: CLAUDE_INSTANCE_ID,
        model: "claude-opus-5-5",
        reasoningEffort: null,
        serviceTier: null,
      },
    });
    await waitFor(() => expect(trigger.textContent).toBe("Work · Opus 5.5 · High"));
  });

  test("lets suggestions choose each chat's models, with the model guide shown in full", async () => {
    vi.mocked(agentRuntimeRuntime.catalog).mockResolvedValue([codexProvider()]);
    renderQuery(<InboxSettingsPage />);
    await screen.findByRole("switch", { name: "Suggestions choose models" });
    // While suggestions choose, the Inbox's own model is what they fall back to.
    expect(screen.getByText("Otherwise, new chats run on")).toBeTruthy();
    await click("Use Nodex's model guide", "switch");
    expect(updateInboxSettings).toHaveBeenLastCalledWith({ useModelGuide: false });
    expect(screen.queryByText("Claude Opus 5.5")).toBeNull();
    await click("Show Use Nodex's model guide");
    expect(screen.getByText("Claude Opus 5.5")).toBeTruthy();
    await click("Suggestions choose models", "switch");
    expect(updateInboxSettings).toHaveBeenLastCalledWith({ suggestionsChooseModels: false });
    // The guide only matters to suggestions that choose.
    await waitFor(() =>
      expect(
        (screen.getByRole("switch", { name: "Use Nodex's model guide" }) as HTMLButtonElement)
          .disabled,
      ).toBe(true),
    );
  });

  test("shows cold catalog loading without calling the chosen model unavailable", async () => {
    const pending = deferredCatalog();
    vi.mocked(agentRuntimeRuntime.catalog).mockReturnValue(pending.promise);
    vi.mocked(readInboxSettings).mockResolvedValue({
      ...DEFAULT_INBOX_SETTINGS,
      suggestionAgent: {
        ...DEFAULT_INBOX_SETTINGS.suggestionAgent,
        instanceId: "codex",
        model: "precise-model",
      },
    });
    renderQuery(<InboxSettingsPage />);
    const model = await screen.findByRole("button", { name: "Suggestion model" });
    expect(model.textContent).toBe("Codex · Loading…");
    expect((model as HTMLButtonElement).disabled).toBe(true);
    // A picker reads what is known: it neither forces a check nor waits for one.
    expect(agentRuntimeRuntime.catalog).toHaveBeenCalledWith({ waitForChecks: false });
    await act(async () => pending.resolve([provider("codex", "codex", "Codex")]));
    await waitFor(() => expect(model.textContent).toBe("Precise model"));
    expect((model as HTMLButtonElement).disabled).toBe(false);
  });

  test("uses the warm Runtime projection immediately while rechecking it", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    vi.mocked(agentRuntimeRuntime.catalog).mockResolvedValue([provider("codex", "codex", "Codex")]);
    await client.fetchQuery(agentRuntimeProvidersQueryOptions());
    const pending = deferredCatalog();
    vi.mocked(agentRuntimeRuntime.catalog).mockReturnValue(pending.promise);
    renderQuery(<InboxSettingsPage />, client);
    const model = await screen.findByRole("button", { name: "Suggestion model" });
    expect(model.textContent).toBe("Precise modelDefault");
    await waitFor(() => expect(agentRuntimeRuntime.catalog).toHaveBeenCalledTimes(2));
    await act(async () => pending.resolve([provider("codex", "codex", "Codex")]));
    await settleAsyncRender();
  });

  test("retains a usable catalog through an Agent settings refresh and accepts the new names", async () => {
    vi.mocked(agentRuntimeRuntime.catalog).mockResolvedValue([provider("codex", "codex", "Codex")]);
    renderQuery(<InboxSettingsPage />);
    const model = await screen.findByRole("button", { name: "Suggestion model" });
    await waitFor(() => expect(model.textContent).toBe("Precise modelDefault"));
    const pending = deferredCatalog();
    vi.mocked(agentRuntimeRuntime.catalog).mockReturnValue(pending.promise);
    await act(async () => {
      for (const listener of agentSettingsListeners) listener();
      await Promise.resolve();
    });
    await waitFor(() => expect(agentRuntimeRuntime.catalog).toHaveBeenCalledTimes(2));
    expect(model.textContent).toBe("Precise modelDefault");
    const next = provider("codex", "codex", "Work Codex");
    await act(async () =>
      pending.resolve([{ ...next, models: [{ ...next.models[0]!, name: "Updated model" }] }]),
    );
    await waitFor(() => expect(model.textContent).toBe("Work Codex · Updated modelDefault"));
  });

  test("reports a disabled Agent only after the catalog resolves and recovers on its settings event", async () => {
    const current = provider("codex", "codex", "Codex");
    vi.mocked(readInboxSettings).mockResolvedValue({
      ...DEFAULT_INBOX_SETTINGS,
      suggestionAgent: { ...DEFAULT_INBOX_SETTINGS.suggestionAgent, instanceId: "codex" },
    });
    vi.mocked(agentRuntimeRuntime.catalog).mockResolvedValue([{ ...current, enabled: false }]);
    renderQuery(<InboxSettingsPage />);
    const model = await screen.findByRole("button", { name: "Suggestion model" });
    await waitFor(() => expect(model.textContent).toBe("Codex · Unavailable"));
    // An unavailable Agent stays choosable away from.
    expect((model as HTMLButtonElement).disabled).toBe(false);
    vi.mocked(agentRuntimeRuntime.catalog).mockResolvedValue([current]);
    await act(async () => {
      for (const listener of agentSettingsListeners) listener();
      await Promise.resolve();
    });
    await waitFor(() => expect(model.textContent).toBe("Precise model"));
  });

  test("keeps configured identities distinct from a failed catalog read", async () => {
    vi.mocked(agentRuntimeRuntime.catalog).mockRejectedValue(new Error("offline"));
    vi.mocked(readInboxSettings).mockResolvedValue({
      ...DEFAULT_INBOX_SETTINGS,
      suggestionAgent: {
        ...DEFAULT_INBOX_SETTINGS.suggestionAgent,
        instanceId: "codex",
        model: "precise-model",
      },
    });
    renderQuery(<InboxSettingsPage />);
    await screen.findByRole("button", { name: "Retry" });
    expect(screen.getByRole("button", { name: "Suggestion model" }).textContent).toBe(
      "Codex · precise-model",
    );
    expect(updateInboxSettings).not.toHaveBeenCalled();
  });

  test("keeps the last usable Agent and model when a background catalog refresh fails", async () => {
    vi.mocked(agentRuntimeRuntime.catalog).mockResolvedValue([provider("codex", "codex", "Codex")]);
    renderQuery(<InboxSettingsPage />);
    const model = await screen.findByRole("button", { name: "Suggestion model" });
    await waitFor(() => expect(model.textContent).toBe("Precise modelDefault"));
    vi.mocked(agentRuntimeRuntime.catalog).mockRejectedValue(new Error("offline"));
    await act(async () => {
      for (const listener of agentSettingsListeners) listener();
      await Promise.resolve();
    });
    await screen.findByRole("button", { name: "Retry" });
    expect(model.textContent).toBe("Precise modelDefault");
  });

  test("does not expose editable default settings when the settings read failed", async () => {
    vi.mocked(readInboxSettings).mockRejectedValue(new Error("offline"));
    renderQuery(<InboxSettingsPage />);
    await screen.findByRole("button", { name: "Retry" });
    expect(screen.queryByRole("button", { name: "Suggestion model" })).toBeNull();
    expect(updateInboxSettings).not.toHaveBeenCalled();
  });
});
