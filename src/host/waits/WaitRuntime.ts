import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import type { components } from "@nodex/core-protocol";
import type { AgentHostNotification } from "@nodex/agent-runtime/contracts";
import type { ProjectWorkspaceReadSnapshot } from "../../main/core-client/types";
import { CoreModules } from "../../main/core-runtime/CoreModules";
import { CoreApplicationAgent } from "../../main/core-runtime/CoreApplicationAgent";
import { createOperationId } from "../../main/core-runtime/operation-identity";
import { AgentRuntimeApplication } from "../../main/agent-runtime/AgentRuntimeApplication";
import { DatabaseNotifierRuntime } from "../../main/host-runtime/DatabaseNotifierRuntime";
import { getLogger } from "../../main/logging/logger";
import { StrandedWakes } from "./StrandedWakes";
import { observationOf, WaitObserver } from "./WaitObserver";

type Model = components["schemas"];
type ChatWait = Model["ChatWait"];

export const readLiveWaits = (core: CoreModules["Service"]) =>
  Effect.gen(function* () {
    const waits: ChatWait[] = [];
    let after: string | null = null;
    while (true) {
      const result: ProjectWorkspaceReadSnapshot = yield* core.workspace.read(
        { kind: "waits", read: { kind: "live", after_id: after, limit: 100 } },
        undefined,
        null,
      );
      if (result.value.kind !== "waits" || result.value.value.kind !== "live")
        return yield* Effect.die(new Error("Core returned an unexpected Wait window"));
      const page: readonly ChatWait[] = result.value.value.waits;
      waits.push(...page);
      if (page.length < 100) return waits;
      after = page.at(-1)!.id;
    }
  });

/** GitHub conditions are read once a minute; a settling CI result is confirmed on the next read. */
const PULL_REQUEST_EVERY_MS = 60_000;
const OBSERVATION_CONCURRENCY = 4;

/** How often a Wait's condition is read, or null when only its deadline matters. */
export function observationInterval(condition: ChatWait["condition"]): number | null {
  switch (condition.kind) {
    case "checks":
    case "review":
    case "merge":
      return PULL_REQUEST_EVERY_MS;
    case "time":
      return null;
  }
}

/**
 * A wake reaches its chat as a notice. Core composes the wake: its first line is the headline
 * people read, such as "Wait over: CI on PR #374", and its whole body is what the Agent receives. A
 * bad result adds how it stood, since the Agent's reply may leave out why, such as CI that passed on
 * a pull request that now conflicts.
 */
export function wakeNotification(
  wait: ChatWait,
  wake: NonNullable<ChatWait["wake"]>,
): AgentHostNotification {
  const headline =
    wake.body
      .split("\n", 1)[0]!
      .replace(/^Nodex · /, "")
      .trim() ||
    wait.label.trim() ||
    "Wait ended";
  const badResult =
    wait.state === "met" && wait.observation?.failed ? wait.observation.summary : null;
  return {
    source: { kind: "wait", condition: wait.condition.kind },
    outcome: wakeOutcome(wait),
    summary: badResult ? `${headline} · ${badResult}` : headline,
    ...(wake.body.trim() === "" ? {} : { detail: wake.body }),
  };
}

/**
 * Met says how it came out, such as CI that passed or failed. Broken failed, and overdue only says
 * how the condition stood at its deadline.
 */
function wakeOutcome(wait: ChatWait): AgentHostNotification["outcome"] {
  switch (wait.state) {
    case "met":
      return wait.observation?.failed ? "failed" : "completed";
    case "broken":
      return "failed";
    case "canceled":
      return "cancelled";
    case "overdue":
    case "waiting":
      return "unknown";
  }
}

/** What the Host owes a Wait right now: nothing, an expiry, an observation or its wake. */
export function dueWork(wait: ChatWait, now: number): "expire" | "observe" | "wake" | null {
  if (wait.state === "waiting") {
    if (now >= wait.deadline_at_ms) return "expire";
    const every = observationInterval(wait.condition);
    if (every === null) return null;
    const last = wait.observation?.observed_at_ms ?? 0;
    return now - last >= every ? "observe" : null;
  }
  const wake = wait.wake;
  return wake && (wake.state === "pending" || wake.state === "delivering") ? "wake" : null;
}

/**
 * Keeps every Wait's promise: reads each condition on its interval, ends Waits whose deadline
 * passed, and delivers each ended Wait's single wake to its chat through Runtime admission. A wake
 * that runs out of attempts hands its chat back to its person instead.
 * Core owns the policy (settling, failure counting, wake text); the Host only observes and sends.
 */
export const make = Effect.gen(function* () {
  const core = yield* CoreModules;
  const runtime = yield* AgentRuntimeApplication;
  const observer = yield* WaitObserver;
  const stranded = yield* StrandedWakes;
  const gate = yield* Semaphore.make(1);
  const logger = getLogger({ component: "chat-waits" });

  const apply = (command: Model["WaitCommand"]) =>
    core.workspace.apply(
      { operationId: createOperationId("wait"), intent: { kind: "wait", command } },
      undefined,
      null,
    );

  const observe = Effect.fn("WaitRuntime.observe")(function* (wait: ChatWait) {
    const reading = yield* observer.observe(wait.condition, wait.created_at_ms);
    const now = yield* Clock.currentTimeMillis;
    yield* apply({
      kind: "record_observation",
      wait_id: wait.id,
      expected_revision: wait.revision,
      observation: observationOf(reading, now),
      probe: reading.probe,
    });
  });

  /** The chat comes back to its person; the wake's own ending is already recorded either way. */
  const handBack = (wait: ChatWait) =>
    stranded.handBack(wait).pipe(
      Effect.catchCause((cause) =>
        Effect.sync(() =>
          logger.warn("A chat whose wake failed could not be handed back", {
            waitId: wait.id,
            cause,
          }),
        ),
      ),
    );

  /** Settling a wake that is on its way fails it only when it has just run out of attempts. */
  const settle = (command: Model["WaitCommand"]) =>
    apply(command).pipe(
      Effect.tap(({ outcome }) =>
        outcome.wait?.wake?.state === "failed" ? handBack(outcome.wait) : Effect.void,
      ),
    );

  const reconcile = Effect.fn("WaitRuntime.reconcile")(function* (
    wait: ChatWait,
    wake: NonNullable<ChatWait["wake"]>,
    execution: NonNullable<ChatWait["execution_ref"]>,
    outOfAttempts = false,
  ) {
    const receipt = yield* runtime.messageAdmission({
      sessionId: wait.session_id,
      messageId: wake.message_id,
      expectedExecutionRef: { runtimeId: execution.runtime_id, threadId: execution.thread_id },
    });
    if (!receipt) return false;
    // A wake out of attempts changes only if its last message was accepted after all.
    if (outOfAttempts && receipt.status !== "accepted") return false;
    yield* settle({
      kind: "settle_wake",
      wait_id: wait.id,
      accepted: receipt.status === "accepted",
      receipt:
        receipt.status === "accepted"
          ? JSON.stringify({ status: receipt.status, messageId: wake.message_id })
          : Array.from(receipt.error || "Message rejected")
              .slice(0, 500)
              .join(""),
    });
    return true;
  });

  const wake = Effect.fn("WaitRuntime.wake")(function* (wait: ChatWait) {
    const message = wait.wake;
    const execution = wait.execution_ref;
    // A chat that is paused, or has no execution yet, keeps its wake until it can take it.
    if (!message || !execution || wait.held) return;
    // Acceptance wins over a lost reply: never send the same wake twice.
    const claimed = (yield* apply({ kind: "begin_wake", wait_id: wait.id })).outcome.wait;
    const outOfAttempts = claimed?.wake?.state === "failed";
    if (message.attempts > 0 && (yield* reconcile(wait, message, execution, outOfAttempts))) return;
    // Its last attempt never reached the chat.
    if (claimed?.wake?.state === "failed") return yield* handBack(claimed);
    if (claimed?.wake?.state !== "delivering") return;
    // A notice enters a running reply at its next boundary, or starts one when the chat is idle.
    yield* runtime.sendMessage({
      sessionId: wait.session_id,
      threadId: execution.thread_id,
      mode: "queue",
      origin: "host",
      messageFingerprint: message.body_hash,
      message: { messageId: message.message_id, text: message.body, agentConfigs: [] },
      notification: wakeNotification(wait, message),
    });
    yield* reconcile(wait, message, execution);
  });

  // Even the last send can land before its response is lost. Check admission before
  // recording a failure, since Core may now need to surface a Stalled Turn.
  const failedWake = Effect.fn("WaitRuntime.failedWake")(function* (wait: ChatWait) {
    if (!wait.wake || !wait.execution_ref || wait.held) return;
    const settled = yield* reconcile(wait, wait.wake, wait.execution_ref).pipe(
      Effect.timeout("10 seconds"),
      Effect.orElseSucceed(() => false),
    );
    if (settled) return;
    yield* settle({
      kind: "record_wake_failure",
      wait_id: wait.id,
      reason: "The chat did not confirm the wake",
    });
  });

  /** One failed Wait never stops the others; Core counts failures where they matter. */
  const isolated = <E, R>(wait: ChatWait, work: string, effect: Effect.Effect<unknown, E, R>) =>
    effect.pipe(
      Effect.catchCause((cause) =>
        Effect.sync(() =>
          logger.warn("Chat Wait work did not complete", { waitId: wait.id, work, cause }),
        ),
      ),
    );

  const drain = gate
    .withPermits(1)(
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const waits = yield* readLiveWaits(core);
        const work = waits.map((wait) => ({ wait, due: dueWork(wait, now) }));
        yield* Effect.forEach(
          work.filter(({ due }) => due === "expire"),
          ({ wait }) => isolated(wait, "expire", apply({ kind: "expire", wait_id: wait.id })),
          { discard: true },
        );
        yield* Effect.forEach(
          work.filter(({ due }) => due === "wake"),
          ({ wait }) =>
            isolated(
              wait,
              "wake",
              wake(wait).pipe(
                Effect.timeout("30 seconds"),
                Effect.catchCause(() => failedWake(wait)),
              ),
            ),
          { concurrency: OBSERVATION_CONCURRENCY, discard: true },
        );
        yield* Effect.forEach(
          work.filter(({ due }) => due === "observe"),
          ({ wait }) => isolated(wait, "observe", observe(wait)),
          { concurrency: OBSERVATION_CONCURRENCY, discard: true },
        );
      }),
    )
    .pipe(Effect.provideService(CoreApplicationAgent, null));

  return { drain };
});

export const live = Layer.effectDiscard(
  Effect.gen(function* () {
    const worker = yield* make;
    const notifier = yield* DatabaseNotifierRuntime;
    const logger = getLogger({ component: "chat-waits" });
    const drain = worker.drain.pipe(
      Effect.catchCause((cause) =>
        Effect.sync(() => logger.warn("Chat Waits will be checked again shortly", { cause })),
      ),
    );
    yield* Stream.mergeAll(
      [
        Stream.merge(notifier.workInvalidations, notifier.projectSessionInvalidations).pipe(
          Stream.debounce("500 millis"),
        ),
        Stream.fromSchedule(Schedule.spaced("10 seconds")).pipe(Stream.map(() => undefined)),
      ],
      { concurrency: "unbounded" },
    ).pipe(
      Stream.runForEach(() => drain),
      Effect.forkScoped,
    );
    yield* drain.pipe(Effect.forkScoped);
  }),
);
