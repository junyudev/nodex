import { agentDefinition } from "./agents/registry";
import { defaultPurposeModel } from "./agent-purpose-model.ts";
import { legacyAgentInstanceId } from "./agents/legacy-identity";
import type { AgentSelection } from "./work-graph";
import type { TurnReason } from "./page-turn";
import { modelIsOn, spendsNodexCredit } from "./model-policy";
import type { CodexThreadActiveFlag, CodexThreadStatusType } from "./types";
import type { components } from "@nodex/core-protocol";
import type { AgentRuntimeLaunch } from "./agent-runtime-api";
import {
  applyAgentRuntimeOptionIntent,
  isAgentRuntimeEffortOption,
} from "./agent-runtime-provider";
import type { AgentRuntimeOperations } from "@nodex/agent-runtime/contracts";
import { inboxModelGuideEntry } from "./inbox-model-guide";

/** User-editable classification. It never authorizes work. */
export type InboxEntryKind = "note" | "todo" | "question";
/**
 * Where a message's advice stands. Only a send or a rewrite in the stream queues it as `waiting`
 * for automatic advice; `pending` has a suggestion running; `none` has no advice requested.
 */
export type InboxSuggestionState = "none" | "waiting" | "pending" | "settled" | "failed";
/** Automation proposals are written from the Automation’s frozen decision. */
export type InboxProposalOrigin = "agent" | "user" | "automation";
export type InboxProposalState =
  | "open"
  | "superseded"
  | "dismissed"
  | "dispatching"
  | "completed"
  | "failed";
/**
 * `inbox` holds what still needs the user; `follow_ups` what Agents noticed while they did other
 * work; `processed` the messages already handled, which the phone lists on request. The desktop
 * shows handled messages in Activity instead.
 */
export type InboxWindowFilter = "inbox" | "follow_ups" | "processed" | "snoozed";

/** Where a waiting row shows: among what the person asked for, or beside it. */
export type InboxPlace = components["schemas"]["InboxPlace"];

/**
 * Which Inbox owns a message's decision: the Library Inbox, for thoughts whose Project is not
 * known yet, or one Project's own Inbox. It is fixed when the message arrives.
 */
export type InboxScope =
  | { readonly kind: "library" }
  | { readonly kind: "all" }
  | { readonly kind: "project"; readonly projectId: string };

export const LIBRARY_INBOX: InboxScope = { kind: "all" };

export const projectInbox = (projectId: string): InboxScope => ({ kind: "project", projectId });

/** A stable identity for caches and keys. */
export const inboxScopeKey = (scope: InboxScope): string =>
  scope.kind === "project" ? `project:${scope.projectId}` : scope.kind;

export const inboxScopeProjectId = (scope: InboxScope): string | null =>
  scope.kind === "project" ? scope.projectId : null;

export const INBOX_ENTRY_KINDS = [
  "note",
  "todo",
  "question",
] as const satisfies readonly InboxEntryKind[];

/** The exact action a dispatch suggestion asks the user to authorize. */
export type InboxDispatchAction =
  | { readonly type: "plan"; readonly summary: string; readonly steps: readonly InboxPlanStep[] }
  | { readonly type: "keep" }
  /** Finishes a message that needs nothing more, such as a report already read. */
  | { readonly type: "mark_done" }
  | { readonly type: "save_to_notes"; readonly parentPageId: string | null }
  | { readonly type: "snooze"; readonly snoozedUntil: string }
  | {
      readonly type: "new_chat";
      readonly projectId: string | null;
      readonly prompt: string;
      /** This decision's choice. Null uses the messages' assigned Agent or the Inbox default. */
      readonly agent: InboxAgentChoice | null;
      /** Whether the chat runs in its Page's worktree; the Inbox's setting when unset. */
      readonly worktree?: boolean | null;
      readonly additions: readonly string[];
      readonly skills?: readonly InboxSuggestedSkill[];
    }
  | {
      readonly type: "send_to_chat";
      readonly sessionId: string;
      readonly prompt: string;
      readonly additions: readonly string[];
      readonly skills?: readonly InboxSuggestedSkill[];
    }
  | {
      readonly type: "fork_chat";
      readonly sessionId: string;
      /** Use a new managed worktree when Git is available if unset. */
      readonly newWorktree?: boolean | null;
      readonly prompt: string;
      readonly additions: readonly string[];
      readonly skills?: readonly InboxSuggestedSkill[];
    }
  | { readonly type: "move_to_project"; readonly projectId: string }
  | {
      /** Admit a frozen decision using the message’s reviewed instructions. */
      readonly type: "execute_decision";
      readonly decisionId: string;
      /** What this run uses instead of the task's own Agent selection. */
      readonly agent: InboxAgentChoice | null;
    };

/** A card created by a reviewed plan; keys are local to that plan. */
export interface InboxPlanStep {
  readonly key: string;
  readonly projectId: string;
  readonly title: string;
  readonly body: string;
  readonly agent: AgentSelection | null;
  readonly blockedBy: readonly string[];
}

/** A new chat with nothing chosen beyond its destination and prompt. */
export const inboxNewChatAction = (
  projectId: string | null,
  prompt: string,
): Extract<InboxDispatchAction, { type: "new_chat" }> => ({
  type: "new_chat",
  projectId,
  prompt,
  agent: null,
  additions: [],
  skills: [],
});

export interface InboxSuggestedSkill {
  readonly name: string;
  readonly reason: string;
}

/** Distinguishes a bound Inbox fork from a launch whose empty root can be repaired. */
export const INBOX_FORK_LAUNCH_PREFIX = "inbox-fork:";

export interface InboxSkillInvocation {
  readonly name: string;
  readonly path: string;
  readonly instanceId: string;
  readonly cwd: string;
}

export type InboxSkillTarget =
  | {
      readonly type: "new_chat";
      readonly projectId: string | null;
      readonly instanceId: string | null;
    }
  | { readonly type: "send_to_chat"; readonly sessionId: string };

export interface InboxSkillAvailabilityInput {
  readonly proposalId: string;
  readonly expectedRevision: number;
  readonly pageId: string;
  readonly target: InboxSkillTarget;
}

export interface InboxSkillAvailability {
  readonly name: string;
  readonly available: boolean;
}

export const inboxActionSkills = (action: InboxDispatchAction | null | undefined) =>
  action?.type === "new_chat" || action?.type === "send_to_chat" || action?.type === "fork_chat"
    ? (action.skills ?? [])
    : [];

/** Most additions one chat decision carries, and the longest each may be. */
export const MAX_INBOX_ADDITIONS = 12;
export const MAX_INBOX_ADDITION_CHARS = 600;

/**
 * A chat prompt with the additions the user kept, as its chat receives them: each its own
 * paragraph after the prompt. Additions say how to run the work or what to consult, never what to
 * deliver, so dropping one never drops something the user asked for.
 */
export const inboxPromptWithAdditions = (prompt: string, additions: readonly string[]): string =>
  [prompt.trim(), ...additions].join("\n\n");

export type NodexEntryPurpose = "answer";

export type InboxSource =
  | {
      readonly kind: "github";
      readonly externalThreadId: string;
      readonly actorLogin: string;
      readonly repository: string;
      readonly number: number;
      readonly title: string;
      readonly url: string;
    }
  | { readonly kind: "user" }
  | {
      readonly kind: "nodex";
      readonly purpose: NodexEntryPurpose;
      readonly subjectSessionId: string | null;
      readonly subjectPageId: string | null;
    }
  | {
      readonly kind: "agent";
      readonly sessionId: string | null;
      readonly threadId: string | null;
      readonly runId: string | null;
      readonly projectId: string | null;
      readonly label: string;
    }
  | {
      /** Sent through the `nodex` command line, optionally from inside a Project. */
      readonly kind: "command_line";
      readonly projectId: string | null;
      readonly label: string;
    }
  | {
      /** An Automation decision waiting for its Owner in the Inbox. */
      readonly kind: "automation";
      readonly automationId: string;
      readonly dispatchId: string;
      readonly projectId: string | null;
      /** The task's name when the automationDecision arrived. */
      readonly label: string;
    };

export type InboxAutomationDecisionStatus =
  | "held"
  | "admitted"
  | "completed"
  | "failed"
  | "skipped"
  | "withdrawn";

/** The Automation decision behind an Inbox message, as it stands now. */
export interface InboxAutomationDecision {
  readonly automationId: string;
  readonly dispatchId: string;
  readonly status: InboxAutomationDecisionStatus;
  readonly firstScheduledFor: number;
  readonly lastScheduledFor: number;
  /** Snooze clock occurrences recorded while this decision waited. */
  readonly missedCount: number;
  /** Why its execution failed before reaching a chat. */
  readonly failureMessage: string | null;
}

export type InboxLocation =
  | { readonly kind: "inbox" }
  | {
      readonly kind: "database";
      readonly databaseId: string;
      readonly databaseName: string;
      readonly projectId: string | null;
      readonly projectName: string | null;
    }
  | { readonly kind: "other" };

export interface InboxThreadStatus {
  readonly statusType: CodexThreadStatusType;
  readonly activeFlags: readonly CodexThreadActiveFlag[];
}

export interface InboxChat {
  readonly sessionId: string;
  readonly projectId: string | null;
  readonly projectName: string | null;
  readonly displayTitle: string;
  readonly threadId: string | null;
  /** Present for Runtime-bound Sessions, whose status comes from Session activity. */
  readonly executionRef: { readonly runtimeId: string; readonly threadId: string } | null;
  readonly status: InboxThreadStatus | null;
  readonly unread: boolean;
  readonly archived: boolean;
}

export interface InboxProposal {
  readonly unavailableSkillNames?: readonly string[];
  readonly answeredQuestion?: boolean;
  readonly createdPageIds?: readonly string[];
  readonly failureKind: "rejected" | "unavailable" | "unknown" | null;
  readonly proposalId: string;
  readonly revision: number;
  readonly origin: InboxProposalOrigin;
  readonly state: InboxProposalState;
  readonly pageIds: readonly string[];
  /** The batch of follow-ups this start delivers. */
  readonly batchId?: string | null;
  /** For a new chat with no Agent choice, the group's assignment or confirmed selection. */
  readonly assignedAgent?: AgentSelection | null;
  /** Each member's content as it is now, which a confirmation fences. */
  readonly basis: readonly InboxPageBasis[];
  /**
   * A member's content changed after this suggestion was written. It stays visible and can still
   * be confirmed as the user reviews it; editing the text back makes it current again.
   */
  readonly outdated: boolean;
  readonly explicitRequest: boolean;
  readonly confirmedBy: "user" | "nodex" | null;
  readonly action: InboxDispatchAction;
  readonly kind: InboxEntryKind | null;
  readonly summary: string;
  readonly rationale: string | null;
  readonly producedBy: string | null;
  readonly targetProjectName: string | null;
  readonly chat: InboxChat | null;
  readonly failureMessage: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/**
 * Whether Retry can deliver a failed decision again as it stands, by Core's rule: a chat only when
 * its host was unavailable, and an Automation run unless its delivery is uncertain. Anything else needs a
 * new decision, so no Device offers Retry for it.
 */
export const inboxDispatchRetryable = (
  proposal: Pick<InboxProposal, "failureKind" | "action">,
): boolean =>
  proposal.failureKind === "unavailable" ||
  (proposal.action.type === "execute_decision" && proposal.failureKind !== "unknown");

/** Whether a decision's delivery failed, or may have failed, after it was confirmed. */
export const inboxDeliveryFailed = ({
  proposal,
  automationDecision,
}: Pick<InboxItem, "proposal" | "automationDecision">): boolean => {
  if (!proposal) return false;
  switch (proposal.action.type) {
    case "new_chat":
    case "send_to_chat":
    case "fork_chat":
    case "execute_decision":
      return (
        proposal.state === "failed" ||
        (proposal.action.type === "execute_decision" && automationDecision?.status === "failed") ||
        (proposal.state === "dispatching" && proposal.failureKind === "unknown")
      );
    default:
      return false;
  }
};

/**
 * Whether the person may still rewrite a message: it waits for a decision, its text has not gone
 * out with one, and it is not Nodex's own words.
 */
export const inboxMessageOpenToEdit = (item: InboxItem): boolean =>
  item.rowKind === "intake" &&
  item.waiting &&
  item.source.kind !== "nodex" &&
  !inboxDeliveryFailed(item);

/** The message Page's current workflow Status option and display name. */
export interface InboxPageStatus {
  readonly id: string;
  readonly label: string;
}

/**
 * What tells one row of an Inbox from another. A Page can wait as two rows at once, the message it
 * arrived as and the Turn it now has, so its id alone does not.
 */
export const inboxRowKey = (item: Pick<InboxItem, "rowKind" | "pageId">): string =>
  `${item.rowKind}:${item.pageId}`;

/**
 * Follow-ups one change can finish together. A batch is an arrangement, not a container: each
 * member stays its own Page, and one that is decided on its own simply leaves.
 */
export interface InboxBatch {
  readonly batchId: string;
  readonly name: string;
  /** `agent` when Nodex grouped it; `user` when a person made it. */
  readonly origin: "agent" | "user";
  /** The chat a start would use, unless the person picks another. */
  readonly action: InboxBatchAction;
  readonly rationale: string | null;
  readonly producedBy: string | null;
  readonly targetProjectName: string | null;
  /** The chat a `send_to_chat` action continues. */
  readonly chat: InboxChat | null;
  /** What a start would deliver now, from every Project; messages set aside are left out. */
  readonly members: readonly InboxPageBasis[];
}

export type InboxBatchAction = Extract<
  InboxDispatchAction,
  { type: "new_chat" } | { type: "send_to_chat" }
>;

export const MAX_INBOX_BATCH_PAGES = 16;
export const MAX_INBOX_BATCH_NAME_CHARS = 80;

/** Where the person puts follow-ups. Nodex adds to batches and never moves what a person placed. */
export type InboxFollowUpDestination =
  /** Decide these one by one, beside the person's own messages. */
  | { readonly kind: "inbox" }
  /** Back from the Inbox. */
  | { readonly kind: "follow_ups" }
  | { readonly kind: "batch"; readonly batchId: string }
  /** The caller names the new batch's id, so an uncertain response can be retried. */
  | { readonly kind: "new_batch"; readonly batchId: string; readonly name: string }
  /** In no batch; automatic grouping leaves it alone from now on. */
  | { readonly kind: "ungrouped" };

export interface InboxArrangeFollowUpsInput extends InboxPageIdsInput {
  readonly destination: InboxFollowUpDestination;
}

export interface InboxRenameBatchInput {
  readonly batchId: string;
  readonly name: string;
}

export interface InboxSnooze {
  readonly setAt: string;
  /** Null while a Turn's work waits until its Member wakes it. */
  readonly until: string | null;
}

export interface InboxItem {
  readonly snooze: InboxSnooze | null;
  readonly handback?: components["schemas"]["InboxHandback"] | null;
  readonly rowKind: "intake" | "turn" | "answer" | "problem";
  readonly problem?: components["schemas"]["SourceProblem"] | null;
  readonly turn: components["schemas"]["InboxTurn"] | null;
  readonly pageId: string;
  readonly pageKey: string | null;
  readonly pageStatus: InboxPageStatus | null;
  readonly title: string;
  /** The title still uses the message's opening words as a provisional label. */
  readonly titleProvisional: boolean;
  readonly body: string;
  readonly bodyTruncated: boolean;
  /** Whether the body still reads as a message, so it can be rewritten without opening its Page. */
  readonly bodyEditable: boolean;
  readonly submittedAt: string;
  readonly source: InboxSource;
  readonly replyToPageId: string | null;
  readonly kind: InboxEntryKind | null;
  /** Marked by the user, so the message stays in view while it waits. */
  readonly important: boolean;
  readonly place: InboxPlace;
  /** A follow-up the person moved into the Inbox, which can go back. */
  readonly movedToInbox: boolean;
  /** The batch this follow-up waits in. */
  readonly batch: InboxBatch | null;
  readonly waiting: boolean;
  /** Nodex reads this message for a suggestion only when the person asks for one. */
  readonly suggestOnRequest?: boolean;
  readonly suggestionState: InboxSuggestionState;
  readonly suggestionError: string | null;
  /** The Inbox the row shows in now: its Page's current Project's, or the Library's. */
  readonly scope: InboxScope;
  readonly location: InboxLocation;
  /** The current suggestion. An outdated one stays here while new advice waits, runs or fails. */
  readonly proposal: InboxProposal | null;
  /** Present for an Automation decision’s intake message. */
  readonly automationDecision: InboxAutomationDecision | null;
  /**
   * The message Page's Agent Assignee: what its sender chose to do the work, or the Agent the Page
   * was later assigned to. A new chat for it runs on this unless its decision chooses another.
   */
  readonly agent: AgentSelection | null;
  readonly revision: number;
  readonly basis: InboxPageBasis;
}

/**
 * The message content the user reviewed: a fingerprint of exactly the text a suggestion reads.
 * Writes that leave that text unchanged, such as a move or an editor normalization, keep it.
 */
export interface InboxPageBasis {
  readonly pageId: string;
  readonly contentHash: string;
}

export interface SessionFollowUpsInput {
  readonly sessionId: string;
}

export type SessionFollowUpState = components["schemas"]["SessionFollowUpState"];

export type SessionFollowUp = Readonly<
  Omit<components["schemas"]["SessionFollowUp"], "pageKey" | "runId" | "status" | "basis"> & {
    pageKey: string | null;
    runId: string | null;
    status: InboxPageStatus | null;
    basis: InboxPageBasis;
  }
>;

export interface SessionFollowUps {
  readonly storeEpoch: string;
  /** Up to 50 Agent messages, newest first. */
  readonly items: readonly SessionFollowUp[];
}

export interface InboxChatTargetsInput {
  readonly scope: InboxScope;
  readonly query: string;
  readonly after?: string | null;
  readonly first?: number;
}

export interface InboxChatTargets {
  readonly items: readonly InboxChat[];
  readonly nextCursor: string | null;
}

export interface InboxWindow {
  readonly items: readonly InboxItem[];
  readonly nextCursor: string | null;
  readonly projectionRevision: number;
  readonly storeEpoch: string;
}

export interface InboxSummary {
  readonly notesPageId: string | null;
  readonly snoozedCount: number;
  readonly storeEpoch: string;
  /** The Database this Inbox's messages become Pages in, once it exists. */
  readonly databaseId: string | null;
  readonly viewId: string | null;
  readonly entryCount: number;
  /** Messages still in the Inbox; the goal is zero. */
  readonly inboxCount: number;
  /** What Agents noticed that still waits, outside the Inbox and its badge. */
  readonly followUpsCount: number;
  readonly needsDecisionCount: number;
  readonly pendingSuggestionCount: number;
  readonly dispatchingCount: number;
  /** Important messages still in the Inbox. */
  readonly importantCount: number;
  /** The longest-waiting important messages still in the Inbox, oldest first. */
  readonly important: readonly InboxImportantMessage[];
}

/** An important message still waiting, as the stream points back to it. */
export interface InboxImportantMessage {
  readonly pageId: string;
  readonly title: string;
  readonly submittedAt: string;
}

/** Actionable Inbox items and unanswered requests, for navigation. */
export interface InboxCounts {
  readonly library: number;
  /** Active Projects whose Inbox holds at least one message, keyed by Project. */
  readonly projects: Readonly<Record<string, number>>;
  /** True for scopes with an unsnoozed question or approval Turn for this reader. */
  readonly waiting: {
    readonly library: boolean;
    readonly projects: Readonly<Record<string, boolean>>;
  };
}

export interface InboxSummaryInput {
  readonly scope: InboxScope;
}

export type InboxEnsureNotesInput = InboxSummaryInput;

export interface InboxEnsureNotesResult {
  readonly notesPageId: string;
}

export interface InboxWindowInput {
  readonly scope: InboxScope;
  readonly filter: InboxWindowFilter;
  readonly after?: string | null;
  readonly first?: number;
}

/** A desktop Inbox reads only what still needs the user; what was handled is in Activity. */
export type InboxStreamInput = Omit<InboxWindowInput, "filter"> & {
  readonly filter?: "inbox" | "follow_ups" | "snoozed";
};

export interface InboxReplyDestination {
  readonly kind: "send" | "answer" | "nodex" | "unavailable";
  readonly reason?: string;
  readonly chat: { readonly sessionId: string; readonly title: string } | null;
}

export interface InboxSendInput {
  /** Saved for later. Suggestions may run but must wait for a decision. */
  readonly requireConfirmation?: boolean;
  /** Nodex reads the message for a suggestion only when the person asks for one. */
  readonly suggestOnRequest?: boolean;
  readonly replyToPageId?: string;
  readonly turnEpisode?: string;
  readonly operationId: string;
  readonly pageId: string;
  readonly documentId: string;
  readonly issuedAt: number;
  readonly storeEpoch: string;
  readonly scope: InboxScope;
  /** A final Page title as plain text; omitted titles are provisionally derived from the body. */
  readonly title?: string;
  /** The message in Nodex Markdown: its text, then its images. */
  readonly body: string;
  /** Present when the sender asked for the work to start now instead of waiting in the Inbox. */
  readonly start?: InboxStartRequest;
  /**
   * What the sender chose to do this message's work: the new Page's Agent Assignee. A new chat for
   * the message runs on it unless its decision chooses another; a reply never carries one.
   */
  readonly agent?: AgentSelection;
}

/** The sender's request to start a message's work now, given when the message is sent. */
export type InboxStartRequest =
  /** Start a chat in the Inbox's Project, or without one, on the Inbox's new-chat settings. */
  | { readonly kind: "new_chat" }
  /** Let Nodex choose where the work goes, then start it there without asking again. */
  | { readonly kind: "routed" };

export interface InboxSendResult {
  readonly pageId: string;
  readonly state: "saved" | "deleted";
}

export interface InboxConfirmInput {
  readonly storeEpoch: string;
  readonly operationId: string;
  readonly sessionId: string;
  readonly basis: readonly InboxPageBasis[];
  readonly executionSelection?: InboxExecutionSelection | null;
  readonly proposalId: string;
  readonly expectedRevision: number;
  readonly droppedSkillNames?: readonly string[];
  readonly skillInvocations?: readonly InboxSkillInvocation[];
  /** Present when the user edited the suggestion before confirming it. */
  readonly action?: InboxDispatchAction;
}

export interface InboxDispatchInput {
  readonly storeEpoch: string;
  readonly operationId: string;
  readonly proposalId: string;
  readonly sessionId: string;
  readonly basis: readonly InboxPageBasis[];
  readonly executionSelection?: InboxExecutionSelection | null;
  readonly pageIds: readonly string[];
  readonly action: InboxDispatchAction;
}

/**
 * Frozen by Main before the first confirmation is submitted. A new chat runs on its action's
 * Agent, the messages' assigned Agent, or the Inbox default, in that order.
 */
export interface InboxExecutionSelection {
  readonly modelSelection: AgentRuntimeLaunch["modelSelection"];
  readonly interactionMode: AgentRuntimeLaunch["interactionMode"];
  readonly worktree: boolean;
}

/** What the user reviewed before deciding. */
export type InboxConfirmationDraft =
  | ({ readonly kind: "proposal" } & Omit<
      InboxConfirmInput,
      "operationId" | "sessionId" | "executionSelection" | "skillInvocations"
    >)
  | ({ readonly kind: "direct" } & Omit<
      InboxDispatchInput,
      "operationId" | "proposalId" | "sessionId" | "executionSelection"
    >);

/** Retry this object unchanged after an uncertain confirmation response. */
export type InboxPreparedConfirmation =
  | ({ readonly kind: "proposal" } & InboxConfirmInput)
  | ({ readonly kind: "direct" } & InboxDispatchInput);

export interface InboxDecisionResult {
  readonly createdPageIds?: readonly string[];
  readonly notesPageId: string | null;
  readonly undoToken: string | null;
}

export interface InboxUndoInput {
  readonly operationId: string;
  readonly undoToken: string;
}

export interface InboxSuggestionRequestInput {
  readonly requestId: string;
  /** `batch` asks Nodex to group ungrouped follow-ups; the others ask how to handle messages. */
  readonly mode: "auto" | "grouped" | "refine" | "batch";
  readonly pageIds: readonly string[];
  readonly basis: readonly InboxPageBasis[];
  readonly proposalId?: string | null;
  readonly expectedRevision?: number | null;
  readonly correction?: string | null;
}

export interface InboxSuggestionStopInput {
  readonly pageId: string;
}

/**
 * Asks Nodex to go through an Inbox: every row the reader can decide, or the given rows. Messages
 * and Turns each get their own advice, following `instruction`, the person's words for this tidy.
 */
export interface InboxTidyInput {
  readonly requestId: string;
  readonly scope: InboxScope;
  readonly instruction: string | null;
  /** The rows to advise; null advises every row of the scope that the reader can decide. */
  readonly pageIds: readonly string[] | null;
}

/** The rows one tidy advises; their advice arrives on each row as it is written. */
export interface InboxTidyResult {
  readonly requestIds: readonly string[];
  readonly pageIds: readonly string[];
}

/** The most a tidy instruction may say. */
export const MAX_INBOX_TIDY_INSTRUCTION_CHARS = 2_000;

/** Nodex's advice for one Turn episode, which a new episode retires. */
export type InboxTurnAdvice = components["schemas"]["InboxTurnAdvice"];
export type InboxTurnAdviceAction = components["schemas"]["InboxTurnAdviceAction"];

/**
 * One of the moves a Turn offers its Member. A reply answers a single pending question when it
 * names one of its options, or a custom answer is allowed.
 */
export type InboxTurnDecision =
  | { readonly type: "reply"; readonly body: string }
  | { readonly type: "accept" }
  | { readonly type: "start" }
  /** Without a time, the Turn waits until its Member wakes it, which only its chat can hold. */
  | { readonly type: "snooze"; readonly until: string | null }
  /** Settles the Turn's Active chat: a finished or failed chat waits until it asks again. */
  | { readonly type: "settle" };

/**
 * Turns a Member can settle: their chat finished or failed without asking anything of its own.
 * Core admits the same reasons.
 */
export const isSettleableTurnReason = (reason: TurnReason | null | undefined): boolean =>
  reason === "reply" || reason === "failed";

/**
 * Takes a move on a Turn at the episode the reader saw. `adviceId` names the advice it confirms,
 * which must still be current; the decision may differ from it only where the reader edited it.
 */
export interface InboxDecideTurnInput {
  readonly operationId: string;
  readonly pageId: string;
  readonly episode: string;
  readonly adviceId: string | null;
  readonly decision: InboxTurnDecision;
}

export interface InboxDecideTurnResult {
  /** The chat a reply went to or a start opened, when there is one. */
  readonly sessionId: string | null;
}

export interface InboxPageIdsInput {
  readonly pageIds: readonly string[];
}

export interface InboxSetSnoozeInput extends InboxPageIdsInput {
  readonly until: string;
}

export interface InboxSetKindInput {
  readonly pageId: string;
  readonly kind: InboxEntryKind | null;
}

export interface InboxSetImportantInput {
  readonly pageId: string;
  readonly important: boolean;
}

/** Rewrites a waiting message; `originalBody` is the Nodex Markdown the user started from. */
export interface InboxEditInput {
  readonly pageId: string;
  readonly basis: InboxPageBasis;
  readonly originalBody: string;
  readonly body: string;
}

export interface InboxProposalInput {
  readonly proposalId: string;
}

/** Window-independent invalidation published whenever Inbox truth changes. */
export interface InboxChangedEvent {
  readonly reason: "inbox" | "sessions" | "content";
}

/** The Agent runtime that suggests dispatches. */
export interface InboxAgentBinding {
  readonly instanceId: string;
}

/**
 * What the Inbox's suggestions or the chats it starts run on: an Agent and, when chosen, its
 * model, effort and speed. A null model or effort is the purpose's default; a null speed, or an
 * effort or speed the model does not offer, is the model's own.
 */
export interface InboxAgentChoice extends InboxAgentBinding {
  readonly model: string | null;
  readonly reasoningEffort: string | null;
  /** A non-standard speed tier such as `fast`; null runs at the model's default speed. */
  readonly serviceTier: string | null;
}

type InboxProvider = AgentRuntimeOperations["providers.read"]["output"][number];
type InboxProviderModel = InboxProvider["models"][number];

/** Suggestions read a message's images and may search the web, which only these Agents offer here. */
export const supportsInboxStructuredGeneration = (
  provider: Pick<InboxProvider, "driver">,
): boolean => agentDefinition(provider.driver).capabilities.inbox !== undefined;

/** Suggestions run for every captured message and prefer the Agent's suggestion model family. */
export const inboxDefaultSuggestionModel = <
  Model extends {
    readonly slug: string;
    readonly isDefault?: boolean | undefined;
    readonly policy?: { readonly on: boolean } | undefined;
  },
>(provider: {
  readonly driver: string;
  readonly models: readonly Model[];
}): Model | undefined => defaultPurposeModel(provider, "suggestion");

/** A model an omitted chat model resolves to: the Agent's catalog default. */
export const inboxDefaultChatModel = <
  Model extends {
    readonly slug: string;
    readonly isDefault?: boolean | undefined;
    readonly policy?: { readonly on: boolean } | undefined;
  },
>(provider: {
  readonly models: readonly Model[];
}): Model | undefined =>
  provider.models.find((model) => modelIsOn(model) && model.isDefault) ??
  provider.models.find(modelIsOn);

/**
 * Suggestions look things up and choose models as well as routing, so until the user chooses an
 * effort they reason at a steady one that does not follow any chat preference.
 */
const inboxSuggestionEffort = (provider: Pick<InboxProvider, "driver">) =>
  agentDefinition(provider.driver).capabilities.inbox?.suggestionEffort ?? "high";

/** The effort a choice asks its model for, which the model may not offer. */
export const inboxRequestedEffort = (
  provider: Pick<InboxProvider, "driver">,
  choice: Pick<InboxAgentChoice, "reasoningEffort">,
  purpose: "chat" | "suggestion",
): string | null =>
  choice.reasoningEffort ?? (purpose === "suggestion" ? inboxSuggestionEffort(provider) : null);

/** The effort a model runs at: the chosen one it offers, else its own default. */
export const inboxModelEffort = (
  model: InboxProviderModel,
  chosen: string | null,
): string | null => {
  const descriptor = model.capabilities?.optionDescriptors?.find(isAgentRuntimeEffortOption);
  if (descriptor?.type !== "select") return null;
  if (chosen && descriptor.options.some((option) => option.id === chosen)) return chosen;
  return (
    descriptor.currentValue ?? descriptor.options.find((option) => option.isDefault)?.id ?? null
  );
};

/**
 * An Agent whose status check ended without an answer, as Codex's first check does when it times
 * out while its model catalog loads. The Runtime checks it again until it settles, so it is
 * loading rather than missing.
 */
export const isInboxProviderSettling = (provider: InboxProvider): boolean =>
  provider.enabled &&
  provider.availability !== "unavailable" &&
  provider.status === "error" &&
  provider.auth.status === "unknown";

export const isInboxProviderUsable = (provider: InboxProvider): boolean =>
  provider.enabled &&
  provider.status !== "error" &&
  provider.status !== "disabled" &&
  provider.availability !== "unavailable";

/** Every Agent the planner may start a chat on or delegate work to. */
export const isInboxChatCandidate = (provider: InboxProvider): boolean =>
  isInboxProviderUsable(provider) && provider.installed && provider.models.length > 0;

/** Bounds each Agent's list so a large catalog cannot crowd out the messages themselves. */
const MAX_INBOX_MODELS_PER_AGENT = 12;

/**
 * The models a suggestion may choose on one Agent: the catalog default first, then the models
 * the guide speaks for, then catalog order, at most twelve.
 */
export function inboxOfferedModels(
  provider: InboxProvider,
  useModelGuide: boolean,
): readonly InboxProviderModel[] {
  const fallback = inboxDefaultChatModel(provider);
  const rank = (model: InboxProviderModel) =>
    model === fallback ? 0 : useModelGuide && inboxModelGuideEntry(model) ? 1 : 2;
  return provider.models
    .filter(modelIsOn)
    .map((model, index) => ({ model, index }))
    .sort((left, right) => rank(left.model) - rank(right.model) || left.index - right.index)
    .slice(0, MAX_INBOX_MODELS_PER_AGENT)
    .map(({ model }) => model);
}

export type InboxModelResolution =
  | {
      readonly kind: "ready";
      readonly selection: AgentRuntimeLaunch["modelSelection"];
      readonly provider: InboxProvider;
      readonly model: InboxProviderModel;
    }
  /**
   * The Agent has not reported its models yet, or its status check is still settling; a catalog
   * refresh probes it.
   */
  | { readonly kind: "pending"; readonly provider: InboxProvider }
  | { readonly kind: "unavailable"; readonly message: string };

const AUTOMATIC_INBOX_AGENT = "automatic";

/**
 * Nodex's default for what suggestions or new chats run on: it picks the Agent, model, effort and
 * speed from the catalog as it is, until the person chooses their own.
 */
export const DEFAULT_INBOX_AGENT_CHOICE: InboxAgentChoice = {
  instanceId: AUTOMATIC_INBOX_AGENT,
  model: null,
  reasoningEffort: null,
  serviceTier: null,
};

/** Whether Nodex picks the choice's Agent, rather than the person having named one. */
export const isAutomaticInboxAgentChoice = (choice: Pick<InboxAgentChoice, "instanceId">) =>
  choice.instanceId === AUTOMATIC_INBOX_AGENT;

export function resolveInboxAgentChoice(
  providers: readonly InboxProvider[],
  choice: InboxAgentChoice,
  purpose: "chat" | "suggestion",
): InboxAgentChoice {
  if (!isAutomaticInboxAgentChoice(choice)) return choice;
  const eligible = providers.filter(
    (provider) =>
      !spendsNodexCredit(provider) &&
      (purpose === "chat" || supportsInboxStructuredGeneration(provider)),
  );
  const ready = eligible.filter(
    (provider) => isInboxChatCandidate(provider) && provider.models.some(modelIsOn),
  );
  const pending = eligible.filter(
    (provider) =>
      isInboxProviderSettling(provider) ||
      (isInboxProviderUsable(provider) && (!provider.installed || !provider.models.length)),
  );
  const provider =
    ready.find(({ instanceId }) => instanceId === "codex") ??
    ready[0] ??
    pending.find(({ instanceId }) => instanceId === "codex") ??
    pending[0];
  return provider ? { ...choice, instanceId: provider.instanceId } : choice;
}

/**
 * The exact Model Selection an Inbox chat or suggestion runs on, read from one catalog. Main
 * freezes this selection at confirmation and the Inbox shows the same one before the user decides.
 */
export function resolveInboxModel(
  providers: readonly InboxProvider[],
  preference: InboxAgentChoice,
  purpose: "chat" | "suggestion",
): InboxModelResolution {
  const choice = resolveInboxAgentChoice(providers, preference, purpose);
  const provider = providers.find((candidate) => candidate.instanceId === choice.instanceId);
  // A slow first check must not make a configured Agent look missing.
  if (provider && isInboxProviderSettling(provider)) return { kind: "pending", provider };
  if (!provider || !isInboxProviderUsable(provider))
    return {
      kind: "unavailable",
      message: provider?.unavailableReason ?? "The configured Agent is unavailable",
    };
  if (purpose === "suggestion" && !supportsInboxStructuredGeneration(provider))
    return {
      kind: "unavailable",
      message: "The configured Agent cannot generate Inbox suggestions",
    };
  // A cold boot snapshot is enabled but not yet installed/probed. Refresh owns the probe.
  if (!provider.installed || provider.models.length === 0) return { kind: "pending", provider };
  const model = choice.model
    ? provider.models.find((candidate) => candidate.slug === choice.model)
    : purpose === "suggestion"
      ? inboxDefaultSuggestionModel(provider)
      : inboxDefaultChatModel(provider);
  if (!model) return { kind: "unavailable", message: "The selected model is unavailable" };
  if (!modelIsOn(model))
    return {
      kind: "unavailable",
      message: `${model.name} on ${spendsNodexCredit(provider) ? "Nodex" : (provider.displayName ?? provider.instanceId)} is off in Settings → Agents. Choose another model.`,
    };
  if (!choice.model && spendsNodexCredit(provider))
    return { kind: "unavailable", message: "Choose a model explicitly to use Nodex credit." };
  // Named outright, since a utility generation left without an effort picks its own, and what the
  // Inbox shows is what runs. An unchosen chat effort stays unset, for the model to decide.
  const requested = inboxRequestedEffort(provider, choice, purpose);
  const reasoningEffort = requested && inboxModelEffort(model, requested);
  const { serviceTier } = choice;
  // A speed the model does not offer falls back to the model's own.
  const options = applyAgentRuntimeOptionIntent(
    model.capabilities?.optionDescriptors ?? [],
    undefined,
    {
      ...(reasoningEffort ? { reasoningEffort } : {}),
      ...(serviceTier ? { serviceTier } : {}),
    },
  );
  return {
    kind: "ready",
    provider,
    model,
    selection: {
      instanceId: provider.instanceId,
      model: model.slug,
      ...(options.length ? { options } : {}),
    },
  };
}

/**
 * When suggestions run: `automatic` advises each message as it is sent or rewritten, unless the
 * suggestion Agent's usage runs short; `on_request` only when the user asks; `off` never, leaving
 * manual dispatch only.
 */
export type InboxSuggestionMode = "automatic" | "on_request" | "off";

export const INBOX_SUGGESTION_MODES: readonly InboxSuggestionMode[] = [
  "automatic",
  "on_request",
  "off",
];

/** A kind of decision the reader lets Nodex make without asking. */
export type InboxAutoHandle = components["schemas"]["InboxAutoHandle"];

/** In the order Settings lists them. Accepting work always waits for the person. */
export const INBOX_AUTO_HANDLES = [
  "start_my_requests",
  "return_follow_ups",
  "start_batches",
  "file_messages",
  "answer_chats",
] as const satisfies readonly InboxAutoHandle[];

export interface InboxSettings {
  /** What Nodex decides without asking; everything else waits for the reader's confirmation. */
  readonly autoHandle: readonly InboxAutoHandle[];
  readonly suggestions: InboxSuggestionMode;
  /** What suggestions run on. */
  readonly suggestionAgent: InboxAgentChoice;
  /** How many suggestion requests run at once; messages beyond it wait to be gathered together. */
  readonly suggestionConcurrency: number;
  /** Durable routing preferences given to the suggestion Agent. */
  readonly instructions: string;
  /**
   * What chats the Inbox starts run on, unless their decision chooses otherwise. With
   * `suggestionsChooseModels`, it is what a suggestion falls back to.
   */
  readonly chatAgent: InboxAgentChoice;
  /** Suggestions choose each new chat's Agent, model and effort, and which Agents help it. */
  readonly suggestionsChooseModels: boolean;
  /** Suggestions read Nodex's guide to what each model does well, under the user's preferences. */
  readonly useModelGuide: boolean;
  /** Show the message's Page in the right panel of a new chat started by the Inbox. */
  readonly showPageBesideNewChats: boolean;
  /**
   * Whether a new chat the Inbox starts for a Page runs in that Page's worktree. Off, it runs in
   * the Project's checkout and stays linked to the Page.
   */
  readonly newChatsUseWorktrees: boolean;
  /**
   * Whether a window saved from another app gets a suggestion as it arrives, like other messages.
   * Off, its picture and text reach a model only when the person asks.
   */
  readonly suggestSavedWindows: boolean;
}

export type UpdateInboxSettingsInput = Partial<InboxSettings>;

export const MAX_INBOX_INSTRUCTIONS_CHARS = 4_000;

/**
 * Core reads and checks at most this many suggestion requests at a time, and it leaves the Agent
 * Runtime half its request slots for everything else.
 */
export const MAX_INBOX_SUGGESTION_CONCURRENCY = 16;

/** A saved or requested limit as one the dispatcher can run. */
export const clampInboxSuggestionConcurrency = (value: number): number =>
  Math.min(Math.max(Math.round(value), 1), MAX_INBOX_SUGGESTION_CONCURRENCY);

export const DEFAULT_INBOX_SETTINGS: InboxSettings = {
  autoHandle: [],
  suggestions: "automatic",
  suggestionAgent: DEFAULT_INBOX_AGENT_CHOICE,
  suggestionConcurrency: 5,
  instructions: "",
  chatAgent: DEFAULT_INBOX_AGENT_CHOICE,
  suggestionsChooseModels: true,
  useModelGuide: true,
  showPageBesideNewChats: true,
  newChatsUseWorktrees: true,
  suggestSavedWindows: false,
};

export const encodeInboxAgentBinding = (binding: InboxAgentBinding): string => binding.instanceId;

export const decodeInboxAgentBinding = (value: unknown): InboxAgentBinding | null => {
  if (typeof value !== "string" || !value.trim()) return null;
  // Older Profile preferences named the native account instead of its Runtime instance.
  if (value.startsWith("claude:")) {
    const configId = value.slice("claude:".length).trim();
    return configId ? { instanceId: legacyAgentInstanceId("claude", configId) } : null;
  }
  return value.trim() === value && value.length <= 512 ? { instanceId: value } : null;
};

/**
 * Activity's filters over one Core timeline. `messages` are the handled messages; `decisions`
 * are what Nodex, Automations and Sources decided, messages Nodex handled included.
 */
export type ActivityFilter = components["schemas"]["ActivityFilter"];
export interface ActivityWindowInput {
  readonly scope: InboxScope;
  readonly filter: ActivityFilter;
  readonly after?: string | null;
  readonly first?: number;
}
type CoreActivityRow = components["schemas"]["CollectionWindow_ActivityRow"]["items"][number];
/** One Activity fact; a message fact carries its handled message as it stands now. */
export type ActivityRow = Omit<CoreActivityRow, "message"> & {
  readonly message: InboxItem | null;
};
export interface ActivityWindow {
  readonly rows: readonly ActivityRow[];
  readonly nextCursor: string | null;
  readonly projectionRevision: number;
  readonly storeEpoch: string;
}
export interface RetryProblemInput {
  readonly operationId: string;
  readonly problemId: string;
}
