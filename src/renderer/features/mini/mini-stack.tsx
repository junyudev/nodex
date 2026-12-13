import { AnimatePresence, motion } from "motion/react";
import { useState, type CSSProperties, type ReactNode } from "react";
import { useResolvedReducedMotion } from "@/lib/use-reduced-motion";
import { cn } from "@/lib/utils";
import { MINI_SURFACE_CLASS } from "./mini-surface";
import type { MiniCard } from "./mini-model";
import { MINI_FADE, MINI_STACK_SPRING } from "./mini-motion";

export const MINI_CARD_RADIUS = 18;
/** Cards behind the front one while the stack is folded. */
const STACK_DEPTH = 2;
/** How far each card behind peeks out past the one in front of it, and how much smaller it is. */
const BEHIND_OFFSET_PX = 6;
const BEHIND_SCALE_STEP = 0.04;
/** Solid, so the stack reads the same over any app; each card a step further back. */
const BEHIND_SHADE = [
  "brightness-[0.94] dark:brightness-[0.86]",
  "brightness-[0.88] dark:brightness-[0.72]",
];
const ROW_TRANSITION = { default: MINI_STACK_SPRING, opacity: MINI_FADE };

/**
 * The unfolded list scrolls inside a 2rem gutter (`-m-8 p-8`) that keeps the cards' shadows in view.
 * While more cards lie beyond an edge, that edge's whole gutter is clear and the cards fade out over
 * the list's own outer 1.5rem, so nothing scrolls under the stack's controls or the dock beside it;
 * an edge with nothing beyond keeps its card's shadow. The scroll timeline's fade lengths only say
 * whether cards lie beyond an edge, as `min` turns any of it into the full gutter. The timeline
 * counts from where the flow starts, the dock's side, so the mask runs with the flow: up when Mini
 * grows up from the bottom edge.
 */
const SCROLL_EDGES = {
  down: "vertical-scroll-fade-mask [mask-image:linear-gradient(to_bottom,transparent_min(2rem,calc(var(--top-fade)*100)),#000_min(3.5rem,calc(var(--top-fade)*175)),#000_calc(100%_-_min(3.5rem,calc(var(--bottom-fade)*175))),transparent_calc(100%_-_min(2rem,calc(var(--bottom-fade)*100))))]",
  up: "vertical-scroll-fade-mask [mask-image:linear-gradient(to_top,transparent_min(2rem,calc(var(--top-fade)*100)),#000_min(3.5rem,calc(var(--top-fade)*175)),#000_calc(100%_-_min(3.5rem,calc(var(--bottom-fade)*175))),transparent_calc(100%_-_min(2rem,calc(var(--bottom-fade)*100))))]",
} as const;

/** A start and the chat it becomes are one card as it moves. */
export const miniCardPresence = (card: MiniCard): string =>
  card.kind === "starting" ? `chat:${card.sessionId}` : card.key;

/**
 * The cards, as a stack of notifications. Folded, the front card shows and the next ones sit
 * behind it, peeking out on the side away from the dock; unfolded, they spring out into a list,
 * with the chats at work after them, and fold back behind the front card again. Cards come and go
 * with a fade, and the rest reflow around them.
 */
export function MiniStack({
  cards,
  working,
  expanded,
  bottom,
  hidden,
  maxHeight,
  renderCard,
}: {
  readonly cards: readonly MiniCard[];
  /** Chats at work with nothing to glance at: listed after the cards, only while unfolded. */
  readonly working: readonly MiniCard[];
  readonly expanded: boolean;
  /** Mini grows up from the bottom edge, rather than down from the top one. */
  readonly bottom: boolean;
  /** A card held out of sight while a sent message is still flying into it. */
  readonly hidden: string | null;
  /** How tall the unfolded list may grow before it scrolls. */
  readonly maxHeight: string;
  readonly renderCard: (card: MiniCard, slot: { readonly index: number }) => ReactNode;
}) {
  const reducedMotion = useResolvedReducedMotion();
  const rows = expanded ? [...cards, ...working] : cards.slice(0, 1 + STACK_DEPTH);
  const stacked = !expanded && cards.length > 1;
  // Unfolding, the cards behind stay beneath the front card until they are out from under it.
  const [unfolded, setUnfolded] = useState(expanded);
  const [wasExpanded, setWasExpanded] = useState(expanded);
  if (wasExpanded !== expanded) {
    setWasExpanded(expanded);
    setUnfolded(expanded && reducedMotion);
  }
  const arrangement = `${expanded}:${rows.map(miniCardPresence).join(" ")}`;

  return (
    <motion.div
      layoutScroll
      data-mini-card-scroll={expanded || undefined}
      className={cn(
        "relative flex gap-1.5",
        bottom ? "flex-col-reverse" : "flex-col",
        // Room for the cards behind, which peek out on the side away from the dock.
        stacked && (bottom ? "pt-2.5" : "pb-2.5"),
        // Keep shadows inside the scroll viewport while aligning the actual cards.
        expanded &&
          cn(
            "hide-scrollbar pointer-events-none -m-8 overflow-y-auto overscroll-contain p-8 *:pointer-events-auto",
            bottom ? SCROLL_EDGES.up : SCROLL_EDGES.down,
          ),
      )}
      style={expanded ? { maxHeight } : undefined}
    >
      <AnimatePresence initial={false} mode="popLayout">
        {rows.map((card, index) => {
          const key = miniCardPresence(card);
          const depth = expanded ? 0 : index;
          const behind = depth > 0;
          // Each card sits above the one farther from the dock, so a shadow, which falls
          // downward, lands beneath the next card rather than across it; folded, and until the
          // stack has unfolded, the front card is on top.
          const zIndex = bottom || !unfolded ? rows.length - index : index + 1;
          const style: CSSProperties = {
            zIndex,
            borderRadius: MINI_CARD_RADIUS,
            visibility: hidden === key ? "hidden" : undefined,
          };
          return (
            <motion.div
              key={key}
              data-mini-row={key}
              data-mini-drawn={behind ? undefined : true}
              data-mini-content={behind ? undefined : true}
              layout
              layoutDependency={arrangement}
              initial={{ opacity: 0 }}
              animate={{
                opacity: 1,
                y: (bottom ? -1 : 1) * depth * BEHIND_OFFSET_PX,
                scale: 1 - depth * BEHIND_SCALE_STEP,
              }}
              exit={{ opacity: 0 }}
              transition={ROW_TRANSITION}
              onLayoutAnimationComplete={
                expanded && index === 1 && !unfolded ? () => setUnfolded(true) : undefined
              }
              inert={behind}
              className={cn(
                "w-full transition-[filter] duration-200",
                MINI_SURFACE_CLASS,
                behind
                  ? cn(
                      "pointer-events-none absolute inset-x-0",
                      bottom ? "top-2.5 bottom-0" : "top-0 bottom-2.5",
                      BEHIND_SHADE[depth - 1],
                    )
                  : "relative",
              )}
              style={style}
            >
              {/* A card behind shows only its surface. */}
              <div
                className={cn("transition-opacity duration-180 ease-out", behind && "opacity-0")}
              >
                {renderCard(card, { index })}
              </div>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </motion.div>
  );
}
