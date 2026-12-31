import {
  outgoingMessageOwner,
  selectOutgoingMessage,
} from "@/features/conversation-launch/outgoing-message-owner";
import type { ChatSnoozeRequest } from "../../shared/chat-snooze";
import { NEW_CHAT_TITLE } from "../../shared/session-title";
import type { HomeScopeFilter } from "../../shared/home-scope";
import { getIntl } from "@/lib/i18n";
import type { ChatSearchReveal } from "./chat-search-reveal";
import { runWithCleanup } from "./run-with-cleanup";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { dispatchWorkbenchCodexNavigation } from "../features/local-conversation/use-workbench-codex-navigation";
import { useQueries, useQuery, useQueryClient, type QueryKey } from "@tanstack/react-query";
import type {
  Project,
  ProjectSession,
  ProjectSessionStart,
  ProjectSessionForkInput,
  ProjectSessionForkResult,
  ProjectSessionSummary,
  ProjectSessionSummaryWindow,
  ProjectSessionSummaryWindowInput,
  ProjectSessionPlacement,
} from "../../shared/types";
import type { WorkbenchLocation } from "../../shared/workbench-layout";
import { getWorkbenchSceneReturnLocation } from "../../shared/workbench-layout";
import {
  enforceWorkbenchSessionReviewEligibility,
  makeWorkbenchSceneKey,
  materializeInitialWorkbenchScene,
  type WorkbenchSceneOwner,
  type WorkbenchSceneSnapshot,
} from "../../shared/workbench-scene";
import {
  getCachedProjectSessionDetail,
  prefetchProjectSessionDetail,
  presentChatIntents,
  presentReviewDecisions,
  readCurrentProjectSessionDetail,
  seedProjectSessionDetail,
} from "./project-session-query-cache";
import {
  loadNextProjectSessionSummaryWindow,
  normalizeProjectSessionSummaryQuery,
  preferNewestProjectSessionSummaryWindow,
  PROJECT_SESSION_SUMMARY_PAGE_SIZE,
  readProjectSessionSummaryWindowThrough,
} from "./project-session-summary-window";
import {
  librarySessionSummariesQueryOptions,
  projectSessionDetailQueryOptions,
  projectSessionStartQueryOptions,
  projectSessionSummariesQueryOptions,
} from "./query-options";
import { queryKeys } from "./query-keys";
import { librarySessionSummaryLaneInput } from "./session-summary-lanes";
import { useReviewDecisions } from "./page-accept-undo";
import type { ReviewDecisions } from "./review-decision";
import {
  createDraftSession,
  presentWorkbenchSession,
  projectSessionSummaryToDomain,
  type WorkbenchSessionPresentation,
  type WorkbenchSessionRenderProjection,
} from "./workbench-session-presentation";
import type { WorkbenchSessionCatalogEntry } from "./workbench-window-state";
import type { WorkbenchWindowOwner } from "./workbench-window-owner";
import { workspaceSessionCommands } from "./workspace-catalog-commands";
import {
  archiveChat,
  renameChat,
  setChatPinned,
  setChatSnooze,
  setChatsSettled,
  setChatUnread,
  unarchiveChat,
  type SectionPlaces,
} from "./workspace-chat-actions";
import { presentChatDetail, useWorkspaceIntents, type WorkspaceIntents } from "./workspace-intents";
import { agentRuntimeRuntime } from "./agent-runtime-runtime";
import { createUuidV7 } from "../../shared/uuid-v7";
import {
  ensureWorkbenchThreadSession,
  forkWorkbenchSession,
  listWorkbenchSessions,
} from "./workbench-session-runtime";

const PROJECTLESS_SCOPE_KEY = "__projectless__";

/** Where a selected Session appears: its Home scene by default, or in place within Automations. */
export type WorkbenchSessionPlacement =
  | { readonly scheduledPath: string }
  | { readonly reveal: ChatSearchReveal };

export interface WorkbenchSessionCatalogWindowPort {
  readonly location: WorkbenchLocation;
  readonly scenesByOwnerKey: Readonly<Record<string, WorkbenchSceneSnapshot>>;
  readonly setScene: (
    owner: WorkbenchSceneOwner,
    update:
      | WorkbenchSceneSnapshot
      | ((previous: WorkbenchSceneSnapshot | undefined) => WorkbenchSceneSnapshot),
    options?: { readonly recordHistory?: boolean },
  ) => void;
  readonly selectSession: (
    session: WorkbenchSessionCatalogEntry,
    reveal?: ChatSearchReveal,
  ) => void;
  readonly presentAutomationSession: (input: {
    readonly path: string;
    readonly session: WorkbenchSessionCatalogEntry;
  }) => void;
  readonly selectProject: (projectId: string | null) => void;
  readonly reconcileMissingSession: (sessionId: string) => void;
  readonly reconcileSessionProject: (sessionId: string, projectId: string) => void;
  readonly inheritForkedScene: WorkbenchWindowOwner["inheritForkedScene"];
}

export interface UseWorkbenchSessionCatalogInput {
  readonly projects: readonly Project[];
  readonly expandedProjectIds: ReadonlySet<string>;
  readonly window: WorkbenchSessionCatalogWindowPort;
}

export type WorkbenchSessionCollectionState =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | {
      readonly kind: "ready";
      readonly refreshing: boolean;
      readonly refreshError: string | null;
    }
  | { readonly kind: "error"; readonly message: string };

export interface WorkbenchSessionCollection {
  readonly presentations: readonly WorkbenchSessionPresentation[];
  readonly projections: readonly WorkbenchSessionRenderProjection[];
  readonly projectionRevision: number | null;
  readonly totalCount: number | null;
  readonly state: WorkbenchSessionCollectionState;
  readonly hasMore: boolean;
}

/**
 * Why an unattached chat has not run yet. Once attached, stop observing the start entirely: a
 * disabled query still exposes cached notices. A draft exists only in this window, so Core has no
 * start for it.
 */
export function useSessionStart(
  session: ProjectSession,
  { hasSummary = false, draft = false } = {},
): ProjectSessionStart | null {
  const attached = hasSummary || session.executionRef != null || session.thread != null;
  const queries = attached || draft ? [] : [projectSessionStartQueryOptions(session.id)];
  const [start] = useQueries({ queries });
  return start?.data ?? null;
}

export function projectSessionProjectionsByProject(
  collections: Readonly<Record<string, WorkbenchSessionCollection>>,
): Record<string, WorkbenchSessionRenderProjection[]> {
  return Object.fromEntries(
    Object.entries(collections).map(([projectId, collection]) => [
      projectId,
      [...collection.projections],
    ]),
  );
}

interface WorkbenchSessionSummaryQueryState {
  readonly data: ProjectSessionSummaryWindow | undefined;
  readonly error: unknown;
  readonly isFetching: boolean;
}

function isAvailableDraft(session: ProjectSession): boolean {
  if (session.archived || session.executionRef || session.thread) return false;
  return !selectOutgoingMessage(outgoingMessageOwner.getSnapshot(), {
    sessionId: session.id,
    projectId: session.projectId,
    threadId: null,
  });
}

interface OpeningDraft {
  readonly session: ProjectSession;
  readonly provisional: boolean;
  readonly confirmation: Promise<ProjectSession>;
}

export interface WorkbenchSessionCatalog {
  readonly activeProject: Project | null;
  readonly activeProjectId: string | null;
  readonly activeSessionId: string | null;
  readonly active: WorkbenchSessionPresentation | null;
  readonly activeProjection: WorkbenchSessionRenderProjection | null;
  readonly collectionsByProject: Readonly<Record<string, WorkbenchSessionCollection>>;
  readonly projectlessCollection: WorkbenchSessionCollection;
  readonly selectedDetailReady: boolean;
  readonly selectedDetailError: string | null;
  readonly resolveScene: (
    session: ProjectSession | ProjectSessionSummary,
  ) => WorkbenchSceneSnapshot;
  readonly resolveDefaultDatabaseViewId: (projectId: string | null) => string | null;
  readonly findById: (sessionId: string) => WorkbenchSessionPresentation | null;
  readonly findByThreadId: (threadId: string) => WorkbenchSessionPresentation | null;
  readonly select: (
    session: ProjectSession | WorkbenchSessionPresentation,
    placement?: WorkbenchSessionPlacement,
  ) => void;
  readonly selectProject: (projectId: string | null) => void;
  readonly refresh: (projectId: string | null) => Promise<readonly WorkbenchSessionPresentation[]>;
  readonly refreshThrough: (
    projectId: string | null,
    projectionRevision: number,
  ) => Promise<ProjectSessionSummaryWindow>;
  readonly retryCollection: (projectId: string | null) => Promise<void>;
  readonly loadMore: (projectId: string | null) => Promise<void>;
  readonly seed: (session: ProjectSession | null | undefined) => void;
  readonly prefetch: (sessionId: string) => Promise<ProjectSession | null>;
  readonly readCurrent: (sessionId: string) => Promise<ProjectSession | null>;
  readonly place: (sessionId: string, placement: ProjectSessionPlacement) => Promise<void>;
  /*
   * Each of these shows at once in every list and in the open chat, and settles with Core's
   * answer. A refused one is taken back before it rejects.
   */
  readonly setSnooze: (
    session: ProjectSession,
    snooze: ChatSnoozeRequest | null,
  ) => Promise<ProjectSession | null>;
  readonly markUnread: (
    session: ProjectSession,
    unread: boolean,
    recordWithOwner?: () => Promise<void>,
  ) => Promise<ProjectSession | null>;
  /** Settles the chat for this Member, or reopens it. */
  readonly setSettled: (
    sessionIds: readonly string[],
    settled: boolean,
    returnTo?: SectionPlaces,
  ) => Promise<readonly string[]>;
  readonly setPinned: (session: ProjectSession, pinned: boolean) => Promise<ProjectSession | null>;
  readonly rename: (session: ProjectSession, title: string) => Promise<ProjectSession | null>;
  readonly archive: (session: ProjectSession) => Promise<void>;
  readonly unarchive: (session: ProjectSession, returnTo?: SectionPlaces) => Promise<void>;
  /*
   * Creating a chat resolves once its commit lands, with its detail seeded for selection. Chat
   * lists catch up through Core's Session change events instead of a read the creator waits on.
   */
  readonly ensureThreadSession: (threadId: string) => Promise<ProjectSession | null>;
  /** Shows a known draft or the proposed Session immediately, outside the durable lists. */
  readonly openDefaultDraft: (projectId: string | null) => OpeningDraft;
  readonly ensureDefaultDraft: (projectId: string | null) => Promise<WorkbenchSessionPresentation>;
  readonly claimDraft: (sessionId: string, title: string) => Promise<WorkbenchSessionPresentation>;
  readonly createOrdinarySession: (
    projectId: string | null,
    noThreadFallbackTitle?: string,
    initialPageIds?: readonly string[],
  ) => Promise<WorkbenchSessionPresentation>;
  readonly fork: (
    session: ProjectSession,
    input: ProjectSessionForkInput & {
      readonly sourceThreadId?: string;
    },
  ) => Promise<ProjectSessionForkResult>;
}

function scopeKey(projectId: string | null): string {
  return projectId ?? PROJECTLESS_SCOPE_KEY;
}

function sessionCollectionErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  return getIntl().formatMessage({
    id: "lib.useWorkbenchSessionCatalog.loadChatsFailed",
    defaultMessage: "Couldn’t load chats",
  });
}

/**
 * One list's rows with how far its read has got. What the reader just did to its chats, and the
 * reviews they accepted, show in it before Core lists them.
 */
function buildSessionCollection(
  queryKey: QueryKey,
  rawQuery: WorkbenchSessionSummaryQueryState | undefined,
  intents: WorkspaceIntents,
  decisions: ReviewDecisions,
  presentSummary: (summary: ProjectSessionSummary) => WorkbenchSessionPresentation,
): WorkbenchSessionCollection {
  const query = rawQuery?.data
    ? {
        ...rawQuery,
        data: presentReviewDecisions(
          queryKey,
          presentChatIntents(queryKey, rawQuery.data, intents),
          decisions,
        ),
      }
    : rawQuery;
  const presentations = (query?.data?.items ?? []).map(presentSummary);
  const projections = presentations.map(presentWorkbenchSession);

  if (!query) {
    return {
      presentations,
      projections,
      projectionRevision: null,
      totalCount: null,
      state: { kind: "idle" },
      hasMore: false,
    };
  }

  if (query.data !== undefined) {
    return {
      presentations,
      projections,
      projectionRevision: query.data.projectionRevision,
      totalCount: query.data.totalCount,
      state: {
        kind: "ready",
        refreshing: query.isFetching,
        refreshError: query.error ? sessionCollectionErrorMessage(query.error) : null,
      },
      hasMore: query.data.hasMore,
    };
  }

  if (query.error) {
    return {
      presentations,
      projections,
      projectionRevision: null,
      totalCount: null,
      state: {
        kind: "error",
        message: sessionCollectionErrorMessage(query.error),
      },
      hasMore: false,
    };
  }

  return {
    presentations,
    projections,
    projectionRevision: null,
    totalCount: null,
    state: { kind: "loading" },
    hasMore: false,
  };
}

export type WorkbenchSessionCollections = Pick<
  WorkbenchSessionCatalog,
  | "collectionsByProject"
  | "projectlessCollection"
  | "refresh"
  | "refreshThrough"
  | "retryCollection"
  | "loadMore"
>;

/** Independent paging windows for general chat pickers and built-in sidebar lanes. */
export function useWorkbenchSessionCollections({
  projects,
  expandedProjectIds,
  activeProjectId,
  resolveScene,
  placementScope,
  order = "activity",
  lifecycle = "all",
}: {
  projects: readonly Project[];
  expandedProjectIds: ReadonlySet<string>;
  activeProjectId: string | null;
  resolveScene: WorkbenchSessionCatalog["resolveScene"];
  placementScope: NonNullable<ProjectSessionSummaryWindowInput["placementScope"]>;
  order?: NonNullable<ProjectSessionSummaryWindowInput["order"]>;
  /** The sidebar lists only chats still open for the reader; pickers list every chat. */
  lifecycle?: NonNullable<ProjectSessionSummaryWindowInput["lifecycle"]>;
}): WorkbenchSessionCollections {
  const queryClient = useQueryClient();
  const projectScopeIds = useMemo(
    () => [
      ...projects
        .filter((project) => expandedProjectIds.has(project.id) || project.id === activeProjectId)
        .map((project) => project.id),
      null,
    ],
    [activeProjectId, expandedProjectIds, projects],
  );

  const summaryState = useQueries({
    queries: projectScopeIds.map((projectId) =>
      projectSessionSummariesQueryOptions(projectId, placementScope, order, lifecycle),
    ),
    combine: (results) => ({
      queriesByScope: Object.fromEntries(
        results.map((result, index) => [
          scopeKey(projectScopeIds[index] ?? null),
          {
            data: result.data,
            error: result.error,
            isFetching: result.isFetching,
          },
        ]),
      ) as Record<string, WorkbenchSessionSummaryQueryState>,
    }),
  });
  const loadInFlightRef = useRef<Set<string>>(new Set());

  const presentSummary = useCallback(
    (summary: ProjectSessionSummary): WorkbenchSessionPresentation => {
      const detail = getCachedProjectSessionDetail(queryClient, summary.id);
      const domain = projectSessionSummaryToDomain(summary, detail ?? undefined);
      return {
        domain,
        scene: resolveScene(domain),
      };
    },
    [queryClient, resolveScene],
  );

  const intents = useWorkspaceIntents();
  const decisions = useReviewDecisions();
  const buildCollection = useCallback(
    (projectId: string | null): WorkbenchSessionCollection =>
      buildSessionCollection(
        queryKeys.projectSessions.summaries(projectId, placementScope, order, lifecycle),
        summaryState.queriesByScope[scopeKey(projectId)],
        intents,
        decisions,
        presentSummary,
      ),
    [
      decisions,
      intents,
      lifecycle,
      order,
      placementScope,
      presentSummary,
      summaryState.queriesByScope,
    ],
  );
  const collectionsByProject = useMemo<Record<string, WorkbenchSessionCollection>>(
    () => Object.fromEntries(projects.map((project) => [project.id, buildCollection(project.id)])),
    [buildCollection, projects],
  );
  const projectlessCollection = useMemo(() => buildCollection(null), [buildCollection]);
  const refreshThrough = useCallback(
    async (
      projectId: string | null,
      projectionRevision: number,
    ): Promise<ProjectSessionSummaryWindow> => {
      const queryKey = queryKeys.projectSessions.summaries(
        projectId,
        placementScope,
        order,
        lifecycle,
      );
      const canonical = await readProjectSessionSummaryWindowThrough({
        previousItemCount: () =>
          queryClient.getQueryData<ProjectSessionSummaryWindow>(queryKey)?.items.length ?? 0,
        projectionRevision,
        read: async (after, first) =>
          await listWorkbenchSessions(projectId, {
            first,
            placementScope,
            order,
            lifecycle,
            ...(after === null ? {} : { after }),
          }),
      });
      const installed = queryClient.setQueryData<ProjectSessionSummaryWindow>(queryKey, (current) =>
        preferNewestProjectSessionSummaryWindow(current, canonical),
      );
      return installed ?? canonical;
    },
    [lifecycle, order, placementScope, queryClient],
  );
  const refresh = useCallback(
    async (projectId: string | null): Promise<readonly WorkbenchSessionPresentation[]> => {
      const key = queryKeys.projectSessions.summaries(projectId, placementScope, order, lifecycle);
      const head = await listWorkbenchSessions(projectId, {
        first: PROJECT_SESSION_SUMMARY_PAGE_SIZE,
        placementScope,
        order,
        lifecycle,
      });
      const installed = queryClient.setQueryData<ProjectSessionSummaryWindow>(key, (current) =>
        preferNewestProjectSessionSummaryWindow(current, head),
      );
      return (installed ?? head).items.map(presentSummary);
    },
    [lifecycle, order, placementScope, presentSummary, queryClient],
  );
  const retryCollection = useCallback(
    async (projectId: string | null): Promise<void> => {
      await queryClient.refetchQueries({
        queryKey: queryKeys.projectSessions.summaries(projectId, placementScope, order, lifecycle),
        exact: true,
      });
    },
    [lifecycle, order, placementScope, queryClient],
  );

  const loadMore = useCallback(
    async (projectId: string | null): Promise<void> => {
      const key = `${scopeKey(projectId)}:${placementScope}:${order}:${lifecycle}`;
      if (loadInFlightRef.current.has(key)) return;

      const queryKey = queryKeys.projectSessions.summaries(
        projectId,
        placementScope,
        order,
        lifecycle,
      );
      loadInFlightRef.current.add(key);
      await runWithCleanup(
        () =>
          loadNextProjectSessionSummaryWindow(queryClient, queryKey, (after, first) =>
            listWorkbenchSessions(projectId, { after, first, placementScope, order, lifecycle }),
          ),
        {
          cleanup: () => {
            loadInFlightRef.current.delete(key);
          },
        },
      );
    },
    [lifecycle, order, placementScope, queryClient],
  );

  return {
    collectionsByProject,
    projectlessCollection,
    refresh,
    refreshThrough,
    retryCollection,
    loadMore,
  };
}

export interface WorkbenchLibrarySessionLane {
  readonly collection: WorkbenchSessionCollection;
  readonly loadingMore: boolean;
  readonly loadMoreFailed: boolean;
  readonly loadMore: () => Promise<void>;
  readonly retry: () => Promise<void>;
}

const IDLE_LIBRARY_SESSION_COLLECTION: WorkbenchSessionCollection = {
  presentations: [],
  projections: [],
  projectionRevision: null,
  totalCount: null,
  state: { kind: "idle" },
  hasMore: false,
};

/**
 * Reads the Member's open or settled chats in the places Home shows.
 * A hidden lane does not fetch.
 */
export function useWorkbenchLibrarySessionLane({
  filter,
  order,
  lifecycle,
  enabled,
  resolveScene,
  query: queryText,
}: {
  filter: HomeScopeFilter;
  order: NonNullable<ProjectSessionSummaryWindowInput["order"]>;
  lifecycle: NonNullable<ProjectSessionSummaryWindowInput["lifecycle"]>;
  enabled: boolean;
  resolveScene: WorkbenchSessionCatalog["resolveScene"];
  query?: string | null;
}): WorkbenchLibrarySessionLane {
  const queryClient = useQueryClient();
  const search = normalizeProjectSessionSummaryQuery(queryText);
  const options = useMemo(
    () => librarySessionSummariesQueryOptions(filter, order, lifecycle, search),
    [filter, order, lifecycle, search],
  );
  const { queryKey } = options;
  const scopeKey = JSON.stringify(queryKey[4]);
  // A searchable lane keeps its last rows while the next search in this scope reads.
  const query = useQuery({
    ...options,
    enabled,
    placeholderData:
      queryText === undefined
        ? undefined
        : (previous, previousQuery) =>
            JSON.stringify(previousQuery?.queryKey[4]) === scopeKey ? previous : undefined,
  });
  const laneKey = JSON.stringify(queryKey);
  const loadingRef = useRef(new Set<string>());
  const [continuations, setContinuations] = useState<ReadonlyMap<string, "loading" | number>>(
    () => new Map(),
  );
  const setContinuation = useCallback(
    (state?: "loading" | number) => {
      setContinuations((previous) => {
        const next = new Map(previous);
        if (state === undefined) next.delete(laneKey);
        else next.set(laneKey, state);
        return next;
      });
    },
    [laneKey],
  );
  const presentSummary = useCallback(
    (summary: ProjectSessionSummary): WorkbenchSessionPresentation => {
      const detail = getCachedProjectSessionDetail(queryClient, summary.id);
      const domain = projectSessionSummaryToDomain(summary, detail ?? undefined);
      return { domain, scene: resolveScene(domain) };
    },
    [queryClient, resolveScene],
  );
  const intents = useWorkspaceIntents();
  const decisions = useReviewDecisions();
  const collection = useMemo(
    () =>
      enabled
        ? buildSessionCollection(
            queryKey,
            { data: query.data, error: query.error, isFetching: query.isFetching },
            intents,
            decisions,
            presentSummary,
          )
        : IDLE_LIBRARY_SESSION_COLLECTION,
    [
      decisions,
      enabled,
      intents,
      presentSummary,
      query.data,
      query.error,
      query.isFetching,
      queryKey,
    ],
  );
  const loadMore = useCallback(async (): Promise<void> => {
    if (!enabled || loadingRef.current.has(laneKey)) return;
    if (!queryClient.getQueryData<ProjectSessionSummaryWindow>(queryKey)?.nextCursor) return;
    loadingRef.current.add(laneKey);
    setContinuation("loading");
    await runWithCleanup(
      async () => {
        await loadNextProjectSessionSummaryWindow(queryClient, queryKey, (after, first) =>
          listWorkbenchSessions(null, {
            ...librarySessionSummaryLaneInput(filter, order, lifecycle, search),
            after,
            first,
          }),
        );
        setContinuation();
      },
      {
        onError: () => setContinuation(queryClient.getQueryState(queryKey)?.dataUpdatedAt ?? 0),
        cleanup: () => {
          loadingRef.current.delete(laneKey);
        },
      },
    );
  }, [enabled, filter, laneKey, lifecycle, order, queryClient, queryKey, search, setContinuation]);
  const retry = useCallback(async (): Promise<void> => {
    if (!loadingRef.current.has(laneKey)) setContinuation();
    await queryClient.refetchQueries({ queryKey, exact: true });
  }, [laneKey, queryClient, queryKey, setContinuation]);
  const loadingMore = enabled && continuations.get(laneKey) === "loading";
  const loadMoreFailed = enabled && continuations.get(laneKey) === query.dataUpdatedAt;
  return useMemo(
    () => ({ collection, loadingMore, loadMoreFailed, loadMore, retry }),
    [collection, loadingMore, loadMoreFailed, loadMore, retry],
  );
}

export function useWorkbenchSessionCatalog({
  projects,
  expandedProjectIds,
  window,
}: UseWorkbenchSessionCatalogInput): WorkbenchSessionCatalog {
  const queryClient = useQueryClient();
  const sceneLocation = getWorkbenchSceneReturnLocation(window.location);
  const activeProjectId =
    sceneLocation.kind === "project"
      ? sceneLocation.projectId
      : sceneLocation.kind === "session"
        ? sceneLocation.projectContextId
        : null;
  const activeSessionId = sceneLocation.kind === "session" ? sceneLocation.sessionId : null;
  const resolveProjectDefaultDatabaseViewId = useCallback(
    (projectId: string | null): string | null =>
      projectId === null
        ? null
        : (projects.find((project) => project.id === projectId)?.defaultDatabaseViewId ?? null),
    [projects],
  );
  const resolveScene = useCallback(
    (session: ProjectSession | ProjectSessionSummary): WorkbenchSceneSnapshot => {
      const owner = { kind: "session", sessionId: session.id } as const;
      const persisted =
        window.scenesByOwnerKey[
          makeWorkbenchSceneKey({
            kind: "session",
            sessionId: session.id,
          })
        ];
      return enforceWorkbenchSessionReviewEligibility(
        persisted ?? materializeInitialWorkbenchScene(owner),
        Boolean(session.executionRef || session.thread),
      );
    },
    [window.scenesByOwnerKey],
  );

  const {
    collectionsByProject,
    projectlessCollection,
    refresh,
    refreshThrough,
    retryCollection,
    loadMore,
  } = useWorkbenchSessionCollections({
    projects,
    expandedProjectIds,
    activeProjectId,
    resolveScene,
    placementScope: "all",
  });
  const known = useMemo(
    () => [
      ...Object.values(collectionsByProject).flatMap((collection) => collection.presentations),
      ...projectlessCollection.presentations,
    ],
    [collectionsByProject, projectlessCollection.presentations],
  );
  useEffect(() => {
    for (const presentation of known) {
      if (presentation.domain.executionRef || presentation.domain.thread) continue;
      const owner = { kind: "session", sessionId: presentation.domain.id } as const;
      const persisted = window.scenesByOwnerKey[makeWorkbenchSceneKey(owner)];
      if (!persisted) continue;
      const eligible = enforceWorkbenchSessionReviewEligibility(persisted, false);
      if (eligible === persisted) continue;
      window.setScene(owner, eligible, { recordHistory: false });
    }
  }, [known, window]);
  const [openingDrafts, setOpeningDrafts] = useState<readonly OpeningDraft[]>([]);
  const opening = openingDrafts.find((draft) => draft.session.id === activeSessionId);
  const selectedSummaryPresentation = activeSessionId
    ? (known.find((candidate) => candidate.domain.id === activeSessionId) ?? null)
    : null;
  const selectedDetailQuery = useQuery({
    ...projectSessionDetailQueryOptions(activeSessionId ?? ""),
    enabled: activeSessionId !== null && !opening,
  });
  const intents = useWorkspaceIntents();
  const active = useMemo<WorkbenchSessionPresentation | null>(() => {
    if (opening) return { domain: opening.session, scene: resolveScene(opening.session) };
    const read = selectedDetailQuery.data;
    if (read === null) return null;
    const detail = read && presentChatDetail(read, intents);
    if (detail === undefined) return selectedSummaryPresentation;
    return {
      domain: selectedSummaryPresentation
        ? projectSessionSummaryToDomain(selectedSummaryPresentation.domain, detail)
        : detail,
      scene: resolveScene(detail),
    };
  }, [intents, opening, resolveScene, selectedDetailQuery.data, selectedSummaryPresentation]);

  useEffect(() => {
    if (!activeSessionId || opening || selectedDetailQuery.data !== null) return;
    window.reconcileMissingSession(activeSessionId);
  }, [activeSessionId, opening, selectedDetailQuery.data, window]);
  const activeChatProjectId = active?.domain.projectId ?? null;
  useEffect(() => {
    if (!activeSessionId || activeChatProjectId === null || activeChatProjectId === activeProjectId)
      return;
    window.reconcileSessionProject(activeSessionId, activeChatProjectId);
  }, [activeChatProjectId, activeProjectId, activeSessionId, window]);

  useEffect(() => {
    if (!active) return;
    const owner = {
      kind: "session",
      sessionId: active.domain.id,
    } as const;
    const sceneKey = makeWorkbenchSceneKey(owner);
    if (window.scenesByOwnerKey[sceneKey]) return;
    // Materializing a selected Session is part of its arrival. It must not create a duplicate
    // history entry that Back can repeatedly restore and the catalog immediately recreate, nor
    // replace a Scene written since this render, such as a fork's inherited side panel.
    window.setScene(owner, (previous) => previous ?? materializeInitialWorkbenchScene(owner), {
      recordHistory: false,
    });
  }, [active, window]);

  const seed = useCallback(
    (session: ProjectSession | null | undefined) => {
      seedProjectSessionDetail(queryClient, session);
    },
    [queryClient],
  );
  const prefetch = useCallback(
    async (sessionId: string) => await prefetchProjectSessionDetail(queryClient, sessionId),
    [queryClient],
  );
  const setSnooze = useCallback(
    (session: ProjectSession, snooze: ChatSnoozeRequest | null) =>
      setChatSnooze(queryClient, session.id, snooze),
    [queryClient],
  );
  const markUnread = useCallback(
    (session: ProjectSession, unread: boolean, recordWithOwner?: () => Promise<void>) =>
      setChatUnread(queryClient, session.id, unread, recordWithOwner),
    [queryClient],
  );
  const setSettled = useCallback(
    (sessionIds: readonly string[], settled: boolean, returnTo?: SectionPlaces) =>
      setChatsSettled(queryClient, sessionIds, settled, returnTo),
    [queryClient],
  );
  const setPinned = useCallback(
    (session: ProjectSession, pinned: boolean) => setChatPinned(queryClient, session.id, pinned),
    [queryClient],
  );
  const rename = useCallback(
    (session: ProjectSession, title: string) => renameChat(queryClient, session.id, title),
    [queryClient],
  );
  const archive = useCallback(
    (session: ProjectSession) => archiveChat(queryClient, session.id),
    [queryClient],
  );
  const unarchive = useCallback(
    (session: ProjectSession, returnTo?: SectionPlaces) =>
      unarchiveChat(queryClient, session.id, returnTo),
    [queryClient],
  );
  const ensureThreadSession = useCallback(
    async (threadId: string): Promise<ProjectSession | null> => {
      const ensured = await ensureWorkbenchThreadSession(threadId);
      if (!ensured) return null;
      seedProjectSessionDetail(queryClient, ensured);
      return ensured;
    },
    [queryClient],
  );
  // A threadless Session can also be a Page chat or someone else's draft. Only an ensure
  // receipt identifies this Member's default. Always propose a fresh id in case it was claimed.
  const defaultDrafts = useRef(new Map<string | null, { id: string; confirmed: boolean }>());
  const confirmDraft = useCallback(
    async (projectId: string | null, candidateSessionId?: string) => {
      const domain = await workspaceSessionCommands.ensureDefaultDraft(
        projectId,
        candidateSessionId,
      );
      defaultDrafts.current.set(projectId, { id: domain.id, confirmed: true });
      seedProjectSessionDetail(queryClient, domain);
      return domain;
    },
    [queryClient],
  );
  const ensureDefaultDraft = useCallback(
    async (projectId: string | null): Promise<WorkbenchSessionPresentation> => {
      const domain = await confirmDraft(projectId);
      return { domain, scene: resolveScene(domain) };
    },
    [confirmDraft, resolveScene],
  );
  const openDefaultDraft = useCallback(
    (projectId: string | null): OpeningDraft => {
      const prior = defaultDrafts.current.get(projectId);
      const listed = prior?.confirmed
        ? known.find(({ domain }) => domain.id === prior.id)?.domain
        : null;
      // A first send takes its draft before a Thread appears in the catalog.
      const existing =
        listed && listed.projectId === projectId && isAvailableDraft(listed) ? listed : null;
      // Reopening after a failed creation should recover whatever the person typed.
      const candidate = prior?.confirmed === false ? prior.id : createUuidV7();
      if (!existing) defaultDrafts.current.set(projectId, { id: candidate, confirmed: false });
      const draft: OpeningDraft = {
        session: existing ?? createDraftSession(projectId, candidate),
        provisional: !existing,
        confirmation: confirmDraft(projectId, candidate).finally(() => {
          setOpeningDrafts((current) => current.filter((entry) => entry !== draft));
        }),
      };
      setOpeningDrafts((current) => [...current, draft]);
      return draft;
    },
    [confirmDraft, known, setOpeningDrafts],
  );
  const claimDraft = useCallback(
    async (sessionId: string, title: string): Promise<WorkbenchSessionPresentation> => {
      const domain = await workspaceSessionCommands.claimDraft(sessionId, title);
      if (defaultDrafts.current.get(domain.projectId)?.id === sessionId) {
        defaultDrafts.current.delete(domain.projectId);
      }
      seedProjectSessionDetail(queryClient, domain);
      return { domain, scene: resolveScene(domain) };
    },
    [queryClient, resolveScene],
  );
  const createOrdinarySession = useCallback(
    async (
      projectId: string | null,
      noThreadFallbackTitle = NEW_CHAT_TITLE,
      initialPageIds: readonly string[] = [],
    ): Promise<WorkbenchSessionPresentation> => {
      const domain = await workspaceSessionCommands.create({
        projectId,
        noThreadFallbackTitle,
        initialPageIds: [...initialPageIds],
      });
      seedProjectSessionDetail(queryClient, domain);
      return {
        domain,
        scene: resolveScene(domain),
      };
    },
    [queryClient, resolveScene],
  );
  const fork = useCallback(
    async (
      session: ProjectSession,
      input: ProjectSessionForkInput & {
        readonly sourceThreadId?: string;
      },
    ): Promise<ProjectSessionForkResult> => {
      if (session.executionRef) {
        const result = await agentRuntimeRuntime.fork({
          source: {
            sessionId: session.id,
            threadId: input.sourceThreadId ?? session.executionRef.threadId,
          },
          sessionId: createUuidV7(),
          requestId: createUuidV7(),
          acceptedAt: Date.now(),
          environment: input.target === "newWorktree" ? "worktree" : "same-directory",
          runInEnvironmentPath: input.localEnvironmentConfigPath,
          sourceRunId: input.turnId,
        });
        const forked = await readCurrentProjectSessionDetail(result.sessionId);
        if (forked?.executionRef?.threadId !== result.threadId)
          throw new Error("Fork execution binding changed");
        window.inheritForkedScene({
          sourceSessionId: session.id,
          targetSessionId: forked.id,
          relocation: result.relocation,
        });
        seedProjectSessionDetail(queryClient, forked);
        return {
          session: forked,
          threadId: result.threadId,
          composerIntent: {
            prompt: input.message ?? "",
            ...(input.message ? {} : { attachmentMode: "append" }),
            focusNonce: Date.now(),
          },
        };
      }
      if (session.thread && (session.thread.executionHostId ?? "local") === "local")
        throw new Error(
          getIntl().formatMessage({
            id: "lib.useWorkbenchSessionCatalog.missingExecutionOwner",
            defaultMessage:
              "This imported conversation has no execution owner. Open a new chat to continue.",
          }),
        );
      const result = await forkWorkbenchSession(session.id, {
        target: input.target,
        ...(input.turnId === undefined ? {} : { turnId: input.turnId }),
        ...(input.message === undefined ? {} : { message: input.message }),
        ...(input.collaborationMode === undefined
          ? {}
          : { collaborationMode: input.collaborationMode }),
        ...(input.target === "newWorktree"
          ? {
              localEnvironmentConfigPath: input.localEnvironmentConfigPath ?? null,
            }
          : {}),
      });
      if ("pendingWorktreeId" in result) return result;
      window.inheritForkedScene({
        sourceSessionId: session.id,
        targetSessionId: result.session.id,
        relocation: null,
      });
      seedProjectSessionDetail(queryClient, result.session);
      return result;
    },
    [queryClient, window],
  );
  const findById = useCallback(
    (sessionId: string) => known.find((candidate) => candidate.domain.id === sessionId) ?? null,
    [known],
  );
  const place = useCallback(
    async (sessionId: string, placement: ProjectSessionPlacement): Promise<void> => {
      await workspaceSessionCommands.place(sessionId, placement);
      await refreshThrough(
        known.find((session) => session.domain.id === sessionId)?.domain.projectId ?? null,
        0,
      );
    },
    [known, refreshThrough],
  );
  const findByThreadId = useCallback(
    (threadId: string) =>
      known.find((candidate) => candidate.domain.thread?.threadId === threadId) ?? null,
    [known],
  );
  const select = useCallback(
    (
      session: ProjectSession | WorkbenchSessionPresentation,
      placement?: WorkbenchSessionPlacement,
    ) => {
      const domain = "domain" in session ? session.domain : session;
      if (window.location.kind !== "session" || window.location.sessionId !== domain.id)
        dispatchWorkbenchCodexNavigation(domain.thread);
      const entry = { id: domain.id, projectId: domain.projectId };
      if (placement && "scheduledPath" in placement) {
        window.presentAutomationSession({ path: placement.scheduledPath, session: entry });
        return;
      }
      if (placement?.reveal) window.selectSession(entry, placement.reveal);
      else window.selectSession(entry);
    },
    [window],
  );
  const selectProject = useCallback(
    (projectId: string | null) => window.selectProject(projectId),
    [window],
  );

  const activeProjection = useMemo(() => {
    if (!active) return null;
    const session = presentWorkbenchSession(active);
    return opening ? { ...session, draftConfirmation: opening.confirmation } : session;
  }, [active, opening]);
  const selectedDetailQueryError = selectedDetailQuery.error;
  const selectedDetailError =
    selectedDetailQueryError instanceof Error
      ? selectedDetailQueryError.message
      : selectedDetailQueryError
        ? getIntl().formatMessage({
            id: "lib.useWorkbenchSessionCatalog.loadSessionFailed",
            defaultMessage: "Unable to load the selected session",
          })
        : null;
  const selectedDetailReady = activeSessionId === null || !selectedDetailQuery.isPending;

  return {
    activeProject: projects.find((project) => project.id === activeProjectId) ?? null,
    activeProjectId,
    activeSessionId,
    active,
    activeProjection,
    collectionsByProject,
    projectlessCollection,
    selectedDetailReady,
    selectedDetailError,
    resolveScene,
    resolveDefaultDatabaseViewId: resolveProjectDefaultDatabaseViewId,
    findById,
    findByThreadId,
    select,
    selectProject,
    refresh,
    refreshThrough,
    retryCollection,
    loadMore,
    seed,
    prefetch,
    readCurrent: readCurrentProjectSessionDetail,
    place,
    markUnread,
    setSettled,
    setSnooze,
    setPinned,
    rename,
    archive,
    unarchive,
    ensureThreadSession,
    openDefaultDraft,
    ensureDefaultDraft,
    claimDraft,
    createOrdinarySession,
    fork,
  };
}
