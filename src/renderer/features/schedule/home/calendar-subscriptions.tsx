import { useState, type FormEvent } from "react";
import { PlusIcon, ProjectActionsIcon } from "@/components/shared/icons";
import { WarningCircleIcon } from "@/components/shared/icons/plugin-detail-icons";
import {
  CODEX_SIDEBAR_SECTION_ACTION_BUTTON_CLASS,
  CODEX_SIDEBAR_GROUP_ACTION_BUTTON_CLASS,
} from "@/components/workbench/codex-sidebar";
import { NodexButton } from "@/components/ui/button";
import {
  NodexDropdownItem,
  NodexDropdownMenu,
  NodexDropdownSeparator,
} from "@/components/ui/dropdown";
import { NodexCompactFramedInput } from "@/components/ui/input";
import { NodexPopover, NodexPopoverContent, NodexPopoverTrigger } from "@/components/ui/popover";
import { toast } from "@/components/ui/toast";
import { NodexTooltip } from "@/components/ui/tooltip";
import { FormattedMessage, getIntl, useIntl, type IntlShape } from "@/lib/i18n";
import { createBoundedOperationId } from "../../../../shared/operation-identity";
import {
  DAY_MINUTES,
  wallTime,
  type CalendarFeedProblem,
  type CalendarSubscription,
} from "../../../../shared/page-schedule";
import { createUuidV7 } from "../../../../shared/uuid-v7";
import { useCurrentMinute } from "../calendar/calendar-clock";
import { applyScheduleIntent } from "../schedule-history";

type Address = Pick<CalendarSubscription, "subscription_id" | "url"> & {
  readonly name: string | null;
};

/** Saving an address also asks it for its events right away. */
const subscribe = ({ subscription_id, url, name }: Address) =>
  applyScheduleIntent(createBoundedOperationId("calendar.subscribe"), {
    kind: "put_calendar_subscription",
    subscription_id,
    url,
    name,
  });

const reportFailure = (error: unknown): void => {
  console.error("[schedule:subscription]", error);
  toast.danger(
    getIntl().formatMessage({
      id: "schedule.subscription.failed",
      defaultMessage: "Couldn’t change this calendar. Try again.",
    }),
  );
};

const unsubscribe = async (subscription: CalendarSubscription): Promise<void> => {
  try {
    await applyScheduleIntent(createBoundedOperationId("calendar.unsubscribe"), {
      kind: "remove_calendar_subscription",
      subscription_id: subscription.subscription_id,
    });
  } catch (error) {
    reportFailure(error);
    return;
  }
  const intl = getIntl();
  toast.info(
    intl.formatMessage(
      { id: "schedule.subscription.removed", defaultMessage: "Unsubscribed from {name}" },
      { name: subscription.name },
    ),
    {
      action: {
        label: intl.formatMessage({ id: "schedule.actions.undo", defaultMessage: "Undo" }),
        onClick: () => void subscribe(subscription).catch(reportFailure),
      },
    },
  );
};

const problemText = (intl: IntlShape, problem: CalendarFeedProblem): string => {
  switch (problem) {
    case "unreachable":
      return intl.formatMessage({
        id: "schedule.subscription.unreachable",
        defaultMessage: "Can’t reach this calendar. Nodex keeps trying.",
      });
    case "refused":
      return intl.formatMessage({
        id: "schedule.subscription.refused",
        defaultMessage:
          "Nothing is shared at this address any more. Copy a new one from the calendar.",
      });
    case "not_a_calendar":
      return intl.formatMessage({
        id: "schedule.subscription.notACalendar",
        defaultMessage:
          "This address isn’t a calendar. Copy its iCal address, which often ends in .ics.",
      });
    case "too_large":
      return intl.formatMessage({
        id: "schedule.subscription.tooLarge",
        defaultMessage: "This calendar is too large to show.",
      });
  }
};

function SubscriptionForm({
  subscription,
  onDone,
}: {
  /** The subscription being changed, or `null` for a new one. */
  readonly subscription: CalendarSubscription | null;
  readonly onDone: () => void;
}) {
  const intl = useIntl();
  const [url, setUrl] = useState(subscription?.url ?? "");
  const [name, setName] = useState(subscription?.name ?? "");
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!url.trim() || busy) return;
    setBusy(true);
    const wanted = {
      subscription_id: subscription?.subscription_id ?? createUuidV7(),
      url: url.trim(),
      name: name.trim() || null,
    };
    try {
      await subscribe(wanted);
      onDone();
    } catch (error) {
      console.error("[schedule:subscription]", error);
      setRefused(true);
      setBusy(false);
    }
  };
  const addressLabel = intl.formatMessage({
    id: "schedule.subscription.address",
    defaultMessage: "iCal address",
  });
  const nameLabel = intl.formatMessage({
    id: "schedule.subscription.name",
    defaultMessage: "Name",
  });
  return (
    <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-2 p-3">
      <NodexCompactFramedInput
        autoFocus
        type="text"
        inputMode="url"
        aria-label={addressLabel}
        aria-invalid={refused}
        placeholder={addressLabel}
        value={url}
        onChange={(event) => {
          setUrl(event.target.value);
          setRefused(false);
        }}
        className="w-full"
      />
      <NodexCompactFramedInput
        type="text"
        aria-label={nameLabel}
        placeholder={intl.formatMessage({
          id: "schedule.subscription.nameHint",
          defaultMessage: "Name, or the calendar’s own",
        })}
        value={name}
        onChange={(event) => setName(event.target.value)}
        className="w-full"
      />
      <p
        role={refused ? "alert" : undefined}
        className={
          refused ? "text-xs/4 text-danger" : "text-xs/4 text-token-description-foreground"
        }
      >
        {refused ? (
          <FormattedMessage
            id="schedule.subscription.badAddress"
            defaultMessage="Enter an address that starts with https:// or webcal://."
          />
        ) : (
          <FormattedMessage
            id="schedule.subscription.where"
            defaultMessage="Google Calendar, iCloud and Outlook show this address in a calendar’s sharing settings. Only you see these events, and Nodex never changes them."
          />
        )}
      </p>
      <NodexButton type="submit" size="sm" disabled={!url.trim() || busy}>
        {subscription ? (
          <FormattedMessage id="schedule.subscription.save" defaultMessage="Save" />
        ) : (
          <FormattedMessage id="schedule.subscription.subscribe" defaultMessage="Subscribe" />
        )}
      </NodexButton>
    </form>
  );
}

/** Adds a calendar published somewhere else, from its section’s heading. */
export function SubscribeAction() {
  const intl = useIntl();
  const [open, setOpen] = useState(false);
  return (
    <NodexPopover open={open} onOpenChange={setOpen}>
      <NodexPopoverTrigger>
        <button
          type="button"
          aria-label={intl.formatMessage({
            id: "schedule.subscription.add",
            defaultMessage: "Subscribe to a calendar",
          })}
          className={CODEX_SIDEBAR_SECTION_ACTION_BUTTON_CLASS}
        >
          <PlusIcon className="icon-xs" />
        </button>
      </NodexPopoverTrigger>
      <NodexPopoverContent side="right" align="start" className="w-72 p-0">
        <SubscriptionForm subscription={null} onDone={() => setOpen(false)} />
      </NodexPopoverContent>
    </NodexPopover>
  );
}

/** What one subscribed calendar needs beside its name: whether it works, and what can be done. */
export function SubscriptionActions({
  subscription,
}: {
  readonly subscription: CalendarSubscription;
}) {
  const intl = useIntl();
  const [editing, setEditing] = useState(false);
  const options = intl.formatMessage(
    { id: "schedule.subscription.options", defaultMessage: "Options for {name}" },
    { name: subscription.name },
  );
  return (
    <NodexPopover open={editing} onOpenChange={(open) => !open && setEditing(false)}>
      <NodexDropdownMenu
        align="start"
        contentWidth="sm"
        triggerButton={
          <button
            type="button"
            aria-label={options}
            className={CODEX_SIDEBAR_GROUP_ACTION_BUTTON_CLASS}
          >
            <ProjectActionsIcon className="icon-xs shrink-0" />
          </button>
        }
      >
        <NodexDropdownItem onSelect={() => setEditing(true)}>
          {intl.formatMessage({ id: "schedule.subscription.edit", defaultMessage: "Edit…" })}
        </NodexDropdownItem>
        <NodexDropdownItem onSelect={() => void subscribe(subscription).catch(reportFailure)}>
          {intl.formatMessage({
            id: "schedule.subscription.refresh",
            defaultMessage: "Refresh now",
          })}
        </NodexDropdownItem>
        <NodexDropdownSeparator />
        <NodexDropdownItem onSelect={() => void unsubscribe(subscription)}>
          {intl.formatMessage({
            id: "schedule.subscription.unsubscribe",
            defaultMessage: "Unsubscribe",
          })}
        </NodexDropdownItem>
      </NodexDropdownMenu>
      <NodexPopoverContent
        side="right"
        align="start"
        className="w-72 p-0"
        anchor={() =>
          document.querySelector(`[data-calendar-source="${subscription.subscription_id}"]`)
        }
      >
        <SubscriptionForm subscription={subscription} onDone={() => setEditing(false)} />
      </NodexPopoverContent>
    </NodexPopover>
  );
}

/** How long a calendar's events stay good while its address, or this computer, is offline. */
const FRESH_MINUTES = DAY_MINUTES;

/** Says why a calendar shows old events, or none. */
export function SubscriptionProblem({
  subscription: { problem, refreshed_at },
}: {
  readonly subscription: CalendarSubscription;
}) {
  const intl = useIntl();
  const now = useCurrentMinute();
  if (!problem) return null;
  if (
    problem === "unreachable" &&
    refreshed_at &&
    now - wallTime(new Date(refreshed_at)) < FRESH_MINUTES
  )
    return null;
  const text = problemText(intl, problem);
  return (
    <NodexTooltip tooltipContent={text} side="right">
      <span role="img" aria-label={text} className="flex shrink-0 text-warning">
        <WarningCircleIcon className="size-3.5" />
      </span>
    </NodexTooltip>
  );
}
