import {
  AutomationPauseIcon,
  AutomationResumeIcon,
  ClockIcon,
  PlusIcon,
} from "@/components/shared/icons";
import { useIntl, type IntlShape } from "@/lib/i18n";
import { cn } from "../../../../lib/utils";
import type { ThreadStageActions, ThreadSummaryPanelAutomationRow } from "../../thread-stage-types";
import { ThreadSummaryPanelIconButton, ThreadSummaryPanelRow } from "./thread-summary-panel-row";
import {
  ThreadSummaryPanelCountBadge,
  ThreadSummaryPanelSection,
} from "./thread-summary-panel-section";

/** Its schedule, and that it is paused when it is. */
function heartbeatStanding(intl: IntlShape, row: ThreadSummaryPanelAutomationRow): string {
  if (!row.paused) return row.scheduleSummary;
  return intl.formatMessage(
    {
      id: "conversation.threadSummaryHeartbeatsSection.paused",
      defaultMessage: "{schedule} · Paused",
    },
    { schedule: row.scheduleSummary },
  );
}

function HeartbeatRow({
  row,
  onOpen,
  onSetStatus,
}: {
  row: ThreadSummaryPanelAutomationRow;
  onOpen: (() => void) | undefined;
  onSetStatus: ((status: "ACTIVE" | "PAUSED") => void) | undefined;
}) {
  const intl = useIntl();
  const standing = heartbeatStanding(intl, row);
  const toggle = row.paused
    ? intl.formatMessage(
        {
          id: "conversation.threadSummaryHeartbeatsSection.resume",
          defaultMessage: "Resume “{name}”",
        },
        { name: row.name },
      )
    : intl.formatMessage(
        {
          id: "conversation.threadSummaryHeartbeatsSection.pause",
          defaultMessage: "Pause “{name}”",
        },
        { name: row.name },
      );
  return (
    <ThreadSummaryPanelRow
      aria-label={intl.formatMessage(
        {
          id: "conversation.threadSummaryHeartbeatsSection.open",
          defaultMessage: "Open “{name}”",
        },
        { name: row.name },
      )}
      icon={<ClockIcon className="icon-xs shrink-0" />}
      label={
        <span className="flex min-w-0 flex-col">
          <span className="truncate">{row.name}</span>
          <span className="truncate text-token-text-tertiary">{standing}</span>
        </span>
      }
      labelClassName="min-w-0 flex-1"
      className={cn(row.paused && "text-token-text-secondary")}
      title={[
        row.name,
        standing,
        row.nextRunLabel === null
          ? null
          : intl.formatMessage(
              {
                id: "conversation.threadSummaryHeartbeatsSection.nextRun",
                defaultMessage: "Next run: {run}",
              },
              { run: row.nextRunLabel },
            ),
      ]
        .filter(Boolean)
        .join("\n")}
      interactive={Boolean(onOpen)}
      onClick={onOpen}
      actions={
        onSetStatus && row.canChangeStatus ? (
          <ThreadSummaryPanelIconButton
            tooltip={toggle}
            label={toggle}
            onClick={() => onSetStatus(row.paused ? "ACTIVE" : "PAUSED")}
          >
            {row.paused ? (
              <AutomationResumeIcon className="icon-xs" />
            ) : (
              <AutomationPauseIcon className="icon-xs" />
            )}
          </ThreadSummaryPanelIconButton>
        ) : undefined
      }
    />
  );
}

/**
 * The heartbeats that continue this chat, each on its own clock or script, such as a morning plan
 * and an evening review. A person can add another, pause or resume one, or open it.
 */
export function ThreadSummaryHeartbeatsSection({
  heartbeats,
  actions,
}: {
  heartbeats: readonly ThreadSummaryPanelAutomationRow[];
  actions:
    | Pick<
        ThreadStageActions,
        "onOpenSummaryAutomation" | "onAddSummaryHeartbeat" | "onSetSummaryAutomationStatus"
      >
    | undefined;
}) {
  const intl = useIntl();
  const open = actions?.onOpenSummaryAutomation;
  const setStatus = actions?.onSetSummaryAutomationStatus;
  const add = actions?.onAddSummaryHeartbeat;
  const addLabel = intl.formatMessage({
    id: "conversation.threadSummaryHeartbeatsSection.addHeartbeat",
    defaultMessage: "Add heartbeat",
  });
  return (
    <ThreadSummaryPanelSection
      sectionKey="automation"
      title={intl.formatMessage({
        id: "conversation.threadFloatingSummaryPanel.automations",
        defaultMessage: "Automations",
      })}
      titleSuffix={<ThreadSummaryPanelCountBadge count={heartbeats.length} />}
      after={
        add ? (
          <span className="ms-auto flex shrink-0 items-center">
            <ThreadSummaryPanelIconButton
              tooltip={addLabel}
              label={addLabel}
              onClick={() => void add()}
            >
              <PlusIcon className="icon-xs" />
            </ThreadSummaryPanelIconButton>
          </span>
        ) : null
      }
    >
      {heartbeats.map((row) => (
        <HeartbeatRow
          key={row.id}
          row={row}
          onOpen={open ? () => void open({ automationId: row.id, title: row.name }) : undefined}
          onSetStatus={
            setStatus ? (status) => void setStatus({ automationId: row.id, status }) : undefined
          }
        />
      ))}
    </ThreadSummaryPanelSection>
  );
}
