import type { SnoozeUnit } from "@nodex/mobile-protocol/snooze-options";
import {
  NodexDropdownButtonTrigger,
  NodexDropdownMenu,
  NodexDropdownRadioGroup,
  NodexDropdownRadioItem,
} from "@/components/ui/dropdown";
import { useIntl } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** One field of the custom time or of the options editor: a plain fill, ringed while it is in use. */
export const SNOOZE_FIELD_CLASS_NAME =
  "flex h-8 w-full min-w-0 items-center gap-2 rounded-lg bg-token-foreground/5 px-2.5 text-left text-sm text-token-foreground outline-hidden focus-within:ring-1 focus-within:ring-token-focus-border focus-visible:ring-1 focus-visible:ring-token-focus-border";

export interface SnoozeSelectOption<Value extends string> {
  readonly value: Value;
  readonly label: string;
}

/** Picks one value in such a field. */
export function SnoozeSelect<Value extends string>({
  label,
  value,
  options,
  onChange,
  className,
}: {
  readonly label: string;
  readonly value: Value;
  readonly options: readonly SnoozeSelectOption<Value>[];
  readonly onChange: (value: Value) => void;
  readonly className?: string;
}) {
  const selected = options.find((option) => option.value === value)?.label ?? "";
  return (
    <NodexDropdownMenu
      contentWidth="xs"
      triggerButton={
        <NodexDropdownButtonTrigger
          aria-label={`${label}: ${selected}`}
          chrome="transparent"
          className={cn(SNOOZE_FIELD_CLASS_NAME, "gap-1 hover:bg-token-foreground/8", className)}
        >
          <span className="truncate">{selected}</span>
        </NodexDropdownButtonTrigger>
      }
    >
      <NodexDropdownRadioGroup
        value={value}
        onValueChange={(next) => {
          const option = options.find((candidate) => candidate.value === next);
          if (option) onChange(option.value);
        }}
      >
        {options.map((option) => (
          <NodexDropdownRadioItem key={option.value} value={option.value}>
            {option.label}
          </NodexDropdownRadioItem>
        ))}
      </NodexDropdownRadioGroup>
    </NodexDropdownMenu>
  );
}

export function SnoozeUnitPicker({
  count,
  value,
  onChange,
  className,
}: {
  /** What the unit follows, which decides its plural. */
  readonly count: number;
  readonly value: SnoozeUnit;
  readonly onChange: (unit: SnoozeUnit) => void;
  readonly className?: string;
}) {
  const intl = useIntl();
  return (
    <SnoozeSelect<SnoozeUnit>
      label={intl.formatMessage({ id: "shared.snoozeMenu.unit", defaultMessage: "Unit" })}
      value={value}
      onChange={onChange}
      className={className}
      options={[
        {
          value: "minutes",
          label: intl.formatMessage(
            {
              id: "shared.snoozeMenu.minutesUnit",
              defaultMessage: "{count, plural, one {minute} other {minutes}}",
            },
            { count: count || 0 },
          ),
        },
        {
          value: "hours",
          label: intl.formatMessage(
            {
              id: "shared.snoozeMenu.hoursUnit",
              defaultMessage: "{count, plural, one {hour} other {hours}}",
            },
            { count: count || 0 },
          ),
        },
        {
          value: "days",
          label: intl.formatMessage(
            {
              id: "shared.snoozeMenu.daysUnit",
              defaultMessage: "{count, plural, one {day} other {days}}",
            },
            { count: count || 0 },
          ),
        },
      ]}
    />
  );
}
