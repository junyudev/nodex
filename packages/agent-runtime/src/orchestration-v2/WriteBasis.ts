import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2DomainEvent,
  OrchestrationV2ExecutionNode,
  OrchestrationV2TurnItem,
  ThreadId,
} from "@nodex/runtime-contracts";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import { type LogSequences, nextSequenceSql } from "../persistence/OrchestrationEventStore.ts";
import {
  decodeMessagePayload,
  decodeNodePayload,
  decodeTurnItemPayload,
} from "./ProjectionStore.ts";
import { turnItemPayloadSql } from "./turnItemStorage.ts";

/** Each Run numbers its items in its own range; items without a Run share the first. */
const POSITIONS_PER_RUN = 1_000_000;

export interface Rows {
  readonly node: OrchestrationV2ExecutionNode;
  readonly message: OrchestrationV2ConversationMessage;
  readonly item: OrchestrationV2TurnItem;
}
export type RowKind = keyof Rows;

export interface WriteTarget {
  readonly kind: RowKind;
  readonly threadId: ThreadId;
  readonly id: string;
  readonly runId: string | null;
  /** The Run's ordinal, when the same write creates the Run. */
  readonly runOrdinal?: number | undefined;
  /** Whether the stored row is needed, to tell a repeated snapshot from a new one. */
  readonly compared: boolean;
}

/** How much of a streaming text is stored, and the revision the next append follows. */
export interface TextHead {
  readonly offset: number;
  readonly revision: number;
}

interface KnownRow {
  readonly runId: string | null;
  /** Undefined when it was not asked for, null when there is no row. */
  row: string | Rows[RowKind] | null | undefined;
  position: number | null;
  /** Null when the item is not streaming text, undefined when a later write may have moved it. */
  text: TextHead | null | undefined;
  /** The range a new position comes from, and the last one taken when it was read. */
  readonly range: { readonly first: number; readonly last: number | null } | undefined;
}

const keyOf = (kind: RowKind, { threadId, id }: { threadId: ThreadId; id: string }) =>
  JSON.stringify([kind, threadId, id]);
export const targetOf = <K extends RowKind>(
  kind: K,
  { threadId, id, runId }: Rows[K],
  compared: boolean,
  runOrdinal?: number,
): WriteTarget => ({ kind, threadId, id, runId, compared, runOrdinal });
const decode = {
  node: decodeNodePayload,
  message: decodeMessagePayload,
  item: decodeTurnItemPayload,
};

export type WriteBasis = ReturnType<typeof make>;

/**
 * What a write transaction must know before it can write: where the log ends, each item's position
 * in its Thread, and the stored rows it compares repeated snapshots with. `load` reads all of it for
 * every row the transaction is about to write in one trip to the database, so the number of trips
 * does not grow with the number of events. A row nobody announced is read when it comes up.
 *
 * It belongs to one transaction, which holds the only writer, and follows what that transaction
 * writes.
 */
export const make = (sql: SqlClient.SqlClient, sequences: LogSequences) => {
  const known = new Map<string, KnownRow>();
  const written = new Set<string>();
  /** The last position taken in each range by this transaction. */
  const taken = new Map<string, number>();

  const load = Effect.fnUntraced(function* (wanted: ReadonlyArray<WriteTarget>) {
    const missing = new Map(
      wanted.flatMap((target) => {
        const key = keyOf(target.kind, target);
        const current = known.get(key);
        return current !== undefined && (current.row !== undefined || !target.compared)
          ? []
          : [[key, target] as const];
      }),
    );
    if (missing.size === 0 && sequences.next !== undefined) return;
    const targets = Array.from(missing);
    const rows = yield* sql<{
      readonly target: number;
      readonly position: number | null;
      readonly first: number | null;
      readonly last: number | null;
      readonly payload_json: string | null;
      readonly text_length: number | null;
      readonly text_revision: number | null;
    }>`
      WITH wanted AS (
        SELECT key AS target, value ->> '$.kind' AS kind, value ->> '$.threadId' AS thread_id,
          value ->> '$.id' AS id, value ->> '$.runId' AS run_id,
          value ->> '$.runOrdinal' AS run_ordinal, value ->> '$.compared' AS compared
        FROM json_each(${JSON.stringify(targets.map(([, target]) => target))})
      ), item AS (
        SELECT target, thread_id, id, compared, ${POSITIONS_PER_RUN} * COALESCE(run_ordinal,
          (SELECT run.ordinal FROM orchestration_v2_projection_runs AS run
            WHERE run.thread_id = wanted.thread_id AND run.run_id = wanted.run_id), 0) AS first
        FROM wanted WHERE kind = 'item'
      )
      SELECT -1 AS target, ${nextSequenceSql(sql)} AS position, NULL AS first, NULL AS last,
        NULL AS payload_json, NULL AS text_length, NULL AS text_revision
      UNION ALL
      SELECT target,
        (SELECT placed.ordinal FROM orchestration_v2_turn_item_positions AS placed
          WHERE placed.thread_id = item.thread_id AND placed.turn_item_id = item.id),
        first,
        (SELECT MAX(placed.ordinal) FROM orchestration_v2_turn_item_positions AS placed
          WHERE placed.thread_id = item.thread_id
            AND placed.ordinal BETWEEN item.first AND item.first + ${POSITIONS_PER_RUN - 1}),
        CASE WHEN compared THEN ${sql.literal(turnItemPayloadSql("stored"))} END,
        stored.text_length, stored.text_revision
      FROM item LEFT JOIN orchestration_v2_projection_turn_items AS stored
        ON stored.turn_item_id = item.id AND stored.thread_id = item.thread_id
      UNION ALL
      SELECT target, NULL, NULL, NULL,
        (SELECT stored.payload_json FROM orchestration_v2_projection_nodes AS stored
          WHERE stored.node_id = wanted.id AND stored.thread_id = wanted.thread_id), NULL, NULL
      FROM wanted WHERE kind = 'node'
      UNION ALL
      SELECT target, NULL, NULL, NULL,
        (SELECT stored.payload_json FROM orchestration_v2_projection_messages AS stored
          WHERE stored.message_id = wanted.id AND stored.thread_id = wanted.thread_id), NULL, NULL
      FROM wanted WHERE kind = 'message'
    `;
    for (const row of rows) {
      if (row.target < 0) {
        sequences.next ??= row.position!;
        continue;
      }
      const [key, target] = targets[row.target]!;
      known.set(key, {
        runId: target.runId,
        row: target.compared ? row.payload_json : undefined,
        position: row.position,
        text:
          row.text_length === null
            ? null
            : { offset: row.text_length, revision: row.text_revision! },
        range: row.first === null ? undefined : { first: row.first, last: row.last },
      });
    }
  });

  const get = Effect.fnUntraced(function* (target: WriteTarget) {
    yield* load([target]);
    return known.get(keyOf(target.kind, target))!;
  });

  return {
    load,
    /** The stored row, or what this transaction last wrote to it. */
    stored: Effect.fnUntraced(function* <K extends RowKind>(kind: K, offered: Rows[K]) {
      const entry = yield* get(targetOf(kind, offered, true));
      if (typeof entry.row === "string") entry.row = yield* decode[kind](entry.row);
      return entry.row as Rows[K] | null;
    }),
    wrote: <K extends RowKind>(kind: K, row: Rows[K]) => {
      const key = keyOf(kind, row);
      written.add(key);
      const entry = known.get(key);
      if (entry === undefined)
        known.set(key, {
          runId: row.runId,
          row,
          position: null,
          text: undefined,
          range: undefined,
        });
      else Object.assign(entry, { row, text: undefined });
    },
    /** Where the next append to a streaming text goes, or null when it is not one. */
    textHead: Effect.fnUntraced(function* (threadId: ThreadId, id: string) {
      const target = { kind: "item", threadId, id, runId: null, compared: false } as const;
      const entry = yield* get(target);
      if (entry.text !== undefined) return entry.text;
      known.delete(keyOf("item", target));
      return (yield* get(target)).text ?? null;
    }),
    /** Gives an item its permanent position in its Thread, a new one the first time. */
    place: Effect.fnUntraced(function* (item: OrchestrationV2TurnItem, runOrdinal?: number) {
      const target = targetOf("item", item, false, runOrdinal);
      let entry = yield* get(target);
      if (entry.position === null && (entry.range === undefined || entry.runId !== item.runId)) {
        known.delete(keyOf("item", item));
        entry = yield* get(target);
      }
      if (entry.position === null) {
        const { first, last } = entry.range!;
        const range = JSON.stringify([item.threadId, first]);
        entry.position = (taken.get(range) ?? last ?? first) + 1;
        taken.set(range, entry.position);
        // An item without a position was never written.
        entry.row = null;
        written.add(keyOf("item", item));
        yield* sql`
          INSERT INTO orchestration_v2_turn_item_positions (thread_id, turn_item_id, ordinal)
          VALUES (${item.threadId}, ${item.id}, ${entry.position})
        `;
      }
      return item.ordinal === entry.position ? item : { ...item, ordinal: entry.position };
    }),
    /** Follows applied events: anything but these snapshots may change rows of other kinds. */
    applied: (events: ReadonlyArray<OrchestrationV2DomainEvent>) => {
      for (const { type, payload, threadId } of events) {
        switch (type) {
          case "node.updated":
          case "message.updated":
          case "turn-item.updated":
          case "plan.updated":
            break;
          case "turn-item.text-appended": {
            const key = keyOf("item", { threadId, id: payload.itemId });
            const entry = known.get(key);
            written.add(key);
            const text = {
              offset: payload.offset + payload.text.length,
              revision: payload.revision,
            };
            if (entry !== undefined) Object.assign(entry, { row: undefined, text });
            break;
          }
          default:
            known.clear();
            return;
        }
      }
    },
    /** Forgets the rows written since the last call: that part of the transaction may yet be lost. */
    forgetWritten: () => {
      for (const key of written) known.delete(key);
      written.clear();
    },
  };
};
