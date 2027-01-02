/**
 * How Mods take part in messages inside the Runtime. Guards see every word before it is stored,
 * and rewrites happen when a message is handed to its Agent. The Host runs both; this module finds
 * the words, puts the answers back, and says what is kept beside them.
 */
import { NODEX_FAILURE_CODES } from "@nodex/provider-core/failureCause";
import * as ExecutionHost from "@nodex/provider-core/server/ExecutionHost";
import { pastedTextOf } from "@nodex/provider-core/server/attachmentPrompt";
import {
  MessageContextRecord,
  type ChatAttachment,
  type OrchestrationMessageContext,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2MessageModChange,
  type OrchestrationV2MessageMods,
  CommandId,
  type MessageId,
  type ThreadId,
} from "@nodex/runtime-contracts";
import { writeFileStringAtomically } from "@nodex/runtime-shared/atomicWrite";
import { describePastedText } from "@nodex/runtime-shared/pastedText";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { resolveAttachmentPath } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import type { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import {
  contextLabel,
  guardMods,
  isRewritableText,
  mapContextWords,
  MOD_NOTE_CONTEXT_KIND,
  withoutModNotes,
  withoutPendingRewrite,
} from "./MessageWords.ts";

/** Half of what one message to the Host can hold, so the answer fits as well. */
const MAX_CHECK_BYTES = 8 * 1024 * 1024;
/** A character takes at most six bytes once it is JSON. */
const MAX_JSON_BYTES_PER_CHARACTER = 6;
/** A note this long fits in a context record whatever its characters are. */
const NOTE_SAFE_CHARS = 10_000;

export class MessageCheckError extends Schema.TaggedError<MessageCheckError>()(
  "MessageCheckError",
  {
    /** For the person who sent the message. */
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

/** Everything in a message that reaches its Agent as words. */
export interface MessageContent {
  readonly text: string;
  readonly context?: OrchestrationMessageContext | undefined;
  readonly attachments: readonly ChatAttachment[];
  /** Words kept apart from the text, such as each answer to a question. */
  readonly answers?: readonly string[] | undefined;
}

export interface GuardMessageInput extends Pick<
  ExecutionHost.MessageCheck,
  "rootThreadId" | "from"
> {
  readonly content: MessageContent;
  readonly without?: readonly string[] | undefined;
  readonly rewritable: boolean;
  /** What the chat already has of the content, which it keeps when the new words are held. */
  readonly kept?: readonly ChatAttachment[] | undefined;
}

export interface GuardedMessage {
  readonly content: MessageContent;
  /** Absent when no Mod took part and the person left none out. */
  readonly mods: OrchestrationV2MessageMods | undefined;
}

const isContextRecord: (value: unknown) => boolean = Schema.is(MessageContextRecord);

/** Visits the words beside the text in a fixed order, and puts in place what `map` returns. */
const mapParts = (content: MessageContent, map: (text: string) => string): MessageContent => ({
  ...content,
  ...(content.context === undefined ? {} : { context: mapContextWords(content.context, map) }),
  ...(content.answers === undefined ? {} : { answers: content.answers.map(map) }),
});

const jsonBytes = (text: string) =>
  text.length * MAX_JSON_BYTES_PER_CHARACTER <= MAX_CHECK_BYTES
    ? text.length * MAX_JSON_BYTES_PER_CHARACTER
    : Buffer.byteLength(JSON.stringify(text));

/** Only a text too large for one message to the Host is cut, and then between its lines. */
const cut = (text: string): readonly string[] => {
  if (jsonBytes(text) <= MAX_CHECK_BYTES) return [text];
  const limit = Math.floor(MAX_CHECK_BYTES / MAX_JSON_BYTES_PER_CHARACTER);
  const pieces: string[] = [];
  let start = 0;
  while (text.length - start > limit) {
    const line = text.lastIndexOf("\n", start + limit - 1);
    const end = line > start ? line + 1 : start + limit;
    pieces.push(text.slice(start, end));
    start = end;
  }
  pieces.push(text.slice(start));
  return pieces;
};

/** One line for each Mod, however many requests the check took. */
const mergeHidden = (
  changes: readonly OrchestrationV2MessageModChange[],
): readonly OrchestrationV2MessageModChange[] => {
  const merged = new Map<string, OrchestrationV2MessageModChange>();
  for (const change of changes) {
    const key = `${change.kind}:${change.modId}`;
    const counts = new Map(merged.get(key)?.hidden?.map(({ label, count }) => [label, count]));
    for (const { label, count } of change.hidden ?? [])
      counts.set(label, (counts.get(label) ?? 0) + count);
    merged.set(key, {
      ...change,
      ...(counts.size === 0
        ? {}
        : { hidden: [...counts].map(([label, count]) => ({ label, count })) }),
    });
  }
  return [...merged.values()];
};

export const makeMessageGuard = Effect.gen(function* () {
  const { messageMods } = yield* ExecutionHost.ExecutionHost;
  const { attachmentsDir } = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  /** Asks the Host about the text and its parts, in as few requests as they fit in. */
  const check = Effect.fnUntraced(function* (
    host: ExecutionHost.MessageModHost,
    input: ExecutionHost.MessageCheck,
  ) {
    const pieces = input.parts.flatMap((text, part) => cut(text).map((piece) => ({ part, piece })));
    const requests: Array<typeof pieces> = [[]];
    let bytes = jsonBytes(input.text);
    for (const entry of pieces) {
      const size = jsonBytes(entry.piece);
      if (bytes + size > MAX_CHECK_BYTES && requests.at(-1)!.length > 0) {
        requests.push([]);
        bytes = 0;
      }
      requests.at(-1)!.push(entry);
      bytes += size;
    }
    const parts: string[] = [];
    const changes: OrchestrationV2MessageModChange[] = [];
    let text = input.text;
    let rewriting: OrchestrationV2MessageMods["rewriting"];
    for (const [index, request] of requests.entries()) {
      const answer = yield* host.checkMessage({
        ...input,
        ...(index === 0 ? {} : { text: "", rewritable: false }),
        parts: request.map(({ piece }) => piece),
      });
      if (answer.parts.length !== request.length)
        return yield* new MessageCheckError({
          message: "Nodex could not check this message with your Mods.",
        });
      for (const [position, { part }] of request.entries())
        parts[part] = `${parts[part] ?? ""}${answer.parts[position] ?? ""}`;
      changes.push(...(answer.mods?.changes ?? []));
      if (index > 0) continue;
      text = answer.text;
      rewriting = answer.mods?.rewriting;
    }
    return { text, parts, changes: mergeHidden(changes), rewriting };
  });

  return Effect.fn("MessageMods.guard")(function* (
    input: GuardMessageInput,
  ): Effect.fn.Return<GuardedMessage, MessageCheckError | ExecutionHost.ExecutionHostError> {
    const content: MessageContent = {
      ...input.content,
      ...(input.content.context === undefined
        ? {}
        : { context: withoutModNotes(input.content.context) }),
    };
    if (messageMods === undefined) return { content, mods: undefined };

    const pasted = yield* Effect.forEach(
      content.attachments.filter((attachment) => pastedTextOf(attachment) !== undefined),
      Effect.fnUntraced(function* (attachment) {
        const filePath = resolveAttachmentPath({ attachmentsDir, attachment });
        const unreadable = (cause?: unknown) =>
          new MessageCheckError({
            message: "Nodex could not read a text pasted into this message. Paste it again.",
            ...(cause === undefined ? {} : { cause }),
          });
        if (filePath === null) return yield* unreadable();
        const text = yield* fileSystem.readFileString(filePath).pipe(Effect.mapError(unreadable));
        return { id: attachment.id, filePath, text };
      }),
    );
    const parts: string[] = [];
    mapParts(content, (text) => {
      parts.push(text);
      return text;
    });
    const without = input.from === "person" ? (input.without ?? []) : [];
    const checked = yield* check(messageMods, {
      rootThreadId: input.rootThreadId,
      from: input.from,
      without,
      rewritable: input.rewritable && isRewritableText(content.text),
      text: content.text,
      parts: [...parts, ...pasted.map(({ text }) => text)],
    }).pipe(
      // A held message stays with its sender, who brings its texts again. Their copies here belong
      // to this message alone, and hold words no Mod has let in.
      Effect.tapError((error) =>
        error._tag === "ExecutionHostError" && error.code === NODEX_FAILURE_CODES.messageHeld
          ? Effect.forEach(
              pasted.filter((entry) => !input.kept?.some(({ id }) => id === entry.id)),
              ({ filePath }) => fileSystem.remove(filePath, { force: true }),
              { discard: true },
            ).pipe(
              Effect.catch((cause) =>
                Effect.logWarning("Could not remove the texts of a held message", { cause }),
              ),
            )
          : Effect.void,
      ),
    );

    let next = 0;
    const answered = mapParts(content, () => checked.parts[next++]!);
    for (const record of answered.context?.records ?? [])
      if (!isContextRecord(record))
        return yield* new MessageCheckError({
          message: `“${record.label}” is too long once your Mods have checked it. Shorten it, then send again.`,
        });
    const texts = pasted.map((entry) => ({ ...entry, checked: checked.parts[next++]! }));
    const attachments = content.attachments.flatMap((attachment) => {
      const entry = texts.find(({ id }) => id === attachment.id);
      if (entry === undefined || attachment.type !== "file") return [attachment];
      // A guard that took away every word leaves nothing to attach.
      if (entry.checked === "") return [];
      // Described again even when nothing changed: a repeated send brings the first description of a
      // copy that was already checked.
      return [
        {
          ...attachment,
          sizeBytes: Buffer.byteLength(entry.checked),
          source: { _tag: "pasted-text" as const, ...describePastedText(entry.checked) },
        },
      ];
    });
    for (const entry of texts) {
      if (entry.checked === entry.text) continue;
      yield* writeFileStringAtomically({
        filePath: entry.filePath,
        contents: entry.checked,
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
        Effect.mapError(
          (cause) =>
            new MessageCheckError({
              message: "Nodex could not save a text your Mods have checked. Send it again.",
              cause,
            }),
        ),
      );
    }
    return {
      content: { ...answered, text: checked.text, attachments },
      mods: guardMods({ ...checked, from: input.from, without }),
    };
  });
});

/** Whether a stored message still has to pass its Mods' rewrites before its Agent reads it. */
export const awaitsRewrite = (message: OrchestrationV2ConversationMessage): boolean =>
  (message.mods?.rewriting?.length ?? 0) > 0 &&
  (message.delivery === undefined || message.delivery === "pending") &&
  message.steerDispatchStarted === undefined;

/** A message with the words its Mods wrote, ready for its Agent. What it was given stays for people. */
export const rewrittenMessage = (
  message: OrchestrationV2ConversationMessage,
  rewritten: ExecutionHost.RewrittenMessage,
): Pick<OrchestrationV2ConversationMessage, "text" | "context" | "mods"> => {
  const { written = message.text, ...mods } = withoutPendingRewrite(
    message.mods ?? { changes: [] },
  );
  const notes = rewritten.notes.map(({ name, text }): MessageContextRecord => {
    const note = {
      kind: MOD_NOTE_CONTEXT_KIND,
      label: contextLabel(name),
      payload: { text },
    };
    return isContextRecord(note)
      ? note
      : { ...note, payload: { text: `${text.slice(0, NOTE_SAFE_CHARS)}…` } };
  });
  return {
    text: rewritten.text,
    ...(notes.length === 0
      ? message.context === undefined
        ? {}
        : { context: message.context }
      : { context: { version: 1, records: [...(message.context?.records ?? []), ...notes] } }),
    mods: {
      ...mods,
      ...(written === rewritten.text ? {} : { written }),
      changes: [...mods.changes, ...rewritten.changes],
    },
  };
};

/** A delivery's answer while Mods still have to rewrite its message. Nothing was handed over. */
export interface AwaitsRewrite {
  readonly awaitsRewrite: MessageId;
}

/**
 * Lets Mods rewrite a stored message when its turn has come, and keeps the result so that a restart
 * hands over the same words. Runs outside Thread locks and holds no delivery slot, because a rewrite
 * can wait for a model. Nothing here holds a message back: without a rewrite it goes with the checked
 * words, and says which Mods were skipped.
 */
export const rewriteBeforeDelivery = Effect.fn("MessageMods.rewrite")(function* (input: {
  readonly host: ExecutionHost.MessageModHost | undefined;
  readonly threads: Pick<
    ThreadManagementService["Service"],
    "getThreadRecords" | "dispatch" | "streamDomainEvents"
  >;
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  /** The delivery that waits for this. */
  readonly effectId: string;
}) {
  const { host, threads, threadId, messageId } = input;
  const { thread, messages } = yield* threads.getThreadRecords(threadId, ["messages"], {
    messageIds: [messageId],
  });
  const message = messages.find(({ id }) => id === messageId);
  const rewriting = message?.mods?.rewriting;
  if (message === undefined || rewriting === undefined || !awaitsRewrite(message)) return;
  const skipped: ExecutionHost.RewrittenMessage = {
    text: message.text,
    notes: [],
    changes: rewriting.map((mod) => ({
      ...mod,
      kind: "skipped",
      reason: "Nodex could not run this Mod.",
    })),
  };
  const rewrite =
    host === undefined
      ? Effect.succeed(skipped)
      : host
          .rewriteMessage({
            rootThreadId: thread.lineage.rootThreadId,
            messageId,
            from: message.mods?.checkedFrom ?? "person",
            without: message.mods?.without ?? [],
            text: message.text,
            rewriting,
          })
          .pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Mods could not rewrite a message", {
                threadId,
                messageId,
                cause,
              }).pipe(Effect.as(skipped)),
            ),
          );
  // Taking a steer back does not cancel its delivery, so the message itself ends the wait.
  const takenBack = threads.streamDomainEvents.pipe(
    Stream.filter(
      (event) =>
        event.type === "message.delivery.updated" &&
        event.threadId === threadId &&
        event.payload.messageId === messageId &&
        event.payload.delivery !== "pending",
    ),
    Stream.runHead,
    Effect.andThen(Effect.void),
    Effect.catch(() => Effect.never),
  );
  const result = yield* Effect.raceFirst(rewrite, takenBack);
  if (result === undefined) return;
  const commandId = `command:message-rewrite:${input.effectId}`;
  const record = (id: string, kept: ExecutionHost.RewrittenMessage) =>
    threads.dispatch({
      type: "message.rewrite.record",
      commandId: CommandId.make(id),
      threadId,
      messageId,
      ...kept,
    });
  // An Agent only reads words the chat has kept, so a result that cannot be kept is left out.
  yield* record(commandId, result).pipe(
    Effect.catch((cause) =>
      Effect.logWarning("What Mods wrote could not be kept", { threadId, messageId, cause }).pipe(
        Effect.andThen(record(`${commandId}:skipped`, skipped)),
      ),
    ),
  );
});
