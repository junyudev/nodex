import { DEFAULT_CODEX_HOST_ID } from "../../shared/codex-host";
import type { HomeScopeFilter } from "../../shared/home-scope";
import {
  infiniteQueryOptions,
  queryOptions,
  type QueryFunctionContext,
} from "@tanstack/react-query";
import { readDatabaseViewWindow } from "./api";
import { listAvailableFileLinkOpeners } from "./file-system-operations";
import { invokeRendererQuery as invoke } from "./renderer-command";
import { isHostedChat } from "./hosted-chat";
import { queryKeys } from "./query-keys";
import { summarizeProjectBoard } from "./project-board-summary";
import {
  normalizeProjectSessionSummaryQuery,
  readProjectSessionSummaryWindowThrough,
  shareProjectSessionSummaryWindow,
} from "./project-session-summary-window";
import { librarySessionSummaryLaneInput, readSessionSummaryLane } from "./session-summary-lanes";
import type {
  CodexComposerChatGptConversationListResult,
  CodexComposerPlugin,
  CodexComposerSiteListResult,
  CodexComposerSkill,
  AutomationListResponse,
  ProtocolMcpResourceReadResponse,
  ProtocolAppInfo,
  ProtocolExperimentalFeature,
  ProtocolListMcpServerStatusResponse,
  ProjectListOptions,
  Project,
  ProjectActivitySummaryResult,
  PageChatActivitySummary,
  PageChatWindow,
  PageChatWindowInput,
  ProjectWindow,
  ProjectSession,
  ProjectSessionSummaryWindow,
  ProjectSessionSummaryWindowInput,
  WorktreeEnvironmentConfigRecord,
  WorktreeEnvironmentOption,
  WorktreeEnvironmentSettingsSnapshot,
  WorkspaceDirectoryEntriesInput,
  WorkspaceDirectoryEntriesResult,
  WorkspaceFileBinaryReadResult,
  WorkspaceFileMetadata,
  WorkspaceFileMetadataInput,
  WorkspaceFileReadResult,
  WorkspaceFileRequest,
  WorkspaceFileTextReadInput,
} from "./types";
import type { GitRepositoryIdentity } from "../../shared/git-repository-identity";
import type { LocalPathPresentationContext } from "../../shared/local-path-presentation";
import type { CommandKeymapState } from "../../shared/command-keybindings";
import type { ProtocolMcpResourceReadParams } from "../../shared/types";
import type { CodexHooksListInput, CodexHooksListResponse } from "../../shared/codex-hooks";
import { createPageChatActivityReader } from "./page-chat-queries";
import { readPageChatActivitySummaries, readPageChatWindow } from "./page-chat-runtime";

const MCP_CATALOG_STALE_TIME_MS = 5 * 60_000;

export function projectsListQueryOptions(options: ProjectListOptions = {}) {
  const includeArchived = options.includeArchived === true;
  return infiniteQueryOptions({
    queryKey: queryKeys.projects.list(includeArchived),
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }): Promise<ProjectWindow> =>
      (await invoke("projects:list", {
        includeArchived,
        after: pageParam,
        first: 100,
      })) as ProjectWindow,
    getNextPageParam: (window) => window.nextCursor ?? undefined,
  });
}

export function projectDetailQueryOptions(projectId: string) {
  return queryOptions({
    queryKey: queryKeys.projects.detail(projectId),
    queryFn: () => invoke("projects:get", projectId) as Promise<Project | null>,
    staleTime: 30_000,
  });
}

export function projectActivitySummariesQueryOptions(projectIds: readonly string[]) {
  return queryOptions({
    queryKey: queryKeys.projectActivity.summaries(projectIds),
    queryFn: () =>
      invoke("projects:activity-summaries", [
        ...projectIds,
      ]) as Promise<ProjectActivitySummaryResult>,
    staleTime: 30_000,
  });
}

const readPageChatActivity = createPageChatActivityReader(readPageChatActivitySummaries);

/** One Page's linked-chat activity; Pages requested together share bounded Core reads. */
export function pageChatActivitySummaryQueryOptions(pageId: string) {
  return queryOptions({
    queryKey: queryKeys.pageChats.activity(pageId),
    queryFn: (): Promise<PageChatActivitySummary> => readPageChatActivity(pageId),
    staleTime: 30_000,
  });
}

export function pageChatWindowQueryOptions(input: Omit<PageChatWindowInput, "after">) {
  const pageId = input.pageId;
  const includeArchived = input.includeArchived === true;
  const first = input.first ?? 50;
  return infiniteQueryOptions({
    queryKey: queryKeys.pageChats.detail(pageId, includeArchived, first),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }): Promise<PageChatWindow> =>
      readPageChatWindow({
        pageId,
        includeArchived,
        after: pageParam,
        first,
      }),
    getNextPageParam: (window) => window.nextCursor ?? undefined,
    staleTime: 30_000,
  });
}

export function boardByProjectQueryOptions(projectId: string) {
  return queryOptions({
    queryKey: queryKeys.boards.byProject(projectId),
    queryFn: async () =>
      summarizeProjectBoard(await readDatabaseViewWindow(projectId, { first: 50 })),
  });
}

export function projectSessionSummariesQueryOptions(
  projectId: string | null,
  placementScope: NonNullable<ProjectSessionSummaryWindowInput["placementScope"]> = "all",
  order: NonNullable<ProjectSessionSummaryWindowInput["order"]> = "activity",
  lifecycle: NonNullable<ProjectSessionSummaryWindowInput["lifecycle"]> = "all",
) {
  return queryOptions({
    queryKey: queryKeys.projectSessions.summaries(projectId, placementScope, order, lifecycle),
    queryFn: (context) =>
      fetchSessionSummaryWindow(context, projectId, { placementScope, order, lifecycle }),
    ...sessionSummaryCacheOptions,
  });
}

/** One list of chats in the Home scope, for the reader's lifecycle. */
export function librarySessionSummariesQueryOptions(
  filter: HomeScopeFilter,
  order: NonNullable<ProjectSessionSummaryWindowInput["order"]>,
  lifecycle: NonNullable<ProjectSessionSummaryWindowInput["lifecycle"]>,
  query?: string | null,
) {
  const search = normalizeProjectSessionSummaryQuery(query);
  return queryOptions({
    queryKey: queryKeys.projectSessions.librarySummaries(filter, order, lifecycle, search),
    queryFn: (context) =>
      fetchSessionSummaryWindow(
        context,
        null,
        librarySessionSummaryLaneInput(filter, order, lifecycle, search),
      ),
    ...sessionSummaryCacheOptions,
  });
}

const sessionSummaryCacheOptions = {
  structuralSharing: shareProjectSessionSummaryWindow,
  staleTime: 30_000,
};

function fetchSessionSummaryWindow(
  { client, queryKey, signal }: QueryFunctionContext,
  projectId: string | null,
  input: ProjectSessionSummaryWindowInput,
): Promise<ProjectSessionSummaryWindow> {
  return readProjectSessionSummaryWindowThrough({
    previousItemCount: () =>
      client.getQueryData<ProjectSessionSummaryWindow>(queryKey)?.items.length ?? 0,
    read: (after, first) =>
      readSessionSummaryLane(projectId, { ...input, first, ...(after === null ? {} : { after }) }),
    signal,
  });
}

export function projectSessionDetailQueryOptions(sessionId: string) {
  return queryOptions({
    queryKey: queryKeys.projectSessions.detail(sessionId),
    queryFn: () => invoke("project-sessions:get", sessionId) as Promise<ProjectSession | null>,
    staleTime: 30_000,
  });
}

/**
 * What this Member may do in a chat on its Space's host beyond replying, decided by the Space's
 * Core with the rules it applies when the host carries each action out. A chat on this computer
 * belongs to its only Member, who may do all of it.
 */
export function hostedChatMemberActionsQueryOptions(
  sessionId: string | null,
  /** The Runs whose opening message the reader might edit; Core checks at most 200. */
  runIds: readonly string[] = [],
) {
  const latest = runIds.slice(-200);
  return queryOptions({
    queryKey: queryKeys.agentRuntime.memberActions(sessionId ?? "", latest),
    queryFn: () =>
      invoke("agent-runtime:session:member-actions", {
        sessionId: sessionId ?? "",
        runIds: latest,
      }),
    enabled: sessionId !== null && isHostedChat(),
    staleTime: 30_000,
  });
}

/** Why a chat its Inbox decision started has not run yet; Core reads it for any reader. */
export function projectSessionStartQueryOptions(sessionId: string) {
  return queryOptions({
    queryKey: queryKeys.projectSessions.start(sessionId),
    queryFn: () => invoke("project-sessions:start", sessionId),
    staleTime: 30_000,
  });
}

/** A chat's Waits; Core reads them for any reader of the chat. */
export function projectSessionWaitsQueryOptions(sessionId: string) {
  return queryOptions({
    queryKey: queryKeys.projectSessions.waits(sessionId),
    queryFn: () => invoke("project-sessions:waits", sessionId),
    staleTime: 30_000,
  });
}

export function commandKeymapStateQueryOptions() {
  return queryOptions({
    queryKey: queryKeys.settings.commandKeymap(),
    queryFn: () => invoke("codex-command-keymap-state") as Promise<CommandKeymapState>,
    staleTime: 60_000,
  });
}

export function automationsListQueryOptions() {
  return queryOptions({
    queryKey: queryKeys.automations.list(),
    queryFn: async () => {
      const response = (await invoke("automations:list")) as AutomationListResponse;
      return response.items;
    },
    staleTime: 30_000,
  });
}

/** How many occurrences one page of an Automation's history holds. */
export const AUTOMATION_HISTORY_PAGE_SIZE = 30;

/** An Automation's occurrences, newest first, a page at a time. */
export function automationHistoryQueryOptions(automationId: string) {
  return infiniteQueryOptions({
    queryKey: queryKeys.automations.history(automationId),
    queryFn: ({ pageParam }) =>
      invoke("automations:history", {
        automationId,
        limit: AUTOMATION_HISTORY_PAGE_SIZE,
        cursor: pageParam,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
    staleTime: 10_000,
  });
}

export function automationAttentionQueryOptions() {
  return queryOptions({
    queryKey: queryKeys.automations.attention(),
    queryFn: () => invoke("automations:attention"),
    staleTime: 30_000,
  });
}

export function codexComposerPluginsListQueryOptions(
  cwds: readonly string[],
  hostId = DEFAULT_CODEX_HOST_ID,
) {
  const normalizedCwds = Array.from(new Set(cwds.map((cwd) => cwd.trim()).filter(Boolean)));

  return queryOptions({
    queryKey: queryKeys.codexComposerPlugins.list(normalizedCwds, hostId),
    queryFn: () =>
      invoke("codex:composer-plugins:list", { hostId, cwds: normalizedCwds }) as Promise<
        CodexComposerPlugin[]
      >,
    // This desktop's own Agent catalogs; a hosted chat's come from its Space host.
    enabled: !isHostedChat(),
    retry: false,
    staleTime: 60_000,
    refetchOnWindowFocus: true,
  });
}

export function codexComposerSkillsListQueryOptions(
  cwds: readonly string[],
  hostId = DEFAULT_CODEX_HOST_ID,
) {
  const normalizedCwds = Array.from(new Set(cwds.map((cwd) => cwd.trim()).filter(Boolean)));

  return queryOptions({
    queryKey: queryKeys.codexComposerSkills.list(normalizedCwds, hostId),
    queryFn: () =>
      invoke("codex:composer-skills:list", {
        hostId,
        cwds: normalizedCwds,
        forceReload: hostId === DEFAULT_CODEX_HOST_ID,
      }) as Promise<CodexComposerSkill[]>,
    enabled: !isHostedChat(),
    retry: false,
    staleTime: 5 * 60_000,
    gcTime: 5 * 60_000,
    refetchOnWindowFocus: true,
  });
}

export function codexComposerSitesListQueryOptions() {
  return queryOptions({
    queryKey: queryKeys.codexComposerSites.list(),
    queryFn: () => invoke("codex:composer-sites:list") as Promise<CodexComposerSiteListResult>,
    enabled: !isHostedChat(),
    retry: false,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: true,
  });
}

export function codexComposerChatGptConversationsListQueryOptions(query: string) {
  const normalizedQuery = query.trim();
  return queryOptions({
    queryKey: queryKeys.codexComposerChatGptConversations.list(normalizedQuery),
    queryFn: () =>
      invoke("codex:composer-chatgpt-conversations:list", {
        query: normalizedQuery,
      }) as Promise<CodexComposerChatGptConversationListResult>,
    enabled: !isHostedChat(),
    retry: false,
    staleTime: 60_000,
    refetchOnWindowFocus: true,
  });
}

export function codexExperimentalFeaturesListQueryOptions() {
  return queryOptions({
    queryKey: queryKeys.codexExperimentalFeatures.list(),
    queryFn: async () => {
      try {
        return (await invoke("codex:experimental-features:list")) as ProtocolExperimentalFeature[];
      } catch {
        return [];
      }
    },
    staleTime: 60_000,
  });
}

export function codexHooksListQueryOptions(input: CodexHooksListInput) {
  const { hostId, cwds } = input;
  return queryOptions({
    queryKey: queryKeys.codexHooks.list(hostId, cwds),
    queryFn: () => invoke("codex:hooks:list", { hostId, cwds }) as Promise<CodexHooksListResponse>,
    enabled: hostId.trim().length > 0 && cwds.length > 0,
    refetchOnWindowFocus: true,
    staleTime: 5 * 60_000,
  });
}

export function gitRepositoryIdentityQueryOptions(cwd: string) {
  return queryOptions({
    queryKey: queryKeys.git.repositoryIdentity(cwd),
    queryFn: () => invoke("git:repository:identity", cwd) as Promise<GitRepositoryIdentity | null>,
    // A hosted chat's folder is on its Space host; this computer has no repository there.
    enabled: cwd.trim().length > 0 && !isHostedChat(),
    staleTime: 5 * 60_000,
  });
}

/** The apps this computer can open a folder or file in. */
export function fileLinkOpenersQueryOptions() {
  return queryOptions({
    queryKey: queryKeys.shell.fileLinkOpeners(),
    queryFn: listAvailableFileLinkOpeners,
    staleTime: 5 * 60_000,
  });
}

export function localPathPresentationContextQueryOptions() {
  return queryOptions({
    queryKey: queryKeys.shell.pathContext(),
    queryFn: () => invoke("shell:path-context:get") as Promise<LocalPathPresentationContext>,
    // Paths in a hosted chat belong to its Space host, never to this desktop's home.
    enabled: !isHostedChat(),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
}

export function localEnvironmentConfigsQueryOptions(projectId: string) {
  return queryOptions({
    queryKey: queryKeys.localEnvironments.configs(projectId),
    queryFn: () =>
      invoke("worktrees:environments:configs:list", projectId) as Promise<
        WorktreeEnvironmentConfigRecord[]
      >,
    enabled: projectId.trim().length > 0,
  });
}

export function localEnvironmentOptionsQueryOptions(projectId: string) {
  return queryOptions({
    queryKey: queryKeys.localEnvironments.options(projectId),
    queryFn: () =>
      invoke("worktrees:environments:list", projectId) as Promise<WorktreeEnvironmentOption[]>,
    enabled: projectId.trim().length > 0,
  });
}

export function localEnvironmentSnapshotQueryOptions(
  projectId: string,
  configPath?: string | null,
) {
  return queryOptions({
    queryKey: queryKeys.localEnvironments.config(projectId, configPath),
    queryFn: () =>
      invoke(
        "worktrees:environments:config:read",
        projectId,
        configPath,
      ) as Promise<WorktreeEnvironmentSettingsSnapshot>,
    enabled: projectId.trim().length > 0,
  });
}

export function mcpServerStatusesQueryOptions() {
  return queryOptions({
    queryKey: queryKeys.mcp.statuses(),
    queryFn: () =>
      invoke("codex:mcp-server-statuses:list") as Promise<ProtocolListMcpServerStatusResponse>,
    enabled: !isHostedChat(),
    staleTime: MCP_CATALOG_STALE_TIME_MS,
  });
}

export function mcpAppsQueryOptions() {
  return queryOptions({
    queryKey: queryKeys.mcp.apps(),
    queryFn: () => invoke("codex:mcp-apps:list") as Promise<ProtocolAppInfo[]>,
    enabled: !isHostedChat(),
    retry: false,
    staleTime: MCP_CATALOG_STALE_TIME_MS,
  });
}

export function mcpResourceQueryOptions(params: ProtocolMcpResourceReadParams) {
  return queryOptions({
    queryKey: queryKeys.mcp.resource(params),
    queryFn: () =>
      invoke("codex:mcp-resource:read", params) as Promise<ProtocolMcpResourceReadResponse>,
    enabled: params.server.trim().length > 0 && params.uri.trim().length > 0,
  });
}

/** Listings read again when a tree shows them after five seconds; nothing watches the folder. */
export function workspaceDirectoryQueryOptions(input: WorkspaceDirectoryEntriesInput) {
  return queryOptions({
    queryKey: queryKeys.workspaceFiles.directory(input),
    queryFn: () =>
      invoke("workspace-directory-entries", input) as Promise<WorkspaceDirectoryEntriesResult>,
    staleTime: 5_000,
  });
}

export function workspaceFileMetadataQueryOptions(input: WorkspaceFileMetadataInput) {
  return queryOptions({
    queryKey: queryKeys.workspaceFiles.metadata(input),
    queryFn: () => invoke("read-file-metadata", input) as Promise<WorkspaceFileMetadata>,
  });
}

export function workspaceFileTextQueryOptions(input: WorkspaceFileTextReadInput) {
  return queryOptions({
    queryKey: queryKeys.workspaceFiles.text(input),
    queryFn: () => invoke("read-file", input) as Promise<WorkspaceFileReadResult>,
  });
}

export function workspaceFileBinaryQueryOptions(input: WorkspaceFileRequest) {
  return queryOptions({
    queryKey: queryKeys.workspaceFiles.binary(input),
    queryFn: () => invoke("read-file-binary", input) as Promise<WorkspaceFileBinaryReadResult>,
  });
}
