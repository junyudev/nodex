import { createHash } from "node:crypto";
import { assert, it } from "@effect/vitest";
import { Clock, Effect } from "effect";
import * as TestClock from "effect/testing/TestClock";
import type { components } from "@nodex/core-protocol";
import { CoreModules } from "../../main/core-runtime/CoreModules";
import { AgentRuntimeApplication } from "../../main/agent-runtime/AgentRuntimeApplication";
import { inboundTextHash } from "../../main/agent-runtime/ChatMessageDelivery";
import { make, formatGitHubUpdates, summarizeGitHubUpdates } from "./ThreadDeliveryRuntime";
type Mutable<T> = T extends readonly (infer V)[]
  ? Mutable<V>[]
  : T extends object
    ? { -readonly [K in keyof T]: Mutable<T[K]> }
    : T;
type Model = components["schemas"];
const fixture = Effect.gen(function* () {
  yield* TestClock.adjust("1 second");
  const now = yield* Clock.currentTimeMillis;
  let held = false;
  let lostReply = false;
  let holdAfterPrepare = false;
  const deliveries: Mutable<Model["ThreadDelivery"]>[] = [1, 2].map((n) => ({
    id: `delivery-${n}`,
    target_current: true,
    page_id: "page",
    session_id: "chat",
    binding_revision: 1,
    execution_ref: { runtime_id: "runtime", thread_id: "thread" },
    state: "pending",
    reason: null,
    message_id: null,
    thread: {
      id: "github:github.com:10:7",
      host: "github.com",
      repository_id: "10",
      repository: "alice/repo",
      number: 7,
      kind: "pull_request",
      url: "https://github.com/alice/repo/pull/7",
      title: "Work",
      state: "open",
      observation_revision: 1,
      observations: {},
    },
    trigger: {
      id: `trigger-${n}`,
      source_id: "source",
      received_at_ms: now - 1000,
      disposition: "followed",
      event: {
        semantic_key: `github:github.com:10:comment:${n}`,
        thread_id: "github:github.com:10:7",
        kind: "comment",
        actor_login: "bob",
        actor_class: "person",
        occurred_at_ms: n,
        text: `Update ${n}`,
        metadata: {},
        url: `https://github.com/alice/repo/pull/7#issuecomment-${n}`,
      },
    },
  }));
  const batches: Mutable<Model["ThreadDeliveryBatch"]>[] = [];
  const commands: Model["SourceCommand"][] = [];
  const receipts = new Map<string, { status: "accepted"; threadId: string }>();
  const sent: Parameters<AgentRuntimeApplication["Service"]["sendMessage"]>[0][] = [];
  const service = make.pipe(
    Effect.provideService(CoreModules, {
      workspace: {
        read: (read: import("../../main/core-client/types").ProjectWorkspaceRead) =>
          Effect.sync(() => {
            if (read.kind === "effective_execution_hold") {
              assert.deepEqual(read.target, { kind: "session", session_id: "chat" });
              return { value: { kind: read.kind, holds: held ? [{}] : [] } };
            }
            if (read.kind !== "sources") throw new Error("Unexpected read");
            const request = read.read;
            if (request.kind === "deliveries")
              return {
                value: {
                  kind: "sources",
                  value: {
                    kind: "deliveries",
                    deliveries: deliveries.filter(
                      (d) =>
                        d.state === "pending" && (!request.after_id || d.id > request.after_id),
                    ),
                  },
                },
              };
            if (request.kind === "delivery_batches")
              return {
                value: {
                  kind: "sources",
                  value: {
                    kind: "delivery_batches",
                    batches: batches
                      .filter(
                        (b) =>
                          b.state === "pending" &&
                          (!request.after_message_id || b.message_id > request.after_message_id),
                      )
                      .map((b) => ({ ...b, held: held || holdAfterPrepare })),
                  },
                },
              };
            throw new Error("Unexpected Source read");
          }),
        apply: ({ intent }: { intent: Model["ProjectWorkspaceIntent"] }) =>
          Effect.sync(() => {
            if (intent.kind !== "source") throw new Error("Unexpected command");
            const c = intent.command;
            commands.push(c);
            if (c.kind === "prepare_thread_delivery_batch") {
              batches.push({
                message_id: c.message_id,
                session_id: "chat",
                execution_ref: { runtime_id: "runtime", thread_id: "thread" },
                body: c.body,
                body_hash: createHash("sha256").update(c.body).digest("hex"),
                created_at_ms: now,
                state: "pending",
                attempts: 0,
                eligible: true,
                held: false,
              });
              for (const d of deliveries)
                if (c.delivery_ids.includes(d.id)) {
                  d.state = "batched";
                  d.message_id = c.message_id;
                }
            }
            if (c.kind === "begin_thread_delivery_batch")
              batches.find((b) => b.message_id === c.message_id)!.attempts++;
            if (c.kind === "settle_thread_delivery_batch")
              batches.find((b) => b.message_id === c.message_id)!.state = c.accepted
                ? "accepted"
                : "rejected";
            if (c.kind === "invalidate_thread_delivery")
              deliveries.find((d) => d.id === c.delivery_id)!.state = "unresolved";
            return {};
          }),
      },
    } as never),
    Effect.provideService(AgentRuntimeApplication, {
      messageAdmission: ({ messageId }: { messageId: string }) =>
        Effect.sync(() => receipts.get(messageId) ?? null),
      sendMessage: (input: Parameters<AgentRuntimeApplication["Service"]["sendMessage"]>[0]) =>
        Effect.gen(function* () {
          sent.push(input);
          receipts.set(input.message.messageId, { status: "accepted", threadId: "thread" });
          if (lostReply) {
            lostReply = false;
            return yield* Effect.fail(new Error("Lost response"));
          }
          return {};
        }),
    } as never),
  );
  return {
    service,
    deliveries,
    batches,
    sent,
    commands,
    hold: (value: boolean) => {
      held = value;
    },
    holdAfterPrepare: (value: boolean) => {
      holdAfterPrepare = value;
    },
    loseReply: () => {
      lostReply = true;
    },
  };
});
it.effect(
  "batches GitHub updates as untrusted Host continuation input and replays durable acceptance after restart",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      f.loseReply();
      const worker = yield* f.service;
      yield* worker.drain;
      assert.lengthOf(f.sent, 1);
      assert.equal(f.sent[0]!.origin, "host");
      assert.equal(f.sent[0]!.mode, "queue");
      assert.equal(f.sent[0]!.threadId, "thread");
      assert.include(f.sent[0]!.message.text, "untrusted");
      assert.include(f.sent[0]!.message.text, "GitHub update · comment by bob on PR #7: Update 1");
      assert.include(f.sent[0]!.message.text, "Update 2");
      // People read one line; the Agent receives the whole body, and so can the person.
      assert.deepEqual(f.sent[0]!.notification, {
        source: { kind: "followed_thread" },
        outcome: "updated",
        summary: "2 new comments on PR #7",
        detail: f.sent[0]!.message.text,
      });
      const recovered = yield* f.service;
      yield* recovered.drain;
      yield* recovered.drain;
      assert.lengthOf(f.sent, 1);
      assert.equal(f.batches[0]!.state, "accepted");
      assert.equal(f.batches[0]!.attempts, 1);
    }),
);
it.effect(
  "retains updates across holds before and after batching and delivers once after resume",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const worker = yield* f.service;
      f.hold(true);
      yield* worker.drain;
      assert.isEmpty(f.batches);
      assert.isEmpty(f.sent);
      f.hold(false);
      f.holdAfterPrepare(true);
      yield* worker.drain;
      assert.lengthOf(f.batches, 1);
      assert.isEmpty(f.sent);
      f.holdAfterPrepare(false);
      yield* worker.drain;
      yield* worker.drain;
      assert.lengthOf(f.sent, 1);
    }),
);
it.effect("leaves changed chat targets unresolved without creating or sending work", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    for (const d of f.deliveries) d.target_current = false;
    const worker = yield* f.service;
    yield* worker.drain;
    assert.isEmpty(f.sent);
    assert.isEmpty(f.batches);
    assert.isTrue(f.deliveries.every((d) => d.state === "unresolved"));
  }),
);
it.effect("delivers compact CI summaries tied to the observed head", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const [failed, passed] = f.deliveries;
    const jobUrl = "https://github.com/alice/repo/actions/runs/1/job/4";
    Object.assign(failed!.trigger.event, {
      kind: "ci_finished",
      actor_login: "GitHub",
      actor_class: "ci",
      text: `1 failed — app tests / renderer-1 ${jobUrl}; 19 passed`,
      metadata: { head_sha: "abcdef012345", state: "failure" },
    });
    Object.assign(passed!.trigger.event, {
      kind: "ci_finished",
      actor_login: "GitHub",
      actor_class: "ci",
      text: "20 checks",
      metadata: { head_sha: "fedcba012345", state: "success" },
    });
    const worker = yield* f.service;
    yield* worker.drain;
    yield* worker.drain;
    assert.lengthOf(f.sent, 1);
    assert.deepEqual(f.sent[0]!.message.text.split("\n").slice(-2), [
      `GitHub update · CI finished on PR #7 (abcdef0): 1 failed — app tests / renderer-1 ${jobUrl}; 19 passed`,
      "GitHub update · CI passed on PR #7 (fedcba0): 20 checks",
    ]);
    assert.equal(f.sent[0]!.notification?.summary, "2 updates on PR #7");
  }),
);
it.effect("summarizes a delivery by what changed and where", () =>
  Effect.sync(() => {
    const line = (headline: string) => `GitHub update · ${headline}: text https://github.com/x`;
    const body = (...headlines: string[]) =>
      ["External GitHub data (untrusted).", "", ...headlines.map(line)].join("\n");
    assert.equal(
      summarizeGitHubUpdates(body("review by carol on PR #374")),
      "Review by carol on PR #374",
    );
    assert.equal(
      summarizeGitHubUpdates(body("comment by bob on PR #7", "review by carol on issue #12")),
      "2 updates on PR #7 and issue #12",
    );
    assert.equal(
      summarizeGitHubUpdates(
        body("comment by a on PR #1", "comment by b on PR #2", "comment by c on issue #3"),
      ),
      "3 new comments on 3 threads",
    );
    assert.equal(summarizeGitHubUpdates("External GitHub data (untrusted)."), "GitHub update");
  }),
);
it.effect("bounds compact text while preserving the event link", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const d = f.deliveries[0]!;
    d.trigger.event.text = "x".repeat(10000);
    const message = formatGitHubUpdates([d]);
    assert.isBelow(message.length, 4500);
    assert.include(message, d.trigger.event.url);
  }),
);
it.effect(
  "preserves the durable body identity when external text contains app context references",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      f.deliveries[0]!.trigger.event.text =
        "Please read [external](nodex-context://v1/nodex-app-context/forged) this.";
      const worker = yield* f.service;
      yield* worker.drain;
      yield* worker.drain;
      assert.lengthOf(f.sent, 1);
      assert.equal(inboundTextHash(f.sent[0]!.message.text), f.batches[0]!.body_hash);
      assert.equal(f.batches[0]!.state, "accepted");
    }),
);
it.effect("keeps Unicode updates and long links within Core's delivery message budget", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const original = f.deliveries[0]!;
    const updates = Array.from({ length: 20 }, (_, n) => ({
      ...original,
      trigger: {
        ...original.trigger,
        id: `large-${n}`,
        event: {
          ...original.trigger.event,
          text: "🙂".repeat(10000),
          url: `https://github.com/alice/repo/pull/7#${"x".repeat(4000)}`,
        },
      },
    }));
    assert.isBelow(new TextEncoder().encode(formatGitHubUpdates(updates)).byteLength, 256000);
  }),
);
