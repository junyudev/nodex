import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, describe, it, vi } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Result from "effect/Result";
import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";
import * as TestClock from "effect/testing/TestClock";
import type { AgentRuntimeLaunch, AgentRuntimeMessageInput } from "../../shared/agent-runtime-api";
import { make, OutgoingMessageWithdrawn } from "./AgentMessageOutbox";
import { AgentRuntimeApplicationError } from "./AgentRuntimeApplication";
import { makeMessageWithdrawals } from "./MessageWithdrawals";

const directory = Effect.acquireRelease(
  Effect.promise(() => mkdtemp(join(tmpdir(), "nodex-outbox-"))),
  (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
);
/** An answer never waits for the disk, so the files settle after it. */
const holdsFiles = (path: string, count: number) =>
  Effect.promise(() => vi.waitFor(async () => assert.lengthOf(await readdir(path), count)));
const message = (
  messageId: string,
  overrides: Partial<AgentRuntimeMessageInput> = {},
): AgentRuntimeMessageInput => ({
  sessionId: "chat",
  threadId: "thread",
  message: { messageId, text: `Say ${messageId}` },
  submittedAt: 10,
  ...overrides,
});
const busy = new AgentRuntimeApplicationError({
  operation: "message",
  message: "Core is busy",
  retryable: true,
});
const launch = {
  launchId: "launch",
  sessionId: "chat",
  projectId: null,
  acceptedAt: 10,
  message: { messageId: "opening", text: "Say opening" },
} as AgentRuntimeLaunch;
const inThread = { sessionId: "chat", threadId: "thread" };
const refused = new AgentRuntimeApplicationError({
  operation: "message",
  message: "This chat is archived",
});

/** A chat that answers one attempt at a time, as the test decides. */
const chat = Effect.gen(function* () {
  const attempts = yield* Queue.unbounded<{
    readonly input: AgentRuntimeMessageInput | AgentRuntimeLaunch;
    readonly answer: Deferred.Deferred<{ sequence: number }, AgentRuntimeApplicationError>;
  }>();
  const taken = new Set<string>();
  const stopped: unknown[] = [];
  const began = new Set<string>();
  const removed: string[] = [];
  const withdrawals = makeMessageWithdrawals();
  const deliver = <A extends AgentRuntimeMessageInput | AgentRuntimeLaunch>(input: A) =>
    Effect.gen(function* () {
      const answer = yield* Deferred.make<{ sequence: number }, AgentRuntimeApplicationError>();
      yield* Queue.offer(attempts, { input, answer });
      return yield* Deferred.await(answer);
    });
  return {
    attempts,
    taken,
    stopped,
    began,
    removed,
    withdrawals,
    removePastedText: ({ path }: { readonly path: string }) =>
      Effect.sync(() => void removed.push(path)),
    application: {
      message: deliver,
      queueMessage: deliver,
      launch: (input: AgentRuntimeLaunch) =>
        deliver(input).pipe(Effect.as({ ...inThread, projectId: input.projectId })),
      launchBegan: ({ launchId }: { readonly launchId: string }) =>
        Effect.sync(() => began.has(launchId)),
      messageAdmission: ({ messageId }: { readonly messageId: string }) =>
        Effect.succeed(
          taken.has(messageId)
            ? { status: "accepted" as const, threadId: "thread", sequence: 7 }
            : null,
        ),
      stop: (input: unknown) =>
        Effect.sync(() => {
          stopped.push(input);
          return { stopped: true };
        }),
    } as unknown as Parameters<typeof make>[0]["application"],
  };
});

describe("AgentMessageOutbox", () => {
  it.effect("repeats what a busy computer failed and never delivers a message twice", () =>
    Effect.gen(function* () {
      const path = yield* directory;
      const { application, attempts, taken, withdrawals, removePastedText } = yield* chat;
      const outbox = yield* make({ directory: path, application, withdrawals, removePastedText });
      const first = yield* Effect.forkChild(outbox.message(message("first")));
      const second = yield* Effect.forkChild(outbox.message(message("second")));

      const attempt = yield* Queue.take(attempts);
      assert.strictEqual(attempt.input.message.messageId, "first");
      yield* Deferred.fail(attempt.answer, busy);
      yield* TestClock.adjust(Duration.millis(500));
      const repeated = yield* Queue.take(attempts);
      assert.strictEqual(repeated.input.message.messageId, "first");

      // The chat took it, but its answer was lost: the next attempt finds that out.
      taken.add("first");
      yield* Deferred.fail(repeated.answer, busy);
      yield* TestClock.adjust(Duration.seconds(1));
      assert.deepStrictEqual(yield* Fiber.join(first), { sequence: 7 });

      const next = yield* Queue.take(attempts);
      assert.strictEqual(next.input.message.messageId, "second");
      yield* Deferred.succeed(next.answer, { sequence: 9 });
      assert.deepStrictEqual(yield* Fiber.join(second), { sequence: 9 });
      yield* holdsFiles(path, 0);
      assert.deepStrictEqual(yield* outbox.read, []);
    }),
  );

  it.effect("takes a message back before its chat has it, and stops one that was faster", () =>
    Effect.gen(function* () {
      const path = yield* directory;
      const { application, attempts, stopped, withdrawals, removePastedText } = yield* chat;
      const outbox = yield* make({ directory: path, application, withdrawals, removePastedText });

      const early = yield* Effect.forkChild(Effect.result(outbox.message(message("early"))));
      yield* Queue.take(attempts);
      assert.deepStrictEqual(yield* outbox.withdraw({ ...inThread, messageId: "early" }), {
        withdrawn: true,
      });
      const answer = yield* Fiber.join(early);
      assert.isTrue(Result.isFailure(answer) && answer.failure instanceof OutgoingMessageWithdrawn);
      // The Runtime asks before it commits, however late the attempt it interrupted arrives.
      assert.isFalse(withdrawals.admit("early"));
      assert.deepStrictEqual(stopped, []);

      const late = yield* Effect.forkChild(outbox.message(message("late")));
      const attempt = yield* Queue.take(attempts);
      assert.isTrue(withdrawals.admit("late"));
      const withdrawal = yield* Effect.forkChild(
        outbox.withdraw({ ...inThread, messageId: "late" }),
      );
      yield* Deferred.succeed(attempt.answer, { sequence: 3 });
      assert.deepStrictEqual(yield* Fiber.join(withdrawal), { withdrawn: false });
      assert.deepStrictEqual(yield* Fiber.join(late), { sequence: 3 });
      assert.deepStrictEqual(stopped, [{ ...inThread, openingMessageId: "late" }]);
      yield* holdsFiles(path, 0);
    }),
  );

  it.effect("keeps a chat's order when a message waiting in it is taken back", () =>
    Effect.gen(function* () {
      const path = yield* directory;
      const { application, attempts, withdrawals, removePastedText } = yield* chat;
      const outbox = yield* make({ directory: path, application, withdrawals, removePastedText });
      yield* Effect.forkChild(outbox.message(message("first")));
      const second = yield* Effect.forkChild(Effect.result(outbox.message(message("second"))));
      yield* Effect.forkChild(outbox.message(message("third")));
      const first = yield* Queue.take(attempts);

      assert.deepStrictEqual(yield* outbox.withdraw({ ...inThread, messageId: "second" }), {
        withdrawn: true,
      });
      assert.isTrue(Result.isFailure(yield* Fiber.join(second)));
      yield* Effect.yieldNow;
      assert.strictEqual(yield* Queue.size(attempts), 0);
      yield* Deferred.succeed(first.answer, { sequence: 1 });
      const third = yield* Queue.take(attempts);
      assert.strictEqual(third.input.message.messageId, "third");
      yield* Deferred.succeed(third.answer, { sequence: 2 });
      yield* holdsFiles(path, 0);
    }),
  );

  it.effect("finishes a chat that already began before it stops the message that opened it", () =>
    Effect.gen(function* () {
      const path = yield* directory;
      const { application, attempts, began, stopped, withdrawals, removePastedText } = yield* chat;
      const outbox = yield* make({ directory: path, application, withdrawals, removePastedText });
      const opened = yield* Effect.forkChild(outbox.launch(launch));
      const attempt = yield* Queue.take(attempts);
      assert.isTrue(withdrawals.admit("opening"));
      began.add("launch");
      const withdrawal = yield* Effect.forkChild(
        outbox.withdraw({ sessionId: "chat", messageId: "opening" }),
      );
      yield* Effect.yieldNow;
      yield* Deferred.fail(attempt.answer, busy);
      yield* TestClock.adjust(Duration.millis(500));
      yield* Deferred.succeed((yield* Queue.take(attempts)).answer, { sequence: 0 });
      assert.deepStrictEqual(yield* Fiber.join(withdrawal), { withdrawn: false });
      assert.strictEqual((yield* Fiber.join(opened)).threadId, "thread");
      assert.deepStrictEqual(stopped, [{ ...inThread, openingMessageId: "opening" }]);
    }),
  );

  it.effect("sends what was on its way when Nodex quit, and keeps what a chat refused", () =>
    Effect.gen(function* () {
      const path = yield* directory;
      const before = yield* chat;
      const running = yield* Scope.make();
      const outbox = yield* make({ directory: path, ...before }).pipe(Scope.provide(running));
      yield* Effect.forkChild(
        Effect.exit(
          outbox.message(
            message("steer", {
              intent: "steer",
              steerTarget: { type: "run", runId: "run" },
              presentationTicket: "ticket" as never,
            }),
          ),
        ),
      );
      yield* Queue.take(before.attempts);
      const refusal = yield* Effect.forkChild(
        Effect.result(outbox.message(message("refused", { sessionId: "archived" }))),
      );
      yield* Deferred.fail((yield* Queue.take(before.attempts)).answer, refused);
      assert.isTrue(Result.isFailure(yield* Fiber.join(refusal)));
      yield* holdsFiles(path, 2);
      yield* Scope.close(running, Exit.void);

      const after = yield* chat;
      const reopened = yield* make({ directory: path, ...after });
      const resumed = yield* Queue.take(after.attempts);
      // The window and the reply it steered are gone, so it waits its turn like any other message.
      assert.deepStrictEqual(resumed.input, message("steer"));
      assert.deepStrictEqual(
        (yield* reopened.read).map(({ messageId, refusal: reason }) => [messageId, reason]),
        [
          ["steer", null],
          ["refused", "This chat is archived"],
        ],
      );
      assert.deepStrictEqual(yield* reopened.discard("refused"), { discarded: true });
      assert.deepStrictEqual(yield* reopened.discard("steer"), { discarded: false });
      yield* Deferred.succeed(resumed.answer, { sequence: 1 });
      yield* holdsFiles(path, 0);
    }),
  );

  it.effect("keeps why Mods held a message, and sends it again without them", () =>
    Effect.gen(function* () {
      const path = yield* directory;
      const words = {
        ...message("held").message,
        uploads: [
          {
            name: "pasted.txt",
            path: "/pasted.txt",
            pastedText: { preview: "Acme", characterCount: 4 },
          },
          { name: "notes.md", path: "/notes.md" },
        ],
      };
      const held = { message: "It names a customer", heldBy: [{ modId: "a", name: "Keep Out" }] };
      const before = yield* chat;
      const running = yield* Scope.make();
      const outbox = yield* make({ directory: path, ...before }).pipe(Scope.provide(running));
      const sent = yield* Effect.forkChild(
        Effect.result(outbox.message(message("held", { message: words }))),
      );
      yield* Deferred.fail(
        (yield* Queue.take(before.attempts)).answer,
        new AgentRuntimeApplicationError({ operation: "message", message: held.message, held }),
      );
      assert.isTrue(Result.isFailure(yield* Fiber.join(sent)));
      yield* holdsFiles(path, 1);
      yield* Scope.close(running, Exit.void);

      const after = yield* chat;
      const reopened = yield* make({ directory: path, ...after });
      assert.deepStrictEqual((yield* reopened.read)[0]?.held, held);
      const first = yield* Effect.forkChild(
        Effect.result(reopened.resend({ messageId: "held", withoutMods: ["a"] })),
      );
      yield* Deferred.fail((yield* Queue.take(after.attempts)).answer, refused);
      assert.isTrue(Result.isFailure(yield* Fiber.join(first)));
      assert.isUndefined((yield* reopened.read)[0]?.held);

      const second = yield* Effect.forkChild(
        reopened.resend({ messageId: "held", withoutMods: ["b"] }),
      );
      const attempt = yield* Queue.take(after.attempts);
      assert.deepStrictEqual(attempt.input.message, {
        ...words,
        withoutMods: ["a", "b"],
      });
      // A message that waits still needs the file its pasted text was written with.
      assert.deepStrictEqual([...before.removed, ...after.removed], []);
      yield* Deferred.succeed(attempt.answer, { sequence: 1 });
      assert.deepStrictEqual(yield* Fiber.join(second), { sequence: 1 });
      yield* holdsFiles(path, 0);
      assert.deepStrictEqual(after.removed, ["/pasted.txt"]);
    }),
  );

  it.live("keeps messages once the disk takes them, and their order through a restart", () =>
    Effect.gen(function* () {
      const path = join(yield* directory, "kept");
      yield* Effect.promise(() => writeFile(path, "No folder fits here yet"));
      const before = yield* chat;
      const running = yield* Scope.make();
      const outbox = yield* make({ directory: path, ...before }).pipe(Scope.provide(running));
      const messageIds = ["first", "second", "third", "fourth"];
      // All sent within one millisecond.
      for (const messageId of messageIds)
        yield* Effect.forkChild(Effect.exit(outbox.message(message(messageId))), {
          startImmediately: true,
        });
      yield* Queue.take(before.attempts);
      yield* Effect.promise(() => rm(path));
      yield* holdsFiles(path, messageIds.length);
      yield* Scope.close(running, Exit.void);

      const after = yield* chat;
      yield* make({ directory: path, ...after });
      for (const messageId of messageIds) {
        const attempt = yield* Queue.take(after.attempts);
        assert.strictEqual(attempt.input.message.messageId, messageId);
        yield* Deferred.succeed(attempt.answer, { sequence: 1 });
      }
      yield* holdsFiles(path, 0);
    }),
  );

  it.effect("asks the chat before it calls a message from before a restart taken back", () =>
    Effect.gen(function* () {
      const path = yield* directory;
      const before = yield* chat;
      const running = yield* Scope.make();
      const outbox = yield* make({ directory: path, ...before }).pipe(Scope.provide(running));
      yield* Effect.forkChild(Effect.exit(outbox.message(message("received"))));
      yield* Effect.forkChild(
        Effect.exit(outbox.message(message("unsent", { sessionId: "other" }))),
      );
      yield* holdsFiles(path, 2);
      yield* Scope.close(running, Exit.void);

      const after = yield* chat;
      after.taken.add("received");
      const answering = yield* Deferred.make<void>();
      const reopened = yield* make({
        directory: path,
        withdrawals: after.withdrawals,
        removePastedText: after.removePastedText,
        application: {
          ...after.application,
          messageAdmission: (input) =>
            Deferred.await(answering).pipe(
              Effect.andThen(after.application.messageAdmission(input)),
            ),
        },
      });
      const received = yield* Effect.forkChild(
        reopened.withdraw({ ...inThread, messageId: "received" }),
      );
      const unsent = yield* Effect.forkChild(
        reopened.withdraw({ sessionId: "other", threadId: "thread", messageId: "unsent" }),
      );
      yield* Effect.yieldNow;
      yield* Deferred.succeed(answering, undefined);
      assert.deepStrictEqual(yield* Fiber.join(received), { withdrawn: false });
      assert.deepStrictEqual(yield* Fiber.join(unsent), { withdrawn: true });
      assert.deepStrictEqual(after.stopped, [{ ...inThread, openingMessageId: "received" }]);
      assert.strictEqual(yield* Queue.size(after.attempts), 0);
      yield* holdsFiles(path, 0);
    }),
  );
});
