import type { components } from "@nodex/core-protocol";
import * as Effect from "effect/Effect";
import { InboxApplication } from "../../host/inbox-application/InboxApplication";
import {
  isSettleableTurnReason,
  type InboxDispatchAction,
  type InboxFollowUpDestination,
  type InboxTurnDecision,
} from "../../shared/inbox";
import { snoozedUntilForAgent, snoozeEndFromAgent } from "../../shared/chat-snooze";
import type { InboxDecisionItem } from "../../shared/nodex-app-tools/inbox-schema";
import { CoreResponseError } from "../core-client/core-response-error";
import {
  inboxDecisionFromCore,
  inboxDispatchActionFromCore,
  inboxPageBasisFromCore,
} from "../core-client/inbox-adapter";
import { CoreModules } from "../core-runtime/CoreModules";
import { createStableOperationId } from "../core-runtime/operation-identity";
import { deriveSessionDispatchIdentity } from "./session-dispatch-identity";

type InboxRow = components["schemas"]["ProjectWorkspaceInboxItem"];
type Provenance = components["schemas"]["AgentTurnProvenance"];

const excerpt = (text: string, limit: number) => {
  if (text.length <= limit) return text;
  const end = text.charCodeAt(limit - 1);
  return `${text.slice(0, end >= 0xd800 && end <= 0xdbff ? limit - 1 : limit)}…`;
};

const proposalForAgent = (proposal: NonNullable<InboxRow["proposal"]>) => {
  const { action } = proposal;
  const prompt = "prompt" in action ? excerpt(action.prompt, 1200) : null;
  return {
    proposalId: proposal.proposal_id,
    revision: proposal.revision,
    state: proposal.state,
    outdated: proposal.outdated,
    action: action.type,
    summary: excerpt(proposal.summary, 350),
    prompt,
    promptTruncated: "prompt" in action && action.prompt.length > 1200,
    target: {
      projectId: "project_id" in action ? action.project_id : (proposal.chat?.project_id ?? null),
      projectName: proposal.target_project_name ?? proposal.chat?.project_name ?? null,
      sessionId: "session_id" in action ? action.session_id : (proposal.chat?.session_id ?? null),
      sessionTitle: proposal.chat ? excerpt(proposal.chat.display_title, 200) : null,
      parentPageId: "parent_page_id" in action ? action.parent_page_id : null,
      until: action.type === "snooze" ? action.snoozed_until : null,
    },
    basis: proposal.basis.map(({ page_id, content_hash }) => ({
      pageId: page_id,
      contentHash: content_hash,
    })),
  };
};

export const inboxRowForAgent = (row: InboxRow) => {
  const turn = row.turn;
  const advice = turn?.advice;
  return {
    pageId: row.page_id,
    pageKey: row.page_key ?? null,
    rowKind: row.row_kind,
    title: excerpt(row.title, 200),
    body: excerpt(row.body, 1200),
    bodyTruncated: row.body_truncated || row.body.length > 1200,
    source: row.source,
    projectId: row.scope.kind === "project" ? row.scope.project_id : null,
    important: row.important,
    place: row.place,
    batch: row.batch
      ? {
          batchId: row.batch.batch_id,
          name: row.batch.name,
          pageIds: row.batch.members.map(({ page_id }) => page_id),
          action: row.batch.action.type,
          projectId: "project_id" in row.batch.action ? row.batch.action.project_id : null,
          sessionId: "session_id" in row.batch.action ? row.batch.action.session_id : null,
        }
      : null,
    snoozedUntil: snoozedUntilForAgent(row.snooze ?? null),
    suggestionState: row.suggestion_state,
    suggestionError: row.suggestion_error ? excerpt(row.suggestion_error, 350) : null,
    ...(row.row_kind === "intake"
      ? {
          basis: { pageId: row.basis.page_id, contentHash: row.basis.content_hash },
          proposal: row.proposal ? proposalForAgent(row.proposal) : null,
        }
      : {}),
    ...(turn
      ? {
          turn: {
            reason: turn.turn.reason ?? null,
            episode: turn.turn.episode,
            options: turn.options,
            activeChat: turn.active_chat
              ? {
                  sessionId: turn.active_chat.session_id,
                  title: excerpt(turn.active_chat.display_title, 200),
                  status: turn.execution_state ?? turn.active_chat.status?.status_type ?? null,
                }
              : null,
            pullRequestUrl: turn.pull_request_url ?? null,
            advice: advice
              ? {
                  adviceId: advice.advice_id,
                  action:
                    advice.action?.type === "reply"
                      ? { ...advice.action, body: excerpt(advice.action.body, 1200) }
                      : (advice.action ?? null),
                  summary: excerpt(advice.summary, 350),
                }
              : null,
          },
        }
      : {}),
  };
};

class InboxDecisionError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export const inboxToolError = (error: { readonly message: string; readonly cause?: unknown }) => {
  if (error instanceof InboxDecisionError) return { code: error.code, message: error.message };
  const response =
    error.cause instanceof CoreResponseError
      ? error.cause
      : error.cause instanceof Error && error.cause.cause instanceof CoreResponseError
        ? error.cause.cause
        : null;
  if (response?.coreError)
    return { code: response.coreError.code, message: response.coreError.message };
  return { code: "inbox_unavailable", message: error.message };
};

export const makeInboxDecisions = Effect.gen(function* () {
  const core = yield* CoreModules;
  const inbox = yield* InboxApplication;

  const execute = Effect.fn("InboxDecisionAppTools.execute")(function* (
    { pageId, decision }: InboxDecisionItem,
    operationId: string,
    issuedAt: number,
  ) {
    const snapshot = yield* core.workspace.read(
      { kind: "inbox_entry", page_id: pageId },
      undefined,
      null,
    );
    const item = snapshot.value.kind === "inbox_entry" ? snapshot.value.item : null;
    if (!item || (item.row_kind !== "intake" && item.row_kind !== "turn"))
      return yield* Effect.fail(
        new InboxDecisionError(
          "inbox_row_unavailable",
          "This Page has no actionable Inbox row for the person.",
        ),
      );

    const turnEpisode = "episode" in decision ? decision.episode : undefined;
    if (item.row_kind === "turn") {
      if (!turnEpisode || turnEpisode !== item.turn?.turn.episode || !("episode" in decision))
        return yield* Effect.fail(
          new InboxDecisionError(
            "conflict",
            "This decision needs the current Turn episode. Read the Inbox again.",
          ),
        );
      let choice: InboxTurnDecision;
      let adviceId: string | null = null;
      const reason = item.turn.turn.reason;
      switch (decision.type) {
        case "confirm": {
          const advice = item.turn.advice;
          if (!advice?.action || advice.advice_id !== decision.adviceId)
            return yield* Effect.fail(
              new InboxDecisionError(
                "conflict",
                "This advice is no longer available. Read the Inbox again.",
              ),
            );
          adviceId = advice.advice_id;
          choice =
            advice.action.type === "snooze"
              ? { type: "snooze", until: advice.action.snoozed_until }
              : advice.action;
          break;
        }
        case "reply":
          choice = { type: "reply", body: decision.body };
          break;
        case "snooze":
          choice = { type: "snooze", until: snoozeEndFromAgent(decision.until) };
          break;
        default:
          choice = { type: decision.type };
      }
      if (choice.type === "accept" && reason !== "review" && reason !== "reply")
        return yield* Effect.fail(
          new InboxDecisionError(
            "invalid_decision",
            "Only review and reply Turns can be accepted.",
          ),
        );
      if (choice.type === "settle" && !isSettleableTurnReason(reason))
        return yield* Effect.fail(
          new InboxDecisionError("invalid_decision", "Only reply and failed Turns can be settled."),
        );
      if (choice.type === "start" && reason !== "ready_to_start")
        return yield* Effect.fail(
          new InboxDecisionError("invalid_decision", "This Turn is not ready to start."),
        );
      // The same Turn owner the Inbox uses, so fences, advice and Activity match.
      return (yield* inbox.decideTurn({
        operationId,
        pageId,
        episode: turnEpisode,
        adviceId,
        decision: choice,
      })).apply;
    }
    if (turnEpisode)
      return yield* Effect.fail(
        new InboxDecisionError("conflict", "This Page is an Inbox message. Read the Inbox again."),
      );

    const pageIds = [pageId];
    const storeEpoch = snapshot.store_epoch;
    if (decision.type === "todo") return (yield* inbox.keep({ pageIds }, operationId)).apply;
    if (decision.type === "done") return (yield* inbox.markDone({ pageIds }, operationId)).apply;
    if (decision.type === "wake") return (yield* inbox.wake({ pageIds }, operationId)).apply;
    if (decision.type === "snooze") {
      const until = snoozeEndFromAgent(decision.until);
      if (until === null)
        return yield* Effect.fail(
          new InboxDecisionError(
            "invalid_decision",
            "A message needs a time to come back. Add it to Todo to hold it without one.",
          ),
        );
      return (yield* inbox.snoozeRow({ pageId, episode: null, until }, operationId)).apply;
    }

    const destination = followUpDestination(decision, () =>
      deriveSessionDispatchIdentity(operationId, "inbox-batch", issuedAt),
    );
    if (destination)
      return (yield* inbox.arrangeFollowUps(
        {
          pageIds:
            decision.type === "new_batch"
              ? [...new Set([pageId, ...decision.withPageIds])]
              : pageIds,
          destination,
        },
        operationId,
      )).apply;

    const identity = {
      operationId,
      sessionId: deriveSessionDispatchIdentity(operationId, "inbox-session", issuedAt),
    };
    if (decision.type === "confirm" && "proposalId" in decision) {
      const proposal = item.proposal;
      if (
        proposal?.state !== "open" ||
        proposal.proposal_id !== decision.proposalId ||
        proposal.revision !== decision.revision
      )
        return yield* Effect.fail(
          new InboxDecisionError("conflict", "The proposal has changed. Read the Inbox again."),
        );
      const prepared = yield* inbox.prepareConfirmation(
        {
          kind: "proposal",
          storeEpoch,
          proposalId: decision.proposalId,
          expectedRevision: decision.revision,
          basis: proposal.basis.map(({ page_id, content_hash }) => ({
            pageId: page_id,
            contentHash: content_hash,
          })),
        },
        identity,
      );
      if (prepared.kind === "proposal") {
        const { kind: _kind, ...confirmation } = prepared;
        return (yield* inbox.confirm(confirmation)).apply;
      }
    }

    const batch = decision.type === "start_batch" ? item.batch : null;
    if (decision.type === "start_batch" && !batch?.members.length)
      return yield* Effect.fail(
        new InboxDecisionError("invalid_decision", "This message is not in a batch."),
      );
    const projectId = item.scope.kind === "project" ? item.scope.project_id : null;
    const action = batch
      ? batchAction(decision, inboxDispatchActionFromCore(batch.action))
      : directAction(decision, projectId);
    if (!action)
      return yield* Effect.fail(
        new InboxDecisionError("invalid_decision", "This decision does not apply to a message."),
      );
    const prepared = yield* inbox.prepareConfirmation(
      {
        kind: "direct",
        storeEpoch,
        pageIds: batch ? batch.members.map(({ page_id }) => page_id) : pageIds,
        action,
        basis: batch
          ? batch.members.map(inboxPageBasisFromCore)
          : [{ pageId, contentHash: item.basis.content_hash }],
      },
      identity,
    );
    if (prepared.kind !== "direct")
      return yield* Effect.fail(
        new InboxDecisionError("inbox_unavailable", "The Host could not prepare this decision."),
      );
    const { kind: _kind, ...dispatch } = prepared;
    return (yield* inbox.dispatch({
      ...dispatch,
      proposalId: deriveSessionDispatchIdentity(operationId, "inbox-proposal", issuedAt),
    })).apply;
  });

  const receipt = Effect.fn("InboxDecisionAppTools.receipt")(function* (
    provenance: Provenance,
    operationId: string,
  ) {
    const snapshot = yield* core.workspace.read(
      {
        kind: "agent_inbox",
        provenance,
        read: { kind: "decision_receipt", operation_id: operationId },
      },
      undefined,
      null,
    );
    return snapshot.value.kind === "inbox_decision_receipt" ? (snapshot.value.value ?? null) : null;
  });

  return Effect.fn("InboxDecisionAppTools.decide")(function* (
    item: InboxDecisionItem,
    index: number,
    parent: { operationId: string; acceptedAtMs: number },
    provenance: Provenance,
  ) {
    const operationId = createStableOperationId("app.inbox-decision", parent.acceptedAtMs, [
      parent.operationId,
      index,
    ]);
    const identity = { pageId: item.pageId, operationId };
    const before = yield* receipt(provenance, operationId).pipe(Effect.result);
    if (before._tag === "Failure")
      return { ...identity, ok: false as const, error: inboxToolError(before.failure) };
    if (before.success) return { ...identity, ...decisionResult(before.success, true) };

    const applied = yield* execute(item, operationId, parent.acceptedAtMs).pipe(Effect.result);
    if (applied._tag === "Success")
      return {
        ...identity,
        ...decisionResult(applied.success.outcome, applied.success.receipt.duplicate),
      };
    // A concurrent retry can commit while preparation is reading the row.
    const after = yield* receipt(provenance, operationId).pipe(Effect.orElseSucceed(() => null));
    if (after) return { ...identity, ...decisionResult(after, true) };
    return { ...identity, ok: false as const, error: inboxToolError(applied.failure) };
  });
});

const decisionResult = (
  outcome: components["schemas"]["ProjectWorkspaceCommitValue"],
  replay: boolean,
) => ({
  ok: true as const,
  sessionIds: outcome.affected_session_ids,
  ...inboxDecisionFromCore(outcome),
  ...(replay ? { replay: true } : {}),
});

function followUpDestination(
  decision: InboxDecisionItem["decision"],
  batchId: () => string,
): InboxFollowUpDestination | null {
  switch (decision.type) {
    case "to_inbox":
      return { kind: "inbox" };
    case "to_follow_ups":
      return { kind: "follow_ups" };
    case "ungroup":
      return { kind: "ungrouped" };
    case "batch":
      return { kind: "batch", batchId: decision.batchId };
    case "new_batch":
      return { kind: "new_batch", batchId: batchId(), name: decision.name };
    default:
      return null;
  }
}

/** The batch's own advice, with what the caller changed. */
function batchAction(
  decision: InboxDecisionItem["decision"],
  advised: InboxDispatchAction,
): InboxDispatchAction | null {
  if (decision.type !== "start_batch" || !("prompt" in advised)) return null;
  const prompt = decision.prompt ?? advised.prompt;
  if (decision.sessionId)
    return { type: "send_to_chat", sessionId: decision.sessionId, prompt, additions: [] };
  if (decision.projectId !== undefined)
    return {
      type: "new_chat",
      projectId: decision.projectId,
      prompt,
      agent: advised.type === "new_chat" ? advised.agent : null,
      additions: [],
    };
  return { ...advised, prompt };
}

function directAction(
  decision: InboxDecisionItem["decision"],
  projectId: string | null,
): InboxDispatchAction | null {
  switch (decision.type) {
    case "new_chat":
      return {
        type: "new_chat",
        prompt: decision.prompt,
        projectId: decision.projectId === undefined ? projectId : decision.projectId,
        agent: null,
        skills: [],
        additions: [],
      };
    case "send_to_chat":
    case "fork_chat":
      return {
        type: decision.type,
        sessionId: decision.sessionId,
        prompt: decision.prompt,
        skills: [],
        additions: [],
      };
    case "notes":
      return { type: "save_to_notes", parentPageId: decision.parentPageId ?? null };
    case "move":
      return { type: "move_to_project", projectId: decision.projectId };
    default:
      return null;
  }
}
