import type { OrchestrationV2TurnItem } from "@nodex/runtime-contracts";

export type TurnItemText = Extract<
  OrchestrationV2TurnItem,
  { type: "assistant_message" | "reasoning" }
>;

export function isTurnItemText(item: OrchestrationV2TurnItem): item is TurnItemText {
  return item.type === "assistant_message" || item.type === "reasoning";
}

/** Keep JSON escaping across chunks, including lone UTF-16 surrogates. */
export const encodeTextChunk = (text: string) => JSON.stringify(text).slice(1, -1);

/** SQL for an item's JSON, before command output is attached. Aliases are internal constants. */
export const turnItemTextPayloadSql = (alias: string) =>
  `CASE WHEN ${alias}.text_length IS NULL OR ${alias}.text_length = 0 THEN ${alias}.payload_json
    ELSE json_set(${alias}.payload_json, '$.text', json('"' || (
      SELECT group_concat(text_json, '') FROM (
        SELECT chunk.text_json
        FROM orchestration_v2_projection_turn_item_text_chunks chunk
        WHERE chunk.thread_id = ${alias}.thread_id AND chunk.item_id = ${alias}.turn_item_id
        ORDER BY chunk.revision
      )
    ) || '"')) END`;

/** SQL for an item's complete JSON; `alias` names a row of the turn item projection. */
export const turnItemPayloadSql = (alias: string) =>
  `CASE WHEN ${alias}.output_zstd IS NULL THEN ${turnItemTextPayloadSql(alias)}
    ELSE json_set(${alias}.payload_json, '$.output', zstd_text(${alias}.output_zstd)) END`;
