import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { createMaitaiStore } from "@/lib/maitai/maitai-store";
import { TestMaitaiRoot } from "@/test/app-maitai";
import { usePageChatSendPort } from "./use-page-chat-send-port";

const mocks = vi.hoisted(() => ({
  launch: vi.fn(),
  handOff: vi.fn(),
  resolveSession: vi.fn(),
  message: vi.fn(),
  queue: vi.fn(),
  queued: false,
  activity: null as { status: string; activeRunId: string | null } | null,
  outgoing: {
    // Without a given identity the owner stamps a fractional submission clock, as it does live.
    begin: vi.fn(
      (input: { identity?: object }) =>
        input.identity ?? { launchId: "launch", clientUserMessageId: "outgoing", acceptedAt: 1.5 },
    ),
    update: vi.fn(),
    fail: vi.fn(),
    admitQueue: vi.fn(),
    send: async (
      _message: object,
      delivery: (
        handOver: (recipient: object, submit: () => Promise<unknown>) => Promise<unknown>,
      ) => Promise<unknown>,
    ) => await delivery((_recipient, submit) => submit()),
  },
}));
vi.mock("@/lib/use-workbench-window-state", () => ({ useWorkbenchWindowOwner: () => ({}) }));
vi.mock("@/lib/use-agent-runtime-session-launch", () => ({
  useAgentRuntimeSessionLaunch: () => mocks.launch,
  useModsLeftOut: () => async () => ({}),
}));
vi.mock("@/lib/agent-runtime-runtime", () => ({
  agentRuntimeRuntime: { message: mocks.message, queueMessage: mocks.queue },
}));
vi.mock("@/lib/agent-runtime-session-activity", () => ({
  agentRuntimeActivityStore: { read: () => mocks.activity },
}));
vi.mock("@/lib/codex-turn-presentation", () => ({
  readCodexSubmissionPresentation: () => ({}),
  captureCodexTurnPresentation: async () => undefined,
}));
vi.mock("@/lib/prompt-file-images", () => ({
  materializePromptFileImages: async (_route: unknown, _page: unknown, input: unknown) => input,
}));
vi.mock("@/lib/thread-composer-follow-up-mode", () => ({
  readThreadQueueFollowUpsEnabled: () => mocks.queued,
}));
vi.mock("@/lib/api", () => ({ readPastedTextAttachment: vi.fn() }));
vi.mock("@/features/conversation-launch/outgoing-message-owner", async (original) => ({
  ...(await original<object>()),
  outgoingMessageOwner: mocks.outgoing,
}));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.queued = false;
  mocks.activity = null;
  mocks.launch.mockResolvedValue({ sessionId: "chat", threadId: "root" });
  mocks.message.mockResolvedValue({ sequence: 1 });
  mocks.queue.mockResolvedValue({ sequence: 2 });
  mocks.resolveSession.mockResolvedValue({
    id: "chat",
    projectId: "project",
    executionRef: { runtimeId: "runtime", threadId: "root" },
  });
});
function setup() {
  const store = createMaitaiStore();
  return renderHook(
    () =>
      usePageChatSendPort({
        routingContext: { kind: "library" },
        pageId: "page",
        onEnsureDefaultDraftSessionForProject: vi.fn(),
        onRefreshSessions: vi.fn(async () => undefined),
        onResolveChatSessionForThread: mocks.resolveSession,
        onHandOffPageToChat: mocks.handOff,
      }),
    { wrapper: ({ children }) => <TestMaitaiRoot store={store}>{children}</TestMaitaiRoot> },
  );
}
const toChat = { threadId: "root", sessionId: "chat", projectId: "project" } as const;
const content = { promptInput: { text: "Review" } } as const;

it("launches with the message identity it shows, in whole epoch milliseconds", async () => {
  const view = setup();
  await act(async () => {
    const sent = await view.result.current.onStartNewSessionThreadFromEditor({
      projectId: "project",
      targetSessionId: "chat",
      ...content,
    });
    await sent.delivered;
    const launch = mocks.launch.mock.calls[0]![0];
    expect(launch).toEqual(
      expect.objectContaining({
        initialPageIds: ["page"],
        workPage: { pageId: "page", onlyIfAgentWork: true },
      }),
    );
    expect(sent).toEqual(
      expect.objectContaining({ sessionId: "chat", messageId: launch.launchIdentity.messageId }),
    );
    // Launch admission rejects fractional epoch milliseconds.
    expect(Number.isInteger(launch.launchIdentity.acceptedAt)).toBe(true);
  });
  view.unmount();
});

it("takes a send to a known chat before anything crosses a process", async () => {
  let resolveSession!: (value: unknown) => void;
  mocks.resolveSession.mockReturnValueOnce(new Promise((resolve) => (resolveSession = resolve)));
  const view = setup();
  await act(async () => {
    const sent = await view.result.current.onSendPagePrompt({ ...toChat, ...content });
    expect(sent).toEqual(expect.objectContaining({ sessionId: "chat", messageId: "outgoing" }));
    expect(mocks.outgoing.begin).toHaveBeenCalledWith(
      expect.objectContaining({ threadId: "root", originSessionId: "chat" }),
    );
    expect(mocks.handOff).not.toHaveBeenCalled();
    resolveSession({
      id: "chat",
      projectId: "project",
      executionRef: { runtimeId: "runtime", threadId: "root" },
    });
    await sent.delivered;
  });
  expect(mocks.message.mock.calls[0]![0].message.messageId).toBe("outgoing");
  view.unmount();
});

it.each([false, true])(
  "shows the message where a working chat takes it and delivers it after the hand-off (queue=%s)",
  async (queued) => {
    mocks.queued = queued;
    mocks.activity = { status: "running", activeRunId: "run" };
    const view = setup();
    await act(async () => {
      const sent = await view.result.current.onSendPagePrompt({ ...toChat, ...content });
      await sent.delivered;
    });
    expect(mocks.outgoing.begin).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: "root",
        followUp: queued ? "queue" : "steer",
        ...(queued ? {} : { steerTarget: { turnId: "run", clientUserMessageId: null } }),
      }),
    );
    const deliver = queued ? mocks.queue : mocks.message;
    expect(deliver.mock.calls[0]![0].message).toEqual(
      expect.objectContaining({ messageId: "outgoing", text: "Review" }),
    );
    expect(mocks.handOff).toHaveBeenCalledWith({ pageId: "page", sessionId: "chat" });
    expect(mocks.handOff.mock.invocationCallOrder[0]).toBeLessThan(
      deliver.mock.invocationCallOrder[0]!,
    );
    view.unmount();
  },
);

it("marks a failed delivery Not sent and rejects its delivery", async () => {
  mocks.message.mockRejectedValueOnce(new Error("Rejected"));
  const view = setup();
  await act(async () => {
    const sent = await view.result.current.onSendPagePrompt({ ...toChat, ...content });
    await expect(sent.delivered).rejects.toThrow("Rejected");
  });
  expect(mocks.outgoing.fail).toHaveBeenCalledWith("launch", {
    stage: "startingTurn",
    message: "Rejected",
  });
  view.unmount();
});

it("does not deliver a Page when its hand-off is rejected", async () => {
  mocks.handOff.mockRejectedValueOnce(new Error("Page unavailable"));
  const view = setup();
  await act(async () => {
    const sent = await view.result.current.onSendPagePrompt({ ...toChat, ...content });
    await expect(sent.delivered).rejects.toThrow("Page unavailable");
  });
  expect(mocks.message).not.toHaveBeenCalled();
  expect(mocks.queue).not.toHaveBeenCalled();
  view.unmount();
});

it("delivers only once the Page is ready, with the content it became", async () => {
  let release!: (value: { text: string }) => void;
  const ready = new Promise<{ text: string }>((resolve) => (release = resolve));
  const view = setup();
  await act(async () => {
    const sent = await view.result.current.onSendPagePrompt({ ...toChat, ...content, ready });
    await vi.waitFor(() => expect(mocks.resolveSession).toHaveBeenCalled());
    expect(mocks.handOff).not.toHaveBeenCalled();
    expect(mocks.message).not.toHaveBeenCalled();
    release({ text: "Page: Release plan\n\nShip it" });
    await sent.delivered;
  });
  expect(mocks.outgoing.update).toHaveBeenCalledWith("launch", {
    prompt: "Page: Release plan\n\nShip it",
    promptInput: { text: "Page: Release plan\n\nShip it" },
  });
  expect(mocks.message.mock.calls[0]![0].message.text).toBe("Page: Release plan\n\nShip it");
  view.unmount();
});

it("neither hands the Page off nor delivers when its content cannot be read", async () => {
  const ready = Promise.reject(new Error("Page unavailable"));
  const view = setup();
  await act(async () => {
    const sent = await view.result.current.onSendPagePrompt({ ...toChat, ...content, ready });
    await expect(sent.delivered).rejects.toThrow("Page unavailable");
  });
  expect(mocks.handOff).not.toHaveBeenCalled();
  expect(mocks.message).not.toHaveBeenCalled();
  view.unmount();
});
