import { FormattedMessage, defineMessages, messageTable, useIntl } from "@/lib/i18n";
import { useState, type ReactNode } from "react";
import {
  ActivitySpinnerIcon,
  AutomationRunNowIcon,
  ChevronRightIcon,
  DeniedCircleIcon,
  InboxIcon,
  PermissionFullAccessWarningIcon,
  StopIcon,
  SuccessCircleIcon,
} from "@/components/shared/icons";
import { CircleDotIcon } from "@/components/shared/icons/generic-icons";
import { SlashCircleIcon } from "@/components/shared/icons/plugin-detail-icons";
import { NodexButton } from "@/components/ui/button";
import { NodexTooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useAutomationHistoryQuery } from "@/lib/use-automations-query";
import type { Automation, AutomationOccurrence, AutomationOccurrenceOutcome } from "@/lib/types";
import {
  formatAutomationFailure,
  formatAutomationFailureStage,
} from "../../../shared/automation-failure";
import {
  AUTOMATION_OUTCOME_LABELS,
  AUTOMATION_TRIGGER_LABELS,
  filterAutomationHistory,
  foldAutomationHistory,
  formatFoldLabel,
  formatOccurrenceDetail,
  isFailedOutcome,
  occurrenceIsUnread,
  occurrenceSessionId,
  type AutomationHistoryEntry,
  type AutomationHistoryFilter,
} from "./automation-history";
import { useAutomationsNavigation } from "./automations-navigation";
import { useAutomationFailureFix } from "./use-automation-failure-fix";
import { openLink } from "@/lib/link-opening";

/** Opens the page a script record links to, such as the issue it reported. */
function RecordLink({ url }: { url: string }) {
  const intl = useIntl();
  return (
    <button
      type="button"
      className="cursor-interaction text-xs text-token-text-secondary hover:text-token-foreground"
      onClick={() => void openLink({ url, initiator: "automation_record" })}
    >
      {intl.formatMessage(COPY.openRecord)} ↗
    </button>
  );
}

const COPY = messageTable(
  defineMessages({
    runs: { id: "automations.automationRunHistory.runs", defaultMessage: "Runs" },
    all: { id: "automations.automationRunHistory.filterAll", defaultMessage: "All" },
    reported: { id: "automations.automationRunHistory.filterReported", defaultMessage: "Reported" },
    failed: { id: "automations.automationRunHistory.filterFailed", defaultMessage: "Failed" },
    runNow: { id: "automations.automationRunHistory.runNow", defaultMessage: "Run now" },
    runAgain: { id: "automations.automationRunHistory.runAgain", defaultMessage: "Run again" },
    openChat: { id: "automations.automationRunHistory.openChat", defaultMessage: "Open chat" },
    noChat: { id: "automations.automationRunHistory.noChat", defaultMessage: "No chat started" },
    attempts: {
      id: "automations.automationRunHistory.attempts",
      defaultMessage: "{count, plural, one {# attempt} other {# attempts}}",
    },
    noRuns: { id: "automations.automationRunHistory.noRuns", defaultMessage: "No runs yet" },
    noMatches: {
      id: "automations.automationRunHistory.noMatches",
      defaultMessage: "No runs match this filter",
    },
    couldNotLoad: {
      id: "automations.automationRunHistory.couldNotLoad",
      defaultMessage: "Couldn’t load runs · Retry",
    },
    showOlder: { id: "automations.automationRunHistory.showOlder", defaultMessage: "Show older" },
    unread: { id: "automations.automationRunHistory.unread", defaultMessage: "Unread" },
    cantRunNow: {
      id: "automations.automationRunHistory.cantRunNow",
      defaultMessage: "Fix what stops it from running first",
    },
    bannerTitle: {
      id: "automations.automationRunHistory.bannerTitle",
      defaultMessage: "Can’t run",
    },
    bannerNext: {
      id: "automations.automationRunHistory.bannerNext",
      defaultMessage: "Its next run, {time}, won’t start until this is fixed.",
    },
    bannerPaused: {
      id: "automations.automationRunHistory.bannerPaused",
      defaultMessage: "It won’t start until this is fixed.",
    },
    openRecord: {
      id: "automations.automationRunHistory.openRecord",
      defaultMessage: "Open record",
    },
  }),
);

const OUTCOME_TONE: Record<AutomationOccurrenceOutcome, string> = {
  waiting: "text-token-text-secondary",
  starting: "text-info",
  running: "text-info",
  reported: "text-token-foreground",
  quiet: "text-token-text-tertiary",
  stopped: "text-token-text-tertiary",
  did_not_start: "text-danger",
  failed: "text-danger",
  skipped: "text-token-text-tertiary",
  withdrawn: "text-token-text-tertiary",
  matched: "text-token-text-secondary",
  not_matched: "text-token-text-tertiary",
  dry_run: "text-token-text-secondary",
};

export function OccurrenceGlyph({
  outcome,
  className,
}: {
  outcome: AutomationOccurrenceOutcome;
  className?: string;
}) {
  const glyph = cn("icon-xs shrink-0", className);
  switch (outcome) {
    case "starting":
    case "running":
      return <ActivitySpinnerIcon className={glyph} />;
    case "did_not_start":
    case "failed":
      return <DeniedCircleIcon className={glyph} />;
    case "matched":
    case "reported":
      return <CircleDotIcon className={glyph} />;
    case "waiting":
      return <InboxIcon className={glyph} />;
    case "stopped":
      return <StopIcon className={glyph} />;
    case "skipped":
    case "withdrawn":
    case "not_matched":
      return <SlashCircleIcon className={glyph} />;
    case "quiet":
    case "dry_run":
      return <SuccessCircleIcon className={glyph} />;
  }
}

/**
 * Why an Automation can't start, before its next run fails: the same checks a run makes, shown
 * with the one action that fixes them.
 */
export function AutomationReadinessBanner({
  automation,
  onRunNow,
}: {
  automation: Automation;
  onRunNow: () => void;
}) {
  const intl = useIntl();
  const failure = automation.readiness;
  const action = useAutomationFailureFix({ automation, failure, onRunAgain: onRunNow });
  if (!failure) return null;
  const nextRunAt =
    automation.status === "ACTIVE" && automation.trigger.kind === "clock"
      ? automation.trigger.nextRunAt
      : null;
  return (
    <div
      role="alert"
      className="flex items-start gap-2.5 rounded-xl bg-token-warning-background px-3 py-2.5 text-sm"
    >
      <PermissionFullAccessWarningIcon className="mt-0.5 size-4 shrink-0 text-warning" />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-token-foreground">
          {intl.formatMessage(COPY.bannerTitle)}
          {" · "}
          {formatAutomationFailure(intl, failure)}
        </span>
        <span className="text-xs text-token-text-secondary">
          {nextRunAt === null
            ? intl.formatMessage(COPY.bannerPaused)
            : intl.formatMessage(COPY.bannerNext, {
                time: intl.formatDate(nextRunAt, {
                  weekday: "short",
                  hour: "numeric",
                  minute: "2-digit",
                  timeZone:
                    automation.trigger.kind === "clock" ? automation.trigger.timezone : undefined,
                }),
              })}
        </span>
      </div>
      {action ? (
        <NodexButton size="xs" variant="secondary" className="shrink-0" onClick={action.perform}>
          {action.label}
        </NodexButton>
      ) : null}
    </div>
  );
}

/**
 * An Automation's runs, newest first: one row per occurrence, whether or not a chat began.
 * Failures open in place with their reason and fix; quiet streaks fold into one row.
 */
export function AutomationRunHistory({
  automation,
  busy,
  onRunNow,
}: {
  automation: Automation;
  /** A save or Run now for this Automation is in flight. */
  busy: boolean;
  onRunNow: () => void;
}) {
  const intl = useIntl();
  const history = useAutomationHistoryQuery(automation.id);
  const [filter, setFilter] = useState<AutomationHistoryFilter>("all");
  const timezone = automation.trigger.kind === "clock" ? automation.trigger.timezone : undefined;
  const occurrences = history.data?.pages.flatMap((page) => page.items) ?? [];
  const visible = filterAutomationHistory(occurrences, filter);
  const entries: AutomationHistoryEntry[] =
    filter === "all"
      ? foldAutomationHistory(visible)
      : visible.map((occurrence) => ({ kind: "occurrence", occurrence }));
  const newest = occurrences[0];
  const canRunNow = automation.trigger.kind === "clock" && automation.mode !== "ask_first";
  const blocked = automation.readiness !== null;

  return (
    <section aria-label={intl.formatMessage(COPY.runs)} className="flex flex-col gap-1">
      <div className="flex h-7 items-center gap-3">
        <h2 className="text-sm text-token-text-secondary">{intl.formatMessage(COPY.runs)}</h2>
        {occurrences.length > 0 ? (
          <div role="radiogroup" className="flex items-center gap-0.5 text-xs">
            {(["all", "reported", "failed"] as const).map((key) => (
              <button
                key={key}
                type="button"
                role="radio"
                aria-checked={filter === key}
                className={cn(
                  "h-6 cursor-interaction rounded-md px-2 text-token-description-foreground hover:text-token-foreground",
                  filter === key && "bg-token-foreground/[0.06] text-token-foreground",
                )}
                onClick={() => setFilter(key)}
              >
                {intl.formatMessage(COPY[key])}
              </button>
            ))}
          </div>
        ) : null}
        {canRunNow ? (
          <span className="ms-auto">
            <NodexTooltip
              tooltipContent={blocked ? intl.formatMessage(COPY.cantRunNow) : undefined}
              side="bottom"
            >
              <span>
                <NodexButton
                  size="xs"
                  variant="ghostSecondary"
                  disabled={busy || blocked}
                  onClick={onRunNow}
                >
                  <AutomationRunNowIcon className="icon-2xs" />
                  {intl.formatMessage(COPY.runNow)}
                </NodexButton>
              </span>
            </NodexTooltip>
          </span>
        ) : null}
      </div>
      {history.isError ? (
        <button
          type="button"
          className="self-start py-1 text-sm text-token-text-secondary"
          onClick={() => void history.refetch()}
        >
          {intl.formatMessage(COPY.couldNotLoad)}
        </button>
      ) : history.isPending ? null : entries.length === 0 ? (
        <p className="py-1 text-sm text-token-description-foreground">
          {intl.formatMessage(occurrences.length === 0 ? COPY.noRuns : COPY.noMatches)}
        </p>
      ) : (
        <ol className="flex flex-col border-t border-token-border-light">
          {entries.map((entry) =>
            entry.kind === "fold" ? (
              <FoldRow
                key={`fold:${entry.occurrences[0]!.id}`}
                entry={entry}
                automation={automation}
                timezone={timezone}
                onRunNow={canRunNow && !blocked ? onRunNow : null}
              />
            ) : (
              <OccurrenceRow
                key={entry.occurrence.id}
                automation={automation}
                occurrence={entry.occurrence}
                timezone={timezone}
                defaultOpen={
                  entry.occurrence === newest && isFailedOutcome(entry.occurrence.outcome)
                }
                onRunNow={canRunNow && !blocked ? onRunNow : null}
              />
            ),
          )}
        </ol>
      )}
      {history.hasNextPage ? (
        <button
          type="button"
          disabled={history.isFetchingNextPage}
          className="self-start py-1.5 text-sm text-token-description-foreground hover:text-token-foreground"
          onClick={() => void history.fetchNextPage()}
        >
          <FormattedMessage {...COPY.showOlder} />
        </button>
      ) : null}
    </section>
  );
}

function OccurrenceTime({ at, timezone }: { at: number; timezone: string | undefined }) {
  const intl = useIntl();
  return (
    <time
      className="shrink-0 truncate whitespace-nowrap text-token-description-foreground tabular-nums"
      dateTime={new Date(at).toISOString()}
    >
      {intl.formatDate(at, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        timeZone: timezone,
      })}
    </time>
  );
}

const ROW_GRID =
  "grid w-full grid-cols-[8.25rem_4.75rem_6.75rem_minmax(0,1fr)_auto] items-center gap-3 px-1 py-2 text-left text-sm";

function OccurrenceRow({
  automation,
  occurrence,
  timezone,
  defaultOpen,
  onRunNow,
  nested = false,
}: {
  automation: Automation;
  occurrence: AutomationOccurrence;
  timezone: string | undefined;
  defaultOpen: boolean;
  onRunNow: (() => void) | null;
  nested?: boolean;
}) {
  const intl = useIntl();
  const navigation = useAutomationsNavigation();
  const [open, setOpen] = useState(defaultOpen);
  const failed = isFailedOutcome(occurrence.outcome);
  const sessionId = occurrenceSessionId(occurrence);
  const unread = occurrenceIsUnread(occurrence);
  const detail = formatOccurrenceDetail(occurrence, { timezone, intl });
  const openChat =
    navigation && sessionId ? () => navigation.openRun(automation.id, sessionId) : null;
  const activate = failed ? () => setOpen((current) => !current) : openChat;
  const content: ReactNode = (
    <>
      <OccurrenceTime at={occurrence.occurredAt} timezone={timezone} />
      <span className="truncate text-xs text-token-description-foreground">
        {intl.formatMessage(AUTOMATION_TRIGGER_LABELS[occurrence.trigger])}
      </span>
      <span
        className={cn(
          "flex min-w-0 items-center gap-1.5",
          OUTCOME_TONE[occurrence.outcome],
          (failed || occurrence.outcome === "reported") && "font-medium",
        )}
      >
        <OccurrenceGlyph outcome={occurrence.outcome} />
        <span className="truncate">
          {intl.formatMessage(AUTOMATION_OUTCOME_LABELS[occurrence.outcome])}
        </span>
      </span>
      {detail.length > 48 ? (
        <NodexTooltip tooltipContent={detail} side="bottom">
          <span
            className={cn(
              "truncate",
              occurrence.outcome === "reported"
                ? "text-token-foreground"
                : "text-token-text-secondary",
              (occurrence.outcome === "quiet" || occurrence.outcome === "not_matched") &&
                "text-token-text-tertiary",
            )}
          >
            {detail}
          </span>
        </NodexTooltip>
      ) : (
        <span
          className={cn(
            "truncate",
            occurrence.outcome === "reported"
              ? "text-token-foreground"
              : "text-token-text-secondary",
            (occurrence.outcome === "quiet" || occurrence.outcome === "not_matched") &&
              "text-token-text-tertiary",
          )}
        >
          {detail}
        </span>
      )}
      <span className="flex shrink-0 items-center gap-2 text-xs text-token-description-foreground">
        {unread ? (
          <span
            role="img"
            aria-label={intl.formatMessage(COPY.unread)}
            className="size-1.5 rounded-full bg-info-solid"
          />
        ) : null}
        {failed ? (
          <ChevronRightIcon
            className={cn("icon-2xs transition-transform duration-150", open && "rotate-90")}
          />
        ) : openChat ? (
          <span className="opacity-0 group-hover/occurrence:opacity-100 group-focus-visible/occurrence:opacity-100">
            {intl.formatMessage(COPY.openChat)} ›
          </span>
        ) : occurrence.record?.url ? (
          // A row that opens nothing itself can link to its record.
          <RecordLink url={occurrence.record.url} />
        ) : null}
      </span>
    </>
  );
  return (
    <li
      className={cn(
        "border-b border-token-border-light last:border-b-0",
        nested && "border-b-0",
        failed && open && "rounded-lg border-b-0 bg-token-error-background",
      )}
      data-occurrence-outcome={occurrence.outcome}
    >
      {activate ? (
        <button
          type="button"
          aria-expanded={failed ? open : undefined}
          className={cn(
            ROW_GRID,
            "group/occurrence cursor-interaction rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-token-focus-border",
            !(failed && open) && "hover:bg-token-foreground/[0.03]",
          )}
          onClick={activate}
        >
          {content}
        </button>
      ) : (
        <div className={ROW_GRID}>{content}</div>
      )}
      {failed && open ? (
        <FailureDetail
          automation={automation}
          occurrence={occurrence}
          sessionId={sessionId}
          onOpenChat={openChat}
          onRunNow={onRunNow}
        />
      ) : null}
    </li>
  );
}

function FailureDetail({
  automation,
  occurrence,
  sessionId,
  onOpenChat,
  onRunNow,
}: {
  automation: Automation;
  occurrence: AutomationOccurrence;
  sessionId: string | null;
  onOpenChat: (() => void) | null;
  onRunNow: (() => void) | null;
}) {
  const intl = useIntl();
  const failure = occurrence.failure;
  const action = useAutomationFailureFix({ automation, failure, sessionId, onRunAgain: onRunNow });
  const folders = [
    ...new Set(occurrence.runs.map((run) => run.sourceCwd).filter((cwd): cwd is string => !!cwd)),
  ];
  const facts = [
    failure ? formatAutomationFailureStage(intl, failure.stage) : null,
    sessionId === null ? intl.formatMessage(COPY.noChat) : null,
    occurrence.attempts > 1
      ? intl.formatMessage(COPY.attempts, { count: occurrence.attempts })
      : null,
    ...folders,
  ].filter((fact): fact is string => fact !== null);
  const showRunAgain = onRunNow !== null && action?.fix !== "retry";
  const showOpenChat = onOpenChat !== null && action?.fix !== "open_chat";
  return (
    <div className="flex flex-col gap-2 ps-[calc(0.25rem+8.25rem+4.75rem+1.5rem)] pe-3 pb-3 text-xs">
      {facts.length > 0 || occurrence.record?.url ? (
        <p className="flex flex-wrap items-baseline gap-x-2 text-token-text-secondary">
          {facts.length > 0 ? <span>{facts.join(" · ")}</span> : null}
          {occurrence.record?.url ? <RecordLink url={occurrence.record.url} /> : null}
        </p>
      ) : null}
      {failure?.detail ? (
        <p className="line-clamp-3 font-mono text-[11px] break-words text-token-text-tertiary select-text">
          {failure.detail}
        </p>
      ) : null}
      {action || showRunAgain || showOpenChat ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {action ? (
            <NodexButton size="xs" variant="primary" onClick={action.perform}>
              {action.label}
            </NodexButton>
          ) : null}
          {showOpenChat ? (
            <NodexButton size="xs" variant="secondary" onClick={onOpenChat ?? undefined}>
              {intl.formatMessage(COPY.openChat)}
            </NodexButton>
          ) : null}
          {showRunAgain ? (
            <NodexButton size="xs" variant="secondary" onClick={onRunNow ?? undefined}>
              {intl.formatMessage(COPY.runAgain)}
            </NodexButton>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function FoldRow({
  entry,
  automation,
  timezone,
  onRunNow,
}: {
  entry: Extract<AutomationHistoryEntry, { kind: "fold" }>;
  automation: Automation;
  timezone: string | undefined;
  onRunNow: (() => void) | null;
}) {
  const intl = useIntl();
  const [open, setOpen] = useState(false);
  const newest = entry.occurrences[0]!;
  const oldest = entry.occurrences.at(-1)!;
  const range = intl.formatDateTimeRange(oldest.occurredAt, newest.occurredAt, {
    month: "short",
    day: "numeric",
    timeZone: timezone,
  });
  return (
    <li className="border-b border-token-border-light last:border-b-0">
      <button
        type="button"
        aria-expanded={open}
        className="flex w-full cursor-interaction items-center gap-3 rounded-lg px-1 py-2 text-left text-sm text-token-text-tertiary outline-none hover:bg-token-foreground/[0.03] focus-visible:ring-2 focus-visible:ring-token-focus-border"
        onClick={() => setOpen((current) => !current)}
      >
        <OccurrenceGlyph outcome={entry.outcome} />
        <span className="min-w-0 flex-1 truncate">
          {formatFoldLabel(entry, intl)} · {range}
        </span>
        <ChevronRightIcon
          className={cn("icon-2xs transition-transform duration-150", open && "rotate-90")}
        />
      </button>
      {open ? (
        <ol className="flex flex-col pb-1">
          {entry.occurrences.map((occurrence) => (
            <OccurrenceRow
              key={occurrence.id}
              automation={automation}
              occurrence={occurrence}
              timezone={timezone}
              defaultOpen={false}
              onRunNow={onRunNow}
              nested
            />
          ))}
        </ol>
      ) : null}
    </li>
  );
}
