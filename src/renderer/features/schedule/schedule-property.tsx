import { useRef, useState, type ReactNode } from "react";
import { preloadDateCalendar } from "@/components/ui/deferred-date-calendar";
import { PropertyEmptyValue } from "@/components/database/property-empty-value";
import {
  DATABASE_PAGE_PROPERTY_BORDERLESS_VALUE_CLASS_NAME,
  DATABASE_PROPERTY_VALUE_CHIP_CLASS_NAME,
} from "@/components/database/property-value-chip";
import { CalendarIcon, RepeatIcon } from "@/components/shared/icons";
import { NodexPopover, NodexPopoverContent, NodexPopoverTrigger } from "@/components/ui/popover";
import { useIntl } from "@/lib/i18n";
import { useMountAction } from "@/lib/use-mount-action";
import { cn } from "@/lib/utils";
import type { ScheduleOccurrence, ScheduleSlot } from "../../../shared/page-schedule";
import { ScheduleEditor } from "./schedule-editor";
import { formatRepeat, formatSlot } from "./schedule-format";
import { usePageSchedule } from "./schedule-runtime";
import { isSuggested } from "./schedule-suggestions";

const EDITOR_CLASS_NAME = "w-[288px] p-0";

const editLabel = {
  id: "schedule.property.edit",
  defaultMessage: "Edit schedule",
} as const;

/** The Schedule row of a Page: when it is next and how it repeats, edited in a popover. */
export function PageScheduleValue({
  pageId,
  known,
  openOnMount = false,
}: {
  readonly pageId: string;
  /** The slot the Page's row already carries, shown until its whole schedule arrives. */
  readonly known: ScheduleSlot | null;
  readonly openOnMount?: boolean;
}) {
  const intl = useIntl();
  const schedule = usePageSchedule(pageId);
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  useMountAction(openOnMount, () => {
    triggerRef.current?.focus();
    setOpen(true);
  });
  const current = schedule === undefined ? null : (schedule?.current ?? null);
  const slot = schedule === undefined ? known : (current?.slot ?? null);
  const suggested = schedule?.occurrences.filter(isSuggested) ?? [];
  return (
    <NodexPopover open={open && schedule !== undefined} onOpenChange={setOpen}>
      <NodexPopoverTrigger>
        <button
          ref={triggerRef}
          type="button"
          aria-label={intl.formatMessage(editLabel)}
          onPointerEnter={() => void preloadDateCalendar()}
          className={cn(
            "flex min-w-0 items-center gap-2 text-left text-sm/5",
            DATABASE_PAGE_PROPERTY_BORDERLESS_VALUE_CLASS_NAME,
          )}
        >
          {slot ? (
            <>
              <CalendarIcon className="icon-2xs shrink-0 text-token-description-foreground" />
              <span
                className={cn(
                  "truncate",
                  current?.done ? "text-token-text-secondary" : "text-token-text-primary",
                )}
              >
                {formatSlot(intl, slot)}
              </span>
              {schedule?.repeat ? (
                <span className="flex min-w-0 items-center gap-1 text-token-text-secondary">
                  <RepeatIcon className="icon-2xs shrink-0" />
                  <span className="truncate">
                    {formatRepeat(intl, schedule.repeat, slot.start)}
                  </span>
                </span>
              ) : null}
            </>
          ) : suggested.length === 0 ? (
            <PropertyEmptyValue />
          ) : null}
          {suggested.length > 0 ? (
            <span className="truncate rounded-md border border-dashed border-token-foreground/25 px-1.5 text-xs/5 text-token-text-secondary">
              {intl.formatMessage(
                {
                  id: "schedule.property.suggested",
                  defaultMessage:
                    "{count, plural, one {{time} suggested} other {# times suggested}}",
                },
                { count: suggested.length, time: formatSlot(intl, suggested[0]!.slot) },
              )}
            </span>
          ) : null}
        </button>
      </NodexPopoverTrigger>
      <NodexPopoverContent align="start" className={EDITOR_CLASS_NAME} initialFocus={false}>
        {schedule === undefined ? null : (
          <ScheduleEditor pageId={pageId} schedule={schedule} onClose={() => setOpen(false)} />
        )}
      </NodexPopoverContent>
    </NodexPopover>
  );
}

/** The editor of a Page whose schedule a list, a board or a calendar only shows in brief. */
export function PageScheduleEditorLoader({
  pageId,
  opened,
  onPlace,
  onClose,
}: {
  readonly pageId: string;
  readonly opened?: ScheduleOccurrence;
  readonly onPlace?: (slot: ScheduleSlot) => void;
  readonly onClose: () => void;
}) {
  const schedule = usePageSchedule(pageId);
  if (schedule === undefined) return <div aria-hidden="true" className="h-96" />;
  return (
    <ScheduleEditor
      key={opened?.key ?? pageId}
      pageId={pageId}
      schedule={schedule}
      onClose={onClose}
      {...(opened ? { opened } : {})}
      {...(onPlace ? { onPlace } : {})}
    />
  );
}

/** The Schedule field of a list row or a board card. It reads the row, and the Page once opened. */
export function ScheduleFieldValue({
  pageId,
  slot,
  icon,
  className,
}: {
  readonly pageId: string;
  readonly slot: ScheduleSlot | null;
  readonly icon?: ReactNode;
  readonly className?: string;
}) {
  const intl = useIntl();
  const [open, setOpen] = useState(false);
  return (
    <NodexPopover open={open} onOpenChange={setOpen}>
      <NodexPopoverTrigger>
        <button
          type="button"
          aria-label={intl.formatMessage(editLabel)}
          onPointerEnter={() => void preloadDateCalendar()}
          className={cn(DATABASE_PROPERTY_VALUE_CHIP_CLASS_NAME, className)}
        >
          {slot ? (icon ?? <CalendarIcon />) : null}
          {slot ? (
            <span className="truncate">{formatSlot(intl, slot)}</span>
          ) : (
            <PropertyEmptyValue />
          )}
        </button>
      </NodexPopoverTrigger>
      <NodexPopoverContent align="start" className={EDITOR_CLASS_NAME} initialFocus={false}>
        <PageScheduleEditorLoader pageId={pageId} onClose={() => setOpen(false)} />
      </NodexPopoverContent>
    </NodexPopover>
  );
}
