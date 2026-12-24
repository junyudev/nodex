import { useState, type ReactNode } from "react";
import { CalendarIcon } from "@/components/shared/icons";
import { preloadDateCalendar } from "@/components/ui/deferred-date-calendar";
import { NodexPopover, NodexPopoverContent, NodexPopoverTrigger } from "@/components/ui/popover";
import { formatDatabaseDateValue } from "@/lib/database-property-display-format";
import { useIntl } from "@/lib/i18n";
import { useMountAction } from "@/lib/use-mount-action";
import { cn } from "@/lib/utils";
import type {
  DatabaseDateFormatV2,
  DatabaseTimeFormatV2,
} from "../../../shared/database-module-v2";
import { dateValueText, parseDateValue, type DateValue } from "../../../shared/date-value";
import { DateValuePanel } from "./date-value-panel";
import { PropertyEmptyValue } from "./property-empty-value";
import {
  DATABASE_PAGE_PROPERTY_BORDERLESS_VALUE_CLASS_NAME,
  DATABASE_PROPERTY_VALUE_CHIP_CLASS_NAME,
  type DatabasePropertyValuePresentation,
} from "./property-value-chip";

export type DatePropertyEditorHost = "popover" | "embedded";

export function DatePropertyEditor({
  label,
  dayOnly = false,
  value,
  revision,
  disabled,
  presentation,
  dateFormat = "full",
  timeFormat = "twelve_hour",
  triggerIcon,
  host = "popover",
  openOnMount = false,
  onRequestClose,
  onChange,
}: {
  readonly label: string;
  /** The value is always one whole day, such as a due date or the day a filter compares with. */
  readonly dayOnly?: boolean;
  /** The stored text, as `parseDateValue` reads it. */
  readonly value: string | null;
  readonly revision: number;
  readonly disabled: boolean;
  readonly presentation: DatabasePropertyValuePresentation;
  readonly dateFormat?: DatabaseDateFormatV2;
  readonly timeFormat?: DatabaseTimeFormatV2;
  readonly triggerIcon?: ReactNode;
  readonly host?: DatePropertyEditorHost;
  readonly openOnMount?: boolean;
  readonly onRequestClose?: () => void;
  readonly onChange: (value: string | null) => void;
}) {
  const intl = useIntl();
  const [open, setOpen] = useState(false);
  const source = JSON.stringify([value, revision]);
  // What was just written reads as the value until the stored one changes, or the editor reopens.
  const [written, setWritten] = useState<{
    readonly source: string;
    readonly text: string | null;
  } | null>(null);
  const text = written?.source === source ? written.text : value;
  const date = parseDateValue(text);
  if (disabled && open) setOpen(false);

  const write = (next: DateValue | null) => {
    if (disabled) return;
    const nextText = next && dateValueText(next);
    if (nextText === text) return;
    setWritten({ source, text: nextText });
    onChange(nextText);
  };
  const changeOpen = (next: boolean) => {
    if (host === "embedded" || (next && disabled)) return;
    setOpen(next);
    if (next) setWritten(null);
  };
  useMountAction(openOnMount && host === "popover" && !disabled, () => changeOpen(true));

  const panel = (
    <DateValuePanel
      label={label}
      value={date}
      revision={source}
      dayOnly={dayOnly}
      disabled={disabled}
      autoFocus
      onChange={write}
      onClose={() => {
        setOpen(false);
        onRequestClose?.();
      }}
    />
  );
  if (host === "embedded") return <div className="w-full min-w-0 overflow-hidden">{panel}</div>;
  return (
    <NodexPopover open={open} onOpenChange={changeOpen}>
      <NodexPopoverTrigger disabled={disabled}>
        <button
          type="button"
          aria-label={intl.formatMessage(
            { id: "components.datePropertyEditor.edit", defaultMessage: "Edit {label}" },
            { label },
          )}
          onPointerEnter={() => void preloadDateCalendar()}
          onFocus={() => void preloadDateCalendar()}
          className={cn(
            "inline-flex min-h-6 min-w-0 items-center gap-1.5 rounded-md px-1 text-left outline-hidden",
            "text-token-text-secondary hover:bg-token-foreground/5 focus-visible:ring-2 focus-visible:ring-token-focus-border disabled:opacity-50",
            presentation === "page"
              ? cn(
                  "text-sm",
                  DATABASE_PAGE_PROPERTY_BORDERLESS_VALUE_CLASS_NAME,
                  date && "text-token-text-primary",
                )
              : presentation === "list" || presentation === "board"
                ? DATABASE_PROPERTY_VALUE_CHIP_CLASS_NAME
                : "text-[11px]",
          )}
        >
          {date
            ? (triggerIcon ?? (
                <CalendarIcon className="icon-2xs shrink-0 text-token-description-foreground" />
              ))
            : null}
          {date ? (
            <span className="truncate">
              {formatDatabaseDateValue({
                value: date,
                dateFormat,
                timeFormat,
                locale: intl.locale,
              })}
            </span>
          ) : (
            <PropertyEmptyValue />
          )}
        </button>
      </NodexPopoverTrigger>
      <NodexPopoverContent align="start" className="w-[280px] overflow-hidden p-0">
        {panel}
      </NodexPopoverContent>
    </NodexPopover>
  );
}
