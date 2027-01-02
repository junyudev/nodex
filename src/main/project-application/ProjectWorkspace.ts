import { approximateJsonPayloadBytes, logDevRuntimeMetric } from "../dev-runtime-metrics";
import { CoreApplicationAgent } from "../core-runtime/CoreApplicationAgent";
import { NEW_CHAT_TITLE } from "../../shared/session-title";
import { HostWorkspace } from "../../host/HostWorkspace";
import {
  CreatePageForCommandSchema,
  type CreatePageForCommand,
  type CreatePageForResult,
} from "../../shared/workspace-page-create";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as RcMap from "effect/RcMap";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

import type { CodexExecutionProfile } from "../../shared/codex-execution-profile";
import { homeScopeFilterKey } from "../../shared/home-scope";
import {
  ProjectSessionClaimDraftCommandSchema,
  ProjectSessionWaitResolveCommandSchema,
} from "../../shared/schemas/project-session-commands";
import { sessionWaitsFromCore, type SessionWaits } from "../../shared/chat-wait";
import {
  PageChatActivitySummaryInputSchema,
  SessionLinkedPageSummaryInputSchema,
  PageChatLinkInputSchema,
  PageChatWindowInputSchema,
  SessionSideChatWindowInputSchema,
  ProjectSessionCreateInputSchema,
  ProjectSessionRenameInputSchema,
  ProjectSessionSnoozeInputSchema,
  ProjectSessionSettledInputSchema,
  ProjectSessionThreadLinkInputSchema,
  ProjectSessionUpdateInputSchema,
} from "../../shared/schemas/project-sessions";
import {
  ProjectSessionSummaryLanesInputSchema,
  ProjectSessionSummaryWindowInputSchema,
} from "../../shared/schemas/session-order";
import type {
  CodexBackgroundProcessRecord,
  Project,
  ProjectActivitySummaryResult,
  SessionLinkedPageSummaryInput,
  SessionLinkedPageSummaryResult,
  PageChatActivitySummaryInput,
  PageChatActivitySummaryResult,
  PageChatLinkInput,
  PageChatWindow,
  PageChatWindowInput,
  ProjectSession,
  ProjectSessionSettledResult,
  ProjectSessionCatalogRows,
  ProjectSessionSummaryWindow,
  SessionSideChatWindow,
  SessionSideChatWindowInput,
  ProjectSessionSummaryWindowInput,
  ProjectSessionThreadLink,
  ProjectSessionThreadLinkInput,
  ProjectUpdateCommandInput,
  ProjectWindow,
  ProjectWindowInput,
} from "../../shared/types";
import type {
  ProjectCreateCommandInput,
  ProjectLifecycleCommandInput,
  ProjectPinnedCommandInput,
  ProjectPinnedOrderCommandInput,
  ProjectReorderCommandInput,
  ProjectSessionArchiveCommandInput,
  ProjectSessionClaimDraftCommandInput,
  ProjectSessionCreateCommandInput,
  ProjectSessionDeleteCommandInput,
  ProjectSessionEnsureDefaultDraftCommandInput,
  ProjectSessionPinnedCommandInput,
  ProjectSessionRenameCommandInput,
  ProjectSessionPlaceCommandInput,
  ProjectSessionUnreadCommandInput,
  ProjectSessionSettledCommandInput,
  ProjectSessionsSettleIdleCommandInput,
  ProjectSessionSnoozeCommandInput,
  ProjectSessionWaitResolveCommandInput,
  ProjectSessionOpenedCommandInput,
  ProjectSessionUpdateCommandInput,
  BuiltinSidebarReorderCommandInput,
  BuiltinSidebarProjectPriorityCommandInput,
  SidebarSectionCreateCommandInput,
  SidebarSectionDeleteCommandInput,
  SidebarSectionMoveItemCommandInput,
  SidebarSectionRenameCommandInput,
  SidebarSectionReorderCommandInput,
  SidebarSectionRestoreCommandInput,
  SidebarSectionSessionCreateCommandInput,
  SidebarSectionSessionsArchiveCommandInput,
  SidebarSectionSessionsReorderCommandInput,
  SidebarSectionItemsReorderCommandInput,
} from "../../shared/workspace-catalog-commands";
import type {
  BuiltinSidebarLane,
  BuiltinSidebarOrderWindow,
  SessionSidebarPlacement,
  SidebarSectionItemPlacement,
  SidebarSectionItemWindow,
  SidebarSectionItemWindowInput,
  SidebarSectionSummary,
  SidebarSectionWindow,
  SidebarSectionWindowInput,
} from "../../shared/sidebar-sections";
import type { DynamicToolCatalogSelection } from "../codex/dynamic-tool-registry";
import { CoreModuleResponseError } from "../core-client/core-client";
import {
  projectWorkspaceBackgroundProcessFromCore,
  projectWorkspaceExecutionProfilePatchToCore,
  projectWorkspaceProjectFromCore,
  projectWorkspacePageChatActivitySummaryFromCore,
  projectWorkspaceSessionLinkedPageSummaryFromCore,
  projectWorkspacePageChatItemFromCore,
  projectWorkspaceSessionSidebarPlacementFromCore,
  projectWorkspaceSidebarSectionItemFromCore,
  projectWorkspaceSidebarSectionItemRefToCore,
  projectWorkspaceSidebarSectionSummaryFromCore,
  projectWorkspaceSessionFromCore,
  projectWorkspaceSessionThreadFromCore,
  projectWorkspaceTaskFromCore,
  projectWorkspaceBindThreadBackendSessionIntent,
  projectWorkspaceClearThreadBackendSessionIntent,
  projectWorkspaceThreadBackendSessionFromCore,
  projectWorkspaceThreadBackendSessionRead,
  projectWorkspaceThreadFromCore,
  projectWorkspaceThreadLaneToCore,
  projectWorkspaceThreadMoveMetadataToCore,
  projectWorkspaceThreadMovePlacementToCore,
  projectWorkspaceThreadPatchToCore,
  projectWorkspaceThreadWorkspaceFromCore,
  projectWorkspaceThreadWorkspaceToCore,
  type DesktopAppServerSweepReconcileResult,
  type DesktopManagedWorktreeLifecycleSnapshot,
  type DesktopManagedWorktreeWindow,
  type DesktopProjectBootstrap,
  type DesktopProjectWorkspaceExecutionContext,
  type DesktopProjectWorkspaceExecutionLocation,
  type DesktopProjectWorkspaceSidebar,
  type DesktopProjectWorkspaceThread,
  type DesktopProjectWorkspaceThreadBackendSession,
  type DesktopProjectWorkspaceThreadMoveInput,
  type DesktopProjectWorkspaceThreadPatch,
  type DesktopProjectWorkspaceThreadWorkspace,
} from "../core-client/project-workspace-adapter";
import {
  applyResultCursor,
  type ProjectWorkspaceApplyInput,
  type ProjectWorkspaceApplyResult,
  type ProjectWorkspaceRead,
  type ProjectWorkspaceReadSnapshot,
} from "../core-client/types";
import { CoreModules } from "../core-runtime/CoreModules";
import { createOperationId } from "../core-runtime/operation-identity";
import type { CoreRuntimeError } from "../core-runtime/CoreRuntimeError";

export type {
  DesktopAppServerSweepReconcileResult,
  DesktopManagedWorktreeLifecycleConsumer,
  DesktopManagedWorktreeLifecycleSnapshot,
  DesktopManagedWorktreeProjectProtection,
  DesktopManagedWorktreeSummary,
  DesktopManagedWorktreeWindow,
  DesktopProjectBootstrap,
  DesktopProjectWorkspaceExecutionContext,
  DesktopProjectWorkspaceExecutionLocation,
  DesktopProjectWorkspaceSidebar,
  DesktopProjectWorkspaceThread,
  DesktopProjectWorkspaceThreadBackendSession,
  DesktopProjectWorkspaceThreadMoveInput,
  DesktopProjectWorkspaceThreadPatch,
  DesktopProjectWorkspaceThreadWorkspace,
} from "../core-client/project-workspace-adapter";

export class ProjectWorkspaceError extends Schema.TaggedError<ProjectWorkspaceError>()(
  "ProjectWorkspaceError",
  {
    operation: Schema.String,
    cause: Schema.Defect(),
    /** An execution-location owner must retain resources after a committed or uncertain admission. */
    threadAdmissionOutcome: Schema.optional(
      Schema.Literals(["rejected", "uncertain", "committed"]),
    ),
  },
) {}

type ProjectWorkspaceEffect<A> = Effect.Effect<A, ProjectWorkspaceError>;

/** A snooze one Member is owed, with the chat as that Member reads it. */
export interface SessionSnoozeWork {
  readonly session: ProjectSession;
  readonly memberId: string;
  readonly snoozedUntil: string;
  readonly deliveryId: string | null;
  readonly wakeAt: string;
}

/** How a chat's Agent stopped. */
export interface ProjectSessionAttention {
  /** Its person has the chat in view, so it stays read. */
  readonly seen: boolean;
  /**
   * When it needed them, in Unix milliseconds: a question, an approval, a failure or news they must
   * hear. That reopens a chat they settled and ends an earlier snooze. Null when it only finished.
   */
  readonly askedAt: number | null;
  /** For a side chat, they have its source chat in view. */
  readonly sourceSeen: boolean;
  /** Only a side chat asks, through this chat, whose own conversation has nothing new. */
  readonly fromSideChat: boolean;
}

export interface ProjectSessionAttentionResult {
  /** They still keep the chat snoozed or settled, since it only finished, so nobody notifies them. */
  readonly staysSetAside: boolean;
}

export interface ProjectWorkspaceCommandResult<Value> {
  readonly value: Value;
  readonly apply: ProjectWorkspaceApplyResult;
}

export type ProjectWorkspaceUpdateResult = ProjectWorkspaceCommandResult<Project>;

export interface ProjectWorkspaceService {
  readonly readProjectBootstrap: ProjectWorkspaceEffect<DesktopProjectBootstrap>;
  /** Available (non-archived) Projects form one fixed 200-item domain collection. */
  readonly listProjects: ProjectWorkspaceEffect<readonly Project[]>;
  readonly listProjectWindow: (input?: ProjectWindowInput) => ProjectWorkspaceEffect<ProjectWindow>;
  readonly readProjectActivitySummaries: (
    projectIds: readonly string[],
  ) => ProjectWorkspaceEffect<ProjectActivitySummaryResult>;
  readonly readSessionLinkedPageSummaries: (
    input: SessionLinkedPageSummaryInput,
  ) => ProjectWorkspaceEffect<SessionLinkedPageSummaryResult>;
  readonly readPageChatActivitySummaries: (
    input: PageChatActivitySummaryInput,
  ) => ProjectWorkspaceEffect<PageChatActivitySummaryResult>;
  readonly listPageChatWindow: (
    input: PageChatWindowInput,
  ) => ProjectWorkspaceEffect<PageChatWindow>;
  readonly createPageFor: (
    input: CreatePageForCommand,
  ) => ProjectWorkspaceEffect<CreatePageForResult>;
  readonly linkPageToProjectSession: (
    sessionId: string,
    input: PageChatLinkInput,
  ) => ProjectWorkspaceEffect<void>;
  readonly handOffPageToProjectSession: (
    sessionId: string,
    input: PageChatLinkInput,
  ) => ProjectWorkspaceEffect<void>;
  readonly unlinkPageFromProjectSession: (
    sessionId: string,
    input: PageChatLinkInput,
  ) => ProjectWorkspaceEffect<void>;
  readonly getProject: (projectId: string) => ProjectWorkspaceEffect<Project | null>;
  readonly createProject: (
    command: ProjectCreateCommandInput,
  ) => ProjectWorkspaceEffect<ProjectWorkspaceCommandResult<Project>>;
  readonly updateProject: (
    input: ProjectUpdateCommandInput,
  ) => ProjectWorkspaceEffect<ProjectWorkspaceUpdateResult>;
  readonly reorderProjects: (
    command: ProjectReorderCommandInput,
  ) => ProjectWorkspaceEffect<ProjectWorkspaceCommandResult<void>>;
  readonly setProjectPinned: (
    command: ProjectPinnedCommandInput,
  ) => ProjectWorkspaceEffect<ProjectWorkspaceCommandResult<Project>>;
  readonly setPinnedProjectOrder: (
    command: ProjectPinnedOrderCommandInput,
  ) => ProjectWorkspaceEffect<ProjectWorkspaceCommandResult<void>>;
  readonly setProjectLifecycle: (
    command: ProjectLifecycleCommandInput,
  ) => ProjectWorkspaceEffect<ProjectWorkspaceCommandResult<Project>>;
  readonly listBuiltinSidebarOrder: (
    lane: BuiltinSidebarLane,
    input?: Pick<SidebarSectionWindowInput, "after" | "first">,
  ) => ProjectWorkspaceEffect<BuiltinSidebarOrderWindow>;
  readonly reorderBuiltinSidebarItems: (
    command: BuiltinSidebarReorderCommandInput,
  ) => ProjectWorkspaceEffect<ProjectWorkspaceCommandResult<void>>;
  readonly prioritizeBuiltinSidebarProjects: (
    command: BuiltinSidebarProjectPriorityCommandInput,
  ) => ProjectWorkspaceEffect<ProjectWorkspaceCommandResult<void>>;
  readonly listSidebarSections: (
    input?: SidebarSectionWindowInput,
  ) => ProjectWorkspaceEffect<SidebarSectionWindow>;
  readonly listSidebarSectionItems: (
    sectionId: string,
    input?: SidebarSectionItemWindowInput,
  ) => ProjectWorkspaceEffect<SidebarSectionItemWindow>;
  readonly readSessionSidebarPlacements: (
    sessionIds: readonly string[],
  ) => ProjectWorkspaceEffect<readonly SessionSidebarPlacement[]>;
  readonly createSidebarSection: (
    command: SidebarSectionCreateCommandInput,
  ) => ProjectWorkspaceEffect<ProjectWorkspaceCommandResult<SidebarSectionSummary>>;
  readonly renameSidebarSection: (
    command: SidebarSectionRenameCommandInput,
  ) => ProjectWorkspaceEffect<ProjectWorkspaceCommandResult<SidebarSectionSummary>>;
  readonly deleteSidebarSection: (
    command: SidebarSectionDeleteCommandInput,
  ) => ProjectWorkspaceEffect<ProjectWorkspaceCommandResult<void>>;
  readonly restoreSidebarSection: (
    command: SidebarSectionRestoreCommandInput,
  ) => ProjectWorkspaceEffect<ProjectWorkspaceCommandResult<SidebarSectionSummary>>;
  readonly moveSidebarSectionItem: (
    command: SidebarSectionMoveItemCommandInput,
  ) => ProjectWorkspaceEffect<ProjectWorkspaceCommandResult<void>>;
  readonly reorderSidebarSections: (
    command: SidebarSectionReorderCommandInput,
  ) => ProjectWorkspaceEffect<ProjectWorkspaceCommandResult<void>>;
  readonly reorderSidebarSectionItems: (
    command: SidebarSectionItemsReorderCommandInput,
  ) => ProjectWorkspaceEffect<ProjectWorkspaceCommandResult<void>>;
  readonly reorderSidebarSectionSessions: (
    command: SidebarSectionSessionsReorderCommandInput,
  ) => ProjectWorkspaceEffect<ProjectWorkspaceCommandResult<void>>;
  readonly archiveSidebarSectionSessions: (
    command: SidebarSectionSessionsArchiveCommandInput,
  ) => ProjectWorkspaceEffect<ProjectWorkspaceCommandResult<ProjectSession | null>>;
  readonly createSessionInSidebarSection: (
    command: SidebarSectionSessionCreateCommandInput,
  ) => ProjectWorkspaceEffect<ProjectWorkspaceCommandResult<ProjectSession>>;
  readonly listProjectSessionSummaryWindow: (
    projectId: string | null,
    input?: ProjectSessionSummaryWindowInput,
    revision?: number,
  ) => ProjectWorkspaceEffect<ProjectSessionSummaryWindow>;
  /** Several lanes of one scope's chat list, in request order, from one Core snapshot. */
  readonly listProjectSessionSummaryLanes: (
    projectId: string | null,
    lanes: readonly ProjectSessionSummaryWindowInput[],
    revision?: number,
  ) => ProjectWorkspaceEffect<readonly ProjectSessionSummaryWindow[]>;
  readonly readProjectSessionCatalogRows: (
    sessionIds: readonly string[],
    revision: number,
  ) => ProjectWorkspaceEffect<ProjectSessionCatalogRows>;
  readonly readSidebarOverview: (
    includeArchived?: boolean,
    input?: ProjectSessionSummaryWindowInput,
  ) => ProjectWorkspaceEffect<ProjectSessionSummaryWindow>;
  /** Why a chat its Inbox decision started has not run yet, or null once it has. */
  readonly readSessionStart: (
    sessionId: string,
  ) => ProjectWorkspaceEffect<import("../../shared/types").ProjectSessionStart | null>;
  readonly listSessionSideChats: (
    sourceSessionId: string,
    input?: SessionSideChatWindowInput,
  ) => ProjectWorkspaceEffect<SessionSideChatWindow>;
  /**
   * A chat's live Waits, the ones whose wake could not reach it, and its most recently ended ones,
   * as any reader of the chat sees them.
   */
  readonly readSessionWaits: (sessionId: string) => ProjectWorkspaceEffect<SessionWaits>;
  /**
   * Stops one of a chat's Waits without waking it, or sends a wake that could not reach the chat
   * once more, for a person who may manage the chat.
   */
  readonly resolveSessionWait: (
    command: ProjectSessionWaitResolveCommandInput,
  ) => ProjectWorkspaceEffect<ProjectWorkspaceCommandResult<void>>;
  readonly getProjectSession: (sessionId: string) => ProjectWorkspaceEffect<ProjectSession | null>;
  readonly updateProjectSession: (
    command: ProjectSessionUpdateCommandInput,
  ) => ProjectWorkspaceEffect<ProjectWorkspaceCommandResult<ProjectSession>>;
  readonly renameProjectSession: (
    command: ProjectSessionRenameCommandInput,
  ) => ProjectWorkspaceEffect<ProjectWorkspaceCommandResult<ProjectSession>>;
  readonly ensureDefaultDraftProjectSession: (
    command: ProjectSessionEnsureDefaultDraftCommandInput,
  ) => ProjectWorkspaceEffect<ProjectWorkspaceCommandResult<ProjectSession>>;
  readonly claimDraftProjectSession: (
    command: ProjectSessionClaimDraftCommandInput,
  ) => ProjectWorkspaceEffect<ProjectWorkspaceCommandResult<ProjectSession>>;
  readonly createProjectSession: (
    command: ProjectSessionCreateCommandInput,
  ) => ProjectWorkspaceEffect<ProjectWorkspaceCommandResult<ProjectSession>>;
  readonly deleteProjectSession: (
    command: ProjectSessionDeleteCommandInput,
  ) => ProjectWorkspaceEffect<ProjectWorkspaceCommandResult<boolean>>;
  readonly placeProjectSession: (
    command: ProjectSessionPlaceCommandInput,
  ) => ProjectWorkspaceEffect<ProjectWorkspaceCommandResult<void>>;
  readonly setProjectSessionPinned: (
    command: ProjectSessionPinnedCommandInput,
  ) => ProjectWorkspaceEffect<ProjectWorkspaceCommandResult<ProjectSession>>;
  readonly archiveProjectSession: (
    command: ProjectSessionArchiveCommandInput,
  ) => ProjectWorkspaceEffect<ProjectWorkspaceCommandResult<ProjectSession>>;
  readonly unarchiveProjectSession: (
    command: ProjectSessionArchiveCommandInput,
  ) => ProjectWorkspaceEffect<ProjectWorkspaceCommandResult<ProjectSession>>;
  readonly recordProjectSessionOpened: (
    command: ProjectSessionOpenedCommandInput,
  ) => ProjectWorkspaceEffect<ProjectWorkspaceCommandResult<void>>;
  readonly nextSessionSnooze: ProjectWorkspaceEffect<SessionSnoozeWork | null>;
  /** How many chats the chat list shows as unread, across every Project. */
  readonly unreadChatCount: ProjectWorkspaceEffect<number>;
  readonly consumeSessionSnooze: (
    sessionId: string,
    memberId: string,
    snoozedUntil: string,
    deliver: boolean,
  ) => ProjectWorkspaceEffect<boolean>;
  /** Settles a claimed snooze; `unread` has Core turn the chat unread for its Member. */
  readonly completeSessionSnooze: (
    sessionId: string,
    deliveryId: string,
    unread: boolean,
  ) => ProjectWorkspaceEffect<boolean>;
  readonly deferSessionSnooze: (
    sessionId: string,
    deliveryId: string,
  ) => ProjectWorkspaceEffect<void>;
  readonly setProjectSessionSnooze: (
    command: ProjectSessionSnoozeCommandInput,
  ) => ProjectWorkspaceEffect<ProjectWorkspaceCommandResult<ProjectSession>>;
  readonly markProjectSessionUnread: (
    command: ProjectSessionUnreadCommandInput,
  ) => ProjectWorkspaceEffect<ProjectWorkspaceCommandResult<ProjectSession>>;
  /** Settles a chat for the requesting Member, or reopens it. */
  readonly setProjectSessionSettled: (
    command: ProjectSessionSettledCommandInput,
  ) => ProjectWorkspaceEffect<ProjectWorkspaceCommandResult<ProjectSessionSettledResult>>;
  /**
   * A chat's Agent stopped: the chat comes back to the top of its person's open chats and turns
   * unread unless they already have it in view. One they set aside comes back only when it needs
   * them. A side chat's reply they see in neither the side chat nor its source turns the source
   * unread.
   */
  readonly recordProjectSessionAttention: (
    sessionId: string,
    attention: ProjectSessionAttention,
  ) => ProjectWorkspaceEffect<ProjectSessionAttentionResult>;
  /** Settles every chat that asked nothing of the requesting Member since the given instant. */
  readonly settleIdleProjectSessions: (
    command: ProjectSessionsSettleIdleCommandInput,
  ) => ProjectWorkspaceEffect<ProjectWorkspaceCommandResult<null>>;
  readonly upsertProjectSessionThreadLink: (
    input: ProjectSessionThreadLinkInput,
  ) => ProjectWorkspaceEffect<ProjectSessionThreadLink>;
  readonly detachProjectSessionThread: (sessionId: string) => ProjectWorkspaceEffect<boolean>;
  readonly getThread: (
    threadId: string,
  ) => ProjectWorkspaceEffect<DesktopProjectWorkspaceThread | null>;
  readonly readThreadBackendSession: (
    threadId: string,
  ) => ProjectWorkspaceEffect<DesktopProjectWorkspaceThreadBackendSession | null>;
  readonly bindThreadBackendSession: (input: {
    readonly threadId: string;
    readonly backendBinding: DesktopProjectWorkspaceThreadBackendSession["backendBinding"];
    readonly backendSessionId: string;
    readonly nativeHome?: string;
    readonly expectedBackendSessionId?: string;
    readonly nativeState?: NonNullable<DesktopProjectWorkspaceThreadBackendSession["nativeState"]>;
    readonly runtimeOptions?: NonNullable<
      DesktopProjectWorkspaceThreadBackendSession["runtimeOptions"]
    >;
  }) => ProjectWorkspaceEffect<DesktopProjectWorkspaceThreadBackendSession>;
  readonly clearThreadBackendSession: (input: {
    readonly threadId: string;
    readonly backendBinding: DesktopProjectWorkspaceThreadBackendSession["backendBinding"];
  }) => ProjectWorkspaceEffect<void>;
  readonly upsertThread: (
    threadId: string,
    patch: DesktopProjectWorkspaceThreadPatch,
  ) => ProjectWorkspaceEffect<DesktopProjectWorkspaceThread>;
  readonly updateThread: (
    threadId: string,
    patch: DesktopProjectWorkspaceThreadPatch,
  ) => ProjectWorkspaceEffect<DesktopProjectWorkspaceThread | null>;
  readonly setThreadExecutionLocation: (
    threadId: string,
    location: DesktopProjectWorkspaceExecutionLocation,
  ) => ProjectWorkspaceEffect<DesktopProjectWorkspaceThread | null>;
  readonly moveThread: (input: DesktopProjectWorkspaceThreadMoveInput) => ProjectWorkspaceEffect<{
    readonly thread: DesktopProjectWorkspaceThread;
    readonly operationId: string;
    readonly projectionRevision: number;
  }>;
  readonly selectThreadReadStateIdentity: (
    identityKey: string | null,
    hostKeys: Record<string, string>,
  ) => ProjectWorkspaceEffect<void>;
  readonly readIdentityThreadReadState: (
    identityKey: string,
  ) => ProjectWorkspaceEffect<Record<string, string[]>>;
  readonly setIdentityThreadUnread: (
    identityKey: string,
    executionHostKey: string,
    threadId: string,
    unread: boolean,
  ) => ProjectWorkspaceEffect<void>;
  readonly clearIdentityThreadReadState: (identityKey: string) => ProjectWorkspaceEffect<void>;
  readonly setThreadUnread: (
    threadId: string,
    unread: boolean,
  ) => ProjectWorkspaceEffect<DesktopProjectWorkspaceThread | null>;
  readonly setThreadArchived: (
    threadId: string,
    archived: boolean,
  ) => ProjectWorkspaceEffect<DesktopProjectWorkspaceSidebar>;
  readonly deleteThread: (threadId: string) => ProjectWorkspaceEffect<{
    readonly deleted: boolean;
    readonly sidebar: DesktopProjectWorkspaceSidebar;
  }>;
  readonly observeAppServerThreadWindow: (
    sweepId: string,
    threadIds: readonly string[],
  ) => ProjectWorkspaceEffect<void>;
  readonly reconcileAppServerThreadSweep: (
    sweepId: string,
    limit?: number,
  ) => ProjectWorkspaceEffect<DesktopAppServerSweepReconcileResult>;
  readonly readThreadExecutionContext: (
    threadId: string,
  ) => ProjectWorkspaceEffect<DesktopProjectWorkspaceExecutionContext | null>;
  readonly replaceThreadDynamicToolCatalogs: (
    threadId: string,
    catalogs: readonly DynamicToolCatalogSelection[],
  ) => ProjectWorkspaceEffect<readonly DynamicToolCatalogSelection[]>;
  readonly mergeThreadWritableRoots: (
    threadId: string,
    roots: readonly string[],
  ) => ProjectWorkspaceEffect<readonly string[]>;
  readonly replaceThreadWritableRoots: (
    threadId: string,
    roots: readonly string[],
  ) => ProjectWorkspaceEffect<readonly string[]>;
  readonly commitThreadWorkspaceTransition: (
    threadId: string,
    revision: string,
    workspace: DesktopProjectWorkspaceThreadWorkspace,
  ) => ProjectWorkspaceEffect<void>;
  readonly listBackgroundProcesses: (
    threadId?: string | null,
  ) => ProjectWorkspaceEffect<readonly CodexBackgroundProcessRecord[]>;
  readonly listManagedWorktreeWindow: (input?: {
    readonly projectId?: string | null;
    readonly after?: string | null;
    readonly first?: number;
  }) => ProjectWorkspaceEffect<DesktopManagedWorktreeWindow>;
  readonly readManagedWorktreeLifecycleSnapshot: ProjectWorkspaceEffect<DesktopManagedWorktreeLifecycleSnapshot>;
  readonly upsertBackgroundProcess: (
    input: CodexBackgroundProcessRecord,
    options?: { readonly preserveStartedAt?: boolean },
  ) => ProjectWorkspaceEffect<CodexBackgroundProcessRecord>;
  readonly setThreadPinned: (
    threadId: string,
    pinned: boolean,
  ) => ProjectWorkspaceEffect<DesktopProjectWorkspaceSidebar>;
}

export class ProjectWorkspace extends Context.Service<ProjectWorkspace, ProjectWorkspaceService>()(
  "nodex/main/project-application/ProjectWorkspace",
) {}

const projectWorkspaceError = (operation: string, cause: unknown): ProjectWorkspaceError =>
  cause instanceof ProjectWorkspaceError ? cause : new ProjectWorkspaceError({ operation, cause });

const coreCause = (cause: unknown): unknown => {
  if (cause instanceof ProjectWorkspaceError) return coreCause(cause.cause);
  return typeof cause === "object" &&
    cause !== null &&
    "_tag" in cause &&
    cause._tag === "CoreRuntimeError"
    ? (cause as CoreRuntimeError).cause
    : cause;
};

const isNotFound = (cause: unknown): boolean => {
  const selected = coreCause(cause);
  return selected instanceof CoreModuleResponseError && selected.coreError.code === "not_found";
};

const expectVariant = <
  Snapshot extends ProjectWorkspaceReadSnapshot,
  Kind extends Snapshot["value"]["kind"],
>(
  snapshot: Snapshot,
  kind: Kind,
): Extract<Snapshot["value"], { kind: Kind }> => {
  if (snapshot.value.kind === kind) {
    return snapshot.value as Extract<Snapshot["value"], { kind: Kind }>;
  }
  throw new Error(`Core returned ${snapshot.value.kind} for Project Workspace ${kind}`);
};

const sidebarSectionItemPlacementToCore = (
  placement: SidebarSectionItemPlacement,
): Extract<
  ProjectWorkspaceApplyInput["intent"],
  { kind: "move_sidebar_section_item" }
>["placement"] => {
  if (placement.kind === "start" || placement.kind === "end") return placement;
  return {
    kind: placement.kind,
    item: projectWorkspaceSidebarSectionItemRefToCore(placement.item),
  };
};

type CorePageChatIntent = Extract<
  Extract<ProjectWorkspaceApplyInput["intent"], { kind: "mutate_session" }>["intent"],
  { page_id: string }
>;

export const make: Effect.Effect<ProjectWorkspaceService, never, CoreModules | Scope.Scope> =
  Effect.gen(function* () {
    const core = yield* CoreModules;
    const hostWorkspace = yield* HostWorkspace;
    const ownerScope = yield* Scope.Scope;
    const projectUpdateLanes = yield* RcMap.make({
      lookup: (_projectId: string) => Semaphore.make(1),
    });

    const evaluate = <A>(operation: string, run: () => A): ProjectWorkspaceEffect<A> =>
      Effect.try({
        try: run,
        catch: (cause) => projectWorkspaceError(operation, cause),
      });

    const read = (
      operation: string,
      request: ProjectWorkspaceRead,
      projectId?: string | null,
    ): ProjectWorkspaceEffect<ProjectWorkspaceReadSnapshot> =>
      core.workspace
        .read(request, undefined, projectId)
        .pipe(Effect.mapError((cause) => projectWorkspaceError(operation, cause)));

    // A ProjectWorkspace instance belongs to one Space and Member. A revisioned desktop
    // repair can share its completed snapshot briefly with the other windows handling that
    // commit. Ordinary reads only share while simultaneously in flight.
    const catalogReads = yield* RcMap.make({
      idleTimeToLive: (key: string) => (key.startsWith("[null,") ? 0 : "250 millis"),
      lookup: (key: string) => {
        const [, request] = JSON.parse(key) as [number | null, ProjectWorkspaceRead];
        return read(request.kind, request).pipe(
          Effect.tap((result) =>
            Effect.sync(() =>
              logDevRuntimeMetric("core.workspace_tasks_read", () => ({
                queryKind: request.kind,
                projectId:
                  request.kind === "task_window" || request.kind === "task_windows"
                    ? request.project_id
                    : undefined,
                libraryScope:
                  request.kind === "task_window" || request.kind === "task_windows"
                    ? request.library_scope?.kind
                    : undefined,
                hasCursor:
                  request.kind === "task_window"
                    ? Boolean(request.window.after)
                    : request.kind === "task_windows"
                      ? request.lanes.some((lane) => Boolean(lane.window.after))
                      : undefined,
                approxPayloadBytes: approximateJsonPayloadBytes(result.value),
              })),
            ),
          ),
        );
      },
    });
    const readCatalog = (request: ProjectWorkspaceRead, revision?: number) =>
      Effect.scoped(RcMap.get(catalogReads, JSON.stringify([revision ?? null, request]))).pipe(
        Effect.mapError((cause) => projectWorkspaceError(request.kind, cause)),
      );

    const applyWithId = (
      operation: string,
      operationId: string,
      intent: ProjectWorkspaceApplyInput["intent"],
    ): ProjectWorkspaceEffect<ProjectWorkspaceApplyResult> =>
      core.workspace
        .apply({ operationId, intent })
        .pipe(Effect.mapError((cause) => projectWorkspaceError(operation, cause)));

    const apply = (operation: string, intent: ProjectWorkspaceApplyInput["intent"]) =>
      applyWithId(operation, createOperationId(`workspace.${operation}`), intent);

    const mutatePageChat = Effect.fn("ProjectWorkspace.mutatePageChat")(function* (
      operation: string,
      kind: CorePageChatIntent["kind"],
      sessionId: string,
      input: PageChatLinkInput,
    ) {
      const parsed = yield* evaluate(operation, () => {
        if (sessionId.trim().length === 0) throw new Error("Project Session ID is required");
        return PageChatLinkInputSchema.parse(input);
      });
      yield* apply(operation, {
        kind: "mutate_session",
        session_id: sessionId,
        intent: { kind, page_id: parsed.pageId },
      });
    });

    const runOwned = <A, E>(operation: Effect.Effect<A, E>): Effect.Effect<A, E> =>
      Effect.acquireUseRelease(
        operation.pipe(Effect.forkIn(ownerScope, { startImmediately: true })),
        Fiber.join,
        Fiber.interrupt,
      );

    const runSerializedProjectUpdate = <A>(
      projectId: string,
      operation: ProjectWorkspaceEffect<A>,
    ): ProjectWorkspaceEffect<A> =>
      runOwned(
        Effect.scoped(
          Effect.gen(function* () {
            const lane = yield* RcMap.get(projectUpdateLanes, projectId);
            return yield* lane.withPermit(operation);
          }),
        ),
      );

    const readCoreThread = Effect.fn("ProjectWorkspace.readCoreThread")(function* (
      threadId: string,
    ) {
      const snapshot = yield* read("thread.read", { kind: "thread", thread_id: threadId }).pipe(
        Effect.catch((error) => (isNotFound(error) ? Effect.succeed(null) : Effect.fail(error))),
      );
      if (snapshot === null) return null;
      return yield* evaluate("thread.read", () => expectVariant(snapshot, "thread").thread);
    });

    const readThreadExecutionContext = Effect.fn("ProjectWorkspace.readThreadExecutionContext")(
      function* (threadId: string) {
        const snapshot = yield* read("thread.execution-context.read", {
          kind: "execution_context",
          thread_id: threadId,
        }).pipe(
          Effect.catch((error) => (isNotFound(error) ? Effect.succeed(null) : Effect.fail(error))),
        );
        if (snapshot === null) return null;
        return yield* evaluate("thread.execution-context.read", () => {
          const { context } = expectVariant(snapshot, "execution_context");
          return {
            threadId: context.thread.thread_id,
            projectId: context.thread.project_id ?? null,
            dynamicToolCatalogs: context.thread.dynamic_tool_catalogs.map((catalog) => ({
              namespace: catalog.namespace,
              toolsetRevision: catalog.toolset_revision,
            })),
            workspaceRoots: [...context.thread.writable_roots],
            workspaceState: context.workspace_state
              ? {
                  revision: context.workspace_state.revision,
                  applied: context.workspace_state.applied
                    ? projectWorkspaceThreadWorkspaceFromCore(context.workspace_state.applied)
                    : null,
                  pending: context.workspace_state.pending
                    ? projectWorkspaceThreadWorkspaceFromCore(context.workspace_state.pending)
                    : null,
                }
              : null,
          } satisfies DesktopProjectWorkspaceExecutionContext;
        });
      },
    );

    const getThread = Effect.fn("ProjectWorkspace.getThread")(function* (threadId: string) {
      const thread = yield* readCoreThread(threadId);
      return thread ? projectWorkspaceThreadFromCore(thread) : null;
    });

    const readThreadBackendSession = Effect.fn("ProjectWorkspace.readThreadBackendSession")(
      function* (threadId: string) {
        const snapshot = yield* read(
          "thread.backend-session.read",
          projectWorkspaceThreadBackendSessionRead(threadId),
        );
        return yield* evaluate("thread.backend-session.read", () => {
          const session = expectVariant(snapshot, "thread_backend_session").session;
          return session ? projectWorkspaceThreadBackendSessionFromCore(session) : null;
        });
      },
    );

    const bindThreadBackendSession = Effect.fn("ProjectWorkspace.bindThreadBackendSession")(
      function* (input: {
        readonly threadId: string;
        readonly backendBinding: DesktopProjectWorkspaceThreadBackendSession["backendBinding"];
        readonly backendSessionId: string;
        readonly nativeHome?: string;
        readonly expectedBackendSessionId?: string;
        readonly nativeState?: NonNullable<
          DesktopProjectWorkspaceThreadBackendSession["nativeState"]
        >;
      }) {
        yield* apply(
          "thread.backend-session.bind",
          projectWorkspaceBindThreadBackendSessionIntent(input),
        );
        const session = yield* readThreadBackendSession(input.threadId);
        if (session) return session;
        return yield* projectWorkspaceError(
          "thread.backend-session.bind",
          new Error(`Bound backend session not found: ${input.threadId}`),
        );
      },
    );

    const clearThreadBackendSession = Effect.fn("ProjectWorkspace.clearThreadBackendSession")(
      function* (input: {
        readonly threadId: string;
        readonly backendBinding: DesktopProjectWorkspaceThreadBackendSession["backendBinding"];
      }) {
        yield* apply(
          "thread.backend-session.clear",
          projectWorkspaceClearThreadBackendSessionIntent(input),
        );
      },
    );

    // One Core read returns the Session with its linked Thread, so opening a chat costs one round trip.
    const requireSession = Effect.fn("ProjectWorkspace.requireSession")(function* (
      sessionId: string,
      forCallingAgent = false,
    ) {
      const provenance = forCallingAgent ? yield* CoreApplicationAgent : null;
      const request = provenance
        ? { kind: "agent_session" as const, session_id: sessionId, provenance }
        : { kind: "session_detail" as const, session_id: sessionId };
      const snapshot = yield* read("session.read", request, provenance?.authority.actor_project_id);
      const { session: summary, thread } = yield* evaluate("session.read", () =>
        expectVariant(snapshot, request.kind),
      );
      const threadId = summary.thread_id ?? null;
      if (threadId && !thread) {
        return yield* projectWorkspaceError(
          "session.thread.read",
          new Error(`Linked Core Thread not found: ${threadId}`),
        );
      }
      return projectWorkspaceSessionFromCore(
        summary,
        thread
          ? projectWorkspaceSessionThreadFromCore(thread, summary.id, summary.project_id ?? null)
          : null,
      );
    });

    const readSession = Effect.fn("ProjectWorkspace.readSession")(function* (sessionId: string) {
      return yield* requireSession(sessionId).pipe(
        Effect.catch((error) => (isNotFound(error) ? Effect.succeed(null) : Effect.fail(error))),
      );
    });

    const listSessionSideChats = Effect.fn("ProjectWorkspace.listSessionSideChats")(function* (
      sourceSessionId: string,
      input: SessionSideChatWindowInput = {},
    ) {
      const parsed = yield* evaluate("session.side-chats", () =>
        SessionSideChatWindowInputSchema.parse(input),
      );
      const snapshot = yield* read("session.side-chats", {
        kind: "session_side_chats",
        source_session_id: sourceSessionId,
        window: { after: parsed.after ?? null, first: parsed.first ?? 50 },
      });
      return yield* evaluate("session.side-chats", () => {
        const window = expectVariant(snapshot, "session_side_chats").side_chats;
        return {
          items: window.items.map((item) => ({
            sessionId: item.session_id,
            displayTitle: item.display_title,
            createdAt: item.created_at,
            updatedAt: item.updated_at,
            archived: item.archived,
            unread: item.unread,
          })),
          nextCursor: window.next_cursor ?? null,
          projectionRevision: window.authority.projection_revision,
        } satisfies SessionSideChatWindow;
      });
    });

    const taskLane = (input?: ProjectSessionSummaryWindowInput) => ({
      include_archived: input?.includeArchived ?? false,
      placement_scope: input?.placementScope ?? "all",
      lifecycle: input?.lifecycle ?? "all",
      order: input?.order ?? "activity",
      ...(input?.query ? { query: input.query } : {}),
      window: { after: input?.after ?? null, first: input?.first },
    });
    /** One read spans a single scope, regardless of the selection order in each lane. */
    const taskLibraryScope = (
      projectId: string | null,
      lanes: readonly ProjectSessionSummaryWindowInput[],
    ): ProjectWorkspaceEffect<
      Extract<ProjectWorkspaceRead, { kind: "task_window" }>["library_scope"]
    > =>
      evaluate("session.window.scope", () => {
        const first = lanes[0]?.libraryScope ?? null;
        const key = first && homeScopeFilterKey(first);
        if (
          lanes.some(
            ({ libraryScope }) => (libraryScope ? homeScopeFilterKey(libraryScope) : null) !== key,
          )
        )
          throw new Error("Session lanes of one read share its scope");
        if (first && projectId !== null)
          throw new Error("A Library session read cannot also name a single Project");
        if (!first || first.kind === "all") return first;
        return {
          kind: first.kind,
          project_ids: [...first.projectIds],
          projectless: first.projectless,
        };
      });
    const summaryWindowFromCore = (
      tasks: Extract<ProjectWorkspaceReadSnapshot["value"], { kind: "task_window" }>["tasks"],
    ): ProjectSessionSummaryWindow => ({
      items: tasks.items.map(projectWorkspaceTaskFromCore),
      totalCount: tasks.total_count,
      nextCursor: tasks.next_cursor ?? null,
      hasMore: tasks.next_cursor !== null && tasks.next_cursor !== undefined,
      projectionRevision: tasks.authority.projection_revision,
    });

    const listProjectSessionSummaryWindow = Effect.fn(
      "ProjectWorkspace.listProjectSessionSummaryWindow",
    )(function* (
      projectId: string | null,
      input?: ProjectSessionSummaryWindowInput,
      revision?: number,
    ) {
      const parsed = yield* evaluate("session.window", () =>
        ProjectSessionSummaryWindowInputSchema.parse(input ?? {}),
      );
      const snapshot = yield* readCatalog(
        {
          kind: "task_window",
          project_id: projectId,
          library_scope: yield* taskLibraryScope(projectId, [parsed]),
          ...taskLane(parsed),
        },
        revision,
      );
      return yield* evaluate("session.window", () =>
        summaryWindowFromCore(expectVariant(snapshot, "task_window").tasks),
      );
    });

    const listProjectSessionSummaryLanes = Effect.fn(
      "ProjectWorkspace.listProjectSessionSummaryLanes",
    )(function* (
      projectId: string | null,
      input: readonly ProjectSessionSummaryWindowInput[],
      revision?: number,
    ) {
      const lanes = yield* evaluate("session.lanes", () =>
        ProjectSessionSummaryLanesInputSchema.parse(input),
      );
      const snapshot = yield* readCatalog(
        {
          kind: "task_windows",
          project_id: projectId,
          library_scope: yield* taskLibraryScope(projectId, lanes),
          lanes: lanes.map(taskLane),
        },
        revision,
      );
      return yield* evaluate("session.lanes", () =>
        expectVariant(snapshot, "task_windows").lanes.map(summaryWindowFromCore),
      );
    });

    const readProjectSessionCatalogRows = Effect.fn(
      "ProjectWorkspace.readProjectSessionCatalogRows",
    )(function* (sessionIds: readonly string[], revision: number) {
      const ids = yield* evaluate("session.rows", () => {
        if (
          !Array.isArray(sessionIds) ||
          sessionIds.length > 64 ||
          sessionIds.some((id) => typeof id !== "string" || !id || id.length > 512) ||
          !Number.isSafeInteger(revision) ||
          revision < 0
        ) {
          throw new Error("Invalid chat catalog row request");
        }
        return [...new Set(sessionIds)].sort((left, right) => left.localeCompare(right));
      });
      const snapshot = yield* readCatalog({ kind: "task_rows", session_ids: ids }, revision);
      return yield* evaluate("session.rows", (): ProjectSessionCatalogRows => {
        const value = expectVariant(snapshot, "task_rows");
        return {
          projectionRevision: value.projection_revision,
          rows: value.rows.map((row) => ({
            summary: projectWorkspaceTaskFromCore(row.task),
            listed: row.listed,
            builtin: row.builtin,
            sideChat: row.side_chat_source_id
              ? { sourceId: row.side_chat_source_id, title: row.side_chat_title! }
              : null,
            pageIds: row.page_ids,
            hasMorePages: row.has_more_pages,
          })),
        };
      });
    });

    const readSidebarOverview = Effect.fn("ProjectWorkspace.readSidebarOverview")(function* (
      includeArchived = false,
      input?: ProjectSessionSummaryWindowInput,
    ) {
      const snapshot = yield* read("sidebar.overview", {
        kind: "sidebar_overview",
        include_archived: includeArchived,
        pinned_window: { after: input?.after ?? null, first: input?.first ?? 100 },
      });
      return yield* evaluate("sidebar.overview", () =>
        summaryWindowFromCore(expectVariant(snapshot, "sidebar_overview").pinned_tasks),
      );
    });

    const listBuiltinSidebarOrder = Effect.fn("ProjectWorkspace.listBuiltinSidebarOrder")(
      function* (
        lane: BuiltinSidebarLane,
        input: Pick<SidebarSectionWindowInput, "after" | "first"> = {},
      ) {
        const snapshot = yield* read("sidebar.builtin-order.window", {
          kind: "builtin_sidebar_order",
          lane,
          window: { after: input.after ?? null, first: input.first ?? 100 },
        });
        return yield* evaluate("sidebar.builtin-order.window", () => {
          const { items, order_revision } = expectVariant(snapshot, "builtin_sidebar_order");
          return {
            orderRevision: order_revision,
            items: items.items.map(({ item, title }) =>
              item.kind === "project"
                ? { kind: item.kind, projectId: item.project_id, title }
                : { kind: item.kind, sessionId: item.session_id, title },
            ),
            nextCursor: items.next_cursor ?? null,
            hasMore: items.next_cursor != null,
            projectionRevision: items.authority.projection_revision,
          } satisfies BuiltinSidebarOrderWindow;
        });
      },
    );

    const reorderBuiltinSidebarItems = Effect.fn("ProjectWorkspace.reorderBuiltinSidebarItems")(
      function* (command: BuiltinSidebarReorderCommandInput) {
        const applied = yield* applyWithId("sidebar.builtin-order.reorder", command.operationId, {
          kind: "reorder_builtin_sidebar_items",
          lane: command.payload.lane,
          expected_order_revision: command.payload.expectedOrderRevision,
          item_ids: [...command.payload.itemIds],
        });
        return { value: undefined, apply: applied };
      },
    );

    const prioritizeBuiltinSidebarProjects = Effect.fn(
      "ProjectWorkspace.prioritizeBuiltinSidebarProjects",
    )(function* (command: BuiltinSidebarProjectPriorityCommandInput) {
      const applied = yield* applyWithId("sidebar.projects.prioritize", command.operationId, {
        kind: "prioritize_builtin_sidebar_projects",
        lane: command.payload.lane,
        expected_order_revision: command.payload.expectedOrderRevision,
        project_ids: [...command.payload.projectIds],
      });
      return { value: undefined, apply: applied };
    });

    const listSidebarSections = Effect.fn("ProjectWorkspace.listSidebarSections")(function* (
      input: SidebarSectionWindowInput = {},
    ) {
      const snapshot = yield* read("sidebar-section.window", {
        kind: "sidebar_section_window",
        include_deleted: input.includeDeleted ?? false,
        window: { after: input.after ?? null, first: input.first ?? 100 },
      });
      return yield* evaluate("sidebar-section.window", () => {
        const sections = expectVariant(snapshot, "sidebar_section_window").sections;
        return {
          items: sections.items.map(projectWorkspaceSidebarSectionSummaryFromCore),
          nextCursor: sections.next_cursor ?? null,
          hasMore: sections.next_cursor !== null && sections.next_cursor !== undefined,
          projectionRevision: sections.authority.projection_revision,
        } satisfies SidebarSectionWindow;
      });
    });

    const listSidebarSectionItems = Effect.fn("ProjectWorkspace.listSidebarSectionItems")(
      function* (sectionId: string, input: SidebarSectionItemWindowInput = {}) {
        const snapshot = yield* read("sidebar-section.items.window", {
          kind: "sidebar_section_item_window",
          section_id: sectionId,
          include_archived: input.includeArchived ?? false,
          window: { after: input.after ?? null, first: input.first ?? 200 },
        });
        return yield* evaluate("sidebar-section.items.window", () => {
          const items = expectVariant(snapshot, "sidebar_section_item_window").items;
          return {
            items: items.items.map(projectWorkspaceSidebarSectionItemFromCore),
            nextCursor: items.next_cursor ?? null,
            hasMore: items.next_cursor !== null && items.next_cursor !== undefined,
            projectionRevision: items.authority.projection_revision,
          } satisfies SidebarSectionItemWindow;
        });
      },
    );

    const readSessionSidebarPlacements = Effect.fn("ProjectWorkspace.readSessionSidebarPlacements")(
      function* (sessionIds: readonly string[]) {
        const snapshot = yield* read("session.sidebar.placements", {
          kind: "session_sidebar_placements",
          session_ids: [...sessionIds],
        });
        return yield* evaluate("session.sidebar.placements", () =>
          expectVariant(snapshot, "session_sidebar_placements").placements.map(
            projectWorkspaceSessionSidebarPlacementFromCore,
          ),
        );
      },
    );

    const readSidebarSection = Effect.fn("ProjectWorkspace.readSidebarSection")(function* (
      sectionId: string,
      includeDeleted = false,
    ) {
      let after: string | null = null;
      for (let page = 0; page < 500; page += 1) {
        const sections: SidebarSectionWindow = yield* listSidebarSections({
          includeDeleted,
          after,
          first: 200,
        });
        const section = sections.items.find((candidate) => candidate.sectionId === sectionId);
        if (section) return section;
        if (!sections.nextCursor) return null;
        if (sections.nextCursor === after) {
          return yield* projectWorkspaceError(
            "sidebar-section.read",
            new Error("Sidebar Section pagination did not advance"),
          );
        }
        after = sections.nextCursor;
      }
      return yield* projectWorkspaceError(
        "sidebar-section.read",
        new Error("Sidebar Section pagination exceeded its safety bound"),
      );
    });

    const createSidebarSection = Effect.fn("ProjectWorkspace.createSidebarSection")(function* (
      command: SidebarSectionCreateCommandInput,
    ) {
      const { input, sectionId } = command.payload;
      const applied = yield* applyWithId("sidebar-section.create", command.operationId, {
        kind: "create_sidebar_section",
        section_id: sectionId,
        name: input.name,
        initial_item: input.initialItem
          ? projectWorkspaceSidebarSectionItemRefToCore(input.initialItem)
          : null,
      });
      const section = yield* readSidebarSection(sectionId);
      if (section) return { value: section, apply: applied };
      return yield* projectWorkspaceError(
        "sidebar-section.create",
        new Error(`Created Sidebar Section not found: ${sectionId}`),
      );
    });

    const renameSidebarSection = Effect.fn("ProjectWorkspace.renameSidebarSection")(function* (
      command: SidebarSectionRenameCommandInput,
    ) {
      const { input, sectionId } = command.payload;
      const applied = yield* applyWithId("sidebar-section.rename", command.operationId, {
        kind: "rename_sidebar_section",
        section_id: sectionId,
        name: input.name,
        expected_revision: input.expectedRevision,
      });
      const section = yield* readSidebarSection(sectionId);
      if (section) return { value: section, apply: applied };
      return yield* projectWorkspaceError(
        "sidebar-section.rename",
        new Error(`Renamed Sidebar Section not found: ${sectionId}`),
      );
    });

    const deleteSidebarSection = Effect.fn("ProjectWorkspace.deleteSidebarSection")(function* (
      command: SidebarSectionDeleteCommandInput,
    ) {
      const { expectedRevision, sectionId } = command.payload;
      const applied = yield* applyWithId("sidebar-section.delete", command.operationId, {
        kind: "delete_sidebar_section",
        section_id: sectionId,
        expected_revision: expectedRevision,
      });
      return { value: undefined, apply: applied };
    });

    const restoreSidebarSection = Effect.fn("ProjectWorkspace.restoreSidebarSection")(function* (
      command: SidebarSectionRestoreCommandInput,
    ) {
      const { expectedRevision, sectionId } = command.payload;
      const applied = yield* applyWithId("sidebar-section.restore", command.operationId, {
        kind: "restore_sidebar_section",
        section_id: sectionId,
        expected_revision: expectedRevision,
      });
      const section = yield* readSidebarSection(sectionId);
      if (section) return { value: section, apply: applied };
      return yield* projectWorkspaceError(
        "sidebar-section.restore",
        new Error(`Restored Sidebar Section not found: ${sectionId}`),
      );
    });

    const moveSidebarSectionItem = Effect.fn("ProjectWorkspace.moveSidebarSectionItem")(function* (
      command: SidebarSectionMoveItemCommandInput,
    ) {
      const input = command.payload;
      const applied = yield* applyWithId("sidebar-section.item.move", command.operationId, {
        kind: "move_sidebar_section_item",
        item: projectWorkspaceSidebarSectionItemRefToCore(input.item),
        section_id: input.sectionId,
        placement: sidebarSectionItemPlacementToCore(input.placement),
      });
      return { value: undefined, apply: applied };
    });

    const reorderSidebarSections = Effect.fn("ProjectWorkspace.reorderSidebarSections")(function* (
      command: SidebarSectionReorderCommandInput,
    ) {
      const applied = yield* applyWithId("sidebar-section.reorder", command.operationId, {
        kind: "reorder_sidebar_sections",
        section_ids: [...command.payload.sectionIds],
      });
      return { value: undefined, apply: applied };
    });

    const reorderSidebarSectionItems = Effect.fn("ProjectWorkspace.reorderSidebarSectionItems")(
      function* (command: SidebarSectionItemsReorderCommandInput) {
        const applied = yield* applyWithId("sidebar-section.items.reorder", command.operationId, {
          kind: "reorder_sidebar_section_items",
          section_id: command.payload.sectionId,
          items: command.payload.items.map((item) => ({
            placement_id: item.placementId,
            expected_revision: item.expectedRevision,
            expected_rank_key: item.expectedRankKey,
          })),
        });
        return { value: undefined, apply: applied };
      },
    );

    const reorderSidebarSectionSessions = Effect.fn(
      "ProjectWorkspace.reorderSidebarSectionSessions",
    )(function* (command: SidebarSectionSessionsReorderCommandInput) {
      const { orderedSessionIds, sectionId } = command.payload;
      const applied = yield* applyWithId("sidebar-section.sessions.reorder", command.operationId, {
        kind: "reorder_sidebar_section_sessions",
        section_id: sectionId,
        session_ids: [...orderedSessionIds],
      });
      return { value: undefined, apply: applied };
    });

    const archiveSidebarSectionSessions = Effect.fn(
      "ProjectWorkspace.archiveSidebarSectionSessions",
    )(function* (command: SidebarSectionSessionsArchiveCommandInput) {
      const { replacementSessionId, sectionId } = command.payload;
      const applied = yield* applyWithId("sidebar-section.sessions.archive", command.operationId, {
        kind: "archive_sidebar_section_sessions",
        section_id: sectionId,
        replacement_session_id: replacementSessionId,
      });
      if (!replacementSessionId) return { value: null, apply: applied };
      const replacement = yield* requireSession(replacementSessionId);
      if (replacement) return { value: replacement, apply: applied };
      return yield* projectWorkspaceError(
        "sidebar-section.sessions.archive",
        new Error(`Replacement Sidebar Section Session not found: ${replacementSessionId}`),
      );
    });

    const createSessionInSidebarSection = Effect.fn(
      "ProjectWorkspace.createSessionInSidebarSection",
    )(function* (command: SidebarSectionSessionCreateCommandInput) {
      const { input, sessionId } = command.payload;
      const applied = yield* applyWithId("sidebar-section.session.create", command.operationId, {
        kind: "create_session_in_sidebar_section",
        session_id: sessionId,
        section_id: input.sectionId,
        title: input.title?.trim() || NEW_CHAT_TITLE,
        initial_page_ids: [...(input.initialPageIds ?? [])],
      });
      const session = yield* requireSession(sessionId);
      if (session) return { value: session, apply: applied };
      return yield* projectWorkspaceError(
        "sidebar-section.session.create",
        new Error(`Created Sidebar Section Session not found: ${sessionId}`),
      );
    });

    const listProjectWindow = Effect.fn("ProjectWorkspace.listProjectWindow")(function* (
      input: ProjectWindowInput = {},
    ) {
      const snapshot = yield* read("project.window", {
        kind: "project_window",
        include_archived: input.includeArchived ?? false,
        window: { after: input.after ?? null, first: input.first ?? 100 },
      });
      return yield* evaluate("project.window", () => {
        const projects = expectVariant(snapshot, "project_window").projects;
        return {
          items: projects.items.map(projectWorkspaceProjectFromCore),
          nextCursor: projects.next_cursor ?? null,
          hasMore: projects.next_cursor !== null && projects.next_cursor !== undefined,
          storeEpoch: snapshot.store_epoch,
          projectionRevision: projects.authority.projection_revision,
        } satisfies ProjectWindow;
      });
    });

    const listProjects: ProjectWorkspaceEffect<readonly Project[]> = listProjectWindow({
      includeArchived: false,
      first: 200,
    }).pipe(
      Effect.flatMap((window) =>
        window.nextCursor === null
          ? Effect.succeed([...window.items])
          : Effect.fail(
              projectWorkspaceError(
                "project.list",
                new Error("Available Project collection exceeded its fixed Core bound"),
              ),
            ),
      ),
    );

    const readProjectBootstrap: ProjectWorkspaceEffect<DesktopProjectBootstrap> = read(
      "project.bootstrap.read",
      { kind: "project_bootstrap" },
    ).pipe(
      Effect.flatMap((snapshot) =>
        evaluate("project.bootstrap.read", () => ({
          status: expectVariant(snapshot, "project_bootstrap").bootstrap.status,
        })),
      ),
    );

    const readProjectActivitySummaries = Effect.fn("ProjectWorkspace.readProjectActivitySummaries")(
      function* (projectIds: readonly string[]) {
        const snapshot = yield* read("project.activity.read", {
          kind: "project_activity_summaries",
          project_ids: [...projectIds],
        });
        return yield* evaluate("project.activity.read", () => {
          const value = expectVariant(snapshot, "project_activity_summaries");
          const countsFromCore = (counts: typeof value.projectless) => ({
            taskCount: counts.task_count,
            waitingCount: counts.waiting_count,
            unreadCount: counts.unread_count,
            activeCount: counts.active_count,
          });
          return {
            summaries: value.summaries.map((summary) => ({
              projectId: summary.project_id,
              ...countsFromCore(summary),
            })),
            projectless: countsFromCore(value.projectless),
            projectionRevision: value.projection_revision,
          } satisfies ProjectActivitySummaryResult;
        });
      },
    );

    const readSessionLinkedPageSummaries = Effect.fn(
      "ProjectWorkspace.readSessionLinkedPageSummaries",
    )(function* (input: SessionLinkedPageSummaryInput) {
      const parsed = yield* evaluate("session-linked-page.read", () =>
        SessionLinkedPageSummaryInputSchema.parse(input),
      );
      const snapshot = yield* read("session-linked-page.read", {
        kind: "session_linked_page_summaries",
        session_ids: parsed.sessionIds,
      });
      return yield* evaluate("session-linked-page.read", () => {
        const value = expectVariant(snapshot, "session_linked_page_summaries");
        return {
          summaries: value.summaries.map(projectWorkspaceSessionLinkedPageSummaryFromCore),
          libraryId: value.library_id,
          storeEpoch: snapshot.store_epoch,
          projectionRevision: value.projection_revision,
        } satisfies SessionLinkedPageSummaryResult;
      });
    });

    const readPageChatActivitySummaries = Effect.fn(
      "ProjectWorkspace.readPageChatActivitySummaries",
    )(function* (input: PageChatActivitySummaryInput) {
      const parsed = yield* evaluate("page-chat.activity.read", () =>
        PageChatActivitySummaryInputSchema.parse(input),
      );
      const snapshot = yield* read("page-chat.activity.read", {
        kind: "page_chat_activity_summaries",
        page_ids: parsed.pageIds,
      });
      return yield* evaluate("page-chat.activity.read", () => {
        const value = expectVariant(snapshot, "page_chat_activity_summaries");
        return {
          summaries: value.summaries.map(projectWorkspacePageChatActivitySummaryFromCore),
          projectionRevision: value.projection_revision,
        } satisfies PageChatActivitySummaryResult;
      });
    });

    const listPageChatWindow = Effect.fn("ProjectWorkspace.listPageChatWindow")(function* (
      input: PageChatWindowInput,
    ) {
      const parsed = yield* evaluate("page-chat.window.read", () =>
        PageChatWindowInputSchema.parse(input),
      );
      const snapshot = yield* read("page-chat.window.read", {
        kind: "page_chat_window",
        page_id: parsed.pageId,
        include_archived: parsed.includeArchived ?? false,
        window: {
          after: parsed.after ?? null,
          first: parsed.first ?? 50,
        },
      });
      return yield* evaluate("page-chat.window.read", () => {
        const chats = expectVariant(snapshot, "page_chat_window").chats;
        return {
          items: chats.items.map(projectWorkspacePageChatItemFromCore),
          nextCursor: chats.next_cursor ?? null,
          hasMore: chats.next_cursor !== null && chats.next_cursor !== undefined,
          projectionRevision: chats.authority.projection_revision,
        } satisfies PageChatWindow;
      });
    });

    const listBackgroundProcesses = Effect.fn("ProjectWorkspace.listBackgroundProcesses")(
      function* (threadId?: string | null) {
        const snapshot = yield* read("background-process.list", {
          kind: "background_process_window",
          thread_id: threadId?.trim() || null,
          window: { after: null, first: 200 },
        });
        return yield* evaluate("background-process.list", () => {
          const processes = expectVariant(snapshot, "background_process_window").processes;
          if (processes.next_cursor) {
            throw new Error("Background process collection exceeded its fixed Core bound");
          }
          return processes.items.map(projectWorkspaceBackgroundProcessFromCore);
        });
      },
    );

    const listManagedWorktreeWindow = Effect.fn("ProjectWorkspace.listManagedWorktreeWindow")(
      function* (
        input: {
          readonly projectId?: string | null;
          readonly after?: string | null;
          readonly first?: number;
        } = {},
      ) {
        const snapshot = yield* read("managed-worktree.window", {
          kind: "managed_worktree_window",
          project_id: input.projectId ?? null,
          window: { after: input.after ?? null, first: input.first ?? 200 },
        });
        return yield* evaluate("managed-worktree.window", () => {
          const worktrees = expectVariant(snapshot, "managed_worktree_window").worktrees;
          return {
            items: worktrees.items.map((worktree) => ({
              threadId: worktree.thread_id,
              projectId: worktree.project_id,
              sessionId: worktree.session_id ?? null,
              sessionTitle: worktree.session_title ?? null,
              threadName: worktree.thread_name ?? null,
              path: worktree.path,
              linkedAt: worktree.linked_at,
            })),
            nextCursor: worktrees.next_cursor ?? null,
            projectionRevision: worktrees.authority.projection_revision,
          } satisfies DesktopManagedWorktreeWindow;
        });
      },
    );

    const readManagedWorktreeLifecycleSnapshot: ProjectWorkspaceEffect<DesktopManagedWorktreeLifecycleSnapshot> =
      read("managed-worktree.lifecycle.read", {
        kind: "managed_worktree_lifecycle_snapshot",
      }).pipe(
        Effect.flatMap((snapshot) =>
          Effect.gen(function* () {
            const value = yield* evaluate(
              "managed-worktree.lifecycle.read",
              () => expectVariant(snapshot, "managed_worktree_lifecycle_snapshot").snapshot,
            );
            const projects = yield* Effect.forEach(value.projects, (project) =>
              hostWorkspace.resolve(project.sources).pipe(
                Effect.map((sourceRoots) => ({
                  projectId: project.project_id,
                  lifecycle: project.lifecycle,
                  sourceRoots,
                  primaryWorkspaceRoot: sourceRoots[0] ?? null,
                })),
                Effect.mapError(
                  (cause) =>
                    new ProjectWorkspaceError({
                      operation: "managed-worktree.lifecycle.read",
                      cause,
                    }),
                ),
              ),
            );
            return yield* evaluate("managed-worktree.lifecycle.read", () => {
              return {
                projectionRevision: value.projection_revision,
                consumers: value.consumers.map((consumer) => ({
                  threadId: consumer.thread_id,
                  projectId: consumer.project_id ?? null,
                  sessionId: consumer.session_id ?? null,
                  executionHostId: consumer.execution_host_id,
                  cwd: consumer.cwd ?? null,
                  managedWorktreePath: consumer.managed_worktree_path,
                  runtimeWorkspaceRoots: [...consumer.runtime_workspace_roots],
                  archived: consumer.archived,
                  pinnedOrder: consumer.pinned_order ?? null,
                  statusType: consumer.status.status_type,
                  statusActiveFlags: [...consumer.status.active_flags],
                  createdAt: consumer.created_at,
                  updatedAt: consumer.updated_at,
                  linkedAt: consumer.linked_at,
                })),
                projects,
              } satisfies DesktopManagedWorktreeLifecycleSnapshot;
            });
          }),
        ),
      );

    const mutationSidebarReceipt = (
      threads: readonly DesktopProjectWorkspaceThread[] = [],
    ): DesktopProjectWorkspaceSidebar => ({ threads });

    const requireProject = Effect.fn("ProjectWorkspace.requireProject")(function* (
      projectId: string,
    ) {
      const snapshot = yield* read("project.read", {
        kind: "project",
        project_id: projectId,
      });
      return yield* evaluate("project.read", () =>
        projectWorkspaceProjectFromCore(expectVariant(snapshot, "project").project),
      );
    });

    const getProject = Effect.fn("ProjectWorkspace.getProject")(function* (projectId: string) {
      return yield* requireProject(projectId).pipe(
        Effect.catch((error) => (isNotFound(error) ? Effect.succeed(null) : Effect.fail(error))),
      );
    });

    const createProject = Effect.fn("ProjectWorkspace.createProject")(function* (
      command: ProjectCreateCommandInput,
    ) {
      const { input, projectId } = command.payload;
      const applied = yield* applyWithId("project.create", command.operationId, {
        kind: "create_project",
        project_id: projectId,
        name: input.name ?? "",
        description: input.description ?? "",
        appearance: input.appearance ?? null,
        source_roots: input.sources ?? [],
        ...(input.pageKeyPrefix === undefined ? {} : { page_key_prefix: input.pageKeyPrefix }),
      });
      const project = yield* requireProject(projectId);
      return { value: project, apply: applied };
    });

    const reorderProjects = Effect.fn("ProjectWorkspace.reorderProjects")(function* (
      command: ProjectReorderCommandInput,
    ) {
      const applied = yield* applyWithId("project.reorder", command.operationId, {
        kind: "reorder_projects",
        project_ids: command.payload.orderedProjectIds,
      });
      return { value: undefined, apply: applied };
    });

    const setProjectPinned = Effect.fn("ProjectWorkspace.setProjectPinned")(function* (
      command: ProjectPinnedCommandInput,
    ) {
      const { pinned, projectId } = command.payload;
      yield* requireProject(projectId);
      const applied = yield* applyWithId("project.pinned.set", command.operationId, {
        kind: "set_project_pinned",
        project_id: projectId,
        pinned,
      });
      const project = yield* requireProject(projectId);
      return { value: project, apply: applied };
    });

    const setPinnedProjectOrder = Effect.fn("ProjectWorkspace.setPinnedProjectOrder")(function* (
      command: ProjectPinnedOrderCommandInput,
    ) {
      const applied = yield* applyWithId("project.pinned.reorder", command.operationId, {
        kind: "reorder_pinned_projects",
        project_ids: command.payload.orderedProjectIds,
      });
      return { value: undefined, apply: applied };
    });

    const setProjectLifecycle = Effect.fn("ProjectWorkspace.setProjectLifecycle")(function* (
      command: ProjectLifecycleCommandInput,
    ) {
      const { lifecycle, projectId } = command.payload;
      yield* requireProject(projectId);
      const applied = yield* applyWithId("project.lifecycle.set", command.operationId, {
        kind: "set_project_lifecycle",
        project_id: projectId,
        lifecycle,
      });
      const project = yield* requireProject(projectId);
      return { value: project, apply: applied };
    });

    const updateProjectSession = Effect.fn("ProjectWorkspace.updateProjectSession")(function* (
      command: ProjectSessionUpdateCommandInput,
    ) {
      const { input, sessionId } = command.payload;
      const parsed = yield* evaluate("session.update", () =>
        ProjectSessionUpdateInputSchema.parse(input),
      );
      yield* requireSession(sessionId);
      if (parsed.noThreadFallbackTitle === undefined) {
        return yield* projectWorkspaceError(
          "session.update",
          new Error("Project Session update requires one changed field"),
        );
      }
      const applied = yield* applyWithId("session.update", command.operationId, {
        kind: "mutate_session",
        session_id: sessionId,
        intent: { kind: "set_fallback_title", title: parsed.noThreadFallbackTitle },
      });
      return { value: yield* requireSession(sessionId), apply: applied };
    });

    const renameProjectSession = Effect.fn("ProjectWorkspace.renameProjectSession")(function* (
      command: ProjectSessionRenameCommandInput,
    ) {
      const { input, sessionId } = command.payload;
      const parsed = yield* evaluate("session.rename", () =>
        ProjectSessionRenameInputSchema.parse(input),
      );
      yield* requireSession(sessionId);
      const applied = yield* applyWithId("session.rename", command.operationId, {
        kind: "mutate_session",
        session_id: sessionId,
        intent: { kind: "rename", title: parsed.title },
      });
      return { value: yield* requireSession(sessionId), apply: applied };
    });

    const ensureDefaultDraftProjectSession = Effect.fn(
      "ProjectWorkspace.ensureDefaultDraftProjectSession",
    )(function* (command: ProjectSessionEnsureDefaultDraftCommandInput) {
      const applied = yield* applyWithId("session.default.ensure", command.operationId, {
        kind: "ensure_default_draft_session",
        session_id: command.payload.candidateSessionId,
        project_id: command.payload.projectId,
        title: NEW_CHAT_TITLE,
      });
      const [sessionId, ...unexpectedSessionIds] = applied.outcome.affected_session_ids;
      if (!sessionId || unexpectedSessionIds.length > 0) {
        return yield* projectWorkspaceError(
          "session.default.ensure",
          new Error("Core default-draft ensure did not return exactly one Project Session"),
        );
      }
      return { value: yield* requireSession(sessionId), apply: applied };
    });

    const claimDraftProjectSession = Effect.fn("ProjectWorkspace.claimDraftProjectSession")(
      function* (command: ProjectSessionClaimDraftCommandInput) {
        const { operationId, payload } = yield* evaluate("session.draft.claim", () =>
          ProjectSessionClaimDraftCommandSchema.parse(command),
        );
        const applied = yield* applyWithId("session.draft.claim", operationId, {
          kind: "claim_draft_session",
          session_id: payload.sessionId,
          title: payload.title,
        });
        return { value: yield* requireSession(payload.sessionId), apply: applied };
      },
    );

    const createProjectSession = Effect.fn("ProjectWorkspace.createProjectSession")(function* (
      command: ProjectSessionCreateCommandInput,
    ) {
      const { input, sessionId } = command.payload;
      const parsed = yield* evaluate("session.create", () =>
        ProjectSessionCreateInputSchema.parse(input),
      );
      const applied = yield* applyWithId("session.create", command.operationId, {
        kind: "create_session",
        session_id: sessionId,
        project_id: parsed.projectId,
        title: parsed.noThreadFallbackTitle,
        initial_page_ids: parsed.initialPageIds,
      });
      return { value: yield* requireSession(sessionId), apply: applied };
    });

    const deleteProjectSession = Effect.fn("ProjectWorkspace.deleteProjectSession")(function* (
      command: ProjectSessionDeleteCommandInput,
    ) {
      const applied = yield* applyWithId("session.delete", command.operationId, {
        kind: "delete_session",
        session_id: command.payload.sessionId,
      });
      return { value: true, apply: applied };
    });

    const placeProjectSession = Effect.fn("ProjectWorkspace.placeProjectSession")(function* (
      command: ProjectSessionPlaceCommandInput,
    ) {
      const applied = yield* applyWithId("session.place", command.operationId, {
        kind: "place_session",
        session_id: command.payload.sessionId,
        placement: {
          kind: command.payload.placement.kind,
          session_id: command.payload.placement.sessionId,
        },
      });
      return { value: undefined, apply: applied };
    });

    const setProjectSessionPinned = Effect.fn("ProjectWorkspace.setProjectSessionPinned")(
      function* (command: ProjectSessionPinnedCommandInput) {
        const { pinned, sessionId } = command.payload;
        yield* requireSession(sessionId);
        const applied = yield* applyWithId("session.pinned.set", command.operationId, {
          kind: "mutate_session",
          session_id: sessionId,
          intent: { kind: "set_pinned", pinned },
        });
        return { value: yield* requireSession(sessionId), apply: applied };
      },
    );

    const setProjectSessionArchived = Effect.fn("ProjectWorkspace.setProjectSessionArchived")(
      function* (command: ProjectSessionArchiveCommandInput, archived: boolean) {
        const { sessionId } = command.payload;
        yield* requireSession(sessionId);
        const applied = yield* applyWithId(
          archived ? "session.archive" : "session.unarchive",
          command.operationId,
          {
            kind: "mutate_session",
            session_id: sessionId,
            intent: { kind: "set_archived", archived },
          },
        );
        return { value: yield* requireSession(sessionId), apply: applied };
      },
    );

    const recordProjectSessionOpened = Effect.fn("ProjectWorkspace.recordProjectSessionOpened")(
      function* (command: ProjectSessionOpenedCommandInput) {
        const { sessionId } = command.payload;
        yield* requireSession(sessionId);
        const applied = yield* applyWithId("session.opened.record", command.operationId, {
          kind: "mutate_session",
          session_id: sessionId,
          intent: { kind: "record_opened" },
        });
        return { value: undefined, apply: applied };
      },
    );

    const markProjectSessionUnread = Effect.fn("ProjectWorkspace.markProjectSessionUnread")(
      function* (command: ProjectSessionUnreadCommandInput) {
        const { sessionId, unread } = command.payload;
        yield* requireSession(sessionId);
        const applied = yield* applyWithId("session.unread.set", command.operationId, {
          kind: "mutate_session",
          session_id: sessionId,
          intent: { kind: "set_unread", unread },
        });
        return { value: yield* requireSession(sessionId), apply: applied };
      },
    );

    const setProjectSessionSettled = Effect.fn("ProjectWorkspace.setProjectSessionSettled")(
      function* (command: ProjectSessionSettledCommandInput) {
        const { settled, sessionIds } = yield* evaluate("session.settled.validate", () =>
          ProjectSessionSettledInputSchema.parse(command.payload),
        );
        const applied = yield* applyWithId("session.settled.set", command.operationId, {
          kind: "set_sessions_settled",
          session_ids: sessionIds,
          settled,
        });
        return {
          value: { changedSessionIds: applied.outcome.affected_session_ids },
          apply: applied,
        };
      },
    );

    const recordProjectSessionAttention = Effect.fn(
      "ProjectWorkspace.recordProjectSessionAttention",
    )(function* (
      sessionId: string,
      { seen, askedAt, sourceSeen, fromSideChat }: ProjectSessionAttention,
    ) {
      const applied = yield* apply("session.attention.record", {
        kind: "mutate_session",
        session_id: sessionId,
        intent: {
          kind: "record_attention",
          seen,
          source_seen: sourceSeen,
          from_side_chat: fromSideChat,
          ...(askedAt === null ? {} : { asked_at: askedAt }),
        },
      });
      return { staysSetAside: applied.outcome.stays_set_aside ?? false };
    });

    const settleIdleProjectSessions = Effect.fn("ProjectWorkspace.settleIdleProjectSessions")(
      function* (command: ProjectSessionsSettleIdleCommandInput) {
        const idleBefore = yield* evaluate("session.idle.validate", () => {
          const value = command.payload.idleBefore;
          if (!Number.isSafeInteger(value) || value < 0)
            throw new Error("Idle chats are measured from a Unix millisecond instant");
          return value;
        });
        const applied = yield* applyWithId("session.idle.complete", command.operationId, {
          kind: "settle_idle_sessions",
          idle_before_ms: idleBefore,
        });
        return { value: null, apply: applied };
      },
    );

    const setProjectSessionSnooze = Effect.fn("ProjectWorkspace.setProjectSessionSnooze")(
      function* (command: ProjectSessionSnoozeCommandInput) {
        const { sessionId } = command.payload;
        const { snooze } = yield* evaluate("session.snooze.validate", () =>
          ProjectSessionSnoozeInputSchema.parse({ snooze: command.payload.snooze }),
        );
        yield* requireSession(sessionId, true);
        const applied = yield* applyWithId("session.snooze.set", command.operationId, {
          kind: "mutate_session",
          session_id: sessionId,
          intent: snooze ? { kind: "set_snooze", until: snooze.until } : { kind: "end_snooze" },
        });
        return { value: yield* requireSession(sessionId, true), apply: applied };
      },
    );
    const readSessionStart = Effect.fn("ProjectWorkspace.readSessionStart")(function* (
      sessionId: string,
    ) {
      const snapshot = yield* read("session.start.read", {
        kind: "session_start",
        session_id: sessionId,
      });
      const { start } = expectVariant(snapshot, "session_start");
      if (!start) return null;
      return {
        proposalId: start.proposal_id,
        pageId: start.page_id,
        state: start.state,
        failureMessage: start.failure_message ?? null,
        retryable: start.retryable,
      };
    });
    const readSessionWaits = Effect.fn("ProjectWorkspace.readSessionWaits")(function* (
      sessionId: string,
    ) {
      const snapshot = yield* read("session.waits.read", {
        kind: "waits",
        read: { kind: "session", session_id: sessionId },
      });
      return yield* evaluate("session.waits.read", () => {
        const { value } = expectVariant(snapshot, "waits");
        if (value.kind !== "session") throw new Error(`Core returned ${value.kind} for chat Waits`);
        return sessionWaitsFromCore(value);
      });
    });
    const resolveSessionWait = Effect.fn("ProjectWorkspace.resolveSessionWait")(function* (
      command: ProjectSessionWaitResolveCommandInput,
    ) {
      const { operationId, payload } = yield* evaluate("session.wait.resolve.validate", () =>
        ProjectSessionWaitResolveCommandSchema.parse(command),
      );
      // Core checks that the requesting Member may manage the Wait's chat.
      const applied = yield* applyWithId("session.wait.resolve", operationId, {
        kind: "wait",
        command: {
          kind: payload.action === "stop" ? "cancel" : "wake_again",
          wait_id: payload.waitId,
        },
      });
      return { value: undefined, apply: applied };
    });
    const service = ProjectWorkspace.of({
      readSessionStart,
      readSessionWaits,
      resolveSessionWait,
      setProjectSessionSnooze,
      unreadChatCount: read("session.unread.count", { kind: "unread_chat_count" }).pipe(
        Effect.map((snapshot) => expectVariant(snapshot, "unread_chat_count").count),
      ),
      nextSessionSnooze: read("session.snooze.next", { kind: "next_session_snooze" }).pipe(
        Effect.flatMap((snapshot) => {
          const value = expectVariant(snapshot, "next_session_snooze");
          if (!value.session || !value.member_id || !value.next_wake_at)
            return Effect.succeed(null);
          const session = value.session;
          const memberId = value.member_id;
          const snoozedUntil = value.delivery?.snoozed_until ?? session.snooze?.until;
          if (!snoozedUntil) return Effect.succeed(null);
          return requireSession(session.id).pipe(
            Effect.map((current) => ({
              session: current,
              memberId,
              snoozedUntil,
              deliveryId: value.delivery?.delivery_id ?? null,
              wakeAt: value.next_wake_at!,
            })),
          );
        }),
      ),
      consumeSessionSnooze: (sessionId, memberId, snoozedUntil, deliver) =>
        applyWithId("session.snooze.consume", createOperationId("session.snooze.consume"), {
          kind: "mutate_session",
          session_id: sessionId,
          intent: {
            kind: "consume_snooze",
            member_id: memberId,
            snoozed_until: snoozedUntil,
            deliver,
          },
        }).pipe(
          Effect.map((result) => result.outcome.affected_session_ids.includes(sessionId)),
          Effect.catchIf(isNotFound, () => Effect.succeed(false)),
        ),
      completeSessionSnooze: (sessionId, deliveryId, unread) =>
        applyWithId("session.snooze.complete", createOperationId("session.snooze.complete"), {
          kind: "mutate_session",
          session_id: sessionId,
          intent: { kind: "complete_snooze_delivery", delivery_id: deliveryId, unread },
        }).pipe(
          Effect.map((result) => result.outcome.affected_session_ids.includes(sessionId)),
          Effect.catchIf(isNotFound, () => Effect.succeed(false)),
        ),
      deferSessionSnooze: (sessionId, deliveryId) =>
        applyWithId("session.snooze.defer", createOperationId("session.snooze.defer"), {
          kind: "mutate_session",
          session_id: sessionId,
          intent: { kind: "defer_snooze_delivery", delivery_id: deliveryId },
        }).pipe(Effect.asVoid),
      readProjectBootstrap,
      listProjects,
      listProjectWindow,
      listBuiltinSidebarOrder,
      reorderBuiltinSidebarItems,
      prioritizeBuiltinSidebarProjects,
      listSidebarSections,
      listSidebarSectionItems,
      readSessionSidebarPlacements,
      createSidebarSection,
      renameSidebarSection,
      deleteSidebarSection,
      restoreSidebarSection,
      moveSidebarSectionItem,
      reorderSidebarSections,
      reorderSidebarSectionSessions,
      reorderSidebarSectionItems,
      archiveSidebarSectionSessions,
      createSessionInSidebarSection,
      readProjectActivitySummaries,
      readPageChatActivitySummaries,
      readSessionLinkedPageSummaries,
      listPageChatWindow,
      getProject,
      createProject,
      updateProject: Effect.fn("ProjectWorkspace.updateProject")(function* (input) {
        return yield* runSerializedProjectUpdate(
          input.projectId,
          Effect.gen(function* () {
            yield* requireProject(input.projectId);
            const applied = yield* applyWithId("project.update", input.operationId, {
              kind: "update_project",
              project_id: input.projectId,
              expected_binding_revision: input.updates.expectedBindingRevision,
              ...(input.updates.name !== undefined ? { name: input.updates.name } : {}),
              ...(input.updates.description !== undefined
                ? { description: input.updates.description }
                : {}),
              ...(input.updates.appearance !== undefined
                ? { appearance: input.updates.appearance }
                : {}),
              ...(input.updates.sources !== undefined
                ? { source_roots: input.updates.sources }
                : {}),
            });
            const project = yield* requireProject(input.projectId);
            return { value: project, apply: applied } satisfies ProjectWorkspaceUpdateResult;
          }),
        );
      }),
      reorderProjects,
      setProjectPinned,
      setPinnedProjectOrder,
      setProjectLifecycle,
      listProjectSessionSummaryWindow,
      listProjectSessionSummaryLanes,
      readProjectSessionCatalogRows,
      readSidebarOverview,
      getProjectSession: readSession,
      listSessionSideChats,
      updateProjectSession,
      renameProjectSession,
      ensureDefaultDraftProjectSession,
      claimDraftProjectSession,
      createProjectSession,
      createPageFor: Effect.fn("ProjectWorkspace.createPageFor")(function* (input) {
        const parsed = yield* evaluate("page.create-for.parse", () =>
          CreatePageForCommandSchema.parse(input),
        );
        const result = yield* applyWithId("page.create-for", parsed.operationId, {
          kind: "create_page_for",
          for:
            parsed.for.kind === "project"
              ? { kind: "project", project_id: parsed.for.projectId }
              : { kind: "session", session_id: parsed.for.sessionId },
          page_id: parsed.pageId,
          document_id: parsed.documentId,
          title: parsed.title ?? "Untitled",
        });
        return yield* evaluate("page.create-for.result", () => {
          const created = result.outcome.created_page;
          if (!created) throw new Error("Core omitted the created Page");
          const placement = created.placement;
          return {
            pageId: created.page_id,
            projectId: created.project_id ?? null,
            pageKey: created.page_key ?? null,
            placement:
              placement.kind === "library"
                ? { kind: "library", libraryId: placement.library_id }
                : {
                    kind: "data_source",
                    databaseId: placement.database_id,
                    dataSourceId: placement.data_source_id,
                    viewId: placement.view_id,
                  },
          } satisfies CreatePageForResult;
        });
      }),
      linkPageToProjectSession: (sessionId, input) =>
        mutatePageChat("page-chat.link", "link_page", sessionId, input),
      handOffPageToProjectSession: (sessionId, input) =>
        mutatePageChat("page-chat.hand-off", "hand_off_page", sessionId, input),
      unlinkPageFromProjectSession: (sessionId, input) =>
        mutatePageChat("page-chat.unlink", "unlink_page", sessionId, input),
      deleteProjectSession,
      placeProjectSession,
      setProjectSessionPinned,
      archiveProjectSession: (command) => setProjectSessionArchived(command, true),
      unarchiveProjectSession: (command) => setProjectSessionArchived(command, false),
      recordProjectSessionOpened,
      markProjectSessionUnread,
      setProjectSessionSettled,
      recordProjectSessionAttention,
      settleIdleProjectSessions,
      upsertProjectSessionThreadLink: Effect.fn("ProjectWorkspace.upsertProjectSessionThreadLink")(
        function* (input) {
          let outcome: "rejected" | "uncertain" | "committed" = "rejected";
          return yield* Effect.gen(function* () {
            const parsed = yield* evaluate("session.thread.link", () =>
              ProjectSessionThreadLinkInputSchema.parse(input),
            );
            const session = yield* readSession(parsed.sessionId);
            if (!session) {
              return yield* projectWorkspaceError(
                "session.thread.link",
                new Error(`Project session not found: ${parsed.sessionId}`),
              );
            }
            if (session.projectId !== parsed.projectId) {
              return yield* projectWorkspaceError(
                "session.thread.link",
                new Error("Thread project must match the owning session project"),
              );
            }
            const existing = yield* readCoreThread(parsed.threadId);
            const hasForkedFromId = Object.prototype.hasOwnProperty.call(input, "forkedFromId");
            const hasThreadSource = Object.prototype.hasOwnProperty.call(input, "threadSource");
            const hasServiceName = Object.prototype.hasOwnProperty.call(input, "serviceName");
            const hasAgentNickname = Object.prototype.hasOwnProperty.call(input, "agentNickname");
            const hasAgentRole = Object.prototype.hasOwnProperty.call(input, "agentRole");
            const hasAgentPath = Object.prototype.hasOwnProperty.call(input, "agentPath");
            const hasManagedWorktreePath = Object.prototype.hasOwnProperty.call(
              input,
              "managedWorktreePath",
            );
            const hasExecutionProfile = Object.prototype.hasOwnProperty.call(
              input,
              "executionProfile",
            );
            const hasBackendBinding = Object.prototype.hasOwnProperty.call(input, "backendBinding");
            const hasExecutionHostId = Object.prototype.hasOwnProperty.call(
              input,
              "executionHostId",
            );
            outcome = "uncertain";
            yield* apply("session.thread.link", {
              kind: "mutate_session",
              session_id: parsed.sessionId,
              intent: {
                kind: "link_thread",
                thread_id: parsed.threadId,
                expected_project_id: parsed.projectId,
                thread_patch: {
                  project_id: parsed.projectId,
                  ...(hasForkedFromId ? { forked_from_id: parsed.forkedFromId ?? null } : {}),
                  ...(parsed.parentThreadId ? { parent_thread_id: parsed.parentThreadId } : {}),
                  ...(hasThreadSource ? { thread_source: parsed.threadSource ?? null } : {}),
                  ...(hasServiceName ? { service_name: parsed.serviceName ?? null } : {}),
                  ...(hasAgentNickname ? { agent_nickname: parsed.agentNickname ?? null } : {}),
                  ...(hasAgentRole ? { agent_role: parsed.agentRole ?? null } : {}),
                  ...(hasAgentPath ? { agent_path: parsed.agentPath ?? null } : {}),
                  ...(parsed.threadName != null ? { thread_name: parsed.threadName } : {}),
                  thread_preview: parsed.threadPreview ?? existing?.thread_preview ?? "",
                  ...(hasExecutionProfile
                    ? projectWorkspaceExecutionProfilePatchToCore(
                        parsed.executionProfile as CodexExecutionProfile | null,
                      )
                    : {}),
                  ...(hasBackendBinding && parsed.backendBinding
                    ? { backend_binding: parsed.backendBinding }
                    : {}),
                  ...(parsed.runtimeWorkspaceRoots === undefined
                    ? {
                        ...(hasExecutionHostId
                          ? { execution_host_id: parsed.executionHostId }
                          : {}),
                        ...(parsed.cwd != null ? { cwd: parsed.cwd } : {}),
                        ...(hasManagedWorktreePath
                          ? { managed_worktree_path: parsed.managedWorktreePath ?? null }
                          : {}),
                        ...(parsed.projectlessOutputDirectory != null
                          ? { projectless_output_directory: parsed.projectlessOutputDirectory }
                          : {}),
                        ...(parsed.projectlessWorkspaceBrowserRoot != null
                          ? {
                              projectless_workspace_browser_root:
                                parsed.projectlessWorkspaceBrowserRoot,
                            }
                          : {}),
                      }
                    : {}),
                  status: {
                    status_type: parsed.statusType ?? "notLoaded",
                    active_flags: parsed.statusActiveFlags ?? [],
                  },
                  archived: parsed.archived ?? existing?.archived ?? false,
                  ...(!existing && parsed.createdAt !== undefined
                    ? { created_at: parsed.createdAt }
                    : {}),
                  ...(parsed.updatedAt !== undefined ? { updated_at: parsed.updatedAt } : {}),
                  ...(parsed.recencyAt !== undefined ? { recency_at: parsed.recencyAt } : {}),
                },
                ...(parsed.runtimeWorkspaceRoots === undefined
                  ? {}
                  : {
                      execution_location: {
                        execution_host_id:
                          parsed.executionHostId ?? existing?.execution_host_id ?? "local",
                        cwd: parsed.cwd ?? null,
                        managed_worktree_path: parsed.managedWorktreePath ?? null,
                        runtime_workspace_roots: [...parsed.runtimeWorkspaceRoots],
                        projectless_output_directory: parsed.projectlessOutputDirectory ?? null,
                        projectless_workspace_browser_root:
                          parsed.projectlessWorkspaceBrowserRoot ?? null,
                      },
                    }),
              },
            }).pipe(
              Effect.tapError((cause) =>
                Effect.sync(() => {
                  if (coreCause(cause) instanceof CoreModuleResponseError) outcome = "rejected";
                }),
              ),
            );
            outcome = "committed";
            const linked = yield* readSession(parsed.sessionId);
            if (linked?.thread?.threadId === parsed.threadId) return linked.thread;
            return yield* projectWorkspaceError(
              "session.thread.link",
              new Error("Unable to attach project session thread"),
            );
          }).pipe(
            Effect.mapError(
              (cause) =>
                new ProjectWorkspaceError({
                  operation: "session.thread.link",
                  cause,
                  threadAdmissionOutcome: outcome,
                }),
            ),
          );
        },
      ),
      detachProjectSessionThread: Effect.fn("ProjectWorkspace.detachProjectSessionThread")(
        function* (sessionId) {
          const session = yield* readSession(sessionId);
          if (!session?.thread) return false;
          yield* apply("session.thread.detach", {
            kind: "mutate_session",
            session_id: sessionId,
            intent: { kind: "unlink_thread", thread_id: session.thread.threadId },
          });
          return true;
        },
      ),
      getThread,
      readThreadBackendSession,
      bindThreadBackendSession,
      clearThreadBackendSession,
      upsertThread: Effect.fn("ProjectWorkspace.upsertThread")(function* (threadId, patch) {
        yield* apply("thread.upsert", {
          kind: "upsert_thread",
          thread_id: threadId,
          patch: projectWorkspaceThreadPatchToCore(patch),
        });
        const thread = yield* getThread(threadId);
        if (thread) return thread;
        return yield* projectWorkspaceError(
          "thread.upsert",
          new Error(`Unable to read upserted Codex Thread '${threadId}'`),
        );
      }),
      updateThread: Effect.fn("ProjectWorkspace.updateThread")(function* (threadId, patch) {
        const applied = yield* apply("thread.update", {
          kind: "update_thread",
          thread_id: threadId,
          patch: projectWorkspaceThreadPatchToCore(patch),
        }).pipe(
          Effect.map(() => true),
          Effect.catch((error) => (isNotFound(error) ? Effect.succeed(false) : Effect.fail(error))),
        );
        return applied ? yield* getThread(threadId) : null;
      }),
      setThreadExecutionLocation: Effect.fn("ProjectWorkspace.setThreadExecutionLocation")(
        function* (threadId, location) {
          const applied = yield* apply("thread.execution-location.set", {
            kind: "set_thread_execution_location",
            thread_id: threadId,
            location: {
              execution_host_id: location.executionHostId,
              cwd: location.cwd,
              managed_worktree_path: location.managedWorktreePath,
              runtime_workspace_roots: [...location.runtimeWorkspaceRoots],
              projectless_output_directory: location.projectlessOutputDirectory,
              projectless_workspace_browser_root: location.projectlessWorkspaceBrowserRoot,
            },
          }).pipe(
            Effect.map(() => true),
            Effect.catch((error) =>
              isNotFound(error) ? Effect.succeed(false) : Effect.fail(error),
            ),
          );
          return applied ? yield* getThread(threadId) : null;
        },
      ),
      moveThread: Effect.fn("ProjectWorkspace.moveThread")(function* (input) {
        const operationId = createOperationId("workspace.move-thread");
        const intent = yield* evaluate("thread.move", () => ({
          kind: "move_thread" as const,
          thread_id: input.threadId,
          source: projectWorkspaceThreadLaneToCore(input.sourceProjectId),
          target: projectWorkspaceThreadLaneToCore(input.targetProjectId),
          placement: projectWorkspaceThreadMovePlacementToCore(input),
          metadata: projectWorkspaceThreadMoveMetadataToCore(input.metadata),
          ...(input.workspaceTransition === undefined
            ? {}
            : {
                workspace_transition: {
                  revision: input.workspaceTransition.revision,
                  pending: input.workspaceTransition.pending
                    ? projectWorkspaceThreadWorkspaceToCore(input.workspaceTransition.pending)
                    : null,
                },
              }),
          ...(input.runtimeWorkspaceRoots === undefined
            ? {}
            : { runtime_workspace_roots: [...input.runtimeWorkspaceRoots] }),
        }));
        const applied = yield* applyWithId("thread.move", operationId, intent);
        const thread = yield* getThread(input.threadId);
        if (!thread) {
          return yield* projectWorkspaceError(
            "thread.move",
            new Error(`Unable to read moved Codex Thread '${input.threadId}'`),
          );
        }
        return { thread, operationId, projectionRevision: applyResultCursor(applied) };
      }),
      selectThreadReadStateIdentity: (identityKey, hostKeys) =>
        apply("thread.read-state.select", {
          kind: "select_thread_read_state_identity",
          identity_key: identityKey,
          execution_host_keys: hostKeys,
        }).pipe(Effect.asVoid),
      readIdentityThreadReadState: Effect.fn("ProjectWorkspace.readIdentityThreadReadState")(
        function* (identityKey) {
          const result: Record<string, string[]> = {};
          let after: string | null = null;
          do {
            const snapshot: ProjectWorkspaceReadSnapshot = yield* read("thread.read-state.read", {
              kind: "thread_read_state",
              identity_key: identityKey,
              window: { after, first: 200 },
            });
            const { entries } = expectVariant(snapshot, "thread_read_state");
            for (const entry of entries.items) {
              (result[entry.execution_host_key] ??= []).push(entry.thread_id);
            }
            after = entries.next_cursor ?? null;
          } while (after !== null);
          return result;
        },
      ),
      setIdentityThreadUnread: (identityKey, executionHostKey, threadId, unread) =>
        apply("thread.read-state.set", {
          kind: "set_identity_thread_unread",
          identity_key: identityKey,
          execution_host_key: executionHostKey,
          thread_id: threadId,
          unread,
        }).pipe(Effect.asVoid),
      clearIdentityThreadReadState: (identityKey) =>
        apply("thread.read-state.clear", {
          kind: "clear_identity_thread_read_state",
          identity_key: identityKey,
        }).pipe(Effect.asVoid),
      setThreadUnread: Effect.fn("ProjectWorkspace.setThreadUnread")(function* (threadId, unread) {
        const applied = yield* apply("thread.unread.set", {
          kind: "set_thread_unread",
          thread_id: threadId,
          unread,
        }).pipe(
          Effect.map(() => true),
          Effect.catch((error) => (isNotFound(error) ? Effect.succeed(false) : Effect.fail(error))),
        );
        return applied ? yield* getThread(threadId) : null;
      }),
      setThreadArchived: Effect.fn("ProjectWorkspace.setThreadArchived")(
        function* (threadId, archived) {
          yield* apply("thread.archived.set", {
            kind: "set_thread_archived",
            thread_id: threadId,
            archived,
          }).pipe(Effect.catch((error) => (isNotFound(error) ? Effect.void : Effect.fail(error))));
          return mutationSidebarReceipt();
        },
      ),
      deleteThread: Effect.fn("ProjectWorkspace.deleteThread")(function* (threadId) {
        const existing = yield* readCoreThread(threadId);
        if (!existing) return { deleted: false, sidebar: mutationSidebarReceipt() };
        yield* apply("thread.delete", { kind: "delete_thread", thread_id: threadId });
        return { deleted: true, sidebar: mutationSidebarReceipt() };
      }),
      observeAppServerThreadWindow: Effect.fn("ProjectWorkspace.observeAppServerThreadWindow")(
        function* (sweepId, threadIds) {
          yield* apply("thread.sweep.observe", {
            kind: "observe_app_server_thread_window",
            sweep_id: sweepId,
            thread_ids: [...threadIds],
          });
        },
      ),
      reconcileAppServerThreadSweep: Effect.fn("ProjectWorkspace.reconcileAppServerThreadSweep")(
        function* (sweepId, limit = 100) {
          const committed = yield* apply("thread.sweep.reconcile", {
            kind: "reconcile_app_server_thread_sweep",
            sweep_id: sweepId,
            limit,
          });
          return {
            threadIds: committed.outcome.affected_thread_ids,
            projectIds: committed.outcome.affected_project_ids,
          };
        },
      ),
      readThreadExecutionContext,
      replaceThreadDynamicToolCatalogs: Effect.fn(
        "ProjectWorkspace.replaceThreadDynamicToolCatalogs",
      )(function* (threadId, catalogs) {
        yield* apply("thread.dynamic-tools.replace", {
          kind: "replace_thread_dynamic_tool_catalogs",
          thread_id: threadId,
          catalogs: catalogs.map((catalog) => ({
            namespace: catalog.namespace,
            toolset_revision: catalog.toolsetRevision,
          })),
        });
        const context = yield* readThreadExecutionContext(threadId);
        if (context) return context.dynamicToolCatalogs;
        return yield* projectWorkspaceError(
          "thread.dynamic-tools.replace",
          new Error(`Updated Core Thread not found: ${threadId}`),
        );
      }),
      mergeThreadWritableRoots: Effect.fn("ProjectWorkspace.mergeThreadWritableRoots")(
        function* (threadId, roots) {
          yield* apply("thread.writable-roots.merge", {
            kind: "merge_thread_writable_roots",
            thread_id: threadId,
            roots: [...roots],
          });
          const context = yield* readThreadExecutionContext(threadId);
          if (context) return context.workspaceRoots;
          return yield* projectWorkspaceError(
            "thread.writable-roots.merge",
            new Error(`Updated Core Thread not found: ${threadId}`),
          );
        },
      ),
      replaceThreadWritableRoots: Effect.fn("ProjectWorkspace.replaceThreadWritableRoots")(
        function* (threadId, roots) {
          yield* apply("thread.writable-roots.replace", {
            kind: "replace_thread_writable_roots",
            thread_id: threadId,
            roots: [...roots],
          });
          const context = yield* readThreadExecutionContext(threadId);
          if (context) return context.workspaceRoots;
          return yield* projectWorkspaceError(
            "thread.writable-roots.replace",
            new Error(`Updated Core Thread not found: ${threadId}`),
          );
        },
      ),
      commitThreadWorkspaceTransition: Effect.fn(
        "ProjectWorkspace.commitThreadWorkspaceTransition",
      )(function* (threadId, revision, workspace) {
        yield* apply("thread.workspace-transition.commit", {
          kind: "commit_thread_workspace_transition",
          thread_id: threadId,
          revision,
          workspace: projectWorkspaceThreadWorkspaceToCore(workspace),
        });
      }),
      listBackgroundProcesses,
      listManagedWorktreeWindow,
      readManagedWorktreeLifecycleSnapshot,
      upsertBackgroundProcess: Effect.fn("ProjectWorkspace.upsertBackgroundProcess")(function* (
        input,
        options = {},
      ) {
        yield* apply("background-process.upsert", {
          kind: "upsert_background_process",
          process: {
            id: input.id,
            thread_id: input.threadId,
            thread_title: input.threadTitle,
            item_id: input.itemId,
            turn_id: input.turnId,
            command: input.command,
            cwd: input.cwd,
            process_id: input.processId,
            os_pid: input.osPid,
            terminal_session_id: input.terminalSessionId,
            source: input.source,
            started_at_ms: input.startedAtMs,
            updated_at_ms: input.updatedAtMs,
          },
          preserve_started_at: options.preserveStartedAt ?? true,
        });
        const persisted = (yield* listBackgroundProcesses(input.threadId)).find(
          (candidate) => candidate.id === input.id,
        );
        if (persisted) return persisted;
        return yield* projectWorkspaceError(
          "background-process.upsert",
          new Error(`Updated Core background process not found: ${input.id}`),
        );
      }),
      setThreadPinned: Effect.fn("ProjectWorkspace.setThreadPinned")(function* (threadId, pinned) {
        yield* apply("thread.pinned.set", {
          kind: "set_thread_pinned",
          thread_id: threadId,
          pinned,
        }).pipe(Effect.catch((error) => (isNotFound(error) ? Effect.void : Effect.fail(error))));
        const thread = yield* getThread(threadId);
        return mutationSidebarReceipt(thread ? [thread] : []);
      }),
    } satisfies ProjectWorkspaceService);

    return service;
  });

export const live: Layer.Layer<ProjectWorkspace, never, CoreModules> = Layer.effect(
  ProjectWorkspace,
  make,
);
