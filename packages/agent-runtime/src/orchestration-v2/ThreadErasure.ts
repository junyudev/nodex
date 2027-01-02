import {
  CommandId,
  OrchestrationV2ProviderThreadJson,
  type OrchestrationV2AppThread,
  type OrchestrationV2ProviderThread,
  type ProviderInteractionMode,
  type ProviderSessionId,
  type RuntimeMode,
  type ThreadId,
} from "@nodex/runtime-contracts";
import * as IdAllocator from "@nodex/provider-core/server/IdAllocator";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";

import { findAttachmentFiles } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import { makeDutyCycle } from "../persistence/DutyCycle.ts";
import * as PlanLiterals from "../persistence/PlanLiterals.ts";
import { forkParked } from "../serverActivation.ts";
import * as UsageLedger from "../usage/UsageLedger.ts";
import { readForks, readTree } from "./ConversationTree.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as HostFiles from "./HostFiles.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

/**
 * Tables that hold a conversation's content, each with the column naming its Thread. Every table
 * with such a column is either here, erased below with a rule of its own, or kept on purpose:
 * `ThreadErasure.test.ts` fails for one that is neither.
 */
export const ERASED_TABLES: ReadonlyArray<{
  readonly table: string;
  readonly thread?: string;
  /** Its primary key, for a table without rowids. */
  readonly key?: string;
}> = [
  { table: "orchestration_v2_projection_attachment_refs", key: "owner_id, attachment_id" },
  {
    table: "orchestration_v2_projection_turn_item_text_chunks",
    key: "thread_id, item_id, revision",
  },
  { table: "orchestration_v2_projection_turn_items" },
  { table: "orchestration_v2_turn_item_positions" },
  { table: "orchestration_v2_projection_messages" },
  { table: "orchestration_v2_projection_subagents" },
  { table: "orchestration_v2_projection_plans" },
  { table: "orchestration_v2_projection_nodes" },
  { table: "orchestration_v2_projection_runtime_requests" },
  { table: "orchestration_v2_projection_checkpoints" },
  { table: "orchestration_v2_projection_checkpoint_scopes" },
  { table: "orchestration_v2_projection_context_handoffs" },
  { table: "orchestration_v2_projection_context_transfers", thread: "target_thread_id" },
  { table: "orchestration_v2_projection_provider_turns" },
  { table: "orchestration_v2_projection_run_attempts" },
  { table: "orchestration_v2_projection_runs" },
  { table: "orchestration_v2_projection_provider_session_bindings" },
  { table: "orchestration_v2_run_activations" },
  { table: "orchestration_v2_work_episodes", thread: "root_thread_id" },
  { table: "orchestration_v2_execution_pauses", thread: "root_thread_id" },
  { table: "orchestration_v2_execution_retirement_targets" },
  { table: "orchestration_v2_side_chat_contexts" },
  { table: "orchestration_v2_thread_launch_workflows" },
  { table: "orchestration_v2_message_admissions" },
  { table: "orchestration_v2_native_message_receipts" },
  { table: "orchestration_v2_native_imports" },
  { table: "orchestration_v2_legacy_imports" },
  { table: "orchestration_v2_effect_outbox" },
  { table: "orchestration_v2_events" },
  { table: "mcp_app_model_context" },
  { table: "scheduled_tasks" },
  { table: "checkpoint_diff_blobs" },
  { table: "provider_session_runtime" },
  { table: "projection_thread_messages" },
  { table: "projection_thread_activities" },
  { table: "projection_thread_proposed_plans" },
  { table: "projection_thread_pull_requests" },
  { table: "projection_thread_sessions" },
  { table: "projection_pending_approvals" },
  { table: "projection_turns" },
  { table: "projection_threads" },
];

// Small pages bound the writer's synchronous deletes.
const PAGE_SIZE = 50;
/** Stopping the work of a deleted conversation retries for about a minute before it gives up. */
const SETTLE_TIMEOUT = Duration.minutes(2);
const NATIVE_DISCARD_TIMEOUT = Duration.minutes(1);
/** Codex holds a conversation for a minute after its chat lets go, and deletes nothing it holds. */
const FIRST_RETRY_MS = Duration.toMillis(Duration.minutes(2));
const LAST_RETRY_MS = Duration.toMillis(Duration.days(1));

const decodeProviderThread = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2ProviderThreadJson),
);
const encodeProviderThread = Schema.encodeEffect(
  Schema.fromJsonString(OrchestrationV2ProviderThreadJson),
);

/** All that is left of an erased Thread: enough to refuse whatever still arrives under its id. */
export const erasedThread = (
  thread: OrchestrationV2AppThread,
  now: DateTime.Utc,
): OrchestrationV2AppThread => ({
  id: thread.id,
  projectId: thread.projectId,
  title: "Deleted chat",
  createdBy: thread.createdBy,
  creationSource: thread.creationSource,
  providerInstanceId: thread.providerInstanceId,
  modelSelection: thread.modelSelection,
  runtimeMode: thread.runtimeMode,
  interactionMode: thread.interactionMode,
  branch: null,
  worktreePath: null,
  activeProviderThreadId: null,
  lineage: thread.lineage,
  forkedFrom: null,
  createdAt: thread.createdAt,
  updatedAt: now,
  archivedAt: thread.archivedAt,
  settledOverride: null,
  settledAt: null,
  lastVisitedAt: null,
  deletedAt: thread.deletedAt ?? now,
  erasedAt: now,
});

interface NativeHistory {
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly cwd: string | null;
}

export class ThreadErasure extends Context.Service<
  ThreadErasure,
  {
    /**
     * Removes what is left of every deleted conversation: its delegated Threads, its attachment
     * files, the history its Agents keep and its rows. A conversation that a fork still shows
     * stays whole until that fork is deleted. Each step can run again, so a failure or a stopped
     * process only delays it.
     */
    readonly eraseDeleted: Effect.Effect<void>;
    /** When a conversation that failed, or whose Agent kept its history, is due again. */
    readonly nextAttemptAt: Effect.Effect<number | null>;
  }
>()("nodex/runtime/orchestration-v2/ThreadErasure") {}

export const layer = Layer.effect(
  ThreadErasure,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const sink = yield* EventSink.EventSinkV2;
    const outbox = yield* EffectOutbox.EffectOutboxV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
    const registry = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
    const ids = yield* IdAllocator.IdAllocatorV2;
    const fileSystem = yield* FileSystem.FileSystem;
    const { attachmentsDir } = yield* ServerConfig.ServerConfig;
    const hostFiles = yield* Effect.context<Effect.Services<ReturnType<typeof HostFiles.remove>>>();
    const lock = yield* Semaphore.make(1);
    /** Threads to leave alone for now: not erased yet, or only known to their Agent. */
    const retries = new Map<ThreadId, { readonly failures: number; readonly at: number }>();
    const isDue = (threadId: ThreadId) =>
      Effect.map(Clock.currentTimeMillis, (now) => (retries.get(threadId)?.at ?? 0) <= now);
    /** Waits longer after each failure, and returns for how long. */
    const postpone = (threadId: ThreadId) =>
      Effect.map(Clock.currentTimeMillis, (now) => {
        const failures = (retries.get(threadId)?.failures ?? 0) + 1;
        const delay = Math.min(FIRST_RETRY_MS * 10 ** (failures - 1), LAST_RETRY_MS);
        retries.set(threadId, { failures, at: now + delay });
        return delay;
      });

    /** Deletes page by page, so a long conversation never holds the writer. */
    const deletePages = Effect.fnUntraced(function* (
      table: string,
      key: string,
      where: Statement.Fragment,
      rest: Effect.Effect<void>,
    ) {
      const columns = sql.literal(key);
      while (true) {
        const deleted = yield* sql`
          DELETE FROM ${sql(table)}
          WHERE (${columns}) IN (
            SELECT ${columns} FROM ${sql(table)}
            WHERE ${where} LIMIT ${PlanLiterals.limit(sql, PAGE_SIZE)}
          )
          RETURNING 1
        `;
        yield* rest;
        if (deleted.length < PAGE_SIZE) return;
        yield* Effect.yieldNow;
      }
    });

    /** Ends what the conversation still runs, including Agents it delegated to. */
    const stopWork = Effect.fn("ThreadErasure.stopWork")(function* (root: ThreadId) {
      let tree = yield* readTree([root]);
      for (const thread of tree)
        if (!thread.deleted)
          yield* threads.dispatch({
            type: "thread.delete",
            commandId: CommandId.make(`command:delete-with-conversation:${thread.threadId}`),
            threadId: thread.threadId,
          });
      tree = yield* readTree([root]);
      const threadIds = tree.map((thread) => thread.threadId);
      // A pause holds work back until the person resumes it; nothing of this is left to resume.
      yield* sql`
        DELETE FROM orchestration_v2_execution_pauses WHERE root_thread_id IN ${sql.in(threadIds)}
      `;
      yield* outbox.notifyAvailable(tree.length);
      const unsettled = yield* sql<{ readonly effect_id: string }>`
        SELECT effect_id FROM orchestration_v2_effect_outbox
        WHERE thread_id IN ${sql.in(threadIds)} AND status IN ('pending', 'running')
      `;
      yield* Effect.forEach(unsettled, (effect) => outbox.awaitSettled(effect.effect_id), {
        discard: true,
      }).pipe(Effect.timeout(SETTLE_TIMEOUT));
      const bindings = yield* sql<{
        readonly thread_id: ThreadId;
        readonly provider_session_id: ProviderSessionId;
      }>`
        SELECT thread_id, provider_session_id
        FROM orchestration_v2_projection_provider_session_bindings
        WHERE thread_id IN ${sql.in(threadIds)}
      `;
      // Deleting each Thread detached it already; this confirms one that failed.
      for (const binding of bindings)
        yield* sessions.detach({
          providerSessionId: binding.provider_session_id,
          threadId: binding.thread_id,
          detail: "Thread deleted.",
          revokeMcpCredential: true,
        });
      yield* sink.sealThreads(threadIds);
      return threadIds;
    });

    const removeFiles = Effect.fn("ThreadErasure.removeFiles")(function* (
      threadIds: ReadonlyArray<ThreadId>,
    ) {
      const rows = yield* sql<{ readonly attachment_id: string }>`
        SELECT DISTINCT ref.attachment_id
        FROM orchestration_v2_projection_attachment_refs AS ref
        WHERE ref.thread_id IN ${sql.in(threadIds)}
          AND NOT EXISTS (
            SELECT 1 FROM orchestration_v2_projection_attachment_refs AS other
            WHERE other.attachment_id = ref.attachment_id
              AND other.thread_id NOT IN ${sql.in(threadIds)}
          )
      `;
      if (rows.length === 0) return;
      const files = yield* Effect.tryPromise(() =>
        findAttachmentFiles({
          attachmentsDir,
          attachmentIds: new Set(rows.map((row) => row.attachment_id)),
        }),
      );
      yield* Effect.forEach(files, (file) => fileSystem.remove(file, { force: true }), {
        discard: true,
        concurrency: 4,
      });
    });

    const discardNative = Effect.fn("ThreadErasure.discardNative")(function* (
      history: NativeHistory,
    ) {
      const adapter = yield* registry.get(history.providerThread.providerInstanceId);
      if (adapter.discardThread === undefined) return;
      // The Agent may have to start, and a deleted chat's folder can be gone.
      const cwd =
        history.cwd !== null && (yield* fileSystem.exists(history.cwd)) ? history.cwd : null;
      yield* adapter
        .discardThread({
          providerThread: history.providerThread,
          runtimePolicy: {
            runtimeMode: history.runtimeMode,
            interactionMode: history.interactionMode,
            cwd,
          },
        })
        .pipe(Effect.timeout(NATIVE_DISCARD_TIMEOUT));
    });

    /**
     * Deletes the conversations Nodex started in the Agents' own history and returns the rows of
     * those it could not reach. Newest first, because an Agent keeps a history another one forks.
     */
    const removeNativeHistory = Effect.fn("ThreadErasure.removeNativeHistory")(function* (
      threadIds: ReadonlyArray<ThreadId>,
    ) {
      const rows = yield* sql<{
        readonly payload_json: string;
        readonly runtime_mode: RuntimeMode;
        readonly interaction_mode: ProviderInteractionMode;
        readonly cwd: string | null;
      }>`
        SELECT native.payload_json, thread.runtime_mode, thread.interaction_mode,
          json_extract(thread.payload_json, '$.worktreePath') AS cwd
        FROM orchestration_v2_projection_provider_threads AS native
        JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = native.thread_id
        WHERE native.thread_id IN ${sql.in(threadIds)}
          -- An Agent deletes the history of its own subagents with the conversation above them.
          AND native.owner_node_id IS NULL
          AND json_extract(native.payload_json, '$.nativeThreadRef.nativeId') IS NOT NULL
          -- What the person imported from stays theirs.
          AND NOT EXISTS (
            SELECT 1 FROM orchestration_v2_native_imports AS source
            WHERE source.source_native_thread_id =
              json_extract(native.payload_json, '$.nativeThreadRef.nativeId')
          )
          AND NOT EXISTS (
            SELECT 1 FROM orchestration_v2_projection_provider_threads AS other
            JOIN orchestration_v2_projection_threads AS owner ON owner.thread_id = other.thread_id
            WHERE other.provider_instance_id = native.provider_instance_id
              AND other.thread_id NOT IN ${sql.in(threadIds)}
              AND json_extract(other.payload_json, '$.nativeThreadRef.nativeId') =
                json_extract(native.payload_json, '$.nativeThreadRef.nativeId')
              AND json_extract(owner.payload_json, '$.erasedAt') IS NULL
          )
        ORDER BY json_extract(native.payload_json, '$.createdAt') DESC
      `;
      const settled = new Map<string, boolean>();
      const failed: OrchestrationV2ProviderThread[] = [];
      for (const row of rows) {
        const providerThread = yield* decodeProviderThread(row.payload_json);
        const key = `${providerThread.providerInstanceId}:${providerThread.nativeThreadRef?.nativeId}`;
        if (settled.has(key)) continue;
        const result = yield* discardNative({
          providerThread,
          runtimeMode: row.runtime_mode,
          interactionMode: row.interaction_mode,
          cwd: row.cwd,
        }).pipe(Effect.result);
        settled.set(key, Result.isSuccess(result));
        if (Result.isSuccess(result)) continue;
        failed.push(providerThread);
        yield* Effect.logWarning(
          "An Agent kept the history of a deleted chat; trying again later",
          {
            threadId: providerThread.appThreadId,
            providerInstanceId: providerThread.providerInstanceId,
            cause: result.failure,
          },
        );
      }
      return failed;
    });

    const removeRows = Effect.fn("ThreadErasure.removeRows")(function* (
      threadIds: ReadonlyArray<ThreadId>,
      unreachedNative: ReadonlyArray<OrchestrationV2ProviderThread>,
      rest: Effect.Effect<void>,
    ) {
      const inTree = (column: string) => sql`${sql(column)} IN ${sql.in(threadIds)}`;
      // The ids an Agent needs to delete its history later, without what was said.
      for (const providerThread of unreachedNative)
        yield* sql`
          UPDATE orchestration_v2_projection_provider_threads
          SET provider_session_id = NULL, status = 'closed',
            payload_json = ${yield* encodeProviderThread({
              id: providerThread.id,
              driver: providerThread.driver,
              providerInstanceId: providerThread.providerInstanceId,
              providerSessionId: null,
              appThreadId: providerThread.appThreadId,
              ownerNodeId: null,
              nativeThreadRef: providerThread.nativeThreadRef,
              nativeConversationHeadRef: null,
              status: "closed",
              firstRunOrdinal: null,
              lastRunOrdinal: null,
              handoffIds: [],
              forkedFrom: null,
              pendingBackgroundTasks: [],
              contextUsage: null,
              nativeMetadata: null,
              goal: null,
              createdAt: providerThread.createdAt,
              updatedAt: providerThread.updatedAt,
            })}
          WHERE provider_thread_id = ${providerThread.id}
        `;
      yield* deletePages(
        "orchestration_v2_projection_provider_threads",
        "rowid",
        unreachedNative.length === 0
          ? inTree("thread_id")
          : sql`${inTree("thread_id")}
              AND provider_thread_id NOT IN ${sql.in(unreachedNative.map(({ id }) => id))}`,
        rest,
      );
      for (const { table, thread = "thread_id", key = "rowid" } of ERASED_TABLES)
        yield* deletePages(table, key, inTree(thread), rest);
      // Conversations can share an Agent's process, and its row with it.
      yield* deletePages(
        "orchestration_v2_projection_provider_sessions",
        "rowid",
        sql`${inTree("thread_id")} AND NOT EXISTS (
          SELECT 1 FROM orchestration_v2_projection_provider_session_bindings AS binding
          WHERE binding.provider_session_id =
            orchestration_v2_projection_provider_sessions.provider_session_id
        )`,
        rest,
      );
      // The newest event keeps the log's high water until the last one replaces it.
      for (const threadId of threadIds)
        yield* deletePages(
          "orchestration_events",
          "sequence",
          sql`aggregate_kind = 'thread' AND stream_id = ${threadId} AND sequence < (
            SELECT MAX(newest.sequence) FROM orchestration_events AS newest
            WHERE newest.aggregate_kind = 'thread' AND newest.stream_id = ${threadId}
          )`,
          rest,
        );
    });

    /** The last write, so that a Thread without it is known to have content left. */
    const leaveMarkers = Effect.fn("ThreadErasure.leaveMarkers")(function* (
      threadIds: ReadonlyArray<ThreadId>,
    ) {
      const now = yield* DateTime.now;
      yield* sink.withProviderBatch(
        Effect.forEach(
          threadIds,
          (threadId) =>
            Effect.gen(function* () {
              const thread = yield* projections.getThread(threadId);
              const [stored] = yield* sink.write({
                events: [
                  {
                    id: yield* ids.allocate.event({ threadId }),
                    type: "thread.deleted",
                    threadId,
                    providerInstanceId: thread.providerInstanceId,
                    occurredAt: now,
                    payload: erasedThread(thread, now),
                  },
                ],
              });
              yield* sql`
                DELETE FROM orchestration_events
                WHERE aggregate_kind = 'thread' AND stream_id = ${threadId}
                  AND sequence < ${stored!.sequence}
              `;
              yield* sql`
                UPDATE orchestration_v2_projection_threads
                SET conversation_recency_at = NULL, conversation_preview = '',
                  conversation_preview_at = NULL, conversation_preview_id = NULL
                WHERE thread_id = ${threadId}
              `;
            }),
          { discard: true },
        ),
      );
    });

    const erase = Effect.fn("ThreadErasure.erase")(function* (
      root: ThreadId,
      rest: Effect.Effect<void>,
    ) {
      const tree = yield* readTree([root]);
      const forks = yield* readForks(tree.map((thread) => thread.threadId));
      if (forks.length > 0) {
        retries.delete(root);
        return false;
      }
      const threadIds = yield* stopWork(root);
      yield* removeFiles(threadIds);
      yield* HostFiles.remove(threadIds, rest).pipe(Effect.provideContext(hostFiles));
      const unreachedNative = yield* removeNativeHistory(threadIds);
      yield* UsageLedger.recordFinishedTurns;
      yield* removeRows(threadIds, unreachedNative, rest);
      yield* leaveMarkers(threadIds);
      for (const threadId of threadIds) retries.delete(threadId);
      for (const threadId of new Set(unreachedNative.map((native) => native.appThreadId)))
        if (threadId !== null) yield* postpone(threadId);
      return true;
    });

    const readDeleted = sql<{
      readonly thread_id: ThreadId;
      readonly parent_id: ThreadId | null;
      readonly root_id: ThreadId;
    }>`
      SELECT thread_id,
        json_extract(payload_json, '$.lineage.parentThreadId') AS parent_id,
        json_extract(payload_json, '$.lineage.rootThreadId') AS root_id
      FROM orchestration_v2_projection_threads
      WHERE deleted_at IS NOT NULL AND json_extract(payload_json, '$.erasedAt') IS NULL
      ORDER BY created_at DESC
    `;

    /** Histories an Agent would not delete earlier; the markers of their Threads are in place. */
    const retryNativeHistory = Effect.gen(function* () {
      const rows = yield* sql<{ readonly thread_id: ThreadId }>`
        SELECT DISTINCT native.thread_id
        FROM orchestration_v2_projection_provider_threads AS native
        JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = native.thread_id
        WHERE thread.deleted_at IS NOT NULL
          AND json_extract(thread.payload_json, '$.erasedAt') IS NOT NULL
        ORDER BY thread.created_at DESC
      `;
      for (const { thread_id } of rows) {
        if (!(yield* isDue(thread_id))) continue;
        const unreached = yield* removeNativeHistory([thread_id]);
        if (unreached.length > 0) {
          yield* postpone(thread_id);
          continue;
        }
        yield* sql`
          DELETE FROM orchestration_v2_projection_provider_threads WHERE thread_id = ${thread_id}
        `;
        retries.delete(thread_id);
      }
    });

    const eraseDeleted = Effect.gen(function* () {
      yield* retryNativeHistory;
      const rest = yield* makeDutyCycle;
      let progress = true;
      // A source waits for its forks, so erasing one can free another.
      while (progress) {
        progress = false;
        const deleted = yield* readDeleted;
        const pending = new Set(deleted.map((row) => row.thread_id));
        for (const row of deleted) {
          if (
            row.root_id !== row.thread_id &&
            row.parent_id !== null &&
            pending.has(row.parent_id)
          ) {
            // It goes with its parent, whose attempts are the ones that count.
            retries.delete(row.thread_id);
            continue;
          }
          if (!(yield* isDue(row.thread_id))) continue;
          const erased = yield* erase(row.thread_id, rest).pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.interrupt
                : postpone(row.thread_id).pipe(
                    Effect.flatMap((retryInMs) =>
                      Effect.logWarning("Could not erase a deleted chat; trying again later", {
                        threadId: row.thread_id,
                        retryInMs,
                        cause,
                      }),
                    ),
                    Effect.as(false),
                  ),
            ),
          );
          progress ||= erased;
        }
      }
    }).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning("Could not look for deleted chats to erase", { cause }),
      ),
      lock.withPermit,
    );

    return ThreadErasure.of({
      eraseDeleted,
      nextAttemptAt: Effect.sync(() =>
        retries.size === 0 ? null : Math.min(...[...retries.values()].map((retry) => retry.at)),
      ),
    });
  }),
);

const IDLE_INTERVAL = Duration.toMillis(Duration.hours(1));

/** Erases a chat as soon as it is deleted, and looks again for what an earlier pass left. */
export const layerWorker = Layer.effectDiscard(
  Effect.gen(function* () {
    const erasure = yield* ThreadErasure;
    const sink = yield* EventSink.EventSinkV2;
    const wake = yield* Queue.sliding<void>(1);
    yield* forkParked(
      Effect.gen(function* () {
        const deletions = sink.stream({
          eventType: "thread.deleted",
          afterSequence: yield* sink.latestSequence(),
          capturedCursor: true,
        });
        yield* deletions.pipe(
          Stream.filter(
            ({ event }) => event.type === "thread.deleted" && event.payload.erasedAt === undefined,
          ),
          Stream.runForEach(() => Queue.offer(wake, undefined)),
        );
      }).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logError("Deleted chats are now erased only on the hour", { cause }),
        ),
      ),
    );
    yield* forkParked(
      Effect.gen(function* () {
        // Startup recovery goes first.
        let wait = Duration.toMillis(Duration.minutes(1));
        while (true) {
          yield* Queue.take(wake).pipe(Effect.timeoutOption(wait));
          yield* erasure.eraseDeleted;
          const retryAt = yield* erasure.nextAttemptAt;
          const now = yield* Clock.currentTimeMillis;
          wait =
            retryAt === null ? IDLE_INTERVAL : Math.min(IDLE_INTERVAL, Math.max(1, retryAt - now));
        }
      }),
    );
  }),
);
