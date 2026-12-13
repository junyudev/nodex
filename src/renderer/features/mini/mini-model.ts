import type { ChatSummary, InboxEntry } from "@nodex/mobile-protocol";
import { projectCodexMarkdownLabel } from "../../../shared/codex-markdown-text";
import type { MiniCoverage, MiniTurnRef } from "../../../shared/mini";
import type { ReadbackEvent } from "../../../shared/readback";
import type { InboxDraft } from "../inbox/inbox-capture-state";

/**
 * What Mini shows, derived from the same companion reads the phone uses. A card is one chat, or one
 * Page Turn, that is the person's concern right now: it asks for them, it failed or it finished,
 * and they have not seen that yet; or it is worth a glance for a moment, as a Readback. Work
 * under way is not news: those chats wait in a list the person opens. Mini never repeats a chat in
 * front of the person, so a chat seen on this desktop has no card.
 */
export type MiniCardTone = "attention" | "failed" | "starting" | "done" | "working";

interface CardIdentity {
  /** Which chat, Turn or start the card is; stable while it changes. */
  readonly key: string;
  /** How it stands; a dismissed card returns once this changes. */
  readonly version: string;
}

export type MiniCard =
  | (CardIdentity & {
      readonly kind: "chat";
      readonly sessionId: string;
      readonly tone: MiniCardTone;
      readonly title: string;
      readonly project: string | null;
      /** The ask when it needs the person; else its Readback, or what it said last. */
      readonly line: string | null;
      /** The Run its Readback belongs to, which Stop reaches; null without one. */
      readonly runId: string | null;
      readonly canSend: boolean;
      readonly activityAt: number;
    })
  | (CardIdentity & {
      /** A chat at work with nothing to glance at now: listed only when the person opens the list. */
      readonly kind: "working";
      readonly sessionId: string;
      readonly tone: "working";
      readonly title: string;
      readonly project: string | null;
      readonly canSend: boolean;
      readonly activityAt: number;
    })
  | (CardIdentity & {
      readonly kind: "turn";
      readonly entryId: string;
      readonly pageId: string;
      readonly episode: string;
      readonly reason: MiniTurnReason;
      readonly tone: MiniCardTone;
      readonly title: string;
      readonly project: string | null;
      readonly line: string | null;
      readonly options: readonly string[];
      readonly canReply: boolean;
      readonly sessionId: string | null;
      readonly activityAt: number;
    })
  | (CardIdentity & {
      /** A chat Mini is starting, or could not start, before the chat list has it. */
      readonly kind: "starting";
      readonly sessionId: string;
      readonly tone: "starting" | "failed";
      readonly title: string;
      readonly project: string | null;
      readonly line: string | null;
      readonly activityAt: number;
    });

/** The Page Turns that are the person's move; the quieter ones stay in the Inbox. */
export type MiniTurnReason = "question" | "approval" | "review" | "reply" | "blocked" | "failed";
const TURN_REASONS = new Set<string>([
  "question",
  "approval",
  "review",
  "reply",
  "blocked",
  "failed",
]);

type TurnEntry = Extract<InboxEntry, { rowKind: "turn" }>;

/** The Page Turns Mini shows, with why each is the person's move. */
function* miniTurns(inbox: readonly InboxEntry[]): Generator<[TurnEntry, MiniTurnReason]> {
  for (const entry of inbox)
    if (entry.rowKind === "turn" && entry.turn.reason && TURN_REASONS.has(entry.turn.reason))
      yield [entry, entry.turn.reason as MiniTurnReason];
}

/**
 * A chat the person asked Mini to start, kept until the chat list settles it. Its identities are
 * chosen once, so sending it again, after a failure or a reload, replays the same chat; its draft
 * is what goes back to the composer if the person takes it back.
 */
export interface MiniStart {
  readonly sessionId: string;
  readonly launchId: string;
  readonly messageId: string;
  readonly projectId: string | null;
  readonly project: string | null;
  /** Whether the chat works in a new worktree of its Project rather than the checkout. */
  readonly worktree: boolean;
  /** The message, with what the person chose to run it on, which is the chat's Agent. */
  readonly draft: InboxDraft;
  readonly startedAt: number;
  /** `sending` until the Host answers, then `sent`, or `failed` with why. */
  readonly status: "sending" | "sent" | "failed";
  readonly sentAt: number | null;
  readonly error: string | null;
}

/** A card the person dismissed, as it stood then. */
export interface MiniDismissal {
  readonly key: string;
  readonly version: string;
}

/**
 * A working chat worth a glance: its Run's Readback, the opening statement the person's message
 * drew, or a chat Mini just started until it says one. Its card leads the stack for as long as its
 * clock gives it, then leaves, since work under way is not news.
 */
export interface MiniGlance {
  /** The Readback's, or `start:<sessionId>` for a start that has not spoken yet. */
  readonly id: string;
  readonly sessionId: string;
  /** The Run the statement belongs to; Stop reaches only it. */
  readonly runId: string | null;
  /** The agent's own Markdown; null until a start speaks. */
  readonly text: string | null;
  /** Main took it back as its Run ended; it stays only until the chat list shows the ending. */
  readonly ended: boolean;
}

/** The glance a start holds from the moment the Host has its chat until the chat speaks. */
export const miniStartGlance = (sessionId: string): MiniGlance => ({
  id: `start:${sessionId}`,
  sessionId,
  runId: null,
  text: null,
  ended: false,
});

/**
 * Applies what Main says about a Readback on Mini. A chat's newer Readback replaces its glance. One
 * Main takes back as its Run ended stays until the chat list catches up, so its card turns into how
 * the Run ended rather than leaving for a moment; any other leaves at once.
 */
export function miniApplyReadback(
  glances: readonly MiniGlance[],
  event: ReadbackEvent,
): readonly MiniGlance[] {
  if (event.type === "show") {
    const { id, sessionId, runId, text } = event.readback;
    return [
      ...glances.filter((glance) => glance.sessionId !== sessionId),
      { id, sessionId, runId, text, ended: false },
    ];
  }
  if (event.reason === "ended")
    return glances.map((glance) => (glance.id === event.id ? { ...glance, ended: true } : glance));
  return glances.filter((glance) => glance.id !== event.id);
}

/** Lets go of glances whose Run the chat list shows has ended. */
export function miniGlancesHeld(
  glances: readonly MiniGlance[],
  chats: readonly ChatSummary[],
): readonly MiniGlance[] {
  const kept = glances.filter((glance) => {
    if (!glance.ended) return true;
    const chat = chats.find((candidate) => candidate.sessionId === glance.sessionId);
    return chat !== undefined && chatTone(chat) === "working";
  });
  return kept.length === glances.length ? glances : kept;
}

const TONE_ORDER: Readonly<Record<MiniCardTone, number>> = {
  attention: 0,
  failed: 1,
  starting: 2,
  done: 3,
  working: 4,
};

const WORKING = new Set<ChatSummary["status"]>(["running", "background"]);

const waitingOf = (chat: Pick<ChatSummary, "status" | "pendingRequestCount">): boolean =>
  chat.status === "waiting" || chat.pendingRequestCount > 0;

/**
 * What a chat asked or how it ended is news until the person has seen it, by the unread state the
 * chat list, the app badge and system notifications share; work under way is listed however often
 * they have looked.
 */
function chatTone(chat: ChatSummary): MiniCardTone | null {
  const waiting = waitingOf(chat);
  if (!waiting && WORKING.has(chat.status)) return "working";
  if (!chat.unread) return null;
  if (waiting) return "attention";
  return chat.status === "failed" ? "failed" : "done";
}

/**
 * Whether a live status change is news the Host has just marked unread: the chat asked for the
 * person, or its Run ended. A row patched from it is unread until the next read says otherwise,
 * so its card turns at once instead of leaving for a moment.
 */
export function miniActivityIsNews(
  before: Pick<ChatSummary, "status" | "pendingRequestCount">,
  after: Pick<ChatSummary, "status" | "pendingRequestCount">,
): boolean {
  if (waitingOf(after)) return !waitingOf(before);
  return WORKING.has(before.status) && !WORKING.has(after.status);
}

function turnTone(reason: MiniTurnReason): MiniCardTone {
  return reason === "failed" || reason === "blocked" ? "failed" : "attention";
}

const progressOf = (chat: ChatSummary): string | null => chat.progress?.trim() || null;

/**
 * A start the chat list has settled: its chat is listed and no longer working, or a read since it
 * was sent does not have it (archived, or past the list's end).
 */
export function miniStartSettled(
  start: MiniStart,
  chats: readonly ChatSummary[],
  chatsReadAt: number,
): boolean {
  if (start.status !== "sent") return false;
  const chat = chats.find((candidate) => candidate.sessionId === start.sessionId);
  if (!chat) return start.sentAt !== null && chatsReadAt > start.sentAt;
  return chatTone(chat) !== "working";
}

/** What Mini has to show: its cards, and the chats at work its list adds when opened. */
export interface MiniActivity {
  readonly cards: readonly MiniCard[];
  readonly working: readonly Extract<MiniCard, { kind: "working" }>[];
}

/**
 * Cards in the order Mini stacks them. What is worth a glance leads, for the moment it is: a chat
 * the person is starting from Mini, and a working chat's Readback; then what needs them, what
 * failed and what finished unseen, newest first within each. A chat at work with nothing to glance
 * at has no card; it waits in the list. A Page Turn about a chat stands in for that chat's own
 * card, since the Turn carries the decision. A chat in front of the person, and a Turn about it,
 * step aside while it is.
 */
export function miniCards(input: {
  readonly chats: readonly ChatSummary[];
  /** When the chat list was last read, so a start it no longer has can be let go. */
  readonly chatsReadAt: number;
  readonly inbox: readonly InboxEntry[];
  readonly starts: readonly MiniStart[];
  readonly glances: readonly MiniGlance[];
  readonly dismissed: readonly MiniDismissal[];
  /** Chat session ids in front of the person on this desktop now. */
  readonly seen: ReadonlySet<string>;
  /** Names a Project the Inbox refers to by id. */
  readonly projectName: (projectId: string) => string | null;
}): MiniActivity {
  const cards: MiniCard[] = [];
  const working: Extract<MiniCard, { kind: "working" }>[] = [];
  const glances = new Map(input.glances.map((glance) => [glance.sessionId, glance]));
  const leading = new Set<string>();
  const turnSessions = new Set<string>();
  for (const [entry, turnReason] of miniTurns(input.inbox)) {
    if (entry.turn.chatSessionId) turnSessions.add(entry.turn.chatSessionId);
    cards.push({
      kind: "turn",
      key: `turn:${entry.pageId}:${entry.turn.episode}`,
      version: `${turnReason}:${entry.turn.since}`,
      entryId: entry.id,
      pageId: entry.pageId,
      episode: entry.turn.episode,
      reason: turnReason,
      tone: turnTone(turnReason),
      title: entry.title,
      project: entry.scope.kind === "project" ? input.projectName(entry.scope.projectId) : null,
      line: entry.turn.deliveryError ?? firstLine(entry.body),
      options: entry.turn.options,
      canReply: entry.turn.replyCapability.kind === "available",
      sessionId: entry.turn.chatSessionId,
      activityAt: Date.parse(entry.turn.since) || 0,
    });
  }
  const carded = new Set<string>();
  for (const chat of input.chats) {
    if (chat.archived || turnSessions.has(chat.sessionId)) continue;
    const tone = chatTone(chat);
    if (!tone) continue;
    // A start and the chat it becomes are one card, as are a glance and how its Run ends.
    const key = `chat:${chat.sessionId}`;
    carded.add(chat.sessionId);
    const glance = tone === "working" ? glances.get(chat.sessionId) : undefined;
    if (tone === "working" && !glance) {
      working.push({
        kind: "working",
        key,
        version: tone,
        sessionId: chat.sessionId,
        tone,
        title: chat.title,
        project: chat.projectName,
        canSend: chat.canSend,
        activityAt: chat.activityAt ?? 0,
      });
      continue;
    }
    if (glance) leading.add(key);
    cards.push({
      kind: "chat",
      key,
      // A glance is new with each statement; anything else is new when the chat's activity is.
      version: glance ? `glance:${glance.id}` : `${tone}:${chat.activityAt ?? 0}`,
      sessionId: chat.sessionId,
      tone,
      title: chat.title,
      project: chat.projectName,
      line: glance
        ? glance.text
          ? projectCodexMarkdownLabel(glance.text)
          : null
        : tone === "attention"
          ? (chat.attention ?? progressOf(chat))
          : progressOf(chat),
      runId: glance?.runId ?? null,
      canSend: chat.canSend,
      activityAt: chat.activityAt ?? 0,
    });
  }
  for (const start of input.starts) {
    if (carded.has(start.sessionId) || turnSessions.has(start.sessionId)) continue;
    if (miniStartSettled(start, input.chats, input.chatsReadAt)) continue;
    const key = `starting:${start.sessionId}`;
    leading.add(key);
    cards.push({
      kind: "starting",
      key,
      version: start.status,
      sessionId: start.sessionId,
      tone: start.status === "failed" ? "failed" : "starting",
      title: miniStartTitle(start.draft),
      project: start.project,
      line: start.error,
      activityAt: start.startedAt,
    });
  }
  const dismissed = new Map(input.dismissed.map((entry) => [entry.key, entry.version]));
  const unseen = (card: MiniCard) => !(card.sessionId !== null && input.seen.has(card.sessionId));
  return {
    cards: cards
      .filter((card) => dismissed.get(card.key) !== card.version && unseen(card))
      .sort(
        (left, right) =>
          Number(leading.has(right.key)) - Number(leading.has(left.key)) ||
          TONE_ORDER[left.tone] - TONE_ORDER[right.tone] ||
          right.activityAt - left.activityAt,
      ),
    working: working.filter(unseen).sort((left, right) => right.activityAt - left.activityAt),
  };
}

function firstLine(text: string): string | null {
  const line = text.trim().split(/\r?\n/u)[0]?.trim();
  return line ? line : null;
}

/** The dock's count: what is waiting on the person, never what is merely running. */
export const miniAttentionCount = (cards: readonly MiniCard[]): number =>
  cards.filter((card) => card.tone === "attention" || card.tone === "failed").length;

/** A chat started from Mini is named by its first line until it has a title of its own. */
export function miniStartTitle(draft: InboxDraft): string {
  const line = draft.text.trim().split(/\r?\n/u)[0]?.trim() || draft.title.trim();
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

/**
 * What Mini tells Main. Mini shows a chat's news and Readbacks itself, so while it rests it stands
 * in for the system notifications of every chat it lists and every Page Turn it would show, also
 * one whose card steps aside for now: its next news brings the card back. A Mini that rests
 * `When active` stays on screen while it has a card or a passing notice to show, or while the
 * person has its list open; work under way alone never keeps it there.
 */
export function miniCoverage(input: {
  readonly chats: readonly ChatSummary[];
  readonly inbox: readonly InboxEntry[];
  readonly cards: readonly MiniCard[];
  readonly notice: boolean;
  /** The person has the list open, with chats at work in it. */
  readonly listing: boolean;
}): MiniCoverage {
  const chats = new Set(input.chats.flatMap((chat) => (chat.archived ? [] : [chat.sessionId])));
  for (const card of input.cards) if (card.kind === "starting") chats.add(card.sessionId);
  const turns = Array.from(miniTurns(input.inbox), ([entry]): MiniTurnRef => ({
    pageId: entry.pageId,
    episode: entry.turn.episode,
  }));
  return {
    chats: [...chats],
    turns,
    showing: input.cards.length > 0 || input.notice || input.listing,
  };
}

/** How your chats stand, as the dock's Nodex mark shows it. */
export type MiniStatus = "idle" | "working" | "attention" | "failed";

/** What needs the person, else what failed, else work under way, else nothing to say. */
export function miniStatus({ cards, working }: MiniActivity): MiniStatus {
  if (cards.some((card) => card.tone === "attention")) return "attention";
  if (cards.some((card) => card.tone === "failed")) return "failed";
  if (
    working.length > 0 ||
    cards.some((card) => card.tone === "working" || card.tone === "starting")
  )
    return "working";
  return "idle";
}
