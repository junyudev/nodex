import { useIntl } from "@/lib/i18n";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { DictationMicrophoneIcon, NewChatIcon } from "@/components/shared/icons";
import { NodexTooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { MINI_PET_SIZE, type MiniPetFile } from "../../../../shared/mini-pet";
import { miniHost } from "../mini-host";
import type { MiniStatus } from "../mini-model";
import type { PetRegion, PetView } from "./engine";

/** The engine loads only for people who chose a Pet. */
const loadEngine = () => import("./engine");

/** How far a press travels before it is a move: the same threshold Mini's drag uses. */
const LIFT_PX = 4;

/**
 * The chosen Pet standing where the dock would. She shows how your chats stand by how she
 * behaves; clicking her shows or hides the cards, as the Nodex mark does; dragging her moves Mini
 * and she dangles from the pointer; `New chat` and `Dictate` come to her side on hover. With the
 * cards hidden she carries the count of what waits on you.
 */
export function MiniPet({
  pet,
  onScreen,
  status,
  finished,
  canDictate,
  cardCount,
  attentionCount,
  cardsShown,
  onNewChat,
  onDictate,
  onToggleCards,
}: {
  readonly pet: MiniPetFile;
  readonly onScreen: boolean;
  readonly status: MiniStatus;
  /** Grows by one each time a chat finishes, so she can mark it. */
  readonly finished: number;
  readonly canDictate: boolean;
  readonly cardCount: number;
  readonly attentionCount: number;
  readonly cardsShown: boolean;
  readonly onNewChat: () => void;
  readonly onDictate: () => void;
  readonly onToggleCards: () => void;
}) {
  const intl = useIntl();
  const boxRef = useRef<HTMLDivElement>(null);
  const puppetRef = useRef<HTMLCanvasElement>(null);
  const effectsRef = useRef<HTMLCanvasElement>(null);
  const [view, setView] = useState<PetView | null>(null);
  const [failed, setFailed] = useState(false);
  const stage = petStage(pet);
  /** When the pointer last moved, for choosing a frame rate. */
  const pointerAt = useRef(0);

  useEffect(() => {
    const puppet = puppetRef.current;
    const effects = effectsRef.current;
    if (!puppet || !effects) return;
    let created: PetView | null = null;
    let cancelled = false;
    setFailed(false);
    void loadEngine()
      .then(async ({ createPetView, parsePetCharacter }) => {
        const character = parsePetCharacter(pet.character);
        if (!character) throw new Error("This Pet's character could not be read");
        return createPetView(puppet, effects, { character, layers: pet.layers });
      })
      .then(
        (next) => {
          if (cancelled) return next.dispose();
          created = next;
          setView(next);
        },
        () => !cancelled && setFailed(true),
      );
    return () => {
      cancelled = true;
      created?.dispose();
      setView(null);
    };
  }, [pet]);

  useEffect(() => view?.setStatus(status), [view, status]);
  const celebrated = useRef(finished);
  useEffect(() => {
    if (finished > celebrated.current) view?.celebrate();
    celebrated.current = finished;
  }, [view, finished]);

  // Where the pointer is, in her own pixels. Main feeds the whole screen's pointer while she is
  // shown; inside the window the pointer's own events are fresher.
  useEffect(() => {
    if (!view) return;
    const feed = (x: number, y: number) => {
      const feet = feetInWindow(boxRef.current);
      if (!feet) return;
      pointerAt.current = performance.now();
      view.point(toCharacter(stage, feet, x, y));
    };
    const onMove = (event: PointerEvent) => feed(event.clientX, event.clientY);
    window.addEventListener("pointermove", onMove);
    const stop = miniHost.onCursor((cursor) => feed(cursor.x, cursor.y));
    return () => {
      window.removeEventListener("pointermove", onMove);
      stop();
    };
  }, [view, stage]);

  useEffect(() => {
    if (!view || !onScreen) return;
    const scale = () => {
      const ratio = window.devicePixelRatio;
      for (const canvas of [puppetRef.current, effectsRef.current]) {
        if (!canvas) continue;
        canvas.width = Math.round(stage.width * ratio);
        canvas.height = Math.round(stage.height * ratio);
      }
      view.setResolution(ratio * stage.scale);
    };
    scale();
    const media = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    media.addEventListener("change", scale);
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    let last = performance.now();
    let busyAt = last;
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      // Full rate only while something is happening; resting she needs a fraction of it.
      if (view.busy) busyAt = now;
      const quiet = now - Math.max(busyAt, pointerAt.current) > 4_000;
      const rate = reduced.matches || quiet ? (view.asleep ? 12 : 24) : 60;
      if (now - last < 1000 / rate - 2) return;
      const feet = feetInWindow(boxRef.current);
      view.step(Math.min(0.06, (now - last) / 1000), {
        x: (window.screenX + (feet?.x ?? 0)) / stage.scale,
        y: (window.screenY + (feet?.y ?? 0)) / stage.scale,
      });
      last = now;
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      media.removeEventListener("change", scale);
    };
  }, [view, onScreen, stage]);

  // A press that travels lifts her: Mini's drag moves the window, and she swings from the grip.
  const press = useRef<{ x: number; y: number; lifted: boolean } | null>(null);
  useEffect(() => {
    if (!view) return;
    const onMove = (event: PointerEvent) => {
      const held = press.current;
      if (!held || held.lifted) return;
      if (Math.hypot(event.screenX - held.x, event.screenY - held.y) < LIFT_PX) return;
      held.lifted = true;
      view.pickUp();
    };
    const onUp = () => {
      if (press.current?.lifted) view.putDown();
      press.current = null;
    };
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onUp, true);
    return () => {
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onUp, true);
    };
  }, [view]);

  const canvasBox = { left: stage.left, top: stage.top, width: stage.width, height: stage.height };
  const regionAt = (clientX: number, clientY: number): PetRegion | null => {
    const feet = feetInWindow(boxRef.current);
    return view && feet ? view.regionAt(toCharacter(stage, feet, clientX, clientY)) : null;
  };
  const counted = !cardsShown && attentionCount > 0;
  const label =
    cardCount === 0
      ? pet.name
      : cardsShown
        ? intl.formatMessage({ id: "mini.dock.hideActivity", defaultMessage: "Hide activity" })
        : intl.formatMessage({ id: "mini.dock.showActivity", defaultMessage: "Show activity" });

  return (
    <div
      ref={boxRef}
      data-mini-content
      data-mini-base
      data-mini-pet
      className="group/pet relative"
      style={{ width: MINI_PET_SIZE.width, height: MINI_PET_SIZE.height }}
    >
      {/* Her canvas reaches past the box, for the room a jump or a swing needs. */}
      <canvas
        ref={puppetRef}
        aria-hidden
        className="pointer-events-none absolute"
        style={canvasBox}
      />
      <canvas
        ref={effectsRef}
        aria-hidden
        className="pointer-events-none absolute"
        style={canvasBox}
      />
      {failed ? <PetFallback name={pet.name} /> : null}
      <button
        type="button"
        data-mini-drawn
        aria-label={label}
        aria-expanded={cardCount > 0 ? cardsShown : undefined}
        className="absolute inset-0 cursor-grab rounded-[28px] outline-hidden focus-visible:ring-2 focus-visible:ring-token-focus-border active:cursor-grabbing"
        onPointerDown={(event) => {
          if (event.button === 0)
            press.current = { x: event.screenX, y: event.screenY, lifted: false };
        }}
        onClick={(event) => {
          // A double click is a jump, not a second toggle.
          if (event.detail <= 1 && cardCount > 0) onToggleCards();
          view?.tap(regionAt(event.clientX, event.clientY) ?? "body");
        }}
      />
      {counted ? (
        <span
          aria-hidden
          className="pointer-events-none absolute top-1 right-3 flex h-4 min-w-4 items-center justify-center rounded-full bg-composer-primary px-1 text-[10px] font-semibold text-composer-primary shadow-sm"
        >
          {attentionCount}
        </span>
      ) : null}
      <div
        className={cn(
          "absolute top-1/2 left-full flex -translate-y-1/2 flex-col gap-1",
          "pointer-events-none opacity-0 transition-opacity duration-150",
          "group-hover/pet:pointer-events-auto group-hover/pet:opacity-100",
          "group-focus-within/pet:pointer-events-auto group-focus-within/pet:opacity-100",
        )}
      >
        <PetAction
          label={intl.formatMessage({ id: "mini.dock.newChat", defaultMessage: "New chat" })}
          onClick={onNewChat}
        >
          <NewChatIcon className="icon-sm" />
        </PetAction>
        {canDictate ? (
          <PetAction
            label={intl.formatMessage({ id: "mini.dock.dictate", defaultMessage: "Dictate" })}
            onClick={onDictate}
          >
            <DictationMicrophoneIcon className="icon-sm" />
          </PetAction>
        ) : null}
      </div>
    </div>
  );
}

function PetAction({
  label,
  onClick,
  children,
}: {
  readonly label: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <NodexTooltip tooltipContent={label} side="right">
      <button
        type="button"
        aria-label={label}
        className="cursor-interaction flex size-8 items-center justify-center rounded-full border-[0.5px] border-token-border bg-background-composer-surface text-token-text-secondary shadow-sm hover:text-token-foreground"
        onClick={onClick}
      >
        {children}
      </button>
    </NodexTooltip>
  );
}

/** When a Pet cannot be drawn, her name stands in her place, so Mini is never empty. */
function PetFallback({ name }: { readonly name: string }) {
  return (
    <span className="absolute inset-x-0 bottom-0 truncate rounded-full bg-background-composer-surface px-3 py-2 text-center text-xs text-token-text-secondary">
      {name}
    </span>
  );
}

interface PetStage {
  /** DIP per character pixel. */
  readonly scale: number;
  /** The canvas box relative to her footprint, in DIP. */
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly ground: readonly [number, number];
}

interface CharacterFrame {
  readonly view: { x: number; y: number; width: number; height: number };
  readonly ground: readonly [number, number];
}

/**
 * Fits her into the footprint: her soles on its bottom edge, centred, her height from the top of
 * the character's canvas to the ground filling it. The canvas around her keeps the character's
 * own margins.
 */
export function petStage(pet: MiniPetFile): PetStage {
  const { view, ground } = characterFrame(pet.character);
  const scale = MINI_PET_SIZE.height / Math.max(1, ground[1]);
  return {
    scale,
    left: MINI_PET_SIZE.width / 2 - (ground[0] - view.x) * scale,
    top: MINI_PET_SIZE.height - (ground[1] - view.y) * scale,
    width: view.width * scale,
    height: view.height * scale,
    ground,
  };
}

/** The two fields the stage needs, read defensively: the engine validates the rest. */
function characterFrame(character: unknown): CharacterFrame {
  const fallback: CharacterFrame = {
    view: { x: 0, y: 0, width: 1, height: 1 },
    ground: [0.5, 1],
  };
  if (typeof character !== "object" || character === null) return fallback;
  const { view, ground } = character as { view?: unknown; ground?: unknown };
  const finite = (value: unknown): value is number => Number.isFinite(value);
  if (!Array.isArray(ground) || !finite(ground[0]) || !finite(ground[1])) return fallback;
  if (typeof view !== "object" || view === null) return fallback;
  const { x, y, width, height } = view as Record<string, unknown>;
  if (!finite(x) || !finite(y) || !finite(width) || !finite(height)) return fallback;
  return { view: { x, y, width, height }, ground: [ground[0], ground[1]] };
}

function feetInWindow(box: HTMLElement | null): { x: number; y: number } | null {
  if (!box) return null;
  const rect = box.getBoundingClientRect();
  return { x: rect.left + rect.width / 2, y: rect.bottom };
}

function toCharacter(
  stage: PetStage,
  feet: { x: number; y: number },
  x: number,
  y: number,
): { x: number; y: number } {
  return {
    x: stage.ground[0] + (x - feet.x) / stage.scale,
    y: stage.ground[1] + (y - feet.y) / stage.scale,
  };
}
