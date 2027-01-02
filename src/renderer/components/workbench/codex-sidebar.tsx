import { presentSessionTitle } from "@/lib/session-title-presentation";
import { useOutgoingMessage } from "@/features/conversation-launch/use-outgoing-message";
import type { OutgoingMessagePhase } from "@/features/conversation-launch/outgoing-message-owner";
import { getIntl, useIntl, type IntlShape } from "@/lib/i18n";
import { localProjectSourceRoots } from "../../../shared/project-sources";
import { isHostedChat } from "@/lib/hosted-chat";
import { useExecutionHold } from "@/lib/execution-holds-runtime";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import { isEventWithinCurrentTarget, keepActivationKeys } from "@/lib/react-event-ownership";
import type {
  ComponentPropsWithoutRef,
  CSSProperties,
  KeyboardEvent,
  MouseEvent,
  PointerEvent,
  Ref,
  ReactElement,
  ReactNode,
  SyntheticEvent,
} from "react";
import {
  forwardRef,
  useEffect,
  useEffectEvent,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import { useSortable } from "@dnd-kit/sortable";
import { useCombinedRefs, type Transform } from "@dnd-kit/utilities";
import {
  BranchStatusIcon,
  CheckmarkIcon,
  ArchiveIcon,
  NoReturnIcon,
  SnoozeIcon,
  EditIcon,
  NewPageIcon,
  PageIcon,
  ProjectFolderIcon,
  ProjectFolderOpenIcon,
  ProjectActionsIcon,
  RemoteStatusIcon,
  SessionPinFilledIcon,
  SessionPinIcon,
  ChevronDownIcon,
  ChatIcon,
  UndoIcon,
  VisibilityIcon,
  WaitsForIcon,
  WorktreeStatusIcon,
} from "@/components/shared/icons";
import { SemanticSelectPropertyEditor } from "@/components/database/semantic-property-editors";
import type { DataSourcePropertyOptionRegistryState } from "@/components/database/data-source-property-editor-binding";
import {
  NodexDropdownFlyoutSubmenuItem,
  NodexDropdownItem,
  NodexDropdownMenu,
  NodexDropdownSeparator,
} from "@/components/ui/dropdown";
import { NativeMenuIcon } from "@/components/shared/icons/native-menu-icon";
import { getFileManagerRevealMessage } from "../../../shared/file-link-openers";
import {
  hoverCardTakeoverFrom,
  NodexHoverCard,
  type NodexHoverCardTakeover,
} from "@/components/ui/hover-card";
import { useNodexFloatingLayerHold } from "@/components/ui/floating-layer";
import { NodexTooltip } from "@/components/ui/tooltip";
import { NODEX_BUTTON_COLOR_CLASS } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { getGitWorkerClient } from "@/lib/api";
import { openFileLink } from "@/lib/file-system-operations";
import { resolveCodexSidebarDisclosureTransition } from "@/lib/codex-panel-motion";
import { useResolvedReducedMotion } from "@/lib/use-reduced-motion";
import { formatElapsedSince, getNextElapsedTimeUpdateDelay } from "@/lib/elapsed-time";
import { CODEX_SIDEBAR_PAGER_BUTTON_CLASS } from "@/lib/codex-sidebar-pagination";
import {
  isCodexSidebarRemoteLocation,
  isCodexSidebarWorktreeLocation,
  resolveCodexSidebarWorktreeLabel,
} from "@/lib/codex-sidebar-run-location";
import { appScope, useScopeHandle } from "@/lib/maitai";
import { openModal } from "@/lib/modal-registry";
import { serializeSortableTranslation } from "@/lib/sortable-transform";
import { projectCatalogStoreFor } from "@/lib/project-catalog";
import {
  gitRepositoryIdentityQueryOptions,
  localPathPresentationContextQueryOptions,
} from "@/lib/query-options";
import type {
  CodexSidebarThreadItem,
  Project,
  ProjectActivitySummary,
  ProjectLifecycleMutationResult,
  ProjectPinnedInput,
  ProjectUpdateInput,
} from "@/lib/types";
import { useProjectAppearanceMutation } from "@/lib/use-project-appearance-mutation";
import { useRuntimeSessionLiveState } from "@/lib/use-session-execution";
import { ReadbackText } from "@/features/readback/readback-text";
import { TurnStepsGlance } from "@/features/local-conversation/view/shared/turn-steps";
import { useChatSteps } from "@/features/local-conversation/view/use-turn-steps";
import { useChatReplyPreview } from "@/lib/chat-reply-previews";
import { resolveSidebarChatPreview } from "@/lib/sidebar-chat-lifecycle";
import { chatWaitPhrase, chatWaitWakesBy, usageLimitWaitPhrase } from "@/lib/chat-wait";
import {
  firstMessageAwaitsRun,
  projectSidebarThreadRowLiveView,
  type SidebarThreadRowLiveView,
  type SidebarThreadRowRuntimeFacts,
} from "@/lib/sidebar-thread-row-live-view";
import {
  activeRunReadback,
  runtimeSessionLiveIndicator,
  sessionLiveIndicatorLabel,
  sideChatWorkingLabel,
  type SessionLiveIndicator,
} from "@/lib/session-execution";
import {
  useSessionLinkedPage,
  useSessionLinkedPageResolved,
  type SessionLinkedPage,
  type SessionLinkedPageStore,
} from "@/lib/session-linked-page";
import type { LinkedPageStatusPort } from "@/lib/linked-page-status-runtime";
import type { DatabasePropertyOption } from "../../../shared/database-kernel";
import { StatusIcon } from "@/lib/status-presentation";
import { InlineCustomSnooze, SnoozeMenu, SnoozeStrip } from "@/components/shared/snooze-menu";
import type { PageTurnPhrase } from "@/lib/page-turn-phrase";
import { PAGE_TURN_TONE_CLASS_NAME } from "./page-turn-chip";
import type { SidebarCardRelay } from "./sidebar-card-relay";
import { SidebarStatusIndicator, SidebarTrailingCount } from "./sidebar-status-indicator";
import {
  HomeScopeMixBadge,
  HomeScopeMixControls,
  PROJECTLESS_PLACE,
  SHOW_PLACE_IN_HOME,
  useHomeScopeControls,
  useHomeScopeMixState,
} from "./sidebar-home-scope";
import { homeScopeIncludes, showInHomeScope } from "../../../shared/home-scope";
import { applyHomeScopeMenuAction, buildHomeScopeMenuItems } from "@/lib/home-scope-view";
import { ChatWaitingIcon } from "@/components/shared/chat-waiting-icon";
import {
  resolveSidebarGroupStatus,
  resolveSidebarRowGlyph,
  SIDEBAR_GROUP_STATUS_LABELS,
  type SidebarGroupStatus,
} from "@/lib/sidebar-status";
import { describeChatSnoozeAbsolute, type SnoozeEnd } from "@/lib/chat-snooze";
import type { ChatSnooze } from "../../../shared/chat-snooze";
import { useSessionComposerDraftExcerpt } from "@/features/local-conversation/view/composer/composer-draft-state";
import { cn } from "@/lib/utils";
import {
  createSection,
  moveToSection,
  reportProjectMoveFailure,
  reportProjectPinFailure,
} from "@/lib/workspace-section-actions";
import {
  SIDEBAR_PROJECT_NEW_CHAT_BUTTON_CLASS,
  SidebarProjectNewChatButton,
  SidebarProjectRowActionButton,
} from "./sidebar-new-chat-controls";
import {
  getSidebarGroupDndId,
  type SidebarGroupDndController,
  type SidebarGroupDndPayload,
  useSidebarProjectDndState,
} from "./sidebar-project-group-dnd";
import { useSidebarThreadProjectDropTargets } from "./sidebar-thread-reorder";
import { StableWorktreeCreateDialog } from "./stable-worktree-create-dialog";
import { suggestStableWorktreeProjectName } from "./stable-worktree-production";
import {
  ProjectArchiveChatsDialog,
  runProjectThreadBatches,
  type ArchiveThreadItem,
} from "./project-archive-chats-dialog";
import { ProjectEditDialog } from "./project-edit-dialog";
import { ProjectHoverCard } from "./project-hover-card";
import {
  mergeRuntimeProjectActivity,
  type SidebarRuntimeGroupActivity,
} from "@/lib/sidebar-runtime-group-activity";
import {
  useSideChatWorking,
  type AgentRuntimeActivityStore,
} from "@/lib/agent-runtime-session-activity";
import { ProjectMarker } from "./project-marker";
import { ProjectRemoveDialog } from "./project-remove-dialog";
import {
  PROJECT_CONTEXT_MENU_ACTION_IDS,
  buildProjectContextMenuItems,
  projectMoveToSectionActionId,
  readProjectMoveToSectionActionId,
} from "./project-context-menu-model";
import { canShowNativeContextMenu, showNativeContextMenu } from "@/lib/native-context-menu";
import type {
  NativeContextMenuItem,
  NativeContextMenuOptions,
} from "../../../shared/native-context-menu";
import type { SidebarSectionsCatalog } from "./sidebar-custom-sections";
import { SidebarSectionNameDialog } from "./sidebar-section-name-dialog";
import { WORKBENCH_SIDEBAR_ROW_FOCUS_CLASS } from "./workbench-sidebar-frame";

type SidebarRowActionEvent =
  | MouseEvent<HTMLElement>
  | PointerEvent<HTMLElement>
  | KeyboardEvent<HTMLElement>;

export const CODEX_SIDEBAR_GROUP_ROW_CLASS = `group/folder-row group relative flex h-(--height-token-nav-row) cursor-interaction items-center justify-between overflow-x-hidden rounded-lg text-sm text-token-foreground hover:bg-token-list-hover-background ${WORKBENCH_SIDEBAR_ROW_FOCUS_CLASS}`;
export const CODEX_SIDEBAR_DISCLOSURE_CHEVRON_CLASS =
  "icon-2xs shrink-0 opacity-0 transition-transform";
export const CODEX_SIDEBAR_SECTION_ACTIONS_CLASS =
  "flex items-center gap-1 pointer-events-none opacity-0 group-focus-within/projects-section-header:pointer-events-auto group-focus-within/projects-section-header:opacity-100 group-hover/projects-section-header:pointer-events-auto group-hover/projects-section-header:opacity-100 has-[[aria-expanded=true]]:pointer-events-auto has-[[aria-expanded=true]]:opacity-100";
export const CODEX_SIDEBAR_SECTION_ACTION_BUTTON_CLASS =
  "border-token-border no-drag cursor-interaction flex items-center gap-1 border whitespace-nowrap select-none focus:outline-none disabled:cursor-not-allowed disabled:opacity-40 rounded-full electron:rounded-md enabled:hover:bg-token-list-hover-background aria-expanded:bg-token-list-hover-background border-transparent electron:p-1 flex items-center justify-center p-0.5 h-6 w-6 rounded-md !p-1 text-(--color-text-secondary-ghost) hover:text-(--color-text-secondary-ghost-hover)";
export const CODEX_SIDEBAR_GROUP_ACTION_BUTTON_CLASS = SIDEBAR_PROJECT_NEW_CHAT_BUTTON_CLASS;
export const CODEX_SIDEBAR_THREAD_ROW_CLASS = `group relative h-(--height-token-nav-row) cursor-interaction rounded-lg py-row-y text-sm hover:bg-token-list-hover-background ${WORKBENCH_SIDEBAR_ROW_FOCUS_CLASS}`;
export const CODEX_SIDEBAR_THREAD_ACTION_RAIL_CLASS =
  "pointer-events-none absolute right-0 top-0 z-10 mr-0.5 flex h-full w-(--sidebar-row-actions-width,52px) items-center justify-end gap-2 pr-0.5 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 [&:has(:focus-visible)]:opacity-100";
const CODEX_SIDEBAR_THREAD_ACTION_BUTTON_CLASS =
  "no-drag pointer-events-auto flex size-5 shrink-0 cursor-interaction items-center justify-center rounded-md leading-none text-token-foreground/70 enabled:hover:text-token-foreground focus-visible:text-token-foreground disabled:cursor-not-allowed disabled:opacity-40 [&>svg]:!h-4 [&>svg]:!w-4";
export const CODEX_SIDEBAR_ROW_LABEL_CLASS =
  "flex min-w-0 flex-1 cursor-interaction items-center whitespace-nowrap rounded-md py-1 pl-1 pr-0 text-left text-base text-token-foreground";
/** The card's content caps its own width: wider only for a snooze line with every option in use. */
const THREAD_HOVER_CARD_SURFACE_STYLE = { maxWidth: "none" };

const THREAD_HOVER_CARD_PROJECT_FALLBACK = {
  id: "workbench.codexSidebar.hoverCardChat",
  defaultMessage: "Chat",
};

export const CodexSidebarTreeRow = forwardRef<
  HTMLDivElement,
  ComponentPropsWithoutRef<"div"> & {
    readonly active?: boolean;
    readonly depth?: number;
  }
>(function CodexSidebarTreeRow({ active = false, depth, className, style, ...props }, ref) {
  return (
    <div
      {...props}
      ref={ref}
      data-active={active ? "true" : undefined}
      className={cn(
        CODEX_SIDEBAR_GROUP_ROW_CLASS,
        active && "bg-token-list-hover-background text-token-text-primary",
        className,
      )}
      style={
        depth === undefined
          ? style
          : {
              ...style,
              paddingInlineStart: `${Math.max(0, depth - 1) * 14}px`,
            }
      }
    />
  );
});

export function CodexSidebarRowLayout({
  leadingRef,
  leadingSlot,
  leadingSlotData,
  leadingSlotProps,
  actions,
  children,
}: {
  readonly leadingRef?: Ref<HTMLSpanElement>;
  readonly leadingSlot: ReactNode;
  readonly leadingSlotData?: Readonly<Record<string, string>>;
  readonly leadingSlotProps?: ComponentPropsWithoutRef<"span">;
  readonly actions?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <>
      <div className="flex min-w-0 flex-1 items-center">
        <span
          {...leadingSlotProps}
          {...leadingSlotData}
          ref={leadingRef}
          className={cn(
            "relative ml-1 flex h-6 w-6 shrink-0 items-center justify-center",
            leadingSlotProps?.className,
          )}
        >
          {leadingSlot}
        </span>
        {children}
      </div>
      {actions ? <div className="flex gap-1">{actions}</div> : null}
    </>
  );
}

export const CodexSidebarPagerButton = forwardRef<
  HTMLButtonElement,
  ComponentPropsWithoutRef<"button">
>(function CodexSidebarPagerButton({ className, type = "button", ...props }, ref) {
  return (
    <button
      {...props}
      ref={ref}
      type={type}
      className={cn(CODEX_SIDEBAR_PAGER_BUTTON_CLASS, className)}
    />
  );
});

const NOOP_SIDEBAR_GROUP_DND_CONTROLLER: SidebarGroupDndController = {
  handleDragEnd: () => undefined,
};

export function getCodexSidebarSortableStyle(
  transform: Transform | null,
  transition: string | undefined,
): CSSProperties {
  return {
    transform: serializeSortableTranslation(transform),
    transition,
  };
}

export function stopCodexSidebarRowActionPropagation(event: SidebarRowActionEvent) {
  event.stopPropagation();
}

/**
 * Keeps a row's actions to themselves. React passes the events of a portaled menu or dialog up
 * the component tree rather than the page, so without this boundary a choice in a row's menu would
 * also open, drag or rename the row behind it. Other keys still reach the app's shortcuts.
 */
const CODEX_SIDEBAR_ROW_ACTIONS_BOUNDARY = {
  onPointerDown: stopCodexSidebarRowActionPropagation,
  onMouseDown: stopCodexSidebarRowActionPropagation,
  onClick: stopCodexSidebarRowActionPropagation,
  onDoubleClick: stopCodexSidebarRowActionPropagation,
  onKeyDown: keepActivationKeys,
};

function clearCodexSidebarTextSelection(): void {
  document.getSelection()?.removeAllRanges();
}

function isMacPlatform() {
  return typeof navigator !== "undefined" && navigator.platform.toUpperCase().includes("MAC");
}

function normalizePrimaryWorkspaceRoot(project: Project) {
  return project.primaryWorkspaceRoot?.trim() || "";
}

function normalizeProjectSources(project: Project): string[] {
  return localProjectSourceRoots(project.sources).filter((root) => root.trim().length > 0);
}

/** Rows on their way out stop counting at once, so a chat in both bodies still has one row. */
function CodexSidebarDisclosureBody({
  className,
  children,
}: {
  className: string;
  children: ReactNode;
}) {
  const present = useIsPresent();
  return (
    <div className={className} inert={!present}>
      {children}
    </div>
  );
}

/**
 * The rows under a heading or a Project, folding and unfolding in place. What a folded list still
 * shows unfolds while the rest folds away, so the change never jumps.
 */
function CodexSidebarDisclosure({
  expanded,
  foldedContent,
  contentClassName,
  children,
  ...bodyProps
}: {
  expanded: boolean;
  foldedContent?: ReactNode;
  contentClassName: string;
  children: ReactNode;
  "data-app-action-sidebar-section-body-motion"?: "";
  "data-app-action-sidebar-project-list-motion"?: "";
}) {
  const disclosureTransition = resolveCodexSidebarDisclosureTransition(useResolvedReducedMotion());
  const content = expanded ? children : foldedContent;
  return (
    <AnimatePresence initial={false}>
      {content ? (
        <motion.div
          key={expanded ? "rows" : "folded"}
          initial={{ height: 0, opacity: 0 }}
          animate={{
            height: "auto",
            opacity: 1,
            transitionEnd: {
              overflow: "visible",
            },
          }}
          exit={{ height: 0, opacity: 0, overflow: "hidden" }}
          transition={disclosureTransition}
          className="overflow-hidden"
          {...bodyProps}
        >
          <CodexSidebarDisclosureBody className={contentClassName}>
            {content}
          </CodexSidebarDisclosureBody>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

export function CodexSidebarSection({
  heading,
  collapsed,
  collapsedContent,
  onToggle,
  onMove,
  status,
  headingButtonRef,
  headingButtonProps,
  actions,
  tool,
  children,
}: {
  heading: string;
  collapsed: boolean;
  /** The row a collapsed section still shows: the chat on screen, when it is in there. */
  collapsedContent?: ReactNode;
  /** Left out where the heading only names its rows, with nothing to unfold. */
  onToggle?: () => void;
  onMove?: (direction: -1 | 1) => void;
  /** Shown only while collapsed. */
  status?: ReactNode;
  headingButtonRef?: Ref<HTMLButtonElement>;
  headingButtonProps?: ComponentPropsWithoutRef<"button">;
  /** Shown while the pointer is over the heading. */
  actions?: ReactNode;
  /** Always shown after the actions, for a control the heading keeps in reach. */
  tool?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      className="px-row-x"
      data-app-action-sidebar-section=""
      data-app-action-sidebar-section-collapsed={String(collapsed)}
      data-app-action-sidebar-section-heading={heading}
    >
      <div className="flex flex-col">
        <div className="flex items-center justify-between gap-2 pr-0.5 pl-2">
          <div className="min-w-0 flex-1 text-base font-medium text-tertiary">
            <div className="group/projects-section-header flex items-center justify-between gap-2">
              <div className="flex min-w-0 flex-1">
                {onToggle ? (
                  <button
                    {...headingButtonProps}
                    ref={headingButtonRef}
                    type="button"
                    data-app-action-sidebar-section-toggle=""
                    className="group/section-toggle flex min-w-0 flex-1 cursor-interaction items-center gap-1 rounded-md py-0.5 pr-1 text-left focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-ring"
                    aria-expanded={!collapsed}
                    onClick={(event) => {
                      headingButtonProps?.onClick?.(event);
                      if (!event.defaultPrevented) onToggle();
                    }}
                    onKeyDown={(event) => {
                      headingButtonProps?.onKeyDown?.(event);
                      if (event.defaultPrevented) return;
                      if (!event.altKey || !onMove) return;
                      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
                      event.preventDefault();
                      onMove(event.key === "ArrowUp" ? -1 : 1);
                    }}
                  >
                    <span className="min-w-0 truncate-fade">{heading}</span>
                    <ChevronDownIcon
                      className={cn(
                        CODEX_SIDEBAR_DISCLOSURE_CHEVRON_CLASS,
                        "group-hover/section-toggle:opacity-100 group-focus-visible/section-toggle:opacity-100",
                        collapsed && "-rotate-90",
                      )}
                    />
                  </button>
                ) : (
                  <span className="min-w-0 flex-1 truncate-fade py-0.5 pr-1">{heading}</span>
                )}
              </div>
              {actions ? (
                <div className={CODEX_SIDEBAR_SECTION_ACTIONS_CLASS}>{actions}</div>
              ) : null}
              {tool ? <div className="flex shrink-0 items-center">{tool}</div> : null}
              {/* A collapsed Section summarizes its chats at the header's end. */}
              {collapsed && status ? (
                <div className="me-0.5 shrink-0 empty:hidden">{status}</div>
              ) : null}
            </div>
          </div>
        </div>
        <CodexSidebarDisclosure
          expanded={!collapsed}
          foldedContent={
            collapsedContent ? (
              <div role="list" aria-label={heading}>
                {collapsedContent}
              </div>
            ) : null
          }
          contentClassName="flex flex-col gap-px pt-1"
          data-app-action-sidebar-section-body-motion=""
        >
          {children}
        </CodexSidebarDisclosure>
      </div>
    </div>
  );
}

const PROJECT_NOT_FOUND = {
  id: "workbench.codexSidebar.projectNotFound",
  defaultMessage: "Project {id} not found",
};
const EMPTY_SIDEBAR_THREAD_ITEMS: readonly CodexSidebarThreadItem[] = [];
const EMPTY_WORKSPACE_ROOT_OPTIONS: readonly string[] = [];
const EMPTY_WORKSPACE_ROOT_LABELS: Readonly<Record<string, string | undefined>> = {};

export interface CodexProjectActionsMenuHandle {
  openNativeMenu: (options?: NativeContextMenuOptions) => Promise<boolean>;
}

interface CodexProjectActionsMenuProps {
  project: Project;
  threadItems?: readonly CodexSidebarThreadItem[];
  onUpdateProject: (projectId: string, updates: ProjectUpdateInput) => Promise<Project | null>;
  onArchiveProject: (projectId: string) => Promise<ProjectLifecycleMutationResult>;
  onSetProjectPinned?: (projectId: string, input: ProjectPinnedInput) => Promise<Project | null>;
  onCreateStableWorktree?: (project: Project, projectName: string) => Promise<void>;
  canCreateStableWorktree?: boolean;
  stableWorktreeWorkspaceRootOptions?: readonly string[];
  stableWorktreeWorkspaceRootLabels?: Readonly<Record<string, string | undefined>>;
  onArchiveThreadItem?: ArchiveThreadItem;
  onMarkThreadItemRead?: (item: CodexSidebarThreadItem) => Promise<void>;
  onThreadsChanged?: () => Promise<unknown> | void;
  onOpenChange?: (open: boolean) => void;
  sectionCatalog?: SidebarSectionsCatalog;
  currentSectionId?: string | null;
  /** Starts a chat here from the menu, for a row whose hover offers something else. */
  onStartNewChat?: () => void;
}

export const CodexProjectActionsMenu = forwardRef<
  CodexProjectActionsMenuHandle,
  CodexProjectActionsMenuProps
>(function CodexProjectActionsMenu(
  {
    project,
    threadItems = EMPTY_SIDEBAR_THREAD_ITEMS,
    onUpdateProject,
    onArchiveProject,
    onSetProjectPinned,
    onCreateStableWorktree,
    canCreateStableWorktree = false,
    stableWorktreeWorkspaceRootOptions = EMPTY_WORKSPACE_ROOT_OPTIONS,
    stableWorktreeWorkspaceRootLabels = EMPTY_WORKSPACE_ROOT_LABELS,
    onArchiveThreadItem,
    onMarkThreadItemRead,
    onThreadsChanged,
    onOpenChange,
    sectionCatalog,
    currentSectionId = null,
    onStartNewChat,
  }: CodexProjectActionsMenuProps,
  ref,
) {
  const intl = useIntl();
  const appHandle = useScopeHandle(appScope);
  const queryClient = useQueryClient();
  const projectCatalog = projectCatalogStoreFor(queryClient);
  const [open, setOpen] = useState(false);
  const [archiveChatsOpen, setArchiveChatsOpen] = useState(false);
  const [createStableWorktreeOpen, setCreateStableWorktreeOpen] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);
  const pendingMenuAction = useRef<string | null>(null);
  const nativeMenuOpenRef = useRef(false);
  const primaryWorkspaceRoot = normalizePrimaryWorkspaceRoot(project);
  const sourceRoots = normalizeProjectSources(project);
  const initialStableWorktreeProjectName = suggestStableWorktreeProjectName({
    base: project.name,
    workspaceRootOptions: stableWorktreeWorkspaceRootOptions,
    workspaceRootLabels: stableWorktreeWorkspaceRootLabels,
  });
  const archiveableItems = threadItems.filter(
    (item) => !item.archived && !item.disabled && item.kind !== "pending-worktree",
  );
  const unreadItems = threadItems.filter((item) => item.unread && !item.archived);
  useNodexFloatingLayerHold(open);
  const setMenuOpen = (nextOpen: boolean) => {
    setOpen(nextOpen);
    onOpenChange?.(nextOpen);
  };

  const openProjectFolder = async () => {
    if (!primaryWorkspaceRoot) return;
    await openFileLink({ path: primaryWorkspaceRoot }, "fileManager");
  };

  const markAllThreadsRead = async () => {
    if (!onMarkThreadItemRead) return;
    await runProjectThreadBatches(unreadItems, async (item) => {
      try {
        await onMarkThreadItemRead(item);
      } catch {
        // Leave the item unread; the next refresh reflects the actual state.
      }
    });
    await onThreadsChanged?.();
  };

  const openProjectEditor = async () => {
    const editableProject = await projectCatalog.waitForProjectUpdates(project);
    let expectedBindingRevision = editableProject.bindingRevision;
    openModal(appHandle, ProjectEditDialog, {
      project: editableProject,
      onSubmit: async ({ appearance, name, sources }) => {
        const updated = await onUpdateProject(editableProject.id, {
          expectedBindingRevision,
          appearance,
          name: name.trim() || editableProject.name,
          sources,
        });
        if (!updated)
          throw new Error(getIntl().formatMessage(PROJECT_NOT_FOUND, { id: editableProject.id }));
        expectedBindingRevision = updated.bindingRevision;
      },
      onArchiveProject,
    });
  };

  const moveProjectToSection = (sectionId: string | null) => {
    moveToSection(queryClient, { kind: "project", projectId: project.id }, sectionId).catch(
      reportProjectMoveFailure,
    );
  };

  const sectionItems: NativeContextMenuItem[] | undefined = sectionCatalog
    ? [
        ...(project.pinned || currentSectionId
          ? [
              {
                id: PROJECT_CONTEXT_MENU_ACTION_IDS.moveToProjects,
                label: intl.formatMessage({
                  id: "workbench.sidebarCustomSections.projects",
                  defaultMessage: "Projects",
                }),
                iconKey: "project" as const,
              },
            ]
          : []),
        ...sectionCatalog.sections
          .filter((section) => currentSectionId !== section.sectionId || project.pinned)
          .map((section) => ({
            id: projectMoveToSectionActionId(section.sectionId),
            label:
              section.name ??
              intl.formatMessage({
                id: "workbench.codexSidebar.untitledSection",
                defaultMessage: "Untitled section",
              }),
            iconKey: "section" as const,
          })),
      ]
    : undefined;
  if (sectionItems && sectionItems.length > 0) sectionItems.push({ type: "separator" });
  sectionItems?.push({
    id: PROJECT_CONTEXT_MENU_ACTION_IDS.newSection,
    label: intl.formatMessage({
      id: "workbench.codexSidebar.newSection",
      defaultMessage: "New section",
    }),
    iconKey: "newTab",
  });

  const executionHold = useExecutionHold({ kind: "project", project_id: project.id });
  const homeScope = useHomeScopeControls();
  const handleMenuAction = async (actionId: string) => {
    const nextScope = homeScope
      ? applyHomeScopeMenuAction(homeScope.scope, project.id, actionId, homeScope.everyMember)
      : null;
    if (nextScope) {
      homeScope?.change(nextScope);
      return;
    }
    if (actionId === PROJECT_CONTEXT_MENU_ACTION_IDS.newChat) {
      onStartNewChat?.();
      return;
    }
    if (actionId === PROJECT_CONTEXT_MENU_ACTION_IDS.togglePause) {
      await executionHold.setPaused(!executionHold.paused);
      return;
    }
    if (actionId === PROJECT_CONTEXT_MENU_ACTION_IDS.moveToProjects) {
      moveProjectToSection(null);
      return;
    }
    const targetSectionId = readProjectMoveToSectionActionId(actionId);
    if (targetSectionId) {
      moveProjectToSection(targetSectionId);
      return;
    }
    if (actionId === PROJECT_CONTEXT_MENU_ACTION_IDS.newSection) {
      openModal(appHandle, SidebarSectionNameDialog, {
        title: intl.formatMessage({
          id: "workbench.codexSidebar.newSection",
          defaultMessage: "New section",
        }),
        description: intl.formatMessage({
          id: "workbench.codexSidebar.newSectionDescription",
          defaultMessage: "Create a section and move this project into it.",
        }),
        allowEmpty: true,
        onSave: (name) =>
          createSection(queryClient, {
            name,
            initialItem: { kind: "project", projectId: project.id },
          }),
      });
      return;
    }
    if (actionId === PROJECT_CONTEXT_MENU_ACTION_IDS.togglePin) {
      onSetProjectPinned?.(project.id, { pinned: !project.pinned }).catch(reportProjectPinFailure);
      return;
    }
    if (actionId === PROJECT_CONTEXT_MENU_ACTION_IDS.edit) {
      await openProjectEditor();
      return;
    }
    if (actionId === PROJECT_CONTEXT_MENU_ACTION_IDS.reveal) {
      await openProjectFolder();
      return;
    }
    if (actionId === PROJECT_CONTEXT_MENU_ACTION_IDS.createStableWorktree) {
      setCreateStableWorktreeOpen(true);
      return;
    }
    if (actionId === PROJECT_CONTEXT_MENU_ACTION_IDS.markAllRead) {
      await markAllThreadsRead();
      return;
    }
    if (actionId === PROJECT_CONTEXT_MENU_ACTION_IDS.archiveChats) {
      setArchiveChatsOpen(true);
      return;
    }
    if (actionId === PROJECT_CONTEXT_MENU_ACTION_IDS.remove) setRemoveOpen(true);
  };

  const items = buildProjectContextMenuItems({
    newChatLabel: onStartNewChat
      ? intl.formatMessage(
          {
            id: "workbench.codexSidebar.startChatInProject",
            defaultMessage: "Start new chat in {project}",
          },
          { project: project.name },
        )
      : undefined,
    scopeItems: homeScope
      ? buildHomeScopeMenuItems(homeScope.scope, project.id, "place", homeScope.everyMember)
      : [],
    paused: executionHold.paused,
    pinned: project.pinned,
    showPinAction: Boolean(onSetProjectPinned),
    sectionItems,
    revealLabel:
      primaryWorkspaceRoot && sourceRoots.length === 1
        ? intl.formatMessage(getFileManagerRevealMessage(navigator.platform))
        : undefined,
    canCreateStableWorktree: Boolean(
      primaryWorkspaceRoot && onCreateStableWorktree && canCreateStableWorktree,
    ),
    canMarkAllRead: Boolean(onMarkThreadItemRead && unreadItems.length > 0),
    canArchiveChats: Boolean(onArchiveThreadItem && archiveableItems.length > 0),
  });

  const openNativeMenu = async (options?: NativeContextMenuOptions): Promise<boolean> => {
    if (!canShowNativeContextMenu()) return false;
    if (nativeMenuOpenRef.current) return true;

    nativeMenuOpenRef.current = true;
    setMenuOpen(true);
    return runWithCleanup<boolean>(
      async () => {
        const actionId = await showNativeContextMenu(items, options);
        if (actionId) await handleMenuAction(actionId);
        return true;
      },
      {
        onError: (error) => {
          toast.danger(
            getIntl().formatMessage({
              id: "workbench.codexSidebar.nativeMenuUnavailable",
              defaultMessage: "Native context menu is unavailable",
            }),
            {
              description: error instanceof Error ? error.message : undefined,
            },
          );
          return false;
        },
        cleanup: () => {
          nativeMenuOpenRef.current = false;
          setMenuOpen(false);
        },
      },
    );
  };

  useImperativeHandle(ref, () => ({ openNativeMenu }));

  const triggerButton = (
    <button
      type="button"
      className={CODEX_SIDEBAR_GROUP_ACTION_BUTTON_CLASS}
      aria-label={intl.formatMessage(
        {
          id: "workbench.codexSidebar.projectActions",
          defaultMessage: "Project actions for {project}",
        },
        { project: project.name },
      )}
      aria-expanded={open}
      data-app-action-sidebar-project-actions-menu=""
      onClick={
        canShowNativeContextMenu()
          ? (event) => {
              event.preventDefault();
              void openNativeMenu();
            }
          : undefined
      }
    >
      <ProjectActionsIcon />
    </button>
  );

  return (
    <div
      className={
        open
          ? "opacity-100"
          : "opacity-0 group-hover/folder-row:opacity-100 group-focus-within/folder-row:opacity-100"
      }
      {...CODEX_SIDEBAR_ROW_ACTIONS_BOUNDARY}
    >
      {canShowNativeContextMenu() ? (
        triggerButton
      ) : (
        <NodexDropdownMenu
          open={open}
          onOpenChange={setMenuOpen}
          finalFocus={() => {
            const action = pendingMenuAction.current;
            if (!action) return true;
            pendingMenuAction.current = null;
            void handleMenuAction(action).catch((error: unknown) => {
              toast.danger(
                getIntl().formatMessage({
                  id: "workbench.codexSidebar.projectActionFailed",
                  defaultMessage: "Could not update project",
                }),
                { description: error instanceof Error ? error.message : undefined },
              );
            });
            return (
              action !== PROJECT_CONTEXT_MENU_ACTION_IDS.edit &&
              action !== PROJECT_CONTEXT_MENU_ACTION_IDS.newSection &&
              action !== PROJECT_CONTEXT_MENU_ACTION_IDS.createStableWorktree &&
              action !== PROJECT_CONTEXT_MENU_ACTION_IDS.archiveChats &&
              action !== PROJECT_CONTEXT_MENU_ACTION_IDS.remove
            );
          }}
          side="bottom"
          align="start"
          contentWidth="xs"
          triggerButton={triggerButton}
        >
          <ProjectMenuItems
            items={items}
            onSelect={(id) => {
              pendingMenuAction.current = id;
            }}
          />
        </NodexDropdownMenu>
      )}
      {archiveChatsOpen && onArchiveThreadItem ? (
        <ProjectArchiveChatsDialog
          open={archiveChatsOpen}
          projectName={project.name}
          items={archiveableItems}
          onOpenChange={setArchiveChatsOpen}
          onArchiveItem={onArchiveThreadItem}
          onArchived={onThreadsChanged}
        />
      ) : null}
      {createStableWorktreeOpen ? (
        <StableWorktreeCreateDialog
          open
          initialProjectName={initialStableWorktreeProjectName}
          onOpenChange={setCreateStableWorktreeOpen}
          onCreate={async (projectName) => {
            if (!onCreateStableWorktree) return;
            await onCreateStableWorktree(project, projectName);
          }}
        />
      ) : null}
      {removeOpen ? (
        <ProjectRemoveDialog
          open
          project={project}
          onOpenChange={setRemoveOpen}
          onArchiveProject={onArchiveProject}
        />
      ) : null}
    </div>
  );
});

/** One dot or spinner for a collapsed Project: chats to read or answer outrank work in progress. */
function ProjectMenuItems({
  items,
  onSelect,
}: {
  readonly items: readonly NativeContextMenuItem[];
  readonly onSelect: (id: string) => void;
}): ReactNode {
  return items.map((item, index) => {
    if (item.type === "separator") return <NodexDropdownSeparator key={index} />;
    const leftSlot = item.iconKey ? <NativeMenuIcon iconKey={item.iconKey} /> : undefined;
    if (item.type === "submenu") {
      return (
        <NodexDropdownFlyoutSubmenuItem key={item.id} label={item.label} leftSlot={leftSlot}>
          <ProjectMenuItems items={item.submenu} onSelect={onSelect} />
        </NodexDropdownFlyoutSubmenuItem>
      );
    }
    return (
      <NodexDropdownItem
        key={item.id}
        leftSlot={leftSlot}
        tone={item.id === PROJECT_CONTEXT_MENU_ACTION_IDS.remove ? "danger" : undefined}
        onSelect={() => onSelect(item.id)}
      >
        {item.label}
      </NodexDropdownItem>
    );
  });
}

/**
 * A Project row's glyph: its Inbox waiting on the reader's answer, as the Inbox entry shows it, and
 * its chats only while the sidebar does not list them, since a listed chat shows its own.
 */
function ProjectRowStatus({
  projectName,
  activity,
  chatsListed,
  inboxWaiting,
}: {
  projectName: string;
  activity: ProjectActivitySummary | null | undefined;
  chatsListed: boolean;
  inboxWaiting: boolean;
}) {
  const intl = useIntl();
  const chats = chatsListed ? null : activity;
  const status = resolveSidebarGroupStatus({
    needsAttention: inboxWaiting || (chats?.waitingCount ?? 0) > 0,
    unread: (chats?.unreadCount ?? 0) > 0,
    running: (chats?.activeCount ?? 0) > 0,
  });
  if (!status) return null;
  return (
    <span data-app-action-sidebar-project-status={status}>
      <SidebarStatusIndicator
        status={status}
        label={
          inboxWaiting
            ? intl.formatMessage(
                {
                  id: "workbench.codexSidebar.projectInboxWaiting",
                  defaultMessage: "Something in {project}'s Inbox waits for your answer",
                },
                { project: projectName },
              )
            : SIDEBAR_GROUP_STATUS_LABELS[status]
        }
      />
    </span>
  );
}

function CodexProjectHoverCardContent({
  project,
  activity,
  onUpdateProject,
  onArchiveProject,
  onSetProjectPinned,
  onRequestClose,
}: {
  project: Project;
  activity: ProjectActivitySummary | null | undefined;
  onUpdateProject: (projectId: string, updates: ProjectUpdateInput) => Promise<Project | null>;
  onArchiveProject: (projectId: string) => Promise<ProjectLifecycleMutationResult>;
  onSetProjectPinned?: (projectId: string, input: ProjectPinnedInput) => Promise<Project | null>;
  onRequestClose: () => void;
}) {
  const appHandle = useScopeHandle(appScope);
  const primaryWorkspaceRoot = normalizePrimaryWorkspaceRoot(project);
  const repositoryIdentityQuery = useQuery({
    ...gitRepositoryIdentityQueryOptions(primaryWorkspaceRoot),
    enabled: primaryWorkspaceRoot.length > 0,
  });
  const pathContextQuery = useQuery(localPathPresentationContextQueryOptions());
  const [appearance, setAppearance] = useState(project.appearance);
  const appearanceMutation = useProjectAppearanceMutation(project);

  const [appearanceInput, setAppearanceInput] = useState({
    pending: appearanceMutation.pending,
    appearance: project.appearance,
  });
  if (
    appearanceInput.pending !== appearanceMutation.pending ||
    appearanceInput.appearance !== project.appearance
  ) {
    setAppearanceInput({ pending: appearanceMutation.pending, appearance: project.appearance });
    if (!appearanceMutation.pending) setAppearance(project.appearance);
  }

  const renameProject = async (name: string) => {
    const updated = await onUpdateProject(project.id, { name });
    if (updated) return;
    throw new Error(
      getIntl().formatMessage({
        id: "workbench.codexSidebar.projectUnavailable",
        defaultMessage: "The project is no longer available",
      }),
    );
  };

  const setProjectPinned = onSetProjectPinned
    ? (pinned: boolean) =>
        void onSetProjectPinned(project.id, { pinned }).catch(reportProjectPinFailure)
    : undefined;

  const openProjectSource = (path: string) => {
    void openFileLink({ path }, "fileManager")
      .then((opened) => {
        if (opened) return;
        throw new Error(
          getIntl().formatMessage({
            id: "workbench.codexSidebar.localFoldersUnavailable",
            defaultMessage: "Opening local folders is unavailable in this runtime",
          }),
        );
      })
      .catch((error) => {
        toast.danger(
          getIntl().formatMessage(
            { id: "workbench.codexSidebar.revealFailed", defaultMessage: "Could not {action}" },
            {
              action: getIntl()
                .formatMessage(getFileManagerRevealMessage(navigator.platform))
                .toLowerCase(),
            },
          ),
          {
            description: error instanceof Error ? error.message : undefined,
          },
        );
      });
  };

  const openProjectEditor = async () => {
    const settledProject = await appearanceMutation.waitForSettledProject();
    const editableProject = {
      ...settledProject,
      appearance: settledProject.appearance,
    };
    let expectedBindingRevision = editableProject.bindingRevision;
    onRequestClose();
    queueMicrotask(() => {
      openModal(appHandle, ProjectEditDialog, {
        project: editableProject,
        onSubmit: async ({ appearance: nextAppearance, name, sources }) => {
          const updated = await onUpdateProject(project.id, {
            expectedBindingRevision,
            appearance: nextAppearance,
            name: name.trim() || editableProject.name,
            sources,
          });
          if (!updated)
            throw new Error(getIntl().formatMessage(PROJECT_NOT_FOUND, { id: project.id }));
          expectedBindingRevision = updated.bindingRevision;
        },
        onArchiveProject,
      });
    });
  };

  return (
    <ProjectHoverCard
      project={project}
      activity={activity}
      repositoryIdentity={repositoryIdentityQuery.data ?? null}
      pathContext={pathContextQuery.data ?? null}
      appearance={appearance}
      appearancePending={false}
      onAppearanceChange={(nextAppearance) => {
        setAppearance(nextAppearance);
        appearanceMutation.changeAppearance(nextAppearance);
      }}
      onRename={renameProject}
      onSetPinned={setProjectPinned}
      onOpenSource={openProjectSource}
      onEdit={openProjectEditor}
    />
  );
}

/**
 * Complete sortable handoff for the shared Project row.
 *
 * Root Project lanes resolve their order through the controller. Mixed lanes such as custom
 * Sections must additionally provide the semantic container, placement identity, canonical mixed
 * order, exact next-item boundary, and placement-based sortable ID. Supplying only a controller or
 * sortable ID can leave a row visibly draggable while resolving its indicator or commit against the
 * wrong list. Keep every Project location on `CodexProjectRow` so whole-row Chat drops and narrow
 * edge insertion targets remain one contract.
 */
export interface CodexProjectRowDndCapability {
  readonly containerId?: string;
  readonly controller: SidebarGroupDndController;
  readonly itemId?: string;
  readonly itemIds?: string[];
  readonly nextItemId?: string | null;
  readonly sortableId?: string;
}

/**
 * The chats without a Project while Home hides them: one quiet row in the hidden places, saying
 * what they ask of the person. Choosing it shows them in Home again.
 */
export function SidebarProjectlessPlaceRow({
  status,
  mix = false,
  onShow,
}: {
  status: SidebarGroupStatus | null;
  /** Solo and mute switches, where places list one to a row. */
  mix?: boolean;
  onShow: () => void;
}) {
  const intl = useIntl();
  const name = intl.formatMessage(PROJECTLESS_PLACE);
  const showLabel = intl.formatMessage(SHOW_PLACE_IN_HOME, { place: name });
  const mixState = useHomeScopeMixState(null);
  return (
    <CodexSidebarTreeRow role="listitem" data-app-action-sidebar-projectless-place="">
      <CodexSidebarRowLayout
        leadingSlot={<ChatIcon className="icon-xs opacity-50" />}
        actions={
          <div className="grid items-center">
            {status || mixState ? (
              <span className="pointer-events-none col-start-1 row-start-1 flex items-center gap-1.5 justify-self-end pe-1 group-hover/folder-row:invisible group-focus-within/folder-row:invisible">
                {mixState ? <HomeScopeMixBadge tone={mixState} /> : null}
                {status ? (
                  <SidebarStatusIndicator
                    status={status}
                    label={SIDEBAR_GROUP_STATUS_LABELS[status]}
                  />
                ) : null}
              </span>
            ) : null}
            <div className="col-start-1 row-start-1 flex gap-1">
              {mix ? <HomeScopeMixControls member={null} place={name} /> : null}
              <SidebarProjectRowActionButton label={showLabel} onClick={onShow}>
                <VisibilityIcon />
              </SidebarProjectRowActionButton>
            </div>
          </div>
        }
      >
        <button
          type="button"
          className={CODEX_SIDEBAR_ROW_LABEL_CLASS}
          aria-label={showLabel}
          onClick={onShow}
        >
          <span className="min-w-0 flex-1 truncate-fade pr-1 text-token-description-foreground">
            {name}
          </span>
        </button>
      </CodexSidebarRowLayout>
    </CodexSidebarTreeRow>
  );
}

/**
 * Whether Home shows a Project, and how a hidden one comes back. Hiding one belongs to its menu,
 * since it changes what Home shows far less often than a chat starts there.
 */
function useProjectHomeVisibility(project: Project): {
  readonly shown: boolean;
  readonly show: () => void;
} | null {
  const controls = useHomeScopeControls();
  if (!controls) return null;
  return {
    shown: homeScopeIncludes(controls.scope, project.id),
    show: () => controls.change(showInHomeScope(controls.scope, project.id, controls.everyMember)),
  };
}

export function CodexProjectRow({
  project,
  activity: coreActivity,
  runtimeActivity,
  active,
  expanded,
  disclosure = true,
  animateChildren = true,
  dnd,
  threadItems,
  onActivate,
  onSelectProject,
  onStartNewChat,
  onUpdateProject,
  onArchiveProject,
  onSetProjectPinned,
  onCreateStableWorktree,
  stableWorktreeWorkspaceRootOptions,
  stableWorktreeWorkspaceRootLabels,
  onArchiveThreadItem,
  onMarkThreadItemRead,
  onThreadsChanged,
  hoverCardOpen,
  onHoverCardOpenChange,
  sectionCatalog,
  currentSectionId = null,
  inboxCount = 0,
  inboxWaiting = false,
  chatsListed = expanded,
  mix = false,
  collapsedContent,
  children,
}: {
  project: Project;
  activity?: ProjectActivitySummary | null;
  runtimeActivity?: SidebarRuntimeGroupActivity;
  active: boolean;
  expanded: boolean;
  /**
   * Whether the Project folds its chats open beneath it. A list that already arranges every
   * Project's chats shows each Project as a place to open, with nothing to unfold.
   */
  disclosure?: boolean;
  animateChildren?: boolean;
  dnd?: CodexProjectRowDndCapability;
  threadItems?: readonly CodexSidebarThreadItem[];
  onActivate: () => void;
  onSelectProject?: () => void;
  onStartNewChat?: () => void;
  onUpdateProject: (projectId: string, updates: ProjectUpdateInput) => Promise<Project | null>;
  onArchiveProject: (projectId: string) => Promise<ProjectLifecycleMutationResult>;
  onSetProjectPinned?: (projectId: string, input: ProjectPinnedInput) => Promise<Project | null>;
  onCreateStableWorktree?: (project: Project, projectName: string) => Promise<void>;
  stableWorktreeWorkspaceRootOptions?: readonly string[];
  stableWorktreeWorkspaceRootLabels?: Readonly<Record<string, string | undefined>>;
  onArchiveThreadItem?: ArchiveThreadItem;
  onMarkThreadItemRead?: (item: CodexSidebarThreadItem) => Promise<void>;
  onThreadsChanged?: () => Promise<unknown> | void;
  hoverCardOpen?: boolean;
  onHoverCardOpenChange?: (open: boolean) => void;
  sectionActions?: ReactNode;
  sectionCatalog?: SidebarSectionsCatalog;
  currentSectionId?: string | null;
  /** Messages waiting in this Project's own Inbox, which is its Home. */
  inboxCount?: number;
  /** Something in this Project's Inbox waits for the reader's answer. */
  inboxWaiting?: boolean;
  /** The sidebar lists this Project's chats, so the row does not summarize them. Open by default. */
  chatsListed?: boolean;
  /**
   * Solo and mute switches among the hover actions, where Projects list one to a row as places to
   * open. A solo or mute shows at rest beside the Inbox count with or without them.
   */
  mix?: boolean;
  /** The row a folded Project still shows: the chat on screen, when it is in there. */
  collapsedContent?: ReactNode;
  children?: ReactNode;
}) {
  const intl = useIntl();
  const activity = mergeRuntimeProjectActivity(coreActivity, runtimeActivity);
  const homeVisibility = useProjectHomeVisibility(project);
  const mixState = useHomeScopeMixState(project.id);
  // A Project in view offers a new chat on hover; a hidden one offers to show it again instead.
  const showInHome = homeVisibility?.shown === false ? homeVisibility.show : null;
  const sortableEnabled = dnd !== undefined;
  const primaryWorkspaceRoot = normalizePrimaryWorkspaceRoot(project);
  const queryClient = useQueryClient();
  const [canCreateStableWorktree, setCanCreateStableWorktree] = useState(false);
  const [uncontrolledHoverCardOpen, setUncontrolledHoverCardOpen] = useState(false);
  const [projectActionsMenuOpen, setProjectActionsMenuOpen] = useState(false);
  const projectActionsMenuRef = useRef<CodexProjectActionsMenuHandle>(null);
  const {
    gutter: gutterThreadDropTarget,
    icon: iconThreadDropTarget,
    row: rowThreadDropTarget,
    whole: wholeThreadDropTarget,
  } = useSidebarThreadProjectDropTargets({
    projectId: project.id,
    targetProjectKind: "local",
  });
  const { setNodeRef: setGutterNode } = gutterThreadDropTarget;
  const {
    setNodeRef: setWholeNode,
    isProjectDropTargetOver: wholeDropOver,
    isExternalThreadDropTarget: wholeExternalDrop,
  } = wholeThreadDropTarget;
  const { setNodeRef: setRowNode, isExternalThreadDropTarget: rowExternalDrop } =
    rowThreadDropTarget;
  const { setNodeRef: setIconNode } = iconThreadDropTarget;
  const sortableId = dnd?.sortableId ?? getSidebarGroupDndId(project.id);
  const { activeProjectId, projectDragActive } = useSidebarProjectDndState();
  const dragOverlay = useMemo(
    () => (
      <div className="flex h-[var(--height-token-row)] max-w-80 items-center gap-2 px-2 text-base text-token-foreground">
        <ProjectMarker appearance={project.appearance} fallbackIcon={<ProjectFolderIcon />} />
        <span className="min-w-0 truncate">{project.name}</span>
      </div>
    ),
    [project.appearance, project.name],
  );
  const sortableData = useMemo<SidebarGroupDndPayload>(
    () => ({
      kind: "sidebar-group",
      containerId: dnd?.containerId,
      controller: dnd?.controller ?? NOOP_SIDEBAR_GROUP_DND_CONTROLLER,
      dragOverlay,
      itemId: dnd?.itemId,
      itemIds: dnd?.itemIds,
      nextItemId: dnd?.nextItemId,
      projectId: project.id,
    }),
    [
      dnd?.containerId,
      dnd?.controller,
      dnd?.itemId,
      dnd?.itemIds,
      dnd?.nextItemId,
      dragOverlay,
      project.id,
    ],
  );
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: sortableId,
    disabled: !sortableEnabled,
    data: sortableData,
  });
  const projectRowRef = useCombinedRefs(setNodeRef, setWholeNode);
  const activeProjectDrag = isDragging || activeProjectId === project.id;
  const projectDropActive = wholeDropOver;
  const resolvedHoverCardOpen = hoverCardOpen ?? uncontrolledHoverCardOpen;
  const hoverCardDisabled =
    activeProjectDrag ||
    projectDragActive ||
    projectActionsMenuOpen ||
    rowExternalDrop ||
    wholeExternalDrop;
  const sortableStyle =
    sortableEnabled && !projectDragActive && transform
      ? getCodexSidebarSortableStyle(transform, transition)
      : undefined;
  const projectChildren = children ? (
    <CodexProjectChildrenDisclosure
      animate={animateChildren}
      expanded={expanded}
      foldedContent={
        collapsedContent ? (
          <CodexProjectSessionList project={project}>{collapsedContent}</CodexProjectSessionList>
        ) : null
      }
    >
      {children}
    </CodexProjectChildrenDisclosure>
  ) : null;
  const setProjectHoverCardOpen = (nextOpen: boolean) => {
    if (hoverCardOpen === undefined) {
      setUncontrolledHoverCardOpen(nextOpen);
    }
    onHoverCardOpenChange?.(nextOpen);
  };
  const prefetchProjectHoverCardMetadata = (event: SyntheticEvent<HTMLDivElement>) => {
    if (!isEventWithinCurrentTarget(event)) return;
    // A prefetch ignores `enabled`; a hosted Project has no path on this desktop to present.
    if (isHostedChat()) return;
    void queryClient.prefetchQuery(localPathPresentationContextQueryOptions());
    if (!primaryWorkspaceRoot) return;
    void queryClient.prefetchQuery(gitRepositoryIdentityQueryOptions(primaryWorkspaceRoot));
  };

  const [worktreeInput, setWorktreeInput] = useState({
    onCreateStableWorktree,
    primaryWorkspaceRoot,
  });
  if (
    worktreeInput.onCreateStableWorktree !== onCreateStableWorktree ||
    worktreeInput.primaryWorkspaceRoot !== primaryWorkspaceRoot
  ) {
    setWorktreeInput({ onCreateStableWorktree, primaryWorkspaceRoot });
    setCanCreateStableWorktree(false);
  }
  useEffect(() => {
    if (!onCreateStableWorktree || !primaryWorkspaceRoot) return;
    let disposed = false;
    void getGitWorkerClient()
      .request({
        method: "branch-metadata",
        params: { cwd: primaryWorkspaceRoot },
      })
      .then((state) => {
        if (disposed) return;
        setCanCreateStableWorktree(
          Boolean(state.currentBranch || state.defaultBranch || state.branches.length > 0),
        );
      })
      .catch(() => {
        if (!disposed) setCanCreateStableWorktree(false);
      });

    return () => {
      disposed = true;
    };
  }, [onCreateStableWorktree, primaryWorkspaceRoot]);

  return (
    <div
      ref={projectRowRef}
      data-sidebar-drop-target={projectDropActive ? "true" : undefined}
      className={cn(
        "group/cwd relative flex flex-col",
        activeProjectDrag && "opacity-20",
        projectDropActive &&
          "cursor-grabbing rounded-[10px] bg-[color-mix(in_oklab,var(--color-text-info)_10%,transparent)] ring-2 ring-inset ring-text-info",
      )}
      style={sortableStyle}
      inert={activeProjectDrag ? true : undefined}
      onPointerDownCapture={
        sortableEnabled
          ? (event) => {
              if (!isEventWithinCurrentTarget(event)) return;
              clearCodexSidebarTextSelection();
            }
          : undefined
      }
      role="listitem"
      aria-label={project.name}
    >
      <NodexHoverCard
        ariaLabel={intl.formatMessage(
          {
            id: "workbench.codexSidebar.projectDetails",
            defaultMessage: "Project details for {project}",
          },
          { project: project.name },
        )}
        disabled={hoverCardDisabled}
        open={resolvedHoverCardOpen}
        onOpenChange={setProjectHoverCardOpen}
        hoverCardContent={
          <CodexProjectHoverCardContent
            project={project}
            activity={activity}
            onUpdateProject={onUpdateProject}
            onArchiveProject={onArchiveProject}
            onSetProjectPinned={onSetProjectPinned}
            onRequestClose={() => setProjectHoverCardOpen(false)}
          />
        }
      >
        <CodexSidebarTreeRow
          ref={setRowNode}
          {...(sortableEnabled ? attributes : {})}
          data-app-action-sidebar-project-collapsed={String(!expanded)}
          data-app-action-sidebar-project-id={project.id}
          data-app-action-sidebar-project-label={project.name}
          data-app-action-sidebar-project-row=""
          active={active}
          className={cn(projectDragActive && "pointer-events-none")}
          onPointerEnter={prefetchProjectHoverCardMetadata}
          onFocusCapture={prefetchProjectHoverCardMetadata}
          onContextMenu={(event) => {
            if (!isEventWithinCurrentTarget(event) || !canShowNativeContextMenu()) return;
            event.preventDefault();
            event.stopPropagation();
            setProjectHoverCardOpen(false);
            void projectActionsMenuRef.current?.openNativeMenu();
          }}
        >
          <CodexSidebarRowLayout
            leadingRef={setIconNode}
            leadingSlotProps={{
              className: "group/project-leading-slot",
            }}
            leadingSlotData={{
              "data-app-action-sidebar-project-leading-slot": "",
            }}
            leadingSlot={
              <>
                <ProjectMarker
                  appearance={project.appearance}
                  className={cn(
                    disclosure &&
                      "group-hover/folder-row:invisible group-has-[:focus-visible]/project-leading-slot:invisible",
                    showInHome && "opacity-50",
                  )}
                  data-app-action-sidebar-project-marker=""
                  fallbackIcon={expanded ? <ProjectFolderOpenIcon /> : <ProjectFolderIcon />}
                />
                <button
                  hidden={!disclosure}
                  type="button"
                  aria-expanded={expanded}
                  aria-label={
                    expanded
                      ? intl.formatMessage({
                          id: "workbench.codexSidebar.collapseProject",
                          defaultMessage: "Collapse project",
                        })
                      : intl.formatMessage({
                          id: "workbench.codexSidebar.expandProject",
                          defaultMessage: "Expand project",
                        })
                  }
                  className={`pointer-events-none absolute inset-0 flex h-6 w-6 cursor-interaction items-center justify-center rounded-md text-token-foreground opacity-0 group-hover/folder-row:pointer-events-auto group-hover/folder-row:opacity-100 hover:bg-token-list-hover-background focus-visible:pointer-events-auto focus-visible:opacity-100 ${WORKBENCH_SIDEBAR_ROW_FOCUS_CLASS}`}
                  data-app-action-sidebar-project-toggle-chevron=""
                  onPointerDown={stopCodexSidebarRowActionPropagation}
                  onMouseDown={stopCodexSidebarRowActionPropagation}
                  onKeyDown={keepActivationKeys}
                  onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    onActivate();
                  }}
                >
                  <ChevronDownIcon
                    className={cn(
                      "icon-2xs shrink-0 transition-transform",
                      !expanded && "-rotate-90",
                    )}
                  />
                </button>
              </>
            }
            actions={
              <div className="grid items-center">
                {mixState || inboxCount > 0 || inboxWaiting || !chatsListed ? (
                  <span
                    className={cn(
                      "pointer-events-none col-start-1 row-start-1 flex items-center gap-1 justify-self-end pe-1 group-hover/folder-row:invisible group-focus-within/folder-row:invisible",
                      projectActionsMenuOpen && "invisible",
                    )}
                  >
                    {mixState ? <HomeScopeMixBadge tone={mixState} /> : null}
                    {inboxCount > 0 ? (
                      <SidebarTrailingCount
                        label={intl.formatMessage(
                          {
                            id: "workbench.codexSidebar.projectInbox",
                            defaultMessage: "{count} in {project}'s Inbox",
                          },
                          { count: inboxCount, project: project.name },
                        )}
                      >
                        {inboxCount}
                      </SidebarTrailingCount>
                    ) : null}
                    <ProjectRowStatus
                      projectName={project.name}
                      activity={activity}
                      chatsListed={chatsListed}
                      inboxWaiting={inboxWaiting}
                    />
                  </span>
                ) : null}
                <div className="col-start-1 row-start-1 flex gap-1">
                  {mix ? <HomeScopeMixControls member={project.id} place={project.name} /> : null}
                  {showInHome ? (
                    <SidebarProjectRowActionButton
                      label={intl.formatMessage(SHOW_PLACE_IN_HOME, { place: project.name })}
                      testId="project-home-visibility-action"
                      onClick={showInHome}
                    >
                      <VisibilityIcon />
                    </SidebarProjectRowActionButton>
                  ) : null}
                  <CodexProjectActionsMenu
                    ref={projectActionsMenuRef}
                    onStartNewChat={showInHome ? onStartNewChat : undefined}
                    project={project}
                    threadItems={threadItems}
                    onUpdateProject={onUpdateProject}
                    onArchiveProject={onArchiveProject}
                    onSetProjectPinned={onSetProjectPinned}
                    onCreateStableWorktree={onCreateStableWorktree}
                    canCreateStableWorktree={canCreateStableWorktree}
                    stableWorktreeWorkspaceRootOptions={stableWorktreeWorkspaceRootOptions}
                    stableWorktreeWorkspaceRootLabels={stableWorktreeWorkspaceRootLabels}
                    onArchiveThreadItem={onArchiveThreadItem}
                    onMarkThreadItemRead={onMarkThreadItemRead}
                    onThreadsChanged={onThreadsChanged}
                    sectionCatalog={sectionCatalog}
                    currentSectionId={currentSectionId}
                    onOpenChange={(open) => {
                      setProjectActionsMenuOpen(open);
                      if (open) setProjectHoverCardOpen(false);
                    }}
                  />
                  {onStartNewChat && !showInHome ? (
                    <SidebarProjectNewChatButton
                      label={intl.formatMessage(
                        {
                          id: "workbench.codexSidebar.startChatInProject",
                          defaultMessage: "Start new chat in {project}",
                        },
                        { project: project.name },
                      )}
                      onClick={onStartNewChat}
                    />
                  ) : null}
                </div>
              </div>
            }
          >
            <button
              type="button"
              ref={setActivatorNodeRef}
              className={CODEX_SIDEBAR_ROW_LABEL_CLASS}
              aria-current={active ? "page" : undefined}
              aria-label={intl.formatMessage(
                { id: "workbench.codexSidebar.openProject", defaultMessage: "Open {project}" },
                { project: project.name },
              )}
              data-app-action-sidebar-select-project=""
              {...(sortableEnabled ? listeners : {})}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                (onSelectProject ?? onActivate)();
              }}
            >
              <span
                className={cn(
                  "min-w-0 flex-1 truncate-fade pr-1",
                  showInHome && "text-token-description-foreground",
                )}
                data-app-action-sidebar-project-label-text=""
              >
                {project.name}
              </span>
            </button>
          </CodexSidebarRowLayout>
        </CodexSidebarTreeRow>
      </NodexHoverCard>
      <div
        ref={setGutterNode}
        aria-hidden
        className="absolute bottom-0 left-0 top-[var(--height-token-nav-row)] z-10 w-2"
      />
      {projectChildren}
    </div>
  );
}

function CodexProjectChildrenDisclosure({
  animate,
  expanded,
  foldedContent,
  children,
}: {
  animate: boolean;
  expanded: boolean;
  foldedContent: ReactNode;
  children: ReactNode;
}) {
  if (!animate) {
    const content = expanded ? children : foldedContent;
    return content ? (
      <div className="mt-0.5" data-app-action-sidebar-project-list-static="">
        {content}
      </div>
    ) : null;
  }

  return (
    <CodexSidebarDisclosure
      expanded={expanded}
      foldedContent={foldedContent}
      contentClassName="pt-0.5"
      data-app-action-sidebar-project-list-motion=""
    >
      {children}
    </CodexSidebarDisclosure>
  );
}

export function CodexProjectSessionList({
  project,
  showAll = false,
  children,
}: {
  project: Project;
  showAll?: boolean;
  children: ReactNode;
}) {
  const intl = useIntl();
  return (
    <div
      data-app-action-sidebar-project-list-id={project.id}
      data-app-action-sidebar-project-show-all={String(showAll)}
    >
      <div className="isolate flex flex-col [contain:layout]">
        <div
          className="flex flex-col"
          role="list"
          aria-label={intl.formatMessage(
            { id: "workbench.codexSidebar.projectChats", defaultMessage: "Chats in {project}" },
            { project: project.name },
          )}
        >
          {children}
        </div>
      </div>
    </div>
  );
}

function normalizeSidebarHoverCardText(value?: string | null) {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : null;
}

function basenameFromWorkspacePath(path: string | null) {
  const normalized = normalizeSidebarHoverCardText(path);
  if (!normalized) return null;

  const segments = normalized.split(/[\\/]+/).filter((segment) => segment.length > 0);
  return segments.at(-1) ?? normalized;
}

function resolveSidebarThreadHoverCardProjectLabel(
  intl: IntlShape,
  item: CodexSidebarThreadItem,
  projectLabel?: string | null,
) {
  const explicitLabel = normalizeSidebarHoverCardText(projectLabel);
  if (explicitLabel) return explicitLabel;
  if (item.projectless) return intl.formatMessage(THREAD_HOVER_CARD_PROJECT_FALLBACK);
  return (
    basenameFromWorkspacePath(item.cwd) ?? intl.formatMessage(THREAD_HOVER_CARD_PROJECT_FALLBACK)
  );
}

function RelativeThreadAge({ recencyAt }: { recencyAt: number }) {
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    let timeout: number;
    const schedule = () => {
      timeout = window.setTimeout(
        () => {
          setNow(Date.now());
          schedule();
        },
        getNextElapsedTimeUpdateDelay(recencyAt, Date.now()),
      );
    };
    schedule();
    return () => window.clearTimeout(timeout);
  }, [recencyAt]);

  return (
    <time dateTime={new Date(recencyAt).toJSON() ?? undefined}>
      {formatElapsedSince(recencyAt, now)}
    </time>
  );
}

function CodexSidebarThreadHoverCardMetadataRow({
  icon,
  label,
}: {
  icon: ReactNode;
  label: string | null;
}) {
  if (!label) return null;

  return (
    <div
      className="flex h-5 min-w-0 items-center gap-1.5 text-sm leading-5"
      data-app-action-sidebar-thread-hover-card-metadata=""
    >
      <span className="flex h-5 w-4 shrink-0 items-center justify-center text-token-description-foreground">
        {icon}
      </span>
      <span className="block min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap leading-5 text-token-foreground">
        {label}
      </span>
    </div>
  );
}

/**
 * The card's last word on the chat: when it comes back. An open chat offers each snooze option in
 * one click, since the card is where its person reads the chat and decides it can wait; a snoozed
 * chat says when it returns and offers Wake. Any other time is picked right here, in the line's
 * place. The time is read when the card opens, so "in 1 hour" and "tomorrow" count from that moment.
 */
function CodexSidebarThreadHoverCardSnooze({
  snooze,
  onSnooze,
  onWake,
}: {
  snooze: ChatSnooze | null;
  onSnooze?: (until: SnoozeEnd, takeover: NodexHoverCardTakeover | null) => void;
  onWake?: () => void;
}) {
  const [openedAt] = useState(Date.now);
  const [picking, setPicking] = useState(false);
  // An unfinished choice outlasts the pointer; Escape returns to the line, a press outside closes.
  useNodexFloatingLayerHold(picking);
  if (!snooze && !onSnooze) return null;
  if (picking && onSnooze)
    return (
      <div
        className="mt-0.5 border-t-[0.5px] border-token-border pt-2 pb-0.5"
        data-app-action-sidebar-thread-hover-card-snooze="custom"
        {...CODEX_SIDEBAR_ROW_ACTIONS_BOUNDARY}
      >
        <InlineCustomSnooze
          onChoose={(until, event) => onSnooze(until, hoverCardTakeoverFrom(event))}
          onCancel={() => setPicking(false)}
        />
      </div>
    );
  return (
    <div
      className="mt-0.5 border-t-[0.5px] border-token-border pt-1"
      data-app-action-sidebar-thread-hover-card-snooze=""
      {...CODEX_SIDEBAR_ROW_ACTIONS_BOUNDARY}
    >
      <SnoozeStrip
        className="-mx-1"
        now={new Date(openedAt)}
        current={snooze?.until}
        onChoose={
          onSnooze ? (until, event) => onSnooze(until, hoverCardTakeoverFrom(event)) : undefined
        }
        onWake={onWake}
        onCustom={onSnooze ? () => setPicking(true) : undefined}
      />
    </div>
  );
}

function CodexSidebarThreadHoverCardLinkedPageStatus({
  page,
  status,
  statusPort,
}: {
  page: SessionLinkedPage;
  status: NonNullable<SessionLinkedPage["status"]>;
  statusPort: LinkedPageStatusPort;
}) {
  const intl = useIntl();
  const pageTitle =
    page.title ||
    intl.formatMessage({ id: "workbench.codexSidebar.untitled", defaultMessage: "Untitled" });
  const fallbackOption: DatabasePropertyOption = { id: status.optionId, name: status.label };
  const [loadedForPageId, setLoadedForPageId] = useState(page.pageId);
  const [options, setOptions] = useState<readonly DatabasePropertyOption[]>([fallbackOption]);
  const [registryState, setRegistryState] = useState<DataSourcePropertyOptionRegistryState>("idle");
  const [saving, setSaving] = useState(false);
  const requestSeqRef = useRef(0);

  if (loadedForPageId !== page.pageId) {
    setLoadedForPageId(page.pageId);
    setOptions([fallbackOption]);
    setRegistryState("idle");
    setSaving(false);
  }

  const requestOptions = () => {
    if (registryState === "loading" || registryState === "ready") return;
    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;
    setRegistryState("loading");
    void runWithCleanup(
      async () => {
        const loaded = await statusPort.loadOptions(page.pageId);
        if (requestSeqRef.current !== seq) return;
        setOptions(loaded.length > 0 ? loaded : [fallbackOption]);
        setRegistryState("ready");
      },
      {
        onError: () => {
          if (requestSeqRef.current !== seq) return;
          setRegistryState("error");
        },
      },
    );
  };

  const handleStatusChange = (nextOptionId: string | null) => {
    if (!nextOptionId || nextOptionId === status.optionId || saving) return;
    setSaving(true);
    void runWithCleanup(
      async () => {
        await statusPort.updateStatus(page.pageId, nextOptionId);
      },
      {
        onError: (error) => {
          toast.danger(
            error instanceof Error
              ? error.message
              : intl.formatMessage({
                  id: "workbench.codexSidebar.updatePageStatusFailed",
                  defaultMessage: "Could not update Page status",
                }),
          );
        },
        cleanup: () => {
          setSaving(false);
        },
      },
    );
  };

  return (
    <SemanticSelectPropertyEditor
      kind="status"
      label={intl.formatMessage({
        id: "workbench.codexSidebar.linkedPageStatus",
        defaultMessage: "Status",
      })}
      options={options}
      selectedId={status.optionId}
      disabled={false}
      registryState={registryState}
      presentation="list"
      allowClear={false}
      searchPlaceholder={intl.formatMessage({
        id: "workbench.codexSidebar.searchStatuses",
        defaultMessage: "Change status…",
      })}
      searchLeading={null}
      contentClassName="w-[min(220px,calc(100vw-16px))]"
      onRequestOptions={requestOptions}
      onChange={handleStatusChange}
      triggerTooltipContent={status.label}
      triggerButton={
        <button
          type="button"
          aria-busy={saving || undefined}
          aria-label={intl.formatMessage(
            {
              id: "workbench.codexSidebar.changeLinkedPageStatus",
              defaultMessage: "Change status for {title}: {status}",
            },
            { title: pageTitle, status: status.label },
          )}
          className="flex h-5 w-6 shrink-0 cursor-interaction items-center justify-center rounded-md text-token-description-foreground hover:bg-token-list-hover-background focus-visible:bg-token-list-hover-background focus-visible:outline-none aria-expanded:bg-token-list-hover-background"
          data-app-action-sidebar-thread-hover-card-linked-page-status={page.pageId}
          data-status-option-id={status.optionId}
          onPointerDown={stopCodexSidebarRowActionPropagation}
          onMouseDown={stopCodexSidebarRowActionPropagation}
          onKeyDown={keepActivationKeys}
          onClick={stopCodexSidebarRowActionPropagation}
        >
          <StatusIcon statusId={status.optionId} />
        </button>
      }
    />
  );
}

function CodexSidebarThreadHoverCardLinkedPage({
  page,
  onOpen,
  statusPort,
}: {
  page: SessionLinkedPage;
  onOpen?: (page: SessionLinkedPage) => void;
  statusPort?: LinkedPageStatusPort;
}) {
  const intl = useIntl();
  const titleText =
    page.title ||
    intl.formatMessage({ id: "workbench.codexSidebar.untitled", defaultMessage: "Untitled" });
  const body = (
    <>
      {page.pageKey ? (
        <span className="shrink-0 text-token-description-foreground">{page.pageKey}</span>
      ) : null}
      <span className="min-w-0 flex-1 truncate-fade text-token-foreground">{titleText}</span>
    </>
  );

  if (page.status && statusPort) {
    const bodyClassName = "flex h-5 min-w-0 flex-1 items-center gap-1.5 rounded-md pl-0.5 pr-1";
    return (
      <div
        className="-mx-1 flex h-5 min-w-0 items-center text-sm leading-5"
        data-app-action-sidebar-thread-hover-card-linked-page-row={page.pageId}
      >
        <CodexSidebarThreadHoverCardLinkedPageStatus
          page={page}
          status={page.status}
          statusPort={statusPort}
        />
        {onOpen ? (
          <button
            type="button"
            className={cn(
              bodyClassName,
              "cursor-interaction text-left hover:bg-token-list-hover-background focus-visible:bg-token-list-hover-background focus-visible:outline-none",
            )}
            data-app-action-sidebar-thread-hover-card-linked-page={page.pageId}
            onPointerDown={stopCodexSidebarRowActionPropagation}
            onMouseDown={stopCodexSidebarRowActionPropagation}
            onKeyDown={keepActivationKeys}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onOpen(page);
            }}
          >
            {body}
          </button>
        ) : (
          <div
            className={bodyClassName}
            data-app-action-sidebar-thread-hover-card-linked-page={page.pageId}
          >
            {body}
          </div>
        )}
      </div>
    );
  }

  const content = (
    <>
      {page.status ? (
        <NodexTooltip tooltipContent={page.status.label} side="top">
          <span
            className="flex h-5 w-4 shrink-0 items-center justify-center text-token-description-foreground"
            aria-label={page.status.label}
          >
            <StatusIcon statusId={page.status.optionId} />
          </span>
        </NodexTooltip>
      ) : (
        <span className="flex h-5 w-4 shrink-0 items-center justify-center text-token-description-foreground">
          <PageIcon className="icon-xs" />
        </span>
      )}
      {body}
    </>
  );
  const className = "-mx-1 flex h-5 min-w-0 items-center gap-1.5 rounded-md px-1 text-sm leading-5";
  if (!onOpen) {
    return (
      <div
        className={className}
        data-app-action-sidebar-thread-hover-card-linked-page={page.pageId}
      >
        {content}
      </div>
    );
  }
  return (
    <button
      type="button"
      className={cn(
        className,
        "cursor-interaction text-left hover:bg-token-list-hover-background focus-visible:bg-token-list-hover-background focus-visible:outline-none",
      )}
      data-app-action-sidebar-thread-hover-card-linked-page={page.pageId}
      onPointerDown={stopCodexSidebarRowActionPropagation}
      onMouseDown={stopCodexSidebarRowActionPropagation}
      onKeyDown={keepActivationKeys}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onOpen(page);
      }}
    >
      {content}
    </button>
  );
}

/**
 * Where the chat's work is: the steps it is on, or else what its agent set out to do, and what it
 * waits for. Undefined steps are still being read, and nothing stands in for them meanwhile.
 */
function CodexSidebarThreadHoverCardProgress({
  steps,
  readback,
  waitLabel,
}: {
  steps: ReturnType<typeof useChatSteps>;
  readback?: string | null;
  waitLabel: string | null;
}) {
  return (
    <>
      {steps ? (
        // Where the work is now says more than what the agent set out to do.
        <div className="-mt-0.5 mb-1" data-app-action-sidebar-thread-hover-card-steps="">
          <TurnStepsGlance model={steps.model} hold={steps.hold} />
        </div>
      ) : steps === null && readback ? (
        <div className="-mt-0.5 mb-1" data-app-action-sidebar-thread-hover-card-readback="">
          <ReadbackText text={readback} mode="scroll" />
        </div>
      ) : null}
      {waitLabel !== null && steps !== undefined && steps?.hold?.label !== waitLabel ? (
        <div data-app-action-sidebar-thread-hover-card-wait="">
          <CodexSidebarThreadHoverCardMetadataRow
            icon={<WaitsForIcon className="icon-xs" />}
            label={waitLabel}
          />
        </div>
      ) : null}
    </>
  );
}

function CodexSidebarRuntimeThreadHoverCardProgress({
  target,
  indicator,
  activityStore,
  readback,
  waitLabel,
}: {
  target: NonNullable<CodexSidebarThreadRowProps["runtime"]>;
  indicator: SessionLiveIndicator | null;
  activityStore?: AgentRuntimeActivityStore;
  readback?: string | null;
  waitLabel: string | null;
}) {
  const steps = useChatSteps({
    sessionId: target.sessionId,
    threadId: target.rootThreadId,
    status: indicator,
    wait: waitLabel,
    activityStore,
  });
  return (
    <CodexSidebarThreadHoverCardProgress steps={steps} readback={readback} waitLabel={waitLabel} />
  );
}

function CodexSidebarThreadHoverCard({
  item,
  runtime,
  indicator,
  activityStore,
  waiting,
  readback,
  wait,
  usageLimitWait,
  draftExcerpt,
  linkedPage,
  linkedPageResolved,
  linkedPageStatus,
  projectLabel,
  branchName,
  onRenameFromTitleClick,
  onOpenProject,
  onOpenLinkedPage,
  onCreateLinkedPage,
  onSnooze,
  onWake,
}: {
  item: CodexSidebarThreadItem;
  runtime: CodexSidebarThreadRowProps["runtime"];
  indicator: SessionLiveIndicator | null;
  activityStore?: AgentRuntimeActivityStore;
  /** The chat waits on its person; hovering hides the row's own status glyph. */
  waiting: boolean;
  /** What the agent said it would do in the Run it is working on. */
  readback?: string | null;
  /** The Wait the chat rests on while nothing runs. */
  wait?: CodexSidebarThreadItem["wait"];
  /** The usage limit the chat's reply waits out while nothing runs. */
  usageLimitWait?: { readonly until: string } | null;
  /** The first line of the chat's unsent prompt. */
  draftExcerpt: string | null;
  linkedPage: SessionLinkedPage | null;
  linkedPageResolved: boolean;
  linkedPageStatus?: LinkedPageStatusPort;
  projectLabel?: string | null;
  branchName?: string | null;
  onRenameFromTitleClick?: (item: CodexSidebarThreadItem, event: MouseEvent<HTMLElement>) => void;
  onOpenProject?: () => void;
  onOpenLinkedPage?: (page: SessionLinkedPage) => void;
  onCreateLinkedPage?: () => void;
  /** Sets the chat aside, from a click the next chat's card may take over. */
  onSnooze?: (until: SnoozeEnd, takeover: NodexHoverCardTakeover | null) => void;
  /** Ends the chat's snooze early. */
  onWake?: () => void;
}) {
  const intl = useIntl();
  const waitLabel = wait
    ? chatWaitWakesBy(chatWaitPhrase(wait), wait)
    : usageLimitWait
      ? usageLimitWaitPhrase(usageLimitWait.until)
      : null;
  const resolvedProjectLabel = resolveSidebarThreadHoverCardProjectLabel(intl, item, projectLabel);
  const resolvedBranchName = normalizeSidebarHoverCardText(branchName);
  const worktreeLabel = isCodexSidebarWorktreeLocation(item.runLocation)
    ? resolveCodexSidebarWorktreeLabel(item.runLocation.path)
    : null;
  const remoteHostLabel = isCodexSidebarRemoteLocation(item.runLocation)
    ? item.runLocation.hostDisplayName?.trim() || item.runLocation.hostId
    : null;
  const recencyAt =
    typeof item.recencyAt === "number" && Number.isFinite(item.recencyAt) && item.recencyAt > 0
      ? item.recencyAt
      : null;

  return (
    <div
      className="flex w-fit max-w-[min(20rem,calc(100vw-16px))] min-w-56 flex-col gap-1 px-row-x py-1.5 text-token-foreground has-data-snooze-options-editor:max-w-[min(22rem,calc(100vw-16px))] has-data-snooze-strip-crowded:max-w-[min(22rem,calc(100vw-16px))]"
      data-app-action-sidebar-thread-hover-card=""
    >
      <div className="flex w-full min-w-0 items-center gap-3 pb-0.5">
        {onRenameFromTitleClick ? (
          <button
            type="button"
            className="w-0 min-w-0 flex-1 cursor-interaction truncate rounded-md text-left text-base leading-6 font-medium text-token-foreground hover:bg-token-list-hover-background focus-visible:bg-token-list-hover-background focus-visible:outline-none"
            aria-label={intl.formatMessage({
              id: "workbench.codexSidebar.chatTitle",
              defaultMessage: "Chat title",
            })}
            onPointerDown={stopCodexSidebarRowActionPropagation}
            onMouseDown={stopCodexSidebarRowActionPropagation}
            onKeyDown={keepActivationKeys}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onRenameFromTitleClick(item, event);
            }}
          >
            {presentSessionTitle(item.title, intl)}
          </button>
        ) : (
          <div className="w-0 min-w-0 flex-1 truncate text-base leading-6 font-medium text-token-foreground">
            {presentSessionTitle(item.title, intl)}
          </div>
        )}
        {recencyAt !== null ? (
          <div className="flex shrink-0 items-center gap-1 text-xs leading-5 text-token-description-foreground">
            <RelativeThreadAge recencyAt={recencyAt} />
            {waiting ? (
              <span className="flex" data-app-action-sidebar-thread-hover-card-waiting="">
                <ChatWaitingIcon className="icon-2xs" />
              </span>
            ) : null}
            {item.unread ? (
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 rounded-full bg-chart-blue"
                data-app-action-sidebar-thread-hover-card-unread=""
              />
            ) : null}
          </div>
        ) : null}
      </div>
      {runtime ? (
        <CodexSidebarRuntimeThreadHoverCardProgress
          target={runtime}
          indicator={indicator}
          activityStore={activityStore}
          readback={readback}
          waitLabel={waitLabel}
        />
      ) : (
        <CodexSidebarThreadHoverCardProgress
          steps={null}
          readback={readback}
          waitLabel={waitLabel}
        />
      )}
      {draftExcerpt ? (
        <div data-app-action-sidebar-thread-hover-card-draft="">
          <CodexSidebarThreadHoverCardMetadataRow
            icon={<EditIcon className="icon-xs" />}
            label={intl.formatMessage(
              { id: "workbench.codexSidebar.draft", defaultMessage: "Draft: {draft}" },
              { draft: draftExcerpt },
            )}
          />
        </div>
      ) : null}
      {resolvedProjectLabel && onOpenProject ? (
        <button
          type="button"
          className="-mx-1 flex h-5 min-w-0 cursor-interaction items-center gap-1.5 rounded-md px-1 text-left text-sm leading-5 hover:bg-token-list-hover-background focus-visible:bg-token-list-hover-background focus-visible:outline-none"
          data-app-action-sidebar-thread-hover-card-metadata=""
          data-app-action-sidebar-thread-hover-card-project=""
          aria-label={intl.formatMessage(
            { id: "workbench.codexSidebar.openProject", defaultMessage: "Open {project}" },
            { project: resolvedProjectLabel },
          )}
          onPointerDown={stopCodexSidebarRowActionPropagation}
          onMouseDown={stopCodexSidebarRowActionPropagation}
          onKeyDown={keepActivationKeys}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onOpenProject();
          }}
        >
          <span className="flex h-5 w-4 shrink-0 items-center justify-center text-token-description-foreground">
            <ProjectFolderIcon className="icon-xs" />
          </span>
          <span className="block min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap leading-5 text-token-foreground">
            {resolvedProjectLabel}
          </span>
        </button>
      ) : (
        <CodexSidebarThreadHoverCardMetadataRow
          icon={<ProjectFolderIcon className="icon-xs" />}
          label={resolvedProjectLabel}
        />
      )}
      <CodexSidebarThreadHoverCardMetadataRow
        icon={<RemoteStatusIcon className="icon-xs" aria-hidden="true" />}
        label={remoteHostLabel}
      />
      {resolvedBranchName ? (
        <div className="flex min-w-0 flex-col gap-1">
          <CodexSidebarThreadHoverCardMetadataRow
            icon={<BranchStatusIcon className="icon-xs" />}
            label={resolvedBranchName}
          />
        </div>
      ) : null}
      <CodexSidebarThreadHoverCardMetadataRow
        icon={<WorktreeStatusIcon className="icon-xs" />}
        label={worktreeLabel}
      />
      {linkedPage ? (
        <CodexSidebarThreadHoverCardLinkedPage
          page={linkedPage}
          onOpen={onOpenLinkedPage}
          statusPort={linkedPageStatus}
        />
      ) : linkedPageResolved && onCreateLinkedPage ? (
        // With no Page yet, the Page's place offers one, quieter than the facts around it.
        <button
          type="button"
          className="-mx-1 flex h-5 min-w-0 cursor-interaction items-center gap-1.5 rounded-md px-1 text-left text-sm leading-5 text-token-description-foreground hover:bg-token-list-hover-background hover:text-token-foreground focus-visible:bg-token-list-hover-background focus-visible:text-token-foreground focus-visible:outline-none"
          data-app-action-sidebar-thread-hover-card-new-page=""
          onPointerDown={stopCodexSidebarRowActionPropagation}
          onMouseDown={stopCodexSidebarRowActionPropagation}
          onKeyDown={keepActivationKeys}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onCreateLinkedPage();
          }}
        >
          <span className="flex h-5 w-4 shrink-0 items-center justify-center">
            <NewPageIcon className="icon-xs" />
          </span>
          <span className="min-w-0 flex-1 truncate">
            {intl.formatMessage({
              id: "workbench.codexSidebar.newPage",
              defaultMessage: "New page",
            })}
          </span>
        </button>
      ) : null}
      <CodexSidebarThreadHoverCardSnooze snooze={item.snooze} onSnooze={onSnooze} onWake={onWake} />
    </div>
  );
}

const CODEX_LOCAL_WORKTREE_TOOLTIP = {
  id: "workbench.codexSidebar.localWorktree",
  defaultMessage: "This conversation is running in a local git worktree.",
};

function CodexSidebarThreadRunLocationGlyph({
  item,
  hideForActions,
  forceHidden,
}: {
  item: CodexSidebarThreadItem;
  hideForActions: boolean;
  forceHidden: boolean;
}) {
  const intl = useIntl();
  const location = item.runLocation;
  const pending = isCodexSidebarWorktreeLocation(location) && location.phase === "pending";
  const remoteIconClassName = "icon-2xs text-tertiary no-drag shrink-0";
  const worktreeIconClassName = cn(
    "icon-2xs no-drag shrink-0",
    pending ? "text-info animate-pulse motion-reduce:animate-none" : "text-secondary",
  );
  const wrapperClassName = cn(
    "ml-2 inline-flex shrink-0 items-center gap-1.5",
    hideForActions &&
      "group-hover:hidden group-focus-visible:hidden group-has-[:focus-visible]:hidden",
    forceHidden && "hidden",
  );

  if (location.kind === "local-checkout") return null;
  if (location.kind === "remote-checkout") {
    return (
      <span
        className={wrapperClassName}
        data-app-action-sidebar-thread-run-location="remote-checkout"
      >
        <NodexTooltip tooltipContent={location.hostDisplayName?.trim() || location.hostId}>
          <span className="inline-flex shrink-0">
            <RemoteStatusIcon className={remoteIconClassName} />
          </span>
        </NodexTooltip>
      </span>
    );
  }

  const worktreeIcon = (
    <NodexTooltip tooltipContent={intl.formatMessage(CODEX_LOCAL_WORKTREE_TOOLTIP)}>
      <span
        className="inline-flex shrink-0"
        data-app-action-sidebar-thread-worktree-icon=""
        data-phase={location.phase}
      >
        <WorktreeStatusIcon className={worktreeIconClassName} />
      </span>
    </NodexTooltip>
  );
  if (location.kind === "local-worktree") {
    return (
      <span
        className={wrapperClassName}
        data-app-action-sidebar-thread-run-location="local-worktree"
      >
        {worktreeIcon}
      </span>
    );
  }

  return (
    <span
      className={wrapperClassName}
      data-app-action-sidebar-thread-run-location="remote-worktree"
    >
      <NodexTooltip tooltipContent={location.hostDisplayName?.trim() || location.hostId}>
        <span className="inline-flex shrink-0">
          <RemoteStatusIcon className={remoteIconClassName} />
        </span>
      </NodexTooltip>
      {worktreeIcon}
    </span>
  );
}

/** The elements that describe a row, or none. */
function describedBy(...ids: ReadonlyArray<string | null>): string | undefined {
  const present = ids.filter((id): id is string => id !== null);
  return present.length > 0 ? present.join(" ") : undefined;
}

type CodexSidebarThreadRowProps = {
  item: CodexSidebarThreadItem;
  /** Runtime-bound rows read live status and location from their execution owner. */
  runtime?: { readonly sessionId: string; readonly rootThreadId: string } | null;
  /** Live Session activity; tests inject an isolated store. */
  activityStore?: AgentRuntimeActivityStore;
  /** The Session's earliest-linked live Page; tests inject an isolated store. */
  linkedPageStore?: SessionLinkedPageStore;
  active: boolean;
  /** Grouped rows are nested under a Project; root lanes and Sections stay edge-aligned. */
  grouped?: boolean;
  contextMenuOpen?: boolean;
  archivePending?: boolean;
  hoverCardProjectLabel?: string | null;
  hoverCardBranchName?: string | null;
  hoverCardOpen?: boolean;
  onHoverCardOpenChange?: (open: boolean) => void;
  onSelect: () => void;
  onPreview?: () => void;
  onArchive?: (item: CodexSidebarThreadItem) => void | Promise<void>;
  /**
   * Settles the chat, or reopens one that is. A row that offers it shows it where Archive
   * would sit: settling a chat is the everyday gesture, and Archive stays in the chat's menu.
   */
  onToggleSettled?: (item: CodexSidebarThreadItem) => void | Promise<void>;
  /** Names where the chat belongs when its list spans Projects; it yields to the row's actions. */
  trailingLabel?: string | null;
  /**
   * Shows what the chat is about under its title, in this many lines: the Page's words when it
   * waits on the reader, then the approval it waits on, what its Agent said it would do, or its
   * latest reply.
   */
  previewLines?: 1 | 2;
  /** How long until the chat returns from its snooze, said at the row's end. */
  wakeLabel?: string | null;
  /** The row steps back: its chat returns later than the ones around it. */
  quiet?: boolean;
  onOpenContextMenu?: (item: CodexSidebarThreadItem, event: MouseEvent<HTMLElement>) => void;
  onRenameFromTitleDoubleClick?: (
    item: CodexSidebarThreadItem,
    event: MouseEvent<HTMLElement>,
  ) => void;
  onTogglePinned?: (item: CodexSidebarThreadItem) => void | Promise<void>;
  /** The Page's words for what waits on the reader, leading the preview: "Ready for your review". */
  turnLead?: PageTurnPhrase | null;
  /**
   * Accepts the work the chat's Page waits for the reader to review. It takes the place of
   * Settle: accepting the work settles its chat.
   */
  onAccept?: (item: CodexSidebarThreadItem) => void | Promise<void>;
  /** Sets the chat aside; offered on the reader's open chats that are not pinned. */
  onSnooze?: (item: CodexSidebarThreadItem, until: SnoozeEnd) => void | Promise<void>;
  /** A click in this chat's card set the chat aside: its card goes on to the next chat. */
  onPassCard?: (takeover: NodexHoverCardTakeover) => void;
  /** Where this row takes the card another chat passes on. */
  cardRelay?: SidebarCardRelay;
  /** Ends the chat's snooze early. */
  onWake?: (item: CodexSidebarThreadItem) => void | Promise<void>;
  snoozeShortcutLabel?: string;
  settleShortcutLabel?: string;
  onOpenProject?: () => void;
  onOpenLinkedPage?: (page: SessionLinkedPage) => void;
  onCreateLinkedPage?: () => void;
  linkedPageStatus?: LinkedPageStatusPort;
};

function settleActionLabel(intl: IntlShape, settled: boolean): string {
  return settled
    ? intl.formatMessage({ id: "workbench.codexSidebar.reopenChat", defaultMessage: "Reopen chat" })
    : intl.formatMessage({ id: "workbench.codexSidebar.settleChat", defaultMessage: "Settle" });
}

/** Names a row action above it, with its shortcut when the action has one for this chat. */
function SidebarRowActionTooltip({
  label,
  shortcutLabel,
  children,
}: {
  label: string;
  shortcutLabel?: string;
  children: ReactElement;
}) {
  return (
    <NodexTooltip tooltipContent={label} shortcutLabel={shortcutLabel} side="top">
      {children}
    </NodexTooltip>
  );
}

/** A row waiting for review widens its actions to fit Accept beside Snooze. */
const SIDEBAR_ROW_ACCEPT_ACTIONS_STYLE = {
  "--sidebar-row-actions-width": "5.5rem",
  "--sidebar-row-actions-slot": "5.25rem",
} as CSSProperties;

/** The decision a review asks for, in the same solid tone as Accept in the Inbox. */
const SIDEBAR_ROW_ACCEPT_BUTTON_CLASS = cn(
  NODEX_BUTTON_COLOR_CLASS.primary,
  "no-drag pointer-events-auto inline-flex h-5 shrink-0 cursor-interaction items-center rounded-md px-1.5 text-xs leading-none whitespace-nowrap focus-visible:ring-2 focus-visible:ring-token-focus-border focus-visible:outline-none",
);

export function CodexSidebarThreadRow(props: CodexSidebarThreadRowProps) {
  return props.runtime ? (
    <RuntimeCodexSidebarThreadRow {...props} runtime={props.runtime} />
  ) : (
    <UnboundCodexSidebarThreadRow {...props} />
  );
}

/**
 * A chat whose first message is still starting already reads as at work, so someone who moves on
 * right after sending can find it; Core names it by that message when it is sent. Once the chat is
 * bound, its Runtime row takes over.
 */
function UnboundCodexSidebarThreadRow(props: CodexSidebarThreadRowProps) {
  const starting = useFirstMessagePhase(props.item) !== null;
  return (
    <CodexSidebarThreadRowView
      {...props}
      live={projectSidebarThreadRowLiveView(props.item, starting ? STARTING_CHAT_FACTS : null)}
    />
  );
}

/** Where the chat's first message, sent from this window, is in starting; null once it failed. */
function useFirstMessagePhase(item: CodexSidebarThreadItem): OutgoingMessagePhase | null {
  const submission = useOutgoingMessage({
    projectId: item.projectId,
    sessionId: item.sessionId ?? null,
    threadId: null,
  });
  return submission && submission.phase !== "failed" ? submission.phase : null;
}

const STARTING_CHAT_FACTS: SidebarThreadRowRuntimeFacts = { indicator: "running", location: null };

/**
 * A Runtime row subscribes only to its own Session's activity and cached location. A first message
 * keeps reading as at work until its Run begins, so the row does not flicker as it binds.
 */
function RuntimeCodexSidebarThreadRow(
  props: CodexSidebarThreadRowProps & {
    runtime: NonNullable<CodexSidebarThreadRowProps["runtime"]>;
  },
) {
  const state = useRuntimeSessionLiveState(props.runtime, props.activityStore);
  const sideChatWorking = useSideChatWorking(props.runtime.sessionId, props.activityStore);
  const starting = firstMessageAwaitsRun(useFirstMessagePhase(props.item), state.activity);
  const live = projectSidebarThreadRowLiveView(props.item, {
    indicator: starting ? "running" : runtimeSessionLiveIndicator(state.activity),
    sideChatWorking,
    location: state.location,
    readback: activeRunReadback(state.activity),
    approvalPrompt: state.activity?.approvalPrompt ?? null,
    usageLimitWait: state.activity?.usageLimitWait ?? null,
  });
  return props.previewLines ? (
    <ReplyPreviewCodexSidebarThreadRow {...props} live={live} />
  ) : (
    <CodexSidebarThreadRowView {...props} live={live} />
  );
}

/** Only a row that previews reads its chat's reply; the Agent Runtime holds it. */
function ReplyPreviewCodexSidebarThreadRow(
  props: CodexSidebarThreadRowProps & {
    runtime: NonNullable<CodexSidebarThreadRowProps["runtime"]>;
    live: SidebarThreadRowLiveView;
  },
) {
  const reply = useChatReplyPreview(
    props.item.sessionId ?? props.runtime.sessionId,
    props.item.attentionAt ?? props.item.recencyAt ?? 0,
  );
  return <CodexSidebarThreadRowView {...props} reply={reply} />;
}

function CodexSidebarThreadRowView({
  live,
  runtime,
  activityStore,
  active,
  grouped = false,
  contextMenuOpen = false,
  archivePending = false,
  hoverCardProjectLabel,
  hoverCardBranchName,
  hoverCardOpen,
  onHoverCardOpenChange,
  onSelect,
  onPreview,
  onArchive,
  onToggleSettled,
  trailingLabel,
  previewLines,
  wakeLabel = null,
  quiet = false,
  reply = null,
  onOpenContextMenu,
  onRenameFromTitleDoubleClick,
  onTogglePinned,
  onSnooze,
  onPassCard,
  cardRelay,
  onWake,
  snoozeShortcutLabel,
  settleShortcutLabel,
  turnLead,
  onAccept,
  linkedPageStore,
  linkedPageStatus,
  onOpenProject,
  onOpenLinkedPage,
  onCreateLinkedPage,
}: CodexSidebarThreadRowProps & {
  live: SidebarThreadRowLiveView;
  /** The chat's latest reply, read by rows that preview; native Threads keep their own. */
  reply?: string | null;
}) {
  const intl = useIntl();
  const item = live.item;
  const linkedPage = useSessionLinkedPage(item.sessionId, linkedPageStore);
  const linkedPageResolved = useSessionLinkedPageResolved(item.sessionId, linkedPageStore);
  const canOpenContextMenu = !item.disabled && Boolean(onOpenContextMenu);
  // A usage wait keeps its Run: the row leads with the wait and keeps what the Run is about.
  const waitPreview = !live.waiting
    ? null
    : live.usageLimitWait
      ? { phrase: usageLimitWaitPhrase(live.usageLimitWait.until), summary: live.readback }
      : item.wait
        ? { phrase: chatWaitPhrase(item.wait), summary: item.wait.summary }
        : null;
  const previewText = previewLines
    ? resolveSidebarChatPreview({
        turn: turnLead?.text ?? null,
        needsApproval: live.needsApproval === true,
        approvalPrompt: live.approvalPrompt,
        readback: live.usageLimitWait ? null : live.readback,
        wait: waitPreview,
        reply,
      })
    : null;
  // A Page's words keep their own tone; a Wait is work in progress, said quietly.
  const leadTone = turnLead ? turnLead.tone : waitPreview ? "quiet" : "attention";
  const previewId = useId();
  const showSettleAction = !item.disabled && Boolean(onToggleSettled);
  const showArchiveAction = !item.disabled && Boolean(onArchive) && !showSettleAction;
  const showEndAction = showSettleAction || showArchiveAction;
  const settled = item.settledAt != null;
  // Work waiting for the reader's review is decided here, so the row offers Accept by name.
  const accepts = !settled && Boolean(onAccept);
  // A shortcut acts on the chat on screen, so only that chat's actions name theirs.
  const shortcutOnScreen = (label: string | undefined) => (active ? label : undefined);
  const showPinSlot = !item.disabled && Boolean(onTogglePinned);
  const pinButtonLabel = item.pinned
    ? intl.formatMessage({ id: "workbench.codexSidebar.unpinChat", defaultMessage: "Unpin chat" })
    : intl.formatMessage({ id: "workbench.codexSidebar.pinChat", defaultMessage: "Pin chat" });
  const title = presentSessionTitle(item.title, intl);
  const archiveDisabled = item.disabled || archivePending;
  const { running, needsAttention } = live;
  const draftExcerpt = useSessionComposerDraftExcerpt(item.sessionId);
  // An unread chat back from its snooze says so; with nothing live, a chat rests on what its
  // person left behind: a draft, then a snooze.
  // A row that names when its chat returns needs no second mark for the snooze.
  const wake =
    wakeLabel && item.snooze ? { label: wakeLabel, at: item.snooze.until ?? undefined } : null;
  const status = resolveSidebarRowGlyph({
    live: live.status,
    wokeAt: item.wokeAt,
    hasDraft: draftExcerpt !== null,
    snoozed: !wake && item.snooze !== null,
  });
  // Otherwise a settled chat rests on its linked Page's status.
  const pageStatus = status ? null : (linkedPage?.status ?? null);
  // The trailing slot shows one status; the description keeps every fact it can hide.
  const statusDescriptionText = [
    needsAttention
      ? live.needsApproval
        ? sessionLiveIndicatorLabel("approval", intl)
        : sessionLiveIndicatorLabel("waiting", intl)
      : null,
    !needsAttention && item.unread
      ? intl.formatMessage({ id: "workbench.codexSidebar.unread", defaultMessage: "Unread" })
      : null,
    live.sideChatWorking && live.status !== "sideChat" ? sideChatWorkingLabel(intl) : null,
    draftExcerpt !== null
      ? intl.formatMessage({
          id: "workbench.codexSidebar.unsentDraft",
          defaultMessage: "Unsent draft",
        })
      : null,
    item.snooze ? describeChatSnoozeAbsolute(item.snooze.until, intl.locale) : null,
    pageStatus
      ? intl.formatMessage(
          { id: "workbench.codexSidebar.pageStatus", defaultMessage: "Page status: {status}" },
          { status: pageStatus.label },
        )
      : null,
  ]
    .filter((part): part is string => part !== null)
    .join(", ");
  const statusDescription = statusDescriptionText || null;
  const statusDescriptionId = useId();
  const titleId = useId();
  const showRestingPinnedButton = showPinSlot && item.pinned;
  // An open chat offers Snooze, on its row where an unpinned row used to offer Pin and in its hover
  // card; pinning lives in its menu.
  const snoozable = !item.disabled && Boolean(onSnooze) && !item.pinned && !settled;
  const showRailPinSlot = showPinSlot && !showRestingPinnedButton && !snoozable;
  const showActionRail = showRailPinSlot || snoozable || showEndAction;
  const [snoozeMenuOpen, setSnoozeMenuOpen] = useState(false);
  const actionsOpen = contextMenuOpen || snoozeMenuOpen;
  // The system draws the row's own menu, so nothing else tells a peeking sidebar it is open.
  useNodexFloatingLayerHold(contextMenuOpen);
  // What rests at the row's end makes way for its actions.
  const yieldsToActions = cn(
    showActionRail &&
      "group-focus-visible:hidden group-has-[:focus-visible]:hidden group-hover:hidden",
    actionsOpen && "hidden",
  );
  const trailingStatusClassName = cn("flex shrink-0", yieldsToActions);
  const [internalHoverCardOpen, setInternalHoverCardOpen] = useState(false);
  const [cardTakeover, setCardTakeover] = useState<NodexHoverCardTakeover | null>(null);
  const [lazyBranchName, setLazyBranchName] = useState<string | null>(null);
  const resolvedHoverCardOpen = hoverCardOpen ?? internalHoverCardOpen;
  const normalizedHoverCardCwd = item.cwd?.trim() ?? "";
  const resolvedHoverCardBranchName = hoverCardBranchName ?? lazyBranchName;

  const [branchInput, setBranchInput] = useState({
    hoverCardBranchName,
    normalizedHoverCardCwd,
    resolvedHoverCardOpen,
  });
  if (
    branchInput.hoverCardBranchName !== hoverCardBranchName ||
    branchInput.normalizedHoverCardCwd !== normalizedHoverCardCwd ||
    branchInput.resolvedHoverCardOpen !== resolvedHoverCardOpen
  ) {
    setBranchInput({ hoverCardBranchName, normalizedHoverCardCwd, resolvedHoverCardOpen });
    setLazyBranchName(null);
  }
  useEffect(() => {
    if (hoverCardBranchName !== undefined || !resolvedHoverCardOpen || !normalizedHoverCardCwd)
      return;

    let cancelled = false;
    void getGitWorkerClient()
      .request({
        method: "branch-metadata",
        params: { cwd: normalizedHoverCardCwd },
      })
      .then((state) => {
        if (cancelled) return;
        const branch =
          typeof (state as { currentBranch?: unknown }).currentBranch === "string"
            ? (state as { currentBranch: string }).currentBranch
            : null;
        setLazyBranchName(normalizeSidebarHoverCardText(branch));
      })
      .catch(() => {
        if (!cancelled) setLazyBranchName(null);
      });

    return () => {
      cancelled = true;
    };
  }, [hoverCardBranchName, normalizedHoverCardCwd, resolvedHoverCardOpen]);

  const handleHoverCardOpenChange = (nextOpen: boolean) => {
    if (hoverCardOpen === undefined) setInternalHoverCardOpen(nextOpen);
    if (!nextOpen) setCardTakeover(null);
    onHoverCardOpenChange?.(nextOpen);
  };
  // Only a chat that can be snoozed in turn takes the card; on any other it would be in the way.
  const takeCard = useEffectEvent((takeover: NodexHoverCardTakeover) => {
    if (!snoozable || item.snooze || actionsOpen) return;
    setCardTakeover(takeover);
    handleHoverCardOpenChange(true);
  });
  useEffect(
    () => cardRelay?.join(item.key, (takeover) => takeCard(takeover)),
    [cardRelay, item.key],
  );
  const handleTogglePinnedClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    void onTogglePinned?.(item);
  };

  const row = (
    <div
      style={accepts ? SIDEBAR_ROW_ACCEPT_ACTIONS_STYLE : undefined}
      data-app-action-sidebar-thread-active={String(active)}
      data-app-action-sidebar-thread-grouped={String(grouped)}
      data-app-action-sidebar-thread-host-id={item.hostId}
      data-app-action-sidebar-thread-id={item.threadId}
      data-app-action-sidebar-thread-kind={item.kind}
      data-app-action-sidebar-thread-pinned={String(item.pinned)}
      data-app-action-sidebar-thread-running={String(running)}
      data-app-action-sidebar-thread-unread={String(item.unread)}
      data-app-action-sidebar-thread-settled={String(settled)}
      data-app-action-sidebar-thread-row=""
      data-app-action-sidebar-thread-title={title}
      className={cn(
        CODEX_SIDEBAR_THREAD_ROW_CLASS,
        previewText && "h-auto",
        active && "bg-token-list-hover-background",
        actionsOpen && "bg-token-list-hover-background",
      )}
      role="button"
      tabIndex={0}
      aria-current={active ? "page" : undefined}
      aria-disabled={item.disabled || undefined}
      aria-labelledby={titleId}
      aria-describedby={describedBy(
        statusDescription ? statusDescriptionId : null,
        previewText ? previewId : null,
      )}
      onPointerEnter={() => {
        if (!item.disabled) onPreview?.();
      }}
      onFocus={() => {
        if (!item.disabled) onPreview?.();
      }}
      onClick={(event) => {
        if (!isEventWithinCurrentTarget(event)) return;
        onSelect();
      }}
      onContextMenu={(event) => {
        if (!canOpenContextMenu || !isEventWithinCurrentTarget(event)) return;
        event.preventDefault();
        onOpenContextMenu?.(item, event);
      }}
      onDoubleClick={(event) => {
        if (!isEventWithinCurrentTarget(event)) return;
        onRenameFromTitleDoubleClick?.(item, event);
      }}
      onKeyDown={(event) => {
        if (!isEventWithinCurrentTarget(event)) return;
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        onSelect();
      }}
    >
      {statusDescription ? (
        <span id={statusDescriptionId} className="sr-only">
          {statusDescription}
        </span>
      ) : null}
      <div className="contents">
        <div
          className={cn(
            "flex w-full items-center px-row-x text-sm leading-4",
            // Under a preview the title keeps the height of a one-line row.
            previewText ? "h-[calc(var(--height-token-nav-row)-2*var(--padding-row-y))]" : "h-full",
          )}
        >
          {/* Nested rows keep the Project's leading column so titles align under its name. */}
          {grouped ? <div className="w-4 shrink-0" aria-hidden="true" /> : null}
          <div
            className={cn("flex min-w-0 flex-1 items-center", grouped && "ml-1.5 pl-0.5")}
            data-app-action-sidebar-thread-main=""
          >
            <div
              className={cn(
                "flex min-w-0 flex-1 self-stretch items-center gap-1 text-base leading-5",
                // A quiet row comes forward under the pointer and while it is on screen.
                quiet && !active
                  ? "text-token-description-foreground group-hover:text-token-foreground group-focus-visible:text-token-foreground"
                  : "text-token-foreground",
              )}
              data-thread-title-trigger="true"
            >
              <span
                id={titleId}
                className="min-w-0 flex-1 truncate-fade select-none"
                data-thread-title="true"
                draggable={false}
              >
                {title}
              </span>
              {trailingLabel ? (
                // The Project keeps its whole name up to two fifths of the row; the title takes the rest.
                <span
                  className={cn(
                    "max-w-[40%] shrink-0 truncate-fade text-sm text-token-description-foreground select-none",
                    showActionRail &&
                      "group-focus-visible:hidden group-has-[:focus-visible]:hidden group-hover:hidden",
                    actionsOpen && "hidden",
                  )}
                  data-app-action-sidebar-thread-trailing-label=""
                >
                  {trailingLabel}
                </span>
              ) : null}
            </div>
            <CodexSidebarThreadRunLocationGlyph
              item={item}
              hideForActions={showActionRail}
              forceHidden={actionsOpen}
            />
            <div
              className={cn(
                // Every 20px slot here centers 14px from the row's end, under the hover actions.
                "-me-1 ms-[3px] flex items-center justify-end gap-1 group-focus-visible:min-w-(--sidebar-row-actions-slot,3rem) group-hover:min-w-(--sidebar-row-actions-slot,3rem) group-has-[:focus-visible]:min-w-(--sidebar-row-actions-slot,3rem)",
                // Rows that name their Project keep the slot, so the names share one edge; a
                // return time takes the slot's place.
                (status || pageStatus || (trailingLabel && !wake)) && "min-w-7.5",
                actionsOpen && "min-w-(--sidebar-row-actions-slot,3rem)",
                // The resting pin stays interactive beside the overlaid archive action.
                showRestingPinnedButton &&
                  showEndAction &&
                  "group-hover:pr-7 group-focus-visible:pr-7 group-has-[:focus-visible]:pr-7",
                showRestingPinnedButton && showEndAction && actionsOpen && "pr-7",
              )}
            >
              {showRestingPinnedButton ? (
                <SidebarRowActionTooltip label={pinButtonLabel}>
                  <button
                    type="button"
                    aria-label={pinButtonLabel}
                    className={CODEX_SIDEBAR_THREAD_ACTION_BUTTON_CLASS}
                    data-state={contextMenuOpen ? "open" : "closed"}
                    data-app-action-sidebar-thread-resting-pin=""
                    data-app-action-sidebar-thread-pin-session=""
                    data-app-action-sidebar-thread-pin-slot=""
                    {...CODEX_SIDEBAR_ROW_ACTIONS_BOUNDARY}
                    onClick={handleTogglePinnedClick}
                  >
                    <SessionPinFilledIcon />
                  </button>
                </SidebarRowActionTooltip>
              ) : null}
              {wake ? (
                // The row's description names the return in full; this is its glance. The icon
                // keeps the time apart from the Project's name beside it.
                <time
                  aria-hidden="true"
                  dateTime={wake.at}
                  className={cn(
                    "flex shrink-0 items-center gap-1 pe-1 text-xs leading-5 whitespace-nowrap text-token-description-foreground tabular-nums select-none",
                    yieldsToActions,
                  )}
                  data-app-action-sidebar-thread-wake=""
                >
                  <SnoozeIcon className="icon-2xs shrink-0" />
                  {wake.at ? wake.label : <NoReturnIcon className="icon-xs" />}
                </time>
              ) : null}
              {status ? (
                <span
                  className={trailingStatusClassName}
                  data-app-action-sidebar-thread-status={status}
                >
                  <SidebarStatusIndicator
                    status={status}
                    {...(waitPreview ? { label: waitPreview.phrase } : {})}
                  />
                </span>
              ) : null}
              {pageStatus ? (
                <span
                  className={trailingStatusClassName}
                  data-app-action-sidebar-thread-page-status={pageStatus.optionId}
                >
                  <span
                    role="img"
                    aria-label={intl.formatMessage(
                      {
                        id: "workbench.codexSidebar.pageStatus",
                        defaultMessage: "Page status: {status}",
                      },
                      { status: pageStatus.label },
                    )}
                    className="flex size-5 shrink-0 items-center justify-center"
                  >
                    <StatusIcon statusId={pageStatus.optionId} className="size-3" />
                  </span>
                </span>
              ) : null}
            </div>
          </div>
        </div>
        {previewText ? (
          // Both lines are reserved whenever the chat says something, so rows line up.
          <span
            id={previewId}
            className={cn(
              "px-row-x text-xs leading-4 break-words text-token-description-foreground select-none",
              // A Page's words alone need one line; what the chat said may take two.
              previewLines === 2 && previewText.text
                ? "line-clamp-2 min-h-8"
                : "line-clamp-1 min-h-4",
              grouped && "ps-[calc(var(--padding-row-x)+1.5rem)]",
            )}
            data-app-action-sidebar-thread-preview=""
          >
            {previewText.lead ? (
              <span className={cn("font-medium", PAGE_TURN_TONE_CLASS_NAME[leadTone])}>
                {previewText.lead}
              </span>
            ) : null}
            {previewText.lead && previewText.text ? " · " : null}
            {previewText.text}
          </span>
        ) : null}
        {showActionRail ? (
          <div
            className={cn(
              CODEX_SIDEBAR_THREAD_ACTION_RAIL_CLASS,
              // The actions stay on the title line when a preview sits under it.
              previewText && "h-[var(--height-token-nav-row)]",
              actionsOpen && "opacity-100",
            )}
            data-state={actionsOpen ? "open" : "closed"}
            data-app-action-sidebar-thread-action-rail=""
            {...CODEX_SIDEBAR_ROW_ACTIONS_BOUNDARY}
          >
            {showRailPinSlot ? (
              <div
                className="flex h-5 w-5 shrink-0 items-center justify-center"
                data-app-action-sidebar-thread-pin-slot=""
              >
                <SidebarRowActionTooltip label={pinButtonLabel}>
                  <button
                    type="button"
                    aria-label={pinButtonLabel}
                    className={cn(
                      CODEX_SIDEBAR_THREAD_ACTION_BUTTON_CLASS,
                      !item.pinned &&
                        "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 group-has-[:focus-visible]:opacity-100 data-[state=open]:opacity-100",
                    )}
                    data-state={contextMenuOpen ? "open" : "closed"}
                    data-app-action-sidebar-thread-pin-session=""
                    onClick={handleTogglePinnedClick}
                  >
                    {item.pinned ? <SessionPinFilledIcon /> : <SessionPinIcon />}
                  </button>
                </SidebarRowActionTooltip>
              </div>
            ) : null}
            {snoozable ? (
              <SnoozeMenu
                label={intl.formatMessage({
                  id: "workbench.codexSidebar.snoozeChat",
                  defaultMessage: "Snooze",
                })}
                shortcutLabel={shortcutOnScreen(snoozeShortcutLabel)}
                current={item.snooze?.until}
                onChoose={(until) => void onSnooze?.(item, until)}
                onUntilWoken={() => void onSnooze?.(item, null)}
                onWake={item.snooze && onWake ? () => void onWake(item) : undefined}
                onOpenChange={setSnoozeMenuOpen}
                trigger={
                  <button
                    type="button"
                    aria-label={intl.formatMessage({
                      id: "workbench.codexSidebar.snoozeChat",
                      defaultMessage: "Snooze",
                    })}
                    className={CODEX_SIDEBAR_THREAD_ACTION_BUTTON_CLASS}
                    data-app-action-sidebar-thread-snooze=""
                  >
                    <SnoozeIcon />
                  </button>
                }
              />
            ) : null}
            {showSettleAction && accepts ? (
              <SidebarRowActionTooltip
                label={intl.formatMessage({
                  id: "workbench.codexSidebar.acceptWorkTooltip",
                  defaultMessage: "Accept the work and settle the chat",
                })}
              >
                <button
                  type="button"
                  className={SIDEBAR_ROW_ACCEPT_BUTTON_CLASS}
                  data-app-action-sidebar-thread-accept=""
                  onClick={() => void onAccept?.(item)}
                >
                  {intl.formatMessage({
                    id: "workbench.codexSidebar.accept",
                    defaultMessage: "Accept",
                  })}
                </button>
              </SidebarRowActionTooltip>
            ) : showSettleAction ? (
              <SidebarRowActionTooltip
                label={settleActionLabel(intl, settled)}
                shortcutLabel={shortcutOnScreen(settleShortcutLabel)}
              >
                <button
                  type="button"
                  aria-label={settleActionLabel(intl, settled)}
                  // A chat stopped on its person cannot be settled until they answer it.
                  disabled={!settled && needsAttention}
                  className={CODEX_SIDEBAR_THREAD_ACTION_BUTTON_CLASS}
                  data-app-action-sidebar-thread-settled={String(settled)}
                  onClick={() => void onToggleSettled?.(item)}
                >
                  {settled ? <UndoIcon /> : <CheckmarkIcon />}
                </button>
              </SidebarRowActionTooltip>
            ) : null}
            {showArchiveAction ? (
              <SidebarRowActionTooltip
                label={intl.formatMessage({
                  id: "workbench.codexSidebar.archiveChat",
                  defaultMessage: "Archive chat",
                })}
              >
                <button
                  type="button"
                  aria-label={intl.formatMessage({
                    id: "workbench.codexSidebar.archiveChat",
                    defaultMessage: "Archive chat",
                  })}
                  disabled={archiveDisabled}
                  className={CODEX_SIDEBAR_THREAD_ACTION_BUTTON_CLASS}
                  data-app-action-sidebar-thread-archive=""
                  onClick={() => void onArchive?.(item)}
                >
                  <ArchiveIcon />
                </button>
              </SidebarRowActionTooltip>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );

  return (
    <div className="after:block after:h-px after:content-[''] last:after:hidden" role="listitem">
      <NodexHoverCard
        ariaLabel={intl.formatMessage(
          { id: "workbench.codexSidebar.chatDetails", defaultMessage: "Chat details for {title}" },
          { title },
        )}
        contentStyle={THREAD_HOVER_CARD_SURFACE_STYLE}
        hoverCardContent={
          <CodexSidebarThreadHoverCard
            item={item}
            runtime={runtime}
            indicator={live.indicator}
            activityStore={activityStore}
            waiting={needsAttention}
            readback={live.readback}
            wait={live.waiting && !live.usageLimitWait ? item.wait : null}
            usageLimitWait={live.waiting ? live.usageLimitWait : null}
            draftExcerpt={draftExcerpt}
            linkedPage={linkedPage}
            linkedPageResolved={linkedPageResolved}
            linkedPageStatus={linkedPageStatus}
            projectLabel={hoverCardProjectLabel}
            branchName={resolvedHoverCardBranchName}
            onRenameFromTitleClick={onRenameFromTitleDoubleClick}
            onOpenProject={
              onOpenProject
                ? () => {
                    handleHoverCardOpenChange(false);
                    onOpenProject();
                  }
                : undefined
            }
            onOpenLinkedPage={
              onOpenLinkedPage
                ? (page) => {
                    handleHoverCardOpenChange(false);
                    onOpenLinkedPage(page);
                  }
                : undefined
            }
            onCreateLinkedPage={
              onCreateLinkedPage
                ? () => {
                    if (active) handleHoverCardOpenChange(false);
                    onCreateLinkedPage();
                  }
                : undefined
            }
            onSnooze={
              snoozable
                ? (until, takeover) => {
                    if (takeover) onPassCard?.(takeover);
                    handleHoverCardOpenChange(false);
                    void onSnooze?.(item, until);
                  }
                : undefined
            }
            onWake={
              snoozable && item.snooze && onWake
                ? () => {
                    handleHoverCardOpenChange(false);
                    void onWake(item);
                  }
                : undefined
            }
          />
        }
        // A row's open menu owns the moment; its details wait until the menu closes.
        disabled={item.disabled || actionsOpen}
        open={resolvedHoverCardOpen}
        takeover={cardTakeover}
        onOpenChange={handleHoverCardOpenChange}
      >
        {row}
      </NodexHoverCard>
    </div>
  );
}

type CodexSidebarActionButtonProps = Omit<ComponentPropsWithoutRef<"button">, "children"> & {
  label: string;
  children: ReactNode;
};

export const CodexSidebarActionButton = forwardRef<
  HTMLButtonElement,
  CodexSidebarActionButtonProps
>(function CodexSidebarActionButton(
  {
    label,
    title,
    children,
    onClick,
    onPointerDown,
    onMouseDown,
    onKeyDown,
    className,
    ...buttonProps
  },
  ref,
) {
  return (
    <NodexTooltip delayOpen tooltipContent={title ?? label} side="right">
      <button
        {...buttonProps}
        ref={ref}
        type="button"
        className={cn(CODEX_SIDEBAR_SECTION_ACTION_BUTTON_CLASS, className)}
        aria-label={label}
        onPointerDown={(event) => {
          stopCodexSidebarRowActionPropagation(event);
          onPointerDown?.(event);
        }}
        onMouseDown={(event) => {
          stopCodexSidebarRowActionPropagation(event);
          onMouseDown?.(event);
        }}
        onKeyDown={(event) => {
          keepActivationKeys(event);
          onKeyDown?.(event);
        }}
        onClick={(event) => {
          event.stopPropagation();
          onClick?.(event);
        }}
      >
        {children}
      </button>
    </NodexTooltip>
  );
});

export function resolveCodexNewChatShortcutLabel() {
  return isMacPlatform() ? "⌘N" : "Ctrl+N";
}

export function resolveCodexInboxShortcutLabel() {
  return isMacPlatform() ? "⇧⌘D" : "Ctrl+Shift+D";
}

export function resolveCodexPageSearchShortcutLabel() {
  return isMacPlatform() ? "⌘P" : "Ctrl+P";
}
