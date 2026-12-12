import { FormattedMessage, useIntl } from "@/lib/i18n";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import {
  ArchiveIcon,
  AutomationMoreIcon,
  AutomationPauseIcon,
  AutomationResumeIcon,
  AutomationRunNowIcon,
  ChevronRightIcon,
  DeleteIcon,
  EditIcon,
  FilterIcon,
  InboxIcon,
  PermissionFullAccessWarningIcon,
  PlusIcon,
  SettingsSearchIcon,
} from "@/components/shared/icons";
import {
  NodexDropdownItem,
  NodexDropdownMenu,
  NodexDropdownSectionLabel,
  NodexDropdownSelectedIcon,
  NodexDropdownSeparator,
} from "@/components/ui/dropdown";
import {
  NodexDialog,
  NodexDialogAction,
  NodexDialogContent,
  NodexDialogDescription,
  NodexDialogFooter,
  NodexDialogFrame,
  NodexDialogHeader,
  NodexDialogTitle,
} from "@/components/ui/dialog";
import { NodexTooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { formatCompactRelativeTime } from "@/lib/compact-relative-time";
import { resolveSidebarRowStatus } from "@/lib/sidebar-status";
import { SidebarStatusIndicator } from "@/components/workbench/sidebar-status-indicator";
import type { Automation } from "@/lib/types";
import { useAutomationHistoryQuery } from "@/lib/use-automations-query";
import { formatAutomationFailure } from "../../../shared/automation-failure";
import { OccurrenceGlyph } from "./automation-run-history";
import {
  CODEX_SIDEBAR_THREAD_ROW_CLASS,
  CodexSidebarSection,
} from "@/components/workbench/codex-sidebar";
import {
  SIDEBAR_NEW_CHAT_ROW_CLASS,
  SIDEBAR_SCROLL_AREA_CLASS,
  WorkbenchSidebarHeader,
  useSidebarScrollChrome,
} from "@/components/workbench/sidebar-new-chat-controls";
import {
  WORKBENCH_SIDEBAR_ROW_METRICS_CLASS,
  WorkbenchSidebarFrame,
  type WorkbenchSidebarFrameProps,
} from "@/components/workbench/workbench-sidebar-frame";
import {
  ALL_AUTOMATION_STATUSES,
  buildAutomationRows,
  buildAutomationRunRows,
  type AutomationRunRowModel,
  type AutomationStatusFilter,
  type AutomationRowModel,
} from "./automation-model";
import type { Automations } from "./use-automations";

/** The Automations sidebar's tasks and what it asks of its route. */
export interface AutomationsSidebarNavigation {
  readonly tasks: Automations;
  readonly selectedTaskId: string | null;
  readonly activeRunSessionId: string | null;
  readonly onSelectTask: (task: Automation) => void;
  readonly onOpenRun: (task: Automation, run: AutomationRunRowModel) => void;
  /** Opens the Inbox holding a task's waiting run: a Project's, or the Library's when null. */
  readonly onOpenInbox: (projectId: string | null) => void;
  readonly onCreateTask: () => void;
  readonly onEditTask: (task: Automation) => void;
  readonly onTaskDeleted: (task: Automation) => void;
}

const SEARCH_FIELD_ID = "automations-sidebar-search";
const RUN_PAGE_SIZE = 5;
const ROW_ACTION_BUTTON_CLASS =
  "no-drag flex size-6 cursor-interaction items-center justify-center rounded-md text-token-text-tertiary hover:bg-token-foreground/5 hover:text-token-foreground data-[state=open]:bg-token-foreground/5";

function TaskActionsMenu({
  task,
  tasks,
  onEditTask,
  onRequestDelete,
  onOpenChange,
}: {
  task: Automation;
  tasks: Automations;
  onEditTask: (task: Automation) => void;
  onRequestDelete: (task: Automation) => void;
  onOpenChange: (open: boolean) => void;
}) {
  const intl = useIntl();
  const paused = task.status === "PAUSED";
  const busy = tasks.pendingTaskId === task.id;
  return (
    <NodexDropdownMenu
      align="start"
      contentWidth="menu"
      onOpenChange={onOpenChange}
      triggerTooltipContent="More automation actions"
      triggerButton={
        <button
          type="button"
          aria-label={intl.formatMessage({
            id: "automations.automationsSidebar.moreAutomationActions",
            defaultMessage: "More automation actions",
          })}
          className={ROW_ACTION_BUTTON_CLASS}
        >
          <AutomationMoreIcon className="icon-xs" />
        </button>
      }
    >
      <NodexDropdownItem
        disabled={busy}
        leftSlot={paused ? <AutomationResumeIcon /> : <AutomationPauseIcon />}
        onSelect={() => void tasks.setTaskStatus(task, paused ? "ACTIVE" : "PAUSED")}
      >
        {paused
          ? intl.formatMessage({
              id: "automations.automationsSidebar.resume",
              defaultMessage: "Resume",
            })
          : intl.formatMessage({
              id: "automations.automationsSidebar.pause",
              defaultMessage: "Pause",
            })}
      </NodexDropdownItem>
      {task.trigger.kind === "clock" ? (
        <NodexDropdownItem
          disabled={busy}
          leftSlot={<AutomationRunNowIcon />}
          onSelect={() => void tasks.runNow(task)}
        >
          <FormattedMessage id="automations.automationsSidebar.runNow" defaultMessage="Run now" />
        </NodexDropdownItem>
      ) : null}
      <NodexDropdownItem leftSlot={<EditIcon />} onSelect={() => onEditTask(task)}>
        <FormattedMessage id="automations.automationsSidebar.edit" defaultMessage="Edit" />
      </NodexDropdownItem>
      <NodexDropdownSeparator />
      <NodexDropdownItem
        disabled={busy}
        leftSlot={<DeleteIcon />}
        tone="danger"
        onSelect={() => onRequestDelete(task)}
      >
        <FormattedMessage id="automations.automationsSidebar.delete" defaultMessage="Delete" />
      </NodexDropdownItem>
    </NodexDropdownMenu>
  );
}

function StatusSlot({
  running,
  unread,
  waiting = false,
  failing = null,
}: {
  running: boolean;
  unread: boolean;
  /** A run is waiting for the user in the Inbox. */
  waiting?: boolean;
  /** Why its last run failed, while its Problem is open. */
  failing?: string | null;
}) {
  const intl = useIntl();
  if (failing && !running)
    return (
      <NodexTooltip tooltipContent={failing} side="bottom">
        <span role="img" aria-label={failing} className="inline-flex">
          <PermissionFullAccessWarningIcon className="icon-xs text-warning" />
        </span>
      </NodexTooltip>
    );
  const status = resolveSidebarRowStatus({
    unread,
    running,
    background: false,
    needsAttention: waiting,
  });
  if (!status) return null;
  return (
    <SidebarStatusIndicator
      status={status}
      label={
        status === "attention"
          ? intl.formatMessage({
              id: "automations.automationsSidebar.waitingInInbox",
              defaultMessage: "Waiting in Inbox",
            })
          : status === "unread"
            ? intl.formatMessage({
                id: "automations.automationsSidebar.unread",
                defaultMessage: "Unread",
              })
            : undefined
      }
    />
  );
}

/** A folder's first row while a due run waits in the Inbox for the user. */
function WaitingRunRow({ onOpen }: { onOpen: () => void }) {
  return (
    <div role="listitem">
      <div
        role="button"
        tabIndex={0}
        className={cn(CODEX_SIDEBAR_THREAD_ROW_CLASS, "flex items-center gap-2 ps-7 pe-row-x")}
        onClick={onOpen}
        onKeyDown={(event) => activateOnKey(event, onOpen)}
      >
        <InboxIcon className="icon-xs shrink-0 text-token-description-foreground" />
        <span className="min-w-0 flex-1 truncate text-base leading-5 text-token-foreground">
          <FormattedMessage
            id="automations.automationsSidebar.waitingInInbox"
            defaultMessage="Waiting in Inbox"
          />
        </span>
        <StatusSlot running={false} unread={false} waiting />
      </div>
    </div>
  );
}

function activateOnKey(event: KeyboardEvent<HTMLElement>, action: () => void) {
  if (event.key !== "Enter" && event.key !== " ") return;
  event.preventDefault();
  action();
}

function AutomationRunRow({
  run,
  active,
  onOpen,
  onArchive,
}: {
  run: AutomationRunRowModel;
  active: boolean;
  onOpen: () => void;
  onArchive: () => void;
}) {
  const intl = useIntl();
  const failed = run.outcome === "did_not_start" || run.outcome === "failed";
  return (
    <div role="listitem" className="group/run relative" data-occurrence-outcome={run.outcome}>
      <div
        role="button"
        tabIndex={0}
        aria-current={active ? "page" : undefined}
        className={cn(
          CODEX_SIDEBAR_THREAD_ROW_CLASS,
          "flex items-center gap-2 ps-7 pe-row-x",
          active && "bg-token-list-hover-background",
        )}
        onClick={onOpen}
        onKeyDown={(event) => activateOnKey(event, onOpen)}
      >
        {run.isRunning || run.isUnread ? null : (
          <OccurrenceGlyph
            outcome={run.outcome}
            className={cn("icon-2xs", failed ? "text-danger" : "text-token-description-foreground")}
          />
        )}
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-base leading-5",
            failed
              ? "text-danger"
              : run.isQuiet
                ? "text-token-text-secondary"
                : "text-token-foreground",
          )}
          data-run-quiet={run.isQuiet || undefined}
        >
          {run.title}
        </span>
        <span className="flex shrink-0 items-center gap-1.5 group-hover/run:hidden group-focus-within/run:hidden">
          {run.isRunning ? null : (
            <time
              className="text-xs text-token-description-foreground tabular-nums"
              dateTime={new Date(run.at).toISOString()}
            >
              {formatCompactRelativeTime(run.at)}
            </time>
          )}
          <StatusSlot running={run.isRunning} unread={run.isUnread} />
        </span>
      </div>
      {run.isRunning || run.outcome === "waiting" ? null : (
        <button
          type="button"
          aria-label={intl.formatMessage({
            id: "automations.automationsSidebar.archiveRun",
            defaultMessage: "Archive run",
          })}
          className={cn(
            ROW_ACTION_BUTTON_CLASS,
            "absolute end-1 top-1/2 hidden -translate-y-1/2 group-hover/run:flex group-focus-within/run:flex",
          )}
          onClick={onArchive}
        >
          <ArchiveIcon className="icon-xs" />
        </button>
      )}
    </div>
  );
}

/** An open folder's runs, read from the Automation's own history a page at a time. */
function AutomationRunRows({
  row,
  tasks,
  activeRunSessionId,
  onOpenAutomation,
  onOpenRun,
  onOpenInbox,
}: {
  row: AutomationRowModel;
  tasks: Automations;
  activeRunSessionId: string | null;
  /** Opens the Automation's page, where a run that never reached a chat explains itself. */
  onOpenAutomation: () => void;
  onOpenRun: (run: AutomationRunRowModel) => void;
  onOpenInbox: () => void;
}) {
  const intl = useIntl();
  const history = useAutomationHistoryQuery(row.automation.id);
  const [visibleRuns, setVisibleRuns] = useState(RUN_PAGE_SIZE);
  const runs = buildAutomationRunRows(
    history.data?.pages.flatMap((page) => page.items) ?? [],
    intl,
  );
  const hasOlder = runs.length > visibleRuns || history.hasNextPage;
  return (
    <div
      role="list"
      aria-label={intl.formatMessage(
        { id: "automations.automationsSidebar.valueRuns", defaultMessage: "{value1} runs" },
        { value1: row.title },
      )}
      className="flex flex-col gap-px pt-px"
    >
      {row.waitingInInbox && !runs.some((run) => run.outcome === "waiting") ? (
        <WaitingRunRow onOpen={onOpenInbox} />
      ) : null}
      {runs.slice(0, visibleRuns).map((run) => (
        <AutomationRunRow
          key={run.occurrenceId}
          run={run}
          active={run.sessionId !== null && run.sessionId === activeRunSessionId}
          onOpen={() =>
            run.outcome === "waiting"
              ? onOpenInbox()
              : run.sessionId !== null
                ? onOpenRun(run)
                : onOpenAutomation()
          }
          onArchive={() => void tasks.archiveOccurrence(run.occurrenceId)}
        />
      ))}
      {hasOlder ? (
        <button
          type="button"
          disabled={history.isFetchingNextPage}
          className="h-7 rounded-lg ps-7 text-left text-sm text-token-description-foreground hover:text-token-foreground"
          onClick={() => {
            const next = visibleRuns + RUN_PAGE_SIZE * 2;
            setVisibleRuns(next);
            if (next > runs.length && history.hasNextPage) void history.fetchNextPage();
          }}
        >
          <FormattedMessage
            id="automations.automationsSidebar.showOlder"
            defaultMessage="Show older"
          />
        </button>
      ) : null}
    </div>
  );
}

function AutomationRow({
  row,
  tasks,
  selected,
  expanded,
  activeRunSessionId,
  onSelect,
  onOpenAutomation,
  onOpenRun,
  onOpenInbox,
  onEditTask,
  onRequestDelete,
  onMenuOpenChange,
}: {
  row: AutomationRowModel;
  tasks: Automations;
  selected: boolean;
  expanded: boolean;
  activeRunSessionId: string | null;
  onSelect: () => void;
  onOpenAutomation: () => void;
  onOpenRun: (run: AutomationRunRowModel) => void;
  onOpenInbox: () => void;
  onEditTask: (task: Automation) => void;
  onRequestDelete: (task: Automation) => void;
  onMenuOpenChange: (open: boolean) => void;
}) {
  const intl = useIntl();
  const [menuOpen, setMenuOpen] = useState(false);
  // An open folder shows status on its runs instead.
  const showUnread = row.hasUnreadRuns && !expanded;
  const highlighted = selected && (activeRunSessionId === null || !expanded);
  return (
    <div role="listitem" data-automation-id={row.automation.id}>
      <div
        role="button"
        tabIndex={0}
        aria-current={highlighted ? "page" : undefined}
        aria-expanded={row.canExpand ? expanded : undefined}
        className={cn(
          CODEX_SIDEBAR_THREAD_ROW_CLASS,
          "flex h-auto min-h-12 items-center gap-2 py-[5px] ps-row-x pe-[5px]",
          (highlighted || menuOpen) && "bg-token-list-hover-background",
        )}
        onClick={onSelect}
        onKeyDown={(event) => activateOnKey(event, onSelect)}
      >
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1 text-base leading-5 text-token-foreground">
            <span className="min-w-0 truncate">{row.title}</span>
            {row.canExpand ? (
              <ChevronRightIcon
                className={cn(
                  "icon-2xs shrink-0 text-token-description-foreground transition-transform duration-150",
                  expanded && "rotate-90",
                )}
              />
            ) : null}
          </span>
          <span
            className={cn(
              "flex min-w-0 items-center gap-1 text-xs leading-4",
              row.cantRun ? "text-warning" : "text-token-description-foreground",
            )}
          >
            {row.cantRun ? <PermissionFullAccessWarningIcon className="icon-2xs shrink-0" /> : null}
            <span className="min-w-0 truncate">{row.subtitle}</span>
            {row.asksFirst && !row.waitingInInbox ? (
              <NodexTooltip
                tooltipContent={intl.formatMessage({
                  id: "automations.automationsSidebar.asksInTheInboxBefore",
                  defaultMessage: "Asks in the Inbox before each run",
                })}
                side="bottom"
              >
                <span
                  role="img"
                  aria-label={intl.formatMessage({
                    id: "automations.automationsSidebar.asksInTheInboxBefore",
                    defaultMessage: "Asks in the Inbox before each run",
                  })}
                  className="inline-flex shrink-0"
                >
                  <InboxIcon className="icon-2xs" />
                </span>
              </NodexTooltip>
            ) : null}
          </span>
        </span>
        <span
          className={cn(
            "flex shrink-0 items-center",
            !menuOpen && "group-hover:hidden group-focus-within:hidden",
            menuOpen && "hidden",
          )}
        >
          <StatusSlot
            running={row.isRunning && !expanded}
            unread={showUnread}
            waiting={row.waitingInInbox && !expanded}
            failing={
              row.problem && !row.cantRun
                ? formatAutomationFailure(intl, row.problem.failure)
                : null
            }
          />
        </span>
        {/* The menu renders in a portal, but its events still bubble to this row. */}
        <span
          className={cn(
            "shrink-0",
            !menuOpen && "hidden group-hover:flex group-focus-within:flex",
            menuOpen && "flex",
          )}
          onClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <TaskActionsMenu
            task={row.automation}
            tasks={tasks}
            onEditTask={onEditTask}
            onRequestDelete={onRequestDelete}
            onOpenChange={(open) => {
              setMenuOpen(open);
              onMenuOpenChange(open);
            }}
          />
        </span>
      </div>
      {expanded ? (
        <AutomationRunRows
          row={row}
          tasks={tasks}
          activeRunSessionId={activeRunSessionId}
          onOpenAutomation={onOpenAutomation}
          onOpenRun={onOpenRun}
          onOpenInbox={onOpenInbox}
        />
      ) : null}
    </div>
  );
}

function StatusFilterMenu({
  filter,
  onChange,
  onOpenChange,
}: {
  filter: AutomationStatusFilter;
  onChange: (filter: AutomationStatusFilter) => void;
  onOpenChange: (open: boolean) => void;
}) {
  const intl = useIntl();
  const choices = [
    {
      key: "active",
      label: intl.formatMessage({
        id: "automations.automationsSidebar.active",
        defaultMessage: "Active",
      }),
    },
    {
      key: "paused",
      label: intl.formatMessage({
        id: "automations.automationsSidebar.paused",
        defaultMessage: "Paused",
      }),
    },
  ] as const;
  return (
    <NodexDropdownMenu
      align="start"
      contentWidth="menu"
      triggerTooltipContent="Filter automations"
      onOpenChange={onOpenChange}
      triggerButton={
        <button
          type="button"
          aria-label={intl.formatMessage({
            id: "automations.automationsSidebar.filterAutomations",
            defaultMessage: "Filter automations",
          })}
          className={ROW_ACTION_BUTTON_CLASS}
        >
          <FilterIcon className="icon-xs" />
        </button>
      }
    >
      <NodexDropdownSectionLabel>
        <FormattedMessage id="automations.automationsSidebar.filterBy" defaultMessage="Filter by" />
      </NodexDropdownSectionLabel>
      {choices.map((choice) => {
        const checked = filter[choice.key];
        return (
          <NodexDropdownItem
            key={choice.key}
            role="menuitemcheckbox"
            aria-checked={checked}
            closeOnClick={false}
            rightSlot={checked ? <NodexDropdownSelectedIcon /> : null}
            onSelect={() => onChange({ ...filter, [choice.key]: !checked })}
          >
            {choice.label}
          </NodexDropdownItem>
        );
      })}
    </NodexDropdownMenu>
  );
}

function AutomationsSidebarSkeleton() {
  return (
    <div aria-hidden="true" className="flex flex-col gap-3 px-2 py-2 motion-safe:animate-pulse">
      {[60, 44, 68, 36].map((width) => (
        <div key={width} className="flex items-center gap-2">
          <span className="size-4 rounded-full bg-token-foreground/[0.06]" />
          <span
            className="h-3 rounded-full bg-token-foreground/[0.06]"
            style={{ width: `${width}%` }}
          />
        </div>
      ))}
    </div>
  );
}

/**
 * The Automations destination's sidebar: search, New automation, and the task list. Cron tasks with runs
 * open as folders of their runs; selecting a run or a Heartbeat opens its chat in place.
 */
export function AutomationsSidebar({
  navigation,
  onHoverSurfaceOpenChange,
  ...frame
}: Omit<WorkbenchSidebarFrameProps, "children"> & {
  navigation: AutomationsSidebarNavigation;
  onHoverSurfaceOpenChange?: (open: boolean) => void;
}) {
  const intl = useIntl();
  const tasks = navigation.tasks;
  // A floating sidebar stays open while one of its menus or dialogs is.
  const openSurfacesRef = useRef(new Set<string>());
  const setSurfaceOpen = (key: string, open: boolean) => {
    if (open) openSurfacesRef.current.add(key);
    else openSurfacesRef.current.delete(key);
    onHoverSurfaceOpenChange?.(openSurfacesRef.current.size > 0);
  };
  useEffect(() => () => onHoverSurfaceOpenChange?.(false), [onHoverSurfaceOpenChange]);
  const { scrollAreaRef, scrollChromeStyle, scrolledContentUnderHeader, syncScrollChrome } =
    useSidebarScrollChrome();
  const [searchQuery, setSearchQuery] = useState<string | null>(null);
  const [filter, setFilter] = useState<AutomationStatusFilter>(ALL_AUTOMATION_STATUSES);
  const [sectionCollapsed, setSectionCollapsed] = useState(false);
  const [collapsedSelection, setCollapsedSelection] = useState<string | null>(null);
  const [deleteTarget, setDeleteTargetState] = useState<Automation | null>(null);
  const setDeleteTarget = (task: Automation | null) => {
    setDeleteTargetState(task);
    setSurfaceOpen("delete", task !== null);
  };
  const searchButtonRef = useRef<HTMLButtonElement>(null);
  const searchInputId = useId();
  const [now] = useState(() => new Date());
  const rows = buildAutomationRows({
    automations: tasks.tasks,
    attention: tasks.attention,
    filter,
    query: searchQuery ?? "",
    now,
    intl,
  });
  const selectedTaskId = navigation.selectedTaskId;
  const isExpanded = (row: AutomationRowModel) =>
    row.canExpand && row.automation.id === selectedTaskId && collapsedSelection !== selectedTaskId;

  const selectRow = (row: AutomationRowModel) => {
    const isSelected = row.automation.id === selectedTaskId;
    if (isSelected && row.canExpand && navigation.activeRunSessionId === null) {
      setCollapsedSelection((current) => (current === selectedTaskId ? null : selectedTaskId));
      return;
    }
    setCollapsedSelection(null);
    navigation.onSelectTask(row.automation);
  };

  const closeSearch = () => {
    setSearchQuery(null);
    searchButtonRef.current?.focus();
  };

  let list;
  if (tasks.isError && tasks.tasks.length === 0) {
    list = (
      <div role="status" className="flex flex-col items-start gap-1 px-2 py-1 text-sm">
        <span className="text-token-description-foreground">
          <FormattedMessage
            id="automations.automationsSidebar.automationsCouldNotBeLoaded"
            defaultMessage="Automations could not be loaded"
          />
        </span>
        <button type="button" className="text-token-foreground" onClick={tasks.retry}>
          <FormattedMessage
            id="automations.automationsSidebar.tryAgain"
            defaultMessage="Try again"
          />
        </button>
      </div>
    );
  } else if (tasks.isLoading) {
    list = <AutomationsSidebarSkeleton />;
  } else if (rows.length === 0) {
    list = (
      <div role="status" className="px-2 py-1 text-sm text-token-description-foreground">
        {searchQuery?.trim()
          ? intl.formatMessage({
              id: "automations.automationsSidebar.noMatchingAutomations",
              defaultMessage: "No matching automations",
            })
          : intl.formatMessage({
              id: "automations.automationsSidebar.noAutomations",
              defaultMessage: "No automations",
            })}
      </div>
    );
  } else {
    list = (
      <div
        role="list"
        aria-label={intl.formatMessage({
          id: "automations.automationsSidebar.upcoming",
          defaultMessage: "Upcoming",
        })}
        className="flex flex-col gap-px"
      >
        {rows.map((row) => (
          <AutomationRow
            key={row.automation.id}
            row={row}
            tasks={tasks}
            selected={row.automation.id === selectedTaskId}
            expanded={isExpanded(row)}
            activeRunSessionId={navigation.activeRunSessionId}
            onSelect={() => selectRow(row)}
            onOpenAutomation={() => navigation.onSelectTask(row.automation)}
            onOpenRun={(run) => navigation.onOpenRun(row.automation, run)}
            onOpenInbox={() =>
              navigation.onOpenInbox(row.automation.heldDecision?.inboxProjectId ?? null)
            }
            onEditTask={navigation.onEditTask}
            onRequestDelete={setDeleteTarget}
            onMenuOpenChange={(open) => setSurfaceOpen(`task:${row.automation.id}`, open)}
          />
        ))}
      </div>
    );
  }

  return (
    <WorkbenchSidebarFrame {...frame} testId="automations-sidebar">
      <nav
        aria-label={intl.formatMessage({
          id: "automations.automationsSidebar.automations",
          defaultMessage: "Automations",
        })}
        className={cn(
          "sidebar-foreground-muted flex h-full min-h-0 flex-col overflow-hidden",
          WORKBENCH_SIDEBAR_ROW_METRICS_CLASS,
        )}
        style={scrollChromeStyle}
      >
        <WorkbenchSidebarHeader
          title={intl.formatMessage({
            id: "automations.automationsSidebar.automations",
            defaultMessage: "Automations",
          })}
          scrolledContentUnderHeader={scrolledContentUnderHeader}
          onSearch={() => (searchQuery === null ? setSearchQuery("") : closeSearch())}
          inlineSearch={{
            label: intl.formatMessage({
              id: "automations.automationsSidebar.searchAutomations",
              defaultMessage: "Search automations",
            }),
            expanded: searchQuery !== null,
            controlsId: SEARCH_FIELD_ID,
            buttonRef: searchButtonRef,
            field: (
              <label
                id={SEARCH_FIELD_ID}
                htmlFor={searchInputId}
                className="flex h-9 items-center gap-2 rounded-full bg-token-foreground/[0.055] px-3"
              >
                <SettingsSearchIcon className="icon-xs shrink-0 text-token-description-foreground" />
                <input
                  id={searchInputId}
                  // The field exists only because the user asked to search.
                  autoFocus
                  aria-label={intl.formatMessage({
                    id: "automations.automationsSidebar.searchAutomations",
                    defaultMessage: "Search automations",
                  })}
                  placeholder={intl.formatMessage({
                    id: "automations.automationsSidebar.searchAutomations",
                    defaultMessage: "Search automations",
                  })}
                  value={searchQuery ?? ""}
                  className="min-w-0 flex-1 bg-transparent text-base text-token-foreground outline-none placeholder:text-token-description-foreground"
                  onChange={(event) => setSearchQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== "Escape") return;
                    event.preventDefault();
                    event.stopPropagation();
                    closeSearch();
                  }}
                />
              </label>
            ),
          }}
        >
          <button
            type="button"
            className={SIDEBAR_NEW_CHAT_ROW_CLASS}
            onClick={() => {
              setSearchQuery(null);
              navigation.onCreateTask();
            }}
          >
            <span className="flex min-w-0 flex-1 items-center gap-2 text-base text-token-foreground">
              <PlusIcon className="icon-xs" />
              <span className="truncate">
                <FormattedMessage
                  id="automations.automationsSidebar.newAutomation"
                  defaultMessage="New automation"
                />
              </span>
            </span>
          </button>
        </WorkbenchSidebarHeader>
        <div
          ref={scrollAreaRef}
          data-app-action-sidebar-scroll=""
          className={SIDEBAR_SCROLL_AREA_CLASS}
          onScroll={syncScrollChrome}
        >
          <CodexSidebarSection
            heading={intl.formatMessage({
              id: "automations.automationsSidebar.upcoming",
              defaultMessage: "Upcoming",
            })}
            collapsed={sectionCollapsed}
            onToggle={() => setSectionCollapsed((current) => !current)}
            actions={
              <StatusFilterMenu
                filter={filter}
                onChange={setFilter}
                onOpenChange={(open) => setSurfaceOpen("filter", open)}
              />
            }
          >
            {list}
          </CodexSidebarSection>
        </div>
      </nav>
      <NodexDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
      >
        <NodexDialogContent size="compact">
          <NodexDialogFrame>
            <NodexDialogHeader>
              <NodexDialogTitle>
                <FormattedMessage
                  id="automations.automationsSidebar.deleteAutomation"
                  defaultMessage="Delete automation?"
                />
              </NodexDialogTitle>
              <NodexDialogDescription>
                {intl.formatMessage(
                  {
                    id: "automations.automationsSidebar.deleteDescription",
                    defaultMessage: "“{name}” will stop running. Its past runs stay in your chats.",
                  },
                  { name: deleteTarget?.name ?? "" },
                )}
              </NodexDialogDescription>
            </NodexDialogHeader>
            <NodexDialogFooter>
              <NodexDialogAction onClick={() => setDeleteTarget(null)}>
                <FormattedMessage
                  id="automations.automationsSidebar.cancel"
                  defaultMessage="Cancel"
                />
              </NodexDialogAction>
              <NodexDialogAction
                tone="danger"
                disabled={deleteTarget !== null && tasks.pendingTaskId === deleteTarget.id}
                onClick={() => {
                  const target = deleteTarget;
                  if (!target) return;
                  void tasks.deleteTask(target).then((deleted) => {
                    setDeleteTarget(null);
                    if (deleted) navigation.onTaskDeleted(target);
                  });
                }}
              >
                <FormattedMessage
                  id="automations.automationsSidebar.delete"
                  defaultMessage="Delete"
                />
              </NodexDialogAction>
            </NodexDialogFooter>
          </NodexDialogFrame>
        </NodexDialogContent>
      </NodexDialog>
    </WorkbenchSidebarFrame>
  );
}
