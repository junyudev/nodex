import { type RefObject, useLayoutEffect, useState } from "react";

/** Finds the drawn item with an id. An item over midnight is drawn twice; the first stands for it. */
export const findItem = (root: ParentNode | null, id: string): HTMLElement | null =>
  root?.querySelector<HTMLElement>(`[data-calendar-item="${CSS.escape(id)}"]`) ?? null;

/** Something a popover can point at. */
export interface ItemAnchor {
  readonly contextElement: HTMLElement;
  readonly getBoundingClientRect: () => DOMRect;
}

/** An item, and once it is no longer drawn there, the place where it was. */
const anchorAt = (contextElement: HTMLElement): ItemAnchor => {
  let last = contextElement.getBoundingClientRect();
  return {
    contextElement,
    getBoundingClientRect: () => {
      if (contextElement.isConnected) last = contextElement.getBoundingClientRect();
      return last;
    },
  };
};

/**
 * Follows an item for the popover beside it. An item is drawn anew when it moves to another day or
 * from the list into the calendar, and until it is, its popover stays where it is.
 */
export function useItemAnchor(
  rootRef: RefObject<HTMLElement | null>,
  id: string | null,
): ItemAnchor | null {
  const [anchor, setAnchor] = useState<ItemAnchor | null>(null);
  // oxlint-disable-next-line react/exhaustive-deps -- Any render may draw the item anew, and an anchor that is still right is kept.
  useLayoutEffect(() => {
    const element = id === null ? null : findItem(rootRef.current, id);
    if (element) setAnchor((now) => (now?.contextElement === element ? now : anchorAt(element)));
  });
  return anchor;
}

/** Gives an item the keys and brings it into sight, clear of the days fixed above the hours. */
export const focusItem = (element: HTMLElement): void => {
  element.focus({ preventScroll: true });
  const head = element
    .closest("[data-calendar-grid]")
    ?.querySelector<HTMLElement>("[data-calendar-head]");
  const hours = head?.closest<HTMLElement>("[data-calendar-hours]");
  if (!head || !hours) return element.scrollIntoView({ block: "nearest" });
  if (head.contains(element)) return;
  const box = element.getBoundingClientRect();
  const over = head.getBoundingClientRect().bottom + 8 - box.top;
  const under = box.bottom + 8 - hours.getBoundingClientRect().bottom;
  if (over > 0) hours.scrollTop -= over;
  else if (under > 0) hours.scrollTop += Math.min(under, -over);
};

const ARROWS: Readonly<Record<string, readonly [number, number]>> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/** The item an arrow key leads to: the closest one that lies that way on screen. */
export const itemToward = (from: HTMLElement, key: string): HTMLElement | null => {
  const [x, y] = ARROWS[key] ?? [0, 0];
  const root = from.closest("[data-calendar-grid]");
  const center = (element: HTMLElement) => {
    const box = element.getBoundingClientRect();
    return { x: box.left + box.width / 2, y: box.top + Math.min(box.height / 2, 12) };
  };
  const at = center(from);
  let best: { readonly element: HTMLElement; readonly distance: number } | null = null;
  for (const element of root?.querySelectorAll<HTMLElement>("[data-calendar-item]") ?? []) {
    if (element === from) continue;
    const to = center(element);
    const along = (to.x - at.x) * x + (to.y - at.y) * y;
    if (along <= 4) continue;
    const across = Math.abs((to.x - at.x) * y) + Math.abs((to.y - at.y) * x);
    const distance = along + across * 3;
    if (!best || distance < best.distance) best = { element, distance };
  }
  return best?.element ?? null;
};
