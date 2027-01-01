import { inboxActionSkills, inboxMessageOpenToEdit } from "../../shared/inbox";
import type { InboxEntry, InboxProposalAction, IntakeEntry } from "@nodex/mobile-protocol";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { fileSource, parseFileSource } from "../../shared/file-resources";
import {
  composeMessageEdit,
  composeMessageText,
  messageDraftOf,
  messageImageBlock,
} from "../../shared/message-content";
import { encodeBoundedOperationId, isBoundedOperationId } from "../../shared/operation-identity";
import { isUuidV7 } from "../../shared/uuid-v7";
import {
  inboxDispatchRetryable,
  inboxNewChatAction,
  type InboxAgentChoice,
  type InboxItem,
  type InboxPreparedConfirmation,
  type InboxProposal,
} from "../../shared/inbox";
import { inboxAgentChoiceOf } from "../../shared/inbox-assignment";
import { InboxEditInputSchema, InboxSendInputSchema } from "../../shared/schemas/inbox";
import { CoreAuthority } from "../../main/core-runtime/CoreAuthority";
import { CoreModuleResponseError } from "../../main/core-client/core-client";
import { CoreRuntimeError } from "../../main/core-runtime/CoreRuntimeError";
import {
  InboxApplication,
  type InboxApplicationError,
} from "../inbox-application/InboxApplication";
import { nativeInboxReplyUnavailableReason } from "../inbox-application/inbox-replies";
import { PhoneFiles } from "../../main/platform/node/PhoneFiles";
import {
  capabilityUnavailable,
  invalid,
  missing,
  rpcError,
  unavailable,
  type MobileHandlers,
} from "./rpc";
import type { makeMobileFiles } from "./files";

export const mobileAgentChoice = (
  choice: NonNullable<Parameters<MobileHandlers["chats.start"]>[0]["agent"]>,
): InboxAgentChoice => ({
  instanceId: choice.providerInstanceId,
  model: choice.model,
  reasoningEffort: choice.reasoningEffort ?? null,
  serviceTier: null,
});

const projectAction = (
  {
    action,
    assignedAgent,
    targetProjectName,
    chat,
  }: Pick<InboxProposal, "action" | "targetProjectName" | "chat"> &
    Partial<Pick<InboxProposal, "assignedAgent">>,
  item: InboxItem,
): InboxProposalAction | null => {
  switch (action.type) {
    case "snooze":
      return { type: "snooze", snoozedUntil: action.snoozedUntil };
    // This proposal action is not in the phone wire contract.
    case "mark_done":
      return null;
    case "keep":
      return { type: "keep" };
    case "save_to_notes":
      return { type: "save_to_notes", parentPageId: action.parentPageId };
    case "new_chat": {
      const agent = action.agent ?? (assignedAgent ? inboxAgentChoiceOf(assignedAgent) : null);
      return {
        type: action.type,
        projectId: action.projectId,
        projectName: targetProjectName,
        prompt: action.prompt,
        additions: [...action.additions],
        skills: [...(action.skills ?? [])],
        agent: agent?.model
          ? {
              providerInstanceId: agent.instanceId,
              model: agent.model,
              reasoningEffort: agent.reasoningEffort,
            }
          : null,
      };
    }
    case "fork_chat":
    case "send_to_chat":
      return {
        ...(action.type === "fork_chat" ? { newWorktree: action.newWorktree } : {}),
        type: action.type,
        sessionId: action.sessionId,
        chatTitle: chat?.displayTitle ?? null,
        prompt: action.prompt,
        additions: [...action.additions],
        skills: [...(action.skills ?? [])],
      };
    case "move_to_project":
      return { type: action.type, projectId: action.projectId, projectName: targetProjectName };
    case "plan":
      return {
        type: "plan",
        summary: action.summary,
        steps: action.steps.map(({ key, title, body, projectId, blockedBy }) => ({
          key,
          title,
          body,
          projectId,
          blockedBy: [...blockedBy],
        })),
      };
    case "execute_decision":
      return {
        type: action.type,
        decisionId: action.decisionId,
        name: item.source.kind === "automation" ? item.source.label : null,
      };
  }
};

/** Connected native chats retain their desktop execution owner. */
export const projectTurnReplyCapability = (
  chat: NonNullable<InboxItem["turn"]>["active_chat"],
): Extract<InboxEntry, { rowKind: "turn" }>["turn"]["replyCapability"] => {
  const reason = nativeInboxReplyUnavailableReason(chat);
  return reason ? { kind: "unavailable", reason } : { kind: "available" };
};

export const projectInboxEntry = (item: InboxItem): InboxEntry => {
  const source = {
    ...item.source,
    label:
      item.source.kind === "user"
        ? null
        : item.source.kind === "nodex"
          ? "Nodex"
          : item.source.kind === "github"
            ? item.source.repository
            : item.source.label,
  };
  const base = {
    id: item.pageId,
    pageId: item.pageId,
    pageKey: item.pageKey,
    title: item.title,
    titleProvisional: item.titleProvisional,
    body: item.body,
    bodyTruncated: item.bodyTruncated,
    submittedAt: item.submittedAt,
    source,
    scope: item.scope,
    revision: item.revision,
  };
  if (item.rowKind === "problem") {
    const problem = item.problem;
    if (!problem) throw new Error("Problem row is missing its Problem");
    return {
      ...base,
      id: problem.id,
      pageId: problem.page_id ?? null,
      rowKind: "problem",
      problem: {
        id: problem.id,
        fix: problem.fix,
        sourceId: problem.source_id ?? null,
        capability:
          problem.fix === "retry"
            ? { kind: "available" }
            : {
                kind: "unavailable",
                reason:
                  problem.fix === "reconnect"
                    ? "Reconnect this Source in desktop Settings."
                    : problem.fix === "open_automation"
                      ? "Open this Automation on your desktop."
                      : "Open this Page on your desktop.",
              },
      },
    };
  }
  if (item.rowKind === "turn") {
    if (!item.turn) throw new Error("Turn row is missing its episode");
    const turn = item.turn;
    return {
      ...base,
      rowKind: "turn",
      snooze: item.snooze ? { ...item.snooze } : null,
      turn: {
        episode: turn.turn.episode,
        reason: turn.turn.reason ?? null,
        since: turn.turn.since,
        options: [...turn.options],
        replyCapability: projectTurnReplyCapability(turn.active_chat),
        chatSessionId: turn.active_chat?.session_id ?? null,
        pullRequestUrl: turn.pull_request_url ?? null,
        deliveryError: turn.delivery_error ?? null,
      },
    };
  }
  if (item.rowKind === "answer")
    return {
      ...base,
      rowKind: "answer",
      chatSessionId: item.source.kind === "nodex" ? item.source.subjectSessionId : null,
    };
  // A batch is started from the batch, so its members carry none of its advice.
  const own = item.batch ? null : item.proposal;
  const proposalAction = own ? projectAction(own, item) : null;
  const batchAction = item.batch ? projectAction(item.batch, item) : null;
  return {
    ...base,
    rowKind: "intake",
    snooze: item.snooze ? { ...item.snooze } : null,
    important: item.important,
    waiting: item.waiting,
    kind: item.kind ?? item.proposal?.kind ?? null,
    status: item.pageStatus?.id ?? null,
    suggestion: {
      // A follow-up waits for enough others to group with; nothing is looking at it yet.
      state:
        item.place === "follow_ups" && item.suggestionState === "waiting"
          ? "none"
          : item.suggestionState,
      error: item.suggestionError,
    },
    proposal:
      own && proposalAction
        ? {
            proposalId: own.proposalId,
            revision: own.revision,
            state: own.state,
            outdated: own.outdated,
            summary: own.summary,
            rationale: own.rationale,
            origin: own.origin,
            producedBy: own.producedBy,
            action: proposalAction,
            failureMessage: own.failureMessage,
            failureKind: own.failureKind,
            retryable: own.state === "failed" && inboxDispatchRetryable(own),
          }
        : null,
    batch:
      item.batch && batchAction
        ? {
            id: item.batch.batchId,
            name: item.batch.name,
            rationale: item.batch.rationale,
            pageIds: item.batch.members.map((member) => member.pageId),
            action: batchAction,
          }
        : null,
    chatSessionId: item.proposal?.chat?.sessionId ?? null,
    edit: null,
  };
};

const messageEdit = (item: InboxItem): IntakeEntry["edit"] => {
  if (!inboxMessageOpenToEdit(item)) return null;
  if (!item.bodyEditable || item.bodyTruncated)
    return { kind: "unavailable", reason: "Edit this message’s Page on your desktop." };
  const { text, fileIds } = messageDraftOf(item.body);
  return {
    kind: "available",
    draft: { basis: item.basis.contentHash, text, fileRefs: fileIds.map(fileSource) },
  };
};

/** One message whole, with what an edit of it starts from. */
export const projectInboxMessage = (item: InboxItem): InboxEntry => {
  const entry = projectInboxEntry(item);
  return entry.rowKind === "intake" ? { ...entry, edit: messageEdit(item) } : entry;
};

const coreRefusal = ({ cause: failure }: InboxApplicationError) => {
  const cause = Schema.is(CoreRuntimeError)(failure) ? failure.cause : failure;
  return cause instanceof CoreModuleResponseError ? cause.coreError : null;
};

const reject = (error: InboxApplicationError) => {
  if (error.mayHaveCommitted)
    return unavailable("The change may already be saved. Retry to check it.");
  const refusal = coreRefusal(error);
  if (refusal) {
    const code =
      refusal.recovery.kind === "inbox_snooze_time_passed"
        ? "inbox_snooze_time_passed"
        : "rejected";
    return rpcError(code, refusal.message, refusal.retryable);
  }
  if (error.operation === "request-suggestion" && error.cause === null)
    return rpcError("rejected", error.message);
  return unavailable("The Inbox is temporarily unavailable.");
};

/** A phone sees the mapped reason; anything unexpected also reaches the Host's log. */
const refusedAs =
  (reason: typeof reject) =>
  <A, R>(task: Effect.Effect<A, InboxApplicationError, R>) =>
    task.pipe(
      Effect.tapError((error) =>
        Effect.logWarning(`Mobile Inbox ${error.operation} failed: ${error.message}`),
      ),
      Effect.mapError(reason),
    );
const refused = refusedAs(reject);

const readFailure = (error: InboxApplicationError) =>
  coreRefusal(error)?.code === "not_found"
    ? missing("This Inbox message is unavailable.")
    : reject(error);

/** Core would take the edit from the message's current text; the same edit never succeeds again. */
const editFailure = (error: InboxApplicationError) => {
  const refusal = error.mayHaveCommitted ? null : coreRefusal(error);
  return refusal?.retryable && (refusal.code === "conflict" || refusal.code === "revision_conflict")
    ? rpcError("conflict", "This message changed after you started editing it.")
    : reject(error);
};

export const inboxBody = (text: string, fileIds: readonly string[]) =>
  composeMessageText(text, fileIds.map(messageImageBlock));

export const mobileOperationId = (scope: string, id: string, issuedAt?: number): string | null => {
  if (isBoundedOperationId(id)) return id;
  if (!isUuidV7(id)) return null;
  const timestamp = Number.parseInt(id.slice(0, 8) + id.slice(9, 13), 16);
  if (issuedAt !== undefined && (!Number.isSafeInteger(issuedAt) || issuedAt !== timestamp))
    return null;
  return encodeBoundedOperationId(scope, timestamp, id);
};

/** Of the Pages a phone asks about, the ones whose Turn is still its Member's. */
export const memberTurns =
  (inbox: Pick<InboxApplication["Service"], "entry">): MobileHandlers["inbox.turns"] =>
  ({ pageIds }) =>
    Effect.forEach(
      [...new Set(pageIds)],
      // Core shows a Page's Turn only to the Member whose move it is, and only while it is current.
      (pageId) =>
        inbox.entry(pageId).pipe(Effect.map((item) => (item?.rowKind === "turn" ? [pageId] : []))),
      { concurrency: 4 },
    ).pipe(
      Effect.map((turns) => ({ pageIds: turns.flat() })),
      Effect.mapError(reject),
    );

export const makeMobileInbox = Effect.fn("MobileInbox.make")(function* (
  files: Pick<Effect.Success<typeof makeMobileFiles>, "captureImages">,
) {
  const inbox = yield* InboxApplication;
  const authority = yield* CoreAuthority;
  const platform = yield* PhoneFiles;
  const lane = yield* Semaphore.make(1);
  const prepared = new Map<string, { fingerprint: string; input: InboxPreparedConfirmation }>();

  const submitPrepared = (prepared: InboxPreparedConfirmation) => {
    if (prepared.kind === "proposal") {
      const { kind: _kind, ...input } = prepared;
      return inbox.confirm(input);
    }
    const { kind: _kind, ...input } = prepared;
    return inbox.dispatch(input);
  };

  const capture: MobileHandlers["inbox.capture"] = (input) =>
    Effect.gen(function* () {
      const operationId = mobileOperationId(
        "mobile.inbox.capture",
        input.operationId,
        input.issuedAt,
      );
      if (!operationId) return yield* Effect.fail(invalid("The capture identity is invalid."));
      const ids = yield* files.captureImages(input.fileRefs);
      const scope =
        input.scope.kind !== "project"
          ? { kind: "library" as const }
          : { kind: "project" as const, projectId: input.scope.projectId };
      const parsed = InboxSendInputSchema.safeParse({
        operationId,
        pageId: input.pageId,
        documentId: input.documentId,
        issuedAt: input.issuedAt,
        scope,
        storeEpoch: authority.identity.storeEpoch,
        body: inboxBody(input.text, ids),
      });
      if (!parsed.success)
        return yield* Effect.fail(invalid("The Inbox message is invalid or too long."));
      const result = yield* inbox.send(parsed.data).pipe(refused);
      if (result.value.state === "deleted")
        return yield* Effect.fail(missing("This Inbox message was deleted."));
      return { pageId: result.value.pageId };
    });

  const edit: MobileHandlers["inbox.edit"] = (input) =>
    Effect.gen(function* () {
      const operationId = mobileOperationId("mobile.inbox.edit", input.operationId);
      if (!operationId) return yield* Effect.fail(invalid("The edit identity is invalid."));
      // The message's own images are written back even when one can no longer be read. Core refuses
      // an original that is not the message's, so naming one there admits nothing.
      const kept = new Set(messageDraftOf(input.originalBody).fileIds.map(fileSource));
      const added = input.fileRefs.filter((ref) => !kept.has(ref));
      const addedIds = yield* files.captureImages(added);
      const idOf = new Map(added.map((ref, index) => [ref, addedIds[index]]));
      const fileIds = input.fileRefs.flatMap((ref) => idOf.get(ref) ?? parseFileSource(ref) ?? []);
      const parsed = InboxEditInputSchema.safeParse({
        pageId: input.entryId,
        basis: { pageId: input.entryId, contentHash: input.basis },
        originalBody: input.originalBody,
        body: composeMessageEdit(input.originalBody, input.text, fileIds),
      });
      if (!parsed.success)
        return yield* Effect.fail(invalid("The Inbox message is empty or too long."));
      yield* inbox.edit(parsed.data, operationId).pipe(refusedAs(editFailure));
      return {};
    });

  const confirm = (input: Parameters<MobileHandlers["inbox.decide"]>[0], operationId: string) =>
    lane.withPermits(1)(
      Effect.gen(function* () {
        const decision = input.decision;
        if (
          decision.type !== "accept" &&
          decision.type !== "start_chat" &&
          decision.type !== "start_batch"
        )
          return yield* Effect.fail(invalid("This decision cannot start a dispatch."));
        const fingerprint = platform.contentFingerprint(
          Buffer.from(
            JSON.stringify([
              input.entryId,
              decision.type === "accept"
                ? [
                    decision.proposalId,
                    decision.revision,
                    decision.keptSkillNames?.toSorted(),
                    decision.snoozedUntil,
                  ]
                : decision.type === "start_batch"
                  ? [decision.batchId, decision.pageIds.toSorted()]
                  : [
                      decision.projectId,
                      decision.prompt,
                      decision.agent?.providerInstanceId,
                      decision.agent?.model,
                      decision.agent?.reasoningEffort ?? null,
                    ],
            ]),
          ),
        );
        const saved = prepared.get(operationId);
        if (saved && saved.fingerprint !== fingerprint)
          return yield* Effect.fail(
            rpcError("conflict", "This decision identity has already been used."),
          );
        let frozen = saved?.input;
        if (!frozen) {
          const { item, storeEpoch } = yield* inbox
            .message(input.entryId)
            .pipe(Effect.mapError(readFailure));
          const sessionId = platform.stableId("mobile-inbox-session", operationId);
          if (decision.type === "accept") {
            const proposal = item.proposal;
            if (
              !proposal ||
              proposal.proposalId !== decision.proposalId ||
              proposal.revision !== decision.revision
            )
              return yield* Effect.fail(
                rpcError("rejected", "Review the current suggestion before accepting it."),
              );
            if (proposal.outdated)
              return yield* Effect.fail(
                rpcError(
                  "rejected",
                  "This message changed. Review the suggestion on your desktop.",
                ),
              );
            if (decision.snoozedUntil && proposal.action.type !== "snooze")
              return yield* Effect.fail(invalid("Only a Snooze suggestion has a return time."));
            const proposedSkills = inboxActionSkills(proposal.action);
            const kept = decision.keptSkillNames;
            if (
              (proposedSkills.length && !kept) ||
              kept?.some((name) => !proposedSkills.some((skill) => skill.name === name))
            )
              return yield* Effect.fail(
                rpcError("rejected", "Review the suggested skills before accepting."),
              );
            const draft = yield* inbox
              .prepareConfirmation({
                kind: "proposal",
                proposalId: proposal.proposalId,
                expectedRevision: decision.revision,
                storeEpoch,
                basis: proposal.basis,
                ...(decision.snoozedUntil
                  ? { action: { type: "snooze", snoozedUntil: decision.snoozedUntil } }
                  : {}),
                ...(kept
                  ? {
                      droppedSkillNames: proposedSkills
                        .filter(({ name }) => !kept.includes(name))
                        .map(({ name }) => name),
                    }
                  : {}),
              })
              .pipe(refused);
            frozen = { ...draft, operationId, sessionId };
          } else {
            const batch = decision.type === "start_batch" ? item.batch : null;
            if (
              decision.type === "start_batch" &&
              (batch?.batchId !== decision.batchId ||
                batch.members.length !== decision.pageIds.length ||
                batch.members.some(({ pageId }) => !decision.pageIds.includes(pageId)))
            )
              return yield* Effect.fail(
                rpcError("rejected", "This batch changed. Look at it again before starting it."),
              );
            const basis = batch ? batch.members : [item.basis];
            const action =
              decision.type === "start_batch"
                ? batch?.action
                : {
                    ...inboxNewChatAction(decision.projectId, decision.prompt ?? item.body),
                    agent: decision.agent ? mobileAgentChoice(decision.agent) : null,
                  };
            if (!action)
              return yield* Effect.fail(unavailable("The decision could not be prepared."));
            const draft = yield* inbox
              .prepareConfirmation({
                kind: "direct",
                storeEpoch,
                pageIds: basis.map(({ pageId }) => pageId),
                basis,
                action,
              })
              .pipe(refused);
            if (draft.kind !== "direct")
              return yield* Effect.fail(unavailable("The decision could not be prepared."));
            frozen = {
              ...draft,
              operationId,
              sessionId,
              proposalId: platform.stableId("mobile-inbox-proposal", operationId),
            };
          }
          if (prepared.size >= 128) prepared.delete(prepared.keys().next().value!);
          prepared.set(operationId, { fingerprint, input: frozen });
        }
        const receipt = yield* submitPrepared(frozen).pipe(refused);
        const action = frozen.action;
        return {
          undoToken: receipt.value.undoToken,
          sessionId:
            action?.type === "new_chat" || action?.type === "fork_chat"
              ? frozen.sessionId
              : action?.type === "send_to_chat"
                ? action.sessionId
                : null,
        };
      }),
    );

  const decide: MobileHandlers["inbox.decide"] = (input) =>
    Effect.gen(function* () {
      const { entryId: pageId, decision } = input;
      const operationId = mobileOperationId("mobile.inbox.decide", input.operationId);
      if (!operationId) return yield* Effect.fail(invalid("The decision identity is invalid."));
      // Core remains the authority for episode admission and receipt replay. Intake commands
      // cannot be used to dismiss a Turn or to treat a Problem id as a Page id.
      if (decision.type === "turn_accept" || decision.type === "turn_settle") {
        yield* inbox
          .decideTurn({
            operationId,
            pageId,
            episode: decision.episode,
            adviceId: null,
            decision: { type: decision.type === "turn_accept" ? "accept" : "settle" },
          })
          .pipe(refused);
        return { undoToken: null, sessionId: null };
      }
      if (decision.type === "turn_start") {
        const result = yield* inbox
          .decideTurn({
            operationId,
            pageId,
            episode: decision.episode,
            adviceId: null,
            decision: { type: "start" },
          })
          .pipe(refused);
        return { undoToken: null, sessionId: result.value.sessionId };
      }
      if (decision.type === "turn_reply") {
        const row = yield* inbox.entry(pageId).pipe(Effect.mapError(readFailure));
        const capability = row?.turn ? projectTurnReplyCapability(row.turn.active_chat) : null;
        if (capability?.kind === "unavailable")
          return yield* Effect.fail(capabilityUnavailable(capability.reason));
        const result = yield* inbox
          .decideTurn({
            operationId,
            pageId,
            episode: decision.episode,
            adviceId: null,
            decision: { type: "reply", body: decision.text },
          })
          .pipe(refused);
        return { undoToken: null, sessionId: result.value.sessionId };
      }
      const row = yield* inbox.entry(pageId).pipe(Effect.mapError(readFailure));
      if (decision.type === "problem_fix") {
        if (
          row?.rowKind !== "problem" ||
          row.problem?.id !== decision.problemId ||
          row.problem.fix !== decision.fix
        )
          return yield* Effect.fail(
            rpcError("conflict", "This Problem changed. Refresh the Inbox."),
          );
        if (decision.fix !== "retry")
          return yield* Effect.fail(rpcError("rejected", "This fix needs your desktop."));
        yield* inbox.retryProblem({ operationId, problemId: decision.problemId }).pipe(refused);
        return { undoToken: null, sessionId: null };
      }
      const changesSnooze = decision.type === "snooze" || decision.type === "wake";
      if (
        row?.rowKind !== "intake" &&
        !(row?.rowKind === "turn" && changesSnooze) &&
        !(row === null && decision.type === "delete")
      )
        return yield* Effect.fail(
          rpcError("rejected", "This decision is only available for intake."),
        );
      const pageIds = [pageId];
      switch (decision.type) {
        case "accept":
        case "start_chat":
        case "start_batch":
          return yield* confirm(input, operationId);
        case "snooze":
          if (decision.episode && decision.episode !== row?.turn?.turn.episode)
            return yield* Effect.fail(rpcError("conflict", "This Turn has changed."));
          if (row?.rowKind === "turn" && row.turn) {
            yield* inbox
              .decideTurn({
                operationId,
                pageId,
                episode: row.turn.turn.episode,
                adviceId: null,
                decision: { type: "snooze", until: decision.until },
              })
              .pipe(refused);
            break;
          }
          if (decision.until === null)
            return yield* Effect.fail(rpcError("rejected", "A message needs a return time."));
          yield* inbox.setSnooze({ pageIds, until: decision.until }, operationId).pipe(refused);
          break;
        case "wake":
          yield* inbox.wake({ pageIds }, operationId).pipe(refused);
          break;
        case "save_to_notes": {
          if (!row) return yield* Effect.fail(missing("The message is unavailable."));
          const result = yield* inbox
            .dispatch({
              storeEpoch: authority.identity.storeEpoch,
              operationId,
              proposalId: platform.stableId("mobile-notes-proposal", operationId),
              sessionId: platform.stableId("mobile-notes-session", operationId),
              pageIds,
              basis: [row.basis],
              action: { type: "save_to_notes", parentPageId: null },
            })
            .pipe(refused);
          return { undoToken: result.value.undoToken, sessionId: null };
        }
        case "keep": {
          const result = yield* inbox.keep({ pageIds }, operationId).pipe(refused);
          return { undoToken: result.value.undoToken, sessionId: null };
        }
        case "done": {
          const result = yield* inbox.markDone({ pageIds }, operationId).pipe(refused);
          return { undoToken: result.value.undoToken, sessionId: null };
        }
        case "return":
          yield* inbox.returnMessages({ pageIds }, operationId).pipe(refused);
          break;
        case "delete":
          yield* inbox.delete({ pageIds }, operationId).pipe(refused);
          break;
        case "important":
          yield* inbox
            .setImportant({ pageId, important: decision.important }, operationId)
            .pipe(refused);
          break;
        case "retry":
          yield* inbox
            .retryDispatch({ proposalId: decision.proposalId }, operationId)
            .pipe(refused);
          break;
        case "request_suggestion": {
          const { item } = yield* inbox.message(pageId).pipe(Effect.mapError(readFailure));
          yield* inbox
            .requestSuggestion({
              requestId: input.operationId,
              mode: "auto",
              pageIds,
              basis: [item.basis],
            })
            .pipe(refused);
          break;
        }
      }
      return { undoToken: null, sessionId: null };
    });
  return {
    "inbox.window": ({ scope, filter, after, first }) =>
      Effect.all([inbox.window({ scope, filter, after, first }), inbox.summary({ scope })], {
        concurrency: 2,
      }).pipe(
        Effect.mapError(reject),
        Effect.map(([result, summary]) => ({
          items: result.items.map(projectInboxEntry),
          nextCursor: result.nextCursor,
          snoozedCount: summary.snoozedCount,
          followUpCount: summary.followUpsCount,
        })),
      ),
    "inbox.message": ({ entryId: pageId }) =>
      inbox.message(pageId).pipe(
        Effect.mapError(readFailure),
        Effect.map(({ item }) => projectInboxMessage(item)),
      ),
    "inbox.turns": memberTurns(inbox),
    "inbox.capture": capture,
    "inbox.edit": edit,
    "inbox.decide": decide,
    "inbox.undo": ({ operationId, undoToken }) => {
      const identity = mobileOperationId("mobile.inbox.undo", operationId);
      if (!identity) return Effect.fail(invalid("The undo identity is invalid."));
      return inbox
        .undo({ operationId: identity, undoToken })
        .pipe(Effect.mapError(reject), Effect.as({}));
    },
  } satisfies Pick<MobileHandlers, `inbox.${string}` & keyof MobileHandlers>;
});
