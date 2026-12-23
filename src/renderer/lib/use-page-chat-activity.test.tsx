import { useLayoutEffect, act } from "react";
import { describe, expect, test } from "vite-plus/test";
import { render } from "@/test/dom";
import type {
  AgentRuntimeSessionActivity,
  AgentRuntimeSessionActivityChange,
} from "../../shared/agent-runtime-api";
import { createAgentRuntimeActivityStore } from "./agent-runtime-session-activity";
import { usePageChatActivity, usePageChatItemActivity } from "./use-page-chat-activity";
import type { PageChatActivitySummary, PageChatItem } from "./types";

const activity = (sessionId: string, status: AgentRuntimeSessionActivity["status"]) =>
  ({
    sessionId,
    threadId: `root:${sessionId}`,
    status,
    activeRunId: null,
    pendingRequestCount: 0,
    backgroundTasks: [],
    providerInstanceId: "codex",
    model: "gpt-5.5",
    updatedAt: "2026-10-15T00:00:00.000Z",
  }) satisfies AgentRuntimeSessionActivity;

const createActivityStore = () => {
  const listeners = new Set<(change: AgentRuntimeSessionActivityChange) => void>();
  const store = createAgentRuntimeActivityStore({
    read: async () => ({ sequence: 0, items: [], complete: true }),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    readConnection: async () => ({ status: "ready", generation: "g1" }),
    subscribeConnection: () => () => {},
  });
  const push = async (change: AgentRuntimeSessionActivityChange) => {
    await act(async () => {
      for (const listener of listeners) listener(change);
      await Promise.resolve();
    });
  };
  return { store, push };
};

const pageSummary = (
  runtimeSessionIds: readonly string[],
  overrides: Partial<PageChatActivitySummary> = {},
): PageChatActivitySummary => ({
  pageId: "page:one",
  relatedCount: 1,
  workingCount: 0,
  waitingOnApprovalCount: 0,
  waitingOnUserInputCount: 0,
  errorCount: 0,
  unreadCount: 0,
  soleSessionId: null,
  work: { activeChat: null, latestReport: null, managedSessionCount: 0 },
  runtimeSessionIds: [...runtimeSessionIds],
  ...overrides,
});

describe("usePageChatActivity", () => {
  test("re-renders a Page glyph only for its own linked Runtime chats", async () => {
    const { store, push } = createActivityStore();
    const summary = pageSummary(["session:linked"], { soleSessionId: "session:linked" });
    let renders = 0;
    function Probe() {
      useLayoutEffect(() => {
        renders += 1;
      });
      return <span data-testid="execution">{usePageChatActivity(summary, store).execution}</span>;
    }
    const view = render(<Probe />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(view.getByTestId("execution").textContent).toBe("idle");
    const settledRenders = renders;
    await push({ type: "upsert", sequence: 1, activity: activity("session:other", "running") });
    expect(renders).toBe(settledRenders);
    await push({ type: "upsert", sequence: 2, activity: activity("session:linked", "background") });
    expect(view.getByTestId("execution").textContent).toBe("background");
    await push({ type: "upsert", sequence: 3, activity: activity("session:linked", "running") });
    expect(view.getByTestId("execution").textContent).toBe("working");
  });

  test("shows a Page's glyph and its own linked chats the same activity", async () => {
    const { store, push } = createActivityStore();
    const chat = (sessionId: string, overrides: Partial<PageChatItem> = {}): PageChatItem => ({
      report: null,
      sessionId,
      projectId: null,
      projectName: null,
      displayTitle: sessionId,
      threadId: null,
      executionRef: null,
      threadPreview: "",
      threadStatus: null,
      threadArchived: false,
      unread: false,
      sessionArchived: false,
      conversationRecencyAt: 0,
      linkedAt: "2026-12-01T00:00:00.000Z",
      ...overrides,
    });
    const linked = chat("session:linked", {
      threadId: "root:session:linked",
      executionRef: { runtimeId: "runtime", threadId: "root:session:linked" },
      unread: true,
    });
    const threadless = chat("session:threadless");
    const summary = pageSummary([linked.sessionId], { relatedCount: 2, unreadCount: 1 });
    const seen: Record<string, readonly [string, boolean]> = {};
    function Probe() {
      const page = usePageChatActivity(summary, store);
      const linkedChat = usePageChatItemActivity(linked, store);
      const threadlessChat = usePageChatItemActivity(threadless, store);
      useLayoutEffect(() => {
        seen.page = [page.execution, page.unread];
        seen.linked = [linkedChat.execution, linkedChat.unread];
        seen.threadless = [threadlessChat.execution, threadlessChat.unread];
      });
      return null;
    }
    render(<Probe />);
    await act(async () => {
      await Promise.resolve();
    });
    let sequence = 0;
    for (const [status, execution] of [
      ["running", "working"],
      ["background", "background"],
      [null, "idle"],
    ] as const) {
      sequence += 1;
      await push(
        status
          ? { type: "upsert", sequence, activity: activity(linked.sessionId, status) }
          : { type: "remove", sequence, sessionId: linked.sessionId },
      );
      expect(seen).toEqual({
        page: [execution, true],
        linked: [execution, true],
        threadless: ["idle", false],
      });
    }
  });
});
