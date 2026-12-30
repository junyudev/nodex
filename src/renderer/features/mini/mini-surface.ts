import { NODEX_FLOATING_CONTENT_SELECTOR } from "@/components/ui/floating-surface";

/**
 * Mini's one material, in the app's light or dark: an opaque elevated surface with a hairline and
 * a shadow deep enough to lift it off whatever app is beneath.
 */
export const MINI_SURFACE_CLASS =
  "bg-background-composer-surface text-token-foreground ring-1 ring-token-foreground/[0.08] shadow-[0_10px_28px_-10px_rgb(0_0_0/0.22),0_2px_6px_-2px_rgb(0_0_0/0.1)] dark:shadow-[0_12px_32px_-12px_rgb(0_0_0/0.6),0_2px_8px_-2px_rgb(0_0_0/0.3)]";

/**
 * Translate from the dock center by half this surface's own width, within the 12 px margin Main
 * keeps the dock inside. The transform is the class's own, so anything Mini animates sits inside.
 */
export const CENTERED_ON_DOCK =
  "relative left-(--mini-dock-x) transform-[translateX(clamp(calc(12px_-_var(--mini-dock-x)),-50%,calc(100vw_-_12px_-_var(--mini-dock-x)_-_100%)))]";

const DRAWN_SELECTOR = [
  "[data-mini-drawn]",
  "button",
  "form",
  "[role='menu']",
  "[role='listbox']",
  NODEX_FLOATING_CONTENT_SELECTOR,
].join(",");

/**
 * What Mini draws under a pointer target, its popups included. Null where Mini is transparent:
 * there the pointer reaches the app beneath.
 */
export const miniDrawnSurface = (target: EventTarget | null): Element | null =>
  target instanceof Element ? target.closest(DRAWN_SELECTOR) : null;
