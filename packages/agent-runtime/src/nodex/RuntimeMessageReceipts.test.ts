import { assert, it } from "@effect/vitest";
import { CommandId, MessageId, ProviderInstanceId, ThreadId } from "@nodex/runtime-contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Layer from "effect/Layer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as ServerConfig from "../config.ts";
import { attachmentRelativePath, resolveSeparateOriginalPath } from "../attachmentStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { make, type RuntimeMessageAdmission } from "./RuntimeMessageReceipts.ts";

const input: RuntimeMessageAdmission = {
  messageId: MessageId.make("message"),
  threadId: ThreadId.make("thread"),
  commandId: CommandId.make("command"),
  fingerprint: "a".repeat(64),
  mode: "auto",
};
// These fixtures exercise the persisted command/receipt contract, including delayed queued items.
const accepted = Effect.fnUntraced(function* (
  intent: "turn_start" | "steer" | null,
  steeringRestart = false,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO orchestration_command_receipts
    (command_id,aggregate_kind,aggregate_id,command_type,accepted_at,result_sequence,status,error)
    VALUES('command','thread','thread','message.dispatch','2026-10-27T00:00:00Z',1,'accepted',NULL)`;
  const events = [
    { type: "message.updated", payload: { id: "message", runId: "run", text: "x".repeat(100000) } },
    ...(steeringRestart
      ? [{ type: "run-attempt.created", payload: { reason: "steering_restart" } }]
      : []),
    ...(intent
      ? [
          {
            type: "turn-item.updated",
            payload: { type: "user_message", messageId: "message", inputIntent: intent },
          },
        ]
      : []),
  ];
  for (const [index, event] of events.entries())
    yield* sql`INSERT INTO orchestration_events
      (event_id,aggregate_kind,stream_id,stream_version,event_type,occurred_at,command_id,actor_kind,payload_json,metadata_json,application_event_version)
      VALUES(${`event-${index}`},'thread','thread',${index},${event.type},'2026-10-27T00:00:00Z','command','agent',${JSON.stringify(event.payload)},'{}',2)`;
  yield* sql`INSERT INTO orchestration_v2_projection_runs
    (run_id,thread_id,ordinal,provider,provider_instance_id,status,requested_at,payload_json)
    VALUES('run','thread',1,'codex','codex','running','2026-10-27T00:00:00Z','{"delegatedTaskId":"task"}')`;
});

it.effect(
  "replays canonical delivery after mutable configuration and message state have changed",
  () =>
    Effect.gen(function* () {
      const owner = yield* make;
      assert.isNull(yield* owner.replay(input));
      yield* owner.admit(input);
      assert.isNull(yield* owner.replay(input), "Admission alone never claims delivery");
      yield* accepted("turn_start");
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE orchestration_v2_projection_runs SET status='completed' WHERE run_id='run'`;
      const replay = yield* (yield* make).replay(input);
      assert.deepEqual(replay, {
        sequence: 1,
        messageId: input.messageId,
        runId: "run",
        status: "completed",
        delivery: "started",
        taskId: "task",
      });
      assert.deepEqual((yield* sql`SELECT COUNT(*) AS count FROM orchestration_events`)[0], {
        count: 2,
      });
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("binds one immutable request through concurrent admission and owner recreation", () =>
  Effect.gen(function* () {
    const owner = yield* make;
    yield* Effect.all([owner.admit(input), owner.admit(input)], { concurrency: 2 });
    const recreated = yield* make;
    for (const changed of [
      { ...input, fingerprint: "b".repeat(64) },
      { ...input, threadId: ThreadId.make("foreign") },
      { ...input, commandId: CommandId.make("foreign-command") },
    ]) {
      assert.equal((yield* recreated.admit(changed).pipe(Effect.result))._tag, "Failure");
      assert.equal((yield* recreated.replay(changed).pipe(Effect.result))._tag, "Failure");
    }
    const sql = yield* SqlClient.SqlClient;
    assert.deepEqual(
      (yield* sql`SELECT COUNT(*) AS count FROM orchestration_v2_message_admissions`)[0],
      { count: 1 },
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "retains queued delivery when its Run later starts, and rejects missing canonical evidence",
  () =>
    Effect.gen(function* () {
      const owner = yield* make;
      yield* owner.admit({ ...input, mode: "queue" });
      yield* accepted(null);
      assert.equal((yield* owner.replay(input))?.delivery, "queued");
      const sql = yield* SqlClient.SqlClient;
      yield* sql`DELETE FROM orchestration_v2_projection_runs WHERE run_id='run'`;
      assert.equal((yield* owner.replay(input).pipe(Effect.result))._tag, "Failure");
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect.each([
  { mode: "restart", steeringRestart: false, delivery: "restarted" },
  { mode: "steer", steeringRestart: true, delivery: "restarted" },
  { mode: "steer", steeringRestart: false, delivery: "steered" },
] as const)(
  "replays $mode as $delivery (replacement attempt=$steeringRestart)",
  ({ mode, steeringRestart, delivery }) =>
    Effect.gen(function* () {
      const owner = yield* make;
      yield* owner.admit({ ...input, mode });
      yield* accepted("steer", steeringRestart);
      assert.equal((yield* owner.replay(input))?.delivery, delivery);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("replays the same receipt from projections once pruning has taken its events", () =>
  Effect.gen(function* () {
    const owner = yield* make;
    yield* owner.admit({ ...input, mode: "steer" });
    yield* accepted("steer", true);
    const sql = yield* SqlClient.SqlClient;
    // What the command left in the projections: a steering restart made this the Run's message.
    yield* sql`UPDATE orchestration_v2_projection_runs
      SET payload_json='{"delegatedTaskId":"task","userMessageId":"message"}'`;
    yield* sql`INSERT INTO orchestration_v2_projection_messages
      (message_id,thread_id,run_id,node_id,role,streaming,created_at,updated_at,payload_json)
      VALUES('message','thread','run',NULL,'user',0,'2026-10-27T00:00:00Z','2026-10-27T00:00:00Z','{}')`;
    yield* sql`INSERT INTO orchestration_v2_projection_turn_items
      (turn_item_id,thread_id,run_id,ordinal,type,status,updated_at,payload_json)
      VALUES('item','thread','run',1,'user_message','completed','2026-10-27T00:00:00Z',
        '{"type":"user_message","messageId":"message","inputIntent":"steer"}')`;
    const exact = yield* owner.replay(input);
    assert.equal(exact?.delivery, "restarted");

    yield* sql`INSERT INTO orchestration_v2_projection_metadata
      (projection_name,schema_version,last_sequence,updated_at)
      VALUES('event-log-pruned-through',0,10,'2026-10-29T00:00:00Z')`;
    yield* sql`DELETE FROM orchestration_events WHERE command_id='command'`;
    assert.deepEqual(yield* owner.replay(input), exact);
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "stages original launch settings and independent attachment bytes before admission, then releases the duplicate body on acceptance",
  () =>
    Effect.gen(function* () {
      const owner = yield* make;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const config = yield* ServerConfig.ServerConfig;
      const source = path.join(config.attachmentsDir, "draft-source.txt");
      yield* fs.writeFileString(source, "original");
      const copySource = path.join(config.attachmentsDir, "draft-copy.jpg");
      yield* fs.writeFileString(copySource, "copy");
      const request = {
        ...input,
        launchId: "launch",
        sessionId: "session",
        title: "Draft",
        acceptedAt: 1,
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "original-model" },
        interactionMode: "plan" as const,
        runtimeMode: "approval-required" as const,
        message: {
          messageId: input.messageId,
          text: "",
          attachments: [],
          skillInvocations: [
            {
              name: "review",
              path: "/workspace/review/SKILL.md",
              instanceId: "codex",
              cwd: "/workspace",
            },
          ],
        },
        resources: [
          {
            name: "evidence.png",
            mimeType: "image/jpeg",
            sizeBytes: 4,
            source: copySource,
            width: 20,
            height: 10,
            original: { kind: "kept" as const, source, mimeType: "image/png", sizeBytes: 8 },
          },
        ],
      };
      const staged = yield* owner.stage(request);
      yield* fs.remove(source);
      yield* fs.remove(copySource);
      const recreated = yield* make;
      assert.deepEqual(yield* recreated.stage(request), staged);
      assert.equal(staged.interactionMode, "plan");
      assert.equal(staged.runtimeMode, "approval-required");
      assert.deepEqual(staged.modelSelection, request.modelSelection);
      assert.deepEqual(staged.message.skillInvocations, request.message.skillInvocations);
      assert.equal(
        yield* fs.readFileString(
          path.join(config.attachmentsDir, attachmentRelativePath(staged.message.attachments[0]!)!),
        ),
        "copy",
      );
      const originalPath = resolveSeparateOriginalPath({
        attachmentsDir: config.attachmentsDir,
        attachment: staged.message.attachments[0]!,
      });
      assert.equal(yield* fs.readFileString(originalPath!), "original");
      yield* accepted("turn_start");
      assert.isNull(
        yield* recreated.launch(input),
        "The canonical receipt atomically releases pending launch context",
      );
      assert.equal((yield* recreated.replay({ ...input, launch: true }))?.delivery, "started");
      const changedMessage = {
        ...request,
        messageId: MessageId.make("different-message"),
        commandId: CommandId.make("different-command"),
      };
      const conflict = yield* recreated
        .replay({ ...changedMessage, launch: true })
        .pipe(Effect.flip);
      assert.equal(conflict._tag, "RuntimeMessageIdentityConflictError");
      const stageConflict = yield* recreated.stage(changedMessage).pipe(Effect.flip);
      assert.equal(stageConflict._tag, "RuntimeMessageIdentityConflictError");
      assert.equal((yield* recreated.replay(input))?.delivery, "started");
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          SqlitePersistence.layerMemory,
          ServerConfig.layerTest(process.cwd(), { prefix: "runtime-message-launch-" }),
        ).pipe(Layer.provideMerge(NodeServices.layer)),
      ),
    ),
);
