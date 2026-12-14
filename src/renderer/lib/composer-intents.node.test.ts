import { describe, expect, test, it, vi } from "vite-plus/test";
import {
  COMPOSER_ENTER_BEHAVIOR_STORAGE_KEY,
  DEFAULT_COMPOSER_ENTER_BEHAVIOR,
  normalizeComposerEnterBehavior,
  readComposerEnterBehavior,
  writeComposerEnterBehavior,
} from "./composer-enter-behavior";
import type { CodexConversationSnapshot } from "@/lib/types";
import { resolveContextWindowIndicatorState } from "./context-window";
import type {
  PromptTurnEntry,
  PromptTurnsInput,
  PromptTurnsOutput,
} from "../../shared/prompt-turn";
import { createPromptTurnStore } from "./prompt-turn";
import fixtures from "../../shared/fixtures/task-shorthand-v1-conformance.json";
import { previewTaskShorthand, previewTaskShorthandInlineContent } from "./task-shorthand-preview";

describe("composer enter behavior", () => {
  const storageMap = new Map<string, string>();

  const mockStorage = {
    getItem(key: string): string | null {
      return storageMap.has(key) ? (storageMap.get(key) ?? null) : null;
    },
    setItem(key: string, value: string): void {
      storageMap.set(key, value);
    },
    removeItem(key: string): void {
      storageMap.delete(key);
    },
    clear(): void {
      storageMap.clear();
    },
  };

  function withMockLocalStorage(run: () => void): void {
    const storageGlobal = globalThis as { localStorage?: typeof mockStorage };
    const previousLocalStorage = storageGlobal.localStorage;
    storageGlobal.localStorage = mockStorage;
    try {
      run();
    } finally {
      if (previousLocalStorage) {
        storageGlobal.localStorage = previousLocalStorage;
        return;
      }
      delete storageGlobal.localStorage;
    }
  }

  describe("composer enter behavior", () => {
    test("defaults to enter and normalizes known values", () => {
      withMockLocalStorage(() => {
        mockStorage.clear();
        expect(normalizeComposerEnterBehavior(undefined)).toBe(DEFAULT_COMPOSER_ENTER_BEHAVIOR);
        expect(normalizeComposerEnterBehavior("enter")).toBe("enter");
        expect(normalizeComposerEnterBehavior("cmdIfMultiline")).toBe("cmdIfMultiline");
        expect(normalizeComposerEnterBehavior("cmd-if-multiline")).toBe("cmdIfMultiline");
        expect(normalizeComposerEnterBehavior("unexpected")).toBe(DEFAULT_COMPOSER_ENTER_BEHAVIOR);
      });
    });

    test("reads and writes persisted values", () => {
      withMockLocalStorage(() => {
        mockStorage.clear();
        expect(readComposerEnterBehavior()).toBe(DEFAULT_COMPOSER_ENTER_BEHAVIOR);

        const persisted = writeComposerEnterBehavior("cmdIfMultiline");
        expect(persisted).toBe("cmdIfMultiline");
        expect(mockStorage.getItem(COMPOSER_ENTER_BEHAVIOR_STORAGE_KEY)).toBe("cmdIfMultiline");
        expect(readComposerEnterBehavior()).toBe("cmdIfMultiline");
      });
    });
  });
});

describe("context window", () => {
  function makeConversation(): CodexConversationSnapshot {
    return {
      threadId: "thr_context",
      projectId: "project-1",
      source: null,
      threadName: "Context thread",
      threadPreview: "",
      modelProvider: "openai",
      cwd: "/tmp/project",
      statusType: "active",
      statusActiveFlags: [],
      archived: false,
      createdAt: 1,
      updatedAt: 2,
      linkedAt: new Date(0).toISOString(),
      resumeState: "resumed",
      turns: [],
      requests: [],
      queuedFollowUps: {
        status: "ready",
        ledgerRevision: 0,
        projectionRevision: 0,
        entries: [],
        inFlightFollowUpId: null,
        editingFollowUpId: null,
        error: null,
      },
      pendingSteers: [],
      backgroundTerminalRows: [],
      capabilityFlags: {
        canEditUserTurns: true,
        canForkFromTurn: true,
        canSearch: true,
        canCollapseTurns: true,
      },
    };
  }

  describe("codex context window indicator", () => {
    test("uses measured current context independently of cumulative and per-turn token accounting", () => {
      const conversation = makeConversation();
      conversation.contextUsage = { used: 15, size: 200000 };
      conversation.latestTokenUsageInfo = {
        total: {
          totalTokens: 900000,
          inputTokens: 900000,
          cachedInputTokens: 0,
          cacheWriteInputTokens: 0,
          outputTokens: 0,
          reasoningOutputTokens: 0,
        },
        last: {
          totalTokens: 300000,
          inputTokens: 300000,
          cachedInputTokens: 0,
          cacheWriteInputTokens: 0,
          outputTokens: 0,
          reasoningOutputTokens: 0,
        },
        modelContextWindow: 1000000,
      };
      expect(resolveContextWindowIndicatorState(conversation)).toEqual({
        status: "ready",
        percentFull: 0,
        usedTokens: 15,
        windowTokens: 200000,
      });
      conversation.contextUsage = { used: 20, size: 0 };
      expect(resolveContextWindowIndicatorState(conversation)).toMatchObject({
        status: "usageOnly",
        usedTokens: 20,
        windowTokens: null,
      });
    });
    test("keeps the raw token count when usage exceeds the model context window", () => {
      const conversation = makeConversation();
      conversation.latestTokenUsageInfo = {
        total: {
          totalTokens: 300_000,
          inputTokens: 260_000,
          cachedInputTokens: 10_000,
          cacheWriteInputTokens: 0,
          outputTokens: 40_000,
          reasoningOutputTokens: 5_000,
        },
        last: {
          totalTokens: 300_000,
          inputTokens: 260_000,
          cachedInputTokens: 10_000,
          cacheWriteInputTokens: 0,
          outputTokens: 40_000,
          reasoningOutputTokens: 5_000,
        },
        modelContextWindow: 258_000,
      };

      const state = resolveContextWindowIndicatorState(conversation);

      expect(state.status).toBe("ready");
      expect(state.percentFull).toBe(100);
      expect(state.usedTokens).toBe(300_000);
      expect(state.windowTokens).toBe(258_000);
    });

    test("ignores stale token usage while conversation is not resumed", () => {
      const conversation = makeConversation();
      conversation.resumeState = "needs_resume";
      conversation.latestTokenUsageInfo = {
        total: {
          totalTokens: 100,
          inputTokens: 70,
          cachedInputTokens: 0,
          cacheWriteInputTokens: 0,
          outputTokens: 30,
          reasoningOutputTokens: 5,
        },
        last: {
          totalTokens: 100,
          inputTokens: 70,
          cachedInputTokens: 0,
          cacheWriteInputTokens: 0,
          outputTokens: 30,
          reasoningOutputTokens: 5,
        },
        modelContextWindow: 1000,
      };

      const state = resolveContextWindowIndicatorState(conversation);

      expect(state.status).toBe("unavailable");
      expect(state.usedTokens).toBe(null);
    });
  });

  test("unknown measurements and missing capacity remain distinct from measured zero", () => {
    const conversation = makeConversation();
    expect(resolveContextWindowIndicatorState(conversation)).toEqual({
      status: "unavailable",
      percentFull: null,
      usedTokens: null,
      windowTokens: null,
    });
    conversation.contextUsage = { used: 42_000, size: 0 };
    expect(resolveContextWindowIndicatorState(conversation)).toEqual({
      status: "usageOnly",
      percentFull: null,
      usedTokens: 42_000,
      windowTokens: null,
    });
    conversation.contextUsage = { used: 0, size: 200_000 };
    expect(resolveContextWindowIndicatorState(conversation)).toEqual({
      status: "ready",
      percentFull: 0,
      usedTokens: 0,
      windowTokens: 200_000,
    });
    conversation.contextUsage = { used: NaN, size: 200_000 };
    expect(resolveContextWindowIndicatorState(conversation).status).toBe("unavailable");
  });
});

describe("prompt turn", () => {
  const settle = async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  };
  const turn = (
    sessionId: string,
    messageId: string,
    phase: PromptTurnEntry["phase"],
    extra: Partial<PromptTurnEntry> = {},
  ): PromptTurnEntry => ({
    sessionId,
    messageId,
    phase,
    runId: "run",
    replyItemId: phase === "done" ? `answer:${messageId}` : null,
    ...extra,
  });
  function harness() {
    const chats = new Map<string, () => void>();
    const releases = new Map<string, ReturnType<typeof vi.fn>>();
    let execution: () => void = () => {};
    let turns: readonly PromptTurnEntry[] = [];
    let running = true;
    const replies = new Map<string, string>();
    const read = vi.fn(async (input: PromptTurnsInput): Promise<PromptTurnsOutput> => {
      if (!running && !input.start) return null;
      running = true;
      return turns.flatMap((entry) => {
        const target = input.targets.find(
          (candidate) =>
            candidate.sessionId === entry.sessionId && candidate.messageId === entry.messageId,
        );
        if (!target) return [];
        return target.reply && entry.replyItemId
          ? [{ ...entry, reply: replies.get(entry.replyItemId) ?? null }]
          : [entry];
      });
    });
    const store = createPromptTurnStore({
      read,
      subscribe: (sessionId, listener) => {
        chats.set(sessionId, listener);
        const release = vi.fn();
        releases.set(sessionId, release);
        return release;
      },
      subscribeExecution: (listener) => {
        execution = listener;
        return () => {};
      },
    });
    return {
      store,
      read,
      chats,
      releases,
      set: (next: readonly PromptTurnEntry[]) => {
        turns = next;
      },
      reply: (itemId: string, text: string) => replies.set(itemId, text),
      stop: () => {
        running = false;
      },
      signal: (sessionId: string) => chats.get(sessionId)?.(),
      executionStarted: () => {
        running = true;
        execution();
      },
    };
  }
  describe("Prompt Turn store", () => {
    it("reads every chat's Prompts in one request and follows each chat once", async () => {
      const h = harness();
      h.set([turn("a", "first", "done"), turn("b", "second", "working")]);
      const first = { sessionId: "a", messageId: "first" };
      const second = { sessionId: "b", messageId: "second" };
      const third = { sessionId: "a", messageId: "third" };
      const stops = [first, first, second, third].map((target) =>
        h.store.subscribe(target, vi.fn()),
      );
      await settle();
      expect(h.read).toHaveBeenCalledOnce();
      expect(h.read.mock.calls[0]?.[0]).toEqual({ targets: [first, second, third] });
      expect([...h.chats.keys()]).toEqual(["a", "b"]);
      expect(h.store.read(first)).toMatchObject({ phase: "done", replyItemId: "answer:first" });
      expect(h.store.read(second).phase).toBe("working");
      // A chat its own signal moved is read again, alone.
      h.set([turn("a", "first", "done"), turn("b", "second", "done")]);
      h.signal("b");
      await settle();
      expect(h.read.mock.calls[1]?.[0].targets).toEqual([second]);
      expect(h.store.read(second).phase).toBe("done");
      stops.slice(0, 3).forEach((stop) => stop());
      expect(h.releases.get("a")).not.toHaveBeenCalled();
      expect(h.releases.get("b")).toHaveBeenCalledOnce();
      stops[3]!();
      expect(h.releases.get("a")).toHaveBeenCalledOnce();
    });
    it("bounds reads and acquires nothing for a missing message anchor", async () => {
      const h = harness();
      const stops = Array.from({ length: 205 }, (_, index) =>
        h.store.subscribe({ sessionId: "chat", messageId: `m${index}` }, () => {}),
      );
      h.store.subscribe({ sessionId: "legacy", messageId: "" }, () => {})();
      await settle();
      expect(h.read.mock.calls.map(([input]) => input.targets.length)).toEqual([100, 100, 5]);
      expect([...h.chats.keys()]).toEqual(["chat"]);
      stops.forEach((stop) => stop());
    });
    it("keeps the newest answer when a signal arrives while a read is on its way", async () => {
      const h = harness();
      let resolve!: (entries: PromptTurnsOutput) => void;
      h.read.mockImplementationOnce(
        () =>
          new Promise((done) => {
            resolve = done;
          }),
      );
      const target = { sessionId: "chat", messageId: "first" };
      const stop = h.store.subscribe(target, () => {});
      await settle();
      h.signal("chat");
      h.set([turn("chat", "first", "waiting")]);
      resolve([turn("chat", "first", "working")]);
      await settle();
      expect(h.store.read(target).phase).toBe("waiting");
      stop();
      expect(h.store.read(target).phase).toBe("unknown");
    });
    it("never starts execution for a glance, remembers settled answers, and catches up when execution starts", async () => {
      const h = harness();
      const target = { sessionId: "chat", messageId: "first" };
      h.set([turn("chat", "first", "done")]);
      const seen = h.store.subscribe(target, () => {});
      await settle();
      seen();
      h.stop();
      h.set([turn("chat", "first", "done"), turn("chat", "second", "working")]);
      const second = { sessionId: "chat", messageId: "second" };
      const stops = [h.store.subscribe(target, () => {}), h.store.subscribe(second, () => {})];
      // The settled answer shows at once; the stopped chat is not started for a glance.
      expect(h.store.read(target).phase).toBe("done");
      await settle();
      expect(h.read.mock.calls.at(-1)?.[0].start).toBeUndefined();
      expect(h.store.read(second).phase).toBe("unknown");
      h.executionStarted();
      await settle();
      expect(h.store.read(second).phase).toBe("working");
      stops.forEach((stop) => stop());
    });
    it("retries a chat whose read failed, with backoff", async () => {
      vi.useFakeTimers();
      try {
        const h = harness();
        h.read.mockResolvedValueOnce([]);
        h.set([turn("chat", "first", "queued")]);
        const target = { sessionId: "chat", messageId: "first" };
        const stop = h.store.subscribe(target, () => {});
        await settle();
        expect(h.store.read(target).phase).toBe("unknown");
        await vi.advanceTimersByTimeAsync(999);
        expect(h.read).toHaveBeenCalledOnce();
        await vi.advanceTimersByTimeAsync(1);
        await settle();
        expect(h.read).toHaveBeenCalledTimes(2);
        expect(h.store.read(target).phase).toBe("queued");
        stop();
      } finally {
        vi.useRealTimers();
      }
    });
    it("reads a reply only once it is wanted, and starts execution only to open it", async () => {
      const h = harness();
      h.set([turn("chat", "first", "done")]);
      h.reply("answer:first", "**Final** answer");
      const target = { sessionId: "chat", messageId: "first" };
      const stop = h.store.subscribe(target, () => {});
      await settle();
      expect(h.read.mock.calls[0]?.[0].targets).toEqual([target]);
      expect(h.store.readReply(target)).toEqual({ status: "none" });
      h.store.loadReply(target, { start: false });
      expect(h.store.readReply(target)).toEqual({ status: "loading" });
      await settle();
      expect(h.read.mock.calls[1]?.[0].targets).toEqual([{ ...target, reply: true }]);
      expect(h.store.readReply(target)).toEqual({ status: "ready", text: "**Final** answer" });
      // A remembered reply is never read again, even after its Prompt left the Page.
      stop();
      h.stop();
      const again = h.store.subscribe(target, () => {});
      await settle();
      h.store.loadReply(target, { start: true });
      await settle();
      expect(h.read).toHaveBeenCalledTimes(3);
      expect(h.store.readReply(target)).toEqual({ status: "ready", text: "**Final** answer" });
      again();
      // An unknown Turn waits for execution on a glance; opening its reply starts it.
      const other = { sessionId: "chat", messageId: "other" };
      h.set([turn("chat", "other", "done")]);
      h.reply("answer:other", "Other");
      const stopOther = h.store.subscribe(other, () => {});
      await settle();
      h.store.loadReply(other, { start: false });
      await settle();
      expect(h.read).toHaveBeenCalledTimes(4);
      expect(h.store.readReply(other)).toEqual({ status: "none" });
      h.store.loadReply(other, { start: true });
      expect(h.store.readReply(other)).toEqual({ status: "loading" });
      await settle();
      expect(h.read.mock.calls[4]?.[0]).toEqual({
        targets: [{ ...other, reply: true }],
        start: true,
      });
      expect(h.store.readReply(other)).toEqual({ status: "ready", text: "Other" });
      stopOther();
    });
  });
});

describe("task shorthand preview", () => {
  it.each(fixtures)("keeps preview grammar aligned for $title", (fixture) => {
    const result = previewTaskShorthand(fixture.title);
    expect(Boolean(result)).toBe(fixture.match);
    if (!fixture.match || !result) return;
    expect(result).toMatchObject({
      priority: fixture.priority,
      estimate: fixture.estimate,
      tags: fixture.tags,
      title: fixture.rewrittenTitle,
    });
  });

  it("recognizes only prefixes completed before a rich-title boundary", () => {
    expect(
      previewTaskShorthandInlineContent([
        { type: "text", text: "1XL ", styles: {} },
        {
          type: "link",
          href: "https://nodex.dev",
          content: [{ type: "text", text: "Fix import", styles: {} }],
        },
      ]),
    ).toMatchObject({ priority: 1, estimate: "XL" });
    expect(
      previewTaskShorthandInlineContent([
        { type: "text", text: "1", styles: {} },
        {
          type: "link",
          href: "https://nodex.dev",
          content: [{ type: "text", text: "XL", styles: {} }],
        },
        { type: "text", text: " Fix import", styles: {} },
      ]),
    ).toBeNull();
    expect(
      previewTaskShorthandInlineContent([
        { type: "text", text: "4abc", styles: {} },
        { type: "pageMention", props: { targetPageId: "page-1" } },
      ]),
    ).toBeNull();
  });
});
