import { useEffect, useRef, useState } from "react";
import { useIntl } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { DAY_MINUTES } from "../../../shared/page-schedule";
import { formatDuration, formatTime, parseTimeText } from "./schedule-format";

const STEP = 30;

/**
 * A time that can be typed the way people say it or picked from the half hours. An end time lists
 * what follows its start, with how long that is.
 */
export function TimeField({
  label,
  value,
  after,
  onChange,
  onFocus,
  className,
}: {
  readonly label: string;
  /** Wall-clock minutes. */
  readonly value: number;
  /** The start this time ends. */
  readonly after?: number;
  readonly onChange: (value: number) => void;
  readonly onFocus?: () => void;
  readonly className?: string;
}) {
  const intl = useIntl();
  const [draft, setDraft] = useState<string | null>(null);
  const [highlighted, setHighlighted] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const open = draft !== null;
  const day = Math.floor(value / DAY_MINUTES) * DAY_MINUTES;
  const options = Array.from({ length: DAY_MINUTES / STEP }, (_, index) =>
    after === undefined ? day + index * STEP : after + (index + 1) * STEP,
  );
  const nearest = options.reduce(
    (best, option, index) =>
      Math.abs(option - value) < Math.abs(options[best]! - value) ? index : best,
    0,
  );

  useEffect(() => {
    if (!open) return;
    listRef.current?.children[highlighted]?.scrollIntoView({ block: "nearest" });
  }, [highlighted, open]);

  const close = () => setDraft(null);
  const choose = (next: number) => {
    close();
    if (next !== value) onChange(next);
  };
  const commit = () => {
    if (draft === null) return;
    const minute = parseTimeText(draft, value - day);
    close();
    if (minute === null) return;
    let next = day + minute;
    if (after !== undefined) {
      next = Math.floor(after / DAY_MINUTES) * DAY_MINUTES + minute;
      if (next <= after) next += DAY_MINUTES;
    }
    if (next !== value) onChange(next);
  };

  return (
    <div className={cn("relative min-w-0", className)}>
      <input
        type="text"
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-autocomplete="list"
        value={draft ?? formatTime(intl, value)}
        onFocus={(event) => {
          onFocus?.();
          setHighlighted(nearest);
          setDraft(formatTime(intl, value));
          event.currentTarget.select();
        }}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter") {
            event.preventDefault();
            if (draft === formatTime(intl, value)) choose(options[highlighted] ?? value);
            else commit();
            event.currentTarget.blur();
          } else if (event.key === "Escape" && open) {
            event.preventDefault();
            event.stopPropagation();
            close();
          } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const step = event.key === "ArrowDown" ? 1 : -1;
            const next = Math.min(options.length - 1, Math.max(0, highlighted + step));
            setHighlighted(next);
          }
        }}
        className="h-full w-full min-w-0 truncate rounded-sm bg-transparent text-sm text-token-foreground tabular-nums outline-hidden"
      />
      {open ? (
        <div
          ref={listRef}
          role="listbox"
          aria-label={label}
          className="absolute top-full right-0 z-10 mt-1.5 max-h-44 w-max min-w-full overflow-y-auto rounded-xl bg-token-dropdown-background p-1 shadow-lg ring-[0.5px] ring-token-border"
        >
          {options.map((option, index) => (
            <div
              key={option}
              role="option"
              tabIndex={-1}
              aria-selected={option === value}
              data-highlighted={index === highlighted}
              onPointerDown={(event) => {
                // The field keeps focus, so choosing does not first commit what was typed.
                event.preventDefault();
                choose(option);
                if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
              }}
              onPointerMove={() => setHighlighted(index)}
              className="flex h-7 cursor-interaction items-center justify-between gap-3 rounded-lg px-2 text-sm text-token-foreground tabular-nums data-[highlighted=true]:bg-token-list-hover-background"
            >
              {formatTime(intl, option)}
              {after === undefined ? null : (
                <span className="text-token-description-foreground">
                  {formatDuration(intl, option - after)}
                </span>
              )}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
