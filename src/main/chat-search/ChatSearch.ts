import * as Queue from "effect/Queue";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import type * as Cause from "effect/Cause";
import * as Stream from "effect/Stream";
import { z } from "zod";
import {
  CHAT_SEARCH_MAX_LIMIT,
  CHAT_SEARCH_QUERY_MAX_CHARS,
  type ChatSearchInput,
  type ChatSearchResult,
  type ChatMessageSearchResult,
} from "../../shared/chat-search";
import { AgentRuntimeApplication } from "../agent-runtime/AgentRuntimeApplication";
import { CodexApplicationEventHub } from "../codex-application/CodexApplicationEventHub";
import { DatabaseNotifierRuntime } from "../host-runtime/DatabaseNotifierRuntime";
import { AgentRuntimeSessionActivity } from "../agent-runtime/AgentRuntimeSessionActivity";
import { CoreApplicationAgent } from "../core-runtime/CoreApplicationAgent";
import { CoreModules } from "../core-runtime/CoreModules";
import { CoreRequestClass } from "../core-runtime/CoreRequestClass";
import { HostInvocation } from "../../host/HostInvocation";
import {
  CHAT_CATALOG_MAX_ENTRIES,
  MEMBER_CHAT_CATALOG_MAX_ENTRIES,
  projectChat,
  type ChatCatalogItem,
  type ChatListingItem,
  type ChatRuntimeMetadata,
} from "./ChatCatalogProjection";
import {
  ChatSearchEngine,
  type ChatMessageSearchInput,
  type ChatSearchCatalog,
} from "./ChatSearchEngine";
import * as ChatSearchWorker from "./ChatSearchWorker";
import { ExternalHistory } from "../external-history/ExternalHistory";

interface ChatCatalog {
  readonly entries: readonly ChatCatalogItem[];
  readonly complete: boolean;
  readonly prepared?: true;
}
/** One read of chats, naming those whose Agent details could not be read this time. */
interface ChatCatalogRead {
  readonly entries: readonly ChatCatalogItem[];
  /** More chats exist than a catalog holds. */
  readonly capped: boolean;
  readonly stale: readonly string[];
}
const combineCatalogs = ([active, archive]: [ChatCatalogRead, ChatCatalogRead]) => ({
  entries: [
    ...new Map(
      [...archive.entries, ...active.entries].map((chat) => [chat.sessionId, chat]),
    ).values(),
  ],
  capped: active.capped || archive.capped,
  stale: [...archive.stale, ...active.stale],
});
/**
 * A search reads every chat again at most this often, recovering a change that went unannounced;
 * every announced change is read as it happens.
 */
const CATALOG_SWEEP_INTERVAL_MS = 5 * 60_000;

export class ChatSearchError extends Data.TaggedError("ChatSearchError")<{
  readonly operation: "catalog" | "search" | "search-messages";
  readonly reason: "invalid_input" | "unavailable";
  readonly message: string;
  readonly cause?: unknown;
}> {}

export const ChatSearchInputSchema = z.strictObject({
  query: z
    .string()
    .trim()
    .refine((query) => Array.from(query).length <= CHAT_SEARCH_QUERY_MAX_CHARS),
  limit: z.number().int().min(1).max(CHAT_SEARCH_MAX_LIMIT),
  startedOnly: z.boolean().optional(),
  includeArchived: z.boolean().optional(),
  includeExternal: z.boolean().optional(),
  instant: z.boolean().optional(),
  projectId: z.string().min(1).max(256).optional(),
  preferredProjectId: z.string().min(1).max(256).optional(),
});
export const ChatMessageSearchInputSchema = ChatSearchInputSchema.omit({
  instant: true,
}).extend({ query: ChatSearchInputSchema.shape.query.refine((query) => query.length > 0) });

/** How a search treats chats that changed a moment ago. */
export interface ChatSearchOptions {
  /**
   * Take in every change announced so far before answering, as an Agent needs that acts on one
   * answer. A person's search answers from the current list and follows changes as they arrive.
   */
  readonly current?: boolean;
}

export class ChatSearch extends Context.Service<
  ChatSearch,
  {
    readonly rankSessionIds: (input: {
      readonly query: string;
      readonly archived: boolean;
      readonly lifecycle?: "open" | "settled";
      readonly projectId?: string | null;
    }) => Effect.Effect<readonly string[], ChatSearchError>;
    readonly search: (
      input: ChatSearchInput,
      options?: ChatSearchOptions,
    ) => Effect.Effect<ChatSearchResult, ChatSearchError>;
    readonly searchMessages: (
      input: ChatMessageSearchInput,
      options?: ChatSearchOptions,
    ) => Effect.Effect<ChatMessageSearchResult, ChatSearchError>;
  }
>()("nodex/main/chat-search/ChatSearch") {}

const failure = (operation: ChatSearchError["operation"], cause: unknown) =>
  new ChatSearchError({
    operation,
    reason: "unavailable",
    message: "Chat search is unavailable",
    cause,
  });
const batches = <A>(items: readonly A[], size: number): A[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size),
  );

/**
 * One search owner for a desktop's own chats and for a Space host's Members. A desktop's own
 * search ranks one warm catalog. A Member's search through the host (a `HostInvocation`) reads
 * the chats that Member may read with their authority on each request, bounded, and never shares
 * a catalog or result with anyone else. Main reads catalogs and keeps them fresh; the
 * `ChatSearchEngine` ranks them and merges Runtime history. Native host reads feed that history
 * index independently of query latency.
 */
export const make = Effect.gen(function* () {
  const core = yield* CoreModules;
  const runtime = yield* AgentRuntimeApplication;
  const ownerScope = yield* Scope.Scope;
  const notifications = yield* DatabaseNotifierRuntime;
  const events = yield* CodexApplicationEventHub;
  const activity = yield* AgentRuntimeSessionActivity;
  const engine = yield* ChatSearchEngine;
  const external = yield* ExternalHistory;
  const revision = yield* Ref.make(0);
  const refreshQueue = yield* Queue.sliding<void>(1);
  /** Chats changed since the catalog last caught up; "all" when a change named none. */
  const dirty = yield* Ref.make<ReadonlySet<string> | "all">(new Set());
  const markDirty = (sessionIds: readonly string[] | "all") =>
    Ref.update(dirty, (current) =>
      current === "all" || sessionIds === "all" ? "all" : new Set([...current, ...sessionIds]),
    ).pipe(
      Effect.andThen(Ref.update(revision, (value) => value + 1)),
      Effect.andThen(Queue.offer(refreshQueue, undefined)),
      Effect.asVoid,
    );
  // Subscribe directly so changes cannot race the first catalog query. Each change names the chats
  // it touched, so keeping the catalog current reads only those, never every chat again.
  for (const changes of [
    notifications.projectSessionInvalidations.pipe(
      Stream.map((event): readonly string[] | "all" =>
        event?.detailInvalidation?.kind === "sessions"
          ? event.detailInvalidation.sessionIds
          : "all",
      ),
    ),
    events.events.pipe(
      Stream.filter(
        (event) => event.kind === "hostMessage" && event.value.type === "sidebarSyncUpdated",
      ),
      Stream.map(() => "all" as const),
    ),
    activity.activityChanges.pipe(
      Stream.map((change): readonly string[] | "all" =>
        change.type === "upsert"
          ? [change.activity.sessionId]
          : change.type === "remove"
            ? [change.sessionId]
            : "all",
      ),
    ),
  ])
    yield* changes.pipe(
      Stream.runForEach(markDirty),
      Effect.forkScoped({ startImmediately: true }),
    );

  const placement = Effect.fn("ChatSearch.placement")(function* (
    after: string | null,
    archived: boolean,
    lifecycle?: "open" | "settled",
  ) {
    const response = yield* core.workspace.read({
      kind: "session_window",
      archived,
      lifecycle,
      exclude_drafts: lifecycle ? true : undefined,
      order: "conversation",
      window: { first: 100, after },
    });
    if (response.value.kind !== "session_window")
      return yield* Effect.fail(new Error("Core returned a non-Session window"));
    return response.value.sessions;
  });

  const metadataFor = Effect.fn("ChatSearch.metadataFor")(function* (
    items: readonly ChatListingItem[],
  ) {
    const byRuntime = new Map<string, string[]>();
    for (const item of items) {
      const ref = item.task.session.execution_ref;
      if (!ref) continue;
      const ids = byRuntime.get(ref.runtime_id);
      if (ids) ids.push(ref.thread_id);
      else byRuntime.set(ref.runtime_id, [ref.thread_id]);
    }
    const details = yield* Effect.forEach(
      [...byRuntime],
      ([runtimeId, ids]) =>
        Effect.forEach(
          batches([...new Set(ids)], 100),
          (threadIds) =>
            runtime.sessionMetadata({ runtimeId, threadIds }).pipe(
              Effect.timeout("2 seconds"),
              Effect.option,
              Effect.map((page) => ({
                keys: threadIds.map((threadId) => `${runtimeId}\0${threadId}`),
                page: Option.map(page, (items) =>
                  items.map((item) => [`${runtimeId}\0${item.threadId}`, item] as const),
                ),
              })),
            ),
          { concurrency: 4 },
        ),
      { concurrency: 4 },
    );
    return new Map<string, ChatRuntimeMetadata | null>(
      details.flat().flatMap(({ keys, page }): (readonly [string, ChatRuntimeMetadata | null])[] =>
        // A batch that did not answer leaves its chats' details unknown, not absent.
        Option.isSome(page) ? [...page.value] : keys.map((key) => [key, null] as const),
      ),
    );
  });
  /** Chats with their Agent details; `stale` names those whose details could not be read. */
  const project = Effect.fn("ChatSearch.project")(function* (
    items: readonly ChatListingItem[],
    archived: boolean,
  ) {
    const details = yield* metadataFor(items);
    const entries: ChatCatalogItem[] = [];
    const stale: string[] = [];
    for (const item of items) {
      const ref = item.task.session.execution_ref;
      const detail = ref ? details.get(`${ref.runtime_id}\0${ref.thread_id}`) : undefined;
      if (detail === null) stale.push(item.task.session.id);
      const chat = projectChat(item, detail ?? undefined, archived);
      if (chat) entries.push(chat);
    }
    return { entries, stale };
  });

  const readCatalog = Effect.fn("ChatSearch.catalog")(
    function* (
      archived: boolean,
      maxEntries: number = CHAT_CATALOG_MAX_ENTRIES,
      lifecycle?: "open" | "settled",
    ) {
      const entries = new Map<string, ChatCatalogItem>();
      let after: string | null = null;
      const cursors = new Set<string>();
      let pending: ChatListingItem[] = [];
      const stale: string[] = [];
      do {
        const page: Effect.Success<ReturnType<typeof placement>> = yield* placement(
          after,
          archived,
          lifecycle,
        );
        pending.push(...page.items);
        after = page.next_cursor ?? null;
        if (after && cursors.has(after))
          return yield* Effect.fail(new Error("Session cursor did not advance"));
        if (after) cursors.add(after);
        // Collect a bounded window of placements before looking up execution metadata.
        // Native-heavy catalogs can otherwise issue an RPC for a few Runtime chats on each page.
        if (after !== null && pending.length < 400) continue;
        const read = yield* project(pending, archived);
        stale.push(...read.stale);
        for (const chat of read.entries) entries.set(chat.sessionId, chat);
        pending = [];
        if (entries.size > maxEntries)
          return {
            entries: [...entries.values()]
              .sort((a, b) => b.recencyAt - a.recencyAt)
              .slice(0, maxEntries),
            capped: true,
            stale,
          } satisfies ChatCatalogRead;
      } while (after !== null);
      return {
        entries: [...entries.values()].sort((a, b) => b.recencyAt - a.recencyAt),
        capped: false,
        stale,
      } satisfies ChatCatalogRead;
    },
    Effect.mapError((cause) => failure("catalog", cause)),
    Effect.provideService(CoreApplicationAgent, null),
  );

  /**
   * Reads exactly these chats in both archive states; a chat in neither is gone from the list.
   * `stale` names chats whose Agent details could not be read.
   */
  const readChats = Effect.fn("ChatSearch.readChats")(
    function* (sessionIds: readonly string[]) {
      const changed = new Map<string, ChatCatalogItem>();
      const stale = new Set<string>();
      for (const archived of [false, true])
        for (const ids of batches(sessionIds, 100)) {
          const response = yield* core.workspace.read({
            kind: "session_window",
            archived,
            order: "conversation",
            session_ids: ids,
            window: { first: ids.length, after: null },
          });
          if (response.value.kind !== "session_window")
            return yield* Effect.fail(new Error("Core returned a non-Session window"));
          const read = yield* project(response.value.sessions.items, archived);
          for (const id of read.stale) stale.add(id);
          for (const chat of read.entries) changed.set(chat.sessionId, chat);
        }
      return { changed, stale };
    },
    Effect.provideService(CoreApplicationAgent, null),
  );

  interface WarmCatalog {
    readonly catalog: ChatCatalog;
    readonly byId: ReadonlyMap<string, ChatCatalogItem>;
    /** When every chat was last read. */
    readonly fullAt: number;
    readonly capped: boolean;
    /** Chats whose Agent details are from an earlier read, or were never read. */
    readonly stale: ReadonlySet<string>;
    /** Stale chats whose entry has no Agent details at all, only what Core knows. */
    readonly bare: ReadonlySet<string>;
  }
  const warm = yield* Ref.make<WarmCatalog | null>(null);
  /** When a search last asked for every chat to be read again. */
  const sweepAskedAt = yield* Ref.make(0);
  /** A search's catch-up is waiting for the catalog, so further searches start no other. */
  const catchUpWaiting = yield* Ref.make(false);
  const catalogGeneration = yield* Ref.make(0);
  const catalogLock = yield* Semaphore.make(1);
  /** The ranking engine diffs what it receives, so only changed chats are indexed again. */
  const publish = (own: readonly ChatCatalogItem[]) =>
    Effect.flatMap(external.catalog, ({ chats }) =>
      engine
        .publish(chats.length ? [...own, ...chats].sort((a, b) => b.recencyAt - a.recencyAt) : own)
        .pipe(Effect.andThen(Ref.update(catalogGeneration, (generation) => generation + 1))),
    );
  const install = (
    byId: ReadonlyMap<string, ChatCatalogItem>,
    capped: boolean,
    stale: ReadonlySet<string>,
    bare: ReadonlySet<string>,
    fullAt: number,
  ) =>
    Effect.gen(function* () {
      const sorted = [...byId.values()].sort((a, b) => b.recencyAt - a.recencyAt);
      yield* publish(sorted);
      const catalog: ChatCatalog = {
        entries: sorted,
        complete: !capped && stale.size === 0,
        prepared: true,
      };
      yield* Ref.set(warm, { catalog, byId, fullAt, capped, stale, bare });
      // The next catch-up reads them again, whatever starts it.
      if (stale.size)
        yield* Ref.update(dirty, (current) =>
          current === "all" ? "all" : new Set([...current, ...stale]),
        );
      return catalog;
    });
  /**
   * A chat whose Agent details could not be read keeps the entry last read with them until they
   * can be read again; a chat without such an entry joins with what Core knows, and is returned.
   */
  const keepKnown = (
    byId: Map<string, ChatCatalogItem>,
    stale: Iterable<string>,
    previous: WarmCatalog | null,
  ) => {
    const bare = new Set<string>();
    for (const id of stale) {
      if (!byId.has(id)) continue;
      const known = previous?.bare.has(id) ? undefined : previous?.byId.get(id);
      if (known) byId.set(id, known);
      else bare.add(id);
    }
    return bare;
  };
  /** One writer at a time: a whole read or the chats that changed since the catalog caught up. */
  const catchUp = catalogLock
    .withPermits(1)(
      Effect.gen(function* () {
        yield* Ref.set(catchUpWaiting, false);
        const pending = yield* Ref.getAndSet(dirty, new Set());
        const previous = yield* Ref.get(warm);
        const restore = Effect.catchCause((cause: Cause.Cause<unknown>) =>
          Ref.update(dirty, (current) =>
            current === "all" || pending === "all" ? "all" : new Set([...current, ...pending]),
          ).pipe(Effect.andThen(Effect.failCause(cause))),
        );
        if (previous === null || pending === "all") {
          const read = yield* Effect.all([readCatalog(false), readCatalog(true)], {
            concurrency: 2,
          }).pipe(Effect.map(combineCatalogs), restore);
          const now = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
          const byId = new Map(read.entries.map((chat) => [chat.sessionId, chat]));
          const bare = keepKnown(byId, read.stale, previous);
          return yield* install(byId, read.capped, new Set(read.stale), bare, now);
        }
        if (pending.size === 0) return previous.catalog;
        const ids = [...pending];
        const read = yield* readChats(ids).pipe(restore);
        const byId = new Map(previous.byId);
        for (const id of ids) if (!read.changed.has(id)) byId.delete(id);
        for (const [id, chat] of read.changed) byId.set(id, chat);
        // A catalog that outgrows its bound is read whole again so it keeps the most recent chats.
        if (byId.size > CHAT_CATALOG_MAX_ENTRIES) {
          yield* Ref.set(dirty, "all");
          yield* Queue.offer(refreshQueue, undefined);
          return previous.catalog;
        }
        const kept = (ids: ReadonlySet<string>) =>
          new Set([...ids].filter((id) => !pending.has(id) && byId.has(id)));
        const stale = kept(previous.stale);
        for (const id of read.stale) stale.add(id);
        const bare = kept(previous.bare);
        for (const id of keepKnown(byId, read.stale, previous)) bare.add(id);
        return yield* install(byId, previous.capped, stale, bare, previous.fullAt);
      }),
    )
    .pipe(
      Effect.mapError((cause) => failure("catalog", cause)),
      // Keeping the catalog current is Nodex's own work, even when a search prompts it.
      Effect.provideService(CoreRequestClass, "background"),
    );

  /**
   * The desktop's own warm catalog: current chats now, with any changes applied behind it. A
   * search also asks for every chat to be read again once the last whole read is old enough.
   */
  const sharedCatalog = Effect.gen(function* () {
    const previous = yield* Ref.get(warm);
    if (previous === null) return yield* catchUp;
    const now = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
    if (
      now - Math.max(previous.fullAt, yield* Ref.get(sweepAskedAt)) >=
      CATALOG_SWEEP_INTERVAL_MS
    ) {
      yield* Ref.set(sweepAskedAt, now);
      yield* Ref.set(dirty, "all");
    }
    const pending = yield* Ref.get(dirty);
    if ((pending === "all" || pending.size > 0) && !(yield* Ref.getAndSet(catchUpWaiting, true)))
      yield* catchUp.pipe(Effect.ignore, Effect.forkIn(ownerScope, { startImmediately: true }));
    return previous.catalog;
  });

  /**
   * Whether every change announced so far is in the warm catalog. Only a busy computer needs
   * longer than a second for them; they then arrive behind the answer, which is incomplete.
   */
  const takeInChanges = catchUp.pipe(
    // The wait may end early, the catch-up may not: it would lose the changes it took on.
    Effect.forkIn(ownerScope, { startImmediately: true }),
    Effect.flatMap(Fiber.join),
    Effect.timeoutOption("1 second"),
    Effect.match({ onFailure: () => false, onSuccess: Option.isSome }),
  );

  yield* sharedCatalog.pipe(
    Effect.retry(Schedule.max([Schedule.spaced("1 second"), Schedule.recurs(3)])),
    Effect.ignore,
    Effect.forkScoped({ startImmediately: true }),
  );
  // Changes arrive in bursts while Agents work; one catch-up covers each burst.
  yield* Stream.fromQueue(refreshQueue).pipe(
    Stream.debounce("250 millis"),
    Stream.runForEach(() => catchUp.pipe(Effect.ignore)),
    Effect.forkScoped({ startImmediately: true }),
  );

  yield* external.changes.pipe(
    Stream.runForEach(() =>
      Ref.get(warm).pipe(
        Effect.flatMap((current) => (current ? publish(current.catalog.entries) : Effect.void)),
        catalogLock.withPermits(1),
      ),
    ),
    Effect.forkScoped({ startImmediately: true }),
  );

  /** The Member a host call carries, whose own reads are never shared; null for this desktop. */
  const member = Effect.map(HostInvocation, (invocation) => invocation !== null);
  const catalog = Effect.flatMap(member, (forMember) =>
    forMember
      ? Effect.all(
          [
            readCatalog(false, MEMBER_CHAT_CATALOG_MAX_ENTRIES),
            readCatalog(true, MEMBER_CHAT_CATALOG_MAX_ENTRIES),
          ],
          { concurrency: 2 },
        ).pipe(
          Effect.map(combineCatalogs),
          Effect.map((read): ChatCatalog => ({
            entries: read.entries,
            complete: !read.capped && read.stale.length === 0,
          })),
        )
      : sharedCatalog,
  );

  /** The desktop's warm catalog, or the chats this Member may read; ranked by the engine. */
  const admittedCatalog = (waitForCatalog = true) =>
    Effect.gen(function* () {
      if (yield* member) {
        const admitted = yield* catalog;
        return { admitted, source: inline(admitted) };
      }
      const admitted: ChatCatalog = waitForCatalog
        ? yield* sharedCatalog
        : ((yield* Ref.get(warm))?.catalog ?? { entries: [], complete: false });
      return { admitted, source: { kind: "shared" } as const };
    });
  const inline = (admitted: Pick<ChatCatalog, "entries">): ChatSearchCatalog => ({
    kind: "inline",
    entries: admitted.entries,
  });

  const messageMatches = (input: ChatMessageSearchInput) =>
    Effect.gen(function* () {
      const { admitted, source } = yield* admittedCatalog();
      const now = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
      const ranked = yield* engine
        .searchMessages({ catalog: source, input, now })
        .pipe(Effect.mapError((cause) => failure("search-messages", cause)));
      const covered =
        !input.includeExternal || source.kind === "inline" || (yield* external.catalog).covered;
      return {
        ...ranked,
        sources: covered
          ? ranked.sources
          : [
              ...ranked.sources.filter(({ source }) => source !== "external"),
              { source: "external", state: "partial" },
            ],
        catalogComplete: admitted.complete,
      } satisfies ChatMessageSearchResult;
    });
  const cache = yield* Cache.makeWith(
    (key: string) => messageMatches((JSON.parse(key) as { input: ChatMessageSearchInput }).input),
    {
      capacity: 100,
      timeToLive: (exit) =>
        exit._tag === "Success" &&
        exit.value.catalogComplete &&
        exit.value.sources.every(({ state }) => state === "complete")
          ? "30 seconds"
          : 0,
    },
  );
  const search = Effect.fn("ChatSearch.search")(function* (
    input: ChatSearchInput,
    options?: ChatSearchOptions,
  ) {
    const parsed = yield* Effect.try({
      try: () => ChatSearchInputSchema.parse(input),
      catch: (cause) =>
        new ChatSearchError({
          operation: "search",
          reason: "invalid_input",
          message: "Invalid chat search",
          cause,
        }),
    });
    const current = !options?.current || (yield* member) || (yield* takeInChanges);
    const { admitted, source } = yield* admittedCatalog(!parsed.instant);
    if (parsed.includeExternal) yield* external.noticeSearch;
    if (parsed.instant && source.kind === "shared" && !admitted.prepared)
      return { matches: [], complete: false, loading: true } satisfies ChatSearchResult;
    const now = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
    const ranked = yield* engine
      .search({ catalog: source, input: parsed, now })
      .pipe(Effect.mapError((cause) => failure("search", cause)));
    return { ...ranked, complete: admitted.complete && current } satisfies ChatSearchResult;
  });
  const searchMessages = Effect.fn("ChatSearch.searchMessages")(function* (
    input: ChatMessageSearchInput,
    options?: ChatSearchOptions,
  ) {
    const parsed = yield* Effect.try({
      try: () => ChatMessageSearchInputSchema.parse(input),
      catch: (cause) =>
        new ChatSearchError({
          operation: "search-messages",
          reason: "invalid_input",
          message: "Invalid chat message search",
          cause,
        }),
    });
    const normalized = {
      ...parsed,
      query: parsed.query,
    };
    if (yield* member) return yield* messageMatches(normalized);
    const current = !options?.current || (yield* takeInChanges);
    const currentRevision = yield* Ref.get(revision);
    yield* sharedCatalog;
    const generation = yield* Ref.get(catalogGeneration);
    const result = yield* Cache.get(
      cache,
      JSON.stringify({ input: normalized, revision: currentRevision, generation }),
    );
    return current ? result : { ...result, catalogComplete: false };
  });
  const rankSessionIds: ChatSearch["Service"]["rankSessionIds"] = (input) =>
    Effect.gen(function* () {
      // Narrow the reader’s catalog before ranking and cutting search pages.
      const { lifecycle, ...request } = input;
      const { source } =
        input.archived || lifecycle
          ? {
              source: inline(
                yield* readCatalog(
                  input.archived,
                  (yield* member) ? MEMBER_CHAT_CATALOG_MAX_ENTRIES : undefined,
                  lifecycle,
                ),
              ),
            }
          : yield* admittedCatalog();
      const now = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
      return yield* engine
        .rankSessionIds({ catalog: source, ...request, now })
        .pipe(Effect.mapError((cause) => failure("search", cause)));
    });
  return ChatSearch.of({ search, searchMessages, rankSessionIds });
});

/** The desktop and a Space host rank in one shared worker at `workerPath`. */
export const live = (options: ChatSearchWorker.ChatSearchWorkerOptions) =>
  Layer.effect(ChatSearch, make).pipe(Layer.provide(ChatSearchWorker.live(options)));
