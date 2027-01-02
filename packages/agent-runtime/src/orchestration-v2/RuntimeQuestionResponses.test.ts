import { seedOptionalQuestion } from "./testkit/OptionalQuestion.ts";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  EventId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@nodex/runtime-contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { pendingUserQuestionIds } from "../nodex/PendingUserQuestions.ts";
import { readSessionAttention } from "./SessionAttention.ts";
import { ProviderRuntimeRecoveryService } from "./ProviderRuntimeRecoveryService.ts";
import * as EventStore from "./EventStore.ts";
import { readWaiting } from "./RunAdmission.ts";
import * as Layer from "effect/Layer";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import { providerMessageText } from "./MessageDelivery.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderEventIngestor from "./ProviderEventIngestor.ts";
import * as IdAllocator from "@nodex/provider-core/server/IdAllocator";
import {
  ExecutionHost,
  ExecutionHostError,
  MessageInvocation,
} from "@nodex/provider-core/server/ExecutionHost";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";
import { decodeCodexAsyncQuestionReplies } from "../nodex/CodexConventions.ts";
import type * as ProviderAdapter from "@nodex/provider-core/server/ProviderAdapter";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for metadata controls"),
} as ProviderAdapter.ProviderAdapterV2["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.mergeAll(
  layerDatabase,
  Layer.merge(ProjectionStore.layer, EventStore.layer).pipe(Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "question-responses" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
);
const layerReceipt = Layer.mergeAll(
  layerTest,
  ProviderEventIngestor.layer.pipe(
    Layer.provide(Layer.mergeAll(layerTest, IdAllocator.layer, ThreadCommandExecutor.layer)),
  ),
);

const seedQuestion = (suffix: string, running = false) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make(`question-test:${suffix}`);
    const now = yield* DateTime.now;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${suffix}`),
      threadId,
      projectId: ProjectId.make(`project:${suffix}`),
      title: "Questions",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    let runId: RunId | null = null;
    let providerThreadId: ProviderThreadId | null = null;
    const providerTurnId = ProviderTurnId.make(`turn:${suffix}`);
    if (running) {
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`start:${suffix}`),
        threadId,
        messageId: MessageId.make(`start:${suffix}`),
        text: "Work while I decide",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      const projection = yield* projections.getThreadProjection(threadId);
      const run = projection.runs[0]!;
      const attempt = projection.attempts[0]!;
      runId = run.id;
      providerThreadId = run.providerThreadId;
      for (const event of [
        {
          type: "run.updated" as const,
          payload: { ...run, status: "running" as const, startedAt: now },
        },
        {
          type: "run-attempt.updated" as const,
          payload: { ...attempt, status: "running" as const, providerTurnId, startedAt: now },
        },
        {
          type: "provider-turn.updated" as const,
          payload: {
            id: providerTurnId,
            providerThreadId: providerThreadId!,
            nodeId: run.rootNodeId!,
            runAttemptId: run.activeAttemptId!,
            nativeTurnRef: null,
            ordinal: 1,
            status: "running" as const,
            startedAt: now,
            completedAt: null,
          },
        },
      ])
        yield* projections.apply({
          id: EventId.make(`seed:${suffix}:${event.type}`),
          threadId,
          occurredAt: now,
          ...event,
        });
    }
    const { requestId, itemId } = yield* seedOptionalQuestion(threadId, suffix, {
      runId,
      providerThreadId,
      providerTurnId,
    });
    return { orchestrator, projections, threadId, requestId, runId, itemId };
  });

it.effect("replaying a question cannot undo a partial answer or revive a dismissal", () =>
  Effect.gen(function* () {
    const { threadId, requestId, projections, orchestrator } = yield* seedQuestion("replay");
    const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
    const context = () => projections.getRuntimeResponseContext(threadId, requestId);
    const { request, node, item } = yield* context();
    assert.ok(request && node && item?.type === "user_input_request");
    const driver = adapter.driver;
    const replay = (id = requestId) =>
      Effect.forEach(
        [
          { type: "node.updated", driver, node: { ...node, runtimeRequestId: id } },
          { type: "turn_item.updated", driver, turnItem: { ...item, requestId: id } },
          { type: "runtime_request.updated", driver, runtimeRequest: { ...request, id } },
        ] satisfies ProviderAdapter.ProviderAdapterV2Event[],
        (event) =>
          ingestor.ingestNormalized({
            providerSessionId: ProviderSessionId.make("replay-session"),
            providerInstanceId: instanceId,
            threadId,
            event,
          }),
      ).pipe(Effect.map((batches) => batches.flat()));
    const pending = projections
      .getThreadRecords(threadId, ["runtimeRequests"], { pendingUserQuestions: true })
      .pipe(Effect.map((records) => pendingUserQuestionIds(records.runtimeRequests)));
    assert.isEmpty(yield* replay());
    assert.deepEqual(yield* pending, [requestId]);
    assert.deepEqual((yield* readSessionAttention([threadId])).get(threadId)?.requestIds, [
      requestId,
    ]);
    yield* orchestrator.dispatch({
      type: "runtime-request.respond",
      commandId: CommandId.make("answer:replay"),
      threadId,
      requestId,
      answers: { first: "Keep this" },
    });
    const partial = yield* context();
    assert.ok(partial.item?.type === "user_input_request");
    assert.deepEqual(partial.item.questionAnswer?.answers, { first: "Keep this" });
    assert.isEmpty(yield* replay());
    assert.deepEqual(yield* context(), partial);
    yield* orchestrator.dispatch({
      type: "thread.user-input.dismiss",
      commandId: CommandId.make("dismiss:replay"),
      threadId,
      requestId,
    });
    assert.isEmpty(yield* replay());
    // A card persisted with a random id must also survive the first deterministic replay.
    assert.isEmpty(yield* replay(RuntimeRequestId.make("new-id-for-same-native-question")));
    const dismissed = yield* context();
    assert.equal(dismissed.request?.status, "resolved");
    assert.equal(dismissed.node?.status, "cancelled");
    assert.equal(dismissed.item?.status, "cancelled");
    assert.isEmpty(yield* pending);
    assert.isFalse((yield* readSessionAttention([threadId])).has(threadId));
  }).pipe(Effect.provide(layerReceipt)),
);

it.effect("startup expires only unanswerable questions and records the repair once", () =>
  Effect.gen(function* () {
    const { threadId, requestId, projections } = yield* seedQuestion("orphans");
    const recovery = yield* ProviderRuntimeRecoveryService;
    const store = yield* EventStore.EventStoreV2;
    const canonical = yield* projections.getRuntimeResponseContext(threadId, requestId);
    const request = canonical.request;
    assert.ok(request);
    const orphans = [
      { ...request, id: RuntimeRequestId.make("superseded") },
      { ...request, id: RuntimeRequestId.make("missing"), nodeId: NodeId.make("no-card") },
    ];
    for (const orphan of orphans) {
      yield* projections.apply({
        id: EventId.make(orphan.id),
        threadId,
        type: "runtime-request.updated",
        occurredAt: request.createdAt,
        payload: orphan,
      });
    }
    assert.equal((yield* recovery.recover).closedRequests, 2);
    assert.equal((yield* recovery.recover).closedRequests, 0);
    assert.equal((yield* recovery.reconcile("shutdown")).closedRequests, 0);
    assert.deepEqual(yield* projections.getRuntimeResponseContext(threadId, requestId), canonical);
    assert.deepEqual((yield* readSessionAttention([threadId])).get(threadId)?.requestIds, [
      requestId,
    ]);
    const repairs = yield* store
      .read({ threadId, eventType: "runtime-request.updated" })
      .pipe(Stream.runCollect);
    assert.sameMembers(
      repairs.flatMap(({ event }) => {
        if (event.type !== "runtime-request.updated") return [];
        assert.equal(event.payload.status, "expired");
        assert.equal(event.payload.responseCapability.type, "not_resumable");
        assert.isNotNull(event.payload.resolvedAt);
        return [event.payload.id];
      }),
      orphans.map((orphan) => orphan.id),
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("keeps unanswered siblings pending and records each answer batch exactly once", () =>
  Effect.gen(function* () {
    const fixture = yield* seedQuestion("partial");
    const sibling = yield* seedOptionalQuestion(fixture.threadId, "other-request");
    yield* TestClock.adjust("1 second");
    const first = {
      type: "runtime-request.respond" as const,
      commandId: CommandId.make("answer:partial:first"),
      threadId: fixture.threadId,
      requestId: fixture.requestId,
      answers: { first: "Use the screenshot" },
    };
    const accepted = yield* fixture.orchestrator.dispatch(first);
    assert.deepEqual(yield* readWaiting(fixture.threadId), []);
    assert.deepEqual(yield* fixture.orchestrator.dispatch(first), accepted);
    const partial = yield* fixture.projections.getRuntimeResponseContext(
      fixture.threadId,
      fixture.requestId,
    );
    assert.equal(partial.request?.status, "pending");
    assert.deepEqual(partial.request?.answers, { first: "Use the screenshot" });
    assert.equal(partial.node?.status, "waiting");
    assert.equal(partial.item?.status, "waiting");

    const second = {
      ...first,
      commandId: CommandId.make("answer:partial:second"),
      answers: { second: "main" },
    };
    yield* fixture.orchestrator.dispatch(second);
    const completed = yield* fixture.projections.getRuntimeResponseContext(
      fixture.threadId,
      fixture.requestId,
    );
    assert.equal(completed.request?.status, "resolved");
    assert.equal(
      (yield* fixture.projections.getRuntimeRequest(fixture.threadId, sibling.requestId))?.status,
      "pending",
    );
    assert.deepEqual(completed.request?.answers, { first: "Use the screenshot", second: "main" });
    assert.equal(completed.node?.status, "completed");
    assert.ok(completed.item?.type === "user_input_request");
    assert.equal(completed.item.questionAnswer?.messageIds?.length, 2);
    const projection = yield* fixture.projections.getThreadRecords(fixture.threadId, ["messages"]);
    assert.equal(projection.messages.length, 2);
    assert.deepEqual(
      projection.messages.map((message) => message.text),
      ["> Which screenshot?\n\nUse the screenshot", "> Which branch?\n\nmain"],
    );
    // Codex reads answers to its questions from its reply envelope, another Agent the words.
    const [answer] = projection.messages;
    assert.deepEqual(
      decodeCodexAsyncQuestionReplies(
        providerMessageText(answer!, ProviderDriverKind.make("codex")),
      ),
      [
        {
          questionItemId: "first",
          question: "Which screenshot?",
          answer: "Use the screenshot",
        },
      ],
    );
    assert.equal(
      providerMessageText(answer!, ProviderDriverKind.make("claudeAgent")),
      "> Which screenshot?\n\nUse the screenshot",
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("cannot project an answer or its Run before the Host admits the submission", () => {
  const suffix = "member-admission";
  const submission = MessageId.make("question-submission");
  let coreAvailable = false;
  let acceptances = 0;
  const hostLayer = Layer.succeed(ExecutionHost, {
    threadCreationOwner: "host",
    prepareTurn: () => Effect.succeed({}),
    admitMessage: (input) =>
      Effect.gen(function* () {
        assert.deepEqual(input, {
          rootThreadId: ThreadId.make(`question-test:${suffix}`),
          messageId: submission,
          requester: { kind: "member" },
        });
        if (!coreAvailable)
          return yield* new ExecutionHostError({
            operation: "message.admit",
            message: "Nodex could not record who sent this message. Retry the send.",
          });
        acceptances++;
      }),
  });
  return Effect.gen(function* () {
    const f = yield* seedQuestion(suffix);
    const command = {
      type: "runtime-request.respond" as const,
      commandId: CommandId.make("answer:member-admission"),
      threadId: f.threadId,
      requestId: f.requestId,
      answers: { first: "Use the screenshot", second: "main" },
      messageId: submission,
    };
    const dispatch = f.orchestrator.dispatch(command);
    assert.match((yield* Effect.flip(dispatch)).message, /Retry the send/);
    const waiting = yield* f.projections.getThreadProjection(f.threadId);
    assert.deepEqual(waiting.messages, []);
    assert.deepEqual(waiting.runs, []);
    assert.equal(waiting.runtimeRequests[0]?.status, "pending");

    coreAvailable = true;
    const accepted = yield* dispatch;
    const projected = yield* f.projections.getThreadProjection(f.threadId);
    assert.deepEqual(
      projected.messages.map((message) => message.id),
      [submission],
    );
    assert.deepEqual(
      projected.runs.map((run) => run.userMessageId),
      [submission],
    );
    assert.equal(projected.runtimeRequests[0]?.status, "resolved");
    assert.deepEqual(yield* dispatch, accepted);
    assert.equal(acceptances, 1);
  }).pipe(Effect.provide(layerTest.pipe(Layer.provide(hostLayer))));
});

it.effect.each(["queue_after_active", "start_immediately"] as const)(
  "retains a refused steer's pending receipt through %s until provider acceptance",
  (type) => {
    let acceptances = 0;
    let checks = 0;
    const mods = { changes: [{ modId: "guard", name: "Key guard", kind: "hid" as const }] };
    const hostLayer = Layer.succeed(ExecutionHost, {
      threadCreationOwner: "host",
      prepareTurn: () => Effect.succeed({}),
      admitMessage: ({ requester }) =>
        Effect.sync(() => {
          assert.deepEqual(requester, { kind: "member", proof: "steering-member" });
          acceptances++;
        }),
      messageMods: {
        checkMessage: ({ text, parts }) =>
          Effect.sync(() => {
            checks++;
            return { text, parts, mods };
          }),
        rewriteMessage: () => Effect.die("No Mod rewrites here"),
      },
    });
    return Effect.gen(function* () {
      const fixture = yield* seedQuestion(`steer-fallback:${type}`, true).pipe(
        Effect.provideService(MessageInvocation, { memberProof: "steering-member" }),
      );
      const initial = yield* fixture.projections.getThreadProjection(fixture.threadId);
      const original = initial.messages[0]!;
      yield* fixture.orchestrator.dispatch({
        type: "message.delivery.update",
        commandId: CommandId.make(`pending:${type}`),
        threadId: fixture.threadId,
        messageId: original.id,
        delivery: "pending",
      });
      if (type === "start_immediately") {
        const now = yield* DateTime.now;
        yield* fixture.projections.apply({
          id: EventId.make("fallback:completed"),
          type: "run.updated",
          threadId: fixture.threadId,
          occurredAt: now,
          payload: { ...initial.runs[0]!, status: "completed", completedAt: now },
        });
      }
      yield* fixture.orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`fallback:${type}`),
        threadId: fixture.threadId,
        continuationOfRunId: initial.runs[0]!.id,
        messageId: original.id,
        text: original.text,
        attachments: original.attachments,
        createdBy: "user",
        creationSource: "web",
        dispatchMode: { type },
      });
      const queued = yield* fixture.projections.getThreadRecords(fixture.threadId, ["messages"], {
        messageIds: [original.id],
      });
      assert.equal(queued.messages[0]?.delivery, "pending");
      // Sending the same message another way neither checks it again nor forgets what was done.
      assert.deepEqual(queued.messages[0]?.mods, mods);
      assert.equal(checks, 1);
      yield* fixture.orchestrator.dispatch({
        type: "message.delivery.update",
        commandId: CommandId.make(`accepted:${type}`),
        threadId: fixture.threadId,
        messageId: original.id,
        delivery: "accepted",
      });
      const accepted = yield* fixture.projections.getThreadRecords(fixture.threadId, [
        "messages",
        "turnItems",
      ]);
      assert.equal(accepted.messages.length, 1);
      assert.equal(accepted.messages[0]?.delivery, "accepted");
      const item = accepted.turnItems.find(
        (item) => item.type === "user_message" && item.messageId === original.id,
      );
      assert.ok(item?.type === "user_message");
      assert.equal(item.delivery, "accepted");
      assert.equal(acceptances, 1);
    }).pipe(Effect.provide(layerTest.pipe(Layer.provide(hostLayer))));
  },
);

it.effect("delivers only this batch's attachments and preserves earlier answer history", () =>
  Effect.gen(function* () {
    const fixture = yield* seedQuestion("attachment");
    const attachment = {
      type: "image" as const,
      id: "question_image",
      name: "screen.png",
      mimeType: "image/png",
      sizeBytes: 40,
    };
    yield* fixture.orchestrator.dispatch({
      type: "runtime-request.respond",
      commandId: CommandId.make("answer:attachment:first"),
      threadId: fixture.threadId,
      requestId: fixture.requestId,
      answers: { first: "Use the screenshot" },
      attachmentsByQuestionId: { first: [attachment] },
    });
    yield* fixture.orchestrator.dispatch({
      type: "runtime-request.respond",
      commandId: CommandId.make("answer:attachment:second"),
      threadId: fixture.threadId,
      requestId: fixture.requestId,
      answers: { second: "main" },
    });
    const response = yield* fixture.projections.getRuntimeResponseContext(
      fixture.threadId,
      fixture.requestId,
    );
    assert.ok(response.item?.type === "user_input_request");
    assert.deepEqual(response.item.questionAnswer?.attachmentsByQuestionId, {
      first: [attachment],
      second: [],
    });
    const data = yield* fixture.projections.getThreadRecords(fixture.threadId, ["messages"]);
    assert.deepEqual(
      data.messages.map((message) => message.attachments),
      [[attachment], []],
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("accepts newer answer edits after an earlier batch completes", () =>
  Effect.gen(function* () {
    const fixture = yield* seedQuestion("revision");
    const command = {
      type: "runtime-request.respond" as const,
      threadId: fixture.threadId,
      requestId: fixture.requestId,
      commandId: CommandId.make("answer:revision:first"),
      answers: { first: "original", second: "main" },
    };
    yield* fixture.orchestrator.dispatch(command);
    const revision = {
      ...command,
      commandId: CommandId.make("answer:revision:second"),
      answers: { first: "edited while submitting" },
    };
    yield* fixture.orchestrator.dispatch(revision);
    const result = yield* fixture.projections.getRuntimeResponseContext(
      fixture.threadId,
      fixture.requestId,
    );
    assert.deepEqual(result.request?.answers, { first: "edited while submitting", second: "main" });
    const data = yield* fixture.projections.getThreadRecords(fixture.threadId, ["messages"]);
    assert.equal(data.messages.length, 2);
    assert.deepEqual(
      data.messages[1]?.questionReplies?.replies.map((reply) => reply.answer),
      ["edited while submitting"],
    );
    yield* fixture.orchestrator.dispatch({
      ...revision,
      commandId: CommandId.make("answer:revision:unchanged"),
    });
    assert.equal(
      (yield* fixture.projections.getThreadRecords(fixture.threadId, ["messages"])).messages.length,
      2,
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("sends the Agent a waiting answer the way its author rewrote it", () =>
  Effect.gen(function* () {
    const fixture = yield* seedQuestion("rewritten", true);
    yield* fixture.orchestrator.dispatch({
      type: "runtime-request.respond",
      commandId: CommandId.make("answer:rewritten"),
      threadId: fixture.threadId,
      requestId: fixture.requestId,
      answers: { first: "Use the screenshot" },
      queueAnswer: true,
    });
    const waiting = Effect.gen(function* () {
      const { runs, messages } = yield* fixture.projections.getThreadRecords(fixture.threadId, [
        "runs",
        "messages",
      ]);
      const run = runs.find((candidate) => candidate.status === "queued");
      const message = messages.find((candidate) => candidate.id === run?.userMessageId);
      assert.ok(run && message);
      return { run, message };
    });
    const { run, message } = yield* waiting;
    const edit = (text: string) =>
      fixture.orchestrator
        .dispatch({
          type: "queued-run.edit",
          commandId: CommandId.make(`edit:${text}`),
          threadId: fixture.threadId,
          runId: run.id,
          text,
        })
        .pipe(
          Effect.andThen(waiting),
          Effect.map((edited) => edited.message),
        );
    assert.lengthOf(message.questionReplies?.replies ?? [], 1);
    assert.deepEqual((yield* edit(message.text)).questionReplies, message.questionReplies);

    const rewritten = yield* edit("Use both screenshots");
    assert.isUndefined(rewritten.questionReplies);
    assert.equal(providerMessageText(rewritten, adapter.driver), "Use both screenshots");
  }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "preserves explicit empty and whitespace answers for editable initial-value questions",
  () =>
    Effect.gen(function* () {
      const fixture = yield* seedQuestion("editable");
      const context = yield* fixture.projections.getRuntimeResponseContext(
        fixture.threadId,
        fixture.requestId,
      );
      assert.ok(context.item?.type === "user_input_request");
      const now = yield* DateTime.now;
      yield* fixture.projections.apply({
        id: EventId.make("editable:question"),
        type: "turn-item.updated",
        threadId: fixture.threadId,
        occurredAt: now,
        payload: {
          ...context.item,
          questions: context.item.questions.map((question) =>
            question.id === "first"
              ? { ...question, required: true, initialAnswer: "original" }
              : question,
          ),
        },
      });
      const reply = {
        type: "runtime-request.respond" as const,
        threadId: fixture.threadId,
        requestId: fixture.requestId,
        commandId: CommandId.make("editable:empty"),
        answers: { first: "" },
      };
      yield* fixture.orchestrator.dispatch(reply);
      assert.deepEqual(
        (yield* fixture.projections.getRuntimeRequest(fixture.threadId, fixture.requestId))
          ?.answers,
        { first: "" },
      );
      yield* fixture.orchestrator.dispatch({
        ...reply,
        commandId: CommandId.make("editable:whitespace"),
        answers: { first: "  exact text  " },
      });
      const messages = (yield* fixture.projections.getThreadRecords(fixture.threadId, ["messages"]))
        .messages;
      assert.deepEqual(
        messages.map((message) => message.questionReplies?.replies[0]?.answer),
        ["", "  exact text  "],
      );
    }).pipe(Effect.provide(layerTest)),
);

it.effect("rejects foreign question identities without settling the original request", () =>
  Effect.gen(function* () {
    const fixture = yield* seedQuestion("foreign");
    const outcome = yield* fixture.orchestrator
      .dispatch({
        type: "runtime-request.respond",
        commandId: CommandId.make("answer:foreign"),
        threadId: fixture.threadId,
        requestId: fixture.requestId,
        answers: { other: "not this request" },
      })
      .pipe(Effect.result);
    assert.equal(outcome._tag, "Failure");
    assert.equal(
      (yield* fixture.projections.getRuntimeRequest(fixture.threadId, fixture.requestId))?.status,
      "pending",
    );
    assert.equal(
      (yield* fixture.projections.getThreadRecords(fixture.threadId, ["messages"])).messages.length,
      0,
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("preserves message-capable questions when Stop finds no provider session", () =>
  Effect.gen(function* () {
    const fixture = yield* seedQuestion("lost-session", true);
    yield* fixture.orchestrator.dispatch({
      type: "run.interrupt",
      commandId: CommandId.make("stop:lost-session"),
      threadId: fixture.threadId,
      runId: fixture.runId!,
      holdQueue: true,
    });
    const result = yield* fixture.projections.getRuntimeRequest(
      fixture.threadId,
      fixture.requestId,
    );
    assert.equal(result?.status, "pending");
    assert.deepEqual(result?.responseCapability, {
      type: "message",
      replyFormat: "codex_question_reply",
    });
    const stillWaiting = yield* fixture.projections.getRuntimeResponseContext(
      fixture.threadId,
      fixture.requestId,
    );
    assert.equal(stillWaiting.node?.status, "waiting");
    assert.equal(stillWaiting.item?.status, "waiting");
    yield* fixture.orchestrator.dispatch({
      type: "runtime-request.respond",
      commandId: CommandId.make("answer:after-stop"),
      threadId: fixture.threadId,
      requestId: fixture.requestId,
      answers: { first: "still answerable" },
    });
    assert.deepEqual(
      (yield* fixture.projections.getRuntimeRequest(fixture.threadId, fixture.requestId))?.answers,
      { first: "still answerable" },
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "settles the original unknown answer from a later receipt without appending or downgrading it",
  () =>
    Effect.gen(function* () {
      const fixture = yield* seedQuestion("receipt");
      const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
      yield* fixture.orchestrator.dispatch({
        type: "runtime-request.respond",
        commandId: CommandId.make("answer:receipt"),
        threadId: fixture.threadId,
        requestId: fixture.requestId,
        answers: { first: "answer" },
      });
      const initial = yield* fixture.projections.getThreadRecords(fixture.threadId, ["messages"]);
      const messageId = initial.messages[0]!.id;
      yield* fixture.orchestrator.dispatch({
        type: "message.delivery.update",
        commandId: CommandId.make("receipt:unknown"),
        threadId: fixture.threadId,
        messageId,
        delivery: "unknown",
      });
      assert.equal(
        (yield* fixture.projections.getThreadRecords(fixture.threadId, ["messages"])).messages[0]
          ?.delivery,
        "unknown",
      );
      const nativeItemRef = {
        driver: adapter.driver,
        nativeId: "server-message-id",
        strength: "strong" as const,
      };
      yield* ingestor.ingestNormalized({
        providerSessionId: ProviderSessionId.make("receipt-session"),
        providerInstanceId: instanceId,
        threadId: fixture.threadId,
        event: {
          type: "message.delivery.updated",
          driver: adapter.driver,
          threadId: fixture.threadId,
          messageId,
          delivery: "accepted",
          nativeItemRef,
        },
      });
      yield* fixture.orchestrator.dispatch({
        type: "message.delivery.update",
        commandId: CommandId.make("receipt:late-unknown"),
        threadId: fixture.threadId,
        messageId,
        delivery: "unknown",
      });
      const final = yield* fixture.projections.getThreadRecords(fixture.threadId, [
        "messages",
        "turnItems",
      ]);
      assert.equal(final.messages.length, 1);
      assert.equal(final.messages[0]?.id, messageId);
      assert.equal(final.messages[0]?.delivery, "accepted");
      const item = final.turnItems.find(
        (item) => item.type === "user_message" && item.messageId === messageId,
      );
      assert.ok(item?.type === "user_message");
      assert.equal(item.delivery, "accepted");
      assert.deepEqual(item.nativeItemRef, nativeItemRef);
    }).pipe(Effect.provide(layerReceipt)),
);

it.effect(
  "attributes Agent answers durably and replays only the same pending-question operation",
  () =>
    Effect.gen(function* () {
      const f = yield* seedQuestion("agent-attribution");
      const respondedBy = {
        kind: "agent" as const,
        senderThreadId: ThreadId.make("answering-thread"),
        senderSessionId: "answering-session",
      };
      const command = {
        type: "runtime-request.respond" as const,
        commandId: CommandId.make("agent-answer"),
        threadId: f.threadId,
        requestId: f.requestId,
        answers: { first: "Use the screenshot", second: "main" },
        respondedBy,
        requirePending: true,
        responseFingerprint: "exact-answer",
      };
      const first = yield* f.orchestrator.dispatch(command);
      assert.deepEqual(yield* f.orchestrator.dispatch(command), first);
      const response = yield* f.projections.getRuntimeResponseContext(f.threadId, f.requestId);
      assert.deepEqual(response.request?.respondedBy, respondedBy);
      assert.ok(response.item?.type === "user_input_request");
      assert.deepEqual(response.item.questionAnswer?.respondedBy, respondedBy);
      const records = yield* f.projections.getThreadRecords(f.threadId, ["messages", "turnItems"]);
      assert.equal(records.messages.length, 1);
      assert.equal(records.messages[0]?.createdBy, "agent");
      assert.equal(records.messages[0]?.creationSource, "mcp");
      assert.equal(records.messages[0]?.senderThreadId, respondedBy.senderThreadId);
      assert.deepEqual(records.messages[0]?.respondedBy, respondedBy);
      const answerItem = records.turnItems.find((item) => item.type === "user_message");
      assert.ok(answerItem?.type === "user_message");
      assert.deepEqual(answerItem.respondedBy, respondedBy);
      assert.equal(
        (yield* f.orchestrator
          .dispatch({ ...command, commandId: CommandId.make("fresh-agent-answer") })
          .pipe(Effect.result))._tag,
        "Failure",
      );
      assert.equal(
        (yield* f.orchestrator
          .dispatch({ ...command, responseFingerprint: "changed-answer" })
          .pipe(Effect.result))._tag,
        "Failure",
      );
    }).pipe(Effect.provide(layerTest)),
);
