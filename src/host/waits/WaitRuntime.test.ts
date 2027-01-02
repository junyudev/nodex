import { assert, it } from "@effect/vitest";
import { Clock, Effect } from "effect";
import * as TestClock from "effect/testing/TestClock";
import type { components } from "@nodex/core-protocol";
import { CoreModules } from "../../main/core-runtime/CoreModules";
import { AgentRuntimeApplication } from "../../main/agent-runtime/AgentRuntimeApplication";
import { StrandedWakes } from "./StrandedWakes";
import { WaitObserver } from "./WaitObserver";
import { make } from "./WaitRuntime";

type Model = components["schemas"];
type Mutable<T> = { -readonly [K in keyof T]: T[K] };

const pull = {
  source_id: "source",
  host: "github.com",
  repository: "alice/repo",
  repository_id: "10",
  number: 7,
  url: "https://github.com/alice/repo/pull/7",
};

const fixture = Effect.gen(function* () {
  yield* TestClock.adjust("1 hour");
  const now = yield* Clock.currentTimeMillis;
  const wait = (
    id: string,
    patch: Partial<Model["ChatWait"]> = {},
  ): Mutable<Model["ChatWait"]> => ({
    id,
    session_id: `chat-${id}`,
    condition: { kind: "checks", pull_request: pull },
    label: "PR #7",
    created_at_ms: now - 30 * 60_000,
    deadline_at_ms: now + 60 * 60_000,
    state: "waiting",
    observation: { observed_at_ms: now - 2 * 60_000, summary: "3 of 9 checks finished" },
    failures: 0,
    held: false,
    revision: 4,
    execution_ref: { runtime_id: "runtime", thread_id: `thread-${id}` },
    ...patch,
  });
  const waits: Mutable<Model["ChatWait"]>[] = [];
  const commands: Model["WaitCommand"][] = [];
  const receipts = new Map<string, { status: "accepted"; threadId: string }>();
  const sent: string[] = [];
  const notices = new Map<string, unknown>();
  const handedBack: string[] = [];
  let loseReply = false;
  let refuseSend = false;
  const observed: string[] = [];
  const service = make.pipe(
    Effect.provideService(CoreModules, {
      workspace: {
        read: (read: { kind: string }) =>
          Effect.sync(() => {
            if (read.kind !== "waits") throw new Error("Unexpected read");
            return { value: { kind: "waits", value: { kind: "live", waits: [...waits] } } };
          }),
        apply: ({ intent }: { intent: Model["ProjectWorkspaceIntent"] }) =>
          Effect.sync(() => {
            if (intent.kind !== "wait") throw new Error("Unexpected command");
            commands.push(intent.command);
            const command = intent.command;
            const current =
              "wait_id" in command ? waits.find((item) => item.id === command.wait_id) : null;
            const wake = current?.wake;
            // Core's accounting: three attempts, and acceptance wins over a recorded failure.
            if (current && wake) {
              const outOf = wake.attempts >= 3;
              if (command.kind === "begin_wake")
                current.wake = outOf
                  ? { ...wake, state: "failed" }
                  : { ...wake, attempts: wake.attempts + 1, state: "delivering" };
              if (command.kind === "settle_wake" && command.accepted)
                current.wake = { ...wake, state: "accepted" };
              if (
                (command.kind === "settle_wake" && !command.accepted) ||
                command.kind === "record_wake_failure"
              )
                current.wake = { ...wake, state: outOf ? "failed" : "pending" };
            }
            return { outcome: { wait: current ? { ...current } : undefined } };
          }),
      },
    } as never),
    Effect.provideService(WaitObserver, {
      observe: (condition: Model["WaitCondition"]) => {
        const id = condition.kind === "checks" ? String(condition.pull_request.number) : "";
        observed.push(id);
        return id === "13"
          ? Effect.die(new Error("observer defect"))
          : Effect.succeed({
              probe: { kind: "pending" as const },
              summary: "5 of 9 checks finished",
            });
      },
    }),
    Effect.provideService(AgentRuntimeApplication, {
      messageAdmission: ({ messageId }: { messageId: string }) =>
        Effect.sync(() => receipts.get(messageId) ?? null),
      sendMessage: (input: { message: { messageId: string }; notification?: unknown }) =>
        Effect.gen(function* () {
          if (refuseSend) return yield* Effect.fail(new Error("Runtime unavailable"));
          sent.push(input.message.messageId);
          notices.set(input.message.messageId, input.notification);
          receipts.set(input.message.messageId, { status: "accepted", threadId: "thread" });
          if (loseReply) {
            loseReply = false;
            return yield* Effect.fail(new Error("Lost response"));
          }
          return {};
        }),
    } as never),
    Effect.provideService(StrandedWakes, {
      handBack: (wait: Model["ChatWait"]) => Effect.sync(() => handedBack.push(wait.id)),
    }),
  );
  return {
    now,
    wait,
    waits,
    commands,
    receipts,
    sent,
    notices,
    observed,
    service,
    handedBack,
    loseReply: () => {
      loseReply = true;
    },
    refuseSend: () => {
      refuseSend = true;
    },
  };
});

const wake = (id: string) => ({
  message_id: `wake-${id}`,
  body: "Nodex · Wait over: CI on PR #7",
  body_hash: "hash",
  state: "pending" as const,
  attempts: 0,
});

it.effect("ends an overdue Wait instead of observing it, and observes the ones that are due", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    f.waits.push(
      f.wait("overdue", { deadline_at_ms: f.now - 1 }),
      f.wait("due"),
      f.wait("fresh", { observation: { observed_at_ms: f.now - 1_000, summary: "" } }),
    );
    yield* (yield* f.service).drain;
    assert.deepEqual(
      f.commands.map((command) => [command.kind, "wait_id" in command ? command.wait_id : null]),
      [
        ["expire", "overdue"],
        ["record_observation", "due"],
      ],
    );
    const recorded = f.commands[1] as Extract<Model["WaitCommand"], { kind: "record_observation" }>;
    assert.equal(recorded.expected_revision, 4);
    assert.deepEqual(recorded.probe, { kind: "pending" });
    assert.equal(recorded.observation.summary, "5 of 9 checks finished");
  }),
);

it.effect("reconciles a lost reply even on the last delivery attempt", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    f.waits.push(f.wait("met", { state: "met", wake: { ...wake("met"), attempts: 2 } }));
    f.loseReply();
    yield* (yield* f.service).drain;
    assert.isFalse(f.commands.some((command) => command.kind === "record_wake_failure"));
    assert.deepEqual(f.sent, ["wake-met"]);
    assert.deepEqual(
      f.commands
        .filter((c) => c.kind === "settle_wake")
        .map((c) => c.kind === "settle_wake" && c.accepted),
      [true],
    );
  }),
);

it.effect("recovers an accepted wake after restart without sending again", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    f.waits.push(
      f.wait("met", { state: "met", wake: { ...wake("met"), state: "delivering", attempts: 1 } }),
    );
    f.receipts.set("wake-met", { status: "accepted", threadId: "thread-met" });
    yield* (yield* f.service).drain;
    assert.deepEqual(f.sent, []);
    assert.isTrue(f.commands.some((c) => c.kind === "settle_wake" && c.accepted));
  }),
);

it.effect("sends each ending once as a notice in Core's own words", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const overdue =
      "Nodex · Still waiting after 1 hour: CI on PR #7\nLast seen: 5 of 9 checks finished";
    f.waits.push(
      f.wait("met", { state: "met", wake: wake("met") }),
      f.wait("red", {
        state: "met",
        observation: { observed_at_ms: f.now, summary: "1 of 9 checks failed", failed: true },
        wake: wake("red"),
      }),
      f.wait("overdue", { state: "overdue", wake: { ...wake("overdue"), body: overdue } }),
      f.wait("broken", {
        condition: { kind: "time", at_ms: f.now },
        label: "5:00 PM",
        state: "broken",
        wake: { ...wake("broken"), body: "" },
      }),
    );
    const service = yield* f.service;
    yield* service.drain;
    yield* service.drain;
    assert.deepEqual(f.sent.toSorted(), ["wake-broken", "wake-met", "wake-overdue", "wake-red"]);
    assert.deepEqual(f.notices.get("wake-met"), {
      source: { kind: "wait", condition: "checks" },
      outcome: "completed",
      summary: "Wait over: CI on PR #7",
      detail: "Nodex · Wait over: CI on PR #7",
    });
    // A bad result says what went wrong, whether or not the Agent's reply does.
    assert.deepInclude(f.notices.get("wake-red"), {
      outcome: "failed",
      summary: "Wait over: CI on PR #7 · 1 of 9 checks failed",
    });
    assert.deepEqual(f.notices.get("wake-overdue"), {
      source: { kind: "wait", condition: "checks" },
      outcome: "unknown",
      summary: "Still waiting after 1 hour: CI on PR #7",
      detail: overdue,
    });
    assert.deepEqual(f.notices.get("wake-broken"), {
      source: { kind: "wait", condition: "time" },
      outcome: "failed",
      summary: "5:00 PM",
    });
  }),
);

it.effect("keeps a paused chat's wake, and one broken Wait never stops the others", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    f.waits.push(
      f.wait("held", { state: "met", held: true, wake: wake("held") }),
      f.wait("unbound", { state: "met", execution_ref: null, wake: wake("unbound") }),
      f.wait("broken", { condition: { kind: "checks", pull_request: { ...pull, number: 13 } } }),
      f.wait("healthy"),
    );
    yield* (yield* f.service).drain;
    assert.deepEqual(f.sent, []);
    assert.sameMembers(f.observed, ["13", "7"]);
    assert.deepEqual(
      f.commands.map((c) => c.kind === "record_observation" && c.wait_id),
      ["healthy"],
    );
  }),
);

it.effect("a wake that runs out of attempts hands its chat back once", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    f.waits.push(
      // Its third attempt failed outright; the next drain records that it never arrived.
      f.wait("refused", { state: "met", wake: { ...wake("refused"), attempts: 2 } }),
      // A third attempt left in flight: unconfirmed by admission, so it never arrived.
      f.wait("lost", {
        state: "met",
        wake: { ...wake("lost"), state: "delivering", attempts: 3 },
      }),
      // A third attempt the chat accepted after all wins over running out of attempts.
      f.wait("late", {
        state: "met",
        wake: { ...wake("late"), state: "delivering", attempts: 3 },
      }),
    );
    f.receipts.set("wake-late", { status: "accepted", threadId: "thread-late" });
    f.refuseSend();
    const service = yield* f.service;
    yield* service.drain;
    yield* service.drain;
    assert.sameMembers(f.handedBack, ["refused", "lost"]);
    assert.equal(f.waits.find((wait) => wait.id === "late")?.wake?.state, "accepted");
  }),
);
