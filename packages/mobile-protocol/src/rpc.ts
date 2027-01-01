import { z } from "zod";
import {
  AgentCatalogSchema,
  AgentChoiceSchema,
  ChatActivitySchema,
  ChatItemSchema,
  ChatListSchema,
  ChatPatchOpSchema,
  ChatResponseSchema,
  ChatShelfSchema,
  ChatSnapshotSchema,
  FileRefSchema,
  HelloSchema,
  InboxDecisionSchema,
  InboxEntrySchema,
  InboxScopeSchema,
  InboxWindowSchema,
  ProjectListSchema,
  RpcErrorSchema,
} from "./models";
import { PushRegistrationSchema } from "./push";
import { UsageAccountSchema } from "./usage";

/** Increment on any change an older peer cannot ignore. A mismatch asks the person to update. */
export const MOBILE_PROTOCOL_REVISION = 7;
/** Core and native adapters reject a complete frame above this bound. */
export const MOBILE_MAX_MESSAGE_BYTES = 1024 * 1024;

/** Most bytes one upload chunk or file read carries before base64. */
export const MOBILE_FILE_CHUNK_BYTES = 128 * 1024;
/** A complete phone photo batch fits inside a fresh Device wire-byte budget after base64 expansion. */
export const MOBILE_UPLOAD_MAX_BYTES = 16 * 1024 * 1024;

const cursor = z.string().nullable().optional();
const empty = z.looseObject({});

const define = <Params extends z.ZodType, Result extends z.ZodType>(
  params: Params,
  result: Result,
) => ({ params, result });

/**
 * Every request a phone can make. Identities in mutation params are chosen by the phone before its
 * first attempt, and retried unchanged, so an uncertain delivery can be repeated safely.
 */
export const mobileMethods = {
  /**
   * Where this Device receives notifications from this Space, replacing what it last said. Sent
   * again on each connection, since the system can change a phone's address at any time.
   */
  "push.register": define(PushRegistrationSchema, empty),
  /** This Device no longer wants notifications from this Space. */
  "push.unregister": define(empty, empty),

  "projects.list": define(empty, ProjectListSchema),
  "agents.catalog": define(empty, AgentCatalogSchema),

  "inbox.window": define(
    z.looseObject({
      scope: InboxScopeSchema,
      /** `follow_ups` holds what Agents noticed while they did other work, batch by batch. */
      filter: z.enum(["inbox", "follow_ups", "processed", "snoozed"]),
      after: cursor,
      first: z.number().int().min(1).max(100).optional(),
    }),
    InboxWindowSchema,
  ),
  /** The whole message, for one the stream shows truncated. */
  "inbox.message": define(z.looseObject({ entryId: z.string() }), InboxEntrySchema),
  /** Of these Pages, the ones whose Turn is still yours. */
  "inbox.turns": define(
    z.looseObject({ pageIds: z.array(z.string()).max(100) }),
    z.looseObject({ pageIds: z.array(z.string()) }),
  ),
  "inbox.capture": define(
    z.looseObject({
      operationId: z.string(),
      pageId: z.string(),
      documentId: z.string(),
      /** When the person sent it, which may be well before an offline capture reaches the Host. */
      issuedAt: z.number(),
      scope: InboxScopeSchema,
      text: z.string(),
      /** Refs returned by `files.upload.commit`. */
      fileRefs: z.array(z.string()),
    }),
    z.looseObject({ pageId: z.string() }),
  ),
  /** Rewrites a waiting message; refused with `conflict` when it changed since it was read. */
  "inbox.edit": define(
    z.looseObject({
      operationId: z.string(),
      entryId: z.string(),
      /** The `basis` and `body` the edit started from. */
      basis: z.string(),
      originalBody: z.string(),
      text: z.string(),
      /** The message's own images it keeps, and refs returned by `files.upload.commit`. */
      fileRefs: z.array(z.string()),
    }),
    empty,
  ),
  "inbox.decide": define(
    z.looseObject({
      operationId: z.string(),
      entryId: z.string(),
      decision: InboxDecisionSchema,
    }),
    z.looseObject({
      /** Pass to `inbox.undo` while the phone still offers it. */
      undoToken: z.string().nullable(),
      /** The chat a decision started or sent to. */
      sessionId: z.string().nullable(),
    }),
  ),
  "inbox.undo": define(
    z.looseObject({ operationId: z.string(), undoToken: z.string() }),
    z.looseObject({}),
  ),

  "chats.list": define(
    z.looseObject({
      query: z.string().optional(),
      projectId: z.string().nullable().optional(),
      /** Omitted for clients that list every unarchived conversation together. */
      shelf: ChatShelfSchema.optional(),
      after: cursor,
      first: z.number().int().min(1).max(100).optional(),
    }),
    ChatListSchema,
  ),
  /** Of these chats, the ones the chat list still shows as unread. */
  "chats.unread": define(
    z.looseObject({ sessionIds: z.array(z.string()).max(100) }),
    z.looseObject({ sessionIds: z.array(z.string()) }),
  ),
  "chats.start": define(
    z.looseObject({
      /** Chosen once; the same identities replay the same chat. */
      sessionId: z.string(),
      launchId: z.string(),
      messageId: z.string(),
      projectId: z.string().nullable(),
      text: z.string(),
      fileRefs: z.array(z.string()),
      /** Null runs on the catalog's default. */
      agent: AgentChoiceSchema.nullable(),
      location: z.enum(["local", "worktree"]),
    }),
    z.looseObject({ sessionId: z.string() }),
  ),
  /** Reads the chat and begins `chat.patch` events for it, until `chat.close` or disconnect. */
  "chat.open": define(z.looseObject({ sessionId: z.string() }), ChatSnapshotSchema),
  "chat.close": define(z.looseObject({ sessionId: z.string() }), z.looseObject({})),
  "chat.history": define(
    z.looseObject({ sessionId: z.string(), cursor: z.string() }),
    z.looseObject({ items: z.array(ChatItemSchema), historyCursor: z.string().nullable() }),
  ),
  /** One item whole, for one a window or patch shows truncated. */
  "chat.item": define(z.looseObject({ sessionId: z.string(), itemId: z.string() }), ChatItemSchema),
  "chat.send": define(
    z.looseObject({
      sessionId: z.string(),
      messageId: z.string(),
      text: z.string(),
      fileRefs: z.array(z.string()),
      /** While a Run is active: wait behind it, or redirect it now. */
      delivery: z.enum(["queue", "steer"]),
      /**
       * The effort alone the chat reasons at from this message on, one its model offers. Absent or
       * null keeps the chat's own.
       */
      reasoningEffort: z.string().nullable().optional(),
      /**
       * The model the chat moves to from this message on, with its effort, as `ChatState.agentSwitch`
       * allows. It is sent only to change the model, so a message that keeps it follows one chosen
       * on a desktop meanwhile.
       */
      agent: AgentChoiceSchema.nullable().optional(),
    }),
    z.looseObject({}),
  ),
  "chat.stop": define(
    z.looseObject({ sessionId: z.string(), runId: z.string() }),
    z.looseObject({}),
  ),
  "chat.respond": define(
    z.looseObject({
      sessionId: z.string(),
      requestId: z.string(),
      runId: z.string().nullable(),
      /** One accepted answer; retries reuse it. */
      submissionId: z.string(),
      response: ChatResponseSchema,
    }),
    z.looseObject({}),
  ),
  "chat.markRead": define(z.looseObject({ sessionId: z.string() }), z.looseObject({})),
  "chat.setSettled": define(
    z.looseObject({
      operationId: z.string(),
      sessionId: z.string().min(1),
      settled: z.boolean(),
      /** Reopening as Undo can restore the unread mark the settlement cleared. */
      restoreUnread: z.boolean().optional(),
    }),
    z.looseObject({}),
  ),
  "chat.snooze": define(
    z.looseObject({
      operationId: z.string(),
      sessionId: z.string().min(1),
      until: z.iso.datetime({ offset: true }).nullable(),
    }),
    z.looseObject({}),
  ),
  "chat.setArchived": define(
    z.looseObject({ sessionId: z.string(), archived: z.boolean() }),
    z.looseObject({}),
  ),

  "files.read": define(
    z.looseObject({
      ref: z.string(),
      offset: z.number().int().min(0),
      length: z.number().int().min(1).max(MOBILE_FILE_CHUNK_BYTES),
      /**
       * The `version` of the chunk before this one, so one download never splices two versions. A
       * file that has changed since fails with `conflict`, and the phone starts over from zero.
       */
      version: z.string().nullable().optional(),
    }),
    z.looseObject({
      base64: z.string(),
      totalBytes: z.number().int(),
      mimeType: z.string().nullable(),
      name: z.string().nullable(),
      version: z.string().nullable(),
    }),
  ),
  "files.upload.begin": define(
    z.looseObject({
      name: z.string(),
      mimeType: z.string(),
      size: z.number().int().min(1).max(MOBILE_UPLOAD_MAX_BYTES),
    }),
    z.looseObject({ uploadId: z.string() }),
  ),
  "files.upload.chunk": define(
    z.looseObject({ uploadId: z.string(), offset: z.number().int().min(0), base64: z.string() }),
    z.looseObject({}),
  ),
  "files.upload.commit": define(z.looseObject({ uploadId: z.string() }), FileRefSchema),
} as const;

export type MobileMethod = keyof typeof mobileMethods;
export type MobileParams<Method extends MobileMethod> = z.input<
  (typeof mobileMethods)[Method]["params"]
>;
export type MobileResult<Method extends MobileMethod> = z.output<
  (typeof mobileMethods)[Method]["result"]
>;

/** Everything a Host pushes without being asked. */
export const mobileEvents = {
  /**
   * What a phone's lists show may have changed; re-read them. Coalesced, carries no data, and sent
   * only while a channel is open, so a phone also re-reads when it reconnects.
   */
  changed: z.looseObject({
    topics: z.array(z.enum(["inbox", "chats", "projects", "agents"])),
  }),
  /** A chat's live status, for list rows. A chat that went idle is sent once with status `idle`. */
  "chat.activity": ChatActivitySchema,
  /** Changes to a chat this phone has open. */
  "chat.patch": z.looseObject({
    sessionId: z.string(),
    /** See `ChatSnapshot.revision`. */
    revision: z.number().int(),
    ops: z.array(ChatPatchOpSchema),
  }),
  /** The Host lost track of what the phone holds; replace everything for this chat. */
  "chat.snapshot": ChatSnapshotSchema,
  /**
   * Every account's usage as this Member's own computer last read it, replacing what the phone
   * holds. It is sent on connecting and whenever that computer reads again; there is no request for
   * it, so a phone never adds a read of its own to a provider. A phone from before it ignores it.
   */
  usage: z.looseObject({ accounts: z.array(UsageAccountSchema) }),
} as const;

export type MobileEvent = keyof typeof mobileEvents;
export type MobileEventData<Event extends MobileEvent> = z.output<(typeof mobileEvents)[Event]>;

/** Bounded messages inside the authenticated pinned-TLS channel. */
export const MobileEnvelopeSchema = z.discriminatedUnion("t", [
  z.looseObject({ t: z.literal("hello"), d: HelloSchema }),
  z.looseObject({
    t: z.literal("req"),
    id: z.number().int(),
    m: z.string(),
    p: z.unknown(),
  }),
  z.discriminatedUnion("ok", [
    z.looseObject({
      t: z.literal("res"),
      id: z.number().int(),
      ok: z.literal(true),
      r: z.unknown(),
    }),
    z.looseObject({
      t: z.literal("res"),
      id: z.number().int(),
      ok: z.literal(false),
      e: RpcErrorSchema,
    }),
  ]),
  z.looseObject({ t: z.literal("evt"), k: z.string(), d: z.unknown() }),
  z.looseObject({ t: z.literal("ping") }),
  z.looseObject({ t: z.literal("pong") }),
]);
export type MobileEnvelope = z.infer<typeof MobileEnvelopeSchema>;
