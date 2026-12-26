import { useEffect, useState, type RefObject } from "react";
import { NodexTooltip } from "@/components/ui/tooltip";

const REST_MS = 500;

/** Marks an element with the words a narrow day has no room for. */
export const calendarHint = (lines: readonly string[]) => ({
  "data-calendar-hint": lines.join("\n"),
});

/**
 * Says in full what the pointer rests on. One hint serves the whole grid, so hundreds of items
 * cost nothing until one is pointed at.
 */
export function CalendarHint({
  within,
  quiet,
}: {
  readonly within: RefObject<HTMLElement | null>;
  /** While something else already says more. */
  readonly quiet: boolean;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const area = within.current;
    if (!area) return;
    let under: HTMLElement | null = null;
    let timer = 0;
    const hide = () => {
      clearTimeout(timer);
      setAnchor(null);
    };
    // Only a pointer that moved there asks: what a drop leaves beneath a still one needs no hint.
    const move = (event: PointerEvent) => {
      if (event.buttons !== 0) return;
      const next = (event.target as Element).closest<HTMLElement>("[data-calendar-hint]");
      if (next === under) return;
      under = next;
      hide();
      if (next) timer = window.setTimeout(() => setAnchor(next), REST_MS);
    };
    const leave = () => {
      under = null;
      hide();
    };
    area.addEventListener("pointermove", move);
    area.addEventListener("pointerleave", leave);
    area.addEventListener("pointerdown", leave);
    area.addEventListener("keydown", hide);
    area.addEventListener("scroll", hide, true);
    return () => {
      hide();
      area.removeEventListener("pointermove", move);
      area.removeEventListener("pointerleave", leave);
      area.removeEventListener("pointerdown", leave);
      area.removeEventListener("keydown", hide);
      area.removeEventListener("scroll", hide, true);
    };
  }, [within]);
  return (
    <NodexTooltip
      anchor={anchor}
      open={anchor !== null && !quiet}
      side="top"
      tooltipContent={<span className="whitespace-pre-line">{anchor?.dataset.calendarHint}</span>}
    />
  );
}
