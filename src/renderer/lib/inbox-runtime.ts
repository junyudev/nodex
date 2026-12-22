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
  InboxDispatchInput,
  InboxEditInput,
  InboxEnsureNotesInput,
  InboxEnsureNotesResult,
  InboxArrangeFollowUpsInput,
  InboxRenameBatchInput,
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
  | "inbox:arrange-follow-ups"
  | "inbox:rename-batch"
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
const arrangeFollowUpsCommand = inboxCommand(
  "inbox.arrange-follow-ups",
  "inbox:arrange-follow-ups",
);
const renameBatchCommand = inboxCommand("inbox.rename-batch", "inbox:rename-batch");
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
export const arrangeInboxFollowUps = (input: InboxArrangeFollowUpsInput) =>
  invokeLocalCommitCommand(arrangeFollowUpsCommand, input);
export const renameInboxBatch = (input: InboxRenameBatchInput) =>
  invokeLocalCommitCommand(renameBatchCommand, input);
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
