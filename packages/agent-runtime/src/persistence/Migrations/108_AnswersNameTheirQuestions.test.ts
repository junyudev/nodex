import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@nodex/runtime-shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { encodeCodexAsyncQuestionReplies } from "../../nodex/CodexConventions.ts";
import { runMigrations } from "../Migrations.ts";

const thread = "thread:a";
const at = "2026-12-01T00:00:00.000Z";

it.effect("gives stored answers the words and questions their Agent was sent", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 107 });
    yield* sql`INSERT INTO orchestration_v2_projection_threads ${sql.insert({
      thread_id: thread,
      project_id: "project:a",
      title: "Conversation",
      default_provider: "codex",
      provider_instance_id: "codex",
      runtime_mode: "full-access",
      interaction_mode: "default",
      created_at: at,
      updated_at: at,
      conversation_preview: '{"[\\"async\\",0]":"Project","[\\"async\\",1]":"Release"}',
      conversation_preview_id: "message:codex",
      payload_json: "{}",
    })}`;

    const replies = [
      { questionItemId: '["async",0]', question: "Which scope?", answer: "Project" },
      { questionItemId: '["async",1]', question: "Which channel?", answer: "Release" },
    ];
    const codex = {
      id: "message:codex",
      text: '{"[\\"async\\",0]":"Project","[\\"async\\",1]":"Release"}',
      providerText: encodeCodexAsyncQuestionReplies(replies),
    };
    const other = { id: "message:other", text: "main", providerText: "Which branch?\nmain" };
    const plain = { id: "message:plain", text: 'Why does "providerText" appear?' };
    const messages = [codex, other, plain];
    for (const payload of messages) {
      yield* sql`INSERT INTO orchestration_v2_projection_messages ${sql.insert({
        message_id: payload.id,
        thread_id: thread,
        role: "user",
        streaming: 0,
        created_at: at,
        updated_at: at,
        payload_json: JSON.stringify(payload),
      })}`;
    }
    // A message's item repeats its text, and never kept what the Agent was sent.
    const items = messages.map(({ id, text }) => ({
      id: `item:${id}`,
      type: "user_message",
      messageId: id,
      text,
    }));
    for (const [index, payload] of items.entries()) {
      yield* sql`INSERT INTO orchestration_v2_projection_turn_items ${sql.insert({
        turn_item_id: payload.id,
        thread_id: thread,
        ordinal: index,
        type: payload.type,
        status: "completed",
        updated_at: at,
        payload_json: JSON.stringify(payload),
      })}`;
    }
    const events = [
      ...messages.map((payload) => ["message.updated", payload] as const),
      ...items.map((payload) => ["turn-item.updated", payload] as const),
    ];
    for (const [index, [type, payload]] of events.entries()) {
      yield* sql`INSERT INTO orchestration_events ${sql.insert({
        event_id: `event:${index}`,
        aggregate_kind: "thread",
        stream_id: thread,
        stream_version: index,
        event_type: type,
        occurred_at: at,
        actor_kind: "client",
        payload_json: JSON.stringify(payload),
        metadata_json: "{}",
      })}`;
    }

    assert.deepEqual(yield* runMigrations({ toMigrationInclusive: 108 }), [
      [108, "AnswersNameTheirQuestions"],
    ]);

    const codexAnswers = {
      text: "> Which scope?\n\nProject\n\n> Which channel?\n\nRelease",
      questionReplies: {
        replyFormat: "codex_question_reply",
        replies: [
          { questionId: '["async",0]', question: "Which scope?", answer: "Project" },
          { questionId: '["async",1]', question: "Which channel?", answer: "Release" },
        ],
      },
    };
    const otherAnswers = { text: "Which branch?\nmain" };
    const migratedMessages = [
      { id: codex.id, ...codexAnswers },
      { id: other.id, ...otherAnswers },
      plain,
    ];
    const migratedItems = [
      { ...items[0], ...codexAnswers },
      { ...items[1], ...otherAnswers },
      items[2],
    ];
    const payloads = (rows: ReadonlyArray<{ readonly payload_json: string }>) =>
      rows.map((row) => JSON.parse(row.payload_json) as unknown);
    assert.deepEqual(
      payloads(
        yield* sql<{
          readonly payload_json: string;
        }>`SELECT payload_json FROM orchestration_v2_projection_messages ORDER BY rowid`,
      ),
      migratedMessages,
    );
    assert.deepEqual(
      payloads(
        yield* sql<{
          readonly payload_json: string;
        }>`SELECT payload_json FROM orchestration_v2_projection_turn_items ORDER BY ordinal`,
      ),
      migratedItems,
    );
    assert.deepEqual(
      payloads(
        yield* sql<{
          readonly payload_json: string;
        }>`SELECT payload_json FROM orchestration_events ORDER BY sequence`,
      ),
      [...migratedMessages, ...migratedItems],
    );
    assert.deepEqual(
      yield* sql`SELECT conversation_preview FROM orchestration_v2_projection_threads`,
      [{ conversation_preview: codexAnswers.text }],
    );
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
