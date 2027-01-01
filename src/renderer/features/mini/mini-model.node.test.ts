import type { ChatSummary, InboxEntry } from "@nodex/mobile-protocol";
import { describe, expect, it } from "vite-plus/test";
import type { Readback } from "../../../shared/readback";
import type { ReadbackAction } from "../readback/readback-analytics";
import { createMiniGlanceStore, type MiniGlance } from "./mini-glances";
import {
  canSettleMiniCard,
  miniCards,
  miniChatWithActivity,
  miniCoverage,
  miniRememberDismissals,
  miniSeenTurns,
  miniStartSettled,
  miniStatus,
  type MiniDismissal,
  type MiniStart,
} from "./mini-model";

const chat = (sessionId: string, fields: Partial<ChatSummary>): ChatSummary => ({
  sessionId,
  title: sessionId,
  preview: "",
  projectId: null,
  projectName: null,
  agentLabel: null,
  status: "idle",
  pendingRequestCount: 0,
  attention: null,
  progress: null,
  unread: false,
  unreadFromSideChat: false,
  pinned: false,
  archived: false,
  settledAt: null,
  activityAt: 1,
  canSend: true,
  canManage: true,
  ...fields,
});

const turn = (
  pageId: string,
  reason: string,
  fields: { readonly chatSessionId?: string; readonly since?: string } = {},
): InboxEntry =>
  ({
    rowKind: "turn",
    id: `entry-${pageId}`,
    pageId,
    title: pageId,
    body: "Ready to review.\nDetails follow.",
    scope: { kind: "library" },
    turn: {
      episode: `${pageId}-1`,
      reason,
      since: fields.since ?? "2026-11-27T10:00:00.000Z",
      options: [],
      replyCapability: { kind: "available" },
      chatSessionId: fields.chatSessionId ?? null,
      pullRequestUrl: null,
      deliveryError: null,
    },
  }) as unknown as InboxEntry;

const start = (sessionId: string, fields: Partial<MiniStart> = {}): MiniStart => ({
  sessionId,
  launchId: `${sessionId}-launch`,
  messageId: `${sessionId}-message`,
  projectId: null,
  project: null,
  worktree: false,
  draft: { title: "", text: sessionId, images: [] },
  startedAt: 4,
  status: "sending",
  sentAt: null,
  error: null,
  ...fields,
});

const readback = (sessionId: string, runId: string, text: string): Readback => ({
  id: `readback:${sessionId}:${runId}`,
  sessionId,
  threadId: `${sessionId}-root`,
  runId,
  itemId: "item",
  text,
  title: sessionId,
  createdAt: 0,
  navigation: {
    hostId: "local",
    conversationId: `${sessionId}-root`,
    navigationPath: `session:${sessionId}/thread:${sessionId}-root`,
    activateTabId: null,
  },
});

const glance = (sessionId: string, text: string): MiniGlance => ({
  id: `readback:${sessionId}:run`,
  sessionId,
  runId: "run",
  text,
  ended: false,
});
const startGlance = (sessionId: string): MiniGlance => ({
  id: `start:${sessionId}`,
  sessionId,
  runId: null,
  text: null,
  ended: false,
});

type ActivityInput = {
  readonly chats?: readonly ChatSummary[];
  readonly chatsReadAt?: number;
  readonly inbox?: readonly InboxEntry[];
  readonly starts?: readonly MiniStart[];
  readonly glances?: readonly MiniGlance[];
  readonly dismissed?: readonly MiniDismissal[];
  readonly seen?: readonly string[];
};

const activityOf = (input: ActivityInput) =>
  miniCards({
    chats: input.chats ?? [],
    chatsReadAt: input.chatsReadAt ?? 0,
    inbox: input.inbox ?? [],
    starts: input.starts ?? [],
    glances: input.glances ?? [],
    dismissed: input.dismissed ?? [],
    seen: new Set(input.seen ?? []),
    projectName: () => null,
  });

const cardsOf = (input: ActivityInput) => activityOf(input).cards;
const workingOf = (input: ActivityInput) => activityOf(input).working.map((card) => card.sessionId);

describe("miniCards", () => {
  it("leads with what is worth a glance, then needs them, failed and done; work waits apart", () => {
    const input = {
      chats: [
        chat("working-old", { status: "running", activityAt: 1 }),
        chat("done", { unread: true, activityAt: 5 }),
        chat("waiting", {
          status: "waiting",
          attention: "Approve the migration?",
          unread: true,
          activityAt: 2,
        }),
        chat("spoke", { status: "background", progress: "stale line", activityAt: 9 }),
        chat("failed", { status: "failed", unread: true, activityAt: 3 }),
        chat("read-idle", { activityAt: 99 }),
        chat("mine", { status: "running", activityAt: 0 }),
      ],
      starts: [start("new"), start("mine", { status: "sent", sentAt: 1 })],
      glances: [glance("spoke", "I'll **check** the logs first."), startGlance("mine")],
    };
    const cards = cardsOf(input);
    expect(cards.map((card) => card.sessionId)).toEqual([
      "new",
      "spoke",
      "mine",
      "waiting",
      "failed",
      "done",
    ]);
    // A glance says what the agent will do, as plain text, and Stop reaches only its Run.
    expect(cards[1]).toMatchObject({
      line: "I'll check the logs first.",
      glance: { id: "readback:spoke:run", runId: "run" },
    });
    expect(cards[2]).toMatchObject({
      tone: "working",
      line: null,
      glance: { id: "start:mine", runId: null },
    });
    expect(cards[3]).toMatchObject({ line: "Approve the migration?" });
    // Work under way with nothing to glance at has no card.
    expect(workingOf(input)).toEqual(["working-old"]);
    expect(cards.filter(canSettleMiniCard).map((card) => card.sessionId)).toEqual([
      "failed",
      "done",
    ]);
    expect(miniStatus(activityOf({ chats: input.chats.slice(0, 1) }))).toBe("working");
    expect(miniStatus(activityOf({}))).toBe("idle");
  });

  it("lets a Page Turn about a chat stand in for that chat's card", () => {
    const input = {
      chats: [chat("s1", { status: "waiting" }), chat("s2", { status: "running" })],
      inbox: [turn("p1", "review", { chatSessionId: "s1" }), turn("p2", "working")],
    };
    const cards = cardsOf(input);
    expect(cards.map((card) => card.key)).toEqual(["turn:p1:p1-1"]);
    expect(cards[0]).toMatchObject({ kind: "turn", line: "Ready to review.", sessionId: "s1" });
    expect(workingOf(input)).toEqual(["s2"]);
  });

  it("keeps a start until the chat list settles it, and a failed one until it is handled", () => {
    const starts = [
      start("listed", { status: "sent", sentAt: 1 }),
      start("refused", { status: "failed", error: "Offline" }),
      start("archived", { status: "sent", sentAt: 1 }),
      start("unseen", { status: "sent", sentAt: 10 }),
    ];
    const chats = [chat("listed", { unread: true, activityAt: 2 })];
    expect(miniStartSettled(starts[0]!, chats, 5)).toBe(true);
    expect(miniStartSettled(starts[1]!, chats, 5)).toBe(false);
    expect(miniStartSettled(starts[2]!, chats, 5)).toBe(true);
    expect(miniStartSettled(starts[3]!, chats, 5)).toBe(false);
    const cards = cardsOf({ chats, chatsReadAt: 5, starts });
    expect(cards.map((card) => [card.kind, card.sessionId, card.tone])).toEqual([
      ["starting", "refused", "failed"],
      ["starting", "unseen", "starting"],
      ["chat", "listed", "done"],
    ]);
  });

  it("hides a dismissed card until it changes", () => {
    const review = turn("p1", "review", { since: "2026-11-27T10:00:00.000Z" });
    const dismissed = cardsOf({ inbox: [review] }).map(({ key, version }) => ({ key, version }));
    expect(cardsOf({ inbox: [review], dismissed })).toEqual([]);
    const again = turn("p1", "review", { since: "2026-11-27T11:00:00.000Z" });
    expect(cardsOf({ inbox: [again], dismissed })).toHaveLength(1);
    const done = cardsOf({ chats: [chat("s1", { unread: true, activityAt: 9 })] });
    const later = chat("s1", { unread: true, activityAt: 12 });
    expect(cardsOf({ chats: [later], dismissed: [done[0]!] })).toHaveLength(1);
  });

  it("recalls only hidden news and lets a later autonomous finish through at the same activity time", () => {
    const before = chat("worker", { unread: true, attentionAt: 12 });
    const input = { chats: [before], inbox: [turn("page", "review", { chatSessionId: "reader" })] };
    const dismissed = miniRememberDismissals(
      [],
      cardsOf(input).map((card) => ({ ...card, hidden: true })),
      200,
    );
    const hidden = activityOf({ ...input, dismissed });
    expect(hidden.cards).toEqual([]);
    expect(hidden.hidden.map((card) => card.sessionId)).toEqual(["reader", "worker"]);
    const seen = miniSeenTurns(input.inbox, new Set(["reader"]));
    const afterReading = miniRememberDismissals(dismissed, seen, 200);
    expect(
      activityOf({ ...input, dismissed: afterReading }).hidden.map((card) => card.sessionId),
    ).toEqual(["worker"]);
    const next = activityOf({
      ...input,
      dismissed: afterReading,
      chats: [{ ...before, attentionAt: 24 }],
    });
    expect(next.hidden).toEqual([]);
    expect(next.cards.map((card) => card.sessionId)).toEqual(["worker"]);
    expect(miniStatus(next)).toBe("attention");
  });

  it("keeps a snoozed chat and its linked Turn quiet across independent refreshes", () => {
    const pending = chat("a", { unread: true, snoozed: true });
    const inbox = [turn("page", "reply", { chatSessionId: "a" })];
    expect(cardsOf({ chats: [pending] })).toEqual([]);
    expect(cardsOf({ chats: [pending], inbox })).toEqual([]);
    const awake = { ...pending, snoozed: false };
    expect(cardsOf({ chats: [awake], inbox }).map((card) => card.kind)).toEqual(["turn"]);
    expect(cardsOf({ chats: [{ ...awake, settledAt: 34 }] })).toEqual([]);
  });

  it("leaves answers, approvals, and reviews to their own decisions", () => {
    const inbox = ["reply", "failed", "question", "approval", "review", "blocked"].map((reason) =>
      turn(reason, reason, { chatSessionId: reason }),
    );
    inbox.push(turn("missing", "reply"));
    expect(
      cardsOf({ inbox })
        .filter(canSettleMiniCard)
        .map((card) => card.sessionId),
    ).toEqual(["reply", "failed"]);
  });

  it("keeps what the person has seen away until the chat asks or ends again", () => {
    // Opening a chat, on any surface, reads it: its question, failure or reply is no longer news.
    const read = [
      chat("asked", { status: "waiting", pendingRequestCount: 1 }),
      chat("failed", { status: "failed" }),
      chat("done", {}),
    ];
    expect(cardsOf({ chats: read })).toEqual([]);
    // Work under way is listed however often they have looked.
    expect(workingOf({ chats: [chat("working", { status: "running" })] })).toEqual(["working"]);
    const asked = chat("asked", { status: "waiting", pendingRequestCount: 1, unread: true });
    expect(cardsOf({ chats: [asked] })).toEqual([
      expect.objectContaining({ key: "chat:asked", tone: "attention" }),
    ]);
  });

  it("leaves a side chat's reply to its own notification, and shows what it asks", () => {
    const lead = { unread: true, unreadFromSideChat: true, progress: "An older reply" };
    expect(cardsOf({ chats: [chat("source", lead)] })).toEqual([]);
    expect(
      cardsOf({ chats: [chat("source", { ...lead, status: "waiting", attention: "Run it?" })] }),
    ).toMatchObject([{ sessionId: "source", tone: "attention" }]);
  });

  it("keeps a Page Turn away once its chat is seen, until the Turn moves on", () => {
    const review = turn("p1", "review", { chatSessionId: "watched" });
    const elsewhere = turn("p2", "question", { chatSessionId: "other" });
    const seenTurns = miniSeenTurns([review, elsewhere], new Set(["watched"]));
    expect(seenTurns).toEqual([
      { key: "turn:p1:p1-1", version: "review:2026-11-27T10:00:00.000Z" },
    ]);
    const dismissed = miniRememberDismissals([], seenTurns, 200);
    // Looking elsewhere, the seen Turn stays away; the Turn the person has not seen stays.
    expect(cardsOf({ inbox: [review, elsewhere], dismissed }).map((card) => card.key)).toEqual([
      "turn:p2:p2-1",
    ]);
    const replied = turn("p1", "reply", {
      chatSessionId: "watched",
      since: "2026-11-27T11:00:00.000Z",
    });
    expect(cardsOf({ inbox: [replied], dismissed })).toHaveLength(1);
    // Seeing it again as it stands remembers nothing new.
    expect(miniRememberDismissals(dismissed, seenTurns, 200)).toBe(dismissed);
  });

  it("never repeats a chat in front of the person, nor a Page Turn about it", () => {
    const chats = [
      chat("watched", { status: "running" }),
      chat("finished", { unread: true }),
      chat("elsewhere", { status: "running", activityAt: 2 }),
    ];
    const inbox = [turn("p1", "review", { chatSessionId: "reviewed" })];
    const starts = [start("started")];
    const glances = [glance("watched", "Looking.")];
    const all = activityOf({ chats, inbox, starts, glances });
    expect(all.cards.map((card) => card.sessionId)).toEqual([
      "started",
      "watched",
      "reviewed",
      "finished",
    ]);
    expect(all.working.map((card) => card.sessionId)).toEqual(["elsewhere"]);
    const seen = ["watched", "finished", "reviewed", "started", "elsewhere"];
    expect(activityOf({ chats, inbox, starts, glances, seen })).toEqual({
      cards: [],
      hidden: [],
      working: [],
    });
  });
});

describe("miniCoverage", () => {
  it("stands in for every chat Mini lists, also one whose card steps aside for now", () => {
    const chats = [
      chat("watched", { status: "running" }),
      chat("asked-and-seen", { status: "waiting", pendingRequestCount: 1 }),
      chat("archived", { archived: true }),
    ];
    const inbox = [turn("p1", "question", { chatSessionId: "watched" }), turn("p2", "working")];
    const seen = ["watched"];
    const cards = cardsOf({ chats, inbox, starts: [start("started")], seen });
    expect(cards.map((card) => card.sessionId)).toEqual(["started"]);
    expect(
      miniCoverage({ chats, inbox, cards, notice: false, listing: false, hasHidden: false }),
    ).toEqual({
      chats: ["watched", "asked-and-seen", "started"],
      turns: [{ pageId: "p1", episode: "p1-1" }],
      showing: true,
    });
    // With nothing to show, a Mini resting `When active` leaves the screen, work under way
    // included; a notice, or the list the person opened, keeps it.
    const quiet = { chats, inbox, cards: [], notice: false, listing: false, hasHidden: false };
    expect(miniCoverage(quiet).showing).toBe(false);
    expect(miniCoverage({ ...quiet, notice: true }).showing).toBe(true);
    expect(miniCoverage({ ...quiet, listing: true }).showing).toBe(true);
    expect(miniCoverage({ ...quiet, hasHidden: true }).showing).toBe(true);
  });
});

describe("Mini glances", () => {
  const recording = () => {
    const actions: ReadbackAction[] = [];
    return {
      store: createMiniGlanceStore({ onAction: (action) => actions.push(action) }),
      actions,
    };
  };

  it("follows the chat's newest Readback and reports once what became of each", () => {
    const { store, actions } = recording();
    store.start("s1");
    const first = readback("s1", "run-1", "First.");
    store.apply({ type: "show", readback: first });
    store.apply({ type: "show", readback: first });
    expect(store.getSnapshot()).toEqual([
      expect.objectContaining({ id: "readback:s1:run-1", text: "First." }),
    ]);
    store.apply({ type: "show", readback: readback("s1", "run-2", "Second.") });
    store.stopped("readback:s1:run-2");
    store.close("readback:s1:run-2", "expired");
    // A start's glance before the chat speaks is Mini's own, not a Readback.
    store.start("s2");
    store.stopped("start:s2");
    store.close("start:s2", "expired");
    store.apply({ type: "show", readback: readback("s3", "run", "Third.") });
    store.apply({ type: "withdraw", id: "readback:s3:run", reason: "seen" });
    store.close("readback:s3:run", "dismissed");
    expect(store.getSnapshot()).toEqual([]);
    expect(actions).toEqual([
      "shown",
      "replaced",
      "shown",
      "stopped",
      "expired",
      "shown",
      "withdrawn",
    ]);
  });

  it("outlasts its Run only until the chat list shows how the Run ended", () => {
    const { store, actions } = recording();
    store.apply({ type: "show", readback: readback("s1", "run", "Working on it.") });
    store.apply({ type: "show", readback: readback("s2", "run", "Also.") });
    store.apply({ type: "withdraw", id: "readback:s1:run", reason: "ended" });
    // Until the list catches up, the card stays rather than leaving for a moment.
    const stale = [chat("s1", { status: "running" }), chat("s2", { status: "running" })];
    store.settle(stale);
    const ended = store.getSnapshot();
    expect(cardsOf({ chats: stale, glances: ended }).map((card) => card.key)).toEqual([
      "chat:s1",
      "chat:s2",
    ]);
    // Then it turns into how the Run ended, in place, and the glance is let go.
    const caughtUp = [chat("s1", { unread: true }), chat("s2", { status: "running" })];
    expect(cardsOf({ chats: caughtUp, glances: ended }).map((card) => card.tone)).toEqual([
      "working",
      "done",
    ]);
    store.settle(caughtUp);
    expect(store.getSnapshot().map((entry) => entry.sessionId)).toEqual(["s2"]);
    expect(actions).toEqual(["shown", "shown", "withdrawn"]);
  });
});

describe("miniChatWithActivity", () => {
  const change = (
    before: Partial<ChatSummary>,
    status: ChatSummary["status"],
    pendingRequestCount = 0,
  ) => {
    const { unread, unreadFromSideChat } = miniChatWithActivity(chat("a", before), {
      sessionId: "a",
      status,
      pendingRequestCount,
      attention: null,
    });
    return { unread, unreadFromSideChat };
  };
  const news = { unread: true, unreadFromSideChat: false };
  const seen = { unread: false, unreadFromSideChat: false };

  it("is news when a chat starts asking for the person or its work ends", () => {
    expect(change({ status: "running" }, "waiting", 1)).toEqual(news);
    expect(change({ status: "idle" }, "waiting")).toEqual(news);
    expect(change({ status: "running" }, "idle")).toEqual(news);
    expect(change({ status: "background" }, "failed")).toEqual(news);
  });

  it("is not news while it keeps asking, keeps working, or resumes after an answer", () => {
    expect(change({ status: "waiting", pendingRequestCount: 1 }, "waiting", 2)).toEqual(seen);
    expect(change({ status: "running" }, "background")).toEqual(seen);
    expect(change({ status: "waiting", pendingRequestCount: 1 }, "running")).toEqual(seen);
    expect(change({ status: "idle" }, "idle")).toEqual(seen);
  });

  it("tells a chat's own Run from the side chat its mark led to", () => {
    const lead = { unread: true, unreadFromSideChat: true };
    expect(change({ ...lead, status: "running" }, "idle")).toEqual(news);
    expect(change({ ...lead, status: "waiting" }, "idle")).toEqual(lead);
  });
});
