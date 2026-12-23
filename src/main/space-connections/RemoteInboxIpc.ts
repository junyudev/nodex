import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { components } from "@nodex/core-protocol";
import { hostLocalCommit } from "../../host/host-local-commit";
import type { IpcApi } from "../../shared/ipc-api";
import type {
  CoreLocalCommitCommandChannel,
  IpcQueryChannel,
} from "../../shared/ipc-endpoint-policy";
import {
  ActivityWindowInputSchema,
  InboxArrangeFollowUpsInputSchema,
  InboxEditInputSchema,
  InboxPageIdsInputSchema,
  InboxRenameBatchInputSchema,
  InboxSetImportantInputSchema,
  InboxSetKindInputSchema,
  InboxSetSnoozeInputSchema,
  InboxSummaryInputSchema,
  InboxUndoInputSchema,
  InboxWindowInputSchema,
  RetryProblemInputSchema,
  SessionFollowUpsInputSchema,
} from "../../shared/schemas/inbox";
import {
  activityWindowFromCore,
  inboxArrangeFollowUpsToCore,
  inboxCountsFromCore,
  inboxDecisionFromCore,
  inboxItemFromCore,
  inboxPageBasisToCore,
  inboxScopeToCore,
  inboxSummaryFromCore,
  sessionFollowUpsFromCore,
} from "../core-client/inbox-adapter";
import type { ProjectWorkspaceApplyInput } from "../core-client/types";
import { CoreModules } from "../core-runtime/CoreModules";
import { createOperationId } from "../core-runtime/operation-identity";
import { ElectronIpc, type ElectronIpcWireResult } from "../platform/electron/ElectronIpc";
import { makeRemoteHostCall } from "./remote-host-call";

type InboxChannel<Channel extends keyof IpcApi> = Extract<Channel, `inbox:${string}`>;

/** Asking Nodex to go through the Inbox: a team window does not offer it. */
type HostOnlyChannel = "inbox:request-tidy";

/**
 * Every Inbox channel names where it runs, so one added for the personal Space cannot reach a
 * team window without a handler and fail there on the first click.
 */
type RemoteHandlers<Channel extends keyof IpcApi> = {
  readonly [Key in Channel]: (
    ...args: IpcApi[Key]["args"]
  ) => Effect.Effect<ElectronIpcWireResult<IpcApi[Key]["result"]>, unknown>;
};
type InboxQueries = RemoteHandlers<InboxChannel<IpcQueryChannel>>;
type InboxCommands = RemoteHandlers<
  Exclude<InboxChannel<CoreLocalCommitCommandChannel>, HostOnlyChannel>
>;

const channelsOf = <Handlers extends object>(handlers: Handlers) =>
  Object.keys(handlers) as (keyof Handlers)[];

/**
 * A Member's Inbox in a team Space. Reads and what only sorts messages go to Core. Whatever
 * starts, answers or suggests work goes to the Space host, which owns the Agents.
 */
export const live = Layer.effectDiscard(
  Effect.gen(function* () {
    const ipc = yield* ElectronIpc;
    const core = yield* CoreModules;
    const callHost = yield* makeRemoteHostCall;
    const onHost =
      <Channel extends InboxChannel<keyof IpcApi>>(
        operation: components["schemas"]["HostOperation"],
      ) =>
      (input: IpcApi[Channel]["args"][0]) =>
        callHost<IpcApi[Channel]["result"]>(operation, input);
    const read = (query: Parameters<typeof core.workspace.read>[0]) =>
      core.workspace.read(query, undefined, null);
    const apply = (
      intent: ProjectWorkspaceApplyInput["intent"],
      operationId = createOperationId("inbox.person"),
    ) => core.workspace.apply({ operationId, intent }, undefined, null);
    const mutate = (intent: ProjectWorkspaceApplyInput["intent"], operationId?: string) =>
      hostLocalCommit(
        apply(intent, operationId).pipe(
          Effect.map((applied) => ({ value: undefined, apply: applied })),
        ),
      );
    const decide = (intent: ProjectWorkspaceApplyInput["intent"]) =>
      hostLocalCommit(
        apply(intent).pipe(
          Effect.map((applied) => ({
            value: inboxDecisionFromCore(applied.outcome),
            apply: applied,
          })),
        ),
      );

    const queries: InboxQueries = {
      "inbox:reply-destination": (pageId, body) =>
        callHost<IpcApi["inbox:reply-destination"]["result"]>("inbox_reply_destination", {
          pageId,
          body,
        }),
      "inbox:skill-availability": onHost<"inbox:skill-availability">("inbox_skill_availability"),
      "inbox:prepare-confirmation": onHost<"inbox:prepare-confirmation">(
        "inbox_prepare_confirmation",
      ),
      "inbox:counts": () =>
        read({ kind: "inbox_counts" }).pipe(
          Effect.map((snapshot) => {
            if (snapshot.value.kind !== "inbox_counts") throw new Error("Invalid Inbox response");
            return inboxCountsFromCore(snapshot.value.counts);
          }),
        ),
      "inbox:summary": (input) =>
        Effect.gen(function* () {
          const parsed = InboxSummaryInputSchema.parse(input);
          const snapshot = yield* read({
            kind: "inbox_summary",
            scope: inboxScopeToCore(parsed.scope),
          });
          if (snapshot.value.kind !== "inbox_summary") throw new Error("Invalid Inbox response");
          return inboxSummaryFromCore(snapshot.value.summary, snapshot.store_epoch);
        }),
      "inbox:window": (input) =>
        Effect.gen(function* () {
          const parsed = InboxWindowInputSchema.parse({
            ...input,
            filter: input.filter ?? "inbox",
          });
          const snapshot = yield* read({
            kind: "inbox_window",
            scope: inboxScopeToCore(parsed.scope),
            filter: parsed.filter,
            window: { first: parsed.first ?? 50, after: parsed.after ?? null },
          });
          if (snapshot.value.kind !== "inbox_window") throw new Error("Invalid Inbox response");
          const rows = snapshot.value.items;
          return {
            items: rows.items.map(inboxItemFromCore),
            nextCursor: rows.next_cursor ?? null,
            projectionRevision: rows.authority.projection_revision,
            storeEpoch: snapshot.store_epoch,
          };
        }),
      "inbox:session-follow-ups": (input) =>
        Effect.gen(function* () {
          const { sessionId } = SessionFollowUpsInputSchema.parse(input);
          const snapshot = yield* read({ kind: "session_follow_ups", session_id: sessionId });
          if (snapshot.value.kind !== "session_follow_ups")
            throw new Error("Invalid Inbox response");
          return sessionFollowUpsFromCore(snapshot.value.items, snapshot.store_epoch);
        }),
      "inbox:entry": (pageId) =>
        read({ kind: "inbox_entry", page_id: pageId }).pipe(
          Effect.map((snapshot) => {
            if (snapshot.value.kind !== "inbox_entry") throw new Error("Invalid Inbox response");
            return snapshot.value.item ? inboxItemFromCore(snapshot.value.item) : null;
          }),
        ),
      "inbox:activity": (input) =>
        Effect.gen(function* () {
          const parsed = ActivityWindowInputSchema.parse(input);
          const snapshot = yield* read({
            kind: "activity_window",
            scope: inboxScopeToCore(parsed.scope),
            filter: parsed.filter,
            window: { first: parsed.first ?? 50, after: parsed.after ?? null },
          });
          if (snapshot.value.kind !== "activity_window")
            throw new Error("Invalid Activity response");
          return activityWindowFromCore(snapshot.value.rows, snapshot.store_epoch);
        }),
    };

    const commands: InboxCommands = {
      "inbox:send": onHost<"inbox:send">("inbox_send"),
      "inbox:confirm": onHost<"inbox:confirm">("inbox_confirm"),
      "inbox:dispatch": onHost<"inbox:dispatch">("inbox_dispatch"),
      "inbox:ensure-notes": onHost<"inbox:ensure-notes">("inbox_ensure_notes"),
      "inbox:decide-turn": onHost<"inbox:decide-turn">("inbox_decide_turn"),
      "inbox:request-suggestion": onHost<"inbox:request-suggestion">("inbox_request_suggestion"),
      "inbox:stop-suggestion": onHost<"inbox:stop-suggestion">("inbox_stop_suggestion"),
      "inbox:retry-dispatch": onHost<"inbox:retry-dispatch">("inbox_retry_dispatch"),
      "inbox:edit": (input) => {
        const parsed = InboxEditInputSchema.parse(input);
        return mutate({
          kind: "edit_inbox_message",
          page_id: parsed.pageId,
          basis: inboxPageBasisToCore(parsed.basis),
          original_body: parsed.originalBody,
          body: parsed.body,
        });
      },
      "inbox:snooze": (input) => {
        const parsed = InboxSetSnoozeInputSchema.parse(input);
        return mutate({ kind: "set_inbox_snooze", page_ids: parsed.pageIds, until: parsed.until });
      },
      "inbox:wake": (input) => {
        const { pageIds } = InboxPageIdsInputSchema.parse(input);
        return mutate({ kind: "wake_inbox_entries", page_ids: pageIds });
      },
      "inbox:keep": (input) => {
        const { pageIds } = InboxPageIdsInputSchema.parse(input);
        return decide({ kind: "keep_inbox_entries", page_ids: pageIds });
      },
      "inbox:delete": (input) => {
        const { pageIds } = InboxPageIdsInputSchema.parse(input);
        return mutate({ kind: "delete_inbox_messages", page_ids: pageIds });
      },
      "inbox:mark-done": (input) => {
        const { pageIds } = InboxPageIdsInputSchema.parse(input);
        return decide({ kind: "mark_inbox_messages_done", page_ids: pageIds });
      },
      "inbox:return": (input) => {
        const { pageIds } = InboxPageIdsInputSchema.parse(input);
        return mutate({ kind: "return_inbox_messages", page_ids: pageIds });
      },
      "inbox:set-kind": (input) => {
        const parsed = InboxSetKindInputSchema.parse(input);
        return mutate({
          kind: "set_inbox_entry_kind",
          page_id: parsed.pageId,
          entry_kind: parsed.kind,
        });
      },
      "inbox:set-important": (input) => {
        const parsed = InboxSetImportantInputSchema.parse(input);
        return mutate({
          kind: "set_inbox_entry_important",
          page_id: parsed.pageId,
          important: parsed.important,
        });
      },
      "inbox:arrange-follow-ups": (input) =>
        mutate(inboxArrangeFollowUpsToCore(InboxArrangeFollowUpsInputSchema.parse(input))),
      "inbox:rename-batch": (input) => {
        const { batchId, name } = InboxRenameBatchInputSchema.parse(input);
        return mutate({ kind: "rename_inbox_batch", batch_id: batchId, name });
      },
      "inbox:retry-problem": (input) => {
        const parsed = RetryProblemInputSchema.parse(input);
        return mutate(
          { kind: "source", command: { kind: "retry_problem", problem_id: parsed.problemId } },
          parsed.operationId,
        );
      },
      "inbox:undo": (input) => {
        const parsed = InboxUndoInputSchema.parse(input);
        return mutate(
          { kind: "undo_inbox_decision", undo_token: parsed.undoToken },
          parsed.operationId,
        );
      },
    };

    const serveQuery = <Channel extends keyof InboxQueries>(channel: Channel) =>
      ipc.handleQuery(channel, (_, ...args) => queries[channel](...args));
    const serveCommand = <Channel extends keyof InboxCommands>(channel: Channel) =>
      ipc.handleLocalCommitCommand(channel, (_, ...args) => commands[channel](...args));
    yield* Effect.forEach(channelsOf(queries), serveQuery, { discard: true });
    yield* Effect.forEach(channelsOf(commands), serveCommand, { discard: true });
  }),
);
