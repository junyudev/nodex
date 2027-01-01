import type { ChatActivity, ChatSummary, InboxEntry } from "@nodex/mobile-protocol";
import { chatAsks, chatHasNews } from "@nodex/mobile-protocol/chat-news";
import { isSettleableTurnReason } from "../../../shared/inbox";
import { projectCodexMarkdownLabel } from "../../../shared/codex-markdown-text";
import type { MiniCoverage, MiniTurnRef } from "../../../shared/mini";
import type { InboxDraft } from "../inbox/inbox-capture-state";
import type { MiniGlance } from "./mini-glances";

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
      /** While it is worth a glance: which one, and the Run that spoke, which Stop reaches. */
      readonly glance: Pick<MiniGlance, "id" | "runId"> | null;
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

export type MiniReminder = Extract<MiniCard, { kind: "chat" | "turn" }>;

export function isMiniReminder(card: MiniCard): card is MiniReminder {
  return card.kind === "turn" || (card.kind === "chat" && !card.glance);
}

/** A Turn must still have the chat that will be reopened on Undo. */
export function canSettleMiniCard(card: MiniCard): card is MiniReminder & { sessionId: string } {
  if (card.kind === "turn") return card.sessionId !== null && isSettleableTurnReason(card.reason);
  return card.kind === "chat" && (card.tone === "done" || card.tone === "failed");
}

/** A card as it stood when hidden or seen. Only hidden reminders can be recalled from the dock. */
export interface MiniDismissal extends CardIdentity {
  readonly hidden?: boolean;
}

const TONE_ORDER: Readonly<Record<MiniCardTone, number>> = {
  attention: 0,
  failed: 1,
  starting: 2,
  done: 3,
  working: 4,
};

const WORKING = new Set<ChatSummary["status"]>(["running", "background"]);

/** Work under way, as opposed to a chat that asks for the person or has stopped. */
export const miniChatWorking = (chat: Pick<ChatSummary, "status" | "pendingRequestCount">) =>
  !chatAsks(chat) && WORKING.has(chat.status);

/**
 * What a chat asked or how it ended is news until the person has seen it, by the unread state the
 * chat list, the app badge and system notifications share; work under way is listed however often
 * they have looked. A card tells the chat's own reply, so a side chat's reply is not its news.
 */
function chatTone(chat: ChatSummary): MiniCardTone | null {
  if (miniChatWorking(chat)) return "working";
  if (!chatHasNews(chat)) return null;
  if (chatAsks(chat)) return "attention";
  return chat.status === "failed" ? "failed" : "done";
}

/**
 * A chat's row with a live status change. News the Host has just marked unread, that the chat asks
 * for the person or that its own Run ended, makes the row unread until the next read says
 * otherwise, so its card turns at once instead of leaving for a moment.
 */
export function miniChatWithActivity(chat: ChatSummary, activity: ChatActivity): ChatSummary {
  const asked = chatAsks(activity) && !chatAsks(chat);
  const ended = !chatAsks(activity) && WORKING.has(chat.status) && !WORKING.has(activity.status);
  return {
    ...chat,
    ...activity,
    unread: chat.unread || asked || ended,
    unreadFromSideChat: chat.unreadFromSideChat && !ended,
  };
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
  readonly hidden: readonly MiniReminder[];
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
  const snoozed = new Set(input.chats.filter((chat) => chat.snoozed).map((chat) => chat.sessionId));
  for (const [entry, turnReason] of miniTurns(input.inbox)) {
    if (entry.turn.chatSessionId) turnSessions.add(entry.turn.chatSessionId);
    if (entry.snooze || (entry.turn.chatSessionId && snoozed.has(entry.turn.chatSessionId)))
      continue;
    cards.push({
      kind: "turn",
      ...turnIdentity(entry, turnReason),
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
    if (chat.archived || chat.snoozed || chat.settledAt != null || turnSessions.has(chat.sessionId))
      continue;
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
    // Autonomous Runs can finish again without changing the conversation's activity time.
    const attentionAt = chat.attentionAt ?? chat.activityAt ?? 0;
    cards.push({
      kind: "chat",
      key,
      version: glance ? `glance:${glance.id}` : `${tone}:${attentionAt}`,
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
      glance: glance ? { id: glance.id, runId: glance.runId } : null,
      canSend: chat.canSend,
      activityAt: attentionAt,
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
  const dismissed = new Map(input.dismissed.map((entry) => [entry.key, entry]));
  const unseen = (card: MiniCard) => !(card.sessionId !== null && input.seen.has(card.sessionId));
  const hidden: MiniReminder[] = [];
  const visible = cards.filter((card) => {
    if (!unseen(card)) return false;
    const kept = dismissed.get(card.key);
    if (kept?.version !== card.version) return true;
    if (kept.hidden && isMiniReminder(card)) hidden.push(card);
    return false;
  });
  return {
    hidden,
    cards: visible.sort(
      (left, right) =>
        Number(leading.has(right.key)) - Number(leading.has(left.key)) ||
        TONE_ORDER[left.tone] - TONE_ORDER[right.tone] ||
        right.activityAt - left.activityAt,
    ),
    working: working.filter(unseen).sort((left, right) => right.activityAt - left.activityAt),
  };
}

/** Which Turn episode a card is, and how it stands: a dismissal holds until the Turn moves on. */
const turnIdentity = (entry: TurnEntry, reason: MiniTurnReason): MiniDismissal => ({
  key: `turn:${entry.pageId}:${entry.turn.episode}`,
  version: `${reason}:${entry.turn.since}`,
});

/**
 * The Page Turns the person is seeing now, as they stand: those whose chat is in front of them. A
 * Turn seen is no longer news, as a chat seen is not; its card stays away until the Turn moves on,
 * while the Turn itself stays their move in the Inbox.
 */
export function miniSeenTurns(
  inbox: readonly InboxEntry[],
  seen: ReadonlySet<string>,
): MiniDismissal[] {
  return Array.from(miniTurns(inbox)).flatMap(([entry, reason]) =>
    entry.turn.chatSessionId !== null && seen.has(entry.turn.chatSessionId)
      ? [turnIdentity(entry, reason)]
      : [],
  );
}

/** Remembers cards as they stand now, newest last and bounded; nothing new keeps the list as is. */
export function miniRememberDismissals(
  current: readonly MiniDismissal[],
  entries: readonly MiniDismissal[],
  limit: number,
): readonly MiniDismissal[] {
  const fresh = entries.filter(
    (entry) =>
      !current.some(
        (kept) =>
          kept.key === entry.key && kept.version === entry.version && kept.hidden === entry.hidden,
      ),
  );
  if (fresh.length === 0) return current;
  const replaced = new Set(fresh.map((entry) => entry.key));
  return [...current.filter((kept) => !replaced.has(kept.key)), ...fresh]
    .slice(-limit)
    .map(({ key, version, hidden }) => ({ key, version, hidden }));
}

function firstLine(text: string): string | null {
  const line = text.trim().split(/\r?\n/u)[0]?.trim();
  return line ? line : null;
}

/** A chat started from Mini is named by its first line until it has a title of its own. */
export function miniStartTitle(draft: InboxDraft): string {
  const line = draft.text.trim().split(/\r?\n/u)[0]?.trim() || draft.title.trim();
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

/**
 * What Mini tells Main. Mini shows a chat's news and Readbacks itself, so while it rests it stands
 * in for the system notifications of every chat it lists and every Page Turn it would show, also
 * one whose card steps aside for now: its next news brings the card back. A Mini that rests
 * `When active` stays on screen while it has a card, hidden count or passing notice, or while the
 * person has its list open; work under way alone never keeps it there.
 */
export function miniCoverage(input: {
  readonly chats: readonly ChatSummary[];
  readonly inbox: readonly InboxEntry[];
  readonly cards: readonly MiniCard[];
  readonly notice: boolean;
  /** The person has the list open, with chats at work in it. */
  readonly listing: boolean;
  readonly hasHidden: boolean;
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
    showing: input.cards.length > 0 || input.notice || input.listing || input.hasHidden,
  };
}

/** How your chats stand, as the dock's Nodex mark shows it. */
export type MiniStatus = "idle" | "working" | "attention" | "failed";

/** What needs the person, else what failed, else work under way, else nothing to say. */
export function miniStatus({ cards, working }: MiniActivity): MiniStatus {
  if (cards.some((card) => card.tone === "attention" || card.tone === "done")) return "attention";
  if (cards.some((card) => card.tone === "failed")) return "failed";
  if (
    working.length > 0 ||
    cards.some((card) => card.tone === "working" || card.tone === "starting")
  )
    return "working";
  return "idle";
}
