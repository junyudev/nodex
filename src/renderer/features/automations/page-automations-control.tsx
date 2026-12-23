import { useIntl, type IntlShape } from "@/lib/i18n";
import { useState, type ReactNode, type RefObject } from "react";
import {
  ActivitySpinnerIcon,
  AutomationPauseIcon,
  AutomationResumeIcon,
  AutomationRunNowIcon,
  AutomationsIcon,
  InboxIcon,
  PermissionFullAccessWarningIcon,
  PlusIcon,
} from "@/components/shared/icons";
import {
  ArrowRotateClockwise16Glyph,
  ClipboardList16Glyph,
  Notebook16Glyph,
  Sparkles16Glyph,
} from "@/components/shared/icons/outline-glyphs";
import { nodexMenuRowClassName, NodexMenuRowContent } from "@/components/ui/menu-row";
import {
  NodexPopover,
  NodexPopoverContent,
  NodexPopoverTitle,
  NodexPopoverTrigger,
} from "@/components/ui/popover";
import { NodexTooltip } from "@/components/ui/tooltip";
import { ViewerIconButton } from "@/components/ui/viewer-header";
import { formatCompactRelativeTime } from "@/lib/compact-relative-time";
import { useAutomationHistoryQuery } from "@/lib/use-automations-query";
import type { AutomationOccurrence } from "@/lib/types";
import { cn } from "@/lib/utils";
import {
  AUTOMATION_OUTCOME_LABELS,
  formatOccurrenceDetail,
  isFailedOutcome,
  occurrenceIsLive,
  occurrenceSessionId,
} from "./automation-history";
import { buildAutomationRows, type AutomationRowModel } from "./automation-model";
import { OccurrenceGlyph } from "./automation-run-history";
import { ROW_ACTION_BUTTON_CLASS } from "./automations-sidebar";
import { useAutomationsNavigation, type AutomationsNavigation } from "./automations-navigation";
import {
  PAGE_AUTOMATION_SUGGESTIONS,
  latestResult,
  pageAutomationsSignal,
  selectPageAutomations,
  unreadMaintainedRunIds,
  type PageAutomation,
  type PageAutomationRole,
  type PageAutomationSuggestion,
  type PageAutomationSuggestionId,
  type PageAutomationTarget,
} from "./page-automations";
import { useAutomations, type Automations } from "./use-automations";
import { useAutomationRunsRead } from "./use-shown-automation-runs-read";

const SUGGESTION_ICONS: Readonly<Record<PageAutomationSuggestionId, ReactNode>> = {
  schedule: <Sparkles16Glyph />,
  refresh: <ArrowRotateClockwise16Glyph />,
  "weekly-summary": <ClipboardList16Glyph />,
};

const PANEL_ROW_CLASS = cn(
  nodexMenuRowClassName,
  "group flex w-full cursor-interaction text-start hover:bg-token-list-hover-background focus-visible:bg-token-list-hover-background",
);

function PanelRow({
  icon,
  description,
  onSelect,
  children,
}: {
  readonly icon: ReactNode;
  readonly description?: string;
  readonly onSelect: () => void;
  readonly children: ReactNode;
}) {
  return (
    <button type="button" className={PANEL_ROW_CLASS} onClick={onSelect}>
      <NodexMenuRowContent leading={icon} alignStart={description !== undefined} wrap>
        {children}
        {description ? (
          <span className="block text-xs text-token-description-foreground">{description}</span>
        ) : null}
      </NodexMenuRowContent>
    </button>
  );
}

function formatLatestResult(occurrence: AutomationOccurrence, intl: IntlShape): string {
  const detail = formatOccurrenceDetail(occurrence, { intl });
  if (occurrence.outcome === "reported") return detail;
  const outcome = intl.formatMessage(AUTOMATION_OUTCOME_LABELS[occurrence.outcome]);
  return detail && detail !== outcome ? `${outcome} · ${detail}` : outcome;
}

/** What its last run did, leading to the chat that did it. */
function LatestResult({
  automationId,
  navigation,
  onLeave,
}: {
  readonly automationId: string;
  readonly navigation: AutomationsNavigation;
  readonly onLeave: () => void;
}) {
  const intl = useIntl();
  const history = useAutomationHistoryQuery(automationId);
  const occurrence = latestResult(history.data?.pages.flatMap((page) => page.items) ?? []);
  if (!occurrence) return null;
  const sessionId = occurrenceSessionId(occurrence);
  const failed = isFailedOutcome(occurrence.outcome);
  const text = formatLatestResult(occurrence, intl);
  return (
    <button
      type="button"
      data-occurrence-outcome={occurrence.outcome}
      className={cn(
        "flex w-full cursor-interaction items-start gap-1.5 rounded-lg ps-8 pe-2 pb-1.5 text-start text-xs outline-hidden",
        failed
          ? "text-danger"
          : "text-token-text-secondary hover:text-token-foreground focus-visible:text-token-foreground",
      )}
      onClick={() => {
        onLeave();
        if (sessionId) navigation.openRun(automationId, sessionId);
        else navigation.openTask(automationId);
      }}
    >
      <span className="flex h-lh shrink-0 items-center">
        <OccurrenceGlyph outcome={occurrence.outcome} className="icon-2xs" />
      </span>
      <span className="line-clamp-2 min-w-0 flex-1">{text}</span>
      {occurrenceIsLive(occurrence) ? null : (
        <time
          className="shrink-0 text-token-description-foreground tabular-nums"
          dateTime={new Date(occurrence.occurredAt).toISOString()}
        >
          {formatCompactRelativeTime(occurrence.occurredAt)}
        </time>
      )}
    </button>
  );
}

function rowIcon(row: AutomationRowModel): ReactNode {
  if (row.isRunning) return <ActivitySpinnerIcon className="icon-xs" />;
  if (row.cantRun || row.problem)
    return <PermissionFullAccessWarningIcon className="icon-xs text-token-warning-foreground" />;
  if (row.waitingInInbox) return <InboxIcon className="icon-xs" />;
  if (row.isPaused) return <AutomationPauseIcon className="icon-xs" />;
  return <AutomationsIcon />;
}

function RowAction({
  label,
  disabled,
  onSelect,
  children,
}: {
  readonly label: string;
  readonly disabled: boolean;
  readonly onSelect: () => void;
  readonly children: ReactNode;
}) {
  return (
    <NodexTooltip tooltipContent={label} side="top">
      <button
        type="button"
        aria-label={label}
        disabled={disabled}
        className={cn(ROW_ACTION_BUTTON_CLASS, "disabled:opacity-40")}
        onClick={onSelect}
      >
        {children}
      </button>
    </NodexTooltip>
  );
}

function PageAutomationRow({
  row,
  role,
  tasks,
  navigation,
  onLeave,
}: {
  readonly row: AutomationRowModel;
  readonly role: PageAutomationRole;
  readonly tasks: Automations;
  readonly navigation: AutomationsNavigation;
  readonly onLeave: () => void;
}) {
  const intl = useIntl();
  const { automation } = row;
  const busy = tasks.pendingTaskId === automation.id || tasks.startingTaskId === automation.id;
  // Asking first already waits for the person, and one that can't start says why instead.
  const canRunNow =
    automation.trigger.kind === "clock" &&
    automation.mode !== "ask_first" &&
    automation.readiness === null;
  return (
    <li
      data-page-automation-id={automation.id}
      className="group relative rounded-xl has-focus-visible:bg-token-list-hover-background hover:bg-token-list-hover-background"
    >
      <button
        type="button"
        className={cn(nodexMenuRowClassName, "flex w-full cursor-interaction text-start")}
        onClick={() => {
          onLeave();
          navigation.openTask(automation.id);
        }}
      >
        <NodexMenuRowContent leading={rowIcon(row)} alignStart wrap>
          <span className="flex min-w-0 items-baseline gap-2">
            <span
              className={cn("min-w-0 flex-1 truncate", row.isPaused && "text-token-text-secondary")}
            >
              {row.title}
            </span>
            {role === "runbook" ? (
              <span className="shrink-0 text-xs text-token-description-foreground group-has-focus-visible:invisible group-hover:invisible">
                {intl.formatMessage({
                  id: "automations.pageAutomations.runbook",
                  defaultMessage: "Runbook",
                })}
              </span>
            ) : null}
          </span>
          <span
            className={cn(
              "block truncate text-xs",
              row.cantRun ? "text-token-warning-foreground" : "text-token-description-foreground",
            )}
          >
            {row.subtitle}
          </span>
        </NodexMenuRowContent>
      </button>
      <LatestResult automationId={automation.id} navigation={navigation} onLeave={onLeave} />
      <div className="absolute end-1 top-1 hidden items-center rounded-md bg-token-dropdown-background group-has-focus-visible:flex group-hover:flex">
        {canRunNow ? (
          <RowAction
            label={intl.formatMessage({
              id: "automations.pageAutomations.runNow",
              defaultMessage: "Run now",
            })}
            disabled={busy || row.isRunning}
            onSelect={() => void tasks.runNow(automation, { showsHistory: true })}
          >
            <AutomationRunNowIcon className="icon-xs" />
          </RowAction>
        ) : null}
        <RowAction
          label={
            row.isPaused
              ? intl.formatMessage({
                  id: "automations.pageAutomations.resume",
                  defaultMessage: "Resume",
                })
              : intl.formatMessage({
                  id: "automations.pageAutomations.pause",
                  defaultMessage: "Pause",
                })
          }
          disabled={busy}
          onSelect={() => void tasks.setTaskStatus(automation, row.isPaused ? "ACTIVE" : "PAUSED")}
        >
          {row.isPaused ? (
            <AutomationResumeIcon className="icon-xs" />
          ) : (
            <AutomationPauseIcon className="icon-xs" />
          )}
        </RowAction>
      </div>
    </li>
  );
}

function PageAutomationsPanel({
  page,
  related,
  tasks,
  navigation,
  onLeave,
}: {
  readonly page: PageAutomationTarget;
  readonly related: readonly PageAutomation[];
  readonly tasks: Automations;
  readonly navigation: AutomationsNavigation;
  readonly onLeave: () => void;
}) {
  const intl = useIntl();
  const [now] = useState(() => new Date());
  // The result of a run that maintains the Page is the Page, so its news is read here.
  useAutomationRunsRead(unreadMaintainedRunIds(related, tasks.attention));
  const roles = new Map(related.map(({ automation, role }) => [automation.id, role]));
  const rows = buildAutomationRows({
    automations: related.map(({ automation }) => automation),
    attention: tasks.attention,
    now,
    intl,
  });
  const create = (role: PageAutomationRole) => {
    onLeave();
    navigation.createForPage(page, role);
  };
  const suggest = (suggestion: PageAutomationSuggestion) => {
    onLeave();
    navigation.suggestForPage(page, suggestion);
  };
  // A Page that already has automations keeps the open-ended request; the examples have done their work.
  const suggestions =
    rows.length === 0 ? PAGE_AUTOMATION_SUGGESTIONS : PAGE_AUTOMATION_SUGGESTIONS.slice(0, 1);
  return (
    <>
      <div className="px-2 pt-1.5 pb-1">
        <NodexPopoverTitle className="text-sm font-medium">
          {intl.formatMessage({
            id: "automations.pageAutomations.title",
            defaultMessage: "Automations",
          })}
        </NodexPopoverTitle>
        {rows.length === 0 && !tasks.isLoading && !tasks.isError ? (
          <p className="text-xs text-token-description-foreground">
            {intl.formatMessage({
              id: "automations.pageAutomations.empty",
              defaultMessage: "Keep this Page up to date on a schedule.",
            })}
          </p>
        ) : null}
      </div>
      {tasks.isError ? (
        <button
          type="button"
          className={cn(PANEL_ROW_CLASS, "text-token-text-secondary")}
          onClick={tasks.retry}
        >
          {intl.formatMessage({
            id: "automations.pageAutomations.couldNotLoad",
            defaultMessage: "Couldn’t load automations · Retry",
          })}
        </button>
      ) : null}
      {rows.length > 0 ? (
        <ul className="flex flex-col gap-px">
          {rows.map((row) => (
            <PageAutomationRow
              key={row.automation.id}
              row={row}
              role={roles.get(row.automation.id) ?? "maintained"}
              tasks={tasks}
              navigation={navigation}
              onLeave={onLeave}
            />
          ))}
        </ul>
      ) : null}
      {rows.length > 0 ? <PanelSeparator /> : null}
      {suggestions.map((suggestion) => (
        <PanelRow
          key={suggestion.id}
          icon={SUGGESTION_ICONS[suggestion.id]}
          description={rows.length === 0 ? intl.formatMessage(suggestion.description) : undefined}
          onSelect={() => suggest(suggestion)}
        >
          {intl.formatMessage(suggestion.name)}
        </PanelRow>
      ))}
      {rows.length === 0 ? <PanelSeparator /> : null}
      <PanelRow icon={<PlusIcon className="icon-xs" />} onSelect={() => create("maintained")}>
        {intl.formatMessage({
          id: "automations.pageAutomations.new",
          defaultMessage: "New automation…",
        })}
      </PanelRow>
      <PanelRow icon={<Notebook16Glyph />} onSelect={() => create("runbook")}>
        {intl.formatMessage({
          id: "automations.pageAutomations.useAsRunbook",
          defaultMessage: "Use as a runbook…",
        })}
      </PanelRow>
    </>
  );
}

function PanelSeparator() {
  return <div role="separator" className="mx-2 my-1 h-px shrink-0 bg-token-border" />;
}

/**
 * The Page's automations, one press from the Page: those that keep it up to date and those that
 * follow it as their runbook, what each last did, and ways to add another. The button is tinted
 * while one is active, and carries a dot for a problem or a result not yet seen.
 */
export function PageAutomationsControl({
  page,
  open,
  onOpenChange,
  buttonRef,
  disabled = false,
}: {
  readonly page: PageAutomationTarget;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly buttonRef: RefObject<HTMLButtonElement | null>;
  readonly disabled?: boolean;
}) {
  const intl = useIntl();
  const navigation = useAutomationsNavigation();
  const tasks = useAutomations();
  if (!navigation) return null;
  const related = selectPageAutomations(tasks.tasks, page.pageId);
  const active = related.some(({ automation }) => automation.status === "ACTIVE");
  const signal = pageAutomationsSignal(related, tasks.attention);
  const label =
    signal === "problem"
      ? intl.formatMessage({
          id: "automations.pageAutomations.buttonProblem",
          defaultMessage: "Automations · Needs attention",
        })
      : signal === "unread"
        ? intl.formatMessage({
            id: "automations.pageAutomations.buttonUnread",
            defaultMessage: "Automations · New result",
          })
        : intl.formatMessage({
            id: "automations.pageAutomations.title",
            defaultMessage: "Automations",
          });
  return (
    <NodexPopover open={open} onOpenChange={onOpenChange}>
      <NodexPopoverTrigger>
        <ViewerIconButton
          ref={buttonRef}
          label={label}
          disabled={disabled}
          data-tab-preview-pin-exempt="true"
          data-page-automations={active ? "active" : related.length > 0 ? "paused" : "none"}
          className={cn(active && "text-info")}
        >
          <AutomationsIcon />
          {signal ? (
            <span
              aria-hidden="true"
              className={cn(
                "absolute end-1.5 top-1.5 size-1.5 rounded-full",
                signal === "problem" ? "bg-token-charts-orange" : "bg-info-solid",
              )}
            />
          ) : null}
        </ViewerIconButton>
      </NodexPopoverTrigger>
      <NodexPopoverContent align="end" sideOffset={8} className="w-80">
        <PageAutomationsPanel
          page={page}
          related={related}
          tasks={tasks}
          navigation={navigation}
          onLeave={() => onOpenChange(false)}
        />
      </NodexPopoverContent>
    </NodexPopover>
  );
}
