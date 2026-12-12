import { getIntl, type IntlShape } from "@/lib/i18n";
import type {
  CodexConversationChildMembership,
  CodexCanonicalServerRequest,
  CodexConversationLiveRequest,
  CodexConversationSnapshot,
  CodexConversationServerRequest,
  CodexConversationTurn,
  CodexQueuedFollowUp,
  CodexQueuedFollowUpProjection,
  CodexThreadActiveFlag,
  CodexThreadStatusType,
} from "../../../lib/types";
import type {
  ThreadComposerShellModel,
  ThreadComposerShellPendingRequestModel,
  ThreadComposerShellBackgroundAgentRowModel,
} from "../thread-stage-types";
import type { OutgoingMessage } from "../../conversation-launch/outgoing-message-owner";
import {
  buildComposerQueuedFollowUpRows,
  formatPausedReason,
} from "./build-composer-follow-up-lane-model";
import {
  selectPrimaryBackgroundConversationRequest,
  selectPrimaryConversationRequest,
} from "../conversation-request-helpers";
import { isInteractiveConversationRequest } from "../../../../shared/codex-conversation-request";
import { buildBackgroundSubagentRows } from "./background-subagent-row-model";

interface ExplicitBuildComposerShellModelInput {
  threadId: string | null;
  turns: CodexConversationTurn[];
  requests: CodexConversationServerRequest[];
  canonicalRequests?: CodexCanonicalServerRequest[];
  /** Follow-ups the person sent that the chat has not shown yet. */
  outgoingFollowUps?: readonly OutgoingMessage[];
  queueVisibilityCutoff?: number;
  queuedFollowUps?: readonly CodexQueuedFollowUp[];
  queuedFollowUpProjection?: CodexQueuedFollowUpProjection;
  childMemberships: CodexConversationChildMembership[];
  /** Complete ordered descendants from the scoped Subagent Directory, when available. */
  backgroundAgentRows?: readonly ThreadComposerShellBackgroundAgentRowModel[];
  statusType: CodexThreadStatusType | null;
  statusActiveFlags: CodexThreadActiveFlag[];
  knownConversationsById: Record<string, CodexConversationSnapshot>;
  primaryRequest?: CodexConversationLiveRequest | null;
}

interface LegacyBuildComposerShellModelInput {
  conversation: CodexConversationSnapshot;
  childMemberships?: CodexConversationChildMembership[];
  backgroundAgentRows?: readonly ThreadComposerShellBackgroundAgentRowModel[];
  knownConversationsById: Record<string, CodexConversationSnapshot>;
  primaryRequest?: CodexConversationLiveRequest | null;
}

export type BuildComposerShellModelInput =
  | ExplicitBuildComposerShellModelInput
  | LegacyBuildComposerShellModelInput;

function normalizeBuildComposerShellModelInput(
  input: BuildComposerShellModelInput,
): ExplicitBuildComposerShellModelInput {
  if ("conversation" in input) {
    return {
      threadId: input.conversation.threadId,
      turns: input.conversation.turns,
      requests: input.conversation.requests,
      canonicalRequests: input.conversation.canonicalRequests,
      queuedFollowUps: [...input.conversation.queuedFollowUps.entries],
      queuedFollowUpProjection: input.conversation.queuedFollowUps,
      childMemberships: input.childMemberships ?? [],
      backgroundAgentRows: input.backgroundAgentRows,
      statusType: input.conversation.statusType,
      statusActiveFlags: input.conversation.statusActiveFlags,
      knownConversationsById: input.knownConversationsById,
      primaryRequest: input.primaryRequest,
    };
  }

  return input;
}

function resolveRequestItem(
  turns: readonly CodexConversationTurn[],
  request: ThreadComposerShellPendingRequestModel["request"] | null,
) {
  if (!request) return null;
  const turn = turns.find((candidate) => candidate.turnId === request.turnId);
  if (!turn) return null;
  return turn.items.find((item) => item.itemId === request.itemId) ?? null;
}

function resolveBackgroundRequest(
  rows: readonly ThreadComposerShellBackgroundAgentRowModel[],
  childMemberships: readonly CodexConversationChildMembership[],
  knownConversationsById: Record<string, CodexConversationSnapshot>,
): ThreadComposerShellPendingRequestModel | null {
  const membershipsById = new Map(
    childMemberships.map((membership) => [membership.threadId, membership]),
  );
  // Directory order decides precedence; snapshot residency must not reorder agents.
  for (const row of rows) {
    const childConversation = knownConversationsById[row.conversationId];
    const pending = membershipsById.get(row.conversationId)?.pendingRequest;
    const request =
      pending !== undefined &&
      (pending === null || isInteractiveConversationRequest(pending.request))
        ? (pending?.request ?? null)
        : selectPrimaryBackgroundConversationRequest(childConversation ?? null);
    if (!isInteractiveConversationRequest(request)) {
      continue;
    }

    return {
      request,
      conversationId: row.conversationId,
      surface: "backgroundThread",
      actorName:
        row.displayName.trim() && row.displayName !== row.conversationId
          ? row.displayName
          : getIntl().formatMessage({
              id: "conversation.buildComposerShellModel.agent",
              defaultMessage: "Agent",
            }),
      requestItem:
        pending?.request === request
          ? (pending?.requestItem ?? null)
          : resolveRequestItem(childConversation?.turns ?? [], request),
    };
  }

  return null;
}

export function buildComposerShellModel(
  input: BuildComposerShellModelInput,
  intl: IntlShape = getIntl(),
): ThreadComposerShellModel {
  const normalized = normalizeBuildComposerShellModelInput(input);
  const queuedFollowUpProjection = normalized.queuedFollowUpProjection ?? {
    status: "ready",
    ledgerRevision: 0,
    projectionRevision: 0,
    entries: normalized.queuedFollowUps ?? [],
    inFlightFollowUpId: null,
    editingFollowUpId: null,
    error: null,
  };

  if (!normalized.threadId) {
    return {
      activeRequest: null,
      backgroundRequest: null,
      queuedFollowUpRows: [],
      backgroundAgentRows: [],
      showRequestCards: false,
      showComposer: true,
    };
  }

  const activeRequest =
    normalized.primaryRequest !== undefined &&
    (normalized.primaryRequest === null ||
      isInteractiveConversationRequest(normalized.primaryRequest))
      ? normalized.primaryRequest
      : selectPrimaryConversationRequest({
          threadId: normalized.threadId,
          projectId: null,
          turns: normalized.turns,
          canonicalRequests: normalized.canonicalRequests,
          requests: normalized.requests,
        });
  const backgroundAgentRows =
    normalized.backgroundAgentRows ??
    buildBackgroundSubagentRows({
      childMemberships: normalized.childMemberships,
      knownConversationsById: normalized.knownConversationsById,
      parentTurns: normalized.turns,
    });
  const backgroundRequest = resolveBackgroundRequest(
    backgroundAgentRows,
    normalized.childMemberships,
    normalized.knownConversationsById,
  );

  const showRequestCards = activeRequest !== null || backgroundRequest !== null;

  return {
    activeRequest: isInteractiveConversationRequest(activeRequest)
      ? {
          request: activeRequest,
          conversationId: normalized.threadId,
          surface: "activeThread",
          requestItem: resolveRequestItem(normalized.turns, activeRequest),
        }
      : null,
    backgroundRequest,
    queuedFollowUpRows: buildComposerQueuedFollowUpRows(
      queuedFollowUpProjection,
      intl,
      normalized.outgoingFollowUps,
      normalized.queueVisibilityCutoff,
    ),
    queuedFollowUpStatus: queuedFollowUpProjection.status,
    queuedFollowUpPause:
      queuedFollowUpProjection.pause?.kind === "held"
        ? {
            kind: "held",
            reason: formatPausedReason(queuedFollowUpProjection.pause.reason, intl) ?? "",
          }
        : queuedFollowUpProjection.pause,
    queuedFollowUpLedgerRevision: queuedFollowUpProjection.ledgerRevision,
    queuedFollowUpError: queuedFollowUpProjection.error,
    queuedFollowUpHasNextPage: queuedFollowUpProjection.hasNextPage,
    queuedFollowUpHasPreviousPage: queuedFollowUpProjection.hasPreviousPage,
    hasInterruptedQueuedFollowUps: queuedFollowUpProjection.entries.some(
      (entry) => entry.pause?.kind === "interrupted",
    ),
    backgroundAgentRows: [...backgroundAgentRows],
    showRequestCards,
    showComposer: !showRequestCards,
  };
}
