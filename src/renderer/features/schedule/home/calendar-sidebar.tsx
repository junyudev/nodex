import { useState, type ReactNode } from "react";
import { CheckmarkIcon } from "@/components/shared/icons";
import { CodexSidebarSection } from "@/components/workbench/codex-sidebar";
import {
  SIDEBAR_SCROLL_AREA_CLASS,
  WorkbenchSidebarTitleRow,
} from "@/components/workbench/sidebar-new-chat-controls";
import {
  WORKBENCH_SIDEBAR_ROW_FOCUS_CLASS,
  WORKBENCH_SIDEBAR_ROW_METRICS_CLASS,
  WorkbenchSidebarFrame,
  type WorkbenchSidebarFrameProps,
} from "@/components/workbench/workbench-sidebar-frame";
import { useIntl } from "@/lib/i18n";
import { useMembers } from "@/lib/members-runtime";
import { cn } from "@/lib/utils";
import { calendarDays } from "../calendar/calendar-model";
import { firstWeekday } from "../schedule-format";
import {
  AGENT_WORK,
  DUE_DATES,
  OUTSIDE_DATABASES,
  useCalendarHomeSources,
} from "./calendar-home-sources";
import {
  SubscribeAction,
  SubscriptionActions,
  SubscriptionProblem,
} from "./calendar-subscriptions";
import { MiniMonth } from "./mini-month";

/** One thing the calendar draws, switched on or off by its own colour. */
function SourceRow({
  id,
  label,
  color,
  shown,
  onToggle,
  onSolo,
  state,
  children,
}: {
  readonly id?: string;
  readonly label: string;
  readonly color: string | null;
  readonly shown: boolean;
  readonly onToggle: () => void;
  readonly onSolo?: () => void;
  /** Something about the source worth seeing without pointing at it. */
  readonly state?: ReactNode;
  readonly children?: ReactNode;
}) {
  const intl = useIntl();
  const tint = color ?? "var(--color-text-secondary)";
  return (
    <div className="group/source relative" data-calendar-source={id}>
      <button
        type="button"
        role="checkbox"
        aria-checked={shown}
        onClick={(event) => (event.altKey && onSolo ? onSolo() : onToggle())}
        className={cn(
          "flex h-(--height-token-nav-row) w-full cursor-interaction select-none items-center gap-2 rounded-lg px-2 text-left text-base hover:bg-token-list-hover-background",
          WORKBENCH_SIDEBAR_ROW_FOCUS_CLASS,
          shown ? "text-token-foreground" : "text-token-text-tertiary",
        )}
      >
        <span
          className="flex size-3.5 shrink-0 items-center justify-center rounded-[4px] text-white"
          style={
            shown
              ? { background: tint }
              : { boxShadow: `inset 0 0 0 1.5px color-mix(in srgb, ${tint} 60%, transparent)` }
          }
        >
          {shown ? <CheckmarkIcon className="size-2.5" /> : null}
        </span>
        <span className="min-w-0 truncate">{label}</span>
        {state}
      </button>
      <div className="absolute inset-y-0 right-1 flex items-center gap-1 opacity-0 group-hover/source:opacity-100 has-focus-visible:opacity-100">
        {onSolo ? (
          <button
            type="button"
            onClick={onSolo}
            className="h-5 rounded-md bg-(--color-surface) px-1.5 text-xs text-token-text-secondary outline-hidden hover:text-token-foreground focus-visible:ring-2 focus-visible:ring-token-focus-border"
          >
            {intl.formatMessage({ id: "schedule.home.only", defaultMessage: "Only" })}
          </button>
        ) : null}
        {children}
      </div>
    </div>
  );
}

function Section({
  heading,
  tool,
  children,
}: {
  readonly heading: string;
  readonly tool?: ReactNode;
  readonly children: ReactNode;
}) {
  const [collapsed, setCollapsed] = useState(false);
  return (
    <CodexSidebarSection
      heading={heading}
      tool={tool}
      collapsed={collapsed}
      onToggle={() => setCollapsed(!collapsed)}
    >
      <div className="flex flex-col gap-px">{children}</div>
    </CodexSidebarSection>
  );
}

/** Where in time the calendar is, and what it draws. */
export function CalendarSidebar(frame: Omit<WorkbenchSidebarFrameProps, "children" | "testId">) {
  const intl = useIntl();
  const { place, changePlace, planned, outside, subscriptions, colorOf, shows, toggle, solo } =
    useCalendarHomeSources();
  const members = useMembers().data;
  const scope = { kind: "library", assigned_to_me: !place.everyone } as const;
  const title = intl.formatMessage({
    id: "lib.workbenchWindowTitle.calendar",
    defaultMessage: "Calendar",
  });
  return (
    <WorkbenchSidebarFrame {...frame} testId="calendar-sidebar">
      <nav
        aria-label={title}
        className={cn(
          "sidebar-foreground-muted flex h-full min-h-0 flex-col overflow-hidden",
          WORKBENCH_SIDEBAR_ROW_METRICS_CLASS,
        )}
      >
        <div className="px-row-x">
          <WorkbenchSidebarTitleRow title={title} />
        </div>
        <div className={SIDEBAR_SCROLL_AREA_CLASS} data-app-action-sidebar-scroll="">
          <MiniMonth
            scope={scope}
            shown={calendarDays(place.mode ?? "week", place.day, {
              firstWeekday: firstWeekday(intl.locale),
              weekends: true,
            })}
            onChoose={(day) => changePlace({ day })}
          />
          {planned.length > 0 || outside ? (
            <Section
              heading={intl.formatMessage({
                id: "schedule.home.databases",
                defaultMessage: "Databases",
              })}
            >
              {planned.map((database) => (
                <SourceRow
                  key={database.database_id}
                  label={database.name}
                  color={colorOf(database.database_id)}
                  shown={shows(database.database_id)}
                  onToggle={() => toggle(database.database_id)}
                  onSolo={() => solo(database.database_id)}
                />
              ))}
              {outside ? (
                <SourceRow
                  label={intl.formatMessage({
                    id: "schedule.home.outside",
                    defaultMessage: "Other Pages",
                  })}
                  color={null}
                  shown={shows(OUTSIDE_DATABASES)}
                  onToggle={() => toggle(OUTSIDE_DATABASES)}
                  onSolo={() => solo(OUTSIDE_DATABASES)}
                />
              ) : null}
            </Section>
          ) : null}
          <Section
            heading={intl.formatMessage({
              id: "schedule.home.subscribed",
              defaultMessage: "Subscribed calendars",
            })}
            tool={<SubscribeAction />}
          >
            {subscriptions.map((subscription) => (
              <SourceRow
                key={subscription.subscription_id}
                id={subscription.subscription_id}
                label={subscription.name}
                color={colorOf(subscription.subscription_id)}
                shown={shows(subscription.subscription_id)}
                onToggle={() => toggle(subscription.subscription_id)}
                onSolo={() => solo(subscription.subscription_id)}
                state={<SubscriptionProblem subscription={subscription} />}
              >
                <SubscriptionActions subscription={subscription} />
              </SourceRow>
            ))}
          </Section>
          <Section
            heading={intl.formatMessage({
              id: "schedule.home.beside",
              defaultMessage: "Beside the plan",
            })}
          >
            <SourceRow
              label={intl.formatMessage({
                id: "schedule.home.dueDates",
                defaultMessage: "Due dates",
              })}
              color={null}
              shown={shows(DUE_DATES)}
              onToggle={() => toggle(DUE_DATES)}
            />
            <SourceRow
              label={intl.formatMessage({
                id: "schedule.home.agentWork",
                defaultMessage: "Agent activity",
              })}
              color={null}
              shown={shows(AGENT_WORK)}
              onToggle={() => toggle(AGENT_WORK)}
            />
            {(members?.length ?? 0) > 1 ? (
              <SourceRow
                label={intl.formatMessage({
                  id: "schedule.home.everyone",
                  defaultMessage: "Everyone’s work",
                })}
                color={null}
                shown={place.everyone}
                onToggle={() => changePlace({ everyone: !place.everyone })}
              />
            ) : null}
          </Section>
        </div>
      </nav>
    </WorkbenchSidebarFrame>
  );
}
