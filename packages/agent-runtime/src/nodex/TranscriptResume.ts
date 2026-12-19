import { OrchestrationV2TurnItemJson, type ThreadId } from "@nodex/runtime-contracts";
import * as NodeSqliteClient from "@nodex/runtime-shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import { EVENT_LOG_PRUNED_THROUGH } from "../persistence/OrchestrationEventStore.ts";
import {
  decideThreadResume,
  isThreadReplayRawPayloadSafe,
  THREAD_RESUME_MAX_REPLAY_EVENTS,
  threadReplayEncodedBytes,
} from "../orchestration-v2/ThreadStream.ts";
import { turnItemPayloadSql } from "../orchestration-v2/turnItemStorage.ts";
import { projectTurnItemForWire } from "../orchestration-v2/WireProjection.ts";
import type { AgentTurnItem } from "./Interface.ts";

const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(OrchestrationV2TurnItemJson));
const encode = Schema.encodeEffect(OrchestrationV2TurnItemJson);

/**
 * Only ordinary output can catch up by item identity. Read each changed item's final value
 * once, in the transaction that captured its sequence. A lifecycle change, missing history or
 * expensive gap needs the current window instead. Never play historical actions as live ones.
 */
export const readTranscriptChanges = (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  afterSequence: number,
) =>
  sql
    .withTransaction(
      Effect.gen(function* () {
        const stream = sql`
          FROM orchestration_events INDEXED BY idx_orchestration_events_agent_stream_sequence
          WHERE application_event_version = 2 AND aggregate_kind = 'thread' AND stream_id = ${threadId}
        `;
        const [head] = yield* sql<{ sequence: number | null; pruned: number | null }>`
          SELECT MAX(sequence) AS sequence,
            (SELECT last_sequence FROM orchestration_v2_projection_metadata
              WHERE projection_name = ${EVENT_LOG_PRUNED_THROUGH}) AS pruned
          ${stream}
        `;
        const highWater = head?.sequence ?? 0;
        if (afterSequence === highWater) return { kind: "current" } as const;
        if (afterSequence > highWater || afterSequence < (head?.pruned ?? 0)) return null;

        // octet_length reads the record header. Bound the gap before parsing any event bodies.
        const gap = sql`${stream} AND sequence > ${afterSequence}`;
        const changes = yield* sql<{ bytes: number; event_type: string }>`
          SELECT octet_length(payload_json) AS bytes, event_type ${gap}
          ORDER BY sequence LIMIT ${THREAD_RESUME_MAX_REPLAY_EVENTS + 1}
        `;
        if (
          changes.length > THREAD_RESUME_MAX_REPLAY_EVENTS ||
          !isThreadReplayRawPayloadSafe(changes.reduce((sum, row) => sum + row.bytes, 0)) ||
          changes.some(
            (row) =>
              row.event_type !== "turn-item.updated" &&
              row.event_type !== "turn-item.text-appended",
          )
        )
          return null;

        const ids = yield* sql<{ id: string }>`
          SELECT DISTINCT CASE event_type
            WHEN 'turn-item.updated' THEN json_extract(payload_json, '$.id')
            WHEN 'turn-item.text-appended' THEN json_extract(payload_json, '$.itemId')
          END AS id ${gap}
        `;
        if (!ids.length) return null;
        // A tiny append can refer to a large item. Check its assembled cost before reading it.
        const changedItems = sql`
          FROM orchestration_v2_projection_turn_items AS item
          WHERE thread_id = ${threadId} AND turn_item_id IN ${sql.in(ids.map((row) => row.id))}
            AND type IN ('assistant_message','reasoning','command_execution','dynamic_tool','file_change')
        `;
        const [cost] = yield* sql<{ bytes: number | null }>`
          SELECT SUM(octet_length(payload_json) + output_bytes + text_json_bytes) AS bytes
          ${changedItems}
        `;
        if (cost?.bytes == null || !isThreadReplayRawPayloadSafe(cost.bytes)) return null;
        const rows = yield* sql<{ payload: string }>`
          SELECT ${sql.literal(turnItemPayloadSql("item"))} AS payload ${changedItems}
          ORDER BY ordinal
        `;
        if (rows.length !== ids.length) return null;
        const items: AgentTurnItem[] = [];
        for (const row of rows) {
          const item = yield* decode(row.payload);
          items.push((yield* encode(projectTurnItemForWire(item))) as AgentTurnItem);
        }
        const plan = decideThreadResume({
          afterSequence,
          highWater,
          replayEventCount: changes.length,
          replayEncodedBytes: threadReplayEncodedBytes(items),
        });
        if (plan.mode === "snapshot") return null;
        return { kind: "items", sequence: highWater, items } as const;
      }),
    )
    .pipe(NodeSqliteClient.readOnly);
