import * as Effect from "effect/Effect";
import type { AgentRuntimeMethod, AgentRuntimeOperations } from "@nodex/agent-runtime/contracts";
import {
  projectPromptTurn,
  promptReplyText,
  UNKNOWN_PROMPT_TURN,
  type PromptTurnEntry,
  type PromptTurnRequest,
} from "../../shared/prompt-turn";

interface PromptTurnReader {
  readonly request: <M extends AgentRuntimeMethod>(
    method: M,
    input: AgentRuntimeOperations[M]["input"],
  ) => Effect.Effect<AgentRuntimeOperations[M]["output"], unknown>;
}

/** One message's Run outcome, for callers that follow a single delivery. */
export const readMessageTurn = (reader: PromptTurnReader, threadId: string, messageId: string) =>
  reader
    .request("thread.message-turns", { threadId, messageIds: [messageId] })
    .pipe(Effect.map((turns) => turns[0]?.outcome ?? null));

/**
 * Status of Prompts sent to any number of chats. Chats are read side by side, each with one
 * addressed metadata read of its root Thread; a reply's text is read only for a done Turn whose
 * request asks for it, once per answer. A chat this caller cannot read resolves to unknown. A
 * chat whose read fails is left out, as is a reply that could not be read, so the caller can ask
 * again.
 */
export const readPromptTurns = Effect.fn("AgentRuntimePromptTurns.read")(function* (
  reader: PromptTurnReader,
  requests: readonly PromptTurnRequest[],
  /** The chat's root Thread, or null when this caller may not read the chat. */
  rootThread: (sessionId: string) => Effect.Effect<string | null, unknown>,
) {
  const chats = new Map<string, Map<string, boolean>>();
  for (const { sessionId, messageId, reply } of requests) {
    const messages = chats.get(sessionId) ?? new Map<string, boolean>();
    messages.set(messageId, messages.get(messageId) === true || reply === true);
    chats.set(sessionId, messages);
  }
  const readChat = Effect.fnUntraced(function* (
    sessionId: string,
    messages: ReadonlyMap<string, boolean>,
  ) {
    const threadId = yield* rootThread(sessionId);
    if (!threadId)
      return [...messages.keys()].map((messageId): PromptTurnEntry => ({
        sessionId,
        messageId,
        ...UNKNOWN_PROMPT_TURN,
      }));
    const turns = yield* reader.request("thread.message-turns", {
      threadId,
      messageIds: [...messages.keys()],
    });
    const entries = turns.map(({ messageId, outcome }): PromptTurnEntry => ({
      sessionId,
      messageId,
      ...projectPromptTurn(outcome),
    }));
    // Messages steered into one Run share its answer, so each answer is read once.
    const answers = new Set(
      entries.flatMap((entry) =>
        entry.replyItemId && messages.get(entry.messageId) ? [entry.replyItemId] : [],
      ),
    );
    const replies = new Map<string, string | null>();
    yield* Effect.forEach(
      answers,
      (itemId) =>
        reader.request("thread.item.full", { threadId, itemId }).pipe(
          Effect.tap((item) => Effect.sync(() => replies.set(itemId, promptReplyText(item)))),
          Effect.ignore,
        ),
      { concurrency: 4, discard: true },
    );
    return entries.map((entry) =>
      entry.replyItemId && replies.has(entry.replyItemId)
        ? { ...entry, reply: replies.get(entry.replyItemId) ?? null }
        : entry,
    );
  });
  const entries = yield* Effect.forEach(
    chats,
    ([sessionId, messages]) => readChat(sessionId, messages).pipe(Effect.orElseSucceed(() => [])),
    { concurrency: 4 },
  );
  return entries.flat();
});
