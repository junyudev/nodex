import { animate, useMotionValue, type Transition } from "motion/react";
import { useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useResolvedReducedMotion } from "@/lib/use-reduced-motion";
import { cn } from "@/lib/utils";
import { MINI_DOCK_HEIGHT } from "../../../shared/mini";
import { CENTERED_ON_DOCK, MINI_SURFACE_CLASS } from "./mini-surface";
import { MINI_BASE_OPEN, miniBaseFrame, type MiniSize } from "./mini-motion";

/** What the composer's own surface is, so the base can take its size and corners. */
const COMPOSER_SURFACE = "[data-inbox-composer]";

/**
 * The surface nearest the edge: the dock at rest, the composer while it is open. It is one
 * surface, so the composer grows out of the dock and folds back into it, pinned to the dock's
 * edge, and whatever Mini stacks beyond it follows that edge as it goes.
 */
export function MiniBase({
  open,
  fold,
  vertical,
  dockWidth,
  dock,
  children,
}: {
  readonly open: boolean;
  /** How the composer folds away: after a send it hurries out of the message's way. */
  readonly fold: Transition;
  readonly vertical: "top" | "bottom";
  readonly dockWidth: number;
  readonly dock: ReactNode;
  /** The composer, laid out at its own size whether or not it shows. */
  readonly children: ReactNode;
}) {
  const reducedMotion = useResolvedReducedMotion();
  const shellRef = useRef<HTMLDivElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const progress = useMotionValue(open ? 1 : 0);
  const composerSize = useRef<MiniSize | null>(null);
  // The composer stays drawn while it folds away and leaves only once it has.
  const [folding, setFolding] = useState(false);
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    setFolding(!open && !reducedMotion);
  }

  const paint = useEffectEvent(() => {
    const shell = shellRef.current;
    const dockLayer = dockRef.current;
    const composer = composerRef.current;
    if (!shell || !dockLayer || !composer) return;
    const frame = miniBaseFrame({
      progress: progress.get(),
      opening: open,
      dock: { width: dockWidth, height: MINI_DOCK_HEIGHT, radius: MINI_DOCK_HEIGHT / 2 },
      composer: composerSize.current,
    });
    shell.style.width = `${frame.width}px`;
    shell.style.height = `${frame.height}px`;
    shell.style.borderRadius = `${frame.radius}px`;
    dockLayer.style.opacity = `${frame.dock.opacity}`;
    dockLayer.style.scale = `${frame.dock.scale}`;
    composer.style.opacity = `${frame.composer.opacity}`;
  });
  useLayoutEffect(() => progress.on("change", paint), [progress]);
  // What moves the frame without moving the progress, the dock's width or the direction, repaints
  // it with the render that changes it.
  useLayoutEffect(() => paint());

  // The composer's own size: the base grows to it, then follows it as the message grows.
  useLayoutEffect(() => {
    const composer = composerRef.current;
    if (!composer) return;
    const measure = () => {
      const surface = composer.querySelector(COMPOSER_SURFACE);
      composerSize.current = {
        width: composer.offsetWidth,
        height: composer.offsetHeight,
        radius: surface ? Number.parseFloat(getComputedStyle(surface).borderTopLeftRadius) || 0 : 0,
      };
      paint();
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(composer);
    return () => observer.disconnect();
  }, []);

  const foldAway = useEffectEvent(() => fold);
  useLayoutEffect(() => {
    const target = open ? 1 : 0;
    if (reducedMotion) {
      progress.jump(target);
      return;
    }
    const controls = animate(progress, target, {
      ...(open ? MINI_BASE_OPEN : foldAway()),
      onComplete: () => {
        if (!open) setFolding(false);
      },
    });
    return () => controls.stop();
  }, [open, progress, reducedMotion]);

  const edge = vertical === "bottom" ? "bottom-0" : "top-0";
  return (
    <div
      ref={shellRef}
      data-mini-drawn
      data-mini-content
      data-mini-base
      className={cn(CENTERED_ON_DOCK, "shrink-0 overflow-hidden", MINI_SURFACE_CLASS)}
      style={{ width: dockWidth, height: MINI_DOCK_HEIGHT, borderRadius: MINI_DOCK_HEIGHT / 2 }}
    >
      <div
        ref={dockRef}
        inert={open}
        // Out of reach until it is back, so no tooltip shows over controls still growing in.
        className={cn(
          "absolute left-1/2 -translate-x-1/2",
          edge,
          (open || folding) && "pointer-events-none",
        )}
      >
        {dock}
      </div>
      <div
        ref={composerRef}
        inert={!open}
        className={cn(
          "absolute left-1/2 w-[520px] max-w-[calc(100vw-24px)] -translate-x-1/2 select-text",
          edge,
          !open && "pointer-events-none",
          !open && !folding && "invisible",
        )}
      >
        {children}
      </div>
    </div>
  );
}
