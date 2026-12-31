import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { decodeCodexAsyncQuestionReplies } from "../../nodex/CodexConventions.ts";
import { questionRepliesText } from "../../orchestration-v2/AsyncQuestionReplyBatch.ts";

/**
 * A message that answered an Agent's questions kept what the Agent was sent beside its text, and
 * the text held a bare answer or a table of question ids. Answers now travel with their questions
 * and the text shows both. Codex's reply envelope names each pair; what another Agent was sent is
 * already readable, so the text takes those words.
 *
 * Rollback rebuilds projections from events, so the events a message came from change with it.
 */
const SEPARATE_WORDS = '"providerText"';

const namedAnswers = (providerText: string) => {
  const envelope = decodeCodexAsyncQuestionReplies(providerText);
  if (envelope === null) return { text: providerText };
  const replies = envelope.map(({ questionItemId, question, answer }) => ({
    questionId: questionItemId,
    question,
    answer,
  }));
  return {
    text: questionRepliesText(replies),
    questionReplies: { replyFormat: "codex_question_reply", replies },
  };
};

const revisedMessage = (payloadJson: string) => {
  const { providerText, ...payload } = JSON.parse(payloadJson) as {
    readonly providerText?: unknown;
  };
  if (typeof providerText !== "string") return null;
  const answers = namedAnswers(providerText);
  return { answers, payloadJson: JSON.stringify({ ...payload, ...answers }) };
};

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const messages = yield* sql<{
    readonly message_id: string;
    readonly thread_id: string;
    readonly payload_json: string;
  }>`SELECT message_id, thread_id, payload_json FROM orchestration_v2_projection_messages
    WHERE role = 'user' AND instr(payload_json, ${SEPARATE_WORDS}) > 0`;
  for (const message of messages) {
    const revised = revisedMessage(message.payload_json);
    if (revised === null) continue;
    const { answers } = revised;
    yield* sql`UPDATE orchestration_v2_projection_messages SET payload_json = ${revised.payloadJson}
      WHERE message_id = ${message.message_id}`;
    yield* sql`UPDATE orchestration_v2_projection_threads
      SET conversation_preview = ${Array.from(answers.text.slice(0, 1024)).slice(0, 512).join("")}
      WHERE thread_id = ${message.thread_id} AND conversation_preview_id = ${message.message_id}`;

    const items = yield* sql<{
      readonly turn_item_id: string;
      readonly payload_json: string;
    }>`SELECT turn_item_id, payload_json FROM orchestration_v2_projection_turn_items
      WHERE thread_id = ${message.thread_id} AND type = 'user_message'
        AND json_extract(payload_json, '$.messageId') = ${message.message_id}`;
    for (const item of items)
      yield* sql`UPDATE orchestration_v2_projection_turn_items
        SET payload_json = ${JSON.stringify({ ...JSON.parse(item.payload_json), ...answers })}
        WHERE turn_item_id = ${item.turn_item_id}`;

    const events = yield* sql<{
      readonly sequence: number;
      readonly event_type: string;
      readonly payload_json: string;
    }>`SELECT sequence, event_type, payload_json FROM orchestration_events
      WHERE aggregate_kind = 'thread' AND stream_id = ${message.thread_id}
        AND event_type IN ('message.updated', 'turn-item.updated')
        AND instr(payload_json, ${message.message_id}) > 0`;
    for (const event of events) {
      const payload = JSON.parse(event.payload_json) as {
        readonly id?: unknown;
        readonly type?: unknown;
        readonly messageId?: unknown;
      };
      const payloadJson =
        event.event_type === "message.updated"
          ? payload.id === message.message_id
            ? revisedMessage(event.payload_json)?.payloadJson
            : undefined
          : payload.type === "user_message" && payload.messageId === message.message_id
            ? JSON.stringify({ ...payload, ...answers })
            : undefined;
      if (payloadJson === undefined) continue;
      yield* sql`UPDATE orchestration_events SET payload_json = ${payloadJson}
        WHERE sequence = ${event.sequence}`;
    }
  }
});
