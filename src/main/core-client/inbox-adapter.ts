import {
  parseAutomationHeartbeatReply,
  projectAutomationHeartbeatExcerpt,
} from "../../shared/automation-heartbeat";
import type { components } from "@nodex/core-protocol";
import { inboxAssignedAgent } from "../../shared/inbox-assignment";
import type {
  ActivityWindow,
  InboxChat,
  InboxAgentChoice,
  InboxArrangeFollowUpsInput,
  InboxBatch,
  InboxCounts,
  InboxDecisionResult,
  InboxDispatchAction,
  InboxEnsureNotesResult,
  InboxItem,
  InboxLocation,
  InboxProposal,
  InboxScope,
  InboxSource,
  InboxSummary,
  InboxSuggestionStopInput,
  InboxThreadStatus,
  InboxPageBasis,
  InboxExecutionSelection,
  SessionFollowUps,
} from "../../shared/inbox";
import { InboxExecutionSelectionSchema } from "../../shared/schemas/inbox";
import type { ProjectWorkspaceApplyResult } from "./types";

type Schemas = components["schemas"];
export type CoreInboxDispatchAction = Schemas["ProjectWorkspaceInboxDispatchAction"];
export type CoreInboxItem = Schemas["CollectionWindow_ProjectWorkspaceInboxItem"]["items"][number];
export type CoreInboxProposal = Schemas["ProjectWorkspaceInboxProposal"];
/** Frozen File identity and digest; resolve a matching immutable File version before delivery. */
export type CoreInboxMessageImage = Schemas["ProjectWorkspaceInboxMessageImage"];
export type CoreInboxSuggestionInput = Schemas["ProjectWorkspaceInboxSuggestionInput"];
export type CoreInboxDispatchContext = Schemas["ProjectWorkspaceInboxDispatchContext"];
export type CoreInboxDispatchWork = Schemas["ProjectWorkspaceInboxDispatchWork"];
export type CoreInboxPageBasis = Schemas["ProjectWorkspaceInboxPageBasis"];
export type CoreInboxSuggestionRequest = Schemas["ProjectWorkspaceInboxSuggestionRequest"];
type CoreInboxExecutionSelection = Schemas["ProjectWorkspaceInboxExecutionSelection"];
type CoreInboxChatAgent = Schemas["ProjectWorkspaceInboxChatAgent"];
type CoreInboxSource = Schemas["ProjectWorkspaceInboxSource"];
type CoreInboxLocation = Schemas["ProjectWorkspaceInboxLocation"];
type CoreInboxChat = Schemas["ProjectWorkspaceInboxChat"];
type CoreInboxBatch = Schemas["InboxBatch"];
type CoreInboxSummary = Schemas["ProjectWorkspaceInboxSummary"];
type CoreInboxCounts = Schemas["ProjectWorkspaceInboxCounts"];
export type CoreInboxScope = Schemas["ProjectWorkspaceInboxScope"];
type CoreThreadStatus = Schemas["ProjectWorkspaceThreadStatus"];

export const inboxAssignedAgentFromCore = (entries: readonly CoreInboxSuggestionInput[]) =>
  inboxAssignedAgent(
    entries.map(({ page_id, submitted_at, agent }) => ({
      pageId: page_id,
      submittedAt: submitted_at,
      agent: agent ?? null,
    })),
  );

export const inboxDispatchActionFromCore = (
  action: CoreInboxDispatchAction,
): InboxDispatchAction => {
  switch (action.type) {
    case "plan":
      return {
        type: "plan",
        summary: action.summary,
        steps: action.steps.map((step) => ({
          key: step.key,
          projectId: step.project_id,
          title: step.title,
          body: step.body,
          agent: step.agent
            ? {
                instanceId: step.agent.instance_id,
                model: step.agent.model,
                effort: step.agent.effort,
              }
            : null,
          blockedBy: step.blocked_by,
        })),
      };
    case "execute_decision":
      return {
        type: "execute_decision",
        decisionId: action.decision_id,
        agent: action.agent ? inboxChatAgentFromCore(action.agent) : null,
      };
    case "snooze":
      return { type: "snooze", snoozedUntil: action.snoozed_until };
    case "keep":
    case "mark_done":
      return { type: action.type };
    case "save_to_notes":
      return { type: "save_to_notes", parentPageId: action.parent_page_id ?? null };
    case "new_chat":
      return {
        type: "new_chat",
        projectId: action.project_id ?? null,
        prompt: action.prompt,
        agent: action.agent ? inboxChatAgentFromCore(action.agent) : null,
        additions: action.additions ?? [],
        skills: action.skills ?? [],
      };
    case "send_to_chat":
      return {
        type: "send_to_chat",
        sessionId: action.session_id,
        prompt: action.prompt,
        additions: action.additions ?? [],
        skills: action.skills ?? [],
      };
    case "fork_chat":
      return {
        type: action.type,
        sessionId: action.session_id,
        newWorktree: action.new_worktree ?? null,
        prompt: action.prompt,
        additions: action.additions ?? [],
        skills: action.skills ?? [],
      };
    case "move_to_project":
      return { type: "move_to_project", projectId: action.project_id };
  }
};

export const inboxChatAgentFromCore = (agent: CoreInboxChatAgent): InboxAgentChoice => ({
  instanceId: agent.instance_id,
  model: agent.model ?? null,
  reasoningEffort: agent.reasoning_effort ?? null,
  serviceTier: agent.service_tier ?? null,
});

const chatAgentToCore = (agent: InboxAgentChoice): CoreInboxChatAgent => ({
  instance_id: agent.instanceId,
  model: agent.model,
  reasoning_effort: agent.reasoningEffort,
  service_tier: agent.serviceTier,
});

export const inboxDispatchActionToCore = (action: InboxDispatchAction): CoreInboxDispatchAction => {
  switch (action.type) {
    case "snooze":
      return { type: "snooze", snoozed_until: action.snoozedUntil };
    case "plan":
      return {
        type: "plan",
        summary: action.summary,
        steps: action.steps.map((step) => ({
          key: step.key,
          project_id: step.projectId,
          title: step.title,
          body: step.body,
          agent: step.agent
            ? {
                instance_id: step.agent.instanceId,
                model: step.agent.model,
                effort: step.agent.effort,
              }
            : null,
          blocked_by: [...step.blockedBy],
        })),
      };
    case "execute_decision":
      return {
        type: "execute_decision",
        decision_id: action.decisionId,
        agent: action.agent ? chatAgentToCore(action.agent) : null,
      };
    case "keep":
    case "mark_done":
      return { type: action.type };
    case "save_to_notes":
      return { type: "save_to_notes", parent_page_id: action.parentPageId };
    case "new_chat":
      return {
        type: "new_chat",
        project_id: action.projectId,
        prompt: action.prompt,
        agent: action.agent ? chatAgentToCore(action.agent) : null,
        additions: [...action.additions],
        skills: [...(action.skills ?? [])],
      };
    case "send_to_chat":
      return {
        type: "send_to_chat",
        session_id: action.sessionId,
        prompt: action.prompt,
        additions: [...action.additions],
        skills: [...(action.skills ?? [])],
      };
    case "fork_chat":
      return {
        type: action.type,
        session_id: action.sessionId,
        new_worktree: action.newWorktree ?? null,
        prompt: action.prompt,
        additions: [...action.additions],
        skills: [...(action.skills ?? [])],
      };
    case "move_to_project":
      return { type: "move_to_project", project_id: action.projectId };
  }
};

export const inboxScopeFromCore = (scope: CoreInboxScope): InboxScope =>
  scope.kind === "project"
    ? { kind: "project", projectId: scope.project_id }
    : { kind: scope.kind };

export const inboxPageBasisFromCore = (basis: CoreInboxPageBasis): InboxPageBasis => ({
  pageId: basis.page_id,
  contentHash: basis.content_hash,
});
export const inboxPageBasisToCore = (basis: InboxPageBasis): CoreInboxPageBasis => ({
  page_id: basis.pageId,
  content_hash: basis.contentHash,
});
export const inboxStopSuggestionToCore = (
  input: InboxSuggestionStopInput,
): Extract<Schemas["ProjectWorkspaceIntent"], { kind: "stop_inbox_suggestion" }> => ({
  kind: "stop_inbox_suggestion",
  page_id: input.pageId,
});

export const inboxExecutionSelectionToCore = (
  selection: InboxExecutionSelection | null | undefined,
): CoreInboxExecutionSelection | null =>
  selection
    ? {
        model_selection: selection.modelSelection,
        interaction_mode: selection.interactionMode,
        worktree: selection.worktree,
      }
    : null;
export const inboxExecutionSelectionFromCore = (
  selection: CoreInboxExecutionSelection,
): InboxExecutionSelection =>
  InboxExecutionSelectionSchema.parse({
    modelSelection: selection.model_selection,
    interactionMode: selection.interaction_mode,
    worktree: selection.worktree,
  });

export const inboxScopeToCore = (scope: InboxScope): CoreInboxScope =>
  scope.kind === "project"
    ? { kind: "project", project_id: scope.projectId }
    : { kind: scope.kind };

export const inboxDecisionFromCore = (
  outcome: ProjectWorkspaceApplyResult["outcome"],
): InboxDecisionResult => ({
  undoToken: outcome.inbox_undo_token ?? null,
  createdPageIds: outcome.inbox_created_page_ids ?? [],
  notesPageId: outcome.inbox_notes?.notes_page_id ?? null,
});

export function inboxNotesFromCore(
  notes: ProjectWorkspaceApplyResult["outcome"]["inbox_notes"],
): InboxEnsureNotesResult {
  if (!notes) throw new Error("Core did not return the Inbox Notes Page");
  return { notesPageId: notes.notes_page_id };
}

export const inboxSourceFromCore = (source: CoreInboxSource): InboxSource => {
  switch (source.kind) {
    case "github":
      return {
        kind: "github",
        externalThreadId: source.external_thread_id,
        actorLogin: source.actor_login,
        repository: source.repository,
        number: source.number,
        title: source.title,
        url: source.url,
      };
    case "automation":
      return {
        kind: "automation",
        automationId: source.automation_id,
        dispatchId: source.dispatch_id,
        projectId: source.project_id ?? null,
        label: source.label,
      };
    case "nodex":
      return {
        kind: "nodex",
        purpose: source.purpose,
        subjectSessionId: source.subject_session_id ?? null,
        subjectPageId: source.subject_page_id ?? null,
      };
    case "user":
      return { kind: "user" };
    case "agent":
      return {
        kind: "agent",
        sessionId: source.session_id ?? null,
        threadId: source.thread_id ?? null,
        runId: source.run_id ?? null,
        projectId: source.project_id ?? null,
        label: source.label,
      };
    case "command_line":
      return {
        kind: "command_line",
        projectId: source.project_id ?? null,
        label: source.label,
      };
  }
};

const locationFromCore = (location: CoreInboxLocation): InboxLocation => {
  if (location.kind === "inbox" || location.kind === "other") return { kind: location.kind };
  return {
    kind: "database",
    databaseId: location.database_id,
    databaseName: location.database_name,
    projectId: location.project_id ?? null,
    projectName: location.project_name ?? null,
  };
};

const threadStatusFromCore = (
  status: CoreThreadStatus | null | undefined,
): InboxThreadStatus | null =>
  status ? { statusType: status.status_type, activeFlags: [...status.active_flags] } : null;

export const inboxChatFromCore = (chat: CoreInboxChat): InboxChat => ({
  sessionId: chat.session_id,
  projectId: chat.project_id ?? null,
  projectName: chat.project_name ?? null,
  displayTitle: chat.display_title,
  threadId: chat.thread_id ?? null,
  executionRef: chat.execution_ref
    ? { runtimeId: chat.execution_ref.runtime_id, threadId: chat.execution_ref.thread_id }
    : null,
  status: threadStatusFromCore(chat.status),
  unread: chat.unread,
  archived: chat.archived,
});

const proposalFromCore = (proposal: CoreInboxProposal): InboxProposal => ({
  unavailableSkillNames: proposal.unavailable_skill_names ?? [],
  createdPageIds: proposal.created_page_ids ?? [],
  answeredQuestion: proposal.answered_question,
  proposalId: proposal.proposal_id,
  revision: proposal.revision,
  origin: proposal.origin,
  state: proposal.state,
  pageIds: [...proposal.page_ids],
  batchId: proposal.batch_id ?? null,
  assignedAgent: proposal.assigned_agent ?? null,
  basis: proposal.basis.map(inboxPageBasisFromCore),
  outdated: proposal.outdated,
  explicitRequest: proposal.explicit_request,
  confirmedBy: proposal.confirmed_by ?? null,
  action: inboxDispatchActionFromCore(proposal.action),
  kind: proposal.kind ?? null,
  summary: proposal.summary,
  rationale: proposal.rationale ?? null,
  producedBy: proposal.produced_by ?? null,
  targetProjectName: proposal.target_project_name ?? null,
  chat: proposal.chat ? inboxChatFromCore(proposal.chat) : null,
  failureMessage: proposal.failure_message ?? null,
  failureKind: proposal.failure_kind ?? null,
  createdAt: proposal.created_at,
  updatedAt: proposal.updated_at,
});

const batchFromCore = (batch: CoreInboxBatch): InboxBatch => {
  const action = inboxDispatchActionFromCore(batch.action);
  if (action.type !== "new_chat" && action.type !== "send_to_chat")
    throw new Error("A batch starts a chat or continues one");
  return {
    batchId: batch.batch_id,
    name: batch.name,
    origin: batch.origin,
    action,
    rationale: batch.rationale ?? null,
    producedBy: batch.produced_by ?? null,
    targetProjectName: batch.target_project_name ?? null,
    chat: batch.chat ? inboxChatFromCore(batch.chat) : null,
    members: batch.members.map(inboxPageBasisFromCore),
  };
};

export const inboxArrangeFollowUpsToCore = (
  input: InboxArrangeFollowUpsInput,
): Extract<Schemas["ProjectWorkspaceIntent"], { kind: "arrange_inbox_follow_ups" }> => {
  const { destination } = input;
  return {
    kind: "arrange_inbox_follow_ups",
    page_ids: [...input.pageIds],
    destination:
      destination.kind === "batch"
        ? { kind: "batch", batch_id: destination.batchId }
        : destination.kind === "new_batch"
          ? { kind: "new_batch", batch_id: destination.batchId, name: destination.name }
          : { kind: destination.kind },
  };
};

function projectAutomationInboxSummary(text: string): string {
  const reply = parseAutomationHeartbeatReply(text);
  return reply ? reply.body || reply.message || "" : projectAutomationHeartbeatExcerpt(text);
}

export const inboxItemFromCore = (item: CoreInboxItem): InboxItem => ({
  handback: item.handback ?? null,
  snooze: item.snooze
    ? {
        setAt: item.snooze.set_at,
        until: item.snooze.until,
      }
    : null,
  rowKind: item.row_kind,
  problem: item.problem ?? null,
  turn: item.turn ?? null,
  pageId: item.page_id,
  agent: item.agent ?? null,
  pageKey: item.page_key ?? null,
  pageStatus: item.page_status ? { id: item.page_status.id, label: item.page_status.label } : null,
  title: item.title,
  titleProvisional: item.title_provisional,
  body: item.source.kind === "automation" ? projectAutomationInboxSummary(item.body) : item.body,
  bodyTruncated: item.body_truncated,
  bodyEditable: item.body_editable,
  submittedAt: item.submitted_at,
  source: inboxSourceFromCore(item.source),
  replyToPageId: item.reply_to_page_id ?? null,
  kind: item.kind ?? null,
  important: item.important,
  place: item.place,
  movedToInbox: item.moved_to_inbox,
  batch: item.batch ? batchFromCore(item.batch) : null,
  waiting: item.waiting,
  suggestOnRequest: item.suggest_on_request ?? false,
  suggestionState: item.suggestion_state,
  suggestionError: item.suggestion_error ?? null,
  scope: inboxScopeFromCore(item.scope),
  location: locationFromCore(item.location),
  proposal: item.proposal ? proposalFromCore(item.proposal) : null,
  automationDecision: item.automation_decision
    ? {
        automationId: item.automation_decision.automation_id,
        dispatchId: item.automation_decision.dispatch_id,
        status: item.automation_decision.status,
        firstScheduledFor: item.automation_decision.first_scheduled_for_ms,
        lastScheduledFor: item.automation_decision.last_scheduled_for_ms,
        missedCount: item.automation_decision.missed_count,
        failureMessage: item.automation_decision.failure_message ?? null,
      }
    : null,
  revision: item.revision,
  basis: inboxPageBasisFromCore(item.basis),
});

export const sessionFollowUpsFromCore = (
  items: readonly Schemas["SessionFollowUp"][],
  storeEpoch: string,
): SessionFollowUps => ({
  storeEpoch,
  items: items.map((item) => ({
    pageId: item.pageId,
    pageKey: item.pageKey ?? null,
    title: item.title,
    runId: item.runId ?? null,
    submittedAt: item.submittedAt,
    status: item.status ?? null,
    state: item.state,
    basis: inboxPageBasisFromCore(item.basis),
  })),
});

/** One Activity window; a message fact's message reads as the Inbox reads its messages. */
export const activityWindowFromCore = (
  rows: Schemas["CollectionWindow_ActivityRow"],
  storeEpoch: string,
): ActivityWindow => ({
  rows: rows.items.map((row) => ({
    ...row,
    message: row.message ? inboxItemFromCore(row.message) : null,
  })),
  nextCursor: rows.next_cursor ?? null,
  projectionRevision: rows.authority.projection_revision,
  storeEpoch,
});

export const inboxSummaryFromCore = (
  summary: CoreInboxSummary,
  storeEpoch: string,
): InboxSummary => ({
  storeEpoch,
  databaseId: summary.database_id ?? null,
  notesPageId: summary.notes_page_id ?? null,
  viewId: summary.view_id ?? null,
  entryCount: summary.entry_count,
  inboxCount: summary.inbox_count,
  followUpsCount: summary.follow_ups_count,
  snoozedCount: summary.snoozed_count,
  needsDecisionCount: summary.needs_decision_count,
  pendingSuggestionCount: summary.pending_suggestion_count,
  dispatchingCount: summary.dispatching_count,
  importantCount: summary.important_count,
  important: summary.important.map((message) => ({
    pageId: message.page_id,
    title: message.title,
    submittedAt: message.submitted_at,
  })),
});

export const inboxCountsFromCore = (counts: CoreInboxCounts): InboxCounts => ({
  library: counts.library_count,
  projects: Object.fromEntries(
    counts.projects.map((project) => [project.project_id, project.inbox_count]),
  ),
  waiting: counts.waiting,
});
