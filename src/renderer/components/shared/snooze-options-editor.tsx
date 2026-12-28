import { useId, useLayoutEffect, useRef, useState } from "react";
import {
  DEFAULT_SNOOZE_OPTIONS,
  formatSnoozeOption,
  MAX_SNOOZE_MINUTES,
  MAX_SNOOZE_OPTIONS,
  MINUTES_PER_DAY,
  MINUTES_PER_HOUR,
  parseSnoozeOption,
  parseSnoozeOptions,
  resolveSnoozeOption,
  SNOOZE_WEEKDAYS,
  splitSnoozeMinutes,
  type SnoozeDay,
  type SnoozeOption,
  type SnoozeUnit,
} from "@nodex/mobile-protocol/snooze-options";
import { ChevronRightIcon, CloseIcon } from "@/components/shared/icons";
import { NodexButton } from "@/components/ui/button";
import {
  SNOOZE_OPTIONS_TITLE,
  describeSnoozeOptions,
  noteSnoozeOption,
  sortSnoozeOptions,
} from "@/lib/chat-snooze";
import { formatClockMinutes, parseClockMinutes } from "@/lib/custom-snooze-time";
import { useIntl } from "@/lib/i18n";
import { useSnoozeOptionSettings } from "@/lib/snooze-options";
import { cn } from "@/lib/utils";
import { sameSnoozeOptions } from "../../../shared/snooze-options";
import { SNOOZE_FIELD_CLASS_NAME, SnoozeSelect, SnoozeUnitPicker } from "./snooze-fields";

const MORNING_MINUTES = 9 * MINUTES_PER_HOUR;
const UNIT_MINUTES: Readonly<Record<SnoozeUnit, number>> = {
  minutes: 1,
  hours: MINUTES_PER_HOUR,
  days: MINUTES_PER_DAY,
};
/** What Add offers, in order, skipping the ones already listed; there are more than fit. */
const ADDABLE_OPTIONS = [...DEFAULT_SNOOZE_OPTIONS, "30m", "saturday 9:00", "1d"];

/** The person's options as the editor lists them, soonest return first. */
interface EditedOption {
  readonly id: number;
  readonly option: SnoozeOption;
}

const listByReturn = (texts: readonly string[], now: Date): readonly EditedOption[] =>
  sortSnoozeOptions(parseSnoozeOptions(texts), now).map(({ option }, id) => ({ id, option }));

/**
 * Edits the snooze options every menu offers. Each change is saved at once; the rows keep their
 * places while they are edited and take the menus' order the next time the editor opens. A time
 * that has passed today, or repeats another one, says why menus leave it out.
 */
export function SnoozeOptionsEditor({ onBack }: { readonly onBack?: () => void }) {
  const intl = useIntl();
  const titleId = useId();
  const { texts, isLoading, update } = useSnoozeOptionSettings();
  const [now] = useState(() => new Date());
  // Null until something is edited, so the list follows the settings that finish loading.
  const [edited, setEdited] = useState<readonly EditedOption[] | null>(null);
  const rows = edited ?? listByReturn(texts, now);
  const save = (next: readonly EditedOption[]) => {
    setEdited(next);
    void update(next.map(({ option }) => formatSnoozeOption(option))).catch(() => undefined);
  };
  const full = rows.length >= MAX_SNOOZE_OPTIONS;
  const listed = rows.map(({ option }) => formatSnoozeOption(option));
  const isDefault = sameSnoozeOptions(listed.toSorted(), DEFAULT_SNOOZE_OPTIONS.toSorted());
  const add = () => {
    const text = ADDABLE_OPTIONS.find((candidate) => !listed.includes(candidate));
    const option = text ? parseSnoozeOption(text) : null;
    if (option) save([...rows, { id: Math.max(-1, ...rows.map((row) => row.id)) + 1, option }]);
  };
  // A pressed button can go with its row, or once the list is full or back to the first one. Focus
  // then stays in the editor, where the keyboard and Escape go on working.
  const editorRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const focused = document.activeElement;
    if (edited && (focused === document.body || focused?.matches(":disabled")))
      editorRef.current?.focus({ preventScroll: true });
  }, [edited]);
  const seen = new Set<number>();
  return (
    <div
      ref={editorRef}
      role="group"
      tabIndex={-1}
      aria-labelledby={titleId}
      data-snooze-options-editor=""
      className="flex w-84 max-w-full flex-col gap-2 outline-hidden"
    >
      <div className="flex h-6 items-center gap-1">
        {onBack ? (
          <NodexButton
            autoFocus
            size="icon-xs"
            variant="ghost"
            className="-ml-1"
            aria-label={intl.formatMessage({
              id: "shared.snoozeOptions.back",
              defaultMessage: "Back",
            })}
            onClick={onBack}
          >
            <ChevronRightIcon className="icon-xs rotate-180" />
          </NodexButton>
        ) : null}
        <span id={titleId} className="min-w-0 flex-1 truncate text-sm font-medium">
          {intl.formatMessage(SNOOZE_OPTIONS_TITLE)}
        </span>
      </div>
      <div>
        {rows.length > 0 ? (
          <ul className="flex flex-col gap-1">
            {rows.map((row, index) => {
              const at = resolveSnoozeOption(row.option, now);
              const past = at <= now;
              const repeated = !past && seen.has(at.getTime());
              seen.add(at.getTime());
              return (
                <SnoozeOptionRow
                  key={row.id}
                  position={index + 1}
                  option={row.option}
                  disabled={isLoading}
                  note={
                    past
                      ? intl.formatMessage({
                          id: "shared.snoozeOptions.past",
                          defaultMessage: "Past today",
                        })
                      : repeated
                        ? intl.formatMessage({
                            id: "shared.snoozeOptions.repeated",
                            defaultMessage: "Repeated",
                          })
                        : noteSnoozeOption({ option: row.option, at }, now, intl.locale)
                  }
                  onChange={(option) =>
                    save(rows.map((other) => (other.id === row.id ? { ...other, option } : other)))
                  }
                  onRemove={() => save(rows.filter((other) => other.id !== row.id))}
                />
              );
            })}
          </ul>
        ) : (
          <p className="py-1 text-sm text-token-description-foreground">
            {describeSnoozeOptions([], now)}
          </p>
        )}
      </div>
      <div className="-mx-1 flex items-center justify-between gap-3">
        <NodexButton
          size="xs"
          variant="ghostSecondary"
          className="text-sm"
          disabled={full || isLoading}
          data-app-action-add-snooze-option=""
          onClick={add}
        >
          {full
            ? intl.formatMessage(
                { id: "shared.snoozeOptions.full", defaultMessage: "Up to {count}" },
                { count: MAX_SNOOZE_OPTIONS },
              )
            : intl.formatMessage({
                id: "shared.snoozeOptions.add",
                defaultMessage: "Add option",
              })}
        </NodexButton>
        {isDefault ? null : (
          <NodexButton
            size="xs"
            variant="ghostSecondary"
            className="text-sm"
            onClick={() => save(listByReturn(DEFAULT_SNOOZE_OPTIONS, now))}
          >
            {intl.formatMessage({
              id: "shared.snoozeOptions.reset",
              defaultMessage: "Restore defaults",
            })}
          </NodexButton>
        )}
      </div>
    </div>
  );
}

const WEEK_FROM_MONDAY = [...SNOOZE_WEEKDAYS.slice(1), SNOOZE_WEEKDAYS[0]];
/** A Sunday, to name the weekdays from. */
const SUNDAY = Date.UTC(2023, 0, 1);

function useDayOptions() {
  const intl = useIntl();
  const weekday = new Intl.DateTimeFormat(intl.locale, { weekday: "short", timeZone: "UTC" });
  return [
    {
      value: "after",
      label: intl.formatMessage({ id: "shared.snoozeOptions.after", defaultMessage: "In" }),
    },
    {
      value: "today",
      label: intl.formatMessage({ id: "shared.snoozeOptions.today", defaultMessage: "Today" }),
    },
    {
      value: "tomorrow",
      label: intl.formatMessage({
        id: "lib.chatSnooze.tomorrowName",
        defaultMessage: "Tomorrow",
      }),
    },
    ...WEEK_FROM_MONDAY.map((day) => ({
      value: day,
      label: weekday.format(SUNDAY + SNOOZE_WEEKDAYS.indexOf(day) * 86_400_000),
    })),
  ] satisfies readonly { readonly value: SnoozeDay | "after"; readonly label: string }[];
}

function SnoozeOptionRow({
  position,
  option,
  note,
  disabled,
  onChange,
  onRemove,
}: {
  readonly position: number;
  readonly option: SnoozeOption;
  /** When it returns, or why menus leave it out. */
  readonly note: string | null;
  readonly disabled: boolean;
  readonly onChange: (option: SnoozeOption) => void;
  readonly onRemove: () => void;
}) {
  const intl = useIntl();
  return (
    <li
      role="group"
      aria-label={intl.formatMessage(
        { id: "shared.snoozeOptions.option", defaultMessage: "Option {position}" },
        { position },
      )}
      data-snooze-option={formatSnoozeOption(option)}
      inert={disabled}
      className="flex items-center gap-1.5"
    >
      <SnoozeSelect<SnoozeDay | "after">
        className="w-[102px] shrink-0"
        label={intl.formatMessage({ id: "shared.snoozeOptions.when", defaultMessage: "When" })}
        value={option.kind === "after" ? "after" : option.day}
        options={useDayOptions()}
        onChange={(day) =>
          onChange(
            day === "after"
              ? { kind: "after", minutes: MINUTES_PER_HOUR }
              : {
                  kind: "at",
                  day,
                  minutes: option.kind === "at" ? option.minutes : MORNING_MINUTES,
                },
          )
        }
      />
      {option.kind === "after" ? (
        <LengthInputs
          minutes={option.minutes}
          onChange={(minutes) => onChange({ kind: "after", minutes })}
        />
      ) : (
        <CommittedInput
          className="w-28 shrink-0"
          label={intl.formatMessage({ id: "shared.snoozeMenu.time", defaultMessage: "Time" })}
          value={formatClockMinutes(option.minutes, intl.locale)}
          onCommit={(typed) => {
            const minutes = parseClockMinutes(typed, intl.locale);
            if (minutes !== null) onChange({ ...option, minutes });
          }}
        />
      )}
      <span className="min-w-0 flex-1 truncate text-right text-sm text-token-description-foreground tabular-nums">
        {note}
      </span>
      <NodexButton
        size="icon-xs"
        variant="ghost"
        className="-mr-1 text-token-description-foreground hover:text-token-foreground"
        aria-label={intl.formatMessage(
          { id: "shared.snoozeOptions.remove", defaultMessage: "Delete option {position}" },
          { position },
        )}
        onClick={onRemove}
      >
        <CloseIcon className="icon-2xs" />
      </NodexButton>
    </li>
  );
}

function LengthInputs({
  minutes,
  onChange,
}: {
  readonly minutes: number;
  readonly onChange: (minutes: number) => void;
}) {
  const intl = useIntl();
  const { count, unit } = splitSnoozeMinutes(minutes);
  const change = (nextCount: number, nextUnit: SnoozeUnit) => {
    if (nextCount > 0) onChange(Math.min(MAX_SNOOZE_MINUTES, nextCount * UNIT_MINUTES[nextUnit]));
  };
  return (
    <>
      <CommittedInput
        className="w-9 shrink-0 px-1"
        inputClassName="text-center"
        inputMode="numeric"
        label={intl.formatMessage({ id: "shared.snoozeMenu.length", defaultMessage: "Length" })}
        value={String(count)}
        onCommit={(typed) => change(Math.round(Number(typed)), unit)}
      />
      <SnoozeUnitPicker
        className="w-[92px] shrink-0"
        count={count}
        value={unit}
        onChange={(next) => change(count, next)}
      />
    </>
  );
}

/** Text that counts once it is finished; anything that does not read returns to what it was. */
function CommittedInput({
  label,
  value,
  onCommit,
  className,
  inputClassName,
  inputMode,
}: {
  readonly label: string;
  readonly value: string;
  readonly onCommit: (typed: string) => void;
  readonly className?: string;
  readonly inputClassName?: string;
  readonly inputMode?: "numeric";
}) {
  const [text, setText] = useState<string | null>(null);
  const commit = () => {
    if (text !== null && text !== value) onCommit(text);
    setText(null);
  };
  return (
    <span className={cn(SNOOZE_FIELD_CLASS_NAME, className)}>
      <input
        aria-label={label}
        inputMode={inputMode}
        autoComplete="off"
        spellCheck={false}
        value={text ?? value}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setText(event.currentTarget.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          commit();
        }}
        className={cn(
          "h-full w-full min-w-0 bg-transparent tabular-nums outline-hidden",
          inputClassName,
        )}
      />
    </span>
  );
}
