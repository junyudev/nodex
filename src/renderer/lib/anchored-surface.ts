/**
 * Geometry for a surface that must live outside the pane that owns it: a portal into the window
 * titlebar, or a Browser page that would reload if it moved in the DOM. The pane keeps an anchor
 * where the surface belongs, and the surface shows exactly what the anchor would.
 */
export interface AnchoredSurfaceGeometry {
  /** The anchor's box, in viewport pixels. */
  readonly bounds: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  /** The edges of `bounds` left visible by every ancestor that clips. */
  readonly visible: {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
  };
  /** The opacity the ancestors give the anchor together. */
  readonly opacity: number;
}

const CLIPPING_OVERFLOW: ReadonlySet<string> = new Set(["hidden", "clip", "auto", "scroll"]);

/** Ancestors shared with `host` already clip and fade the surface itself, so they do not count. */
export function readAnchoredSurfaceGeometry(
  anchor: HTMLElement,
  host: HTMLElement,
): AnchoredSurfaceGeometry {
  const rect = anchor.getBoundingClientRect();
  let { left, top, right, bottom } = rect;
  let opacity = 1;
  for (
    let element = anchor.parentElement;
    element && !element.contains(host);
    element = element.parentElement
  ) {
    const style = getComputedStyle(element);
    const ancestorOpacity = Number.parseFloat(style.opacity);
    if (Number.isFinite(ancestorOpacity)) opacity *= ancestorOpacity;
    const clipsX = CLIPPING_OVERFLOW.has(style.overflowX);
    const clipsY = CLIPPING_OVERFLOW.has(style.overflowY);
    if (!clipsX && !clipsY) continue;
    const bounds = element.getBoundingClientRect();
    if (clipsX) {
      const scale = element.offsetWidth > 0 ? bounds.width / element.offsetWidth : 1;
      const start = bounds.left + element.clientLeft * scale;
      left = Math.max(left, start);
      right = Math.min(right, start + element.clientWidth * scale);
    }
    if (clipsY) {
      const scale = element.offsetHeight > 0 ? bounds.height / element.offsetHeight : 1;
      const start = bounds.top + element.clientTop * scale;
      top = Math.max(top, start);
      bottom = Math.min(bottom, start + element.clientHeight * scale);
    }
  }
  return {
    bounds: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
    visible: { left, top, right, bottom },
    opacity,
  };
}

/**
 * Reports every change that can move, clip, or fade the anchor. Observers deliver before the frame
 * paints, so a surface placed in `onChange` stays on the same frame as an animating pane.
 */
export function observeAnchoredSurface(
  anchor: HTMLElement,
  host: HTMLElement,
  onChange: () => void,
  attributes: readonly string[] = [],
): () => void {
  const view = anchor.ownerDocument.defaultView;
  if (!view) return () => undefined;

  const observed = new Set<Element>([host]);
  for (let element: HTMLElement | null = anchor; element; element = element.parentElement) {
    observed.add(element);
  }
  const resizeObserver =
    typeof ResizeObserver === "undefined" ? null : new ResizeObserver(onChange);
  const mutationObserver =
    typeof MutationObserver === "undefined" ? null : new MutationObserver(onChange);
  for (const element of observed) {
    resizeObserver?.observe(element);
    mutationObserver?.observe(element, {
      attributes: true,
      attributeFilter: ["style", "class", ...attributes],
    });
  }
  // A CSS transition or animation changes no attribute as it settles.
  const onSettled = (event: Event) => {
    if (event.target instanceof Node && event.target.contains(anchor)) onChange();
  };
  const settledEvents = ["transitionend", "transitioncancel", "animationend", "animationcancel"];
  for (const type of settledEvents) view.addEventListener(type, onSettled, true);
  view.addEventListener("resize", onChange);
  view.addEventListener("scroll", onChange, true);
  return () => {
    resizeObserver?.disconnect();
    mutationObserver?.disconnect();
    for (const type of settledEvents) view.removeEventListener(type, onSettled, true);
    view.removeEventListener("resize", onChange);
    view.removeEventListener("scroll", onChange, true);
  };
}
