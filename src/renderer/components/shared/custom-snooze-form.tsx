import { useId, useRef, useState, type KeyboardEvent } from "react";
import { MAX_SNOOZE_DAYS, latestSnoozeInstant } from "@nodex/mobile-protocol/snooze-options";
import { ChevronDownIcon, ClockIcon } from "@/components/shared/icons";
import { NodexDateCalendar } from "@/components/ui/date-calendar";
import {
  NodexDialogAction,
  NodexDialogBody,
  NodexDialogForm,
  NodexDialogTitle,
} from "@/components/ui/dialog";
import { NodexPopover, NodexPopoverContent, NodexPopoverTrigger } from "@/components/ui/popover";
import { NodexSegmentedControl } from "@/components/ui/segmented-control";
import { describeReturnDistance, describeSnoozeReturn, formatSnoozeDay } from "@/lib/chat-snooze";
import {
  customSnoozeInstant,
  customSnoozeProblem,
  formatClockMinutes,
  initialCustomSnooze,
  parseClockMinutes,
  snoozeDraftOnDay,
  snoozeTimeSlots,
  stepSnoozeLength,
  switchCustomSnooze,
  type CustomSnooze,
  type CustomSnoozeProblem,
  type SnoozeDraft,
  type SnoozeLength,
} from "@/lib/custom-snooze-time";
import { useIntl } from "@/lib/i18n";
import { useSnoozeMode } from "@/lib/snooze-options";
import { cn } from "@/lib/utils";
import { SNOOZE_FIELD_CLASS_NAME, SnoozeUnitPicker } from "./snooze-fields";
import { SnoozeOptionsEditor } from "./snooze-options-editor";

/**
 * Picks any later time to snooze until, as a return date or as a length. One set of values shows
 * at a time, so what Snooze does is never in doubt, and the line above the buttons says the same
 * moment the other way round. The options editor opens in place and keeps the unfinished choice.
 */
export function CustomSnoozeForm({ onChoose }: { readonly onChoose: (until: string) => void }) {
  // Every rule reads the moment the dialog opened, so the choices hold still while it is open.
  const [openedAt] = useState(() => new Date());
  const [mode, rememberMode] = useSnoozeMode();
  const [custom, setCustom] = useState(() => initialCustomSnooze(mode, openedAt));
  const [view, setView] = useState<"time" | "options" | "returned">("time");
  if (view === "options") return <SnoozeOptionsEditor onBack={() => setView("returned")} />;
  return (
    <SnoozeTimeForm
      now={openedAt}
      custom={custom}
      returned={view === "returned"}
      onChange={(next) => {
        setCustom(next);
        if (next.mode !== custom.mode) rememberMode(next.mode);
      }}
      onEditOptions={() => setView("options")}
      onChoose={onChoose}
    />
  );
}

function SnoozeTimeForm({
  now,
  custom,
  returned,
  onChange,
  onEditOptions,
  onChoose,
}: {
  readonly now: Date;
  readonly custom: CustomSnooze;
  /** Whether the options editor just closed; focus returns to the button that opened it. */
  readonly returned: boolean;
  readonly onChange: (custom: CustomSnooze) => void;
  readonly onEditOptions: () => void;
  readonly onChoose: (until: string) => void;
}) {
  const intl = useIntl();
  const [unreadable, setUnreadable] = useState(false);
  const instant = customSnoozeInstant(custom, now);
  const problem = customSnoozeProblem(instant, now);
  const ready = !unreadable && problem === null && instant !== null;
  const problemText = (): string => {
    if (unreadable)
      return intl.formatMessage({
        id: "shared.snoozeMenu.unreadableTime",
        defaultMessage: "Couldn’t read that time",
      });
    const texts: Readonly<Record<CustomSnoozeProblem, string>> = {
      missing: intl.formatMessage({
        id: "shared.snoozeMenu.missingLength",
        defaultMessage: "Enter a length",
      }),
      past: intl.formatMessage({
        id: "shared.snoozeMenu.pastTime",
        defaultMessage: "That time has passed",
      }),
      far: intl.formatMessage(
        { id: "shared.snoozeMenu.tooFar", defaultMessage: "Snooze for up to {days} days" },
        { days: MAX_SNOOZE_DAYS },
      ),
    };
    return texts[problem ?? "missing"];
  };
  return (
    <NodexDialogForm
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) onChoose(instant.toISOString());
      }}
    >
      {/* The close button sits in the corner this row leaves free. */}
      <div className="-mt-1 flex h-6 items-center gap-2 pr-7">
        <NodexDialogTitle className="flex-1">
          {intl.formatMessage({
            id: "shared.snoozeMenu.customTitle",
            defaultMessage: "Snooze until",
          })}
        </NodexDialogTitle>
        <NodexSegmentedControl
          size="sm"
          ariaLabel={intl.formatMessage({
            id: "shared.snoozeMenu.mode",
            defaultMessage: "Pick by date or length",
          })}
          value={custom.mode}
          onChange={(mode) => {
            setUnreadable(false);
            onChange(switchCustomSnooze(custom, mode, now));
          }}
          options={[
            {
              value: "date",
              label: intl.formatMessage({ id: "shared.snoozeMenu.date", defaultMessage: "Date" }),
            },
            {
              value: "length",
              label: intl.formatMessage({
                id: "shared.snoozeMenu.length",
                defaultMessage: "Length",
              }),
            },
          ]}
        />
      </div>
      <NodexDialogBody>
        {custom.mode === "date" ? (
          <DateFields
            now={now}
            draft={custom.draft}
            autoFocus={!returned}
            unreadable={unreadable}
            onUnreadableChange={setUnreadable}
            onChange={(draft) => onChange({ ...custom, draft, edited: "date" })}
          />
        ) : (
          <LengthFields
            length={custom.length}
            autoFocus={!returned}
            invalid={problem !== null}
            onChange={(length) => onChange({ ...custom, length, edited: "length" })}
          />
        )}
        <p
          aria-live="polite"
          data-snooze-reading={ready ? "return" : "problem"}
          className={cn(
            "pt-2.5 text-sm",
            ready ? "text-token-description-foreground" : "text-(--yellow-text)",
          )}
        >
          {!ready
            ? problemText()
            : custom.mode === "date"
              ? describeReturnDistance(instant, now)
              : describeSnoozeReturn(instant.toISOString(), now, intl.locale)}
        </p>
      </NodexDialogBody>
      <NodexDialogBody>
        <div className="flex items-center justify-between gap-3">
          <NodexDialogAction
            autoFocus={returned}
            className="-ml-2.5 px-2.5"
            data-app-action-edit-snooze-options=""
            onClick={onEditOptions}
          >
            {intl.formatMessage({
              id: "shared.snoozeMenu.editOptions",
              defaultMessage: "Edit options",
            })}
          </NodexDialogAction>
          <NodexDialogAction type="submit" tone="primary" disabled={!ready}>
            {intl.formatMessage({ id: "shared.snoozeMenu.snooze", defaultMessage: "Snooze" })}
          </NodexDialogAction>
        </div>
      </NodexDialogBody>
    </NodexDialogForm>
  );
}

const startOfMonth = (day: Date) => new Date(day.getFullYear(), day.getMonth(), 1);

function DateFields({
  now,
  draft,
  autoFocus,
  unreadable,
  onUnreadableChange,
  onChange,
}: {
  readonly now: Date;
  readonly draft: SnoozeDraft;
  readonly autoFocus: boolean;
  readonly unreadable: boolean;
  readonly onUnreadableChange: (unreadable: boolean) => void;
  readonly onChange: (draft: SnoozeDraft) => void;
}) {
  const intl = useIntl();
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState(() => startOfMonth(draft.day));
  const pickDay = (day: Date) => {
    onUnreadableChange(false);
    onChange(snoozeDraftOnDay(day, draft.minutes, now));
    setOpen(false);
  };
  return (
    <div className="grid grid-cols-[1.55fr_1fr] gap-2">
      <NodexPopover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) setMonth(startOfMonth(draft.day));
        }}
      >
        <NodexPopoverTrigger>
          <button
            type="button"
            autoFocus={autoFocus}
            aria-label={intl.formatMessage(
              { id: "shared.snoozeMenu.dateValue", defaultMessage: "Date: {date}" },
              { date: formatSnoozeDay(draft.day, now, intl.locale) },
            )}
            data-app-action-snooze-date=""
            className={cn(
              SNOOZE_FIELD_CLASS_NAME,
              "cursor-interaction justify-between hover:bg-token-foreground/8 aria-expanded:ring-1 aria-expanded:ring-token-focus-border",
            )}
          >
            <span className="truncate">{formatSnoozeDay(draft.day, now, intl.locale)}</span>
            <ChevronDownIcon className="icon-2xs shrink-0 text-token-description-foreground" />
          </button>
        </NodexPopoverTrigger>
        <NodexPopoverContent className="w-60 px-0 pb-0">
          <NodexDateCalendar
            selected={draft.day}
            month={month}
            minDate={now}
            maxDate={latestSnoozeInstant(now)}
            onMonthChange={setMonth}
            onToday={() => pickDay(now)}
            onSelect={(day) => pickDay(day ?? draft.day)}
          />
        </NodexPopoverContent>
      </NodexPopover>
      <TimeField
        now={now}
        draft={draft}
        unreadable={unreadable}
        onUnreadableChange={onUnreadableChange}
        onChange={(minutes) => onChange({ day: draft.day, minutes })}
      />
    </div>
  );
}

/** A time of day that is typed or taken from the half hours listed under it. */
function TimeField({
  now,
  draft,
  unreadable,
  onUnreadableChange,
  onChange,
}: {
  readonly now: Date;
  readonly draft: SnoozeDraft;
  readonly unreadable: boolean;
  readonly onUnreadableChange: (unreadable: boolean) => void;
  readonly onChange: (minutes: number) => void;
}) {
  const intl = useIntl();
  const listId = useId();
  const fieldRef = useRef<HTMLLabelElement>(null);
  const [open, setOpen] = useState(false);
  // What the person is typing; the field otherwise shows the chosen time.
  const [text, setText] = useState<string | null>(null);
  const slots = snoozeTimeSlots(draft.day, now, intl.locale);
  const optionId = (minutes: number) => `${listId}-${minutes}`;
  const choose = (minutes: number) => {
    setText(null);
    onUnreadableChange(false);
    onChange(minutes);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    setOpen(true);
    const enabled = slots.filter((slot) => !slot.disabled);
    const next =
      event.key === "ArrowDown"
        ? enabled.find((slot) => slot.minutes > draft.minutes)
        : enabled.findLast((slot) => slot.minutes < draft.minutes);
    if (next) choose(next.minutes);
  };
  return (
    <NodexPopover
      open={open}
      onOpenChange={(next, details) => {
        // A press on the field itself keeps its list open.
        const target = details.event.target;
        if (!next && target instanceof Node && fieldRef.current?.contains(target)) return;
        setOpen(next);
      }}
    >
      <label ref={fieldRef} className={cn(SNOOZE_FIELD_CLASS_NAME, "cursor-text")}>
        <input
          role="combobox"
          aria-label={intl.formatMessage({
            id: "shared.snoozeMenu.time",
            defaultMessage: "Time",
          })}
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-activedescendant={
            open && slots.some((slot) => slot.minutes === draft.minutes)
              ? optionId(draft.minutes)
              : undefined
          }
          aria-invalid={unreadable}
          autoComplete="off"
          spellCheck={false}
          data-app-action-snooze-time=""
          value={text ?? formatClockMinutes(draft.minutes, intl.locale)}
          onFocus={(event) => event.currentTarget.select()}
          onClick={() => setOpen(true)}
          onChange={(event) => {
            const typed = event.currentTarget.value;
            const minutes = parseClockMinutes(typed, intl.locale);
            setText(typed);
            onUnreadableChange(minutes === null);
            if (minutes !== null) onChange(minutes);
          }}
          onBlur={() => {
            setText(null);
            setOpen(false);
            onUnreadableChange(false);
          }}
          onKeyDown={onKeyDown}
          className="h-full min-w-0 flex-1 bg-transparent tabular-nums outline-hidden"
        />
        <ClockIcon className="icon-xs shrink-0 text-token-description-foreground" />
      </label>
      <NodexPopoverContent
        anchor={fieldRef}
        initialFocus={false}
        finalFocus={false}
        className="w-(--anchor-width) min-w-28"
      >
        <div
          id={listId}
          role="listbox"
          className="max-h-52 overflow-y-auto"
          aria-label={intl.formatMessage({
            id: "shared.snoozeMenu.time",
            defaultMessage: "Time",
          })}
          // Typing continues in the field while its list is used.
          onPointerDown={(event) => event.preventDefault()}
          onMouseDown={(event) => event.preventDefault()}
        >
          {slots.map((slot) => {
            const selected = slot.minutes === draft.minutes;
            return (
              <div
                key={slot.minutes}
                ref={selected ? (row) => row?.scrollIntoView({ block: "nearest" }) : undefined}
                id={optionId(slot.minutes)}
                role="option"
                aria-selected={selected}
                aria-disabled={slot.disabled || undefined}
                onClick={() => {
                  if (slot.disabled) return;
                  choose(slot.minutes);
                  setOpen(false);
                }}
                className={cn(
                  "flex h-7 shrink-0 cursor-interaction items-center rounded-md px-2 text-sm tabular-nums",
                  selected && !slot.disabled
                    ? "bg-chart-blue text-(--app-color-text-on-accent)"
                    : slot.disabled
                      ? "cursor-default text-token-description-foreground/35"
                      : "text-token-foreground hover:bg-token-list-hover-background",
                )}
              >
                {slot.label}
              </div>
            );
          })}
        </div>
      </NodexPopoverContent>
    </NodexPopover>
  );
}

const STEP_BUTTON_CLASS_NAME =
  "flex size-6 shrink-0 cursor-interaction items-center justify-center rounded-md text-token-description-foreground outline-hidden hover:bg-token-foreground/8 hover:text-token-foreground focus-visible:ring-2 focus-visible:ring-token-focus-border";

function LengthFields({
  length,
  autoFocus,
  invalid,
  onChange,
}: {
  readonly length: SnoozeLength;
  readonly autoFocus: boolean;
  readonly invalid: boolean;
  readonly onChange: (length: SnoozeLength) => void;
}) {
  const intl = useIntl();
  const step = (by: 1 | -1) => onChange(stepSnoozeLength(length, by));
  return (
    <div className="grid grid-cols-[1.55fr_1fr] gap-2">
      <div className={cn(SNOOZE_FIELD_CLASS_NAME, "px-1")}>
        <button
          type="button"
          aria-label={intl.formatMessage({
            id: "shared.snoozeMenu.shorter",
            defaultMessage: "Shorter",
          })}
          className={STEP_BUTTON_CLASS_NAME}
          onClick={() => step(-1)}
        >
          −
        </button>
        <input
          autoFocus={autoFocus}
          inputMode="decimal"
          autoComplete="off"
          aria-label={intl.formatMessage({
            id: "shared.snoozeMenu.length",
            defaultMessage: "Length",
          })}
          aria-invalid={invalid}
          data-app-action-snooze-length=""
          value={length.count}
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => onChange({ ...length, count: event.currentTarget.value })}
          onKeyDown={(event) => {
            if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
            event.preventDefault();
            step(event.key === "ArrowUp" ? 1 : -1);
          }}
          className="h-full min-w-0 flex-1 bg-transparent text-center tabular-nums outline-hidden"
        />
        <button
          type="button"
          aria-label={intl.formatMessage({
            id: "shared.snoozeMenu.longer",
            defaultMessage: "Longer",
          })}
          className={STEP_BUTTON_CLASS_NAME}
          onClick={() => step(1)}
        >
          +
        </button>
      </div>
      <SnoozeUnitPicker
        count={Number(length.count)}
        value={length.unit}
        onChange={(unit) => onChange({ ...length, unit })}
      />
    </div>
  );
}
