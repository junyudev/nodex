import { createHash } from "node:crypto";
import * as Effect from "effect/Effect";
import { z } from "zod";
import { HostInvocation } from "../../host/HostInvocation";
import type {
  ExternalConversation,
  ExternalConversationItem,
  ExternalConversationReadInput,
} from "../../shared/external-history";
import { claudeAgent } from "../../shared/agents/claude";
import { withSessionUrl } from "../../shared/nodex-app-tools/reference-urls";
import { ExternalHistory } from "../external-history/ExternalHistory";
import {
  readSessionHistory,
  SessionHistoryReadError,
  type SessionHistoryInput,
  type SessionHistorySource,
  type SessionItemReference,
  type SessionSourceContent,
} from "./SessionHistoryRead";

const Position = z.strictObject({
  revision: z.string().max(64),
  position: z.number().int().nonnegative(),
});
const PAGE_ITEMS = 100;
const types = {
  user: "user_message",
  assistant: "assistant_message",
  command_execution: "command_execution",
  file_change: "file_change",
} as const;
const unavailable = (cause: unknown) =>
  new SessionHistoryReadError({ reason: "history_unavailable", cause });

/** One item in the shape `read_session` gives the same kind of item of a Nodex chat. */
function contentOf(
  threadId: string,
  item: ExternalConversationItem,
  slice: { readonly format: "text" | "json"; readonly offset: number; readonly maxChars: number },
): SessionSourceContent {
  const type = types[item.role];
  const value =
    slice.format === "text"
      ? item.text
      : JSON.stringify(
          item.role === "command_execution"
            ? { type, input: item.text }
            : item.role === "file_change"
              ? { type, changes: [{ path: item.text }] }
              : { type, text: item.text },
        );
  const text = value.slice(slice.offset, slice.offset + slice.maxChars);
  const end = slice.offset + text.length;
  return {
    reference: {
      itemId: item.itemId,
      sourceThreadId: threadId,
      runId: item.runId,
      type,
      status: "completed",
      updatedAt: item.at,
    } satisfies SessionItemReference,
    text,
    textOffset: slice.offset,
    totalChars: value.length,
    nextTextOffset: end < value.length ? end : null,
    contentVersion: createHash("sha256").update(value).digest("base64url"),
  };
}

/** Reads a conversation held outside Nodex the way `read_session` reads a chat. */
export const makeExternalChatRead = Effect.gen(function* () {
  const external = yield* ExternalHistory;
  return Effect.fn("ExternalChatRead.read")(function* (
    conversationId: string,
    request: SessionHistoryInput,
  ) {
    // They are this person's own. Nobody who reaches this Profile through a Space may read them.
    if ((yield* HostInvocation) !== null)
      return yield* unavailable(new Error("This conversation belongs to another person"));
    const read = (input: Omit<ExternalConversationReadInput, "id">) =>
      external.read({ id: conversationId, ...input }).pipe(
        Effect.mapError(unavailable),
        Effect.flatMap((page) =>
          page
            ? Effect.succeed(page)
            : Effect.fail(unavailable(new Error("This conversation is not in Nodex's index"))),
        ),
      );
    const { conversation, revision } = yield* read({ limit: 1 });
    const source: SessionHistorySource = {
      kind: "claude-code",
      page: (input) =>
        Effect.gen(function* () {
          const { cursor } = input;
          const from =
            cursor === undefined
              ? null
              : yield* Effect.try({
                  try: () => Position.parse(JSON.parse(cursor)),
                  catch: (cause) =>
                    new SessionHistoryReadError({ reason: "invalid_cursor", cause }),
                });
          const forward = input.order === "oldest_first";
          const page = yield* read({
            messagesOnly: input.view === "messages",
            limit: Math.min(PAGE_ITEMS, input.limit),
            ...(forward
              ? { from: { after: from?.position ?? 0 } }
              : from
                ? { from: { before: from.position } }
                : {}),
          });
          if (from && from.revision !== page.revision)
            return yield* new SessionHistoryReadError({
              reason: "cursor_stale",
              cause: new Error("The conversation was rewritten; read a fresh page"),
            });
          const items = (forward ? page.items : [...page.items].reverse()).map((item) => {
            const initialContent = contentOf(conversation.threadId, item, {
              format: input.view === "messages" ? "text" : "json",
              offset: 0,
              maxChars: input.maxCharsPerItem,
            });
            return {
              reference: initialContent.reference,
              after: JSON.stringify({ revision: page.revision, position: item.position }),
              initialContent,
            };
          });
          const last = items.at(-1)?.after ?? null;
          return {
            items,
            nextCursor: (forward ? page.later : page.earlier) ? last : null,
            tailCursor: last ?? cursor ?? JSON.stringify({ revision: page.revision, position: 0 }),
          };
        }),
      content: (input) =>
        Effect.gen(function* () {
          const page = yield* read({ from: { around: input.locator.itemId }, limit: 1 });
          const item = page.items.find(({ itemId }) => itemId === input.locator.itemId);
          if (item) return contentOf(conversation.threadId, item, input);
          return yield* new SessionHistoryReadError({
            reason: "item_unavailable",
            cause: new Error("Item is no longer in this conversation"),
          });
        }),
      progress: () =>
        Effect.succeed({
          latestMessage: null,
          latestTool: null,
          coverage: "complete" as const,
          nextCursor: null,
        }),
    };
    const base = yield* describe(request.sessionId, conversation);
    const { history } = yield* readSessionHistory({
      request,
      binding: createHash("sha256")
        .update(JSON.stringify([conversation.threadId, revision]))
        .digest("hex"),
      source,
      wrap: (history) => ({ ...base, history }),
    });
    return { ...base, history };
  });

  function describe(sessionId: string, conversation: ExternalConversation) {
    return Effect.map(external.catalog, ({ chats }) =>
      withSessionUrl({
        schemaVersion: 2 as const,
        sessionId,
        external: {
          agent: "claude-code" as const,
          originalRemoved: conversation.sourceRemovedAt !== null,
        },
        projectId: chats.find((chat) => chat.sessionId === sessionId)?.projectId ?? null,
        threadId: conversation.threadId,
        title: conversation.title,
        cwd: conversation.cwd,
        backend: claudeAgent.capabilities.nativeHistory,
        agent: null,
        archived: false,
        attention: {
          lane: null,
          waitingOn: null,
          working: null,
          waitingFor: null,
          unread: false,
          pinned: false,
          attentionAt: Date.parse(conversation.updatedAt),
          snoozedUntil: null,
          snoozedAt: null,
          wokeAt: null,
          settledAt: null,
        },
        status: { type: "idle", activeFlags: [] },
        execution: null,
      }),
    );
  }
});
