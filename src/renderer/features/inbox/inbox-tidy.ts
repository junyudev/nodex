import { snoozeEndsAt } from "../../../shared/chat-snooze";
import {
  isSettleableTurnReason,
  type InboxItem,
  type InboxProposal,
  type InboxTurnAdvice,
  type InboxTurnDecision,
} from "../../../shared/inbox";
import { defineMessages } from "@/lib/i18n";
import type { IntlShape, MessageDescriptor } from "@/lib/i18n";

/**
 * What confirming one row does, by the verb the selection bar counts it under. Messages count by
 * where their suggestion sends them; Turns by the move their advice takes.
 */
export type InboxMoveVerb =
  | "new_chat"
  | "send_to_chat"
  | "fork_chat"
  | "plan"
  | "run"
  | "reply"
  | "answer"
  | "accept"
  | "start"
  | "keep"
  | "save_to_notes"
  | "move"
  | "mark_done"
  | "settle"
  | "snooze";

/** The order the breakdown reads in: work that starts, then replies, then filing. */
const VERB_ORDER: readonly InboxMoveVerb[] = [
  "new_chat",
  "send_to_chat",
  "fork_chat",
  "plan",
  "run",
  "reply",
  "answer",
  "accept",
  "start",
  "keep",
  "save_to_notes",
  "move",
  "mark_done",
  "settle",
  "snooze",
];

/** A row Nodex has advised that one confirmation can carry out as the reader reviewed it. */
export type InboxConfirmableMove =
  | {
      readonly kind: "proposal";
      readonly item: InboxItem;
      readonly proposal: InboxProposal;
      readonly verb: InboxMoveVerb;
    }
  | {
      readonly kind: "turn";
      readonly item: InboxItem;
      readonly advice: InboxTurnAdvice;
      readonly episode: string;
      readonly decision: InboxTurnDecision;
      readonly verb: InboxMoveVerb;
    };

const proposalVerb = (proposal: InboxProposal): InboxMoveVerb => {
  switch (proposal.action.type) {
    case "new_chat":
    case "send_to_chat":
    case "fork_chat":
    case "plan":
    case "keep":
    case "save_to_notes":
    case "mark_done":
    case "snooze":
      return proposal.action.type;
    case "move_to_project":
      return "move";
    case "execute_decision":
      return "run";
  }
};

/** The Turn's own move that its advice names, as `decideInboxTurn` takes it. */
export const inboxTurnDecisionOf = (advice: InboxTurnAdvice): InboxTurnDecision | null => {
  const action = advice.action;
  if (!action) return null;
  switch (action.type) {
    case "reply":
      return { type: "reply", body: action.body };
    case "accept":
      return { type: "accept" };
    case "start":
      return { type: "start" };
    case "settle":
      return { type: "settle" };
    case "snooze":
      return { type: "snooze", until: action.snoozed_until };
  }
};

/** Advice is written for one episode; the row shows it only while that episode is current. */
export const inboxCurrentTurnAdvice = (item: InboxItem): InboxTurnAdvice | null => {
  const turn = item.turn;
  const advice = turn?.advice ?? null;
  return advice && advice.episode === turn?.turn.episode ? advice : null;
};

/** A row whose advice is still being written, or rewritten, has nothing settled to confirm. */
const advising = (item: InboxItem) =>
  item.suggestionState === "pending" || item.suggestionState === "waiting";

/**
 * What confirming this row would do, or null when it has nothing to confirm as it stands: no
 * advice, advice the person must act on themselves, advice outdated by an edit or still being
 * rewritten, or a time that has already passed. A grouped suggestion is one move, carried by the
 * newest message in its group.
 */
export function inboxConfirmableMove(item: InboxItem, nowMs: number): InboxConfirmableMove | null {
  if (advising(item)) return null;
  if (item.rowKind === "intake") {
    const proposal = item.proposal;
    if (!proposal || proposal.state !== "open" || proposal.outdated) return null;
    if (proposal.action.type === "snooze" && Date.parse(proposal.action.snoozedUntil) <= nowMs)
      return null;
    return { kind: "proposal", item, proposal, verb: proposalVerb(proposal) };
  }
  if (item.rowKind !== "turn" || !item.turn) return null;
  const advice = inboxCurrentTurnAdvice(item);
  const decision = advice ? inboxTurnDecisionOf(advice) : null;
  if (!advice || !decision) return null;
  const reason = item.turn.turn.reason;
  switch (decision.type) {
    case "reply":
      if (!item.turn.active_chat) return null;
      return {
        kind: "turn",
        item,
        advice,
        episode: item.turn.turn.episode,
        decision,
        verb: reason === "question" ? "answer" : "reply",
      };
    case "accept":
      if (reason !== "review" && reason !== "reply") return null;
      return {
        kind: "turn",
        item,
        advice,
        episode: item.turn.turn.episode,
        decision,
        verb: "accept",
      };
    case "start":
      if (reason !== "ready_to_start") return null;
      return {
        kind: "turn",
        item,
        advice,
        episode: item.turn.turn.episode,
        decision,
        verb: "start",
      };
    case "snooze":
      if (snoozeEndsAt(decision) <= nowMs) return null;
      return {
        kind: "turn",
        item,
        advice,
        episode: item.turn.turn.episode,
        decision,
        verb: "snooze",
      };
    case "settle":
      if (!isSettleableTurnReason(reason) || !item.turn.active_chat) return null;
      return {
        kind: "turn",
        item,
        advice,
        episode: item.turn.turn.episode,
        decision,
        verb: "settle",
      };
  }
}

/** Every move the given rows hold, once per grouped suggestion. */
export function inboxConfirmableMoves(
  items: readonly InboxItem[],
  nowMs: number,
): readonly InboxConfirmableMove[] {
  const proposals = new Set<string>();
  const moves: InboxConfirmableMove[] = [];
  for (const item of items) {
    const move = inboxConfirmableMove(item, nowMs);
    if (!move) continue;
    if (move.kind === "proposal") {
      if (proposals.has(move.proposal.proposalId)) continue;
      proposals.add(move.proposal.proposalId);
    }
    moves.push(move);
  }
  return moves;
}

/** How many of each move a confirmation makes, in reading order. */
export function inboxMoveBreakdown(
  moves: readonly InboxConfirmableMove[],
): readonly { readonly verb: InboxMoveVerb; readonly count: number }[] {
  const counts = new Map<InboxMoveVerb, number>();
  for (const move of moves) counts.set(move.verb, (counts.get(move.verb) ?? 0) + 1);
  return VERB_ORDER.flatMap((verb) => {
    const count = counts.get(verb);
    return count ? [{ verb, count }] : [];
  });
}

const MOVE_MESSAGES = defineMessages({
  new_chat: {
    id: "inbox.inboxTidy.moveNewChat",
    defaultMessage: "{count, plural, one {Start a chat} other {Start # chats}}",
  },
  send_to_chat: {
    id: "inbox.inboxTidy.moveSendToChat",
    defaultMessage: "{count, plural, one {Send to a chat} other {Send # to chats}}",
  },
  fork_chat: {
    id: "inbox.inboxTidy.moveForkChat",
    defaultMessage: "{count, plural, one {Fork a chat} other {Fork # chats}}",
  },
  plan: {
    id: "inbox.inboxTidy.movePlan",
    defaultMessage: "{count, plural, one {Start a plan} other {Start # plans}}",
  },
  run: {
    id: "inbox.inboxTidy.moveRun",
    defaultMessage: "{count, plural, one {Run an automation} other {Run # automations}}",
  },
  reply: {
    id: "inbox.inboxTidy.moveReply",
    defaultMessage: "{count, plural, one {Reply to a chat} other {Reply to # chats}}",
  },
  answer: {
    id: "inbox.inboxTidy.moveAnswer",
    defaultMessage: "{count, plural, one {Answer a question} other {Answer # questions}}",
  },
  accept: {
    id: "inbox.inboxTidy.moveAccept",
    defaultMessage: "{count, plural, one {Accept a review} other {Accept # reviews}}",
  },
  start: {
    id: "inbox.inboxTidy.moveStart",
    defaultMessage: "{count, plural, one {Start ready work} other {Start # ready cards}}",
  },
  keep: {
    id: "inbox.inboxTidy.moveKeep",
    defaultMessage: "{count, plural, one {Add one to Todo} other {Add # to Todo}}",
  },
  save_to_notes: {
    id: "inbox.inboxTidy.moveSaveToNotes",
    defaultMessage: "{count, plural, one {Save a note} other {Save # notes}}",
  },
  move: {
    id: "inbox.inboxTidy.moveFile",
    defaultMessage: "{count, plural, one {File one in a Project} other {File # in Projects}}",
  },
  mark_done: {
    id: "inbox.inboxTidy.moveMarkDone",
    defaultMessage: "{count, plural, one {Mark one done} other {Mark # done}}",
  },
  settle: {
    id: "inbox.inboxTidy.moveSettle",
    defaultMessage: "{count, plural, one {Settle a chat} other {Settle # chats}}",
  },
  snooze: {
    id: "inbox.inboxTidy.moveSnooze",
    defaultMessage: "{count, plural, one {Snooze one} other {Snooze #}}",
  },
});

/** One phrase per kind of move, such as `Start 2 chats · Reply to a chat · Mark 1 done`. */
export function describeInboxMoveBreakdown(
  moves: readonly InboxConfirmableMove[],
  intl: IntlShape,
): readonly string[] {
  return inboxMoveBreakdown(moves).map(({ verb, count }) => {
    const message: MessageDescriptor = MOVE_MESSAGES[verb];
    return intl.formatMessage(message, { count });
  });
}

/**
 * Rows Nodex could advise and has not: messages waiting with no suggestion, a failed one or one
 * outdated by an edit, and Turns with no advice for their current episode. Rows being advised,
 * approvals, Nodex's own posts, Automation runs and messages already on their way are not among them.
 */
export function inboxUnadvisedRows(items: readonly InboxItem[]): readonly InboxItem[] {
  return items.filter((item) => {
    if (advising(item)) return false;
    if (item.rowKind === "intake") {
      if (!item.waiting || item.automationDecision || item.source.kind === "nodex") return false;
      const proposal = item.proposal;
      return !proposal || (proposal.state === "open" && proposal.outdated);
    }
    if (item.rowKind !== "turn" || !item.turn) return false;
    const reason = item.turn.turn.reason;
    return reason != null && reason !== "approval" && inboxCurrentTurnAdvice(item) === null;
  });
}
