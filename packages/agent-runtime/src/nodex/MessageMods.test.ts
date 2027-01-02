import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as ExecutionHost from "@nodex/provider-core/server/ExecutionHost";
import type * as ProviderAdapter from "@nodex/provider-core/server/ProviderAdapter";
import {
  CommandId,
  MessageId,
  type OrchestrationV2Command,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@nodex/runtime-contracts";
import { NODEX_FAILURE_CODES } from "@nodex/provider-core/failureCause";
import { describePastedText } from "@nodex/runtime-shared/pastedText";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { resolveAttachmentPath } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import { CodexProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { seedOptionalQuestion } from "../orchestration-v2/testkit/OptionalQuestion.ts";
import * as ProviderReplayHarness from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { makeMessageGuard, rewriteBeforeDelivery } from "./MessageMods.ts";
import { MOD_NOTE_CONTEXT_KIND } from "./MessageWords.ts";

const KEY = "sk-live-42";
const hide = (text: string) => text.replaceAll(KEY, "[key hidden]");
const guard = { modId: "guard", name: "Key guard" };
const writer = { modId: "writer", name: "Plain words" };

/** A Host whose guard hides one key and holds any message that says so. */
function fakeHost(rewrite?: ExecutionHost.MessageModHost["rewriteMessage"]) {
  const checks: ExecutionHost.MessageCheck[] = [];
  const messageMods: ExecutionHost.MessageModHost = {
    checkMessage: (input) => {
      checks.push(input);
      if (input.without.includes(guard.modId))
        return Effect.succeed({ text: input.text, parts: input.parts });
      if (input.text.includes("hold this"))
        return Effect.fail(
          new ExecutionHost.ExecutionHostError({
            operation: "message.check",
            message: "It names a customer.",
            code: NODEX_FAILURE_CODES.messageHeld,
            retryable: false,
            heldBy: [guard],
          }),
        );
      const count = [input.text, ...input.parts].join("\n").split(KEY).length - 1;
      return Effect.succeed({
        text: hide(input.text),
        parts: input.parts.map(hide),
        mods: {
          changes: count ? [{ ...guard, kind: "hid", hidden: [{ label: "key", count }] }] : [],
          ...(rewrite && input.rewritable ? { rewriting: [writer] } : {}),
        },
      });
    },
    rewriteMessage: rewrite ?? (() => Effect.die("No Mod rewrites here")),
  };
  return { checks, messageMods };
}

const instanceId = ProviderInstanceId.make("codex");
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider runs in these tests"),
} as ProviderAdapter.ProviderAdapterV2["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerRuntime = (messageMods: ExecutionHost.MessageModHost) =>
  Layer.mergeAll(
    layerDatabase,
    ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
    ProviderReplayHarness.layerWithRegistry(
      { name: "message-mods" },
      ProviderAdapterRegistry.layerFromAdapters([adapter]),
      { databaseLayer: layerDatabase, runEffectWorker: false },
    ),
  ).pipe(
    Layer.provide(
      Layer.succeed(ExecutionHost.ExecutionHost, {
        threadCreationOwner: "host",
        prepareTurn: () => Effect.succeed({}),
        admitMessage: () => Effect.void,
        messageMods,
      }),
    ),
  );

const threadId = ThreadId.make("thread:mods");
type Dispatch = Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>;
const setup = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make("create"),
    threadId,
    projectId: ProjectId.make("project:mods"),
    title: "Mods",
    modelSelection: { instanceId, model: "gpt-5.1-codex" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  const send = (id: string, text: string, fields: Partial<Dispatch> = {}) =>
    orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`send:${id}:${fields.withoutMods?.join() ?? ""}`),
      threadId,
      messageId: MessageId.make(id),
      text,
      attachments: [],
      createdBy: "user",
      creationSource: "web",
      dispatchMode: { type: "start_immediately" },
      ...fields,
    });
  /** The message, and its place in the transcript once it has one: a queued message does not. */
  const read = (id: string) =>
    projections.getThreadRecords(threadId, ["messages", "turnItems"]).pipe(
      Effect.map(({ messages, turnItems }) => {
        const message = messages.find((entry) => entry.id === id);
        const item = turnItems.find(
          (entry) => entry.type === "user_message" && entry.messageId === id,
        );
        assert.ok(message);
        return { message, item: item?.type === "user_message" ? item : undefined };
      }),
    );
  return { orchestrator, projections, send, read };
});

/** Every table of the Runtime's store with a row that holds the words, whatever it is for. */
const rowsHolding = (words: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const tables = yield* sql<{ readonly name: string }>`SELECT name FROM sqlite_master
      WHERE type='table' AND sql NOT LIKE 'CREATE VIRTUAL%'`;
    const found: string[] = [];
    for (const { name } of tables)
      for (const row of yield* sql`SELECT * FROM ${sql(name)}`) {
        if (JSON.stringify(Object.values(row)).includes(words)) found.push(name);
      }
    return found;
  });

it.effect("stores only what guards left, and nowhere what they hid", () => {
  const { checks, messageMods } = fakeHost();
  return Effect.gen(function* () {
    const { orchestrator, send, read } = yield* setup;
    yield* send("first", `Use ${KEY} to deploy`, {
      context: {
        version: 1,
        records: [
          {
            kind: "selection",
            label: `From ${KEY}`,
            payload: { quotes: [{ text: `key=${KEY}` }] },
          },
        ],
      },
    });
    const { message, item } = yield* read("first");
    for (const entry of [message, item]) {
      assert.ok(entry);
      assert.equal(entry.text, "Use [key hidden] to deploy");
      assert.deepEqual(entry.mods, {
        changes: [{ ...guard, kind: "hid", hidden: [{ label: "key", count: 3 }] }],
      });
    }
    assert.deepEqual(message.context?.records, [
      {
        kind: "selection",
        label: "From [key hidden]",
        payload: { quotes: [{ text: "key=[key hidden]" }] },
      },
    ]);
    assert.deepInclude(checks[0], { rootThreadId: threadId, from: "person", rewritable: true });

    // A queued message is checked again for what its edit brings, and only then replaced.
    yield* send("queued", "Nothing to hide", { dispatchMode: { type: "queue_after_active" } });
    assert.notProperty((yield* read("queued")).message, "mods");
    const { runs } = yield* (yield* ProjectionStore.ProjectionStoreV2).getThreadRecords(threadId, [
      "runs",
    ]);
    const queued = runs.find((run) => run.userMessageId === "queued");
    const edit = {
      type: "queued-run.edit" as const,
      threadId,
      runId: queued!.id,
    };
    // Leaving a Mod out counts for the words it was said about, not for the next ones.
    yield* orchestrator.dispatch({
      ...edit,
      commandId: CommandId.make("without"),
      text: "Plain",
      withoutMods: [guard.modId],
    });
    assert.deepEqual((yield* read("queued")).message.mods, { changes: [], without: [guard.modId] });
    yield* orchestrator.dispatch({ ...edit, commandId: CommandId.make("edit"), text: KEY });
    assert.deepInclude((yield* read("queued")).message, {
      text: "[key hidden]",
      mods: {
        changes: [{ ...guard, kind: "hid", hidden: [{ label: "key", count: 1 }] }],
      },
    });
    yield* orchestrator.dispatch({ ...edit, commandId: CommandId.make("again"), text: "Go on" });
    assert.notProperty((yield* read("queued")).message, "mods");
    assert.deepEqual(yield* rowsHolding(KEY), []);

    // What the Host checked before it sent the edit is not checked again.
    const asked = checks.length;
    const mods = { changes: [{ ...guard, kind: "hid" as const }] };
    yield* orchestrator.dispatch({
      ...edit,
      commandId: CommandId.make("checked"),
      text: "[key hidden]",
      guarded: { mods },
    });
    assert.deepEqual((yield* read("queued")).message.mods, mods);
    assert.equal(checks.length, asked);
  }).pipe(Effect.provide(layerRuntime(messageMods)));
});

it.effect(
  "stores nothing of a held message, and sends it once the person leaves the Mod out",
  () => {
    const { messageMods } = fakeHost();
    return Effect.gen(function* () {
      const { send, read } = yield* setup;
      const refused = yield* Effect.flip(send("held", "Please hold this"));
      assert.deepInclude(refused, {
        _tag: "OrchestratorDispatchError",
        reason: "message_held",
        heldBy: [guard],
      });
      assert.include(refused.message, "It names a customer.");
      assert.deepEqual(yield* rowsHolding("hold this"), []);
      yield* send("held", "Please hold this", { withoutMods: [guard.modId] });
      assert.deepInclude((yield* read("held")).message, {
        text: "Please hold this",
        mods: { changes: [], without: [guard.modId] },
      });
    }).pipe(Effect.provide(layerRuntime(messageMods)));
  },
);

it.effect("checks an answer once, and puts what was left in its place", () => {
  const { checks, messageMods } = fakeHost(() => Effect.die("Answers are never rewritten"));
  return Effect.gen(function* () {
    const { orchestrator, projections, read } = yield* setup;
    const { requestId } = yield* seedOptionalQuestion(threadId, "answer");
    yield* orchestrator.dispatch({
      type: "runtime-request.respond",
      commandId: CommandId.make("answer"),
      threadId,
      requestId,
      messageId: MessageId.make("answer"),
      answers: { first: `The one with ${KEY}`, second: "main" },
    });
    const { request } = yield* projections.getRuntimeResponseContext(threadId, requestId);
    assert.deepEqual(request?.answers, { first: "The one with [key hidden]", second: "main" });
    const { message } = yield* read("answer");
    assert.deepEqual(message.mods, {
      changes: [{ ...guard, kind: "hid", hidden: [{ label: "key", count: 1 }] }],
    });
    assert.deepEqual(yield* rowsHolding(KEY), []);
    assert.equal(checks.length, 1);
    assert.deepInclude(checks[0], { from: "person", rewritable: false });
  }).pipe(Effect.provide(layerRuntime(messageMods)));
});

it.effect("replaces a pasted text before it is stored, and drops a held one", () => {
  const { messageMods } = fakeHost();
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const { attachmentsDir } = yield* ServerConfig.ServerConfig;
    const check = yield* makeMessageGuard;
    const pasted = `first ${KEY}\nsecond`;
    const attachment = {
      type: "file" as const,
      id: "pasted_text",
      name: "pasted.txt",
      mimeType: "text/plain",
      sizeBytes: Buffer.byteLength(pasted),
      source: { _tag: "pasted-text" as const, ...describePastedText(pasted) },
    };
    const file = resolveAttachmentPath({ attachmentsDir, attachment });
    assert.ok(file);
    yield* fs.makeDirectory(attachmentsDir, { recursive: true });
    yield* fs.writeFileString(file, pasted);
    const message = (text: string) => ({
      rootThreadId: threadId,
      from: "person" as const,
      rewritable: true,
      content: { text, attachments: [attachment] },
    });
    const { content, mods } = yield* check(message("See this"));
    const left = hide(pasted);
    assert.equal(yield* fs.readFileString(file), left);
    assert.deepEqual(content.attachments, [
      {
        ...attachment,
        sizeBytes: Buffer.byteLength(left),
        source: { _tag: "pasted-text", ...describePastedText(left) },
      },
    ]);
    assert.deepEqual(mods, {
      changes: [{ ...guard, kind: "hid", hidden: [{ label: "key", count: 1 }] }],
    });

    // A held edit leaves the queued message with everything it had.
    yield* check({ ...message("Please hold this"), kept: [attachment] }).pipe(Effect.flip);
    assert.isTrue(yield* fs.exists(file));
    yield* check(message("Please hold this")).pipe(Effect.flip);
    assert.isFalse(yield* fs.exists(file));
  }).pipe(
    Effect.provideService(ExecutionHost.ExecutionHost, {
      prepareTurn: () => Effect.succeed({}),
      messageMods,
    }),
    Effect.provide(
      Layer.provideMerge(
        ServerConfig.layerTest(process.cwd(), { prefix: "nodex-message-mods-" }),
        NodeServices.layer,
      ),
    ),
  );
});

const deliver = (host: ExecutionHost.MessageModHost, messageId: string) =>
  Effect.flatMap(ThreadManagementService, (threads) =>
    rewriteBeforeDelivery({
      host,
      threads,
      threadId,
      messageId: MessageId.make(messageId),
      effectId: `effect:${messageId}`,
    }),
  );

it.effect("rewrites at hand-over, and repeats it only while nothing was kept", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    let rewrites = 0;
    const { messageMods } = fakeHost((input) =>
      Effect.gen(function* () {
        rewrites++;
        assert.deepInclude(input, {
          rootThreadId: threadId,
          from: "person",
          without: [],
          text: "Ship [key hidden]",
          rewriting: [writer],
        });
        if (rewrites === 1) {
          yield* Deferred.succeed(started, undefined);
          return yield* Effect.never;
        }
        return {
          text: "Ship it, with [key hidden]",
          notes: [{ ...writer, text: "Our deploys need a tag." }],
          changes: [{ ...writer, kind: "rewrote" as const }],
        };
      }),
    );
    yield* Effect.gen(function* () {
      const { send, read } = yield* setup;
      yield* send("rewritten", `Ship ${KEY}`);
      const before = yield* read("rewritten");
      assert.deepEqual(before.message.mods?.rewriting, [writer]);

      // The Runtime stops while a Mod works, so the message is as it was.
      const stopped = yield* deliver(messageMods, "rewritten").pipe(Effect.forkChild);
      yield* Deferred.await(started);
      yield* Fiber.interrupt(stopped);
      assert.deepEqual(yield* read("rewritten"), before);

      yield* deliver(messageMods, "rewritten");
      const { message, item } = yield* read("rewritten");
      for (const entry of [message, item]) {
        assert.ok(entry);
        assert.equal(entry.text, "Ship it, with [key hidden]");
        assert.deepEqual(entry.mods, {
          written: "Ship [key hidden]",
          changes: [
            { ...guard, kind: "hid", hidden: [{ label: "key", count: 1 }] },
            { ...writer, kind: "rewrote" },
          ],
        });
        assert.deepEqual(entry.context?.records, [
          {
            kind: MOD_NOTE_CONTEXT_KIND,
            label: writer.name,
            payload: { text: "Our deploys need a tag." },
          },
        ]);
      }
      yield* deliver(messageMods, "rewritten");
      assert.equal(rewrites, 2);
      assert.deepEqual(yield* rowsHolding(KEY), []);
    }).pipe(Effect.provide(layerRuntime(messageMods)));
  }),
);

it.effect("hands over the checked words when the Host cannot rewrite them", () => {
  const { messageMods } = fakeHost(() =>
    Effect.fail(
      new ExecutionHost.ExecutionHostError({ operation: "message.rewrite", message: "Gone" }),
    ),
  );
  return Effect.gen(function* () {
    const { send, read } = yield* setup;
    yield* send("skipped", "Ship it");
    yield* deliver(messageMods, "skipped");
    const { message } = yield* read("skipped");
    assert.equal(message.text, "Ship it");
    assert.notProperty(message, "context");
    assert.notProperty(message.mods, "rewriting");
    assert.notProperty(message.mods, "written");
    assert.deepInclude(message.mods?.changes[0], { ...writer, kind: "skipped" });
  }).pipe(Effect.provide(layerRuntime(messageMods)));
});
