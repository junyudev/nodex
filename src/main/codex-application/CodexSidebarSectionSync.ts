import type {
  ClientRequestParamsByMethod,
  ClientRequestResponsesByMethod,
} from "@nodex/effect-codex-app-server/rpc";
import * as Arr from "effect/Array";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as RcMap from "effect/RcMap";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { createUuidV7 } from "../../shared/uuid-v7";
import { CoreModuleResponseError } from "../core-client/core-client";
import type {
  ProjectWorkspaceIntent,
  ProjectWorkspaceRead,
  ProjectWorkspaceReadSnapshot,
} from "../core-client/types";
import { CoreModules } from "../core-runtime/CoreModules";
import { createOperationId } from "../core-runtime/operation-identity";
import { CodexGateway } from "../codex-runtime/CodexGateway";
import { codexRuntimeError, CodexRuntimeError } from "../codex-runtime/CodexRuntimeError";
import { ExecutionHostRuntime } from "./ExecutionHostRuntime";
import { CodexThreadCatalog } from "./CodexThreadCatalog";
import { CodexThreadDirectory } from "./CodexThreadDirectory";

export const CODEX_PINNED_THREAD_SECTION_ID = "01984de2-8f74-7c91-a3b2-5c5e937cf318";

type CoreSection = Extract<
  ProjectWorkspaceReadSnapshot["value"],
  { readonly kind: "sidebar_section_window" }
>["sections"]["items"][number];
type CoreSectionItem = Extract<
  ProjectWorkspaceReadSnapshot["value"],
  { readonly kind: "sidebar_section_item_window" }
>["items"]["items"][number]["value"];
type CoreTask = Extract<CoreSectionItem, { readonly kind: "session" }>["task"];
type CoreHostLink = Extract<
  ProjectWorkspaceReadSnapshot["value"],
  { readonly kind: "sidebar_section_host_link_window" }
>["links"]["items"][number];
type RemoteSection = ClientRequestResponsesByMethod["threadSection/list"]["data"][number];

type SyncReason =
  | "startup"
  | "periodic"
  | "connection-ready"
  | "local-mutation"
  | "agent-mutation"
  | "manual";

export interface CodexSidebarSectionHostSyncResult {
  readonly hostId: string;
  /** Null while the host is not running: there is nothing to compare, and its return asks again. */
  readonly generation: number | null;
  readonly capability: "supported" | "unsupported" | "unavailable";
  readonly importedSections: number;
  readonly projectedThreads: number;
}

export class CodexSidebarSectionSyncError extends Data.TaggedError("CodexSidebarSectionSyncError")<{
  readonly operation: string;
  readonly hostId: string | null;
  readonly retryable: boolean;
  readonly cause: unknown;
}> {}

export class CodexSidebarSectionSync extends Context.Service<
  CodexSidebarSectionSync,
  {
    /** Enqueues a coalescible reconciliation signal; local commands never await remote RPCs. */
    readonly request: (reason: SyncReason) => Effect.Effect<void>;
    readonly syncHost: (
      hostId: string,
    ) => Effect.Effect<CodexSidebarSectionHostSyncResult, CodexSidebarSectionSyncError>;
    readonly syncAll: (
      reason?: SyncReason,
    ) => Effect.Effect<readonly CodexSidebarSectionHostSyncResult[]>;
  }
>()("nodex/main/codex-application/CodexSidebarSectionSync") {}

const syncError = (
  operation: string,
  hostId: string | null,
  cause: unknown,
): CodexSidebarSectionSyncError =>
  cause instanceof CodexSidebarSectionSyncError
    ? cause
    : new CodexSidebarSectionSyncError({
        operation,
        hostId,
        retryable: cause instanceof CodexRuntimeError ? cause.retryable : true,
        cause,
      });

const isUnsupportedSectionCapability = (cause: unknown): boolean =>
  cause instanceof CodexRuntimeError &&
  cause.method === "threadSection/list" &&
  cause.reason === "request" &&
  !cause.retryable;

const findCoreModuleResponseError = (
  cause: unknown,
  seen: ReadonlySet<unknown> = new Set(),
): CoreModuleResponseError | null => {
  if (cause instanceof CoreModuleResponseError) return cause;
  if (cause === null || typeof cause !== "object" || seen.has(cause) || !("cause" in cause)) {
    return null;
  }
  return findCoreModuleResponseError(cause.cause, new Set([...seen, cause]));
};

/** A stale Core snapshot invalidates the whole reconciliation plan, so rebuild it from scratch. */
const isCoreReconciliationInvalidation = (cause: unknown): boolean => {
  const error = findCoreModuleResponseError(cause);
  return error?.coreError.code === "revision_conflict" || error?.coreError.code === "not_found";
};

const normalizedRemoteName = (name: string): string => {
  const normalized = name.trim().slice(0, 120);
  return normalized || "Imported section";
};

const hostLink = (input: {
  readonly sectionId: string;
  readonly hostId: string;
  readonly remoteSectionId: string | null;
  readonly syncState: CoreHostLink["sync_state"];
  readonly generation: number;
  readonly lastError?: string | null;
  /** The local change this pass read; only `ready` is judged by it. */
  readonly localRevision?: number;
}): CoreHostLink => ({
  section_id: input.sectionId,
  host_id: input.hostId,
  remote_section_id: input.remoteSectionId,
  sync_state: input.syncState,
  observed_generation: input.generation,
  last_error: input.lastError ?? null,
  updated_at: new Date().toISOString(),
  local_revision: input.localRevision ?? 0,
});

const retrySchedule = Schedule.max([Schedule.exponential("250 millis"), Schedule.recurs(3)]).pipe(
  Schedule.jittered,
);
const CORE_RECONCILIATION_RESTART_LIMIT = 3;

/** A lane that this host keeps a copy of: the pins, or a custom Section. */
interface HostedTask {
  readonly threadId: string;
  readonly sessionId: string;
  readonly pinned: boolean;
  /** The lane that shows the chat here, whether it was placed itself or follows its Project. */
  readonly sectionId: string | null;
  readonly placedDirectly: boolean;
}

interface LocalProjection {
  /** Only chats that a lane shows. Any other chat is, by its absence, in no lane. */
  readonly tasks: ReadonlyMap<string, HostedTask>;
  readonly orderedThreadsBySection: ReadonlyMap<string, readonly string[]>;
}

type LaneItem =
  | { readonly kind: "session"; readonly task: CoreTask }
  | { readonly kind: "project"; readonly projectId: string };

interface Page<Item> {
  readonly items: readonly Item[];
  readonly next: string | null | undefined;
}

/**
 * Reads a cursor list to its end. How long it is belongs to the person's data, so no page count is
 * a failure; only a cursor that repeats is, because following it would never end.
 */
const readAllPages = Effect.fnUntraced(function* <Item, E, R>(
  readPage: (cursor: string | null) => Effect.Effect<Page<Item>, E, R>,
): Effect.fn.Return<readonly Item[], E | CodexSidebarSectionSyncError, R> {
  const items: Item[] = [];
  const followed = new Set<string>();
  let cursor: string | null = null;
  while (true) {
    const page: Page<Item> = yield* readPage(cursor);
    items.push(...page.items);
    if (!page.next) return items;
    if (followed.has(page.next)) {
      return yield* new CodexSidebarSectionSyncError({
        operation: "sidebar-section.repeated-cursor",
        hostId: null,
        retryable: false,
        cause: new Error("A sidebar list repeated its cursor"),
      });
    }
    followed.add(page.next);
    cursor = page.next;
  }
});

const REMOTE_PAGE_SIZE = 100;
const CORE_PAGE_SIZE = 200;

type RemoteThreadListScope =
  | { readonly kind: "section"; readonly sectionId: string }
  /** Which of these chats the host keeps outside every Section. */
  | { readonly kind: "unsectioned"; readonly threadIds: readonly string[] };

const remoteThreadListParams = (
  scope: RemoteThreadListScope,
  cursor: string | null,
): ClientRequestParamsByMethod["thread/list"] => ({
  cursor,
  limit: REMOTE_PAGE_SIZE,
  modelProviders: null,
  sourceKinds: [],
  archived: false,
  useStateDbOnly: true,
  ...(scope.kind === "section"
    ? {
        sectionId: scope.sectionId,
        sortKey: "section_position",
        sortDirection: "asc",
      }
    : {
        sectionId: null,
        includedThreadIds: [...scope.threadIds],
        // Unsectioned Threads have no section position. Creation time is immutable, so ascending
        // keyset pagination remains stable while a reconciliation pass is in flight.
        sortKey: "created_at",
        sortDirection: "asc",
      }),
});

const errorMessage = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

const syncFailureIdentity = (error: CodexSidebarSectionSyncError): string => {
  const cause = error.cause;
  if (!(cause instanceof CodexRuntimeError)) {
    return [error.operation, error.retryable, errorMessage(cause)].join("\0");
  }
  return [
    error.operation,
    error.retryable,
    cause.operation,
    cause.reason,
    cause.method ?? "",
    cause.generation ?? "",
    errorMessage(cause.cause),
  ].join("\0");
};

/**
 * Reconciles Core logical Sections with app-server's Thread-only projection. Core remains usable
 * offline; host links are the durable outbox/capability ledger and are fenced by host generation.
 */
export const make: Effect.Effect<
  CodexSidebarSectionSync["Service"],
  never,
  | CodexGateway
  | CodexThreadCatalog
  | CodexThreadDirectory
  | CoreModules
  | ExecutionHostRuntime
  | Scope.Scope
> = Effect.gen(function* () {
  const gateway = yield* CodexGateway;
  const catalog = yield* CodexThreadCatalog;
  const directory = yield* CodexThreadDirectory;
  const core = yield* CoreModules;
  const executionHosts = yield* ExecutionHostRuntime;
  const signals = yield* Queue.sliding<SyncReason>(32);
  const lanes = yield* RcMap.make({ lookup: (_hostId: string) => Semaphore.make(1) });
  const unsupportedGenerations = new Map<string, number>();
  /** Chats a host would not file, such as one it has not saved yet. */
  const refusedThreads = new Set<string>();
  // Reconciliation must keep polling for recovery, but one unchanged failure episode should not
  // emit a warning every 30 seconds. Success or a changed failure identity opens a new episode.
  const activeFailureEpisodes = new Map<string, string>();
  yield* Effect.addFinalizer(() => Queue.shutdown(signals).pipe(Effect.asVoid));

  const apply = Effect.fn("CodexSidebarSectionSync.apply")(function* (
    intent: ProjectWorkspaceIntent,
  ) {
    return yield* core.workspace.apply({
      operationId: createOperationId("sidebar-section.sync"),
      intent,
    });
  });

  /** Reads one Core collection whole; `select` returns null for a value of another kind. */
  const readCollection = <Item>(
    query: (window: {
      readonly after: string | null;
      readonly first: number;
    }) => ProjectWorkspaceRead,
    select: (value: ProjectWorkspaceReadSnapshot["value"]) => {
      readonly items: readonly Item[];
      readonly next_cursor?: string | null;
    } | null,
    first = CORE_PAGE_SIZE,
  ) =>
    readAllPages((after) =>
      core.workspace.read(query({ after, first })).pipe(
        Effect.flatMap((snapshot) => {
          const window = select(snapshot.value);
          return window
            ? Effect.succeed({ items: window.items, next: window.next_cursor })
            : Effect.die(new Error(`Core returned an unexpected ${snapshot.value.kind}`));
        }),
      ),
    );

  const readSections = readCollection(
    (window) => ({ kind: "sidebar_section_window", include_deleted: true, window }),
    (value) => (value.kind === "sidebar_section_window" ? value.sections : null),
  );

  const readLinks = (hostId: string) =>
    readCollection(
      (window) => ({ kind: "sidebar_section_host_link_window", host_id: hostId, window }),
      (value) => (value.kind === "sidebar_section_host_link_window" ? value.links : null),
    );

  const readSectionItems = (sectionId: string) =>
    readCollection(
      (window) => ({
        kind: "sidebar_section_item_window",
        section_id: sectionId,
        include_archived: false,
        window,
      }),
      (value) => (value.kind === "sidebar_section_item_window" ? value.items : null),
    ).pipe(
      Effect.map((items) =>
        items.map(({ value }): LaneItem =>
          value.kind === "session"
            ? { kind: "session", task: value.task }
            : { kind: "project", projectId: value.project.project_id },
        ),
      ),
    );

  const readPinnedItems = Effect.fn("CodexSidebarSectionSync.readPinnedItems")(function* () {
    const tasks = yield* readCollection(
      (window) => ({ kind: "sidebar_overview", include_archived: false, pinned_window: window }),
      (value) => (value.kind === "sidebar_overview" ? value.pinned_tasks : null),
      REMOTE_PAGE_SIZE,
    );
    const projects = yield* readCollection(
      (window) => ({ kind: "project_window", include_archived: false, window }),
      (value) => (value.kind === "project_window" ? value.projects : null),
    );
    return [
      ...tasks.map((task): LaneItem => ({ kind: "session", task })),
      ...projects
        .filter((project) => project.pinned)
        .map((project): LaneItem => ({ kind: "project", projectId: project.id })),
    ];
  });

  const readProjectTasks = (projectId: string) =>
    readCollection(
      (window) => ({
        kind: "session_window",
        archived: false,
        project_id: projectId,
        native_only: true,
        order: "identity",
        window,
      }),
      (value) => (value.kind === "session_window" ? value.sessions : null),
      REMOTE_PAGE_SIZE,
    ).pipe(Effect.map((items) => items.map(({ task }) => task)));

  const upsertLink = Effect.fn("CodexSidebarSectionSync.upsertLink")(function* (
    link: CoreHostLink,
  ) {
    yield* apply({ kind: "upsert_sidebar_section_host_link", link });
  });

  const deleteLink = Effect.fn("CodexSidebarSectionSync.deleteLink")(function* (
    sectionId: string,
    hostId: string,
  ) {
    yield* apply({
      kind: "delete_sidebar_section_host_link",
      section_id: sectionId,
      host_id: hostId,
    });
  });

  const readyGeneration = (hostId: string): Effect.Effect<number | null> =>
    gateway.connection(hostId).pipe(
      Effect.map((connection) => (connection.kind === "ready" ? connection.generation : null)),
      Effect.orElseSucceed(() => null),
    );

  const assertGeneration = Effect.fn("CodexSidebarSectionSync.assertGeneration")(function* (
    hostId: string,
    generation: number,
  ) {
    if ((yield* readyGeneration(hostId)) === generation) return;
    return yield* codexRuntimeError({
      operation: "sidebar-section.generation-fence",
      reason: "session-lost",
      retryable: true,
      hostId,
      generation,
    });
  });

  const listRemoteSections = (hostId: string) =>
    readAllPages((cursor) =>
      gateway
        .requestOnHost(hostId, "threadSection/list", { cursor, limit: REMOTE_PAGE_SIZE })
        .pipe(Effect.map(({ data, nextCursor }) => ({ items: data, next: nextCursor }))),
    );

  const listRemoteThreadIds = (hostId: string, scope: RemoteThreadListScope) =>
    readAllPages((cursor) =>
      gateway.requestOnHost(hostId, "thread/list", remoteThreadListParams(scope, cursor)).pipe(
        Effect.map(({ data, nextCursor }) => ({
          items: data.map((thread) => thread.id),
          next: nextCursor,
        })),
      ),
    );

  /**
   * Reads what the lanes show. Its cost follows how much the person organized, never how many
   * chats exist.
   */
  const readLocalProjection = Effect.fn("CodexSidebarSectionSync.readLocalProjection")(function* (
    hostId: string,
    pinnedSectionId: string,
    sections: readonly CoreSection[],
  ) {
    const lanes: Array<{ readonly sectionId: string; readonly items: readonly LaneItem[] }> = [
      { sectionId: pinnedSectionId, items: yield* readPinnedItems() },
    ];
    for (const section of sections) {
      if (section.lifecycle !== "active") continue;
      lanes.push({
        sectionId: section.section_id,
        items: yield* readSectionItems(section.section_id),
      });
    }
    const placedSessionIds = new Set(
      lanes.flatMap(({ items }) =>
        items.flatMap((item) => (item.kind === "session" ? [item.task.session.id] : [])),
      ),
    );
    const tasks = new Map<string, HostedTask>();
    const orderedThreadsBySection = new Map<string, readonly string[]>();
    for (const { sectionId, items } of lanes) {
      const ordered: string[] = [];
      const admit = ({ session, thread }: CoreTask, placedDirectly: boolean) => {
        // Only a native Codex chat has a Thread, and only its own host can file it.
        if (
          !thread ||
          thread.execution_host_id !== hostId ||
          thread.backend_binding.driver !== "codex" ||
          tasks.has(thread.thread_id)
        ) {
          return;
        }
        tasks.set(thread.thread_id, {
          threadId: thread.thread_id,
          sessionId: session.id,
          pinned: session.pinned,
          sectionId,
          placedDirectly,
        });
        ordered.push(thread.thread_id);
      };
      for (const item of items) {
        if (item.kind === "session") {
          admit(item.task, true);
          continue;
        }
        for (const task of yield* readProjectTasks(item.projectId)) {
          if (!placedSessionIds.has(task.session.id)) admit(task, false);
        }
      }
      orderedThreadsBySection.set(sectionId, ordered);
    }
    return { tasks, orderedThreadsBySection } satisfies LocalProjection;
  });

  const createRemoteSection = Effect.fn("CodexSidebarSectionSync.createRemoteSection")(
    function* (input: {
      readonly hostId: string;
      readonly generation: number;
      readonly section: CoreSection;
      readonly knownRemoteSections: readonly RemoteSection[];
      readonly boundRemoteIds: ReadonlySet<string>;
    }) {
      const name = input.section.name ?? "New section";
      const candidates = input.knownRemoteSections.filter(
        (remote) => !input.boundRemoteIds.has(remote.id) && remote.name === name,
      );
      if (candidates.length === 1) return candidates[0]!;
      if (candidates.length > 1) {
        yield* upsertLink(
          hostLink({
            sectionId: input.section.section_id,
            hostId: input.hostId,
            remoteSectionId: null,
            syncState: "conflict",
            generation: input.generation,
            lastError: "Multiple unbound remote Sections share this name",
          }),
        );
        return null;
      }
      const created = yield* gateway
        .requestOnHost(input.hostId, "threadSection/create", { name, appearance: null })
        .pipe(Effect.result);
      if (created._tag === "Success") return created.success.section;

      // A transport failure can happen after the server commits. List once and bind only a unique
      // unbound same-name result; otherwise persist conflict instead of blindly creating a duplicate.
      const observed = yield* listRemoteSections(input.hostId).pipe(
        Effect.orElseSucceed(() => input.knownRemoteSections),
      );
      const recovered = observed.filter(
        (remote) => !input.boundRemoteIds.has(remote.id) && remote.name === name,
      );
      if (recovered.length === 1) return recovered[0]!;
      yield* upsertLink(
        hostLink({
          sectionId: input.section.section_id,
          hostId: input.hostId,
          remoteSectionId: null,
          syncState: "conflict",
          generation: input.generation,
          lastError: "Remote Section create outcome is ambiguous",
        }),
      );
      return null;
    },
  );

  const importRemoteSection = Effect.fn("CodexSidebarSectionSync.importRemoteSection")(function* (
    hostId: string,
    generation: number,
    remote: RemoteSection,
  ) {
    const sectionId = createUuidV7();
    yield* apply({
      kind: "create_sidebar_section",
      section_id: sectionId,
      name: normalizedRemoteName(remote.name),
      initial_item: null,
    });
    yield* upsertLink(
      hostLink({
        sectionId,
        hostId,
        remoteSectionId: remote.id,
        syncState: "ready",
        generation,
      }),
    );
    return sectionId;
  });

  /** False when the host refuses the chat, such as one it no longer has. The others still move. */
  const moveRemoteThread = (
    hostId: string,
    threadId: string,
    sectionId: string | null,
    beforeThreadId: string | null,
  ): Effect.Effect<boolean, CodexRuntimeError> =>
    gateway
      .requestOnHost(hostId, "thread/section/move", { threadId, sectionId, beforeThreadId })
      .pipe(
        Effect.as(true),
        Effect.catch((error) =>
          error.reason === "request" && !error.retryable
            ? Effect.succeed(false)
            : Effect.fail(error),
        ),
      );

  const reconcileHost = Effect.fn("CodexSidebarSectionSync.reconcileHost")(function* (
    hostId: string,
    generation: number,
  ) {
    const unsupported = {
      hostId,
      generation,
      capability: "unsupported" as const,
      importedSections: 0,
      projectedThreads: 0,
    };
    if (unsupportedGenerations.get(hostId) === generation) {
      return { result: unsupported, settled: true };
    }
    const allSections = yield* readSections;
    const pinnedSectionId = allSections.find(({ kind }) => kind === "pinned")?.section_id;
    if (!pinnedSectionId) return yield* Effect.die(new Error("Core has no pinned lane"));
    const sections = allSections.filter(({ kind }) => kind === "custom");
    let links = yield* readLinks(hostId);
    const listed = yield* listRemoteSections(hostId).pipe(Effect.result);
    if (listed._tag === "Failure" && isUnsupportedSectionCapability(listed.failure)) {
      unsupportedGenerations.set(hostId, generation);
      yield* Effect.forEach(
        sections,
        (section) => {
          const existing = links.find((link) => link.section_id === section.section_id);
          return upsertLink(
            hostLink({
              sectionId: section.section_id,
              hostId,
              remoteSectionId: existing?.remote_section_id ?? null,
              syncState: "unsupported",
              generation,
              lastError: "Host does not support Thread Sections",
            }),
          );
        },
        { discard: true },
      );
      return { result: unsupported, settled: true };
    }
    if (listed._tag === "Failure") return yield* listed.failure;
    unsupportedGenerations.delete(hostId);
    // The host's Sections as this pass leaves them: every remote delete, create and rename below
    // is recorded here, so a later step never acts on a Section that no longer exists.
    const remoteById = new Map(
      listed.success
        .filter((remote) => remote.id !== CODEX_PINNED_THREAD_SECTION_ID)
        .map((remote) => [remote.id, remote]),
    );
    if (!links.some((link) => link.section_id === pinnedSectionId)) {
      yield* upsertLink(
        hostLink({
          sectionId: pinnedSectionId,
          hostId,
          remoteSectionId: null,
          syncState: "pending",
          generation,
        }),
      );
      links = yield* readLinks(hostId);
    }
    // Read before the lanes: a lane that changes after this is not settled by this pass.
    const readRevisions = new Map(links.map((link) => [link.section_id, link.local_revision]));
    const local = yield* readLocalProjection(hostId, pinnedSectionId, sections);

    // First settle known links, deletes, renames, and lazy remote creation.
    const boundRemoteIds = new Set(
      links.flatMap((link) => (link.remote_section_id ? [link.remote_section_id] : [])),
    );
    for (const section of sections) {
      const existing = links.find((link) => link.section_id === section.section_id) ?? null;
      const remote = existing?.remote_section_id
        ? (remoteById.get(existing.remote_section_id) ?? null)
        : null;
      if (section.lifecycle === "deleted") {
        if (remote) {
          yield* gateway.requestOnHost(hostId, "threadSection/delete", { sectionId: remote.id });
          remoteById.delete(remote.id);
        }
        if (existing) yield* deleteLink(section.section_id, hostId);
        continue;
      }
      if (existing?.sync_state === "conflict") continue;
      if (existing?.remote_section_id && !remote) {
        if (existing.sync_state === "pending") {
          const created = yield* createRemoteSection({
            hostId,
            generation,
            section,
            knownRemoteSections: [...remoteById.values()],
            boundRemoteIds,
          });
          if (created) {
            boundRemoteIds.add(created.id);
            remoteById.set(created.id, created);
            yield* upsertLink(
              hostLink({
                sectionId: section.section_id,
                hostId,
                remoteSectionId: created.id,
                syncState: "pending",
                generation,
              }),
            );
          }
        } else {
          yield* upsertLink(
            hostLink({
              sectionId: section.section_id,
              hostId,
              remoteSectionId: null,
              syncState: "conflict",
              generation,
              lastError: "Remote Section was deleted; the logical Section remains local",
            }),
          );
        }
        continue;
      }
      if (remote) {
        if (existing?.sync_state === "pending" && remote.name !== section.name) {
          const updated = yield* gateway.requestOnHost(hostId, "threadSection/update", {
            sectionId: remote.id,
            name: section.name ?? "New section",
          });
          remoteById.set(remote.id, updated.section);
        } else if (existing?.sync_state === "ready" && remote.name !== section.name) {
          yield* apply({
            kind: "rename_sidebar_section",
            section_id: section.section_id,
            name: normalizedRemoteName(remote.name),
            expected_revision: section.revision,
          });
        }
        continue;
      }
      if (!local.orderedThreadsBySection.get(section.section_id)?.length) continue;
      const created = yield* createRemoteSection({
        hostId,
        generation,
        section,
        knownRemoteSections: [...remoteById.values()],
        boundRemoteIds,
      });
      if (!created) continue;
      boundRemoteIds.add(created.id);
      remoteById.set(created.id, created);
      yield* upsertLink(
        hostLink({
          sectionId: section.section_id,
          hostId,
          remoteSectionId: created.id,
          syncState: "pending",
          generation,
        }),
      );
    }

    links = yield* readLinks(hostId);
    const linkedRemoteIds = new Set(
      links.flatMap((link) => (link.remote_section_id ? [link.remote_section_id] : [])),
    );
    let importedSections = 0;
    for (const remote of remoteById.values()) {
      if (linkedRemoteIds.has(remote.id)) continue;
      yield* importRemoteSection(hostId, generation, remote);
      importedSections += 1;
    }

    links = yield* readLinks(hostId);
    // Until this host's pins were compared once, neither side's pins are news about the other's:
    // both are kept. From then on the link says which side changed, as it does for a Section.
    const firstPinComparison = !links.some(
      (link) => link.section_id === pinnedSectionId && link.remote_section_id,
    );
    const remoteByLogical = new Map([[pinnedSectionId, CODEX_PINNED_THREAD_SECTION_ID]]);
    for (const link of links) {
      if (link.remote_section_id) remoteByLogical.set(link.section_id, link.remote_section_id);
    }
    const logicalByRemote = new Map(
      [...remoteByLogical].map(([logical, remote]) => [remote, logical] as const),
    );
    const pendingLogical = new Set(
      links
        .filter((link) => link.sync_state === "pending" || link.sync_state === "delete_pending")
        .map((link) => link.section_id),
    );

    // The host's order inside each Section, kept current as this pass moves chats. A chat in none
    // of these is outside every Section, so the unsectioned chats never have to be listed.
    const remoteOrder = new Map(
      yield* Effect.forEach(
        logicalByRemote.keys(),
        (sectionId) =>
          listRemoteThreadIds(hostId, { kind: "section", sectionId }).pipe(
            Effect.map((threadIds): [string, string[]] => [sectionId, [...threadIds]]),
          ),
        { concurrency: 4 },
      ),
    );
    const remoteSectionByThread = new Map(
      [...remoteOrder].flatMap(([sectionId, threadIds]) =>
        threadIds.map((threadId) => [threadId, sectionId] as const),
      ),
    );
    let projectedThreads = 0;
    const place = Effect.fnUntraced(function* (
      threadId: string,
      sectionId: string | null,
      beforeThreadId: string | null = null,
    ) {
      if (!(yield* moveRemoteThread(hostId, threadId, sectionId, beforeThreadId))) {
        refusedThreads.add(threadId);
        return false;
      }
      refusedThreads.delete(threadId);
      projectedThreads += 1;
      for (const order of remoteOrder.values()) {
        const index = order.indexOf(threadId);
        if (index >= 0) order.splice(index, 1);
      }
      const order = sectionId ? remoteOrder.get(sectionId) : undefined;
      order?.splice(beforeThreadId ? order.indexOf(beforeThreadId) : order.length, 0, threadId);
      return true;
    });

    // Resolve remote-only threads before applying inbound placement. This uses the canonical
    // Thread registry; RPC ids never become Session ids by convention or string guessing.
    const tasks = new Map(local.tasks);
    for (const threadId of remoteSectionByThread.keys()) {
      if (tasks.has(threadId)) continue;
      const entry = yield* directory.resolve({ threadId, hostId, fidelity: "durable" });
      if (!entry || entry.durable.executionHostId !== hostId) continue;
      const session = yield* catalog.ensureSession(threadId);
      if (!session || session.archived) continue;
      tasks.set(threadId, {
        threadId,
        sessionId: session.id,
        pinned: session.pinned,
        sectionId: null,
        placedDirectly: false,
      });
    }

    const absentOnHost: HostedTask[] = [];
    for (const task of tasks.values()) {
      const desiredRemote = task.sectionId ? (remoteByLogical.get(task.sectionId) ?? null) : null;
      const actualRemote = remoteSectionByThread.get(task.threadId) ?? null;
      if (desiredRemote === actualRemote) continue;
      // The ordering step below files every chat of a lane that changed here.
      if (task.sectionId && pendingLogical.has(task.sectionId)) continue;
      const actualLogical = actualRemote ? logicalByRemote.get(actualRemote) : undefined;
      if (!actualLogical) {
        if (task.placedDirectly || refusedThreads.has(task.threadId)) absentOnHost.push(task);
        continue;
      }
      const remotePinIsNew =
        firstPinComparison && actualLogical === pinnedSectionId && task.sectionId === null;
      if (pendingLogical.has(actualLogical) && !remotePinIsNew) {
        yield* place(task.threadId, desiredRemote);
      } else if (actualLogical === pinnedSectionId) {
        yield* catalog.setPinned(task.threadId, true);
      } else {
        yield* apply({
          kind: "move_sidebar_section_item",
          item: { kind: "session", session_id: task.sessionId },
          section_id: actualLogical,
          placement: { kind: "end" },
        });
      }
    }

    // Leaving a lane here needs the host's word that it holds the chat outside every Section. A
    // chat can also be missing because the host archived it, never had it, or moved it mid-read.
    for (const candidates of Arr.chunksOf(absentOnHost, REMOTE_PAGE_SIZE)) {
      const unsectioned = new Set(
        yield* listRemoteThreadIds(hostId, {
          kind: "unsectioned",
          threadIds: candidates.map(({ threadId }) => threadId),
        }),
      );
      for (const task of candidates) {
        if (!unsectioned.has(task.threadId)) continue;
        // It was never there to be removed: the host refused it before, and may know it by now.
        if (refusedThreads.has(task.threadId)) {
          yield* place(task.threadId, remoteByLogical.get(task.sectionId ?? "") ?? null);
          continue;
        }
        if (task.pinned) {
          yield* catalog.setPinned(task.threadId, false);
        } else {
          yield* apply({
            kind: "move_sidebar_section_item",
            item: { kind: "session", session_id: task.sessionId },
            section_id: null,
            placement: { kind: "end" },
          });
        }
      }
    }

    // app-server has no root Section order. It does own per-Section Thread order, projected with
    // beforeThreadId while Project rows remain a Core-only concept.
    for (const logicalSectionId of pendingLogical) {
      const remoteSectionId = remoteByLogical.get(logicalSectionId);
      const order = remoteSectionId ? remoteOrder.get(remoteSectionId) : undefined;
      if (!remoteSectionId || !order) continue;
      let beforeThreadId: string | null = null;
      for (const threadId of (
        local.orderedThreadsBySection.get(logicalSectionId) ?? []
      ).toReversed()) {
        const index = order.indexOf(threadId);
        const inPlace: boolean = index >= 0 && (order[index + 1] ?? null) === beforeThreadId;
        if (inPlace || (yield* place(threadId, remoteSectionId, beforeThreadId))) {
          beforeThreadId = threadId;
        }
      }
    }

    yield* assertGeneration(hostId, generation);
    const unsettled = (yield* readLinks(hostId)).filter(
      (link) =>
        remoteByLogical.has(link.section_id) &&
        link.sync_state !== "conflict" &&
        (link.sync_state !== "ready" || link.observed_generation !== generation),
    );
    yield* Effect.forEach(
      unsettled,
      (link) => {
        const localRevision = readRevisions.get(link.section_id);
        // A lane linked during this pass is compared, and settled, by the next one.
        if (localRevision === undefined) return Effect.void;
        return upsertLink(
          hostLink({
            sectionId: link.section_id,
            hostId,
            remoteSectionId: remoteByLogical.get(link.section_id) ?? null,
            syncState: "ready",
            generation,
            localRevision,
          }),
        );
      },
      { discard: true },
    );
    return {
      result: {
        hostId,
        generation,
        capability: "supported" as const,
        importedSections,
        projectedThreads,
      },
      settled: unsettled.every(
        (link) => readRevisions.get(link.section_id) === link.local_revision,
      ),
    };
  });

  /**
   * Repeats a pass until the host holds the last local change. A pass that brought something in
   * from the host changed the lane itself, so the next one confirms both sides agree.
   */
  const reconcileHostFromFreshCore = Effect.fn(
    "CodexSidebarSectionSync.reconcileHostFromFreshCore",
  )(function* (hostId: string, generation: number) {
    let importedSections = 0;
    let projectedThreads = 0;
    for (let restart = 0; ; restart += 1) {
      const attempt = yield* Effect.result(reconcileHost(hostId, generation));
      if (attempt._tag === "Success") {
        const { result, settled } = attempt.success;
        importedSections += result.importedSections;
        projectedThreads += result.projectedThreads;
        if (settled || restart >= CORE_RECONCILIATION_RESTART_LIMIT) {
          return { ...result, importedSections, projectedThreads };
        }
        continue;
      }
      if (
        restart >= CORE_RECONCILIATION_RESTART_LIMIT ||
        !isCoreReconciliationInvalidation(attempt.failure)
      ) {
        return yield* attempt.failure;
      }
    }
  });

  /** A host that is not running has nothing to reconcile; becoming ready asks for its next pass. */
  const reconcileReadyHost = Effect.fn("CodexSidebarSectionSync.reconcileReadyHost")(function* (
    hostId: string,
  ) {
    const unavailable: CodexSidebarSectionHostSyncResult = {
      hostId,
      generation: null,
      capability: "unavailable",
      importedSections: 0,
      projectedThreads: 0,
    };
    const generation = yield* readyGeneration(hostId);
    if (generation === null) return unavailable;
    return yield* reconcileHostFromFreshCore(hostId, generation).pipe(
      Effect.catch((error) =>
        readyGeneration(hostId).pipe(
          Effect.flatMap((current) =>
            current === generation ? Effect.fail(error) : Effect.succeed(unavailable),
          ),
        ),
      ),
    );
  });

  const syncHost = (hostId: string) =>
    Effect.scoped(
      Effect.gen(function* () {
        const lane = yield* RcMap.get(lanes, hostId);
        return yield* lane.withPermit(reconcileReadyHost(hostId));
      }),
    ).pipe(
      Effect.retry({
        schedule: retrySchedule,
        while: (error) => error instanceof CodexRuntimeError && error.retryable,
      }),
      Effect.mapError((cause) => syncError("sync-host", hostId, cause)),
    );

  const syncAll = (reason: SyncReason = "manual") =>
    executionHosts.hosts().pipe(
      Effect.flatMap((hosts) =>
        Effect.forEach(
          hosts,
          (host) =>
            syncHost(host.hostId).pipe(
              Effect.tap((result) =>
                Effect.sync(
                  () =>
                    result.capability !== "unavailable" &&
                    activeFailureEpisodes.delete(host.hostId),
                ).pipe(
                  Effect.flatMap((recovered) =>
                    recovered
                      ? Effect.logInfo("Sidebar Section host reconciliation recovered").pipe(
                          Effect.annotateLogs({ hostId: host.hostId, reason }),
                        )
                      : Effect.void,
                  ),
                ),
              ),
              Effect.catch((error) =>
                Effect.sync(() => {
                  const identity = syncFailureIdentity(error);
                  if (activeFailureEpisodes.get(host.hostId) === identity) return false;
                  activeFailureEpisodes.set(host.hostId, identity);
                  return true;
                }).pipe(
                  Effect.flatMap((shouldLog) =>
                    shouldLog
                      ? Effect.logWarning("Sidebar Section host reconciliation failed").pipe(
                          Effect.annotateLogs({ hostId: host.hostId, reason, error }),
                        )
                      : Effect.void,
                  ),
                  Effect.as(null),
                ),
              ),
            ),
          { concurrency: 3 },
        ),
      ),
      Effect.map((results) =>
        results.filter((result): result is CodexSidebarSectionHostSyncResult => result !== null),
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("Sidebar Section host discovery failed").pipe(
          Effect.annotateLogs({ reason, cause }),
          Effect.as([] as readonly CodexSidebarSectionHostSyncResult[]),
        ),
      ),
    );

  const request = (reason: SyncReason) => Queue.offer(signals, reason).pipe(Effect.asVoid);
  const service = CodexSidebarSectionSync.of({ request, syncHost, syncAll });

  yield* Queue.take(signals).pipe(
    Effect.flatMap((reason) => syncAll(reason)),
    Effect.forever,
    Effect.forkScoped({ startImmediately: true }),
  );
  yield* Effect.sleep("30 seconds").pipe(
    Effect.andThen(request("periodic")),
    Effect.forever,
    Effect.forkScoped({ startImmediately: true }),
  );
  yield* gateway.events.pipe(
    Stream.filter((event) => event.kind === "connection" && event.value.kind === "ready"),
    Stream.runForEach(() => request("connection-ready")),
    Effect.forkScoped({ startImmediately: true }),
  );
  yield* request("startup");
  return service;
});

export const live: Layer.Layer<
  CodexSidebarSectionSync,
  never,
  CodexGateway | CodexThreadCatalog | CodexThreadDirectory | CoreModules | ExecutionHostRuntime
> = Layer.effect(CodexSidebarSectionSync, make);
