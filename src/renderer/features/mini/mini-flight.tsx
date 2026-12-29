import { cancelFrame, frame, useSpring, type MotionValue, type SpringOptions } from "motion/react";
import { useEffect, useEffectEvent, useRef, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { MINI_SURFACE_CLASS } from "./mini-surface";
import { lerp, MINI_FLIGHT_GLIDE, MINI_FLIGHT_SPRING } from "./mini-motion";
import { MINI_CARD_RADIUS } from "./mini-stack";

/** How a line of text is set, in pixels. */
interface MiniType {
  readonly fontSize: number;
  readonly fontWeight: number;
  readonly lineHeight: number;
}

/** Where a sent message was: the composer surface, in the frame's pixels, and its first line. */
export interface MiniFlightSource {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly radius: number;
  readonly text: MiniType & { readonly x: number; readonly y: number };
}

/** A message on its way from the composer into the card of the chat it started. */
export interface MiniFlight {
  readonly sessionId: string;
  /** What the card will be called, until the card itself says. */
  readonly title: string;
  readonly from: MiniFlightSource;
}

/** The surface and field of the composer, the moment before its message is sent. */
export function measureMiniFlightSource(composer: Element | null): MiniFlightSource | null {
  const surface = composer?.querySelector("[data-inbox-composer]");
  const field = surface?.querySelector("[data-message-editor]");
  if (!surface || !field) return null;
  const box = surface.getBoundingClientRect();
  const fieldBox = field.getBoundingClientRect();
  const fieldStyle = getComputedStyle(field);
  return {
    x: box.x,
    y: box.y,
    width: box.width,
    height: box.height,
    radius: pixels(getComputedStyle(surface).borderTopLeftRadius),
    text: {
      x: fieldBox.x - box.x + pixels(fieldStyle.borderLeftWidth) + pixels(fieldStyle.paddingLeft),
      y:
        fieldBox.y -
        box.y +
        pixels(fieldStyle.borderTopWidth) +
        pixels(fieldStyle.paddingTop) -
        field.scrollTop,
      ...typeOf(fieldStyle),
    },
  };
}

/** Within this many pixels of where it is going, a spring counts as there. */
const ARRIVED_PX = 0.5;
/** A flight that has not landed by now lands where it is. */
const LONGEST_FLIGHT_MS = 1_600;
/** Frames to wait for the chat's card before the message lands without flying. */
const CARD_WAIT_FRAMES = 30;

const springOptions = ({ stiffness, damping, mass }: typeof MINI_FLIGHT_SPRING): SpringOptions => ({
  stiffness,
  damping,
  mass,
  restDelta: 0.1,
  restSpeed: 1,
});
const FLIGHT = springOptions(MINI_FLIGHT_SPRING);
const GLIDE = springOptions(MINI_FLIGHT_GLIDE);

/**
 * The sent message travelling into its card: a card-shaped surface leaves the composer where the
 * message was and springs to the chat's card wherever it is now, its text moving from the
 * composer's first line to the card's title as the card's own details come in. It follows the
 * card as the stack moves and hands over to it once every spring is at rest. A card that lands
 * behind the front one takes the message behind the stack, out of sight.
 */
export function MiniFlightCard({
  flight,
  title,
  details,
  findCard,
  settling,
  onLanded,
}: {
  readonly flight: MiniFlight;
  /** The title the card shows. */
  readonly title: string;
  /** The card itself, drawn without its title, to come in around the moving text. */
  readonly details: ReactNode;
  /** The chat's card in the stack, once it is there. */
  readonly findCard: () => Element | null;
  /** How far the card will still move as Mini settles, so the message heads where it ends. */
  readonly settling: () => number;
  readonly onLanded: () => void;
}) {
  const { from } = flight;
  const shellRef = useRef<HTMLDivElement>(null);
  const detailsRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLSpanElement>(null);
  const centerX = useSpring(from.x + from.width / 2, GLIDE);
  const top = useSpring(from.y, FLIGHT);
  const width = useSpring(from.width, FLIGHT);
  const height = useSpring(from.height, FLIGHT);
  const textX = useSpring(from.text.x, FLIGHT);
  const textY = useSpring(from.text.y, FLIGHT);
  // Glides without overshoot, so a title that ends cut short never flickers shorter on the way.
  const textWidth = useSpring(from.width - 2 * from.text.x, GLIDE);
  // How far the text has gone from the composer's type to the card's, and the details' entrance.
  const typeProgress = useSpring(0, FLIGHT);
  const reveal = useSpring(0, GLIDE);
  // A card that lands behind the front one takes the message out of sight as it goes there.
  const presence = useSpring(1, GLIDE);
  const land = useEffectEvent(onLanded);
  const locate = useEffectEvent(findCard);
  const settlingBy = useEffectEvent(settling);

  useEffect(() => {
    const geometry: readonly MotionValue<number>[] = [
      centerX,
      top,
      width,
      height,
      textX,
      textY,
      typeProgress,
    ];
    const targets = new Map<MotionValue<number>, number>();
    const aim = (value: MotionValue<number>, target: number) => {
      if (Math.abs((targets.get(value) ?? Number.NaN) - target) < 0.01) return;
      targets.set(value, target);
      value.set(target);
    };
    const journey: {
      /** How the card sets its title, once the card is there. */
      destination: MiniType | null;
      /** Only a title the card cuts short is cut short in flight; one that fits never is. */
      cutShort: boolean;
      /** The card's room to the right of its title, which a title cut short keeps clear. */
      trailing: number;
      /** Frames the card has not been there yet. */
      missing: number;
      landed: boolean;
    } = { destination: null, cutShort: false, trailing: 0, missing: 0, landed: false };
    const startedAt = performance.now();
    const finish = () => {
      if (journey.landed) return;
      journey.landed = true;
      land();
    };

    const measure = () => {
      if (journey.landed) return;
      if (performance.now() - startedAt > LONGEST_FLIGHT_MS) return finish();
      const card = locate();
      const cardTitle = card?.querySelector("[data-mini-card-title]");
      if (!card || !cardTitle) {
        journey.missing += 1;
        if (journey.missing > CARD_WAIT_FRAMES) finish();
        return;
      }
      const box = card.getBoundingClientRect();
      const titleBox = cardTitle.getBoundingClientRect();
      const behind = card.hasAttribute("inert");
      if (behind) aim(presence, 0);
      if (!journey.destination) {
        // The title's own line box, so the text lands exactly where the card sets it.
        journey.destination = {
          ...typeOf(getComputedStyle(cardTitle)),
          lineHeight: titleBox.height,
        };
        aim(typeProgress, 1);
        reveal.set(1);
      }
      aim(centerX, box.x + box.width / 2);
      aim(top, box.y + settlingBy());
      aim(width, box.width);
      aim(height, box.height);
      aim(textX, titleBox.x - box.x);
      aim(textY, titleBox.y - box.y);
      journey.cutShort = cardTitle.scrollWidth > cardTitle.clientWidth;
      journey.trailing = box.right - titleBox.right;
      if (journey.cutShort) aim(textWidth, titleBox.width);
      if (detailsRef.current) detailsRef.current.style.width = `${box.width}px`;
      const resting = geometry.every(
        (value) =>
          !value.isAnimating() && Math.abs(value.get() - (targets.get(value) ?? 0)) < ARRIVED_PX,
      );
      if (resting || (behind && presence.get() < 0.02)) finish();
    };

    const paint = () => {
      const shell = shellRef.current;
      const text = titleRef.current;
      if (!shell || !text) return;
      const shellWidth = width.get();
      const progress = Math.min(1, Math.max(0, typeProgress.get()));
      shell.style.width = `${shellWidth}px`;
      shell.style.height = `${height.get()}px`;
      shell.style.transform = `translate(${centerX.get() - shellWidth / 2}px, ${top.get()}px)`;
      shell.style.borderRadius = `${lerp(from.radius, MINI_CARD_RADIUS, progress)}px`;
      shell.style.opacity = `${Math.min(1, Math.max(0, presence.get()))}`;
      text.style.transform = `translate(${textX.get()}px, ${textY.get()}px)`;
      const room = shellWidth - textX.get() - journey.trailing;
      text.style.maxWidth = journey.cutShort
        ? `${Math.max(0, Math.min(textWidth.get(), room))}px`
        : "";
      const type = journey.destination ?? from.text;
      text.style.fontSize = `${lerp(from.text.fontSize, type.fontSize, progress)}px`;
      text.style.lineHeight = `${lerp(from.text.lineHeight, type.lineHeight, progress)}px`;
      text.style.fontWeight = `${Math.round(lerp(from.text.fontWeight, type.fontWeight, progress))}`;
      if (detailsRef.current) {
        detailsRef.current.style.opacity = `${Math.min(1, Math.max(0, reveal.get()))}`;
      }
    };

    frame.read(measure, true);
    frame.render(paint, true);
    return () => {
      cancelFrame(measure);
      cancelFrame(paint);
    };
  }, [centerX, from, height, presence, reveal, textWidth, textX, textY, top, typeProgress, width]);

  return (
    <div aria-hidden inert className="pointer-events-none absolute inset-0 z-20">
      <div
        ref={shellRef}
        className={cn("absolute top-0 left-0 overflow-hidden", MINI_SURFACE_CLASS)}
        style={{
          width: from.width,
          height: from.height,
          borderRadius: from.radius,
          transform: `translate(${from.x}px, ${from.y}px)`,
        }}
      >
        <div
          ref={detailsRef}
          className="absolute top-0 left-0 opacity-0 [&_[data-mini-card-title]]:invisible"
        >
          {details}
        </div>
        <span
          ref={titleRef}
          className="absolute top-0 left-0 truncate"
          style={{
            transform: `translate(${from.text.x}px, ${from.text.y}px)`,
            fontSize: from.text.fontSize,
            lineHeight: `${from.text.lineHeight}px`,
            fontWeight: from.text.fontWeight,
          }}
        >
          {title}
        </span>
      </div>
    </div>
  );
}

function pixels(value: string): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function typeOf(style: CSSStyleDeclaration): MiniType {
  const fontSize = pixels(style.fontSize);
  const lineHeight = Number.parseFloat(style.lineHeight);
  return {
    fontSize,
    fontWeight: Number(style.fontWeight) || 400,
    lineHeight: Number.isFinite(lineHeight) ? lineHeight : fontSize * 1.2,
  };
}
