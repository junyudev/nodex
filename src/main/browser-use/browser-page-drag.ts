/** Where the pointer is while it carries something, and the keys that are held down. */
export interface DragPoint {
  readonly x: number;
  readonly y: number;
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
}

/** Something on its way through a page. */
export interface PageDrag {
  readonly to: (at: DragPoint) => void;
  /** Puts it down where it was carried last, if the page takes it there. */
  readonly drop: (at: DragPoint) => void;
  /** Lets go of it without a drop. */
  readonly cancel: () => void;
}

/**
 * Takes an element away from where it is, as a browser does once the pointer has pulled at it. The
 * page gets the events of a drag in place of the pointer's.
 *
 * A browser forgets what a page says about a drop on a transfer that it did not make itself. So the
 * transfer remembers that here, and because it can do so only for the scripts of its own world, this
 * runs in the page's, unlike the rest of an Agent's input. It refers to nothing outside itself.
 *
 * Returns what carries the element on, or nothing when the page keeps it where it is.
 */
export function beginPageDrag(
  source: Element,
  from: DragPoint,
  at: DragPoint,
): PageDrag | undefined {
  const carried = new DataTransfer();
  let last = at;
  let over: Element | null = null;
  /** What a drop does here, or nothing as long as the page has not said it. */
  let effect: string | undefined;
  Object.defineProperties(carried, {
    effectAllowed: { value: "uninitialized", writable: true },
    dropEffect: {
      get: () => effect ?? "none",
      set: (wanted) => {
        effect = wanted;
      },
    },
  });
  const tell = (element: Element, type: string, { x, y, ...keys }: DragPoint) =>
    element.dispatchEvent(
      new DragEvent(type, {
        ...keys,
        bubbles: true,
        cancelable: true,
        composed: true,
        view: window,
        buttons: type === "drop" || type === "dragend" ? 0 : 1,
        clientX: x,
        clientY: y,
        screenX: x,
        screenY: y,
        dataTransfer: carried,
      }),
    );
  const elementAt = ({ x, y }: DragPoint): Element | null => {
    let found = document.elementFromPoint(x, y);
    for (;;) {
      const inner = found?.shadowRoot?.elementFromPoint(x, y);
      if (!inner || inner.getRootNode() !== found?.shadowRoot) return found;
      found = inner;
    }
  };
  const leave = (at: DragPoint) => {
    if (over?.isConnected) tell(over, "dragleave", at);
    over = null;
  };

  if (!tell(source, "dragstart", from)) return undefined;
  source.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, pointerId: 1 }));
  return {
    to: (at) => {
      last = at;
      tell(source, "drag", at);
      const under = elementAt(at);
      if (over !== under) {
        const left = over;
        over = under;
        if (under) tell(under, "dragenter", at);
        if (left?.isConnected) tell(left, "dragleave", at);
      }
      effect = undefined;
      const isWelcome = under !== null && !tell(under, "dragover", at);
      const allowed = carried.effectAllowed.toLowerCase();
      const allowsAll = allowed === "all" || allowed === "uninitialized";
      const effects = ["move", "copy", "link"].filter((one) => allowsAll || allowed.includes(one));
      const wanted: string | undefined = effect ?? (allowsAll ? "copy" : effects[0]);
      effect = isWelcome && wanted && effects.includes(wanted) ? wanted : "none";
    },
    drop: (at) => {
      if (over?.isConnected && effect !== undefined && effect !== "none") tell(over, "drop", at);
      else leave(at);
      tell(source, "dragend", at);
    },
    cancel: () => {
      effect = "none";
      leave(last);
      tell(source, "dragend", last);
    },
  };
}
