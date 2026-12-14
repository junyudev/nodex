import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { createMaitaiStore } from "@/lib/maitai/maitai-store";
import { TestMaitaiRoot } from "@/test/app-maitai";
import { usePageChatSendPort } from "./use-page-chat-send-port";

const mocks = vi.hoisted(() => ({
  launch: vi.fn(),
  handOff: vi.fn(),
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
    deliver: (_threadId: string, delivery: () => Promise<unknown>) => delivery(),
  },
}));
vi.mock("@/lib/use-workbench-window-state", () => ({ useWorkbenchWindowOwner: () => ({}) }));
vi.mock("@/lib/use-agent-runtime-session-launch", () => ({
  useAgentRuntimeSessionLaunch: () => mocks.launch,
}));
vi.mock("@/lib/agent-runtime-runtime", () => ({
  agentRuntimeRuntime: {
    message: mocks.message,
    queueMessage: mocks.queue,
  },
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
vi.mock("@/features/conversation-launch/outgoing-message-owner", () => ({
  outgoingMessageOwner: mocks.outgoing,
}));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.queued = false;
  mocks.activity = null;
  mocks.launch.mockResolvedValue({ sessionId: "chat", threadId: "root" });
  mocks.message.mockResolvedValue({ sequence: 1 });
  mocks.queue.mockResolvedValue({ sequence: 2 });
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
        onResolveChatSessionForThread: async () => ({
          id: "chat",
          projectId: "project",
          executionRef: { runtimeId: "runtime", threadId: "root" },
        }),
        onHandOffPageToChat: mocks.handOff,
      }),
    { wrapper: ({ children }) => <TestMaitaiRoot store={store}>{children}</TestMaitaiRoot> },
  );
}
it("returns the launch's accepted user message identity", async () => {
  const view = setup();
  await act(async () => {
    const accepted = await view.result.current.onStartNewSessionThreadFromEditor({
      projectId: "project",
      targetSessionId: "chat",
      prompt: "Review",
    });
    expect(mocks.launch).toHaveBeenCalledWith(
      expect.objectContaining({
        initialPageIds: ["page"],
        workPage: { pageId: "page", onlyIfAgentWork: true },
      }),
    );
    expect(accepted).toEqual({
      sessionId: "chat",
      threadId: "root",
      messageId: mocks.launch.mock.calls[0]![0].launchIdentity.messageId,
    });
    // Launch admission rejects fractional epoch milliseconds.
    expect(Number.isInteger(mocks.launch.mock.calls[0]![0].launchIdentity.acceptedAt)).toBe(true);
  });
  view.unmount();
});
it.each([false, true])(
  "shows the message where a working chat takes it and delivers it under that identity (queue=%s)",
  async (queued) => {
    mocks.queued = queued;
    mocks.activity = { status: "running", activeRunId: "run" };
    const view = setup();
    await act(async () => {
      const accepted = await view.result.current.onSendPagePrompt({
        threadId: "chat-search-hit",
        prompt: "Review",
      });
      expect(mocks.outgoing.begin).toHaveBeenCalledWith(
        expect.objectContaining({
          threadId: "root",
          followUp: queued ? "queue" : "steer",
          ...(queued ? {} : { steerTarget: { turnId: "run", clientUserMessageId: null } }),
        }),
      );
      expect(mocks.handOff).toHaveBeenCalledWith({ pageId: "page", sessionId: "chat" });
      const deliver = queued ? mocks.queue : mocks.message;
      expect(deliver.mock.calls[0]![0].message.messageId).toBe("outgoing");
      expect(accepted).toEqual({ sessionId: "chat", threadId: "root", messageId: "outgoing" });
      expect(mocks.handOff.mock.invocationCallOrder[0]).toBeLessThan(
        deliver.mock.invocationCallOrder[0]!,
      );
      expect(deliver.mock.calls[0]![0].message.text).toBe("Review");
    });
    view.unmount();
  },
);
it("rejects a failed send and marks its shown message Not sent", async () => {
  mocks.message.mockRejectedValueOnce(new Error("Rejected"));
  const view = setup();
  await act(async () => {
    await expect(
      view.result.current.onSendPagePrompt({
        threadId: "root",
        prompt: "Review",
      }),
    ).rejects.toThrow("Rejected");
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
    await expect(
      view.result.current.onSendPagePrompt({
        threadId: "root",
        prompt: "Review",
      }),
    ).rejects.toThrow("Page unavailable");
  });
  expect(mocks.message).not.toHaveBeenCalled();
  expect(mocks.queue).not.toHaveBeenCalled();
  view.unmount();
});

it("shows the message at once and delivers it only once the Page's edits are durable", async () => {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  const view = setup();
  await act(async () => {
    const sent = view.result.current.onSendPagePrompt({
      threadId: "root",
      prompt: "Review",
      ready,
    });
    await vi.waitFor(() => expect(mocks.handOff).toHaveBeenCalled());
    expect(mocks.outgoing.begin).toHaveBeenCalledWith(
      expect.objectContaining({ threadId: "root" }),
    );
    expect(mocks.message).not.toHaveBeenCalled();
    release();
    await sent;
  });
  expect(mocks.message).toHaveBeenCalledOnce();
  view.unmount();
});
