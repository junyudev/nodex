import { assert, it } from "@effect/vitest";
import { Clock, Effect } from "effect";
import * as TestClock from "effect/testing/TestClock";
import type { components } from "@nodex/core-protocol";
import { CoreModules } from "../../main/core-runtime/CoreModules";
import { AgentRuntimeApplication } from "../../main/agent-runtime/AgentRuntimeApplication";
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
  let loseReply = false;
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
              command.kind === "begin_wake"
                ? waits.find((item) => item.id === command.wait_id)
                : null;
            if (current?.wake)
              current.wake = {
                ...current.wake,
                attempts: current.wake.attempts + 1,
                state: "delivering",
              };
            return { outcome: { wait: current } };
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
      inspect: () =>
        Effect.succeed({ thread: { runtimeMode: "read-only", worktreePath: "/project" } }),
      messageAdmission: ({ messageId }: { messageId: string }) =>
        Effect.sync(() => receipts.get(messageId) ?? null),
      sendMessage: (input: { message: { messageId: string } }) =>
        Effect.gen(function* () {
          sent.push(input.message.messageId);
          receipts.set(input.message.messageId, { status: "accepted", threadId: "thread" });
          if (loseReply) {
            loseReply = false;
            return yield* Effect.fail(new Error("Lost response"));
          }
          return {};
        }),
    } as never),
  );
  return {
    now,
    wait,
    waits,
    commands,
    receipts,
    sent,
    observed,
    service,
    loseReply: () => {
      loseReply = true;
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

it.effect("does not run an unattended command once the chat loses Full access", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    f.waits.push(
      f.wait("script", {
        condition: {
          kind: "script",
          command: "check",
          interval_ms: 30000,
          working_directory: "/project",
        },
      }),
    );
    yield* (yield* f.service).drain;
    assert.deepEqual(f.observed, []);
    assert.equal(
      f.commands.some((c) => c.kind === "record_observation" && c.probe.kind === "failed"),
      true,
    );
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
