import type { InfiniteData, QueryClient, QueryKey } from "@tanstack/react-query";
import { mergeProjectSessionChanges } from "../../shared/project-session-invalidation";
import type {
  PageChatActivitySummary,
  PageChatWindow,
  ProjectSessionCatalogRows,
  ProjectSessionSummaryWindowInput,
} from "../../shared/types";
import type { ProjectSessionsChangeEvent } from "../../shared/ipc-api";
import type { ConversationIdentity } from "../../shared/conversation-identity";
import type {
  ProjectSession,
  ProjectSessionSummary,
  ProjectSessionSummaryWindow,
  SessionSideChatWindow,
  SessionSideChatWindowInput,
} from "./types";
import { projectSessionDetailQueryOptions } from "./query-options";
import { queryKeys } from "./query-keys";
import { invokeRendererQuery } from "./renderer-command";
import {
  patchProjectSessionSummaryWindow,
  PROJECT_SESSION_SUMMARY_PAGE_SIZE,
  reconcileProjectSessionSummaryHead,
  retainProjectSessionContinuation,
  withinProjectSessionSummaryWindow,
} from "./project-session-summary-window";
import { librarySessionSummaryLaneInput, readSessionSummaryLane } from "./session-summary-lanes";
import {
  activityNamesSession,
  pageChatQueryCoordinates,
  patchPageChatWindows,
  windowListsSession,
} from "./page-chat-cache";
import {
  decisionOnTurn,
  settlesWhenAccepted,
  type ReviewDecisions,
  type ReviewTurn,
} from "./review-decision";
import { SIDEBAR_SECTION_ITEMS_QUERY_KEY } from "./sidebar-sections-api";
import {
  pendingChats,
  workspaceIntentsFor,
  type SectionRead,
  type WorkspaceIntents,
} from "./workspace-intents";
import type { SidebarSectionItem } from "../../shared/sidebar-sections";

type PageChatWindows = InfiniteData<PageChatWindow>;

export function sortProjectSessionSummariesForSidebar(
  summaries: readonly ProjectSessionSummary[],
): ProjectSessionSummary[] {
  return [...summaries].sort((left, right) => {
    if (left.pinned !== right.pinned) return left.pinned ? -1 : 1;
    if (left.pinned && right.pinned) {
      const leftPinnedOrder = left.pinnedOrder ?? Number.MAX_SAFE_INTEGER;
      const rightPinnedOrder = right.pinnedOrder ?? Number.MAX_SAFE_INTEGER;
      if (leftPinnedOrder !== rightPinnedOrder) return leftPinnedOrder - rightPinnedOrder;
    }
    return right.activityAt - left.activityAt || left.id.localeCompare(right.id);
  });
}

export function projectSessionToSummary(session: ProjectSession): ProjectSessionSummary {
  return {
    id: session.id,
    projectId: session.projectId,
    noThreadFallbackTitle: session.noThreadFallbackTitle,
    displayTitle: session.displayTitle,
    activityAt: session.activityAt,
    pinned: session.pinned,
    managed: session.managed,
    pinnedOrder: session.pinnedOrder,
    archived: session.archived,
    archivedAt: session.archivedAt,
    unread: session.unread,
    snoozedUntil: session.snoozedUntil,
    snoozedAt: session.snoozedAt ?? null,
    wokeAt: session.wokeAt ?? null,
    pageTurn: session.pageTurn,
    wait: session.wait ?? null,
    settledAt: session.settledAt ?? null,
    ...(session.attentionAt === undefined ? {} : { attentionAt: session.attentionAt }),
    canManage: session.canManage,
    canStop: session.canStop,
    thread: session.thread,
    executionRef: session.executionRef ?? null,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
  };
}

export function getCachedProjectSessionDetail(
  queryClient: QueryClient,
  sessionId: string,
): ProjectSession | null {
  return (
    queryClient.getQueryData<ProjectSession | null>(queryKeys.projectSessions.detail(sessionId)) ??
    null
  );
}

export function seedProjectSessionDetail(
  queryClient: QueryClient,
  session: ProjectSession | null | undefined,
): ProjectSession | null | undefined {
  if (!session) return session;

  const installed = queryClient.setQueryData<ProjectSession | null | undefined>(
    queryKeys.projectSessions.detail(session.id),
    session,
  );
  const summary = projectSessionToSummary(session);
  queryClient.setQueryData<ProjectSessionSummaryWindow | undefined>(
    queryKeys.projectSessions.summaries(session.projectId),
    (current) => {
      if (!current) return current;
      const next = current.items.some((candidate) => candidate.id === summary.id)
        ? current.items.map((candidate) =>
            candidate.id === summary.id ? { ...candidate, ...summary } : candidate,
          )
        : [...current.items, summary];
      return {
        ...current,
        items: next,
        totalCount: current.totalCount + next.length - current.items.length,
      };
    },
  );
  return installed;
}

/** What settling changes on a chat: it leaves every lane it was waiting in. */
export function settledSessionPatch(settledAt: number) {
  return {
    settledAt,
    pinned: false,
    pinnedOrder: null,
    snoozedUntil: null,
    snoozedAt: null,
    wokeAt: null,
    unread: false,
  } satisfies Partial<ProjectSessionSummary>;
}

/** Every chat list the two catalog query owners hold, with the Core lane each one reads. */
function cachedCatalogWindows(queryClient: QueryClient) {
  const projectRoot = [...queryKeys.projectSessions.all(), "summaries"];
  return [projectRoot, queryKeys.projectSessions.librarySummariesAll()].flatMap((prefix) =>
    queryClient
      .getQueriesData<ProjectSessionSummaryWindow>({ queryKey: prefix })
      .map(([key, window]) => ({ key, window, lane: catalogLane(key) })),
  );
}

/** The chats the reader sees awaiting this review, as their lists and details last read them. */
export function findSessionsAwaitingReview(
  queryClient: QueryClient,
  turn: ReviewTurn,
): ProjectSessionSummary[] {
  const awaits = (session: ProjectSessionSummary | ProjectSession) =>
    session.pageTurn?.reason === "review" &&
    session.pageTurn.page_id === turn.page_id &&
    session.pageTurn.episode === turn.episode;
  const awaiting = new Map<string, ProjectSessionSummary>();
  for (const { window } of cachedCatalogWindows(queryClient)) {
    for (const summary of window?.items ?? [])
      if (awaits(summary)) awaiting.set(summary.id, summary);
  }
  const details = queryClient.getQueriesData<ProjectSession | null>({
    queryKey: [...queryKeys.projectSessions.all(), "detail"],
  });
  for (const [, detail] of details) {
    if (detail && awaits(detail) && !awaiting.has(detail.id))
      awaiting.set(detail.id, projectSessionToSummary(detail));
  }
  return [...awaiting.values()];
}

/**
 * One chat list as the reader's accepted reviews leave it, before and while Core lists them. A
 * chat no longer asks for a review the reader accepted. The chat Core settles on accepting leaves
 * the lists of open chats at once and heads the unsearched settled ones until the list reads past
 * Core's commit, when Core's own rows take over.
 */
export function presentReviewDecisions(
  key: QueryKey,
  window: ProjectSessionSummaryWindow,
  decisions: ReviewDecisions,
): ProjectSessionSummaryWindow {
  if (decisions.size === 0) return window;
  const lane = catalogLane(key);
  const { lifecycle = "all", query } = lane.input;
  const items = window.items.flatMap((item) => {
    const decision = decisionOnTurn(decisions, item.pageTurn);
    if (!decision) return [item];
    if (!settlesWhenAccepted(item)) return [{ ...item, pageTurn: null }];
    if (lifecycle === "open") return [];
    return [{ ...item, ...settledSessionPatch(decision.decidedAt), pageTurn: null }];
  });
  if (lifecycle === "settled" && query === undefined) {
    // A list that has read Core's commit already holds the chats it settled.
    const readThrough = windowReadThrough(window);
    const listed = new Set(items.map((item) => item.id));
    const arrivals = [...decisions.values()]
      .filter(({ commit }) => commit === null || readThrough < commit.commitSeq)
      .sort((left, right) => right.decidedAt - left.decidedAt)
      .flatMap(({ awaiting, decidedAt }) =>
        awaiting
          .filter(
            (session) =>
              !listed.has(session.id) &&
              settlesWhenAccepted(session) &&
              laneIncludesProject(lane, session.projectId),
          )
          .map((session) => {
            listed.add(session.id);
            return { ...session, ...settledSessionPatch(decidedAt), pageTurn: null };
          }),
      );
    items.unshift(...arrivals);
  }
  if (items.length === window.items.length && items.every((item, i) => item === window.items[i]))
    return window;
  return { ...window, items, totalCount: window.totalCount + items.length - window.items.length };
}

/** Whether a list holds this chat, as far as its lane says. */
function laneListsChat(
  lane: CatalogLane,
  chat: ProjectSessionSummary,
  sectionId: string | null | undefined,
): boolean {
  const { lifecycle, placementScope } = lane.input;
  return (
    !chat.archived &&
    laneIncludesProject(lane, chat.projectId) &&
    (placementScope !== "builtin" || sectionId === null) &&
    (lifecycle !== "open" || chat.settledAt == null) &&
    (lifecycle !== "settled" || chat.settledAt != null)
  );
}

const windowReadThrough = (window: ProjectSessionSummaryWindow): number =>
  Math.max(window.projectionRevision, window.minimumContinuationRevision ?? 0);

/**
 * One chat list as the reader's own gestures leave it, before and while Core lists them. A chat
 * leaves the lists it no longer belongs in and takes its place in the ones it joins, until a list
 * reads past Core's commit and its own rows take over. A search keeps to the chats Core found.
 */
export function presentChatIntents(
  key: QueryKey,
  window: ProjectSessionSummaryWindow,
  intents: WorkspaceIntents,
): ProjectSessionSummaryWindow {
  const readThrough = windowReadThrough(window);
  const pending = pendingChats(intents, readThrough);
  if (pending.size === 0) return window;
  const lane = catalogLane(key);
  const order = lane.input.order ?? "activity";
  const listed = new Set<string>();
  const patches: ProjectSessionSummary[] = [];
  const items = window.items.filter((item) => {
    const chat = pending.get(item.id);
    if (!chat) return true;
    listed.add(item.id);
    const next = { ...item, ...chat.patch };
    // A row a built-in lane lists is in no Section, unless a gesture just put it in one.
    if (!laneListsChat(lane, next, chat.place ? chat.place.sectionId : null)) return false;
    patches.push(next);
    return true;
  });
  let arrivals = 0;
  for (const [id, { before, after }] of pending) {
    if (listed.has(id) || lane.input.query !== undefined) continue;
    // A chat this list already had a place for is past its loaded rows, or Core removed it.
    if (laneListsChat(lane, before.chat, before.sectionId)) continue;
    if (!laneListsChat(lane, after.chat, after.sectionId)) continue;
    arrivals += 1;
    patches.push(after.chat);
  }
  if (patches.length === 0 && items.length === window.items.length) return window;
  const totalCount = window.totalCount + items.length - window.items.length + arrivals;
  // The rows Core listed still mark where its next page starts.
  const { continuation } = window.continuation
    ? window
    : retainProjectSessionContinuation(window, order);
  return patchProjectSessionSummaryWindow(
    { ...window, continuation, items, totalCount },
    patches,
    readThrough,
    order,
  );
}

/** A chat as every list that knows it shows it to its reader now. */
export function readPresentedChat(
  queryClient: QueryClient,
  sessionId: string,
): { readonly chat: ProjectSessionSummary; readonly sectionId: string | null | undefined } | null {
  let read: { chat: ProjectSessionSummary; revision: number } | undefined;
  let section: { id: string | null; revision: number } | undefined;
  for (const { window, lane } of cachedCatalogWindows(queryClient)) {
    const chat = window?.items.find(({ id }) => id === sessionId);
    if (!window || !chat) continue;
    const revision = windowReadThrough(window);
    if (!read || revision > read.revision) read = { chat, revision };
    if (lane.input.placementScope === "builtin" && (!section || revision > section.revision))
      section = { id: null, revision };
  }
  for (const [key, items] of queryClient.getQueriesData<SectionRead<SidebarSectionItem>>({
    queryKey: SIDEBAR_SECTION_ITEMS_QUERY_KEY,
  })) {
    for (const item of items?.items ?? []) {
      if (item.kind !== "session" || item.session.id !== sessionId || !items) continue;
      const revision = items.projectionRevision;
      if (!read || revision > read.revision) read = { chat: item.session, revision };
      if (!section || revision > section.revision) section = { id: String(key.at(-1)), revision };
    }
  }
  const intents = workspaceIntentsFor(queryClient).getSnapshot();
  if (!read) {
    // A gesture that took the chat out of every list, as archiving does, still knows it.
    const left = pendingChats(intents, 0).get(sessionId)?.after;
    if (left) return left;
    const detail = getCachedProjectSessionDetail(queryClient, sessionId);
    // A record names no position, so only gestures Core has not answered still apply to it.
    if (detail) read = { chat: projectSessionToSummary(detail), revision: Number.MAX_VALUE };
  }
  if (!read) return null;
  const chat = pendingChats(intents, read.revision).get(sessionId);
  const place = pendingChats(intents, section?.revision ?? 0).get(sessionId)?.place;
  return {
    chat: chat ? { ...read.chat, ...chat.patch } : read.chat,
    sectionId: place ? place.sectionId : section?.id,
  };
}

export async function prefetchProjectSessionDetail(
  queryClient: QueryClient,
  sessionId: string,
): Promise<ProjectSession | null> {
  if (sessionId.trim().length === 0) return null;
  return await queryClient.fetchQuery(projectSessionDetailQueryOptions(sessionId));
}

/** Execution routing needs current binding metadata, independent of a cached draft read. */
export async function readCurrentProjectSessionDetail(
  sessionId: string,
): Promise<ProjectSession | null> {
  if (!sessionId.trim()) return null;
  const session = (await invokeRendererQuery(
    "project-sessions:get",
    sessionId,
  )) as ProjectSession | null;
  return session;
}

/** Read one bounded page; use nextCursor to continue the source's attached chats. */
export function listSessionSideChats(
  sourceSessionId: string,
  input?: SessionSideChatWindowInput,
): Promise<SessionSideChatWindow> {
  return invokeRendererQuery("project-sessions:side-chats", sourceSessionId, input);
}

interface CatalogLane {
  readonly projectId: string | null;
  readonly input: ProjectSessionSummaryWindowInput;
}

/** Decode the two catalog query owners' keys into their shared Core lane. */
function catalogLane(key: QueryKey): CatalogLane {
  const catalogKey = key as
    | ReturnType<typeof queryKeys.projectSessions.summaries>
    | ReturnType<typeof queryKeys.projectSessions.librarySummaries>;
  if (catalogKey[3] === "librarySummaries") {
    const [, , , , [, scope], order, search, lifecycle] = catalogKey;
    return {
      projectId: null,
      input: librarySessionSummaryLaneInput(scope, order, lifecycle, search ?? undefined),
    };
  }
  const [, , , , projectId, placementScope, order, lifecycle] = catalogKey;
  return {
    projectId: projectId || null,
    input: { placementScope, order, lifecycle },
  };
}

function laneIncludesProject(lane: CatalogLane, projectId: string | null): boolean {
  const { libraryScope } = lane.input;
  if (!libraryScope) return projectId === lane.projectId;
  if (libraryScope.kind === "all") return true;
  const named =
    projectId === null ? libraryScope.projectless : libraryScope.projectIds.includes(projectId);
  return libraryScope.kind === "chosen" ? named : !named;
}

async function refreshCatalogHead(
  client: QueryClient,
  key: QueryKey,
  lane: CatalogLane,
  revision: number,
  unversioned = false,
  changed?: { readonly ids: ReadonlySet<string>; readonly rows: ProjectSessionCatalogRows["rows"] },
): Promise<void> {
  const query = client.getQueryCache().find({ queryKey: key, exact: true });
  if (!query) return;
  const filter = { queryKey: key, exact: true };
  if (!query.isActive()) {
    if (unversioned) await client.invalidateQueries({ ...filter, refetchType: "none" });
    else client.removeQueries(filter);
    return;
  }
  try {
    await client.cancelQueries(filter);
    const head = await readSessionSummaryLane(
      lane.projectId,
      { ...lane.input, first: PROJECT_SESSION_SUMMARY_PAGE_SIZE },
      unversioned ? undefined : revision,
    );
    if (head.projectionRevision < revision) throw new Error("Catalog head precedes its change");
    client.setQueryData<ProjectSessionSummaryWindow>(key, (current) => {
      if (!current) return head;
      if (current.projectionRevision > head.projectionRevision) return current;
      if (!changed || !current.hasLoadedContinuation || lane.input.query) return head;
      return reconcileProjectSessionSummaryHead(
        current,
        head,
        changed.ids,
        changed.rows
          .filter((row) => catalogRowMatchesLane(row, lane))
          .map(({ summary }) => summary),
        lane.input.order ?? "activity",
      );
    });
  } catch {
    // A failed read keeps the prior rows available and marks them stale for the next read.
    await client.invalidateQueries({ ...filter, refetchType: "none" });
  }
}

function catalogRowMatchesLane(row: ProjectSessionCatalogRows["rows"][number], lane: CatalogLane) {
  // Core says whether the chat is in a built-in place; which Section it is in otherwise is unsaid.
  return row.listed && laneListsChat(lane, row.summary, row.builtin ? null : undefined);
}

function applyCatalogRows(
  client: QueryClient,
  key: QueryKey,
  lane: CatalogLane,
  rows: ProjectSessionCatalogRows,
  observation: boolean,
): Promise<void> | undefined {
  const window = client.getQueryData<ProjectSessionSummaryWindow>(key);
  if (!window?.items) {
    const loading = client.getQueryCache().find({ queryKey: key, exact: true })?.promise;
    return loading?.then(
      () => {
        if (client.getQueryData<ProjectSessionSummaryWindow>(key)?.items) {
          return applyCatalogRows(client, key, lane, rows, observation);
        }
      },
      () => undefined,
    );
  }
  if (rows.projectionRevision < window.projectionRevision) return;
  const currentById = new Map(window.items.map((row) => [row.id, row]));
  const order = lane.input.order ?? "activity";
  const patches: ProjectSessionSummary[] = [];
  for (const row of rows.rows) {
    const { summary } = row;
    const current = currentById.get(summary.id);
    const included = catalogRowMatchesLane(row, lane);
    if (!included && current) {
      return refreshCatalogHead(client, key, lane, rows.projectionRevision);
    }
    if (!included) continue;
    if (lane.input.query && !observation) {
      // Core owns Unicode search and its exact count. A changed search term may
      // alter membership, including beyond the cached prefix.
      if (
        !current ||
        current.displayTitle !== summary.displayTitle ||
        current.thread?.threadPreview !== summary.thread?.threadPreview
      ) {
        return refreshCatalogHead(client, key, lane, rows.projectionRevision);
      }
    }
    if (lane.input.query && !current) continue;
    if (current || withinProjectSessionSummaryWindow(window, summary, order)) patches.push(summary);
  }
  client.setQueryData<ProjectSessionSummaryWindow>(key, (current) =>
    current === window
      ? patchProjectSessionSummaryWindow(window, patches, rows.projectionRevision, order)
      : undefined,
  );
}

export function invalidatePageChatScope(client: QueryClient, pageId: string): Promise<void> {
  const prefix = queryKeys.pageChats.all();
  return client.invalidateQueries({
    queryKey: prefix,
    predicate: (query) => {
      const [family, ...coordinates] = query.queryKey.slice(prefix.length);
      return family === "activity" ? coordinates.includes(pageId) : coordinates[0] === pageId;
    },
  });
}

export async function invalidateProjectSessionScope(
  client: QueryClient,
  event: ProjectSessionsChangeEvent,
): Promise<void> {
  const unversioned = !event.catalog;
  const change = event.catalog ?? { kind: "structure", revision: 0, pageIds: [], threadIds: [] };
  const catalog = client.getQueryCache();
  const catalogKey = [...queryKeys.projectSessions.all(), "summaries"];
  const changedPlaces = event.summaryScopes.flatMap((scope) =>
    scope.kind === "project" ? [scope.projectId] : scope.kind === "projectless" ? [null] : [],
  );
  const projectIds = new Set(changedPlaces);
  const everyScope = event.summaryScopes.some((scope) => scope.kind === "all");
  const everyId = event.detailInvalidation.kind === "all";
  const sessionIds = new Set(
    event.detailInvalidation.kind === "sessions" ? event.detailInvalidation.sessionIds : [],
  );
  const structural = change.kind === "structure";
  const observation = change.kind === "observation";
  const lanes = [
    ...catalog.findAll({ queryKey: catalogKey }),
    ...catalog.findAll({ queryKey: queryKeys.projectSessions.librarySummariesAll() }),
  ]
    .map((query) => ({ key: query.queryKey, lane: catalogLane(query.queryKey) }))
    .filter(({ lane }) => everyScope || changedPlaces.some((id) => laneIncludesProject(lane, id)));
  const sidePrefix = [...queryKeys.projectSessions.all(), "sideChats"];
  const pageChats = catalog.findAll({ queryKey: queryKeys.pageChats.all() }).flatMap((query) => {
    const coordinates = pageChatQueryCoordinates(query.queryKey);
    return coordinates ? [{ query, ...coordinates }] : [];
  });
  // A commit names the Pages whose chats or work it changed. Rows serve the lists shown elsewhere:
  // a Page's chats patched in place, and, unless only execution changed, the counts of the Pages
  // a chat is linked to.
  const changedPages = new Set(change.pageIds);
  const wantsRelations =
    pageChats.some(
      ({ query, family, pageId }) =>
        query.isActive() &&
        !changedPages.has(pageId) &&
        (family === "activity"
          ? !observation
          : windowListsSession(query.state.data as PageChatWindows | undefined, sessionIds)),
    ) ||
    (!observation && catalog.findAll({ queryKey: sidePrefix, type: "active" }).length > 0);
  const wantsTail = lanes.some(
    ({ key, lane }) =>
      !lane.input.query &&
      client.getQueryCache().find({ queryKey: key, exact: true })?.isActive() &&
      client.getQueryData<ProjectSessionSummaryWindow>(key)?.hasLoadedContinuation,
  );
  const readRows =
    !unversioned &&
    sessionIds.size > 0 &&
    ((!structural && lanes.length > 0) ||
      (structural && !everyId && wantsTail) ||
      wantsRelations ||
      (!structural &&
        [...sessionIds].some((id) =>
          catalog.find({ queryKey: queryKeys.projectSessions.detail(id), exact: true }),
        )));
  let rows: ProjectSessionCatalogRows | undefined;
  if (readRows) {
    try {
      const ids = [...sessionIds].sort((left, right) => left.localeCompare(right));
      const chunks = Array.from({ length: Math.ceil(ids.length / 64) }, (_, index) =>
        invokeRendererQuery(
          "workspace:tasks:rows",
          ids.slice(index * 64, index * 64 + 64),
          change.revision,
        ),
      );
      const reads = await Promise.all(chunks);
      rows = {
        // A batch covers only the conveyed IDs. Its fence is the observed event revision.
        projectionRevision: change.revision,
        rows: reads.flatMap((read) => read.rows),
      };
      if (reads.some((read) => read.projectionRevision < change.revision)) rows = undefined;
    } catch {
      // The affected scopes can recover with an authoritative first page.
    }
  }

  // Lists keep their order of changes, so the next batch waits for these. Every other read below
  // refreshes in the background and never holds a later change back.
  const catalogWork: Array<Promise<unknown> | undefined> = [];
  const structuralRows = structural && rows && { ids: sessionIds, rows: rows.rows };
  for (const { key, lane } of lanes) {
    catalogWork.push(
      structural || !rows
        ? refreshCatalogHead(
            client,
            key,
            lane,
            change.revision,
            unversioned,
            structuralRows || undefined,
          )
        : applyCatalogRows(client, key, lane, rows, observation),
    );
  }

  const everyPage =
    everyId ||
    (unversioned && event.changeType === "link") ||
    (structural && sessionIds.size === 0 && event.summaryScopes.length > 0);
  // Without complete rows, any Page's counts may include a changed chat.
  const unknownPages = (readRows && !rows) || rows?.rows.some((row) => row.hasMorePages);
  const linkedPages = new Set(rows?.rows.flatMap((row) => row.pageIds) ?? []);
  const rowsById = new Map(rows?.rows.map((row) => [row.summary.id, row]) ?? []);
  const linkedIn = (item: { sessionId: string }) => sessionIds.has(item.sessionId);
  const stalePageChats = new Set<string>();
  for (const { query, family, pageId } of pageChats) {
    if (everyPage || changedPages.has(pageId)) {
      stalePageChats.add(query.queryHash);
    } else if (family === "activity") {
      const summary = query.state.data as PageChatActivitySummary | undefined;
      if (
        !observation &&
        (unknownPages || linkedPages.has(pageId) || activityNamesSession(summary, sessionIds))
      )
        stalePageChats.add(query.queryHash);
    } else {
      const windows = query.state.data as PageChatWindows | undefined;
      if (windows && windowListsSession(windows, sessionIds)) {
        const includeArchived = query.queryKey.at(-2) === true;
        // A read already on its way may predate this change, so it is read again instead.
        const patched =
          rows &&
          query.state.fetchStatus === "idle" &&
          patchPageChatWindows(windows, pageId, includeArchived, sessionIds, rowsById);
        if (!patched) stalePageChats.add(query.queryHash);
        else if (patched !== windows) client.setQueryData(query.queryKey, patched);
      } else if (!observation && linkedPages.has(pageId)) {
        stalePageChats.add(query.queryHash);
      }
    }
  }
  if (stalePageChats.size > 0)
    void client.invalidateQueries({
      queryKey: queryKeys.pageChats.all(),
      predicate: (query) => stalePageChats.has(query.queryHash),
    });

  if (!observation) {
    const projectPrefix = queryKeys.projectActivity.all();
    const identityPrefix = queryKeys.conversationIdentity.all();
    const threadIds = new Set([
      ...change.threadIds,
      ...(rows?.rows.flatMap(({ summary }) => (summary.thread ? [summary.thread.threadId] : [])) ??
        []),
    ]);
    const sideRows = new Map(
      rows?.rows.flatMap(({ summary, sideChat }) =>
        sideChat ? [[summary.id, { summary, sideChat }] as const] : [],
      ),
    );
    const sideSources = new Set([...sideRows.values()].map(({ sideChat }) => sideChat.sourceId));
    void client.invalidateQueries({
      queryKey: projectPrefix,
      predicate: (query) =>
        everyScope ||
        projectIds.has(null) ||
        query.queryKey
          .slice(projectPrefix.length + 1)
          .some((id) => typeof id === "string" && projectIds.has(id)),
    });
    void client.invalidateQueries({
      queryKey: identityPrefix,
      predicate: (query) => {
        const data = query.state.data as ConversationIdentity | null | undefined;
        const threadId = query.queryKey[identityPrefix.length];
        return (
          everyId ||
          (typeof threadId === "string" && threadIds.has(threadId)) ||
          (data?.sessionId != null && sessionIds.has(data.sessionId))
        );
      },
    });
    for (const query of catalog.findAll({ queryKey: sidePrefix })) {
      const data = query.state.data as InfiniteData<SessionSideChatWindow> | undefined;
      const sourceId = query.queryKey[sidePrefix.length] as string;
      const hasChangedChild = data?.pages.some((page) => page.items.some(linkedIn));
      if (
        everyId ||
        (structural && (sessionIds.has(sourceId) || sideSources.has(sourceId) || hasChangedChild))
      ) {
        void client.invalidateQueries({ queryKey: query.queryKey, exact: true });
        continue;
      }
      if (!hasChangedChild || !data) continue;
      // A list nobody shows reads no rows; it reads its changed side chats again when shown,
      // since their titles and unread replies lead from a chat to them.
      if (
        data.pages.some((page) =>
          page.items.some((item) => linkedIn(item) && !sideRows.has(item.sessionId)),
        )
      ) {
        void client.invalidateQueries({ queryKey: query.queryKey, exact: true });
        continue;
      }
      client.setQueryData<InfiniteData<SessionSideChatWindow>>(query.queryKey, {
        ...data,
        pages: data.pages.map((page) => ({
          ...page,
          items: page.items.map((item) => {
            const patch = sideRows.get(item.sessionId);
            return patch
              ? {
                  ...item,
                  displayTitle: patch.sideChat.title,
                  updatedAt: patch.summary.updatedAt,
                  unread: patch.summary.unread,
                }
              : item;
          }),
        })),
      });
    }
  }

  for (const id of sessionIds) {
    const key = queryKeys.projectSessions.detail(id);
    const current = client.getQueryData<ProjectSession | null>(key);
    const summary = rowsById.get(id)?.summary;
    if (
      current &&
      summary &&
      !structural &&
      current.thread?.threadId === summary.thread?.threadId
    ) {
      client.setQueryData<ProjectSession>(key, {
        ...current,
        ...summary,
        thread: current.thread && summary.thread ? { ...current.thread, ...summary.thread } : null,
      });
    } else if (!observation || !rows) {
      void client.invalidateQueries({ queryKey: key, exact: true });
    }
    void client.invalidateQueries({ queryKey: queryKeys.agentRuntime.memberActionsOf(id) });
    if (!observation) {
      void client.invalidateQueries({
        queryKey: queryKeys.projectSessions.start(id),
        exact: true,
      });
      void client.invalidateQueries({
        queryKey: queryKeys.projectSessions.waits(id),
        exact: true,
      });
    }
  }

  if (everyId) {
    for (const family of ["detail", "start", "waits"]) {
      void client.invalidateQueries({ queryKey: [...queryKeys.projectSessions.all(), family] });
    }
    void client.invalidateQueries({ queryKey: queryKeys.agentRuntime.memberActionsAll() });
  }
  await Promise.all(catalogWork);
}

/** Window notifications can arrive in bursts. Keep structural scopes separate from row work. */
export async function applyProjectSessionChangeBatch(
  client: QueryClient,
  events: readonly ProjectSessionsChangeEvent[],
): Promise<void> {
  for (const kind of ["unversioned", "structure", "rows", "observation"] as const) {
    const group = events.filter((event) => (event.catalog?.kind ?? "unversioned") === kind);
    if (group.length === 0) continue;
    if (kind === "unversioned") {
      await Promise.all(group.map((event) => invalidateProjectSessionScope(client, event)));
    } else {
      await invalidateProjectSessionScope(client, mergeProjectSessionChanges(group));
    }
  }
}
