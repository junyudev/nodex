import type { Transition } from "motion/react";

const spring = (stiffness: number, damping: number) =>
  ({ type: "spring", stiffness, damping, mass: 1 }) as const;

/** The base growing from the dock into the composer: quick and critically damped. */
export const MINI_BASE_OPEN = spring(779.82, 55.85);
/** The composer folding back into the dock, a little slower than it opened. */
export const MINI_BASE_FOLD = spring(404.26, 40.21);
/** A sent message's size, height and text travelling into its card, with a little give. */
export const MINI_FLIGHT_SPRING = spring(631.65, 32.67);
/** A sent message gliding sideways to its card, and its card's details coming in. */
export const MINI_FLIGHT_GLIDE = spring(685.39, 52.36);
/** Cards reflowing, unfolding from the stack and folding back into it. */
export const MINI_STACK_SPRING = spring(720, 37.7);
/** What simply comes and goes: a card, the cards, a passing notice. */
export const MINI_FADE: Transition = { duration: 0.18, ease: "easeOut" };

/**
 * How small the dock's controls are while the composer covers them. They grow back rather than
 * sharpen: a blur that changes every frame costs the GPU a new pass each frame.
 */
const DOCK_HIDDEN_SCALE = 0.86;

export interface MiniSize {
  readonly width: number;
  readonly height: number;
  readonly radius: number;
}

export interface MiniBaseFrame {
  readonly width: number;
  readonly height: number;
  readonly radius: number;
  readonly dock: { readonly opacity: number; readonly scale: number };
  readonly composer: { readonly opacity: number };
}

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));
export const lerp = (from: number, to: number, progress: number): number =>
  from + (to - from) * progress;

/**
 * The base at `progress` from dock (0) to composer (1). Opening, the composer comes in with the
 * surface and the dock's controls are gone at once; folding, the composer is gone at once and the
 * controls grow back in as the surface closes on them. The surface may overshoot either end.
 */
export function miniBaseFrame({
  progress,
  opening,
  dock,
  composer,
}: {
  readonly progress: number;
  readonly opening: boolean;
  readonly dock: MiniSize;
  /** Null until the composer has been measured. */
  readonly composer: MiniSize | null;
}): MiniBaseFrame {
  const target = composer ?? dock;
  const shown = clamp01(progress);
  return {
    width: Math.max(0, lerp(dock.width, target.width, progress)),
    height: Math.max(0, lerp(dock.height, target.height, progress)),
    radius: lerp(dock.radius, target.radius, shown),
    dock: opening
      ? { opacity: 0, scale: DOCK_HIDDEN_SCALE }
      : { opacity: 1 - shown, scale: lerp(1, DOCK_HIDDEN_SCALE, shown) },
    composer: { opacity: opening ? shown : 0 },
  };
}
