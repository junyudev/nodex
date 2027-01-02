import type { ChatSnoozeRequest } from "../../../shared/chat-snooze";
import type { WorkbenchFocusAttempt } from "@/lib/workbench-focus-landing";
import { getIntl, useIntl } from "@/lib/i18n";
import { localProjectSourceRoots } from "../../../shared/project-sources";
import {
  Fragment,
  memo,
  useLayoutEffect,
  type ComponentProps,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import type { InboxCounts } from "../../../shared/inbox";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { NodexHomeMark } from "@/components/ui/nodex-home-mark";
import type { NodexHoverCardTakeover } from "@/components/ui/hover-card";
import { NodexTooltip } from "@/components/ui/tooltip";
import type { AttentionViewTip } from "@/features/tips/attention-view-tip";
import { ATTENTION_VIEW_TIP_CHATS } from "@/features/tips/tips-model";
import { useControlTipTurn } from "@/features/tips/tips-on-screen";
import { codexSidebarProjectThreadContainerId } from "../../../shared/codex-sidebar-thread-move";
import {
  CodexProjectRow,
  CodexProjectSessionList,
  CodexSidebarActionButton,
  CodexSidebarSection,
  CodexSidebarThreadRow,
  SidebarProjectlessPlaceRow,
  resolveCodexNewChatShortcutLabel,
  resolveCodexInboxShortcutLabel,
  resolveCodexPageSearchShortcutLabel,
  type CodexProjectRowDndCapability,
} from "./codex-sidebar";
import { createSidebarCardRelay } from "./sidebar-card-relay";
import type { ArchiveThreadItem } from "./project-archive-chats-dialog";
import { SidebarDropIndicator } from "./sidebar-drop-indicator";
import {
  SIDEBAR_SCROLL_AREA_CLASS,
  SidebarInboxButton,
  SidebarNewChatButton,
  WorkbenchSidebarHeader,
} from "./sidebar-new-chat-controls";
import { useSidebarScrollChrome } from "./use-sidebar-scroll-chrome";
import {
  SidebarProjectSortableContext,
  replaceVisibleOrder,
  useSidebarGroupReorderController,
  type SidebarGroupDndController,
} from "./sidebar-project-group-dnd";
import { SidebarProjectsSectionActions } from "./sidebar-projects-section-actions";
import { SidebarModSections } from "./sidebar-mod-sections";
import { SidebarReorderDndProvider, type SidebarProjectDropRequest } from "./sidebar-reorder-dnd";
import { resolveSidebarSectionItemPlacement } from "./sidebar-section-item-dnd";
import {
  SidebarThreadDropContainer,
  SidebarThreadReorderRows,
  SidebarThreadSortableRows,
  resolveSidebarThreadKeysWithPendingDrops,
  usePendingSidebarThreadDrops,
  useReportSidebarThreadCanonicalLanes,
  useSidebarPinnedDropContainer,
  useSidebarThreadReorderController,
  type SidebarThreadCanonicalLanes,
  type SidebarThreadDropCommit,
  type SidebarThreadDropRequest,
} from "./sidebar-thread-reorder";
import type { StableWorktreeEntry } from "./stable-worktree-production";
import { StableWorktreeSidebarRows } from "./stable-worktree-sidebar-row";
import { NewChatIcon, ChatIcon } from "@/components/shared/icons";
import { toast } from "@/components/ui/toast";
import {
  moveToSection,
  reportProjectMoveFailure,
  reportProjectPinFailure,
} from "@/lib/workspace-section-actions";
import { useCurrentSpace } from "@/features/spaces/spaces-runtime";
import { isHostedChat } from "@/lib/hosted-chat";
import {
  CODEX_SIDEBAR_PROJECTLESS_THREAD_MAX_ITEMS,
  CODEX_SIDEBAR_PROJECT_GROUP_MAX_GROUPS,
  CODEX_SIDEBAR_PROJECT_THREAD_MAX_ITEMS,
  CODEX_SIDEBAR_PROJECT_THREAD_PAGER_ROW_CLASS,
} from "@/lib/codex-sidebar-pagination";
import {
  isCodexSidebarRootThread,
  replaceVisibleCodexSidebarThreadKeyOrder,
  resolveCodexSidebarThreadHomeContainerId,
  orderSidebarPinnedSessionKeys,
  type CodexSidebarProjectGroup,
  type CodexSidebarThreadSyncModel,
} from "@/lib/codex-sidebar-thread-sync";
import { projectActivitySummariesQueryOptions } from "@/lib/query-options";
import { useSidebarRuntimeGroupActivity } from "@/lib/use-sidebar-runtime-group-activity";
import {
  hasSessionConversation,
  runtimeSessionLiveIndicator,
  sideChatWorkingSources,
  runtimeSessionTarget,
  sessionExecutionThreadId,
} from "@/lib/session-execution";
import { useAgentRuntimeActivities } from "@/lib/agent-runtime-session-activity";
import {
  countChatsAskingReader,
  resolveChatAfterLeaving,
  resolveSettleableReadChats,
  SIDEBAR_CHAT_LANES,
  sidebarChatNeedsReader,
  type SidebarAutoSettleDays,
  type SidebarChatPreviewLines,
  type SidebarLifecycleChat,
  type SidebarOptionalShelf,
  type SidebarOrganize,
} from "@/lib/sidebar-chat-lifecycle";
import { resolveSidebarGroupStatus, SIDEBAR_GROUP_STATUS_LABELS } from "@/lib/sidebar-status";
import { SidebarStatusIndicator } from "./sidebar-status-indicator";
import { projectSidebarThreadRowLiveView } from "@/lib/sidebar-thread-row-live-view";
import {
  listExpandedVisibleProjectGroupIds,
  listReopenableVisibleProjectGroupIds,
  resolveSidebarProjectGroupCollapseAction,
  type SidebarProjectGroupCollapseAction,
} from "@/lib/sidebar-project-group-collapse-action";
import type {
  CodexSidebarThreadItem,
  Project,
  ProjectLifecycleMutationResult,
  ProjectOrderInput,
  ProjectPinnedInput,
  ProjectPinnedOrderInput,
  ProjectSession as ProjectSessionDomain,
  ProjectSessionPlacement,
  ProjectUpdateInput,
} from "@/lib/types";
import type { SessionLinkedPage } from "@/lib/session-linked-page";
import type { LinkedPageStatusPort } from "@/lib/linked-page-status-runtime";
import { CODEX_AGENT_BACKEND_BINDING } from "../../../shared/agent-backend";
import { useMoveLibraryRoot } from "@/lib/library-root-moves";
import { cn } from "@/lib/utils";
import {
  projectSessionProjectionsByProject,
  type WorkbenchLibrarySessionLane,
  type WorkbenchSessionCollection,
  type WorkbenchSessionCollectionState,
} from "@/lib/use-workbench-session-catalog";
import { projectSessionSummaryToDomain } from "@/lib/workbench-session-presentation";
import type {
  SidebarChatOrder,
  SidebarCollapsibleSectionsState,
  SidebarDisclosureSectionId,
  SidebarListExtraPagesState,
  SidebarListId,
} from "@/lib/sidebar-section-prefs";
import {
  listSortableSidebarSessionKeys,
  resolveSidebarSessionPlacement,
} from "@/lib/sidebar-session-placement";
import { SidebarPaginatedItems, SidebarPaginatedRows } from "./sidebar-paginated-items";
import { SidebarChatLaneSection, SidebarSettleReadChatsButton } from "./sidebar-chat-lanes";
import {
  useSidebarChatLanes,
  useSidebarLaneHold,
  useSnoozedLanePresentation,
} from "./use-sidebar-chat-lanes";
import { pageTurnPhrase, type PageTurnHolder } from "@/lib/page-turn-phrase";
import { useReviewDecisions } from "@/lib/page-accept-undo";
import { decisionOnTurn, settledByReviewDecision } from "@/lib/review-decision";
import {
  listWithShownChat,
  shownSidebarThreadKeys,
  sidebarSectionLists,
  type SidebarChatList,
} from "@/lib/sidebar-chat-lists";
import { SidebarChatsSectionMenu } from "./sidebar-chats-section-menu";
import { SidebarAttentionViewToggle, SidebarLaneViewMenu } from "./sidebar-view-menu";
import { useChoiceOutsideSession, useChosenSessionId, useSessionSelected } from "./session-choice";
import { replaceEqualDeep } from "@/lib/structural-sharing";
import {
  HomeScopeContext,
  PROJECTLESS_PLACE,
  SidebarHiddenPlaces,
  SidebarHomeScopeList,
  useHomeScopeControls,
  useHomeScopePlaces,
  type HomeScopeControls,
} from "./sidebar-home-scope";
import {
  ALL_HOME_SCOPE,
  homeScopeFilter,
  homeScopeFilterKey,
  homeScopeIncludes,
  homeScopeKey,
  homeScopeShowsAll,
  showInHomeScope,
  type HomeScope,
  type HomeScopeMember,
  type HomeSoloGroup,
} from "../../../shared/home-scope";
import {
  homePlaceListed,
  homeScopeInboxProjectId,
  homeScopePlaceStatus,
  homeScopeRowNamesProject,
  resolveHomeNewChatProjectId,
  type HomePlaceHold,
  type HomeScopePlaceActivity,
} from "@/lib/home-scope-view";
import { mergeRuntimeProjectActivity } from "@/lib/sidebar-runtime-group-activity";
import {
  SidebarCustomSections,
  SidebarProjectSectionMenu,
  useSidebarSectionsCatalog,
} from "./sidebar-custom-sections";
import {
  readSidebarSectionContainerId,
  sidebarSectionContainerId,
} from "../../../shared/sidebar-sections";
import { WorkbenchSidebarFrame, type WorkbenchSidebarFrameProps } from "./workbench-sidebar-frame";
type ProjectSession = ProjectSessionDomain;
const IDLE_SESSION_COLLECTION_STATE = { kind: "idle" } as const;

function SidebarSessionCollectionFallback({
  state,
  loadingText,
  emptyText,
  placement,
  onRetry,
}: {
  state: WorkbenchSessionCollectionState;
  loadingText: string | null;
  emptyText: string | null;
  placement: "section" | "project-child";
  onRetry: () => void | Promise<void>;
}) {
  const intl = useIntl();
  const rowClassName = cn(
    "py-row-y text-sm",
    placement === "project-child" ? "pr-row-x pl-8" : "px-row-x",
  );

  if (state.kind === "loading") {
    if (!loadingText) return null;
    return (
      <div className={cn(rowClassName, "text-token-description-foreground")} role="listitem">
        {loadingText}
      </div>
    );
  }

  if (state.kind === "error") {
    return (
      <div className={rowClassName} role="listitem">
        <NodexTooltip tooltipContent={state.message} side="top">
          <button
            type="button"
            className="text-token-description-foreground hover:text-token-foreground"
            aria-label={intl.formatMessage(
              {
                id: "workbench.workbenchSessionSidebar.retryChatsLabel",
                defaultMessage: "Retry chats: {reason}",
              },
              { reason: state.message },
            )}
            onClick={() => void onRetry()}
          >
            {intl.formatMessage({
              id: "workbench.workbenchSessionSidebar.retryChats",
              defaultMessage: "Retry chats",
            })}
          </button>
        </NodexTooltip>
      </div>
    );
  }

  if (state.kind !== "ready" || !emptyText) return null;

  return (
    <div className={cn(rowClassName, "text-token-description-foreground")} role="listitem">
      {emptyText}
    </div>
  );
}

export type { SidebarResizePhase, SidebarResizeSurface } from "./workbench-sidebar-frame";

/** A chat the sidebar lists, in the order a person travels them with the keyboard. */
export interface SidebarVisibleChat {
  readonly sessionId: string;
  /** It asks something of its reader: an answer, an approval, or a look at its news. */
  readonly needsReader: boolean;
  /** It waits on its reader now, so it cannot be settled until they answer. */
  readonly waitsOnReader: boolean;
  /** It is still open for its reader, in a list that settling it would take it out of. */
  readonly open: boolean;
}

/** The reader's own chat lifecycle, as the sidebar shows and changes it. */
export interface SidebarChatLifecycle {
  readonly organize: SidebarOrganize;
  readonly onOrganizeChange: (organize: SidebarOrganize) => void;
  readonly autoSettleDays: SidebarAutoSettleDays;
  readonly onAutoSettleDaysChange: (days: SidebarAutoSettleDays) => void;
  /**
   * Every Project's open chats by attention; read while Attention view is on, and while its tip
   * waits to know when the view would help.
   */
  readonly openLane: WorkbenchLibrarySessionLane;
  /** Attention view's tip while it may still be said. */
  readonly attentionViewTip: AttentionViewTip | null;
  /** Every Project's settled chats, read only while their shelf is open. */
  readonly settledLane: WorkbenchLibrarySessionLane;
  readonly onToggleSessionSettled: (session: ProjectSessionDomain) => void | Promise<void>;
  /** Snoozes a chat, or wakes it with null. */
  readonly onSnoozeSession: (
    session: ProjectSessionDomain,
    snooze: ChatSnoozeRequest | null,
  ) => void | Promise<void>;
  /** Accepts the work a chat's Page waits for the reader to review; that settles the chat. */
  readonly onAcceptSessionWork: (session: ProjectSessionDomain) => void | Promise<void>;
  /** Settles every chat named at once, with one Undo for all of them. */
  readonly onSettleSessions: (sessions: readonly ProjectSessionDomain[]) => void | Promise<void>;
  /** Opens the Settled page, which shows the settled chats of the places Home shows. */
  readonly onOpenSettledChats: () => void;
  readonly snoozeShortcutLabel?: string;
  readonly settleShortcutLabel?: string;
  readonly onVisibleChatsChange: (chats: readonly SidebarVisibleChat[]) => void;
  readonly organizeShortcutLabel?: string;
  /**
   * The places this window's Home shows, already narrowed to the listed Projects. Both
   * arrangements, the Settled shelf, the Inbox entry and New chat follow it.
   */
  readonly homeScope: HomeScope;
  readonly onHomeScopeChange: (scope: HomeScope) => void;
  /** Places recently soloed together, most recent first. */
  readonly recentHomeSolos: readonly HomeSoloGroup[];
  readonly onRememberHomeScope: (scope: HomeScope) => void;
  readonly homeScopePickerOpen: boolean;
  readonly onHomeScopePickerOpenChange: (open: boolean) => void;
  readonly homeScopeShortcutLabel?: string;
  readonly homeScopeAllShortcutLabel?: string;
  /**
   * The chat on screen. The sidebar always gives it one row in the list it belongs to, whether or
   * not that list has read it, is collapsed, or is left out of view, until another chat opens.
   */
  readonly shownSession: ProjectSession | null;
  /** The lists Attention view leaves out. */
  readonly hiddenShelves: readonly SidebarOptionalShelf[];
  readonly onHiddenShelvesChange: (shelves: readonly SidebarOptionalShelf[]) => void;
  /** The lines its rows give to what each chat is about. */
  readonly previewLines: SidebarChatPreviewLines;
  readonly onPreviewLinesChange: (lines: SidebarChatPreviewLines) => void;
  /** Whether Attention view's Projects show their solo and mute switches. */
  readonly soloMute: boolean;
  readonly onSoloMuteChange: (soloMute: boolean) => void;
}

/**
 * A team Space names itself, so the person always knows whose work they are looking at. The
 * person's own Nodex carries its mark.
 */
function useHomeTitle(): { title: string; ownNodex: boolean } {
  const space = useCurrentSpace();
  return space.kind === "team"
    ? { title: space.name, ownNodex: false }
    : { title: "Nodex", ownNodex: true };
}

/** A chat row shows only the reader's own Turns, so it words them for the reader. */
const READER: PageTurnHolder = { you: true, name: "" };

function reportSidebarThreadReorderError(): void {
  toast.danger(
    getIntl().formatMessage({
      id: "workbench.workbenchSessionSidebar.reorderTaskFailed",
      defaultMessage: "Couldn’t reorder task",
    }),
  );
}

function reportSidebarProjectReorderError(): void {
  toast.danger(
    getIntl().formatMessage({
      id: "workbench.workbenchSessionSidebar.reorderProjectFailed",
      defaultMessage: "Couldn’t reorder project",
    }),
  );
}

function SidebarProjectGroupRowsContent({
  visibleItems,
  pager,
  emptyText,
  loading,
  reorderGroups,
  renderProjectGroup,
  segmentOf,
}: {
  /** Runs a Project keeps to while it moves, such as the pinned ones that lead the list. */
  segmentOf?: (projectId: string) => string;
  visibleItems: CodexSidebarProjectGroup[];
  pager: ReactNode;
  emptyText: string;
  loading: boolean;
  reorderGroups: (nextVisibleGroupIds: string[]) => void | Promise<void>;
  renderProjectGroup: (
    group: CodexSidebarProjectGroup,
    controller: SidebarGroupDndController,
  ) => ReactNode;
}) {
  const intl = useIntl();
  const visibleGroupIds = useMemo(
    () => visibleItems.map((group) => group.project.id),
    [visibleItems],
  );
  const visibleGroupById = useMemo(
    () => new Map(visibleItems.map((group) => [group.project.id, group] as const)),
    [visibleItems],
  );
  const reorder = useSidebarGroupReorderController({
    groupIds: visibleGroupIds,
    reorderGroups,
    segmentOf,
  });
  const orderedVisibleItems = useMemo(
    () =>
      reorder.groupIds
        .map((projectId) => visibleGroupById.get(projectId))
        .filter((group): group is CodexSidebarProjectGroup => Boolean(group)),
    [reorder.groupIds, visibleGroupById],
  );

  return (
    <div className="isolate flex flex-col [contain:layout]">
      <SidebarProjectSortableContext groupIds={reorder.groupIds}>
        <div
          className="flex flex-col"
          role="list"
          aria-label={intl.formatMessage({
            id: "workbench.workbenchSessionSidebar.projects",
            defaultMessage: "Projects",
          })}
        >
          <SidebarPaginatedRows>
            {orderedVisibleItems.length > 0 ? (
              // Its rows' solo and mute switches measure the list for room.
              <div className="flex flex-col @container">
                {orderedVisibleItems.map((group, index) => (
                  <Fragment key={group.project.id}>
                    {reorder.dropIndicatorIndex === index ? <SidebarDropIndicator /> : null}
                    {renderProjectGroup(group, reorder.controller)}
                  </Fragment>
                ))}
              </div>
            ) : (
              <div
                className="px-row-x py-row-y text-sm text-token-description-foreground"
                role="listitem"
              >
                {loading
                  ? intl.formatMessage({
                      id: "workbench.workbenchSessionSidebar.loadingProjects",
                      defaultMessage: "Loading projects...",
                    })
                  : emptyText}
              </div>
            )}
            {reorder.dropIndicatorIndex === orderedVisibleItems.length ? (
              <SidebarDropIndicator />
            ) : null}
          </SidebarPaginatedRows>
          {pager}
        </div>
      </SidebarProjectSortableContext>
    </div>
  );
}

/** A same-lane drop places the moved chat beside its new neighbor through its Session. */
function useSidebarSessionLanePlacement(
  getSessionId: (threadKey: string) => string | null,
  onPlaceSession: (sessionId: string, placement: ProjectSessionPlacement) => Promise<void>,
) {
  return useCallback(
    async ({
      activeThreadKey,
      nextVisibleThreadKeys,
    }: {
      activeThreadKey: string;
      nextVisibleThreadKeys: string[];
    }) => {
      const resolved = resolveSidebarSessionPlacement({
        activeThreadKey,
        nextVisibleThreadKeys,
        getSessionId,
      });
      if (resolved) await onPlaceSession(resolved.sessionId, resolved.placement);
    },
    [getSessionId, onPlaceSession],
  );
}

/** What follows the pointer while a chat row drags: its icon and title. */
function renderSidebarChatDragOverlay(
  itemsByKey: ReadonlyMap<string, CodexSidebarThreadItem>,
): (threadKey: string) => ReactNode {
  return (threadKey) => {
    const item = itemsByKey.get(threadKey);
    if (!item) return null;
    return (
      <div className="flex h-[var(--height-token-nav-row)] max-w-80 items-center gap-2 px-2 text-base text-token-foreground">
        <span className="flex size-5 shrink-0 items-center justify-center">
          <ChatIcon className="icon-xs" />
        </span>
        <span className="min-w-0 truncate">{item.title}</span>
      </div>
    );
  };
}

/**
 * A list of pinned chats that drag into a new order. Every list shows part of the one pin order,
 * so a drop places the chat beside its new neighbor and pins elsewhere keep their places.
 */
function SidebarPinnedChatRows({
  containerId,
  getSessionId,
  getThreadId,
  visibleThreadKeys,
  itemsByKey,
  onPlaceSession,
  renderThread,
}: {
  /** `pinned` also takes chats dropped in from other lanes; a `reorder-only:` list only reorders. */
  containerId: "pinned" | `reorder-only:${string}`;
  getSessionId: (threadKey: string) => string | null;
  getThreadId: (threadKey: string) => string | null;
  visibleThreadKeys: readonly string[];
  itemsByKey: ReadonlyMap<string, CodexSidebarThreadItem>;
  onPlaceSession: (sessionId: string, placement: ProjectSessionPlacement) => Promise<void>;
  renderThread: (threadKey: string) => ReactNode;
}) {
  const pendingThreadDrops = usePendingSidebarThreadDrops();
  const optimisticThreadKeys = resolveSidebarThreadKeysWithPendingDrops({
    containerId,
    pendingThreadDrops,
    threadKeys: [...visibleThreadKeys],
    getThreadId,
  });
  const placeSession = useSidebarSessionLanePlacement(getSessionId, onPlaceSession);
  return (
    <SidebarThreadReorderRows
      containerId={containerId}
      getSessionId={getSessionId}
      getItemId={(threadKey) => getSessionId(threadKey) ?? undefined}
      getThreadId={getThreadId}
      itemIds={optimisticThreadKeys.flatMap((threadKey) => {
        const sessionId = getSessionId(threadKey);
        return sessionId === null ? [] : [sessionId];
      })}
      visibleThreadKeys={optimisticThreadKeys}
      sortableThreadKeys={listSortableSidebarSessionKeys({
        threadKeys: optimisticThreadKeys,
        getSessionId,
      })}
      onVisibleThreadOrderChange={placeSession}
      renderThread={renderThread}
      renderDragOverlay={renderSidebarChatDragOverlay(itemsByKey)}
      sourceProjectKind="local"
      targetProjectKind="local"
    />
  );
}

function SidebarThreadContainerRowsContent({
  containerId,
  threadKeys,
  getSessionId,
  getThreadId,
  itemsByKey,
  extraPages,
  onExtraPagesChange,
  forcedVisibleKey,
  suppressedKeys,
  collectionState,
  hasMoreAtSource,
  onLoadMore,
  onRetry,
  reorderable,
  onPlaceSession,
  renderThread,
}: {
  containerId: "chats";
  threadKeys: string[];
  getSessionId: (threadKey: string) => string | null;
  getThreadId: (threadKey: string) => string | null;
  itemsByKey: ReadonlyMap<string, CodexSidebarThreadItem>;
  extraPages: number;
  onExtraPagesChange: (extraPages: number) => void;
  forcedVisibleKey: string | null;
  suppressedKeys: ReadonlySet<string>;
  collectionState: WorkbenchSessionCollectionState;
  hasMoreAtSource: boolean;
  onLoadMore: () => void | Promise<void>;
  onRetry: () => void | Promise<void>;
  reorderable: boolean;
  onPlaceSession: (sessionId: string, placement: ProjectSessionPlacement) => Promise<void>;
  renderThread: (threadKey: string) => ReactNode;
}) {
  const intl = useIntl();
  const pendingThreadDrops = usePendingSidebarThreadDrops();
  const optimisticThreadKeys = resolveSidebarThreadKeysWithPendingDrops({
    containerId,
    pendingThreadDrops,
    threadKeys,
    threadKeysInDisplayOrder: threadKeys,
    getThreadId,
  });
  const sortableThreadKeys = listSortableSidebarSessionKeys({
    threadKeys: optimisticThreadKeys,
    getSessionId,
    excludedKeys: suppressedKeys,
  });
  const placeSession = useSidebarSessionLanePlacement(getSessionId, onPlaceSession);
  const reorder = useSidebarThreadReorderController({
    visibleThreadKeys: sortableThreadKeys,
    reorderable,
    onVisibleThreadOrderChange: placeSession,
  });
  const displayedThreadKeys = replaceVisibleCodexSidebarThreadKeyOrder({
    threadKeysInDisplayOrder: optimisticThreadKeys,
    visibleThreadKeys: sortableThreadKeys,
    nextVisibleThreadKeys: reorder.displayedVisibleThreadKeys,
  });

  return (
    <SidebarPaginatedItems
      items={displayedThreadKeys}
      getKey={(threadKey) => threadKey}
      maxItems={CODEX_SIDEBAR_PROJECTLESS_THREAD_MAX_ITEMS}
      extraPages={extraPages}
      onExtraPagesChange={onExtraPagesChange}
      forcedVisibleKey={forcedVisibleKey}
      suppressedKeys={suppressedKeys}
      source={{
        hasMore: hasMoreAtSource,
        failed: collectionState.kind === "error",
        loadMore: onLoadMore,
      }}
    >
      {(pagination, pager) => (
        <div className="isolate flex flex-col [contain:layout]">
          <div
            className="flex flex-col"
            role="list"
            aria-label={intl.formatMessage({
              id: "workbench.workbenchSessionSidebar.chats",
              defaultMessage: "Chats",
            })}
          >
            <SidebarPaginatedRows>
              {pagination.visibleItems.length > 0 ? (
                <SidebarThreadSortableRows
                  containerId={containerId}
                  getSessionId={getSessionId}
                  getItemId={(threadKey) => getSessionId(threadKey) ?? undefined}
                  getThreadId={getThreadId}
                  itemIds={reorder.displayedVisibleThreadKeys.flatMap((threadKey) => {
                    const sessionId = getSessionId(threadKey);
                    return sessionId === null ? [] : [sessionId];
                  })}
                  visibleThreadKeys={pagination.visibleItems}
                  sortableThreadKeysInDisplayOrder={reorder.displayedVisibleThreadKeys}
                  controller={reorder.controller}
                  dropIndicatorTarget={reorder.dropIndicatorTarget}
                  renderThread={renderThread}
                  renderDragOverlay={renderSidebarChatDragOverlay(itemsByKey)}
                  sourceProjectKind="local"
                  targetProjectKind="local"
                />
              ) : null}
              {pagination.visibleItems.length === 0 || collectionState.kind === "error" ? (
                <SidebarSessionCollectionFallback
                  state={collectionState}
                  loadingText={intl.formatMessage({
                    id: "workbench.workbenchSessionSidebar.loadingChats",
                    defaultMessage: "Loading chats...",
                  })}
                  emptyText={intl.formatMessage({
                    id: "workbench.workbenchSessionSidebar.noProjectlessChats",
                    defaultMessage: "No projectless chats",
                  })}
                  placement="section"
                  onRetry={onRetry}
                />
              ) : null}
            </SidebarPaginatedRows>
            {pager}
          </div>
        </div>
      )}
    </SidebarPaginatedItems>
  );
}

function SidebarProjectThreadRowsContent({
  project,
  pinnedThreadKeys,
  threadKeys,
  extraPages,
  forcedVisibleKey,
  suppressedKeys,
  collectionState,
  hasMoreAtSource,
  onLoadMore,
  onRetry,
  onExtraPagesChange,
  regularReorderable,
  onPlaceSession,
  getSessionId,
  getThreadId,
  itemsByKey,
  renderThread,
}: {
  project: Project;
  pinnedThreadKeys: string[];
  threadKeys: string[];
  extraPages: number;
  forcedVisibleKey: string | null;
  suppressedKeys: ReadonlySet<string>;
  collectionState: WorkbenchSessionCollectionState;
  hasMoreAtSource: boolean;
  onLoadMore: () => void | Promise<void>;
  onRetry: () => void | Promise<void>;
  onExtraPagesChange: (extraPages: number) => void;
  regularReorderable: boolean;
  onPlaceSession: (sessionId: string, placement: ProjectSessionPlacement) => Promise<void>;
  getSessionId: (threadKey: string) => string | null;
  getThreadId: (threadKey: string) => string | null;
  itemsByKey: ReadonlyMap<string, CodexSidebarThreadItem>;
  renderThread: (threadKey: string) => ReactNode;
}) {
  const intl = useIntl();
  const pinnedContainerId = codexSidebarProjectThreadContainerId(project.id, true);
  const regularContainerId = codexSidebarProjectThreadContainerId(project.id, false);
  const pendingThreadDrops = usePendingSidebarThreadDrops();
  const optimisticPinnedThreadKeys = useMemo(
    () =>
      resolveSidebarThreadKeysWithPendingDrops({
        containerId: pinnedContainerId,
        pendingThreadDrops,
        threadKeys: pinnedThreadKeys,
        getThreadId,
      }),
    [getThreadId, pendingThreadDrops, pinnedContainerId, pinnedThreadKeys],
  );
  const optimisticRegularThreadKeys = useMemo(
    () =>
      resolveSidebarThreadKeysWithPendingDrops({
        containerId: regularContainerId,
        pendingThreadDrops,
        threadKeys,
        threadKeysInDisplayOrder: threadKeys,
        getThreadId,
      }),
    [getThreadId, pendingThreadDrops, regularContainerId, threadKeys],
  );
  const sortablePinnedThreadKeys = useMemo(
    () =>
      listSortableSidebarSessionKeys({
        threadKeys: optimisticPinnedThreadKeys,
        getSessionId,
        excludedKeys: suppressedKeys,
      }),
    [getSessionId, optimisticPinnedThreadKeys, suppressedKeys],
  );
  const sortableRegularThreadKeys = useMemo(
    () =>
      listSortableSidebarSessionKeys({
        threadKeys: optimisticRegularThreadKeys,
        getSessionId,
        excludedKeys: suppressedKeys,
      }),
    [getSessionId, optimisticRegularThreadKeys, suppressedKeys],
  );
  // Pinned and regular chats are two lanes of one Project, placed by the same Session command.
  const placeSession = useSidebarSessionLanePlacement(getSessionId, onPlaceSession);
  const pinnedReorder = useSidebarThreadReorderController({
    visibleThreadKeys: sortablePinnedThreadKeys,
    onVisibleThreadOrderChange: placeSession,
  });
  const regularReorder = useSidebarThreadReorderController({
    visibleThreadKeys: sortableRegularThreadKeys,
    reorderable: regularReorderable,
    onVisibleThreadOrderChange: placeSession,
  });
  const displayedPinnedThreadKeys = useMemo(
    () =>
      replaceVisibleCodexSidebarThreadKeyOrder({
        threadKeysInDisplayOrder: optimisticPinnedThreadKeys,
        visibleThreadKeys: sortablePinnedThreadKeys,
        nextVisibleThreadKeys: pinnedReorder.displayedVisibleThreadKeys,
      }),
    [
      optimisticPinnedThreadKeys,
      pinnedReorder.displayedVisibleThreadKeys,
      sortablePinnedThreadKeys,
    ],
  );
  const displayedRegularThreadKeys = useMemo(
    () =>
      replaceVisibleCodexSidebarThreadKeyOrder({
        threadKeysInDisplayOrder: optimisticRegularThreadKeys,
        visibleThreadKeys: sortableRegularThreadKeys,
        nextVisibleThreadKeys: regularReorder.displayedVisibleThreadKeys,
      }),
    [
      optimisticRegularThreadKeys,
      regularReorder.displayedVisibleThreadKeys,
      sortableRegularThreadKeys,
    ],
  );
  const displayedThreadKeys = useMemo(
    () => [...displayedPinnedThreadKeys, ...displayedRegularThreadKeys],
    [displayedPinnedThreadKeys, displayedRegularThreadKeys],
  );
  const renderDragOverlay = renderSidebarChatDragOverlay(itemsByKey);

  return (
    <SidebarPaginatedItems
      items={displayedThreadKeys}
      getKey={(threadKey) => threadKey}
      maxItems={CODEX_SIDEBAR_PROJECT_THREAD_MAX_ITEMS}
      extraPages={extraPages}
      onExtraPagesChange={onExtraPagesChange}
      forcedVisibleKey={forcedVisibleKey}
      suppressedKeys={suppressedKeys}
      pagerClassName={CODEX_SIDEBAR_PROJECT_THREAD_PAGER_ROW_CLASS}
      source={{
        hasMore: hasMoreAtSource,
        failed: collectionState.kind === "error",
        loadMore: onLoadMore,
      }}
    >
      {(pagination, pager) => {
        const pinnedThreadKeySet = new Set(displayedPinnedThreadKeys);
        const visiblePinnedThreadKeys = pagination.visibleItems.filter((threadKey) =>
          pinnedThreadKeySet.has(threadKey),
        );
        const visibleRegularThreadKeys = pagination.visibleItems.filter(
          (threadKey) => !pinnedThreadKeySet.has(threadKey),
        );

        return (
          <CodexProjectSessionList project={project} showAll={extraPages > 0}>
            <SidebarPaginatedRows>
              <SidebarThreadDropContainer containerId={pinnedContainerId} targetProjectKind="local">
                <SidebarThreadSortableRows
                  containerId={pinnedContainerId}
                  getSessionId={getSessionId}
                  getItemId={(threadKey) => getSessionId(threadKey) ?? undefined}
                  getThreadId={getThreadId}
                  itemIds={pinnedReorder.displayedVisibleThreadKeys.flatMap((threadKey) => {
                    const sessionId = getSessionId(threadKey);
                    return sessionId === null ? [] : [sessionId];
                  })}
                  visibleThreadKeys={visiblePinnedThreadKeys}
                  sortableThreadKeysInDisplayOrder={pinnedReorder.displayedVisibleThreadKeys}
                  controller={pinnedReorder.controller}
                  dropIndicatorTarget={pinnedReorder.dropIndicatorTarget}
                  renderThread={renderThread}
                  renderDragOverlay={renderDragOverlay}
                  sourceProjectKind="local"
                  targetProjectKind="local"
                />
              </SidebarThreadDropContainer>
              <SidebarThreadDropContainer
                containerId={regularContainerId}
                targetProjectKind="local"
              >
                <SidebarThreadSortableRows
                  containerId={regularContainerId}
                  getSessionId={getSessionId}
                  getItemId={(threadKey) => getSessionId(threadKey) ?? undefined}
                  getThreadId={getThreadId}
                  itemIds={regularReorder.displayedVisibleThreadKeys.flatMap((threadKey) => {
                    const sessionId = getSessionId(threadKey);
                    return sessionId === null ? [] : [sessionId];
                  })}
                  visibleThreadKeys={visibleRegularThreadKeys}
                  sortableThreadKeysInDisplayOrder={regularReorder.displayedVisibleThreadKeys}
                  controller={regularReorder.controller}
                  dropIndicatorTarget={regularReorder.dropIndicatorTarget}
                  renderThread={renderThread}
                  renderDragOverlay={renderDragOverlay}
                  sourceProjectKind="local"
                  targetProjectKind="local"
                />
              </SidebarThreadDropContainer>
              {pagination.visibleItems.length === 0 || collectionState.kind === "error" ? (
                <SidebarSessionCollectionFallback
                  state={collectionState}
                  loadingText={null}
                  emptyText={intl.formatMessage({
                    id: "workbench.workbenchSessionSidebar.noChatsInside",
                    defaultMessage: "No chats inside",
                  })}
                  placement="project-child"
                  onRetry={onRetry}
                />
              ) : null}
            </SidebarPaginatedRows>
            <SidebarThreadDropContainer
              containerId={regularContainerId}
              projectDropZone="project-pagination"
              targetProjectKind="local"
            >
              {pager}
            </SidebarThreadDropContainer>
          </CodexProjectSessionList>
        );
      }}
    </SidebarPaginatedItems>
  );
}

type SessionRowActions = Pick<
  SidebarChatLifecycle,
  "onToggleSessionSettled" | "onSnoozeSession" | "onAcceptSessionWork"
> &
  Pick<
    ProjectSessionSidebarProps,
    | "onSelectSession"
    | "onSelectSidebarThread"
    | "onPreviewSidebarThread"
    | "onOpenSessionContextMenu"
    | "onSessionTitleDoubleClick"
    | "onPendingWorktreeTitleDoubleClick"
    | "onArchiveSidebarThread"
    | "onToggleSessionPinned"
    | "onToggleSidebarThreadPinned"
    | "onSelectProject"
    | "onOpenSessionLinkedPage"
    | "onCreateSessionPage"
  > & {
    passCardFrom: (sessionId: string, takeover: NodexHoverCardTakeover) => void;
  };

type SessionRowProps = Omit<
  ComponentProps<typeof CodexSidebarThreadRow>,
  `on${string}` | "runtime" | "activityStore" | "linkedPageStore"
> & {
  session: ProjectSession | null;
  canAccept: boolean;
  actions: SessionRowActions;
};

// Rows keep the same action across navigation but act on the latest committed workbench.
// Availability is part of the row's presentation and still changes with permissions.
function useRowAction<A extends unknown[], R>(action: (...args: A) => R): (...args: A) => R;
function useRowAction<A extends unknown[], R>(
  action: ((...args: A) => R) | undefined,
): ((...args: A) => R) | undefined;
function useRowAction<A extends unknown[], R>(action: ((...args: A) => R) | undefined) {
  const current = useRef(action);
  useLayoutEffect(() => {
    current.current = action;
  }, [action]);
  const run = useCallback((...args: A) => current.current?.(...args), []);
  return action && run;
}

// When the route catches up with the click, the highlight is already correct.
function SessionRow(props: SessionRowProps) {
  const active = useSessionSelected(
    props.item.sessionId ?? props.session?.id ?? null,
    props.active,
  );
  return <SessionRowContent {...props} active={active} />;
}

/** Moves the list with a chosen chat's highlight, which leads the route that renders the sidebar. */
function ChosenSessionInView({
  current,
  showCurrent,
}: {
  readonly current: string | null;
  readonly showCurrent: (current: string | null) => void;
}) {
  const shown = useChosenSessionId() ?? current;
  useLayoutEffect(() => showCurrent(shown), [showCurrent, shown]);
  return null;
}

// The sidebar projects fresh summaries when the route changes. Compare their data and every
// capability, so a live status, changed title or revoked action always reaches its row.
const SessionRowContent = memo(
  function SessionRowContent({ actions, session, canAccept, ...row }: SessionRowProps) {
    const { item } = row;
    const projectId = session?.projectId ?? item.projectId ?? null;
    const manageable = session?.canManage ?? true;
    const {
      onToggleSessionSettled,
      onSnoozeSession,
      onAcceptSessionWork,
      passCardFrom,
      onSelectSession,
      onSelectSidebarThread,
      onPreviewSidebarThread,
      onOpenSessionContextMenu,
      onSessionTitleDoubleClick,
      onPendingWorktreeTitleDoubleClick,
      onArchiveSidebarThread,
      onToggleSessionPinned,
      onToggleSidebarThreadPinned,
      onSelectProject,
      onOpenSessionLinkedPage,
      onCreateSessionPage,
    } = actions;
    return (
      <CodexSidebarThreadRow
        {...row}
        runtime={runtimeSessionTarget(session)}
        // A draft has no conversation to finish; it waits as the next New chat.
        onToggleSettled={
          session && !session.archived && hasSessionConversation(session)
            ? () => onToggleSessionSettled(session)
            : undefined
        }
        onSnooze={
          session && !session.archived && hasSessionConversation(session)
            ? (_item, until) => onSnoozeSession(session, { until })
            : undefined
        }
        onPassCard={session ? (takeover) => passCardFrom(session.id, takeover) : undefined}
        onWake={session ? () => onSnoozeSession(session, null) : undefined}
        onAccept={session && canAccept ? () => onAcceptSessionWork(session) : undefined}
        onSelect={() => {
          if (session) {
            onSelectSession(session);
            return;
          }
          void onSelectSidebarThread(item);
        }}
        onPreview={() => onPreviewSidebarThread?.(item)}
        onOpenContextMenu={
          session && onOpenSessionContextMenu
            ? (_item, event) => onOpenSessionContextMenu(session, event)
            : undefined
        }
        onRenameFromTitleDoubleClick={
          !manageable
            ? undefined
            : session && onSessionTitleDoubleClick
              ? (_item, event) => onSessionTitleDoubleClick(session, event)
              : item.kind === "pending-worktree" && onPendingWorktreeTitleDoubleClick
                ? (_item, event) => onPendingWorktreeTitleDoubleClick(item, event)
                : undefined
        }
        onArchive={
          manageable && onArchiveSidebarThread
            ? (rowItem) => onArchiveSidebarThread(rowItem, session ?? undefined)
            : undefined
        }
        onTogglePinned={
          session && onToggleSessionPinned
            ? () => onToggleSessionPinned(session)
            : onToggleSidebarThreadPinned
        }
        onOpenProject={projectId ? () => onSelectProject(projectId) : undefined}
        onOpenLinkedPage={
          session && onOpenSessionLinkedPage
            ? (page) => onOpenSessionLinkedPage(session, page)
            : undefined
        }
        onCreateLinkedPage={
          session && !session.archived && onCreateSessionPage
            ? () => onCreateSessionPage(session)
            : undefined
        }
      />
    );
  },
  (previous, next) => replaceEqualDeep(previous, next) === previous,
);

const chatActivityAt = (session: ProjectSession) => session.activityAt;
/** A chat its reader has just settled leads the shelf before Core has dated it. */
const chatSettledAt = (session: ProjectSession) => session.settledAt ?? Number.POSITIVE_INFINITY;

function SidebarThreadOrganizerSections({
  laneHolding,
  onProjectsHeadingChange,
  laneViewMenu,
  projectInboxes,
  activeProjectId,
  activeSessionId,
  activePendingClientThreadId,
  contextMenuSessionId,
  sessionCollectionsByProject,
  projectlessSessionCollection,
  expandedProjectIds,
  pinnedThreadsSectionCollapsed,
  projectsSectionCollapsed,
  chatsSectionCollapsed,
  sidebarCollapsibleSections,
  sidebarListExtraPages,
  onSidebarListExtraPagesChange,
  onLoadMoreTaskWindow,
  onRetryTaskWindow,
  model,
  onTogglePinnedThreadsSectionCollapsed,
  onToggleProjectsSectionCollapsed,
  onToggleChatsSectionCollapsed,
  onSetSidebarSectionCollapsed,
  onToggleProjectExpanded,
  onSelectProject,
  onSelectSession,
  onSelectSidebarThread,
  onPreviewSidebarThread,
  onOpenSessionContextMenu,
  onOpenSessionLinkedPage,
  onCreateSessionPage,
  linkedPageStatus,
  onSessionTitleDoubleClick,
  onPendingWorktreeTitleDoubleClick,
  onArchiveSidebarThread,
  onArchiveThreadItem,
  onMarkThreadItemRead,
  onThreadsChanged,
  onToggleSessionPinned,
  onToggleSidebarThreadPinned,
  onStartNewChatInProject,
  pendingStableWorktrees,
  onOpenStableWorktree,
  onCreateStableWorktree,
  onAddProject,
  onUpdateProject,
  onArchiveProject,
  onReorderProjects,
  onSetProjectPinned,
  onSetPinnedProjectOrder,
  chatOrder,
  onChatOrderChange,
  lifecycle,
  onShownChatListChange,
  onChatsAskingReaderChange,
  onPlaceSession,
  sidebarArchivePendingKeys,
  hasMoreProjects,
  loadingMoreProjects,
  loadMoreProjectsFailed,
  onLoadMoreProjects,
}: {
  /** The reader points at or works in the sidebar, so its lanes hold still. */
  laneHolding: boolean;
  /** Receives the Projects heading, which the list of every place hangs under. */
  onProjectsHeadingChange: (heading: HTMLButtonElement | null) => void;
  /** Adjusts what Attention view shows; it leads the chat lanes. */
  laneViewMenu: ReactNode;
  /** What waits in each Project's own Inbox, and whether it waits on the reader's answer. */
  projectInboxes: {
    readonly counts: InboxCounts["projects"];
    readonly waiting: InboxCounts["waiting"]["projects"];
  };
  activeProjectId: string | null;
  activeSessionId: string | null;
  activePendingClientThreadId?: string | null;
  contextMenuSessionId?: string | null;
  sessionCollectionsByProject: Readonly<Record<string, WorkbenchSessionCollection>>;
  projectlessSessionCollection: WorkbenchSessionCollection;
  expandedProjectIds: Set<string>;
  pinnedThreadsSectionCollapsed: boolean;
  projectsSectionCollapsed: boolean;
  chatsSectionCollapsed: boolean;
  sidebarCollapsibleSections: SidebarCollapsibleSectionsState;
  /** Show more steps each list keeps revealed, remembered by the Profile. */
  sidebarListExtraPages: SidebarListExtraPagesState;
  onSidebarListExtraPagesChange: (listId: SidebarListId, extraPages: number) => void;
  onLoadMoreTaskWindow: (projectId: string | null) => Promise<void>;
  onRetryTaskWindow: (projectId: string | null) => Promise<void>;
  model: CodexSidebarThreadSyncModel;
  onTogglePinnedThreadsSectionCollapsed: () => void;
  onToggleProjectsSectionCollapsed: () => void;
  onToggleChatsSectionCollapsed: () => void;
  onSetSidebarSectionCollapsed: (sectionId: SidebarDisclosureSectionId, collapsed: boolean) => void;
  onToggleProjectExpanded: (projectId: string) => void;
  onSelectProject: (projectId: string) => void;
  onSelectSession: (session: ProjectSessionDomain, focus?: WorkbenchFocusAttempt) => void;
  onSelectSidebarThread: (item: CodexSidebarThreadItem) => void | Promise<void>;
  onPreviewSidebarThread?: (item: CodexSidebarThreadItem) => void;
  onOpenSessionContextMenu?: (session: ProjectSession, event: ReactMouseEvent<HTMLElement>) => void;
  /** Takes the person to a chat with its earliest-linked live Page beside it. */
  onOpenSessionLinkedPage?: (session: ProjectSession, page: SessionLinkedPage) => void;
  /** Creates a new Page linked to this chat and opens it in the chat's right panel. */
  onCreateSessionPage?: (session: ProjectSession) => void;
  /** Loads Status options and commits Status updates for a linked Page from its hover card. */
  linkedPageStatus?: LinkedPageStatusPort;
  onSessionTitleDoubleClick?: (
    session: ProjectSession,
    event: ReactMouseEvent<HTMLElement>,
  ) => void;
  onPendingWorktreeTitleDoubleClick?: (
    item: CodexSidebarThreadItem,
    event: ReactMouseEvent<HTMLElement>,
  ) => void;
  onArchiveSidebarThread?: (
    item: CodexSidebarThreadItem,
    session?: ProjectSessionDomain,
  ) => void | Promise<void>;
  onArchiveThreadItem?: ArchiveThreadItem;
  onMarkThreadItemRead?: (item: CodexSidebarThreadItem) => Promise<void>;
  onThreadsChanged?: () => Promise<unknown> | void;
  onToggleSessionPinned?: (session: ProjectSession) => void | Promise<void>;
  onToggleSidebarThreadPinned?: (item: CodexSidebarThreadItem) => void | Promise<void>;
  onStartNewChatInProject: (projectId: string | null) => void | Promise<void>;
  pendingStableWorktrees: readonly StableWorktreeEntry[];
  onOpenStableWorktree: (pendingWorktreeId: string) => void;
  onCreateStableWorktree: (project: Project, projectName: string) => Promise<void>;
  onAddProject: () => void;
  onUpdateProject: (projectId: string, updates: ProjectUpdateInput) => Promise<Project | null>;
  onArchiveProject: (projectId: string) => Promise<ProjectLifecycleMutationResult>;
  onReorderProjects: (input: ProjectOrderInput) => Promise<void>;
  onSetProjectPinned: (projectId: string, input: ProjectPinnedInput) => Promise<Project | null>;
  onSetPinnedProjectOrder: (input: ProjectPinnedOrderInput) => Promise<void>;
  chatOrder: SidebarChatOrder;
  onChatOrderChange: (chatOrder: SidebarChatOrder) => void;
  lifecycle: SidebarChatLifecycle;
  /** Told which list holds the chat on screen, once that list has rendered its row. */
  onShownChatListChange: (threadKey: string | null, listId: string | null) => void;
  /** How many open chats ask for their reader, told while Attention view's tip waits. */
  onChatsAskingReaderChange: (count: number) => void;
  onPlaceSession: (sessionId: string, placement: ProjectSessionPlacement) => Promise<void>;
  sidebarArchivePendingKeys: ReadonlySet<string>;
  hasMoreProjects: boolean;
  loadingMoreProjects: boolean;
  loadMoreProjectsFailed: boolean;
  onLoadMoreProjects?: () => Promise<void>;
}) {
  const intl = useIntl();
  // In a team Space the host arranges shared lanes; each Member orders only their own pins.
  const sharedLanesReorderable = chatOrder === "manual" && !isHostedChat();
  const sectionCatalog = useSidebarSectionsCatalog();
  const runtimeGroupActivity = useSidebarRuntimeGroupActivity();
  const runtimeActivities = useAgentRuntimeActivities();
  const sideChatsWorking = useMemo(
    () => sideChatWorkingSources(runtimeActivities),
    [runtimeActivities],
  );
  const arrangedByAttention = lifecycle.organize === "attention";
  const hiddenShelves = lifecycle.hiddenShelves;
  const homeScope = lifecycle.homeScope;
  // A review the reader accepted asks nothing more, even while its Undo window is open.
  const reviewDecisions = useReviewDecisions();
  // The record of a decision Nodex made is no chat of anyone's list.
  const shownSession =
    lifecycle.shownSession &&
    !lifecycle.shownSession.decisionRun &&
    isCodexSidebarRootThread(lifecycle.shownSession.thread)
      ? lifecycle.shownSession
      : null;
  const shownChatSettled =
    shownSession !== null &&
    (shownSession.settledAt != null || settledByReviewDecision(reviewDecisions, shownSession));
  const shownChatOpen = shownSession !== null && !shownChatSettled;
  // The Project whose own Scene is on screen; its row shows selected.
  const sceneProjectId = activeSessionId === null ? activeProjectId : null;
  // Where the person is keeps its place when the scope leaves it out: the chat on screen, or the
  // Project whose Scene is open. Lanes list the chat itself; the tree lists its Project or Chats.
  const visitingSceneProjectId =
    sceneProjectId !== null && !homeScopeIncludes(homeScope, sceneProjectId)
      ? sceneProjectId
      : null;
  // Where the person is also keeps its place past Show more. The tree lists the Project holding the
  // open chat on screen. Attention view lists that chat in its lane and a settled one sits in the
  // Settled shelf, so there only an open Scene's Project does.
  const forcedVisibleProjectId =
    arrangedByAttention || shownChatSettled ? sceneProjectId : activeProjectId;
  // Undefined while no open chat is on screen; null when it has no Project.
  const shownChatMember: HomeScopeMember | undefined =
    shownSession && shownChatOpen ? shownSession.projectId : undefined;
  const listsPlace = useCallback(
    (member: HomeScopeMember, unit: "lane" | "tree") =>
      homeScopeIncludes(homeScope, member) ||
      (member !== null && member === visitingSceneProjectId) ||
      (unit === "tree" && shownChatMember === member),
    [homeScope, shownChatMember, visitingSceneProjectId],
  );
  const readerTurn = useCallback(
    (session: ProjectSessionDomain | null | undefined) => {
      const turn = session?.pageTurn ?? null;
      return turn && !decisionOnTurn(reviewDecisions, turn) ? turn : null;
    },
    [reviewDecisions],
  );
  const onToggleSessionSettled = lifecycle.onToggleSessionSettled;
  const onSnoozeSession = lifecycle.onSnoozeSession;
  const onAcceptSessionWork = lifecycle.onAcceptSessionWork;
  const snoozeShortcutLabel = lifecycle.snoozeShortcutLabel;
  const settleShortcutLabel = lifecycle.settleShortcutLabel;
  const onVisibleChatsChange = lifecycle.onVisibleChatsChange;
  const openLaneSessions = useMemo(
    () =>
      listWithShownChat(
        lifecycle.openLane.collection.projections.filter((session) =>
          isCodexSidebarRootThread(session.thread),
        ),
        shownSession,
        shownChatOpen,
        chatActivityAt,
      ),
    [lifecycle.openLane.collection.projections, shownChatOpen, shownSession],
  );
  const settledLaneSessions = useMemo(
    () =>
      listWithShownChat(
        lifecycle.settledLane.collection.projections.filter((session) =>
          isCodexSidebarRootThread(session.thread),
        ),
        shownSession,
        shownChatSettled,
        chatSettledAt,
      ),
    [lifecycle.settledLane.collection.projections, shownChatSettled, shownSession],
  );
  const sectionSessionsByProject = useMemo<Record<string, readonly ProjectSession[]>>(() => {
    const byProject = projectSessionProjectionsByProject(sessionCollectionsByProject);
    return Object.fromEntries(
      [...new Set([...Object.keys(byProject), ...(shownChatMember ? [shownChatMember] : [])])].map(
        (projectId) => [
          projectId,
          listWithShownChat(
            (byProject[projectId] ?? []).filter((session) =>
              isCodexSidebarRootThread(session.thread),
            ),
            shownSession,
            shownChatMember === projectId,
            chatActivityAt,
          ),
        ],
      ),
    );
  }, [sessionCollectionsByProject, shownChatMember, shownSession]);
  const sessionsByProject = useMemo<Record<string, ProjectSession[]>>(
    () =>
      Object.fromEntries(
        Object.entries(sectionSessionsByProject).map(([projectId, sessions]) => [
          projectId,
          sessions.filter((session) => !sectionCatalog.directSessionIds.has(session.id)),
        ]),
      ),
    [sectionCatalog.directSessionIds, sectionSessionsByProject],
  );
  const rootProjectlessSessions = useMemo(
    () =>
      listWithShownChat(
        projectlessSessionCollection.projections.filter((session) =>
          isCodexSidebarRootThread(session.thread),
        ),
        shownSession,
        shownChatMember === null,
        chatActivityAt,
      ),
    [projectlessSessionCollection.projections, shownChatMember, shownSession],
  );
  const projectlessSessions = useMemo(
    () =>
      rootProjectlessSessions.filter((session) => !sectionCatalog.directSessionIds.has(session.id)),
    [rootProjectlessSessions, sectionCatalog.directSessionIds],
  );
  const directSectionSessions = useMemo(
    () =>
      [...sectionCatalog.itemsBySectionId.values()].flatMap((items) =>
        items.flatMap((item) =>
          item.kind === "session" ? [projectSessionSummaryToDomain(item.session)] : [],
        ),
      ),
    [sectionCatalog.itemsBySectionId],
  );
  const [previouslyExpandedProjectGroupIds, setPreviouslyExpandedProjectGroupIds] = useState<
    string[]
  >([]);
  const pinnedDropTarget = useSidebarPinnedDropContainer();
  const knownSessions = useMemo(() => {
    const sessions = new Map(directSectionSessions.map((session) => [session.id, session]));
    for (const session of [
      ...settledLaneSessions,
      ...openLaneSessions,
      ...Object.values(sectionSessionsByProject).flat(),
      ...rootProjectlessSessions,
    ]) {
      sessions.set(session.id, session);
    }
    return [...sessions.values()];
  }, [
    directSectionSessions,
    settledLaneSessions,
    openLaneSessions,
    rootProjectlessSessions,
    sectionSessionsByProject,
  ]);
  const sessionsById = useMemo(
    () => new Map(knownSessions.map((session) => [session.id, session])),
    [knownSessions],
  );
  const sessionsByThreadId = useMemo(() => {
    const entries = knownSessions
      .filter((session) => session.thread)
      .map((session) => [session.thread?.threadId ?? "", session] as const);
    return new Map(entries);
  }, [knownSessions]);
  const fallbackThreadItems = useMemo(() => {
    const existingSessionIds = new Set(
      model.snapshot.items
        .map((item) => item.sessionId)
        .filter((sessionId): sessionId is string => typeof sessionId === "string"),
    );
    const existingThreadIds = new Set(model.snapshot.items.map((item) => item.threadId));
    return knownSessions
      .filter((session) => !session.archived)
      .filter((session) => {
        if (existingSessionIds.has(session.id)) return false;
        if (session.thread && existingThreadIds.has(session.thread.threadId)) return false;
        return true;
      })
      .map((session): CodexSidebarThreadItem => {
        const threadId = sessionExecutionThreadId(session) ?? session.id;
        const hostId = session.thread?.executionHostId ?? "local";
        const local = hostId === "local";
        const managedWorktreePath = session.thread?.managedWorktreePath ?? null;
        return {
          key: `${local ? "local" : "remote"}:session:${session.id}`,
          kind: local ? "local" : "remote",
          backendBinding: session.thread?.backendBinding ?? CODEX_AGENT_BACKEND_BINDING,
          runLocation: managedWorktreePath
            ? local
              ? { kind: "local-worktree", path: managedWorktreePath, phase: "ready" }
              : { kind: "remote-worktree", hostId, path: managedWorktreePath, phase: "ready" }
            : local
              ? { kind: "local-checkout" }
              : { kind: "remote-checkout", hostId },
          hostId,
          threadId,
          parentThreadId: session.thread?.parentThreadId ?? null,
          sessionId: session.id,
          projectId: session.projectId,
          title: session.displayTitle,
          preview: session.thread?.threadPreview ?? "",
          cwd: session.thread?.cwd ?? null,
          updatedAt: session.thread?.updatedAt ?? Date.parse(session.updatedAt),
          recencyAt: session.activityAt,
          createdAt: session.thread?.createdAt ?? Date.parse(session.createdAt),
          pinned: session.pinned,
          pinnedOrder: session.pinnedOrder,
          unread: session.unread,
          snooze: session.snooze,
          wokeAt: session.wokeAt,
          settledAt: session.settledAt ?? null,
          ...(session.attentionAt === undefined ? {} : { attentionAt: session.attentionAt }),
          wait: session.wait ?? null,
          archived: session.archived || session.thread?.archived === true,
          statusType: (session.thread?.statusType ??
            "notLoaded") as CodexSidebarThreadItem["statusType"],
          statusActiveFlags: (session.thread?.statusActiveFlags ??
            []) as CodexSidebarThreadItem["statusActiveFlags"],
          projectless: session.projectId === null,
          disabled: false,
        };
      });
  }, [knownSessions, model.snapshot.items]);
  const sidebarThreadItemsByKey = useMemo(() => {
    const itemsByKey = new Map(model.threadItemsByKey);
    for (const item of fallbackThreadItems) {
      itemsByKey.set(item.key, item);
    }
    return itemsByKey;
  }, [fallbackThreadItems, model.threadItemsByKey]);
  const getSidebarRealThreadId = useCallback(
    (threadKey: string) => {
      const item = sidebarThreadItemsByKey.get(threadKey);
      if (!item || item.pendingWorktreeId) return null;
      if (model.threadItemsByKey.has(threadKey)) return item.threadId;
      const session = item.sessionId
        ? sessionsById.get(item.sessionId)
        : sessionsByThreadId.get(item.threadId);
      return sessionExecutionThreadId(session ?? null);
    },
    [model.threadItemsByKey, sessionsById, sessionsByThreadId, sidebarThreadItemsByKey],
  );
  const getSidebarSessionId = useCallback(
    (threadKey: string) => {
      const item = sidebarThreadItemsByKey.get(threadKey);
      if (!item || item.pendingWorktreeId) return null;
      if (item.sessionId) return item.sessionId;
      return sessionsByThreadId.get(item.threadId)?.id ?? null;
    },
    [sessionsByThreadId, sidebarThreadItemsByKey],
  );
  const sidebarThreadKeyBySessionId = useMemo(() => {
    const entries: Array<readonly [string, string]> = [];
    for (const [threadKey, item] of sidebarThreadItemsByKey) {
      const sessionId = item.sessionId ?? sessionsByThreadId.get(item.threadId)?.id;
      if (sessionId) entries.push([sessionId, threadKey]);
    }
    return new Map(entries);
  }, [sessionsByThreadId, sidebarThreadItemsByKey]);
  const shelvedSessionId = shownChatSettled ? (shownSession?.id ?? null) : null;
  /**
   * The row a Section lists for a chat. A settled one has left for the Settled shelf, where the
   * chat on screen sits from the moment its review is accepted.
   */
  const sectionThreadKey = useCallback(
    (session: { readonly id: string; readonly settledAt?: number | null }) =>
      session.settledAt != null || session.id === shelvedSessionId
        ? undefined
        : sidebarThreadKeyBySessionId.get(session.id),
    [shelvedSessionId, sidebarThreadKeyBySessionId],
  );
  const allPinnedThreadKeys = useMemo(
    () =>
      orderSidebarPinnedSessionKeys({
        threadKeys: [
          ...model.pinnedThreadKeys,
          ...fallbackThreadItems.filter((item) => item.pinned).map((item) => item.key),
        ],
        itemsByKey: sidebarThreadItemsByKey,
        sessionsById,
      }),
    [fallbackThreadItems, model.pinnedThreadKeys, sessionsById, sidebarThreadItemsByKey],
  );
  const knownProjectIds = useMemo(
    () => new Set(model.projectGroups.map((group) => group.project.id)),
    [model.projectGroups],
  );
  const pinnedStandaloneThreadKeys = useMemo(
    () =>
      allPinnedThreadKeys.filter((threadKey) => {
        const projectId = sidebarThreadItemsByKey.get(threadKey)?.projectId ?? null;
        return projectId === null || !knownProjectIds.has(projectId);
      }),
    [allPinnedThreadKeys, knownProjectIds, sidebarThreadItemsByKey],
  );
  const visiblePinnedStandaloneThreadKeys = useMemo(
    () =>
      pinnedStandaloneThreadKeys.filter(
        (threadKey) =>
          !sidebarArchivePendingKeys.has(threadKey) &&
          listsPlace(sidebarThreadItemsByKey.get(threadKey)?.projectId ?? null, "tree"),
      ),
    [listsPlace, pinnedStandaloneThreadKeys, sidebarArchivePendingKeys, sidebarThreadItemsByKey],
  );
  const allProjectGroups = useMemo(
    () =>
      model.projectGroups.map((group) => {
        const projectPinnedThreadKeySet = new Set([
          ...group.pinnedThreadKeys,
          ...fallbackThreadItems
            .filter((item) => item.projectId === group.project.id && item.pinned)
            .map((item) => item.key),
        ]);
        const pinnedThreadKeys = allPinnedThreadKeys.filter((threadKey) =>
          projectPinnedThreadKeySet.has(threadKey),
        );
        const canonicalThreadKeys = (sessionsByProject[group.project.id] ?? [])
          .filter((session) => !session.pinned)
          .flatMap((session) => {
            const threadKey = sidebarThreadKeyBySessionId.get(session.id);
            return threadKey ? [threadKey] : [];
          });
        const canonicalThreadKeySet = new Set(canonicalThreadKeys);
        const threadKeys = [
          ...canonicalThreadKeys,
          ...group.threadKeys.filter((threadKey) => {
            if (canonicalThreadKeySet.has(threadKey)) return false;
            const sessionId = getSidebarSessionId(threadKey);
            return sessionId === null || !sectionCatalog.directSessionIds.has(sessionId);
          }),
        ];
        return {
          project: group.project,
          pinnedThreadKeys,
          threadKeys,
        };
      }),
    [
      allPinnedThreadKeys,
      fallbackThreadItems,
      model.projectGroups,
      getSidebarSessionId,
      sectionCatalog.directSessionIds,
      sessionsByProject,
      sidebarThreadKeyBySessionId,
    ],
  );
  const defaultProjectGroups = useMemo(
    () =>
      allProjectGroups.filter((group) => !sectionCatalog.directProjectIds.has(group.project.id)),
    [allProjectGroups, sectionCatalog.directProjectIds],
  );
  const projectGroupById = useMemo(
    () => new Map(allProjectGroups.map((group) => [group.project.id, group] as const)),
    [allProjectGroups],
  );
  const stableWorktreeWorkspaceRootOptions = useMemo(
    () => allProjectGroups.flatMap(({ project }) => localProjectSourceRoots(project.sources)),
    [allProjectGroups],
  );
  const stableWorktreeWorkspaceRootLabels = useMemo(
    () =>
      Object.fromEntries(
        allProjectGroups.flatMap(({ project }) =>
          localProjectSourceRoots(project.sources).map((root) => [root, project.name] as const),
        ),
      ),
    [allProjectGroups],
  );
  const projectLabelById = useMemo(() => {
    const entries = allProjectGroups.map(({ project }) => [project.id, project.name] as const);
    return new Map(entries);
  }, [allProjectGroups]);
  const allProjectIds = useMemo(
    () => allProjectGroups.map((group) => group.project.id),
    [allProjectGroups],
  );
  const projectActivityQuery = useQuery(projectActivitySummariesQueryOptions(allProjectIds));
  const projectActivityById = useMemo(
    () =>
      new Map(
        (projectActivityQuery.data?.summaries ?? []).map(
          (summary) => [summary.projectId, summary] as const,
        ),
      ),
    [projectActivityQuery.data?.summaries],
  );
  const pinnedProjectGroups = useMemo(
    () =>
      defaultProjectGroups
        .filter((group) => group.project.pinned)
        .sort(
          (left, right) =>
            (left.project.pinnedOrder ?? Number.MAX_SAFE_INTEGER) -
            (right.project.pinnedOrder ?? Number.MAX_SAFE_INTEGER),
        ),
    [defaultProjectGroups],
  );
  const pinnedProjectIds = useMemo(
    () => pinnedProjectGroups.map((group) => group.project.id),
    [pinnedProjectGroups],
  );
  const unpinnedProjectGroups = useMemo(
    () =>
      defaultProjectGroups.filter(
        (group) => !group.project.pinned && listsPlace(group.project.id, "tree"),
      ),
    [defaultProjectGroups, listsPlace],
  );
  // Reordering keeps every pinned Project's place; only the ones in scope are listed.
  const listedPinnedProjectGroups = useMemo(
    () => pinnedProjectGroups.filter((group) => listsPlace(group.project.id, "tree")),
    [listsPlace, pinnedProjectGroups],
  );
  /** Every Project as a place, the person's pinned ones first. */
  const orderedProjectGroups = useMemo(() => {
    const pinnedIds = new Set(pinnedProjectGroups.map((group) => group.project.id));
    return [
      ...pinnedProjectGroups,
      ...allProjectGroups.filter((group) => !pinnedIds.has(group.project.id)),
    ];
  }, [allProjectGroups, pinnedProjectGroups]);
  // A place changed from its own row in Attention view keeps its list until the person leaves the
  // sidebar: a switch they click never carries its row away from under the pointer.
  const homeScopeControls = useHomeScopeControls();
  // A scope chosen any other way, from the list of every place or the keyboard, is a new list
  // and shows at once.
  const [hiddenPlacesExpanded, setHiddenPlacesExpanded] = useState(false);
  const [placeHold, setPlaceHold] = useState<HomePlaceHold | null>(null);
  const placesHeld = arrangedByAttention && laneHolding;
  const currentScopeKey = homeScopeKey(homeScope);
  if (placeHold !== null && (!placesHeld || placeHold.scopeKey !== currentScopeKey))
    setPlaceHold(null);
  const heldPlaces = placesHeld && placeHold?.scopeKey === currentScopeKey ? placeHold : null;
  /** The Projects in scope as places to open, the person's pinned ones first. */
  const placeProjectGroups = useMemo(
    () =>
      orderedProjectGroups.filter((group) =>
        homePlaceListed(group.project.id, listsPlace(group.project.id, "lane"), heldPlaces),
      ),
    [heldPlaces, listsPlace, orderedProjectGroups],
  );
  // The places the scope hides fold into the last row of the Projects list, in the same order.
  const placeUnit = arrangedByAttention ? "lane" : "tree";
  const hiddenProjectGroups = useMemo(
    () =>
      orderedProjectGroups.filter(
        (group) =>
          !homePlaceListed(group.project.id, listsPlace(group.project.id, placeUnit), heldPlaces),
      ),
    [heldPlaces, listsPlace, orderedProjectGroups, placeUnit],
  );
  const projectlessHidden = !homePlaceListed(null, listsPlace(null, placeUnit), heldPlaces);
  const placeScopeControls = useMemo<HomeScopeControls | null>(
    () =>
      homeScopeControls && {
        ...homeScopeControls,
        change: (scope: HomeScope) => {
          if (placesHeld)
            setPlaceHold({
              scopeKey: homeScopeKey(scope),
              listed: new Set(placeProjectGroups.map((group) => group.project.id)),
              // Only an unfolded list of hidden places has rows under the pointer to keep; a
              // place shown from a folded one comes into view at once.
              hidden: new Set<HomeScopeMember>(
                hiddenPlacesExpanded
                  ? [
                      ...hiddenProjectGroups.map((group) => group.project.id),
                      ...(projectlessHidden ? [null] : []),
                    ]
                  : [],
              ),
            });
          homeScopeControls.change(scope);
        },
      },
    [
      hiddenPlacesExpanded,
      hiddenProjectGroups,
      homeScopeControls,
      placeProjectGroups,
      placesHeld,
      projectlessHidden,
    ],
  );
  const everyScopeMember = useMemo<readonly HomeScopeMember[]>(
    () => [...allProjectGroups.map((group) => group.project.id), null],
    [allProjectGroups],
  );
  const placeActivity = (projectId: string): HomeScopePlaceActivity => {
    const summary = mergeRuntimeProjectActivity(
      projectActivityById.get(projectId),
      runtimeGroupActivity.projects.get(projectId),
    );
    return {
      waiting: projectInboxes.waiting[projectId] === true || (summary?.waitingCount ?? 0) > 0,
      unread: (summary?.unreadCount ?? 0) > 0,
      running: (summary?.activeCount ?? 0) > 0,
    };
  };
  const projectlessCounts = projectActivityQuery.data?.projectless;
  const projectlessActivity: HomeScopePlaceActivity | null = projectlessCounts
    ? {
        waiting: projectlessCounts.waitingCount > 0,
        unread: projectlessCounts.unreadCount > 0,
        running: projectlessCounts.activeCount > 0,
      }
    : null;
  const hiddenActivities = [
    ...hiddenProjectGroups.map((group) => placeActivity(group.project.id)),
    ...(projectlessHidden && projectlessActivity ? [projectlessActivity] : []),
  ];
  const hiddenPlacesStatus = resolveSidebarGroupStatus({
    needsAttention: hiddenActivities.some((activity) => activity.waiting),
    unread: hiddenActivities.some((activity) => activity.unread),
    running: hiddenActivities.some((activity) => activity.running),
  });
  const hiddenPlaceNames = [
    ...hiddenProjectGroups.map((group) => group.project.name),
    ...(projectlessHidden ? [intl.formatMessage(PROJECTLESS_PLACE)] : []),
  ];
  // Once every place is back in view, the next places hidden start folded.
  if (hiddenPlaceNames.length === 0 && hiddenPlacesExpanded) setHiddenPlacesExpanded(false);
  const visibleProjectGroupIds = useMemo(
    () => unpinnedProjectGroups.map((group) => group.project.id),
    [unpinnedProjectGroups],
  );
  const projectGroupCollapseAction = useMemo(
    () =>
      resolveSidebarProjectGroupCollapseAction({
        visibleGroupIds: visibleProjectGroupIds,
        expandedGroupIds: expandedProjectIds,
        previouslyExpandedGroupIds: previouslyExpandedProjectGroupIds,
      }),
    [expandedProjectIds, previouslyExpandedProjectGroupIds, visibleProjectGroupIds],
  );
  const runProjectGroupCollapseAction = useCallback(
    (action: SidebarProjectGroupCollapseAction) => {
      if (action === "collapse-all") {
        const expandedVisibleProjectGroupIds = listExpandedVisibleProjectGroupIds(
          visibleProjectGroupIds,
          expandedProjectIds,
        );
        if (expandedVisibleProjectGroupIds.length === 0) return;

        setPreviouslyExpandedProjectGroupIds(expandedVisibleProjectGroupIds);
        for (const projectId of expandedVisibleProjectGroupIds) {
          onToggleProjectExpanded(projectId);
        }
        return;
      }

      const reopenableProjectGroupIds = listReopenableVisibleProjectGroupIds(
        visibleProjectGroupIds,
        previouslyExpandedProjectGroupIds,
      ).filter((projectId) => !expandedProjectIds.has(projectId));
      setPreviouslyExpandedProjectGroupIds([]);
      for (const projectId of reopenableProjectGroupIds) {
        onToggleProjectExpanded(projectId);
      }
    },
    [
      expandedProjectIds,
      onToggleProjectExpanded,
      previouslyExpandedProjectGroupIds,
      visibleProjectGroupIds,
    ],
  );
  // The Project order spans every Project, those in custom Sections too, so a move among the
  // listed ones keeps every other Project's place.
  const reorderVisibleProjectGroups = useCallback(
    (visibleGroupIds: string[], nextVisibleGroupIds: string[]) => {
      const orderedProjectIds = replaceVisibleOrder(
        allProjectIds,
        visibleGroupIds,
        nextVisibleGroupIds,
      );
      return onReorderProjects({ orderedProjectIds }).then(() => undefined);
    },
    [allProjectIds, onReorderProjects],
  );
  const reorderVisiblePinnedProjectGroups = useCallback(
    (visibleGroupIds: string[], nextVisibleGroupIds: string[]) => {
      const orderedProjectIds = replaceVisibleOrder(
        pinnedProjectIds,
        visibleGroupIds,
        nextVisibleGroupIds,
      );
      return onSetPinnedProjectOrder({ orderedProjectIds }).then(() => undefined);
    },
    [onSetPinnedProjectOrder, pinnedProjectIds],
  );
  const pinnedProjectIdSet = useMemo(() => new Set(pinnedProjectIds), [pinnedProjectIds]);
  const placeSegmentOf = useCallback(
    (projectId: string) => (pinnedProjectIdSet.has(projectId) ? "pinned" : "projects"),
    [pinnedProjectIdSet],
  );
  // Attention view leads with the pinned Projects; a move stays among its own, so one order changes.
  const reorderVisiblePlaceGroups = useCallback(
    (visibleGroupIds: string[], nextVisibleGroupIds: string[]) => {
      const pinned = (projectId: string) => pinnedProjectIdSet.has(projectId);
      const visiblePinned = visibleGroupIds.filter(pinned);
      const nextPinned = nextVisibleGroupIds.filter(pinned);
      if (visiblePinned.some((projectId, index) => projectId !== nextPinned[index])) {
        return reorderVisiblePinnedProjectGroups(visiblePinned, nextPinned);
      }
      const unpinned = (projectId: string) => !pinned(projectId);
      return reorderVisibleProjectGroups(
        visibleGroupIds.filter(unpinned),
        nextVisibleGroupIds.filter(unpinned),
      );
    },
    [pinnedProjectIdSet, reorderVisiblePinnedProjectGroups, reorderVisibleProjectGroups],
  );
  const hasVisiblePinnedStandaloneThreads = visiblePinnedStandaloneThreadKeys.length > 0;
  const hasVisiblePinnedSectionItems =
    hasVisiblePinnedStandaloneThreads || listedPinnedProjectGroups.length > 0;
  const listsTreePlace = useCallback(
    (projectId: string | null) => listsPlace(projectId, "tree"),
    [listsPlace],
  );
  // Choosing only some places, the Projects heading steps aside when none of its Projects show.
  const listsProjectsSection =
    homeScopeShowsAll(homeScope) ||
    unpinnedProjectGroups.length > 0 ||
    pendingStableWorktrees.length > 0 ||
    hiddenProjectGroups.length > 0 ||
    projectlessHidden;
  const scopedSectionItemsBySectionId = useMemo(
    () =>
      homeScopeShowsAll(homeScope)
        ? sectionCatalog.itemsBySectionId
        : new Map(
            [...sectionCatalog.itemsBySectionId].map(([sectionId, items]) => [
              sectionId,
              items.filter((item) =>
                listsTreePlace(
                  item.kind === "project" ? item.project.projectId : item.session.projectId,
                ),
              ),
            ]),
          ),
    [homeScope, listsTreePlace, sectionCatalog.itemsBySectionId],
  );
  const projectlessThreadKeys = useMemo(() => {
    const canonicalThreadKeys = projectlessSessions
      .filter((session) => !session.pinned)
      .flatMap((session) => {
        const threadKey = sidebarThreadKeyBySessionId.get(session.id);
        return threadKey ? [threadKey] : [];
      });
    const canonicalThreadKeySet = new Set(canonicalThreadKeys);
    return [
      ...canonicalThreadKeys,
      ...model.snapshot.items
        .filter((item) => item.projectless && !item.pinned && !canonicalThreadKeySet.has(item.key))
        .map((item) => item.key),
    ];
  }, [model.snapshot.items, projectlessSessions, sidebarThreadKeyBySessionId]);
  const canonicalThreadLanes = useMemo<SidebarThreadCanonicalLanes>(() => {
    const threadIdsForKeys = (threadKeys: readonly string[]) =>
      threadKeys.flatMap((threadKey) => {
        const threadId = getSidebarRealThreadId(threadKey);
        return threadId === null ? [] : [threadId];
      });
    const lanes = new Map<
      string,
      {
        projectionRevision: number | null;
        threadIds: readonly string[];
      }
    >();
    lanes.set("pinned", {
      projectionRevision: null,
      threadIds: threadIdsForKeys(pinnedStandaloneThreadKeys),
    });
    lanes.set("chats", {
      projectionRevision: projectlessSessionCollection.projectionRevision,
      threadIds: threadIdsForKeys(projectlessThreadKeys),
    });
    for (const group of allProjectGroups) {
      const projectionRevision =
        sessionCollectionsByProject[group.project.id]?.projectionRevision ?? null;
      lanes.set(codexSidebarProjectThreadContainerId(group.project.id, true), {
        projectionRevision,
        threadIds: threadIdsForKeys(group.pinnedThreadKeys),
      });
      lanes.set(codexSidebarProjectThreadContainerId(group.project.id, false), {
        projectionRevision,
        threadIds: threadIdsForKeys(group.threadKeys),
      });
    }
    return lanes;
  }, [
    getSidebarRealThreadId,
    pinnedStandaloneThreadKeys,
    allProjectGroups,
    projectlessSessionCollection.projectionRevision,
    projectlessThreadKeys,
    sessionCollectionsByProject,
  ]);
  useReportSidebarThreadCanonicalLanes(canonicalThreadLanes);
  const activeThreadKey = useMemo(() => {
    if (activePendingClientThreadId) {
      for (const [key, item] of sidebarThreadItemsByKey) {
        if ((item.clientThreadId ?? item.threadId) === activePendingClientThreadId) return key;
      }
    }
    if (!activeSessionId) return null;
    const activeSession = sessionsById.get(activeSessionId);

    for (const [key, item] of sidebarThreadItemsByKey) {
      if (item.sessionId === activeSessionId) return key;
      if (activeSession?.thread && item.threadId === activeSession.thread.threadId) return key;
    }

    return activeSession ? `local:session:${activeSession.id}` : null;
  }, [activePendingClientThreadId, activeSessionId, sessionsById, sidebarThreadItemsByKey]);

  const resolveSessionForItem = useCallback(
    (item: CodexSidebarThreadItem) => {
      if (item.sessionId) {
        const session = sessionsById.get(item.sessionId);
        if (session) return session;
      }
      return sessionsByThreadId.get(item.threadId) ?? null;
    },
    [sessionsById, sessionsByThreadId],
  );

  // A row's lane follows the same live status its glyph shows, so the two never disagree. A side
  // chat at work leaves its chat in place: the lane follows the chat's own conversation.
  const describeLifecycleChat = useCallback(
    (session: ProjectSession): (SidebarLifecycleChat & { readonly threadKey: string }) | null => {
      const threadKey = sidebarThreadKeyBySessionId.get(session.id);
      const item = threadKey ? sidebarThreadItemsByKey.get(threadKey) : undefined;
      if (!threadKey || !item || sidebarArchivePendingKeys.has(threadKey)) return null;
      const live = projectSidebarThreadRowLiveView(
        item,
        runtimeSessionTarget(session)
          ? {
              indicator: runtimeSessionLiveIndicator(runtimeActivities.get(session.id)),
              sideChatWorking: sideChatsWorking.has(session.id),
              location: null,
            }
          : null,
      );
      return {
        id: session.id,
        threadKey,
        pinned: session.pinned,
        pinnedOrder: session.pinnedOrder,
        snooze: session.snooze,
        attentionAt: session.attentionAt ?? session.activityAt,
        status: live.status,
        needsImmediateReturn: item.statusType === "systemError" || readerTurn(session) !== null,
      };
    },
    [
      readerTurn,
      runtimeActivities,
      sideChatsWorking,
      sidebarArchivePendingKeys,
      sidebarThreadItemsByKey,
      sidebarThreadKeyBySessionId,
    ],
  );
  const lifecycleChats = useMemo(
    () =>
      arrangedByAttention
        ? openLaneSessions.flatMap((session) => {
            const chat = describeLifecycleChat(session);
            return chat ? [chat] : [];
          })
        : [],
    [arrangedByAttention, describeLifecycleChat, openLaneSessions],
  );
  // Attention view's tip waits for chats that ask for their reader. While they sit under their
  // Projects, the open lane read for the tip counts them across every Project, expanded or not.
  const attentionViewTipWaits = lifecycle.attentionViewTip !== null && !arrangedByAttention;
  const chatsAskingReader = useMemo(
    () =>
      attentionViewTipWaits
        ? countChatsAskingReader(
            openLaneSessions.flatMap((session) => {
              const chat = describeLifecycleChat(session);
              return chat ? [chat] : [];
            }),
          )
        : 0,
    [attentionViewTipWaits, describeLifecycleChat, openLaneSessions],
  );
  useEffect(() => {
    onChatsAskingReaderChange(chatsAskingReader);
  }, [chatsAskingReader, onChatsAskingReaderChange]);
  const chatLanes = useSidebarChatLanes({
    chats: lifecycleChats,
    activeSessionId,
    holding: laneHolding,
    scopeKey: homeScopeFilterKey(homeScopeFilter(homeScope)),
    ready: lifecycle.openLane.collection.state.kind === "ready",
  });
  // The Snoozed lane reads each chat by its row's key.
  const snoozedLane = useSnoozedLanePresentation(
    chatLanes.snoozed.map((chat) => ({ id: chat.threadKey, snooze: chat.snooze })),
    activeThreadKey,
  );
  const settledThreadKeys = useMemo(
    () =>
      settledLaneSessions.flatMap((session) => {
        const threadKey = sidebarThreadKeyBySessionId.get(session.id);
        return threadKey && !sidebarArchivePendingKeys.has(threadKey) ? [threadKey] : [];
      }),
    [settledLaneSessions, sidebarArchivePendingKeys, sidebarThreadKeyBySessionId],
  );
  // Every list of chats in the order the sidebar shows them. What a folded list still shows, where
  // moving from chat to chat goes, and where the chat on screen sits all follow from these.
  const chatLists = useMemo<readonly SidebarChatList[]>(() => {
    if (arrangedByAttention)
      return SIDEBAR_CHAT_LANES.map((lane) => ({
        id: lane,
        folded:
          (lane === "pinned" ? pinnedThreadsSectionCollapsed : sidebarCollapsibleSections[lane]) ||
          (lane !== "active" && hiddenShelves.includes(lane)),
        threadKeys: chatLanes[lane].map((chat) => chat.threadKey),
      }));
    const projectList = (group: CodexSidebarProjectGroup, folded: boolean): SidebarChatList => ({
      id: `project:${group.project.id}`,
      folded: folded || !expandedProjectIds.has(group.project.id),
      threadKeys: [...group.pinnedThreadKeys, ...group.threadKeys],
    });
    // The tree lists Pinned, then the reader's Sections, then the Projects and their chats.
    return [
      {
        id: "pinned",
        folded: pinnedThreadsSectionCollapsed,
        threadKeys: visiblePinnedStandaloneThreadKeys,
      },
      ...listedPinnedProjectGroups.map((group) =>
        projectList(group, pinnedThreadsSectionCollapsed),
      ),
      ...sidebarSectionLists({
        sectionIds: sectionCatalog.sections.map((section) => section.sectionId),
        itemsBySectionId: scopedSectionItemsBySectionId,
        collapsed: (sectionId) => sidebarCollapsibleSections[`custom:${sectionId}`] ?? false,
        threadKey: sectionThreadKey,
        projectList: (projectId) => {
          const group = projectGroupById.get(projectId);
          return group ? projectList(group, false) : null;
        },
      }),
      ...unpinnedProjectGroups.map((group) => projectList(group, projectsSectionCollapsed)),
      {
        id: "chats",
        folded: chatsSectionCollapsed,
        threadKeys: listsTreePlace(null) ? projectlessThreadKeys : [],
      },
    ];
  }, [
    arrangedByAttention,
    chatLanes,
    chatsSectionCollapsed,
    expandedProjectIds,
    hiddenShelves,
    listedPinnedProjectGroups,
    listsTreePlace,
    pinnedThreadsSectionCollapsed,
    projectGroupById,
    projectlessThreadKeys,
    projectsSectionCollapsed,
    scopedSectionItemsBySectionId,
    sectionCatalog.sections,
    sectionThreadKey,
    sidebarCollapsibleSections,
    unpinnedProjectGroups,
    visiblePinnedStandaloneThreadKeys,
  ]);
  const visibleChats = useMemo<readonly SidebarVisibleChat[]>(
    () =>
      shownSidebarThreadKeys(chatLists, activeThreadKey).flatMap((threadKey) => {
        const item = sidebarThreadItemsByKey.get(threadKey);
        const session = item ? resolveSessionForItem(item) : null;
        const chat = session ? describeLifecycleChat(session) : null;
        return chat
          ? [
              {
                sessionId: chat.id,
                needsReader: sidebarChatNeedsReader(chat.status),
                waitsOnReader: chat.status === "attention",
                open: true,
              },
            ]
          : [];
      }),
    [
      activeThreadKey,
      chatLists,
      describeLifecycleChat,
      resolveSessionForItem,
      sidebarThreadItemsByKey,
    ],
  );
  useEffect(() => {
    onVisibleChatsChange(visibleChats);
  }, [onVisibleChatsChange, visibleChats]);
  const shownChatListId =
    activeThreadKey === null
      ? null
      : (chatLists.find((list) => list.threadKeys.includes(activeThreadKey))?.id ??
        (settledThreadKeys.includes(activeThreadKey) ? "settled" : null));
  useLayoutEffect(
    () => onShownChatListChange(activeThreadKey, shownChatListId),
    [activeThreadKey, onShownChatListChange, shownChatListId],
  );

  // The card goes on to the chat the app opens next, so one gesture sets several chats aside.
  const [cardRelay] = useState(createSidebarCardRelay);
  const passCardFrom = (sessionId: string, takeover: NodexHoverCardTakeover) => {
    const next = resolveChatAfterLeaving(
      visibleChats.map((chat) => chat.sessionId),
      sessionId,
    );
    const threadKey = next ? sidebarThreadKeyBySessionId.get(next) : undefined;
    if (threadKey) cardRelay.pass(threadKey, takeover);
  };
  const rowActions: SessionRowActions = {
    onToggleSessionSettled: useRowAction(onToggleSessionSettled),
    onSnoozeSession: useRowAction(onSnoozeSession),
    onAcceptSessionWork: useRowAction(onAcceptSessionWork),
    passCardFrom: useRowAction(passCardFrom),
    onSelectSession: useRowAction(onSelectSession),
    onSelectSidebarThread: useRowAction(onSelectSidebarThread),
    onPreviewSidebarThread: useRowAction(onPreviewSidebarThread),
    onOpenSessionContextMenu: useRowAction(onOpenSessionContextMenu),
    onSessionTitleDoubleClick: useRowAction(onSessionTitleDoubleClick),
    onPendingWorktreeTitleDoubleClick: useRowAction(onPendingWorktreeTitleDoubleClick),
    onArchiveSidebarThread: useRowAction(onArchiveSidebarThread),
    onToggleSessionPinned: useRowAction(onToggleSessionPinned),
    onToggleSidebarThreadPinned: useRowAction(onToggleSidebarThreadPinned),
    onSelectProject: useRowAction(onSelectProject),
    onOpenSessionLinkedPage: useRowAction(onOpenSessionLinkedPage),
    onCreateSessionPage: useRowAction(onCreateSessionPage),
  };
  const renderThreadRow = (
    threadKey: string,
    options: {
      hoverCardProjectLabel?: string | null;
      grouped?: boolean;
      /** A list spanning Projects names each chat's own on its row. */
      showProject?: boolean;
      /** Rows in Attention view say what each chat is about under their title. */
      previewLines?: 1 | 2;
      /** A snoozed row names when its chat returns. */
      wakeLabel?: string | null;
      /** The row steps back: its chat returns later than the ones around it. */
      quiet?: boolean;
    } = {},
  ) => {
    const item = sidebarThreadItemsByKey.get(threadKey);
    if (!item) return null;
    const session = resolveSessionForItem(item);
    const sessionId = item.sessionId ?? session?.id ?? null;
    const projectId = session?.projectId ?? item.projectId ?? null;
    const hoverCardProjectLabel =
      options.hoverCardProjectLabel ??
      (projectId ? (projectLabelById.get(projectId) ?? null) : null);
    const turn = readerTurn(session);

    return (
      <SessionRow
        key={item.key}
        item={item}
        session={session}
        actions={rowActions}
        cardRelay={cardRelay}
        grouped={options.grouped}
        active={
          (item.clientThreadId ?? item.threadId) === activePendingClientThreadId ||
          Boolean(sessionId && activeSessionId === sessionId)
        }
        contextMenuOpen={Boolean(sessionId && contextMenuSessionId === sessionId)}
        hoverCardProjectLabel={hoverCardProjectLabel}
        trailingLabel={options.showProject ? hoverCardProjectLabel : null}
        previewLines={options.previewLines}
        wakeLabel={options.wakeLabel}
        quiet={options.quiet}
        archivePending={sidebarArchivePendingKeys.has(item.key)}
        snoozeShortcutLabel={snoozeShortcutLabel}
        settleShortcutLabel={settleShortcutLabel}
        turnLead={turn ? pageTurnPhrase(turn, READER) : null}
        canAccept={turn?.reason === "review"}
        linkedPageStatus={linkedPageStatus}
      />
    );
  };

  // Showing one Project, every row is that Project's; the name would only repeat. A chat visiting
  // from outside the scope still names its own.
  const laneRowNamesProject = (threadKey: string) => {
    const item = sidebarThreadItemsByKey.get(threadKey);
    const session = item ? resolveSessionForItem(item) : null;
    return homeScopeRowNamesProject(homeScope, session?.projectId ?? item?.projectId ?? null);
  };
  // Snoozed and settled chats ask nothing now; their rows keep to the title line.
  const renderRestingThread = (threadKey: string) =>
    renderThreadRow(threadKey, { showProject: laneRowNamesProject(threadKey) });
  /** The chat on screen, as the one row a collapsed list holding it still shows. */
  const renderShownChat = (
    threadKeys: readonly string[],
    renderThread: (threadKey: string) => ReactNode = renderRestingThread,
  ) =>
    activeThreadKey !== null && threadKeys.includes(activeThreadKey)
      ? renderThread(activeThreadKey)
      : null;
  const groupThreadKeys = (groups: readonly CodexSidebarProjectGroup[]) =>
    groups.flatMap((group) => [...group.pinnedThreadKeys, ...group.threadKeys]);

  const renderProjectGroup = (
    { project, pinnedThreadKeys, threadKeys }: CodexSidebarProjectGroup,
    dnd?: CodexProjectRowDndCapability,
    currentSectionId: string | null = null,
    // A Project Home hides is a place to open and to show again, with no chats to unfold.
    hidden = false,
  ) => {
    // In Attention view, a Project is its Inbox; its chats sit in their lanes unless Home's scope
    // leaves them out.
    const listsChats = !hidden && !arrangedByAttention;
    const expanded = listsChats && expandedProjectIds.has(project.id);
    const chatsListed = arrangedByAttention ? homeScopeIncludes(homeScope, project.id) : expanded;
    const threadListId = `project:${project.id}` as const;
    const projectThreadItems = Array.from(new Set([...pinnedThreadKeys, ...threadKeys]))
      .map((threadKey) => sidebarThreadItemsByKey.get(threadKey))
      .filter((item): item is CodexSidebarThreadItem => item != null);
    const renderProjectThread = (threadKey: string) =>
      renderThreadRow(threadKey, { hoverCardProjectLabel: project.name, grouped: true });

    return (
      <CodexProjectRow
        key={project.id}
        project={project}
        runtimeActivity={runtimeGroupActivity.projects.get(project.id)}
        activity={
          projectActivityQuery.isPending
            ? undefined
            : projectActivityQuery.isError
              ? null
              : (projectActivityById.get(project.id) ?? null)
        }
        active={sceneProjectId === project.id}
        expanded={expanded}
        disclosure={!arrangedByAttention && !hidden}
        dnd={dnd}
        inboxCount={projectInboxes.counts[project.id] ?? 0}
        inboxWaiting={projectInboxes.waiting[project.id] === true}
        chatsListed={chatsListed}
        // Attention view's Projects are places to open, so they carry solo and mute switches.
        mix={arrangedByAttention}
        threadItems={projectThreadItems}
        onActivate={() =>
          arrangedByAttention || hidden
            ? onSelectProject(project.id)
            : onToggleProjectExpanded(project.id)
        }
        onSelectProject={() => onSelectProject(project.id)}
        onStartNewChat={() => void onStartNewChatInProject(project.id)}
        onUpdateProject={onUpdateProject}
        onArchiveProject={onArchiveProject}
        onSetProjectPinned={onSetProjectPinned}
        onCreateStableWorktree={onCreateStableWorktree}
        stableWorktreeWorkspaceRootOptions={stableWorktreeWorkspaceRootOptions}
        stableWorktreeWorkspaceRootLabels={stableWorktreeWorkspaceRootLabels}
        onArchiveThreadItem={onArchiveThreadItem}
        onMarkThreadItemRead={onMarkThreadItemRead}
        onThreadsChanged={onThreadsChanged}
        sectionCatalog={sectionCatalog}
        currentSectionId={currentSectionId}
        sectionActions={
          <SidebarProjectSectionMenu
            projectId={project.id}
            catalog={sectionCatalog}
            currentSectionId={currentSectionId}
            pinned={project.pinned}
          />
        }
        collapsedContent={
          listsChats
            ? renderShownChat([...pinnedThreadKeys, ...threadKeys], renderProjectThread)
            : null
        }
      >
        {listsChats ? (
          <SidebarProjectThreadRowsContent
            project={project}
            pinnedThreadKeys={pinnedThreadKeys}
            threadKeys={threadKeys}
            extraPages={sidebarListExtraPages[threadListId] ?? 0}
            onExtraPagesChange={(extraPages) => {
              onSidebarListExtraPagesChange(threadListId, extraPages);
            }}
            forcedVisibleKey={activeThreadKey}
            suppressedKeys={sidebarArchivePendingKeys}
            collectionState={
              sessionCollectionsByProject[project.id]?.state ?? IDLE_SESSION_COLLECTION_STATE
            }
            hasMoreAtSource={sessionCollectionsByProject[project.id]?.hasMore === true}
            onLoadMore={() => onLoadMoreTaskWindow(project.id)}
            onRetry={() => onRetryTaskWindow(project.id)}
            regularReorderable={sharedLanesReorderable}
            onPlaceSession={onPlaceSession}
            getSessionId={getSidebarSessionId}
            getThreadId={getSidebarRealThreadId}
            itemsByKey={sidebarThreadItemsByKey}
            renderThread={renderProjectThread}
          />
        ) : null}
      </CodexProjectRow>
    );
  };

  const renderProjectGroupRows = (
    groups: CodexSidebarProjectGroup[],
    options: {
      /** Places are Attention view's Projects: the pinned ones, then the rest. */
      reorderScope: "projects" | "pinned" | "places";
      extraPages: number;
      onExtraPagesChange: (extraPages: number) => void;
      emptyText?: string;
      readsProjectWindow?: boolean;
    },
  ) => (
    <SidebarPaginatedItems
      items={groups}
      getKey={(group) => group.project.id}
      maxItems={CODEX_SIDEBAR_PROJECT_GROUP_MAX_GROUPS}
      extraPages={options.extraPages}
      onExtraPagesChange={options.onExtraPagesChange}
      forcedVisibleKey={forcedVisibleProjectId}
      source={
        options.readsProjectWindow && onLoadMoreProjects
          ? {
              hasMore: hasMoreProjects,
              loading: loadingMoreProjects,
              failed: loadMoreProjectsFailed,
              loadMore: onLoadMoreProjects,
            }
          : undefined
      }
    >
      {(pagination, pager) => {
        const visibleGroupIds = pagination.visibleItems.map((group) => group.project.id);
        return (
          <SidebarProjectGroupRowsContent
            visibleItems={pagination.visibleItems}
            pager={pager}
            emptyText={
              options.emptyText ??
              intl.formatMessage({
                id: "workbench.workbenchSessionSidebar.noProjects",
                defaultMessage: "No projects",
              })
            }
            loading={loadingMoreProjects}
            segmentOf={options.reorderScope === "places" ? placeSegmentOf : undefined}
            reorderGroups={(nextVisibleGroupIds) => {
              if (options.reorderScope === "pinned") {
                return reorderVisiblePinnedProjectGroups(visibleGroupIds, nextVisibleGroupIds);
              }
              if (options.reorderScope === "places") {
                return reorderVisiblePlaceGroups(visibleGroupIds, nextVisibleGroupIds);
              }
              return reorderVisibleProjectGroups(visibleGroupIds, nextVisibleGroupIds);
            }}
            renderProjectGroup={(group, groupDndController) =>
              renderProjectGroup(group, { controller: groupDndController })
            }
          />
        );
      }}
    </SidebarPaginatedItems>
  );

  // Folded away, the Projects heading says what the hidden places ask of the person.
  const projectsHeadingStatus = hiddenPlacesStatus ? (
    <SidebarStatusIndicator
      status={hiddenPlacesStatus}
      label={SIDEBAR_GROUP_STATUS_LABELS[hiddenPlacesStatus]}
    />
  ) : null;
  const chooseProjects = () => lifecycle.onHomeScopePickerOpenChange(true);
  const renderHiddenPlaces = () => (
    <SidebarHiddenPlaces
      names={hiddenPlaceNames}
      status={hiddenPlacesStatus}
      expanded={hiddenPlacesExpanded}
      onExpandedChange={setHiddenPlacesExpanded}
      onShowAll={() => lifecycle.onHomeScopeChange(ALL_HOME_SCOPE)}
      showAllShortcutLabel={lifecycle.homeScopeAllShortcutLabel}
    >
      {hiddenProjectGroups.map((group) => renderProjectGroup(group, undefined, null, true))}
      {projectlessHidden ? (
        <SidebarProjectlessPlaceRow
          status={homeScopePlaceStatus(projectlessActivity)}
          mix={arrangedByAttention}
          onShow={() =>
            lifecycle.onHomeScopeChange(showInHomeScope(homeScope, null, everyScopeMember))
          }
        />
      ) : null}
    </SidebarHiddenPlaces>
  );

  const renderPinnedSection = () => {
    if (
      !hasVisiblePinnedSectionItems &&
      !pinnedDropTarget.projectDragActive &&
      !pinnedDropTarget.isExternalThreadDropTarget
    ) {
      return null;
    }

    if (!hasVisiblePinnedSectionItems) {
      return (
        <div
          ref={pinnedDropTarget.setNodeRef}
          data-sidebar-drop-target={pinnedDropTarget.isOver ? "true" : undefined}
          className={cn(
            "-my-4 px-row-x",
            pinnedDropTarget.projectDragActive &&
              pinnedDropTarget.isOver &&
              "rounded-[10px] bg-token-bg-secondary/40 ring-1 ring-inset ring-token-border",
            pinnedDropTarget.isExternalThreadDropTarget &&
              pinnedDropTarget.isOver &&
              "rounded-[10px] bg-token-bg-secondary/40",
          )}
        >
          <div className="h-4">
            {pinnedDropTarget.projectDragActive && pinnedDropTarget.isOver ? (
              <SidebarDropIndicator />
            ) : null}
          </div>
        </div>
      );
    }

    return (
      <div
        ref={pinnedDropTarget.setNodeRef}
        data-sidebar-drop-target={pinnedDropTarget.isOver ? "true" : undefined}
        className={cn(
          "relative",
          pinnedDropTarget.isExternalThreadDropTarget &&
            pinnedDropTarget.isOver &&
            "rounded-lg bg-token-list-hover-background",
        )}
      >
        <CodexSidebarSection
          heading={intl.formatMessage({
            id: "workbench.workbenchSessionSidebar.pinned",
            defaultMessage: "Pinned",
          })}
          collapsed={pinnedThreadsSectionCollapsed}
          collapsedContent={renderShownChat([
            ...visiblePinnedStandaloneThreadKeys,
            ...groupThreadKeys(listedPinnedProjectGroups),
          ])}
          onToggle={onTogglePinnedThreadsSectionCollapsed}
        >
          {visiblePinnedStandaloneThreadKeys.length > 0 ? (
            <div className="isolate flex flex-col [contain:layout]">
              <div
                className="flex flex-col"
                role="list"
                aria-label={intl.formatMessage({
                  id: "workbench.workbenchSessionSidebar.pinnedChats",
                  defaultMessage: "Pinned chats",
                })}
              >
                <SidebarPinnedChatRows
                  containerId="pinned"
                  getSessionId={getSidebarSessionId}
                  getThreadId={getSidebarRealThreadId}
                  visibleThreadKeys={visiblePinnedStandaloneThreadKeys}
                  itemsByKey={sidebarThreadItemsByKey}
                  onPlaceSession={onPlaceSession}
                  renderThread={renderThreadRow}
                />
              </div>
            </div>
          ) : null}
          {listedPinnedProjectGroups.length > 0
            ? renderProjectGroupRows(listedPinnedProjectGroups, {
                reorderScope: "pinned",
                extraPages: sidebarListExtraPages.pinned ?? 0,
                onExtraPagesChange: (extraPages) =>
                  onSidebarListExtraPagesChange("pinned", extraPages),
              })
            : null}
        </CodexSidebarSection>
      </div>
    );
  };

  // In Attention view, a row whose chat may need the reader says what it is about.
  const previewLines =
    arrangedByAttention && lifecycle.previewLines > 0
      ? (lifecycle.previewLines as 1 | 2)
      : undefined;
  const renderLaneThread = (threadKey: string) =>
    renderThreadRow(threadKey, { showProject: laneRowNamesProject(threadKey), previewLines });
  const renderSnoozedThread = (threadKey: string) =>
    renderThreadRow(threadKey, {
      showProject: laneRowNamesProject(threadKey),
      wakeLabel: snoozedLane.wakeLabels.get(threadKey) ?? null,
      quiet: snoozedLane.later.has(threadKey),
    });
  const toggleShelf =
    (shelf: "projectInboxes" | "active" | "working" | "snoozed" | "settled") => () =>
      onSetSidebarSectionCollapsed(shelf, !sidebarCollapsibleSections[shelf]);
  const laneAttention = (chats: readonly SidebarLifecycleChat[]) =>
    resolveSidebarGroupStatus({
      needsAttention: chats.some((chat) => chat.status === "attention"),
      unread: chats.some((chat) => chat.status === "unread"),
      running: false,
    });

  // Settled chats share one shelf however the open ones are arranged.
  const renderSettledShelf = (hidden = false) => (
    <SidebarChatLaneSection
      shelf="settled"
      hidden={hidden}
      threadKeys={settledThreadKeys}
      collapsed={sidebarCollapsibleSections.settled}
      onToggle={toggleShelf("settled")}
      state={lifecycle.settledLane.collection.state}
      onRetry={lifecycle.settledLane.retry}
      source={{
        hasMore: lifecycle.settledLane.collection.hasMore,
        loadMore: lifecycle.settledLane.loadMore,
        loading: lifecycle.settledLane.loadingMore,
        failed: lifecycle.settledLane.loadMoreFailed,
      }}
      total={lifecycle.settledLane.collection.totalCount}
      onOpenPage={lifecycle.onOpenSettledChats}
      extraPages={sidebarListExtraPages.settled ?? 0}
      onExtraPagesChange={(extraPages) => onSidebarListExtraPagesChange("settled", extraPages)}
      forcedVisibleKey={activeThreadKey}
      renderThread={renderRestingThread}
    />
  );

  const openLaneSessionById = new Map(openLaneSessions.map((session) => [session.id, session]));
  const settleableReadSessions = resolveSettleableReadChats(chatLanes.active, (chatId) => {
    const session = openLaneSessionById.get(chatId);
    return session ? hasSessionConversation(session) && readerTurn(session) === null : false;
  }).flatMap((chatId) => {
    const session = openLaneSessionById.get(chatId);
    return session ? [session] : [];
  });

  const renderChatLanes = () => {
    const openLane = lifecycle.openLane;
    const laneProps = {
      state: openLane.collection.state,
      onRetry: openLane.retry,
      forcedVisibleKey: activeThreadKey,
    };
    const shows = (shelf: SidebarOptionalShelf) => !hiddenShelves.includes(shelf);
    // The view options lead the chat lanes they arrange: Pinned when it shows, otherwise Active,
    // which always does. The Projects above them keep their own tools.
    const pinnedLeads = shows("pinned") && chatLanes.pinned.length > 0;
    const pinnedThreadKeys = chatLanes.pinned.map((chat) => chat.threadKey);
    return (
      <>
        {/* Each Project here is its Inbox, so the Projects follow the Inbox entry above them. */}
        {shows("projects") || !homeScopeShowsAll(homeScope) ? (
          <CodexSidebarSection
            heading={intl.formatMessage({
              id: "workbench.workbenchSessionSidebar.projects",
              defaultMessage: "Projects",
            })}
            collapsed={sidebarCollapsibleSections.projectInboxes}
            onToggle={toggleShelf("projectInboxes")}
            headingButtonRef={onProjectsHeadingChange}
            status={projectsHeadingStatus}
            actions={
              <SidebarProjectsSectionActions
                chatOrder={chatOrder}
                onChatOrderChange={onChatOrderChange}
                organize={lifecycle.organize}
                autoSettleDays={lifecycle.autoSettleDays}
                onAutoSettleDaysChange={lifecycle.onAutoSettleDaysChange}
                onAddProject={onAddProject}
                onChooseProjects={chooseProjects}
                chooseProjectsShortcutLabel={lifecycle.homeScopeShortcutLabel}
                soloMute={lifecycle.soloMute}
                onSoloMuteChange={lifecycle.onSoloMuteChange}
              />
            }
          >
            <StableWorktreeSidebarRows
              entries={pendingStableWorktrees}
              onOpen={onOpenStableWorktree}
            />
            <HomeScopeContext value={placeScopeControls}>
              {renderProjectGroupRows(placeProjectGroups, {
                reorderScope: "places",
                extraPages: sidebarListExtraPages.projectInboxes ?? 0,
                onExtraPagesChange: (extraPages) =>
                  onSidebarListExtraPagesChange("projectInboxes", extraPages),
                readsProjectWindow: true,
              })}
              {renderHiddenPlaces()}
            </HomeScopeContext>
          </CodexSidebarSection>
        ) : null}
        {pinnedThreadKeys.length > 0 ? (
          <SidebarChatLaneSection
            {...laneProps}
            shelf="pinned"
            hidden={!shows("pinned")}
            tool={laneViewMenu}
            renderThread={renderLaneThread}
            renderRows={(visibleThreadKeys) => (
              // Chats join and leave Pinned through their row actions; here they only reorder.
              <SidebarPinnedChatRows
                containerId="reorder-only:pinned-chats"
                getSessionId={getSidebarSessionId}
                getThreadId={getSidebarRealThreadId}
                visibleThreadKeys={visibleThreadKeys}
                itemsByKey={sidebarThreadItemsByKey}
                onPlaceSession={onPlaceSession}
                renderThread={renderLaneThread}
              />
            )}
            threadKeys={pinnedThreadKeys}
            collapsed={pinnedThreadsSectionCollapsed}
            onToggle={onTogglePinnedThreadsSectionCollapsed}
            attention={laneAttention(chatLanes.pinned)}
            extraPages={sidebarListExtraPages.pinned ?? 0}
            onExtraPagesChange={(extraPages) => onSidebarListExtraPagesChange("pinned", extraPages)}
          />
        ) : null}
        <SidebarChatLaneSection
          {...laneProps}
          shelf="active"
          renderThread={renderLaneThread}
          actions={
            settleableReadSessions.length > 0 ? (
              <SidebarSettleReadChatsButton
                count={settleableReadSessions.length}
                onSettle={() => lifecycle.onSettleSessions(settleableReadSessions)}
              />
            ) : undefined
          }
          tool={pinnedLeads ? undefined : laneViewMenu}
          threadKeys={chatLanes.active.map((chat) => chat.threadKey)}
          collapsed={sidebarCollapsibleSections.active}
          onToggle={toggleShelf("active")}
          attention={laneAttention(chatLanes.active)}
          source={{
            hasMore: openLane.collection.hasMore,
            loadMore: openLane.loadMore,
            loading: openLane.loadingMore,
            failed: openLane.loadMoreFailed,
          }}
          extraPages={sidebarListExtraPages.active ?? 0}
          onExtraPagesChange={(extraPages) => onSidebarListExtraPagesChange("active", extraPages)}
        />
        <SidebarChatLaneSection
          {...laneProps}
          shelf="working"
          hidden={!shows("working")}
          renderThread={renderLaneThread}
          threadKeys={chatLanes.working.map((chat) => chat.threadKey)}
          collapsed={sidebarCollapsibleSections.working}
          onToggle={toggleShelf("working")}
          extraPages={sidebarListExtraPages.working ?? 0}
          onExtraPagesChange={(extraPages) => onSidebarListExtraPagesChange("working", extraPages)}
        />
        <SidebarChatLaneSection
          {...laneProps}
          shelf="snoozed"
          hidden={!shows("snoozed")}
          renderThread={renderSnoozedThread}
          fold={snoozedLane.fold}
          threadKeys={chatLanes.snoozed.map((chat) => chat.threadKey)}
          collapsed={sidebarCollapsibleSections.snoozed}
          onToggle={toggleShelf("snoozed")}
          extraPages={sidebarListExtraPages.snoozed ?? 0}
          onExtraPagesChange={(extraPages) => onSidebarListExtraPagesChange("snoozed", extraPages)}
        />
        {renderSettledShelf(!shows("settled"))}
      </>
    );
  };

  const renderProjectGroups = () => (
    <>
      {renderPinnedSection()}
      <SidebarCustomSections
        listsPlace={homeScopeShowsAll(homeScope) ? undefined : listsTreePlace}
        holdsShownChat={(item) => {
          if (!shownChatOpen || activeThreadKey === null) return false;
          if (item.kind === "session") return item.session.id === activeSessionId;
          const group = projectGroupById.get(item.project.projectId);
          return group ? groupThreadKeys([group]).includes(activeThreadKey) : false;
        }}
        renderShownChat={() => renderShownChat(activeThreadKey === null ? [] : [activeThreadKey])}
        runtimeActivities={runtimeGroupActivity.sections}
        catalog={sectionCatalog}
        sessionsByProject={sectionSessionsByProject}
        renderProject={({ controller, item, itemIds, nextItemId, sectionId }) => {
          const group = projectGroupById.get(item.project.projectId);
          if (!group) return null;
          return renderProjectGroup(
            group,
            {
              containerId: sidebarSectionContainerId(sectionId),
              controller,
              itemId: item.placementId,
              itemIds,
              nextItemId,
              sortableId: item.placementId,
            },
            sectionId,
          );
        }}
        renderSession={(session) => {
          // A Section owns placement only. Chat presentation and behavior must stay on the
          // same shared row used by Projects, Pinned, and Chats.
          const threadKey = sectionThreadKey(session);
          return threadKey ? renderThreadRow(threadKey) : null;
        }}
        onSelectSession={onSelectSession}
        activeSessionId={activeSessionId}
        collapsedSections={sidebarCollapsibleSections}
        onSetCollapsed={onSetSidebarSectionCollapsed}
        listExtraPages={sidebarListExtraPages}
        onListExtraPagesChange={onSidebarListExtraPagesChange}
        getThreadKey={(sessionId) =>
          sidebarThreadKeyBySessionId.get(sessionId) ?? `section-session:${sessionId}`
        }
      />
      {listsProjectsSection ? (
        <CodexSidebarSection
          heading={intl.formatMessage({
            id: "workbench.workbenchSessionSidebar.projects",
            defaultMessage: "Projects",
          })}
          collapsed={projectsSectionCollapsed}
          collapsedContent={renderShownChat(groupThreadKeys(unpinnedProjectGroups))}
          onToggle={onToggleProjectsSectionCollapsed}
          headingButtonRef={onProjectsHeadingChange}
          status={projectsHeadingStatus}
          actions={
            <SidebarProjectsSectionActions
              chatOrder={chatOrder}
              onChatOrderChange={onChatOrderChange}
              organize={lifecycle.organize}
              autoSettleDays={lifecycle.autoSettleDays}
              onAutoSettleDaysChange={lifecycle.onAutoSettleDaysChange}
              projectGroupCollapseAction={projectGroupCollapseAction}
              onProjectGroupCollapseAction={runProjectGroupCollapseAction}
              onAddProject={onAddProject}
              onChooseProjects={chooseProjects}
              chooseProjectsShortcutLabel={lifecycle.homeScopeShortcutLabel}
              soloMute={lifecycle.soloMute}
              onSoloMuteChange={lifecycle.onSoloMuteChange}
            />
          }
        >
          <StableWorktreeSidebarRows
            entries={pendingStableWorktrees}
            onOpen={onOpenStableWorktree}
          />
          {renderProjectGroupRows(unpinnedProjectGroups, {
            reorderScope: "projects",
            extraPages: sidebarListExtraPages.projects ?? 0,
            onExtraPagesChange: (extraPages) =>
              onSidebarListExtraPagesChange("projects", extraPages),
            readsProjectWindow: true,
          })}
          {renderHiddenPlaces()}
        </CodexSidebarSection>
      ) : null}
      {listsTreePlace(null) ? (
        <SidebarThreadDropContainer
          containerId="chats"
          targetProjectKind="local"
          className="-mb-4 pb-4"
        >
          <CodexSidebarSection
            heading={intl.formatMessage({
              id: "workbench.workbenchSessionSidebar.chats",
              defaultMessage: "Chats",
            })}
            collapsed={chatsSectionCollapsed}
            collapsedContent={renderShownChat(projectlessThreadKeys)}
            onToggle={onToggleChatsSectionCollapsed}
            actions={
              <>
                <SidebarChatsSectionMenu />
                <CodexSidebarActionButton
                  label={intl.formatMessage({
                    id: "workbench.workbenchSessionSidebar.newProjectlessChat",
                    defaultMessage: "New projectless chat",
                  })}
                  data-app-action-sidebar-projectless-new-chat=""
                  onClick={() => void onStartNewChatInProject(null)}
                >
                  <NewChatIcon />
                </CodexSidebarActionButton>
              </>
            }
          >
            <SidebarThreadContainerRowsContent
              containerId="chats"
              threadKeys={projectlessThreadKeys}
              getSessionId={getSidebarSessionId}
              getThreadId={getSidebarRealThreadId}
              itemsByKey={sidebarThreadItemsByKey}
              extraPages={sidebarListExtraPages.chats ?? 0}
              onExtraPagesChange={(extraPages) =>
                onSidebarListExtraPagesChange("chats", extraPages)
              }
              forcedVisibleKey={activeThreadKey}
              suppressedKeys={sidebarArchivePendingKeys}
              collectionState={projectlessSessionCollection.state}
              hasMoreAtSource={projectlessSessionCollection.hasMore}
              onLoadMore={() => onLoadMoreTaskWindow(null)}
              onRetry={() => onRetryTaskWindow(null)}
              reorderable={sharedLanesReorderable}
              onPlaceSession={onPlaceSession}
              renderThread={renderThreadRow}
            />
          </CodexSidebarSection>
        </SidebarThreadDropContainer>
      ) : null}
      {renderSettledShelf()}
    </>
  );

  return arrangedByAttention ? renderChatLanes() : renderProjectGroups();
}

export interface ProjectSessionSidebarProps extends Omit<
  WorkbenchSidebarFrameProps,
  "children" | "testId"
> {
  activeProjectId: string | null;
  activeSessionId: string | null;
  activePendingClientThreadId?: string | null;
  contextMenuSessionId?: string | null;
  sessionCollectionsByProject: Readonly<Record<string, WorkbenchSessionCollection>>;
  projectlessSessionCollection: WorkbenchSessionCollection;
  sidebarThreadModel: CodexSidebarThreadSyncModel;
  pendingStableWorktrees: readonly StableWorktreeEntry[];
  expandedProjectIds: Set<string>;
  pinnedProjectsSectionCollapsed: boolean;
  projectsSectionCollapsed: boolean;
  chatsSectionCollapsed: boolean;
  sidebarCollapsibleSections: SidebarCollapsibleSectionsState;
  /** Show more steps each list keeps revealed, remembered by the Profile. */
  sidebarListExtraPages: SidebarListExtraPagesState;
  onSidebarListExtraPagesChange: (listId: SidebarListId, extraPages: number) => void;
  onLoadMoreTaskWindow: (projectId: string | null) => Promise<void>;
  onRetryTaskWindow: (projectId: string | null) => Promise<void>;
  onTogglePinnedProjectsSectionCollapsed: () => void;
  onToggleProjectsSectionCollapsed: () => void;
  onToggleChatsSectionCollapsed: () => void;
  onSetSidebarSectionCollapsed: (sectionId: SidebarDisclosureSectionId, collapsed: boolean) => void;
  onToggleProjectExpanded: (projectId: string) => void;
  onSelectProject: (projectId: string) => void;
  onSelectSession: (session: ProjectSessionDomain, focus?: WorkbenchFocusAttempt) => void;
  onSelectSidebarThread: (item: CodexSidebarThreadItem) => void | Promise<void>;
  onPreviewSidebarThread?: (item: CodexSidebarThreadItem) => void;
  onOpenSessionContextMenu?: (session: ProjectSession, event: ReactMouseEvent<HTMLElement>) => void;
  /** Takes the person to a chat with its earliest-linked live Page beside it. */
  onOpenSessionLinkedPage?: (session: ProjectSession, page: SessionLinkedPage) => void;
  /** Creates a new Page linked to this chat and opens it in the chat's right panel. */
  onCreateSessionPage?: (session: ProjectSession) => void;
  /** Loads Status options and commits Status updates for a linked Page from its hover card. */
  linkedPageStatus?: LinkedPageStatusPort;
  onSessionTitleDoubleClick?: (
    session: ProjectSession,
    event: ReactMouseEvent<HTMLElement>,
  ) => void;
  onPendingWorktreeTitleDoubleClick?: (
    item: CodexSidebarThreadItem,
    event: ReactMouseEvent<HTMLElement>,
  ) => void;
  onArchiveSidebarThread?: (
    item: CodexSidebarThreadItem,
    session?: ProjectSessionDomain,
  ) => void | Promise<void>;
  onArchiveThreadItem?: ArchiveThreadItem;
  onMarkThreadItemRead?: (item: CodexSidebarThreadItem) => Promise<void>;
  onThreadsChanged?: () => Promise<unknown> | void;
  onToggleSessionPinned?: (session: ProjectSession) => void | Promise<void>;
  onToggleSidebarThreadPinned?: (item: CodexSidebarThreadItem) => void | Promise<void>;
  onStartNewChatInProject: (projectId: string | null) => void | Promise<void>;
  onOpenStableWorktree: (pendingWorktreeId: string) => void;
  onCreateStableWorktree: (project: Project, projectName: string) => Promise<void>;
  onOpenCommandPalette: () => void;
  onOpenInbox: () => void;
  inboxActive: boolean;
  /** Messages waiting in the Library Inbox and in each Project's Inbox. */
  inboxCounts: InboxCounts;
  onAddProject: () => void;
  onUpdateProject: (projectId: string, updates: ProjectUpdateInput) => Promise<Project | null>;
  onArchiveProject: (projectId: string) => Promise<ProjectLifecycleMutationResult>;
  onReorderProjects: (input: ProjectOrderInput) => Promise<void>;
  onSetProjectPinned: (projectId: string, input: ProjectPinnedInput) => Promise<Project | null>;
  onSetPinnedProjectOrder: (input: ProjectPinnedOrderInput) => Promise<void>;
  chatOrder: SidebarChatOrder;
  onChatOrderChange: (chatOrder: SidebarChatOrder) => void;
  lifecycle: SidebarChatLifecycle;
  onPlaceSession: (sessionId: string, placement: ProjectSessionPlacement) => Promise<void>;
  onMoveSidebarThread: (drop: SidebarThreadDropRequest) => Promise<SidebarThreadDropCommit | null>;
  sidebarArchivePendingKeys: ReadonlySet<string>;
  hasMoreProjects: boolean;
  loadingMoreProjects: boolean;
  loadMoreProjectsFailed: boolean;
  onLoadMoreProjects?: () => Promise<void>;
}

export function ProjectSessionSidebar({
  floating = false,
  header,
  activeProjectId,
  activeSessionId: routeSessionId,
  activePendingClientThreadId: routePendingClientThreadId,
  contextMenuSessionId,
  sessionCollectionsByProject,
  projectlessSessionCollection,
  sidebarThreadModel,
  pendingStableWorktrees,
  expandedProjectIds,
  pinnedProjectsSectionCollapsed,
  projectsSectionCollapsed,
  chatsSectionCollapsed,
  sidebarCollapsibleSections,
  sidebarListExtraPages,
  onSidebarListExtraPagesChange,
  onLoadMoreTaskWindow,
  onRetryTaskWindow,
  width,
  animatedWidth,
  contentOpacity,
  resizeDisabled = false,
  getWindowZoom,
  onResizeWidth,
  onResizeActiveChange,
  onTogglePinnedProjectsSectionCollapsed,
  onToggleProjectsSectionCollapsed,
  onToggleChatsSectionCollapsed,
  onSetSidebarSectionCollapsed,
  onToggleProjectExpanded,
  onSelectProject,
  onSelectSession,
  onSelectSidebarThread,
  onPreviewSidebarThread,
  onOpenSessionContextMenu,
  onOpenSessionLinkedPage,
  onCreateSessionPage,
  linkedPageStatus,
  onSessionTitleDoubleClick,
  onPendingWorktreeTitleDoubleClick,
  onArchiveSidebarThread,
  onArchiveThreadItem,
  onMarkThreadItemRead,
  onThreadsChanged,
  onToggleSessionPinned,
  onToggleSidebarThreadPinned,
  onStartNewChatInProject,
  onOpenStableWorktree,
  onCreateStableWorktree,
  onOpenCommandPalette,
  onOpenInbox,
  inboxActive,
  inboxCounts,
  onAddProject,
  onUpdateProject,
  onArchiveProject,
  onReorderProjects,
  onSetProjectPinned,
  onSetPinnedProjectOrder,
  chatOrder,
  onChatOrderChange,
  lifecycle,
  onPlaceSession,
  onMoveSidebarThread,
  sidebarArchivePendingKeys,
  hasMoreProjects,
  loadingMoreProjects,
  loadMoreProjectsFailed,
  onLoadMoreProjects,
}: ProjectSessionSidebarProps) {
  const intl = useIntl();
  const chosenSessionId = useChoiceOutsideSession(routeSessionId);
  const activeSessionId = chosenSessionId ?? routeSessionId;
  const activePendingClientThreadId = chosenSessionId ? null : routePendingClientThreadId;
  const homeTitle = useHomeTitle();
  const queryClient = useQueryClient();
  const sectionCatalog = useSidebarSectionsCatalog();
  const knownSidebarSessions = useMemo(() => {
    const sessions = new Map<string, ProjectSessionDomain>();
    for (const items of sectionCatalog.itemsBySectionId.values()) {
      for (const item of items) {
        if (item.kind !== "session") continue;
        const session = projectSessionSummaryToDomain(item.session);
        sessions.set(session.id, session);
      }
    }
    for (const session of [
      ...Object.values(sessionCollectionsByProject).flatMap((collection) => collection.projections),
      ...projectlessSessionCollection.projections,
    ]) {
      if (!isCodexSidebarRootThread(session.thread)) continue;
      sessions.set(session.id, session);
    }
    return [...sessions.values()];
  }, [
    projectlessSessionCollection.projections,
    sectionCatalog.itemsBySectionId,
    sessionCollectionsByProject,
  ]);
  const moveLibraryRoot = useMoveLibraryRoot();
  const currentRow = activeSessionId ?? activePendingClientThreadId ?? activeProjectId;
  const { scrollAreaRef, showCurrent, followCurrent, ...sidebarScrollChrome } =
    useSidebarScrollChrome("home", currentRow);
  const handleProjectDrop = useCallback(
    (drop: SidebarProjectDropRequest) => {
      const sectionId = readSidebarSectionContainerId(drop.targetContainerId);
      if (sectionId) {
        const targetItems = sectionCatalog.itemsBySectionId.get(sectionId) ?? [];
        moveToSection(
          queryClient,
          { kind: "project", projectId: drop.projectId },
          sectionId,
          resolveSidebarSectionItemPlacement(targetItems, drop.beforeItemId),
        ).catch(reportProjectMoveFailure);
        return;
      }
      if (drop.targetContainerId === "pinned") {
        onSetProjectPinned(drop.projectId, { pinned: true }).catch(reportProjectPinFailure);
      }
    },
    [onSetProjectPinned, queryClient, sectionCatalog.itemsBySectionId],
  );
  const sidebarThreadIdByKey = useMemo(() => {
    const entries: Array<readonly [string, string]> = [];
    for (const [threadKey, item] of sidebarThreadModel.threadItemsByKey) {
      if (item.pendingWorktreeId) continue;
      entries.push([threadKey, item.threadId]);
    }
    for (const session of knownSidebarSessions) {
      if (!session.thread) continue;
      entries.push([`local:session:${session.id}`, session.thread.threadId]);
    }
    return new Map(entries);
  }, [knownSidebarSessions, sidebarThreadModel.threadItemsByKey]);
  const knownSidebarProjectIds = useMemo(
    () => new Set(sidebarThreadModel.projectGroups.map((group) => group.project.id)),
    [sidebarThreadModel.projectGroups],
  );
  const homeContainerIdByThreadId = useMemo(() => {
    const entries: Array<readonly [string, string]> = [];
    for (const item of sidebarThreadModel.threadItemsByKey.values()) {
      if (item.pendingWorktreeId) continue;
      const containerId = resolveCodexSidebarThreadHomeContainerId({
        kind: item.kind,
        pinned: item.pinned,
        projectId: item.projectId,
        projectless: item.projectless,
        knownProjectIds: knownSidebarProjectIds,
      });
      if (containerId) entries.push([item.threadId, containerId]);
    }
    for (const session of knownSidebarSessions) {
      if (!session.thread) continue;
      const containerId = resolveCodexSidebarThreadHomeContainerId({
        kind: "local",
        pinned: session.pinned,
        projectId: session.projectId,
        projectless: session.projectId === null,
        knownProjectIds: knownSidebarProjectIds,
      });
      if (containerId === null) continue;
      entries.push([session.thread.threadId, containerId]);
    }
    for (const section of sectionCatalog.sections) {
      const items = sectionCatalog.itemsBySectionId.get(section.sectionId) ?? [];
      const directSessionIds = new Set(
        items.flatMap((item) => (item.kind === "session" ? [item.session.id] : [])),
      );
      const directProjectIds = new Set(
        items.flatMap((item) => (item.kind === "project" ? [item.project.projectId] : [])),
      );
      for (const session of knownSidebarSessions) {
        if (!session.thread) continue;
        const isDirect = directSessionIds.has(session.id);
        const isInherited =
          session.projectId !== null &&
          directProjectIds.has(session.projectId) &&
          !sectionCatalog.directSessionIds.has(session.id);
        if (!isDirect && !isInherited) continue;
        entries.push([session.thread.threadId, sidebarSectionContainerId(section.sectionId)]);
      }
    }
    return new Map(entries);
  }, [
    knownSidebarProjectIds,
    knownSidebarSessions,
    sectionCatalog.directSessionIds,
    sectionCatalog.itemsBySectionId,
    sectionCatalog.sections,
    sidebarThreadModel.threadItemsByKey,
  ]);
  const getSidebarThreadIdByKey = useCallback(
    (threadKey: string) => sidebarThreadIdByKey.get(threadKey) ?? null,
    [sidebarThreadIdByKey],
  );
  const laneHold = useSidebarLaneHold();
  const homeScope = lifecycle.homeScope;
  const scopePlaces = useHomeScopePlaces({
    projects: sidebarThreadModel.projectGroups.map(({ project }) => project),
    inboxWaiting: inboxCounts.waiting.projects,
  });
  const inboxProjectId = homeScopeInboxProjectId(homeScope);
  const everyScopeMember = useMemo(
    () => scopePlaces.places.map((place) => place.member),
    [scopePlaces.places],
  );
  const newChatProjectId = resolveHomeNewChatProjectId(
    homeScope,
    activeProjectId,
    everyScopeMember,
  );
  const homeScopeControls = useMemo(
    () => ({
      scope: homeScope,
      everyMember: everyScopeMember,
      change: lifecycle.onHomeScopeChange,
      soloMute: lifecycle.soloMute,
    }),
    [everyScopeMember, homeScope, lifecycle.onHomeScopeChange, lifecycle.soloMute],
  );
  // The list of every place hangs under the Projects heading while the Projects list is shown.
  const [projectsHeading, setProjectsHeading] = useState<HTMLButtonElement | null>(null);
  // Attention view's tip speaks once two chats ask for their reader at once, never from a sidebar
  // that only floats over the window for a moment, and never over a tip above the Composer.
  const [chatsAskingReader, setChatsAskingReader] = useState(0);
  const tipTurn = useControlTipTurn();
  const attentionViewTip =
    !floating && tipTurn && chatsAskingReader >= ATTENTION_VIEW_TIP_CHATS
      ? lifecycle.attentionViewTip
      : null;

  return (
    <WorkbenchSidebarFrame
      floating={floating}
      header={header}
      width={width}
      animatedWidth={animatedWidth}
      contentOpacity={contentOpacity}
      resizeDisabled={resizeDisabled}
      getWindowZoom={getWindowZoom}
      onResizeWidth={onResizeWidth}
      onResizeActiveChange={onResizeActiveChange}
      testId="project-session-sidebar"
    >
      <div
        className="flex h-full min-h-0 flex-col overflow-hidden [--height-token-nav-row:30px] [--padding-row-cell-x:8px] [--padding-row-x:8px] [--radius-token-row:10px]"
        style={sidebarScrollChrome.scrollChromeStyle}
      >
        <HomeScopeContext value={homeScopeControls}>
          <nav
            className="sidebar-foreground-muted flex min-h-0 flex-1 flex-col"
            {...laneHold.holdHandlers}
            role="navigation"
            aria-label={intl.formatMessage({
              id: "workbench.workbenchSessionSidebar.home",
              defaultMessage: "Home",
            })}
          >
            <WorkbenchSidebarHeader
              title={homeTitle.title}
              titleMark={homeTitle.ownNodex ? <NodexHomeMark variant="title" /> : null}
              searchShortcutLabel={resolveCodexPageSearchShortcutLabel()}
              scrolledContentUnderHeader={sidebarScrollChrome.scrolledContentUnderHeader}
              onSearch={onOpenCommandPalette}
              tools={
                <>
                  <SidebarHomeScopeList
                    scope={homeScope}
                    soloMute={lifecycle.soloMute}
                    places={scopePlaces.places}
                    recent={lifecycle.recentHomeSolos}
                    anchor={projectsHeading}
                    open={lifecycle.homeScopePickerOpen}
                    onOpenChange={lifecycle.onHomeScopePickerOpenChange}
                    onScopeChange={lifecycle.onHomeScopeChange}
                    onRememberScope={lifecycle.onRememberHomeScope}
                  />
                  <SidebarAttentionViewToggle
                    organize={lifecycle.organize}
                    shortcutLabel={lifecycle.organizeShortcutLabel}
                    tip={attentionViewTip}
                    onOrganizeChange={lifecycle.onOrganizeChange}
                  />
                </>
              }
            >
              <SidebarInboxButton
                entry={
                  // The entry opens the narrowest Inbox holding every place in view.
                  inboxProjectId
                    ? {
                        active: activeSessionId === null && activeProjectId === inboxProjectId,
                        count: inboxCounts.projects[inboxProjectId] ?? 0,
                        waiting: inboxCounts.waiting.projects[inboxProjectId] === true,
                        shortcutLabel: resolveCodexInboxShortcutLabel(),
                        onOpen: () => onSelectProject(inboxProjectId),
                      }
                    : {
                        active: inboxActive,
                        count: inboxCounts.library,
                        waiting: inboxCounts.waiting.library,
                        shortcutLabel: resolveCodexInboxShortcutLabel(),
                        onOpen: onOpenInbox,
                      }
                }
              />
              <SidebarNewChatButton
                shortcutLabel={resolveCodexNewChatShortcutLabel()}
                onClick={() => void onStartNewChatInProject(newChatProjectId)}
              />
            </WorkbenchSidebarHeader>

            <div
              ref={scrollAreaRef}
              data-app-action-sidebar-scroll=""
              data-content-below={sidebarScrollChrome.hasContentBelow ? "true" : "false"}
              className={SIDEBAR_SCROLL_AREA_CLASS}
              onScroll={sidebarScrollChrome.onScroll}
            >
              <ChosenSessionInView current={currentRow} showCurrent={showCurrent} />
              <SidebarModSections
                collapsedSections={sidebarCollapsibleSections}
                onSetCollapsed={onSetSidebarSectionCollapsed}
              />
              <SidebarReorderDndProvider
                getThreadIdByThreadKey={getSidebarThreadIdByKey}
                homeContainerIdByThreadId={homeContainerIdByThreadId}
                onProjectError={reportSidebarProjectReorderError}
                onProjectDrop={handleProjectDrop}
                onThreadError={reportSidebarThreadReorderError}
                onThreadDrop={onMoveSidebarThread}
                onLibraryMove={({ resource, parent }) => moveLibraryRoot({ ...resource, parent })}
              >
                <SidebarThreadOrganizerSections
                  laneHolding={laneHold.holding}
                  onProjectsHeadingChange={setProjectsHeading}
                  laneViewMenu={
                    <SidebarLaneViewMenu
                      hiddenShelves={lifecycle.hiddenShelves}
                      onHiddenShelvesChange={lifecycle.onHiddenShelvesChange}
                      previewLines={lifecycle.previewLines}
                      onPreviewLinesChange={lifecycle.onPreviewLinesChange}
                    />
                  }
                  projectInboxes={{
                    counts: inboxCounts.projects,
                    waiting: inboxCounts.waiting.projects,
                  }}
                  activeProjectId={activeProjectId}
                  activeSessionId={activeSessionId}
                  activePendingClientThreadId={activePendingClientThreadId}
                  contextMenuSessionId={contextMenuSessionId}
                  sessionCollectionsByProject={sessionCollectionsByProject}
                  projectlessSessionCollection={projectlessSessionCollection}
                  expandedProjectIds={expandedProjectIds}
                  pinnedThreadsSectionCollapsed={pinnedProjectsSectionCollapsed}
                  projectsSectionCollapsed={projectsSectionCollapsed}
                  chatsSectionCollapsed={chatsSectionCollapsed}
                  sidebarCollapsibleSections={sidebarCollapsibleSections}
                  sidebarListExtraPages={sidebarListExtraPages}
                  onSidebarListExtraPagesChange={onSidebarListExtraPagesChange}
                  onLoadMoreTaskWindow={onLoadMoreTaskWindow}
                  onRetryTaskWindow={onRetryTaskWindow}
                  model={sidebarThreadModel}
                  onTogglePinnedThreadsSectionCollapsed={onTogglePinnedProjectsSectionCollapsed}
                  onToggleProjectsSectionCollapsed={onToggleProjectsSectionCollapsed}
                  onToggleChatsSectionCollapsed={onToggleChatsSectionCollapsed}
                  onSetSidebarSectionCollapsed={onSetSidebarSectionCollapsed}
                  onToggleProjectExpanded={onToggleProjectExpanded}
                  onSelectProject={onSelectProject}
                  onSelectSession={onSelectSession}
                  onSelectSidebarThread={onSelectSidebarThread}
                  onPreviewSidebarThread={onPreviewSidebarThread}
                  onOpenSessionContextMenu={onOpenSessionContextMenu}
                  onOpenSessionLinkedPage={onOpenSessionLinkedPage}
                  onCreateSessionPage={onCreateSessionPage}
                  linkedPageStatus={linkedPageStatus}
                  onSessionTitleDoubleClick={onSessionTitleDoubleClick}
                  onPendingWorktreeTitleDoubleClick={onPendingWorktreeTitleDoubleClick}
                  onArchiveSidebarThread={onArchiveSidebarThread}
                  onArchiveThreadItem={onArchiveThreadItem}
                  onMarkThreadItemRead={onMarkThreadItemRead}
                  onThreadsChanged={onThreadsChanged}
                  onToggleSessionPinned={onToggleSessionPinned}
                  onToggleSidebarThreadPinned={onToggleSidebarThreadPinned}
                  onStartNewChatInProject={onStartNewChatInProject}
                  pendingStableWorktrees={pendingStableWorktrees}
                  onOpenStableWorktree={onOpenStableWorktree}
                  onCreateStableWorktree={onCreateStableWorktree}
                  onAddProject={onAddProject}
                  onUpdateProject={onUpdateProject}
                  onArchiveProject={onArchiveProject}
                  onReorderProjects={onReorderProjects}
                  onSetProjectPinned={onSetProjectPinned}
                  onSetPinnedProjectOrder={onSetPinnedProjectOrder}
                  chatOrder={chatOrder}
                  onChatOrderChange={onChatOrderChange}
                  lifecycle={lifecycle}
                  onShownChatListChange={followCurrent}
                  onChatsAskingReaderChange={setChatsAskingReader}
                  onPlaceSession={onPlaceSession}
                  sidebarArchivePendingKeys={sidebarArchivePendingKeys}
                  hasMoreProjects={hasMoreProjects}
                  loadingMoreProjects={loadingMoreProjects}
                  loadMoreProjectsFailed={loadMoreProjectsFailed}
                  onLoadMoreProjects={onLoadMoreProjects}
                />
              </SidebarReorderDndProvider>
            </div>
          </nav>
        </HomeScopeContext>
      </div>
    </WorkbenchSidebarFrame>
  );
}
