import { createHash } from "node:crypto";
import { readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { z } from "zod";
import type {
  AgentRuntimeLaunch,
  AgentRuntimeLaunchResult,
  AgentRuntimeMessage,
  AgentRuntimeMessageInput,
  AgentRuntimeOutgoingMessage,
  AgentRuntimeOutgoingSettlement,
  AgentRuntimeResendInput,
  AgentRuntimeWithdrawInput,
} from "../../shared/agent-runtime-api";
import type { HeldMessage } from "../../shared/mods/messages";
import { pastedTextAttachment } from "../../shared/pasted-text-attachments";
import {
  AgentRuntimeLaunchSchema,
  AgentRuntimeMessageInputSchema,
  HeldMessageSchema,
} from "../../shared/schemas/agent-runtime-api";
import { MainConfig } from "../app/MainConfig";
import { CodexAttachments } from "../codex-application/CodexAttachments";
import { CoreRequestClass } from "../core-runtime/CoreRequestClass";
import { isMissingPathError, writeDurableText } from "../durable-json-file";
import { AgentRuntimeApplication, AgentRuntimeApplicationError } from "./AgentRuntimeApplication";
import { MESSAGE_WITHDRAWN, MessageWithdrawals } from "./MessageWithdrawals";

const RECORD_VERSION = 1;
/** Room for a message with every inline image it may carry. */
const RECORD_MAX_BYTES = 512 * 1024 * 1024;
const RECORD_SUFFIX = ".json";
// A busy computer recovers within seconds, and a stopped Runtime starts with the next attempt.
const RETRY_BASE = Duration.millis(500);
const RETRY_LIMIT = Duration.seconds(10);
const nextDelay = (delay: Duration.Duration) => Duration.min(Duration.times(delay, 2), RETRY_LIMIT);

const RecordSchema = z.object({
  version: z.literal(RECORD_VERSION),
  /** The order messages were accepted in, which their times cannot tell within a millisecond. */
  order: z.number().int().nonnegative(),
  acceptedAt: z.number().int().nonnegative(),
  /** Why the chat refused it. A refused message waits for the person instead of being sent. */
  refusal: z.string().nullable(),
  /** The Mods that held it, when that is why it was refused. */
  held: HeldMessageSchema.optional(),
  /** The person took it back, but the chat may have received it first. */
  withdrawn: z.boolean(),
  send: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("launch"), input: AgentRuntimeLaunchSchema }),
    z.object({ kind: z.literal("message"), input: AgentRuntimeMessageInputSchema }),
    z.object({ kind: z.literal("queue"), input: AgentRuntimeMessageInputSchema }),
  ]),
});
type OutgoingSend =
  | { readonly kind: "launch"; readonly input: AgentRuntimeLaunch }
  | { readonly kind: "message" | "queue"; readonly input: AgentRuntimeMessageInput };
interface OutgoingRecord {
  readonly version: typeof RECORD_VERSION;
  readonly order: number;
  readonly acceptedAt: number;
  readonly refusal: string | null;
  readonly held?: HeldMessage;
  readonly withdrawn: boolean;
  readonly send: OutgoingSend;
}

/** What the chat answered when it took the message. */
interface Delivered {
  /** Null for a message sent to its chat without naming one of the chat's Threads. */
  readonly threadId: string | null;
  readonly projectId: string | null;
  readonly sequence: number;
  readonly sideChatTitle?: string;
}

/** The person took the message back before its chat received it. */
export class OutgoingMessageWithdrawn extends Schema.TaggedError<OutgoingMessageWithdrawn>()(
  "OutgoingMessageWithdrawn",
  { message: Schema.String },
) {}
type OutgoingFailure = AgentRuntimeApplicationError | OutgoingMessageWithdrawn;

interface Entry {
  record: OutgoingRecord;
  /** The application ended while it was being sent, so its chat may have it without Main knowing. */
  uncertain: boolean;
  /** Settles once, when the chat takes or refuses the message or the person takes it back. */
  readonly settled: Deferred.Deferred<Delivered, OutgoingFailure>;
  /** Wakes the delivery once the person takes back a message the chat may already hold. */
  readonly withdrawal: Deferred.Deferred<void>;
  /** Writes the latest record until the disk takes it; its file is removed only after it ends. */
  stored: Fiber.Fiber<void> | null;
  delivery: Fiber.Fiber<unknown> | null;
}

type DeliveryOperations = Pick<
  AgentRuntimeApplication["Service"],
  "launch" | "launchBegan" | "message" | "queueMessage" | "messageAdmission" | "stop"
>;

const withdrawnFailure = () => new OutgoingMessageWithdrawn({ message: MESSAGE_WITHDRAWN });
const messageIdOf = ({ input }: OutgoingSend) => input.message.messageId;
/** A chat keeps what the person sent it; a message other work sent is only that work's failure. */
const standsInChat = (send: OutgoingSend) =>
  send.kind === "launch" || send.input.submittedAt !== undefined;

/** What a later run of the application can still deliver. */
const resumable = (send: OutgoingSend): OutgoingSend => {
  const { presentationTicket: _window, ...input } = send.input;
  if (send.kind === "launch") return { kind: "launch", input: input as AgentRuntimeLaunch };
  // The reply it was to steer ended with the application, so it waits its turn in the queue.
  const {
    intent,
    steerTarget: _reply,
    steerSubmittedAtMs: _steeredAt,
    ...message
  } = input as AgentRuntimeMessageInput;
  if (intent === "steer") return { kind: "queue", input: message };
  return { kind: send.kind, input: intent === undefined ? message : { ...message, intent } };
};

const project = ({
  acceptedAt,
  refusal,
  held,
  send,
}: OutgoingRecord): AgentRuntimeOutgoingMessage => {
  const { message, sessionId } = send.input;
  return {
    kind: send.kind,
    messageId: message.messageId,
    launchId: send.kind === "launch" ? send.input.launchId : null,
    sessionId,
    threadId: send.kind === "launch" ? null : (send.input.threadId ?? null),
    projectId: send.kind === "launch" ? send.input.projectId : null,
    steer:
      send.kind === "message" && send.input.intent === "steer"
        ? {
            runId: send.input.steerTarget?.type === "run" ? send.input.steerTarget.runId : null,
            openingMessageId:
              send.input.steerTarget?.type === "opening_message"
                ? send.input.steerTarget.messageId
                : null,
          }
        : null,
    acceptedAt,
    text: message.text,
    images: message.images ?? [],
    files: (message.uploads ?? []).flatMap(({ name, path, pastedText }) =>
      pastedText ? [] : [{ label: name, path }],
    ),
    pastedTexts: (message.uploads ?? []).flatMap(({ path, pastedText }) =>
      pastedText ? [pastedTextAttachment(path, pastedText)] : [],
    ),
    refusal,
    ...(held ? { held } : {}),
  };
};

/**
 * Everything the person sends from this computer, until its chat has it. A send is accepted here
 * without asking Core or the Agent Runtime, kept in a file of its own, and delivered in its chat's
 * order for as long as only a busy or restarting process stands in the way. The file outlives the
 * application, so a message sent just before Nodex quit goes out when it opens again.
 *
 * Repeating a delivery is safe: Core and the Runtime both know the message by its identity, and an
 * attempt that follows an unanswered one first asks whether the chat already took it.
 */
export const make = Effect.fn("AgentMessageOutbox.make")(function* (options: {
  readonly directory: string;
  readonly application: DeliveryOperations;
  readonly withdrawals: MessageWithdrawals["Service"];
  readonly removePastedText: CodexAttachments["Service"]["removePastedText"];
}) {
  const { application, directory, withdrawals, removePastedText } = options;
  const scope = yield* Effect.scope;
  const entries = new Map<string, Entry>();
  /** The last message each chat waits for before the next one goes. */
  const lanes = new Map<string, Deferred.Deferred<void>>();
  // A window waits for each of these, so a full channel holds the next one back and drops none.
  let nextOrder = 0;
  const settlements = yield* PubSub.bounded<AgentRuntimeOutgoingSettlement>(256);

  const fileOf = (messageId: string) =>
    join(directory, `${createHash("sha256").update(messageId).digest("hex")}${RECORD_SUFFIX}`);
  const unrecorded = (action: string) => (cause: unknown) =>
    Effect.logWarning(`Could not ${action} an outgoing message on this computer`).pipe(
      Effect.annotateLogs({ cause }),
    );
  // Delivery never waits for the disk: a message its chat takes at once needs no file. One that
  // stays longer needs it, so a disk that is full or busy is tried again for as long as it does.
  const store = (entry: Entry, record: OutgoingRecord) =>
    Effect.gen(function* () {
      const previous = entry.stored;
      entry.record = record;
      const write = Effect.tryPromise(() =>
        writeDurableText(
          fileOf(messageIdOf(record.send)),
          JSON.stringify({ ...record, send: resumable(record.send) }),
          RECORD_MAX_BYTES,
        ),
      ).pipe(
        Effect.as(true),
        Effect.catch((cause) => unrecorded("keep")(cause).pipe(Effect.as(false))),
      );
      // Only the wait between two attempts ends early; a write that began always finishes.
      entry.stored = yield* Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          if (previous) yield* Fiber.interrupt(previous);
          for (let delay = RETRY_BASE; !(yield* write); delay = nextDelay(delay))
            yield* restore(Effect.sleep(delay));
        }),
      ).pipe(Effect.forkIn(scope, { startImmediately: true }));
    });
  const forget = (entry: Entry) =>
    Effect.gen(function* () {
      const messageId = messageIdOf(entry.record.send);
      if (entries.get(messageId) === entry) entries.delete(messageId);
      if (entry.stored) yield* Fiber.interrupt(entry.stored);
      if (entries.has(messageId)) return;
      yield* Effect.tryPromise(() => rm(fileOf(messageId), { force: true })).pipe(
        Effect.catch(unrecorded("forget")),
      );
    }).pipe(Effect.uninterruptible);
  const announce = (settlement: AgentRuntimeOutgoingSettlement) =>
    PubSub.publish(settlements, settlement);

  const deliver = (send: OutgoingSend): Effect.Effect<Delivered, AgentRuntimeApplicationError> => {
    if (send.kind === "launch")
      return application
        .launch(send.input)
        .pipe(Effect.map(({ threadId, projectId }) => ({ threadId, projectId, sequence: 0 })));
    const threadId = send.input.threadId ?? null;
    return (
      send.kind === "queue" ? application.queueMessage(send.input) : application.message(send.input)
    ).pipe(Effect.map((accepted) => ({ ...accepted, threadId, projectId: null })));
  };
  const alreadyDelivered = Effect.fn("AgentMessageOutbox.alreadyDelivered")(function* (
    send: OutgoingSend,
  ) {
    const { sessionId, message } = send.input;
    const receipt = yield* application.messageAdmission({
      sessionId,
      messageId: message.messageId,
      ...(send.kind === "launch"
        ? { launchId: send.input.launchId }
        : send.input.threadId
          ? { threadId: send.input.threadId }
          : {}),
    });
    return receipt?.status === "accepted"
      ? {
          threadId: receipt.threadId,
          projectId: send.kind === "launch" ? send.input.projectId : null,
          sequence: receipt.sequence,
        }
      : null;
  });
  /** One attempt. Any but a message's very first asks what became of the one before it. */
  const attempt = Effect.fn("AgentMessageOutbox.attempt")(function* (entry: Entry, first: boolean) {
    const { send } = entry.record;
    if (!first || entry.record.withdrawn) {
      const delivered = yield* alreadyDelivered(send);
      if (delivered) return delivered;
      // A Session that already became this chat gets its message; what that started is then stopped.
      const began =
        send.kind === "launch" &&
        (yield* application.launchBegan({
          sessionId: send.input.sessionId,
          launchId: send.input.launchId,
        }));
      if (!began) {
        entry.uncertain = false;
        if (entry.record.withdrawn) return yield* withdrawnFailure();
      }
    }
    return yield* deliver(send);
  });
  /** Repeats what only a busy or restarting process failed; every other failure is the answer. */
  const persistently = Effect.fn("AgentMessageOutbox.persistently")(function* <A, E>(
    entry: Entry,
    run: (repetition: number) => Effect.Effect<A, E>,
  ) {
    let delay = RETRY_BASE;
    for (let repetition = 0; ; repetition += 1) {
      const outcome = yield* Effect.result(run(repetition));
      if (Result.isSuccess(outcome)) return outcome.success;
      const error = outcome.failure;
      if (!Schema.is(AgentRuntimeApplicationError)(error) || error.retryable !== true)
        return yield* Effect.fail(error);
      yield* Effect.logWarning("A message is still on its way to its chat").pipe(
        Effect.annotateLogs({
          sessionId: entry.record.send.input.sessionId,
          operation: error.operation,
          repetition,
          waitedMs: (yield* Clock.currentTimeMillis) - entry.record.acceptedAt,
          reason: error.message,
        }),
      );
      const wait = Effect.sleep(delay);
      yield* entry.record.withdrawn
        ? wait
        : Effect.raceFirst(wait, Deferred.await(entry.withdrawal));
      delay = nextDelay(delay);
    }
  });

  /**
   * The chat has its own copy of a text that was pasted into a message, and Mods can have left less
   * in it. The file the text was written with goes, so that nothing keeps what they took out.
   */
  const releaseFiles = (message: Pick<AgentRuntimeMessage, "uploads">) =>
    Effect.forEach(
      (message.uploads ?? []).filter(({ pastedText }) => pastedText),
      ({ name, path }) =>
        removePastedText({ label: name, path, fsPath: path }).pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Could not remove a pasted text that was sent").pipe(
              Effect.annotateLogs({ cause }),
            ),
          ),
        ),
      { discard: true },
    );
  const taken = Effect.fn("AgentMessageOutbox.taken")(function* (
    entry: Entry,
    delivered: Delivered,
  ) {
    const { input } = entry.record.send;
    const { messageId } = input.message;
    withdrawals.admit(messageId);
    // From here a withdrawal finds the message in its chat. One that came first ends it now.
    if (!entry.record.withdrawn) entries.delete(messageId);
    else
      yield* persistently(entry, () =>
        application.stop({
          sessionId: input.sessionId,
          ...(delivered.threadId === null ? {} : { threadId: delivered.threadId }),
          openingMessageId: messageId,
        }),
      ).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Could not stop a message that was taken back").pipe(
            Effect.annotateLogs({ sessionId: input.sessionId, cause }),
          ),
        ),
      );
    yield* Deferred.succeed(entry.settled, delivered);
    yield* announce({ messageId, outcome: "delivered", threadId: delivered.threadId });
    yield* forget(entry);
    yield* releaseFiles(input.message);
  });
  const untaken = Effect.fn("AgentMessageOutbox.untaken")(function* (
    entry: Entry,
    failure: OutgoingFailure,
  ) {
    const { record } = entry;
    const messageId = messageIdOf(record.send);
    if (record.withdrawn) {
      yield* forget(entry);
      yield* announce({ messageId, outcome: "withdrawn" });
    } else if (standsInChat(record.send)) {
      const held = "held" in failure && failure.held ? { held: failure.held } : {};
      yield* store(entry, { ...record, refusal: failure.message, ...held });
      yield* announce({ messageId, outcome: "refused", reason: failure.message, ...held });
    } else yield* forget(entry);
    yield* Deferred.fail(entry.settled, failure);
  });

  const run = (entry: Entry, resumed: boolean) =>
    Effect.gen(function* () {
      const { sessionId } = entry.record.send.input;
      const released = yield* Deferred.make<void>();
      const previous = lanes.get(sessionId);
      lanes.set(sessionId, released);
      entry.delivery = yield* Effect.gen(function* () {
        if (previous) yield* Deferred.await(previous);
        yield* persistently(entry, (repetition) =>
          attempt(entry, repetition === 0 && !resumed),
        ).pipe(
          Effect.catchDefect((cause) =>
            Effect.fail(
              new AgentRuntimeApplicationError({
                operation: "message",
                message: "Nodex could not send this message",
                cause,
              }),
            ),
          ),
          Effect.matchEffect({
            onSuccess: (delivered) => taken(entry, delivered),
            onFailure: (failure) => untaken(entry, failure),
          }),
        );
      }).pipe(
        // A message taken back while it waited leaves its place to the one behind it, no sooner
        // than its own turn would have come.
        Effect.ensuring(
          (previous ? Deferred.await(previous) : Effect.void).pipe(
            Effect.andThen(Deferred.succeed(released, undefined)),
            Effect.andThen(
              Effect.sync(() => {
                if (lanes.get(sessionId) === released) lanes.delete(sessionId);
              }),
            ),
            Effect.forkIn(scope, { startImmediately: true }),
          ),
        ),
        // Someone waits for this message however long ago they sent it.
        Effect.provideService(CoreRequestClass, "interactive"),
        Effect.forkIn(scope, { startImmediately: true }),
      );
    });

  const admit = Effect.fn("AgentMessageOutbox.admit")(function* (
    record: OutgoingRecord,
    uncertain: boolean,
    /** Still writing the message's earlier record, which must not land after this one's. */
    stored: Entry["stored"] = null,
  ) {
    const entry: Entry = {
      record,
      uncertain,
      settled: yield* Deferred.make<Delivered, OutgoingFailure>(),
      withdrawal: yield* Deferred.make<void>(),
      stored,
      delivery: null,
    };
    entries.set(messageIdOf(record.send), entry);
    return entry;
  });
  /** Resolves when the chat takes the message; a caller that leaves does not stop it. */
  const send = Effect.fn("AgentMessageOutbox.send")(function* (outgoing: OutgoingSend) {
    const messageId = messageIdOf(outgoing);
    if (withdrawals.withdrawn(messageId)) return yield* withdrawnFailure();
    const known = entries.get(messageId);
    if (known && known.record.refusal === null) return yield* Deferred.await(known.settled);
    const now = yield* Clock.currentTimeMillis;
    const entry = yield* Effect.uninterruptible(
      Effect.gen(function* () {
        const record: OutgoingRecord = {
          version: RECORD_VERSION,
          order: nextOrder++,
          acceptedAt:
            outgoing.kind === "launch"
              ? outgoing.input.acceptedAt
              : (outgoing.input.submittedAt ?? now),
          refusal: null,
          withdrawn: false,
          send: outgoing,
        };
        const accepted = yield* admit(record, false, known?.stored);
        yield* store(accepted, record);
        yield* run(accepted, false);
        return accepted;
      }),
    );
    return yield* Deferred.await(entry.settled);
  });

  const launch = (input: AgentRuntimeLaunch) =>
    send({ kind: "launch", input }).pipe(
      Effect.map(({ threadId, projectId }): AgentRuntimeLaunchResult => ({
        sessionId: input.sessionId,
        // Opening a chat always names its Thread.
        threadId: threadId!,
        projectId,
      })),
    );
  const accept = (outgoing: Exclude<OutgoingSend, { readonly kind: "launch" }>) =>
    send(outgoing).pipe(
      Effect.map(({ sequence, sideChatTitle }) => ({
        sequence,
        ...(sideChatTitle === undefined ? {} : { sideChatTitle }),
      })),
    );

  const withdraw = Effect.fn("AgentMessageOutbox.withdraw")(function* (
    input: AgentRuntimeWithdrawInput,
  ) {
    const entry = entries.get(input.messageId);
    if (
      entry?.record.refusal != null ||
      (!entry?.uncertain && withdrawals.withdraw(input.messageId))
    ) {
      if (!entry) return { withdrawn: true };
      if (entry.delivery) yield* Fiber.interrupt(entry.delivery);
      yield* forget(entry);
      yield* announce({ messageId: input.messageId, outcome: "withdrawn" });
      yield* Deferred.fail(entry.settled, withdrawnFailure());
      return { withdrawn: true };
    }
    if (!entry) {
      const { messageId, ...target } = input;
      yield* application.stop({ ...target, openingMessageId: messageId });
      return { withdrawn: false };
    }
    yield* store(entry, { ...entry.record, withdrawn: true });
    yield* Deferred.succeed(entry.withdrawal, undefined);
    const outcome = yield* Effect.result(Deferred.await(entry.settled));
    return { withdrawn: Result.isFailure(outcome) };
  });
  /** Sends a refused message again as it was kept, without the Mods the person leaves out. */
  const resend = Effect.fn("AgentMessageOutbox.resend")(function* (input: AgentRuntimeResendInput) {
    const entry = entries.get(input.messageId);
    if (!entry || entry.record.refusal === null)
      return yield* new AgentRuntimeApplicationError({
        operation: "message",
        message: "This message is no longer waiting to be sent",
      });
    const kept = entry.record.send;
    const withoutMods = [
      ...new Set([...(kept.input.message.withoutMods ?? []), ...input.withoutMods]),
    ];
    return yield* kept.kind === "launch"
      ? launch({ ...kept.input, message: { ...kept.input.message, withoutMods } })
      : accept({
          kind: kept.kind,
          input: { ...kept.input, message: { ...kept.input.message, withoutMods } },
        });
  });
  const discard = Effect.fn("AgentMessageOutbox.discard")(function* (messageId: string) {
    const entry = entries.get(messageId);
    // Only a refused message can be dismissed; one on its way is withdrawn instead.
    if (!entry || entry.record.refusal === null) return { discarded: false };
    yield* forget(entry);
    return { discarded: true };
  });

  const restore = Effect.gen(function* () {
    const names = yield* Effect.tryPromise(() =>
      readdir(directory).catch((error: unknown) => {
        if (isMissingPathError(error)) return [];
        throw error;
      }),
    );
    const records = yield* Effect.forEach(
      names.filter((name) => name.endsWith(RECORD_SUFFIX) && !name.startsWith(".")),
      (name) => {
        const path = join(directory, name);
        return Effect.tryPromise(async () => {
          const parsed = RecordSchema.safeParse(JSON.parse(await readFile(path, "utf8")));
          if (!parsed.success) throw parsed.error;
          return parsed.data as OutgoingRecord;
        }).pipe(Effect.catch((cause) => unrecorded("read")(cause).pipe(Effect.as(null))));
      },
      { concurrency: 4 },
    );
    for (const record of records
      .flatMap((record) => (record ? [record] : []))
      .toSorted((left, right) => left.order - right.order)) {
      nextOrder = record.order + 1;
      const entry = yield* admit(record, record.refusal === null);
      if (record.refusal !== null) continue;
      if (record.withdrawn) yield* Deferred.succeed(entry.withdrawal, undefined);
      yield* run(entry, true);
    }
  }).pipe(Effect.catch(unrecorded("read")));
  yield* restore;

  return {
    launch,
    message: (input: AgentRuntimeMessageInput) => accept({ kind: "message", input }),
    queueMessage: (input: AgentRuntimeMessageInput) => accept({ kind: "queue", input }),
    withdraw,
    resend,
    discard,
    /** For a message its chat took without waiting here, such as an edit. */
    releaseFiles,
    read: Effect.sync((): readonly AgentRuntimeOutgoingMessage[] =>
      [...entries.values()]
        .filter(({ record }) => standsInChat(record.send) && !record.withdrawn)
        .map(({ record }) => project(record))
        .toSorted((left, right) => left.acceptedAt - right.acceptedAt),
    ),
    settlements: Stream.fromPubSub(settlements),
  };
});

export class AgentMessageOutbox extends Context.Service<
  AgentMessageOutbox,
  Effect.Success<ReturnType<typeof make>>
>()("nodex/main/agent-runtime/AgentMessageOutbox") {}

export const live = Layer.effect(
  AgentMessageOutbox,
  Effect.gen(function* () {
    const { nodexHome } = yield* MainConfig;
    return yield* make({
      directory: join(nodexHome, "outgoing-messages"),
      application: yield* AgentRuntimeApplication,
      withdrawals: yield* MessageWithdrawals,
      removePastedText: (yield* CodexAttachments).removePastedText,
    });
  }),
);
