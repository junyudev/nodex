import { findContent } from "./find";
import type { FindRequest } from "../../shared/find";
import type { ActivityWindowInput, RetryProblemInput } from "../../shared/inbox";
import type {
  InboxConfirmInput,
  InboxDecideTurnInput,
  InboxDecideTurnResult,
  InboxTidyInput,
  InboxTidyResult,
  InboxConfirmationDraft,
  InboxSuggestionRequestInput,
  InboxSuggestionStopInput,
  InboxUndoInput,
  InboxChatTargetsInput,
  InboxDispatchInput,
  InboxEditInput,
  InboxEnsureNotesInput,
  InboxEnsureNotesResult,
  InboxPageIdsInput,
  InboxProposalInput,
  InboxSendInput,
  InboxSetImportantInput,
  InboxSetKindInput,
  InboxSetSnoozeInput,
  InboxSummaryInput,
  InboxStreamInput,
  SessionFollowUpsInput,
  UpdateInboxSettingsInput,
} from "../../shared/inbox";
import {
  defineRendererCommand,
  defineLocalCommitRendererCommand,
  invokeLocalCommitCommand,
  invokePlainCommand,
  invokeRendererQuery,
} from "./renderer-command";

export type { InboxDispatchAction, InboxItem, InboxSummary } from "../../shared/inbox";

const inboxCommand = <const Key extends string, const Channel extends InboxCommandChannel>(
  key: Key,
  channel: Channel,
) =>
  defineLocalCommitRendererCommand({
    key,
    channel,
    authority: "core",
    owner: "Inbox",
    protocol: { kind: "receipt_fenced_projection", presentation: "pending" },
  });

type InboxCommandChannel =
  | "inbox:send"
  | "inbox:edit"
  | "inbox:confirm"
  | "inbox:dispatch"
  | "inbox:ensure-notes"
  | "inbox:keep"
  | "inbox:snooze"
  | "inbox:wake"
  | "inbox:delete"
  | "inbox:mark-done"
  | "inbox:return"
  | "inbox:set-kind"
  | "inbox:set-important"
  | "inbox:request-tidy"
  | "inbox:decide-turn"
  | "inbox:request-suggestion"
  | "inbox:stop-suggestion"
  | "inbox:retry-dispatch"
  | "inbox:retry-problem"
  | "inbox:undo";

const sendCommand = inboxCommand("inbox.send", "inbox:send");
const editCommand = inboxCommand("inbox.edit", "inbox:edit");
const confirmCommand = inboxCommand("inbox.confirm", "inbox:confirm");
const dispatchCommand = inboxCommand("inbox.dispatch", "inbox:dispatch");
const ensureNotesCommand = inboxCommand("inbox.ensure-notes", "inbox:ensure-notes");
const snoozeCommand = inboxCommand("inbox.snooze", "inbox:snooze");
const wakeCommand = inboxCommand("inbox.wake", "inbox:wake");
const keepCommand = inboxCommand("inbox.keep", "inbox:keep");
const deleteCommand = inboxCommand("inbox.delete", "inbox:delete");
const markDoneCommand = inboxCommand("inbox.mark-done", "inbox:mark-done");
const returnMessagesCommand = inboxCommand("inbox.return", "inbox:return");
const setKindCommand = inboxCommand("inbox.set-kind", "inbox:set-kind");
const setImportantCommand = inboxCommand("inbox.set-important", "inbox:set-important");
const requestTidyCommand = inboxCommand("inbox.request-tidy", "inbox:request-tidy");
const decideTurnCommand = inboxCommand("inbox.decide-turn", "inbox:decide-turn");
const requestSuggestionCommand = inboxCommand(
  "inbox.request-suggestion",
  "inbox:request-suggestion",
);
const stopSuggestionCommand = inboxCommand("inbox.stop-suggestion", "inbox:stop-suggestion");
const retryDispatchCommand = inboxCommand("inbox.retry-dispatch", "inbox:retry-dispatch");

const undoCommand = inboxCommand("inbox.undo", "inbox:undo");

const settingsCommand = defineRendererCommand({
  key: "settings.inbox.update",
  channel: "settings:inbox:update",
  authority: "main",
  owner: "Settings",
  protocol: { kind: "pending_operation" },
});

export const readInboxSummary = (input: InboxSummaryInput) =>
  invokeRendererQuery("inbox:summary", input);
export async function ensureInboxNotes(
  input: InboxEnsureNotesInput,
): Promise<InboxEnsureNotesResult> {
  const { value } = await invokeLocalCommitCommand(ensureNotesCommand, input);
  return value;
}
export const readInboxCounts = () => invokeRendererQuery("inbox:counts");
export const readInboxWindow = (input: InboxStreamInput) =>
  invokeRendererQuery("inbox:window", input);
export const readSessionFollowUps = (input: SessionFollowUpsInput) =>
  invokeRendererQuery("inbox:session-follow-ups", input);
export const readInboxSnoozeWindow = (input: Omit<InboxStreamInput, "filter">) =>
  readInboxWindow({ ...input, filter: "snoozed" });
export const sendInboxMessage = (input: InboxSendInput) =>
  invokeLocalCommitCommand(sendCommand, input);
export const editInboxMessage = (input: InboxEditInput) =>
  invokeLocalCommitCommand(editCommand, input);
export const confirmInboxDispatch = (input: InboxConfirmInput) =>
  invokeLocalCommitCommand(confirmCommand, input);
export const dispatchInboxEntries = (input: InboxDispatchInput) =>
  invokeLocalCommitCommand(dispatchCommand, input);
export const keepInboxEntries = (input: InboxPageIdsInput) =>
  invokeLocalCommitCommand(keepCommand, input);
export const setInboxSnooze = (input: InboxSetSnoozeInput) =>
  invokeLocalCommitCommand(snoozeCommand, input);
export const wakeInboxEntries = (input: InboxPageIdsInput) =>
  invokeLocalCommitCommand(wakeCommand, input);
export const deleteInboxMessages = (input: InboxPageIdsInput) =>
  invokeLocalCommitCommand(deleteCommand, input);
export const markInboxMessagesDone = (input: InboxPageIdsInput) =>
  invokeLocalCommitCommand(markDoneCommand, input);
export const returnInboxMessages = (input: InboxPageIdsInput) =>
  invokeLocalCommitCommand(returnMessagesCommand, input);
export const setInboxEntryKind = (input: InboxSetKindInput) =>
  invokeLocalCommitCommand(setKindCommand, input);
export const setInboxEntryImportant = (input: InboxSetImportantInput) =>
  invokeLocalCommitCommand(setImportantCommand, input);
export async function requestInboxTidy(input: InboxTidyInput): Promise<InboxTidyResult> {
  const { value } = await invokeLocalCommitCommand(requestTidyCommand, input);
  return value;
}
/** Decides an Inbox Turn, answering with Core's commit as well as the decision's result. */
export const commitInboxTurnDecision = (input: InboxDecideTurnInput) =>
  invokeLocalCommitCommand(decideTurnCommand, input);
export async function decideInboxTurn(input: InboxDecideTurnInput): Promise<InboxDecideTurnResult> {
  const { value } = await commitInboxTurnDecision(input);
  return value;
}
export const requestInboxSuggestion = (input: InboxSuggestionRequestInput) =>
  invokeLocalCommitCommand(requestSuggestionCommand, input);
export const stopInboxSuggestion = (input: InboxSuggestionStopInput) =>
  invokeLocalCommitCommand(stopSuggestionCommand, input);
export const retryInboxDispatch = (input: InboxProposalInput) =>
  invokeLocalCommitCommand(retryDispatchCommand, input);
export const readInboxSettings = () => invokeRendererQuery("settings:inbox:get");
export const updateInboxSettings = (input: UpdateInboxSettingsInput) =>
  invokePlainCommand(settingsCommand, input);

export const prepareInboxConfirmation = (input: InboxConfirmationDraft) =>
  invokeRendererQuery("inbox:prepare-confirmation", input);
export const undoInboxDecision = (input: InboxUndoInput) =>
  invokeLocalCommitCommand(undoCommand, input);

/** One window of started chats that chat search finds in `place`. */
async function searchStartedChats(
  query: string,
  place: FindRequest["place"],
  limit: number,
  cursor: string | undefined,
) {
  const result = await findContent({
    query,
    kinds: ["chat"],
    place,
    limit,
    cursor,
    startedChatsOnly: true,
  });
  if (
    result.coverage.some(
      (source) => source.source === "chat_catalog" && source.state === "unavailable",
    )
  )
    throw new Error("Chat search is unavailable");
  const items = result.hits.flatMap((hit): import("../../shared/inbox").InboxChat[] => {
    if (hit.kind !== "chat" || hit.archived) return [];
    const { chat } = hit.chatMatch;
    return [
      {
        sessionId: chat.sessionId,
        projectId: chat.projectId,
        projectName: chat.projectName,
        displayTitle: chat.title,
        threadId: chat.threadId,
        archived: hit.archived,
        unread: chat.unread,
        executionRef: null,
        status: null,
      },
    ];
  });
  return { items, nextCursor: result.nextCursor };
}

const OWN_CHATS = "own:";
const OTHER_CHATS = "other:";

/** Fills `room` with chats outside the Project, reading past the Project's own as needed. */
async function chatsOutside(
  projectId: string,
  query: string,
  room: number,
  cursor: string | undefined,
): Promise<Awaited<ReturnType<typeof searchStartedChats>>> {
  const page = await searchStartedChats(query, { kind: "everywhere" }, room, cursor);
  const items = page.items.filter((chat) => chat.projectId !== projectId);
  if (!page.nextCursor || items.length >= room) return { items, nextCursor: page.nextCursor };
  const more = await chatsOutside(projectId, query, room - items.length, page.nextCursor);
  return { items: [...items, ...more.items], nextCursor: more.nextCursor };
}

/**
 * Every started chat can take an Inbox message. A Project's Inbox lists that Project's chats
 * first and then everyone else's, each in search order; the cursor names the run it continues,
 * and a page that finishes the Project's chats fills up with the others.
 */
export async function readInboxChatTargets(input: InboxChatTargetsInput) {
  const limit = input.first ?? 50;
  const after = input.after ?? undefined;
  if (input.scope.kind !== "project")
    return searchStartedChats(input.query, { kind: "everywhere" }, limit, after);
  const projectId = input.scope.projectId;
  const othersAfter = after?.startsWith(OTHER_CHATS) ? after.slice(OTHER_CHATS.length) : null;
  const own =
    othersAfter === null
      ? await searchStartedChats(input.query, input.scope, limit, after?.slice(OWN_CHATS.length))
      : { items: [], nextCursor: null };
  if (own.nextCursor) return { items: own.items, nextCursor: OWN_CHATS + own.nextCursor };
  const room = limit - own.items.length;
  if (room <= 0) return { items: own.items, nextCursor: OTHER_CHATS };
  const others = await chatsOutside(projectId, input.query, room, othersAfter || undefined);
  return {
    items: [...own.items, ...others.items],
    nextCursor: others.nextCursor ? OTHER_CHATS + others.nextCursor : null,
  };
}

export const readInboxEntry = (pageId: string) => invokeRendererQuery("inbox:entry", pageId);

export const readInboxReplyDestination = (pageId: string, body: string) =>
  invokeRendererQuery("inbox:reply-destination", pageId, body);

const retryProblemCommand = inboxCommand("inbox.retry-problem", "inbox:retry-problem");
export const retryInboxProblem = (input: RetryProblemInput) =>
  invokeLocalCommitCommand(retryProblemCommand, input);
export const readInboxActivity = (input: ActivityWindowInput) =>
  invokeRendererQuery("inbox:activity", input);

export const readInboxSkillAvailability = (
  input: import("../../shared/inbox").InboxSkillAvailabilityInput,
) => invokeRendererQuery("inbox:skill-availability", input);
