import { imageSourceIdentity } from "./content-image/image-source-identity";
import { normalizeProjectSessionSummaryQuery } from "./project-session-summary-window";
import { spaceQueryKey } from "./renderer-space";
import { DEFAULT_CODEX_HOST_ID } from "../../shared/codex-host";
import { homeScopeFilterKey, type HomeScopeFilter } from "../../shared/home-scope";
import type { AgentRuntimeAttachmentReference } from "../../shared/agent-runtime-attachments";
import type {
  ProjectSessionSummaryWindowInput,
  ProtocolMcpResourceReadParams,
} from "../../shared/types";
import type { ContentRoutingContext } from "../../shared/content-routing-context";
import type {
  WorkspaceDirectoryEntriesInput,
  WorkspaceFileMetadataInput,
  WorkspaceFileRequest,
  WorkspaceFileTextReadInput,
} from "./types";

function normalizeHostId(hostId: string | undefined): string {
  return hostId ?? "local";
}

function normalizeNullable(value: string | null | undefined): string {
  return value ?? "";
}

export const queryKeys = {
  linkFavicons: {
    all: () => spaceQueryKey(["linkFavicons"] as const),
    host: (host: string) => spaceQueryKey(["linkFavicons", host] as const),
  },
  /** The Profile's API key connections. */
  providerKeys: () => spaceQueryKey(["providerKeys"] as const),
  providerKeyUsage: () => spaceQueryKey(["providerKeyUsage"] as const),
  /** Agent command lines found on this computer. */
  agentRuntime: {
    /** Following a thread's work and reading it once it ends are separate reads. */
    threadNow: (threadId: string | null, follow: boolean) =>
      spaceQueryKey(["agentRuntime", "threadNow", threadId, follow] as const),
    providers: () => spaceQueryKey(["agentRuntime", "providers"] as const),
    creditWork: () => spaceQueryKey(["agentRuntime", "creditWork"] as const),
    chatDeletion: (chatIds: readonly string[]) =>
      spaceQueryKey(["agentRuntime", "chatDeletion", chatIds] as const),
    subscriptionUsage: () => spaceQueryKey(["agentRuntime", "subscriptionUsage"] as const),
    memberActionsAll: () => spaceQueryKey(["agentRuntime", "memberActions"] as const),
    memberActionsOf: (sessionId: string) =>
      spaceQueryKey(["agentRuntime", "memberActions", sessionId] as const),
    memberActions: (sessionId: string, runIds: readonly string[]) =>
      spaceQueryKey(["agentRuntime", "memberActions", sessionId, runIds] as const),
  },
  projects: {
    all: () => spaceQueryKey(["projects"] as const),
    bootstrap: () => spaceQueryKey(["projects", "bootstrap"] as const),
    lists: () => spaceQueryKey(["projects", "list"] as const),
    list: (includeArchived = false) =>
      spaceQueryKey(["projects", "list", includeArchived] as const),
    detail: (projectId: string) => spaceQueryKey(["projects", "detail", projectId] as const),
  },
  pageKeys: {
    all: () => spaceQueryKey(["pageKeys"] as const),
    prefixPreview: (
      projectId: string | undefined,
      databaseId: string | undefined,
      nameHint: string,
      requestedPrefix: string | undefined,
    ) =>
      spaceQueryKey([
        "pageKeys",
        "prefixPreview",
        normalizeNullable(projectId),
        normalizeNullable(databaseId),
        nameHint,
        normalizeNullable(requestedPrefix),
      ] as const),
    namespace: (databaseId: string) =>
      spaceQueryKey(["pageKeys", "namespace", databaseId] as const),
  },
  pageSearch: {
    destinations: (projectIds: readonly string[], normalizedQuery: string) =>
      spaceQueryKey([
        "pageSearch",
        "destinations",
        [...projectIds].sort(),
        normalizedQuery,
      ] as const),
  },
  destinationStages: {
    byProject: (projectId: string, libraryId: string, databaseId: string, viewId: string | null) =>
      spaceQueryKey(["destinationStages", projectId, libraryId, databaseId, viewId] as const),
  },
  boards: {
    all: () => spaceQueryKey(["boards"] as const),
    byProject: (projectId: string) => spaceQueryKey(["boards", "byProject", projectId] as const),
  },
  blockDocuments: {
    all: () => spaceQueryKey(["blockDocuments"] as const),
    owned: (routingContext: ContentRoutingContext, ownerBlockId: string) =>
      spaceQueryKey(["blockDocuments", "owned", routingContext, ownerBlockId] as const),
  },
  pageTargets: {
    byId: (routingContext: ContentRoutingContext, targetBlockId: string) =>
      spaceQueryKey(["pageTargets", routingContext, targetBlockId] as const),
  },
  resourceLocations: {
    all: () => spaceQueryKey(["resourceLocations"] as const),
    byTarget: (targetKey: string) => spaceQueryKey(["resourceLocations", targetKey] as const),
  },
  blockReferences: {
    databaseView: (
      routingContext: ContentRoutingContext,
      databaseViewId: string,
      hostBlockId?: string,
    ) =>
      spaceQueryKey([
        "blockReferences",
        "databaseView",
        routingContext,
        databaseViewId,
        normalizeNullable(hostBlockId),
      ] as const),
  },
  libraryDatabases: {
    all: () => spaceQueryKey(["libraryDatabases"] as const),
    descriptor: (projectId: string | undefined, databaseId: string | null, viewId: string | null) =>
      spaceQueryKey([
        "libraryDatabases",
        "descriptor",
        normalizeNullable(projectId),
        normalizeNullable(databaseId),
        normalizeNullable(viewId),
      ] as const),
    view: (projectId: string | undefined, viewId: string | null) =>
      spaceQueryKey([
        "libraryDatabases",
        "view",
        normalizeNullable(projectId),
        normalizeNullable(viewId),
      ] as const),
  },
  library: {
    all: () => spaceQueryKey(["libraryNavigation"] as const),
    metadata: () => spaceQueryKey(["libraryNavigation", "metadata"] as const),
    children: (parentKey: string, input: unknown) =>
      spaceQueryKey(["libraryNavigation", "children", parentKey, input] as const),
    childrenPages: (parentKey: string, input: unknown) =>
      spaceQueryKey(["libraryNavigation", "childrenPages", parentKey, input] as const),
    standaloneRoots: (input: unknown) =>
      spaceQueryKey(["libraryNavigation", "standaloneRoots", input] as const),
    standaloneRootPages: (input: unknown) =>
      spaceQueryKey(["libraryNavigation", "standaloneRootPages", input] as const),
    catalog: (input: unknown) => spaceQueryKey(["libraryNavigation", "catalog", input] as const),
    catalogPages: (input: unknown) =>
      spaceQueryKey(["libraryNavigation", "catalogPages", input] as const),
    moveDestinations: (target: unknown, input: unknown) =>
      spaceQueryKey(["libraryNavigation", "moveDestinations", target, input] as const),
    moveDestinationPages: (target: unknown, input: unknown) =>
      spaceQueryKey(["libraryNavigation", "moveDestinationPages", target, input] as const),
    pageRelocationDestinations: (pageId: string, input: unknown) =>
      spaceQueryKey(["libraryNavigation", "pageRelocationDestinations", pageId, input] as const),
    path: (target: unknown) => spaceQueryKey(["libraryNavigation", "path", target] as const),
    canvasTarget: (canvasId: string) =>
      spaceQueryKey(["libraryNavigation", "canvasTarget", canvasId] as const),
    pageDetail: (pageId: string) => spaceQueryKey(["libraryPages", "detail", pageId] as const),
    pageBacklinks: (routingContext: unknown, pageId: string) =>
      spaceQueryKey(["libraryPages", "backlinks", routingContext, pageId] as const),
    pageFiles: (routingContext: unknown, pageId: string) =>
      spaceQueryKey(["libraryPages", "files", routingContext, pageId] as const),
    pageFilesWindow: (routingContext: unknown, pageId: string, query: string) =>
      spaceQueryKey(["libraryPages", "files", routingContext, pageId, query] as const),
  },
  libraryFiles: {
    file: (routingContext: unknown, fileId: string) =>
      spaceQueryKey(["libraryFiles", "file", routingContext, fileId] as const),
    all: () => spaceQueryKey(["libraryFiles"] as const),
    catalog: (routingContext: unknown, lifecycle: string, usage: string, query: string) =>
      spaceQueryKey(["libraryFiles", "catalog", routingContext, lifecycle, usage, query] as const),
    usages: (routingContext: unknown, fileId: string) =>
      spaceQueryKey(["libraryFiles", "usages", routingContext, fileId] as const),
    versions: (routingContext: unknown, fileId: string) =>
      spaceQueryKey(["libraryFiles", "versions", routingContext, fileId] as const),
  },
  projectSessions: {
    all: () => spaceQueryKey(["projectSessions"] as const),
    summaries: (
      projectId: string | null,
      placementScope: NonNullable<ProjectSessionSummaryWindowInput["placementScope"]> = "all",
      order: NonNullable<ProjectSessionSummaryWindowInput["order"]> = "activity",
      lifecycle: NonNullable<ProjectSessionSummaryWindowInput["lifecycle"]> = "all",
    ) =>
      spaceQueryKey([
        "projectSessions",
        "summaries",
        normalizeNullable(projectId),
        placementScope,
        order,
        lifecycle,
      ] as const),
    /** A chat's latest reply as row text, as of when the chat last came back to a person. */
    replyPreview: (sessionId: string, attentionAt: number) =>
      spaceQueryKey(["projectSessions", "replyPreview", sessionId, attentionAt] as const),
    /** Library lanes for every Home scope. */
    librarySummariesAll: () => spaceQueryKey(["projectSessions", "librarySummaries"] as const),
    librarySummaries: (
      filter: HomeScopeFilter,
      order: NonNullable<ProjectSessionSummaryWindowInput["order"]>,
      lifecycle: NonNullable<ProjectSessionSummaryWindowInput["lifecycle"]>,
      query?: string | null,
    ) =>
      spaceQueryKey([
        "projectSessions",
        "librarySummaries",
        [homeScopeFilterKey(filter), filter],
        order,
        normalizeProjectSessionSummaryQuery(query) ?? null,
        lifecycle,
      ] as const),
    detail: (sessionId: string) => spaceQueryKey(["projectSessions", "detail", sessionId] as const),
    start: (sessionId: string) => spaceQueryKey(["projectSessions", "start", sessionId] as const),
    waits: (sessionId: string) => spaceQueryKey(["projectSessions", "waits", sessionId] as const),
    sideChats: (sourceSessionId: string) =>
      spaceQueryKey(["projectSessions", "sideChats", sourceSessionId] as const),
  },
  projectActivity: {
    all: () => spaceQueryKey(["projectActivity"] as const),
    summaries: (projectIds: readonly string[]) =>
      spaceQueryKey(["projectActivity", "summaries", ...[...projectIds].sort()] as const),
  },
  inbox: {
    all: () => spaceQueryKey(["inbox"] as const),
    summary: (scope: string) => spaceQueryKey(["inbox", "summary", scope] as const),
    sessionFollowUps: (sessionId: string | null) =>
      spaceQueryKey(["inbox", "session-follow-ups", sessionId] as const),
    counts: () => spaceQueryKey(["inbox", "counts"] as const),
    window: (scope: string, filter: string) =>
      spaceQueryKey(["inbox", "window", scope, filter] as const),
    settings: () => spaceQueryKey(["inbox", "settings"] as const),
    activity: (scope: string, filter: string) =>
      spaceQueryKey(["inbox", "activity", scope, filter] as const),
  },
  conversationIdentity: {
    all: () => spaceQueryKey(["conversationIdentity"] as const),
    thread: (threadId: string) => spaceQueryKey(["conversationIdentity", threadId] as const),
  },
  threadExecution: {
    all: () => spaceQueryKey(["threadExecution"] as const),
    location: (threadId: string) =>
      spaceQueryKey(["threadExecution", "location", threadId] as const),
    /** Whether the chat's working directory is still there, and how to recover when it isn't. */
    workspace: (threadId: string) =>
      spaceQueryKey(["threadExecution", "workspace", threadId] as const),
  },
  chatSearch: {
    /** The pinned and recent chats a chat picker lists before anything is typed. */
    recents: (limit: number, startedOnly: boolean, preferredProjectId: string | null) =>
      spaceQueryKey(["chatSearch", "recents", limit, startedOnly, preferredProjectId] as const),
  },
  externalHistory: {
    state: () => ["externalHistory", "state"] as const,
    conversation: (id: string, around: string | null) =>
      ["externalHistory", "conversation", id, around] as const,
    /** Where a conversation can be continued from, and the copy Nodex may already have. */
    original: (id: string, home: string) => ["externalHistory", "original", id, home] as const,
  },
  pageChats: {
    all: () => spaceQueryKey(["pageChats"] as const),
    activity: (pageId: string) => spaceQueryKey(["pageChats", "activity", pageId] as const),
    detail: (pageId: string, includeArchived = false, first = 50) =>
      spaceQueryKey(["pageChats", "detail", pageId, includeArchived, first] as const),
  },
  settings: {
    all: () => spaceQueryKey(["settings"] as const),
    windowRestore: () => spaceQueryKey(["settings", "windowRestore"] as const),
    threadNotifications: () => spaceQueryKey(["settings", "threadNotifications"] as const),
    thirdPartyNotices: () => spaceQueryKey(["settings", "thirdPartyNotices"] as const),
    commandKeymap: () => spaceQueryKey(["codex-command-keymap-state"] as const),
  },
  git: {
    all: () => spaceQueryKey(["git"] as const),
    branchState: (cwd: string) => spaceQueryKey(["git", "branchState", cwd] as const),
    repositoryIdentity: (cwd: string) => spaceQueryKey(["git", "repositoryIdentity", cwd] as const),
  },
  shell: {
    pathContext: () => spaceQueryKey(["shell", "pathContext"] as const),
    fileLinkOpeners: () => spaceQueryKey(["shell", "fileLinkOpeners"] as const),
  },
  localEnvironments: {
    all: () => spaceQueryKey(["localEnvironments"] as const),
    options: (projectId: string) =>
      spaceQueryKey(["localEnvironments", "options", projectId] as const),
    configs: (projectId: string) =>
      spaceQueryKey(["localEnvironments", "configs", projectId] as const),
    configScope: (projectId: string) =>
      spaceQueryKey(["localEnvironments", "config", projectId] as const),
    config: (projectId: string, configPath?: string | null) =>
      spaceQueryKey([
        "localEnvironments",
        "config",
        projectId,
        normalizeNullable(configPath),
      ] as const),
  },
  mcp: {
    all: () => spaceQueryKey(["mcp"] as const),
    apps: () => spaceQueryKey(["mcp", "apps"] as const),
    statuses: () => spaceQueryKey(["mcp", "statuses"] as const),
    resource: (params: ProtocolMcpResourceReadParams) =>
      spaceQueryKey([
        "mcp",
        "resource",
        normalizeNullable(params.threadId),
        normalizeNullable(params.originCallId),
        normalizeNullable(params.connectorId),
        params.server,
        params.uri,
      ] as const),
  },
  codexSidebar: {
    all: () => spaceQueryKey(["codexSidebar"] as const),
    snapshot: () => spaceQueryKey(["codexSidebar", "snapshot"] as const),
    pinnedThreads: () => spaceQueryKey(["codexSidebar", "pinnedThreads"] as const),
  },
  codexComposerPlugins: {
    all: () => spaceQueryKey(["codexComposerPlugins"] as const),
    list: (cwds: readonly string[], hostId = DEFAULT_CODEX_HOST_ID) =>
      spaceQueryKey(["codexComposerPlugins", "list", hostId, ...cwds] as const),
  },
  codexComposerSkills: {
    all: () => spaceQueryKey(["codexComposerSkills"] as const),
    list: (cwds: readonly string[], hostId = DEFAULT_CODEX_HOST_ID) =>
      spaceQueryKey(["codexComposerSkills", "list", hostId, ...cwds] as const),
  },
  codexComposerSites: {
    all: () => spaceQueryKey(["codexComposerSites"] as const),
    list: () => spaceQueryKey(["codexComposerSites", "list"] as const),
  },
  codexComposerChatGptConversations: {
    all: () => spaceQueryKey(["codexComposerChatGptConversations"] as const),
    list: (query: string) =>
      spaceQueryKey(["codexComposerChatGptConversations", "list", query] as const),
  },
  codexExperimentalFeatures: {
    all: () => spaceQueryKey(["codexExperimentalFeatures"] as const),
    list: () => spaceQueryKey(["codexExperimentalFeatures", "list"] as const),
  },
  codexHooks: {
    all: () => spaceQueryKey(["codexHooks"] as const),
    host: (hostId: string) => spaceQueryKey(["codexHooks", hostId] as const),
    list: (hostId: string, cwds: readonly string[]) =>
      spaceQueryKey(["codexHooks", hostId, cwds] as const),
  },
  automations: {
    all: () => spaceQueryKey(["automations"] as const),
    list: () => spaceQueryKey(["automations", "list"] as const),
    /** One Automation's occurrences, newest first. */
    history: (automationId: string) =>
      spaceQueryKey(["automations", "history", automationId] as const),
    /** Unread, running and failing state for every Automation. */
    attention: () => spaceQueryKey(["automations", "attention"] as const),
  },
  sources: {
    all: () => spaceQueryKey(["sources"] as const),
    automationOptions: () => spaceQueryKey(["sources", "automationOptions"] as const),
  },
  codexBackgroundTerminals: {
    all: () => spaceQueryKey(["codexBackgroundTerminals"] as const),
    processManager: (threads: readonly { threadId: string; title: string }[]) =>
      spaceQueryKey([
        "codexBackgroundTerminals",
        "processManager",
        ...threads.map((thread) => `${thread.threadId}\u0000${thread.title}`),
      ] as const),
  },
  workspaceFiles: {
    all: () => spaceQueryKey(["workspaceFiles"] as const),
    directory: (input: WorkspaceDirectoryEntriesInput) =>
      spaceQueryKey([
        "workspaceFiles",
        "directory",
        normalizeHostId(input.hostId),
        input.workspaceRoot,
        input.directoryPath ?? "",
        input.includeHidden ?? false,
        input.directoriesOnly ?? false,
      ] as const),
    metadata: (input: WorkspaceFileMetadataInput) =>
      spaceQueryKey([
        "workspaceFiles",
        "metadata",
        normalizeHostId(input.hostId),
        input.path,
        input.contentSampleByteLimit ?? 0,
        input.contentSampleMaxFileBytes ?? 0,
      ] as const),
    text: (input: WorkspaceFileTextReadInput) =>
      spaceQueryKey([
        "workspaceFiles",
        "text",
        normalizeHostId(input.hostId),
        input.path,
        input.maxBytes,
      ] as const),
    binary: (input: WorkspaceFileRequest) =>
      spaceQueryKey([
        "workspaceFiles",
        "binary",
        normalizeHostId(input.hostId),
        input.path,
      ] as const),
  },
  codexConversationImageAssets: {
    resolve: (identity: string) => spaceQueryKey(["file", "image-src", identity, "codex"] as const),
  },
  conversationImages: {
    file: (hostId: string, conversationId: string | null, sourceIdentity: string, path: string) =>
      spaceQueryKey([
        "conversationImages",
        "file",
        hostId,
        imageSourceIdentity(path),
        conversationId,
        sourceIdentity,
      ] as const),
    managed: (hostId: string, conversationId: string | null, source: string) =>
      spaceQueryKey([
        "conversationImages",
        "managed",
        hostId,
        conversationId,
        imageSourceIdentity(source),
      ] as const),
    attachment: (
      hostId: string,
      conversationId: string | null,
      sourceIdentity: string,
      reference: AgentRuntimeAttachmentReference,
    ) =>
      spaceQueryKey([
        "conversationImages",
        "attachment",
        hostId,
        conversationId,
        sourceIdentity,
        reference.sourceThreadId,
        reference.itemId,
        reference.attachmentId,
        reference.variant ?? "copy",
      ] as const),
  },
};
