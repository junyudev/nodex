import { useIntl } from "@/lib/i18n";
import { useQuery } from "@tanstack/react-query";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
  type WheelEvent as ReactWheelEvent,
} from "react";
import { ShortcutKeycaps } from "@/components/ui/shortcut-keycaps";
import { conversationIdentityQueryOptions } from "@/lib/conversation-identity";
import { useResolvedReducedMotion } from "@/lib/use-reduced-motion";
import { cn } from "@/lib/utils";
import type { AgentsMapChat } from "../../../shared/agents-map";
import type { Project } from "../../../shared/types";
import { agentIdentityText } from "../local-conversation/agent-identity-presentation";
import type { ThreadStageActions } from "../local-conversation/thread-stage-types";
import { useAgentIdentity } from "../local-conversation/view/shared/agent-identity";
import { agentsChatStatus } from "./agents-chat-status";
import {
  FLEET,
  FLEET_FOLD_FADE_MS,
  FLEET_GROW_DELAY_MS,
  FLEET_SCALES,
  fitFleet,
  fleetCardTiers,
  fleetCounts,
  fleetLeadTier,
  fleetPackItem,
  fleetTileTier,
  projectFleetFormation,
  sameFleetFitMemory,
  walkFleetUnits,
  type FleetCounts,
  type FleetFitMemory,
  type FleetFoldHold,
  type FleetFormation,
  type FleetRect,
} from "./fleet-board-model";
import { FleetCommandBar, type FleetCommandPort } from "./fleet-command-bar";
import {
  FleetFormationView,
  fleetAccent,
  fleetTargetId,
  fleetUnitStatus,
  type FleetTarget,
} from "./fleet-formation";
import styles from "./fleet-board.module.css";

const MARGIN = { x: 22, top: 30, bottom: 22 } as const;
/** How long a formation whose work ended holds its place before it folds into Recent. */
const HOLD_MS = 8_000;
const LEAVE_MS = 700;
const MORE_KEY = "\u0001more";

export interface FleetBoardProps {
  readonly chats: readonly AgentsMapChat[];
  readonly showProjects: boolean;
  readonly projectOf: (
    projectId: string | null,
  ) => Pick<Project, "id" | "name" | "appearance"> | null;
  readonly nowMs: number;
  readonly visible: boolean;
  /** Whether the board holds every live chat. */
  readonly complete: boolean;
  readonly toolbar: (readout: ReactNode) => ReactNode;
  readonly footer: ReactNode;
  /** Where a formation that finished folds to: the newest place in Recent. */
  readonly dockAnchor: () => HTMLElement | null;
  readonly onOpenChat: (chat: {
    readonly sessionId: string;
    readonly rootThreadId: string;
  }) => void;
  readonly onOpenThread: ThreadStageActions["onOpenThread"];
}

type FleetCamera =
  | { readonly mode: "fit" }
  | { readonly mode: "focus"; readonly sessionId: string }
  | { readonly mode: "free"; readonly scale: number; readonly tx: number; readonly ty: number };

interface BoardEntry {
  readonly chat: AgentsMapChat;
  /** Its work ended; it holds its place faded until it folds into Recent. */
  readonly ended: boolean;
  /** When the board saw it end, stamped from a fresh clock once it has. */
  readonly endedAt: number | null;
  readonly leavingAt: number | null;
}

interface BoardOrder {
  readonly ids: readonly string[];
  readonly entries: ReadonlyMap<string, BoardEntry>;
}

/**
 * The board's formations in the order their work started. A chat whose work ends holds its place,
 * faded, then folds into Recent once the pointer is off the board; one whose work starts again
 * returns at the end.
 */
function reconcileOrder(
  order: BoardOrder,
  chats: readonly AgentsMapChat[],
  nowMs: number,
  pointerInside: boolean,
): BoardOrder {
  const live = new Map(chats.map((chat) => [chat.sessionId, chat]));
  const entries = new Map<string, BoardEntry>();
  const ids: string[] = [];
  let changed = false;
  for (const id of order.ids) {
    const previous = order.entries.get(id)!;
    const chat = live.get(id);
    if (chat) {
      if (previous.ended) {
        changed = true;
        continue;
      }
      ids.push(id);
      entries.set(
        id,
        previous.chat === chat ? previous : { chat, ended: false, endedAt: null, leavingAt: null },
      );
      if (previous.chat !== chat) changed = true;
      continue;
    }
    const endedAt = previous.endedAt;
    const leavingAt =
      previous.leavingAt ??
      (endedAt !== null && nowMs - endedAt >= HOLD_MS && !pointerInside ? nowMs : null);
    if (leavingAt !== null && nowMs - leavingAt >= LEAVE_MS) {
      changed = true;
      continue;
    }
    ids.push(id);
    const next =
      previous.ended && previous.leavingAt === leavingAt
        ? previous
        : { chat: previous.chat, ended: true, endedAt, leavingAt };
    if (next !== previous) changed = true;
    entries.set(id, next);
  }
  for (const chat of chats)
    if (!entries.has(chat.sessionId)) {
      ids.push(chat.sessionId);
      entries.set(chat.sessionId, { chat, ended: false, endedAt: null, leavingAt: null });
      changed = true;
    }
  return changed ? { ids, entries } : order;
}

/** What holds results on the board: the pointer resting on it, the selection, and their releases. */
function foldHolds(
  pointer: FleetFoldHold | null,
  pinRelease: FleetFoldHold | null,
  selection: FleetTarget | null,
): readonly FleetFoldHold[] {
  const holds: FleetFoldHold[] = [];
  if (pointer) holds.push(pointer);
  if (pinRelease) holds.push(pinRelease);
  if (selection?.key && selection.key !== MORE_KEY)
    holds.push({ key: selection.key, fromMs: -Infinity, toMs: null });
  return holds;
}

/** Stamps formations that just ended with the time the board saw them end. */
function stampEnded(order: BoardOrder, nowMs: number): BoardOrder {
  let changed = false;
  const entries = new Map(order.entries);
  for (const [id, entry] of order.entries)
    if (entry.ended && entry.endedAt === null) {
      entries.set(id, { ...entry, endedAt: nowMs });
      changed = true;
    }
  return changed ? { ids: order.ids, entries } : order;
}

function useElementSize(ref: RefObject<HTMLElement | null>) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const read = () => setSize({ width: node.clientWidth, height: node.clientHeight });
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(node);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

const parseTarget = (id: string | undefined): FleetTarget | null => {
  if (!id) return null;
  const [sessionId, key] = id.split("\u0000");
  return sessionId ? { sessionId, key: key ? key : null } : null;
};

/**
 * Aerial view's board: every chat with live work, each with the subagents at work and those just
 * back, in one view that always fits the tab. It reads; questions and approvals are answered in
 * the chat.
 */
export function FleetBoard({
  chats,
  showProjects,
  projectOf,
  nowMs,
  visible,
  complete,
  toolbar,
  footer,
  dockAnchor,
  onOpenChat,
  onOpenThread,
}: FleetBoardProps) {
  const intl = useIntl();
  const reducedMotion = useResolvedReducedMotion() || !visible;
  const boardRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const size = useElementSize(boardRef);
  // The pointer resting on the board holds its results, and the selection holds its own; what
  // came due meanwhile fades out once they let go.
  const [pointerHold, setPointerHold] = useState<FleetFoldHold | null>(null);
  const [pinRelease, setPinRelease] = useState<FleetFoldHold | null>(null);
  const pointerInside = pointerHold !== null && pointerHold.toMs === null;
  const [wakeMs, setWakeMs] = useState(0);
  const clock = Math.max(nowMs, wakeMs);
  const [selection, setSelection] = useState<FleetTarget | null>(null);

  // ----- order, with finished formations holding their place for a moment
  const [order, setOrder] = useState<BoardOrder>(() =>
    reconcileOrder({ ids: [], entries: new Map() }, chats, clock, false),
  );
  const nextOrder = reconcileOrder(order, chats, clock, pointerInside);
  if (nextOrder !== order) setOrder(nextOrder);
  const entries = nextOrder.ids.map((id) => nextOrder.entries.get(id)!);
  const holding = entries.some((entry) => entry.ended);
  useEffect(() => {
    if (!holding) return;
    // A formation that ended is stamped from a fresh clock on the next tick, then held.
    const tick = () => {
      const now = Date.now();
      setWakeMs(now);
      setOrder((current) => stampEnded(current, now));
    };
    const first = window.setTimeout(tick, 0);
    const interval = window.setInterval(tick, 500);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(interval);
    };
  }, [holding]);

  // Results fold into their lead a moment after they arrive.
  const holds = foldHolds(pointerHold, pinRelease, selection);
  const formations = entries.map((entry) =>
    projectFleetFormation(entry.chat, { atMs: clock, holds }),
  );
  const nextFold = formations.reduce<number | null>(
    (soonest, formation) =>
      formation.nextChangeMs === null
        ? soonest
        : Math.min(soonest ?? Infinity, formation.nextChangeMs),
    null,
  );
  useEffect(() => {
    if (nextFold === null) return;
    const timer = window.setTimeout(
      () => setWakeMs(Date.now()),
      Math.max(0, nextFold - Date.now()) + 30,
    );
    return () => window.clearTimeout(timer);
  }, [nextFold]);
  useEffect(() => {
    if (!pinRelease || pinRelease.toMs !== null) return;
    // The selection let go of a tile: stamp when, from a fresh clock, so it fades from now.
    const timer = window.setTimeout(() => {
      const now = Date.now();
      setPinRelease((release) =>
        release && release.toMs === null ? { ...release, toMs: now } : release,
      );
      setWakeMs(now);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [pinRelease]);
  const liveFormations = formations.filter((_, index) => !entries[index]!.ended);
  const counts = fleetCounts(
    liveFormations.map((formation) => formation.chat),
    liveFormations.map((formation) => formation.received),
  );

  // ----- fit: one scale from the ladder, columns kept for life
  const available = {
    width: Math.max(0, size.width - MARGIN.x * 2),
    height: Math.max(0, size.height - MARGIN.top - MARGIN.bottom),
  };
  const [fitMemory, setFitMemory] = useState<FleetFitMemory | null>(null);
  const fit = fitFleet(formations.map(fleetPackItem), available, fitMemory, {
    nowMs: clock,
    pointerInside,
  });
  if (!sameFleetFitMemory(fitMemory, fit.memory)) setFitMemory(fit.memory);
  const growSince = fit.memory.growSince;
  useEffect(() => {
    if (growSince === null) return;
    const timer = window.setTimeout(() => setWakeMs(Date.now()), FLEET_GROW_DELAY_MS + 60);
    return () => window.clearTimeout(timer);
  }, [growSince]);
  const fitScale = fit.pack.scale;
  const worldOf = (id: string) => {
    const position = fit.pack.positions.get(id);
    return position
      ? { x: position.x / fitScale, y: position.y / fitScale, span: position.span }
      : null;
  };

  // ----- camera
  const [camera, setCamera] = useState<FleetCamera>({ mode: "fit" });
  const focused =
    camera.mode === "focus"
      ? formations.find((formation) => formation.chat.sessionId === camera.sessionId)
      : undefined;
  const view = (() => {
    if (camera.mode === "free") return { s: camera.scale, tx: camera.tx, ty: camera.ty };
    if (focused) {
      const world = worldOf(focused.chat.sessionId)!;
      const layout = focused.layouts[world.span];
      // Focus always reaches full detail; a formation too big for the tab shows its top-left
      // corner, where its lead is, and the rest is a drag away.
      const s = Math.min(
        1,
        Math.max(
          0.85,
          Math.min((size.width * 0.84) / layout.w, (size.height * 0.8) / (layout.h + 30)),
        ),
      );
      const fitsWidth = layout.w * s <= size.width - MARGIN.x * 2;
      const fitsHeight = layout.h * s <= size.height - MARGIN.top - MARGIN.bottom;
      return {
        s,
        tx: fitsWidth ? size.width / 2 - (world.x + layout.w / 2) * s : MARGIN.x - world.x * s,
        ty: fitsHeight
          ? size.height / 2 - (world.y + layout.h / 2) * s + 8
          : MARGIN.top - world.y * s,
      };
    }
    // Cards are measured in pixels; the board draws to its scale.
    return {
      s: fit.cards ? 1 : fitScale,
      tx: MARGIN.x + fit.offset.x,
      ty: MARGIN.top + fit.offset.y,
    };
  })();
  if (camera.mode === "focus" && !focused) setCamera({ mode: "fit" });
  // A closer look always uses the board; the fitted view shows cards where formations would not
  // stay legible.
  const cards = camera.mode === "fit" ? fit.cards : null;
  const layoutOf = (formation: FleetFormation) =>
    cards
      ? formation.card(cards.density, cards.columnWidth)
      : formation.layouts[worldOf(formation.chat.sessionId)?.span ?? 1];
  const placeOf = (formation: FleetFormation) => {
    if (cards) {
      const position = cards.positions.get(formation.chat.sessionId);
      return position ? { x: position.x + view.tx, y: position.y + view.ty } : null;
    }
    const world = worldOf(formation.chat.sessionId);
    return world ? { x: world.x * view.s + view.tx, y: world.y * view.s + view.ty } : null;
  };
  const settledByGestureRef = useRef(false);
  useCameraFlip(
    worldRef,
    view,
    cards ? "cards" : "board",
    reducedMotion || size.width === 0,
    settledByGestureRef,
  );

  // ----- selection
  const selectedFormation = selection
    ? formations.find((formation) => formation.chat.sessionId === selection.sessionId)
    : undefined;
  const selectedUnit =
    selection && selectedFormation && selection.key !== null
      ? ([...walkFleetUnits(selectedFormation.received)].find(
          (unit) => unit.key === selection.key,
        ) ?? null)
      : null;
  if (selection && (!selectedFormation || (selection.key !== null && !selectedUnit)))
    setSelection(null);
  const selectedParent =
    selectedUnit && selectedFormation
      ? ([...walkFleetUnits(selectedFormation.received)].find((unit) =>
          unit.children.includes(selectedUnit),
        ) ?? null)
      : null;
  const [stopArmed, setStopArmed] = useState(false);
  useEffect(() => {
    if (!stopArmed) return;
    const timer = window.setTimeout(() => setStopArmed(false), 3_000);
    return () => window.clearTimeout(timer);
  }, [stopArmed]);
  const port = useRef<FleetCommandPort | null>(null);
  const focusRequest = useRef<string | null>(null);
  useEffect(() => {
    const id = focusRequest.current;
    if (!id) return;
    focusRequest.current = null;
    const nodes = boardRef.current?.querySelectorAll<HTMLElement>("[data-fleet-target]") ?? [];
    [...nodes].find((node) => node.dataset.fleetTarget === id)?.focus({ preventScroll: true });
  });
  const select = (target: FleetTarget | null, viaKeyboard = false) => {
    if (selection?.key && selection.key !== MORE_KEY && selection.key !== target?.key)
      setPinRelease({ key: selection.key, fromMs: -Infinity, toMs: null });
    setSelection(target);
    setStopArmed(false);
    if (viaKeyboard && target) {
      focusRequest.current = fleetTargetId(target);
      if (camera.mode !== "fit") setCamera({ mode: "focus", sessionId: target.sessionId });
    }
  };

  // ----- events settle in before they play
  const [eventful, setEventful] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setEventful(true), 900);
    return () => window.clearTimeout(timer);
  }, []);

  const open = (target: FleetTarget) => {
    const formation = formations.find((candidate) => candidate.chat.sessionId === target.sessionId);
    if (!formation) return;
    const { chat } = formation;
    const unit =
      target.key === null || target.key === MORE_KEY
        ? null
        : [...walkFleetUnits(formation.received)].find((candidate) => candidate.key === target.key);
    if (unit?.row.identityThreadId)
      void onOpenThread(unit.row.identityThreadId, { runtimeSessionId: chat.sessionId });
    else onOpenChat({ sessionId: chat.sessionId, rootThreadId: chat.rootThreadId });
  };
  const nextNeedsYou = () => {
    const waiting = formations.filter(
      (formation, index) => formation.chat.state === "waiting" && !entries[index]!.ended,
    );
    if (waiting.length === 0) return false;
    const current = selection
      ? waiting.findIndex((formation) => formation.chat.sessionId === selection.sessionId)
      : -1;
    select({ sessionId: waiting[(current + 1) % waiting.length]!.chat.sessionId, key: null }, true);
    return true;
  };
  const navigate = (key: "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight") => {
    const live = formations.filter((_, index) => !entries[index]!.ended);
    if (live.length === 0) return;
    const index = selection
      ? live.findIndex((formation) => formation.chat.sessionId === selection.sessionId)
      : -1;
    if (index < 0) return select({ sessionId: live[0]!.chat.sessionId, key: null }, true);
    if (key === "ArrowUp" || key === "ArrowDown") {
      const next = live[(index + (key === "ArrowDown" ? 1 : -1) + live.length) % live.length]!;
      return select({ sessionId: next.chat.sessionId, key: null }, true);
    }
    const formation = live[index]!;
    const layout = layoutOf(formation);
    const stops: (string | null)[] = [
      null,
      ...layout.tiles.flatMap((tile) => (tile.kind === "unit" ? [tile.unit.key] : [])),
    ];
    const at = stops.indexOf(selection!.key);
    const next = stops[(at + (key === "ArrowRight" ? 1 : -1) + stops.length) % stops.length]!;
    select({ sessionId: formation.chat.sessionId, key: next }, true);
  };
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const control = (event.target as HTMLElement).closest("button, a, [role='button']");
    if (
      control &&
      !control.hasAttribute("data-fleet-target") &&
      (event.key === "Enter" || event.key === " ")
    )
      return;
    if (
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey
    )
      return;
    const handled = (() => {
      switch (event.key) {
        case " ":
          return nextNeedsYou();
        case "Enter":
          if (stopArmed && port.current?.canStop) port.current.stop();
          else if (selection) open(selection);
          else return false;
          return true;
        case "z":
        case "Z":
          if (!selection) return false;
          setCamera(
            camera.mode === "focus" && camera.sessionId === selection.sessionId
              ? { mode: "fit" }
              : { mode: "focus", sessionId: selection.sessionId },
          );
          return true;
        case "f":
        case "F":
          setCamera({ mode: "fit" });
          return true;
        case "s":
        case "S":
          if (!port.current?.canStop) return false;
          if (stopArmed) port.current.stop();
          else setStopArmed(true);
          return true;
        case "Escape":
          if (stopArmed) setStopArmed(false);
          else if (camera.mode !== "fit") setCamera({ mode: "fit" });
          else if (selection) select(null);
          else return false;
          return true;
        case "ArrowUp":
        case "ArrowDown":
        case "ArrowLeft":
        case "ArrowRight":
          navigate(event.key);
          return true;
        default:
          return false;
      }
    })();
    if (handled) event.preventDefault();
  };

  // ----- pointer: click selects, double-click opens; the wheel and dragging steer a closer look
  const hover = useHoverCard(boardRef);
  const targetOf = (element: EventTarget | null) =>
    parseTarget(
      (element as HTMLElement | null)?.closest<HTMLElement>("[data-fleet-target]")?.dataset
        .fleetTarget,
    );
  const gesture = useFreeCamera(worldRef, view, (next) => {
    settledByGestureRef.current = true;
    setCamera({ mode: "free", ...next });
  });
  const onClick = (event: ReactMouseEvent) => {
    if (gesture.dragged()) return;
    hover.hide();
    const target = targetOf(event.target);
    if (target?.key === MORE_KEY) return open(target);
    if (target) return select(target);
    if (!(event.target as HTMLElement).closest("[data-fleet-command-bar], [data-fleet-minimap]"))
      select(null);
  };
  const onDoubleClick = (event: ReactMouseEvent) => {
    const target = targetOf(event.target);
    if (target) open(target);
    else if (
      !(event.target as HTMLElement).closest("[data-fleet-command-bar], [data-fleet-minimap]")
    )
      setCamera({ mode: "fit" });
  };
  const onWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    // Cards already say everything at their size; looking closer belongs to the board.
    if (cards) return;
    if (event.ctrlKey || event.metaKey) gesture.zoom(event);
    else if (camera.mode !== "fit") gesture.pan(-event.deltaX, -event.deltaY);
  };
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (camera.mode === "fit" || event.button !== 0 || targetOf(event.target)) return;
    if ((event.target as HTMLElement).closest("[data-fleet-command-bar], [data-fleet-minimap]"))
      return;
    gesture.startDrag(event);
  };

  const cardTiers = cards ? fleetCardTiers(cards.density) : null;
  const tier = cardTiers?.tile ?? fleetTileTier(view.s);
  const leadTier = cardTiers?.lead ?? fleetLeadTier(view.s);
  const commandChat = selectedFormation?.chat ?? null;

  return (
    <div className="flex size-full min-h-0 flex-col" data-fleet-board="">
      {toolbar(
        <FleetReadout
          counts={counts}
          onNextNeedsYou={nextNeedsYou}
          camera={camera.mode}
          onFit={() => setCamera({ mode: "fit" })}
        />,
      )}
      <div
        ref={boardRef}
        role="application"
        aria-roledescription={intl.formatMessage({
          id: "agents.fleet.roleDescription",
          defaultMessage: "board",
        })}
        aria-label={intl.formatMessage({
          id: "agents.fleet.label",
          defaultMessage: "Chats and their subagents",
        })}
        tabIndex={0}
        className="relative min-h-0 flex-1 overflow-hidden outline-none"
        onKeyDown={onKeyDown}
        onClick={onClick}
        onDoubleClick={onDoubleClick}
        onWheel={onWheel}
        onPointerDown={onPointerDown}
        onPointerEnter={() =>
          setPointerHold((hold) => ({
            key: null,
            // Back before what it let go of has faded: hold it again.
            fromMs:
              hold?.toMs != null && hold.toMs + FLEET_FOLD_FADE_MS > clock ? hold.fromMs : clock,
            toMs: null,
          }))
        }
        onPointerLeave={() => {
          const now = Date.now();
          setPointerHold((hold) => (hold ? { ...hold, toMs: now } : hold));
          setWakeMs(now);
          hover.hide();
        }}
        onPointerOver={(event) => hover.track(event.target as HTMLElement, tier, leadTier)}
        data-fleet-tier={tier}
      >
        <div
          ref={worldRef}
          className={cn("absolute inset-0 origin-top-left", reducedMotion && styles.still)}
        >
          {size.width === 0
            ? null
            : formations.map((formation, index) => {
                const entry = entries[index]!;
                const place = placeOf(formation);
                if (!place) return null;
                return (
                  <FleetFormationSlot
                    key={formation.chat.sessionId}
                    formation={formation}
                    layout={layoutOf(formation)}
                    scale={view.s}
                    x={place.x}
                    y={place.y}
                    nowMs={nowMs}
                    project={showProjects ? projectOf(formation.chat.projectId) : null}
                    showProject={showProjects}
                    selectedKey={
                      selection?.sessionId === formation.chat.sessionId ? selection.key : undefined
                    }
                    receded={
                      camera.mode === "focus" && camera.sessionId !== formation.chat.sessionId
                    }
                    ended={entry.ended}
                    leaving={entry.leavingAt !== null}
                    eventful={eventful && !reducedMotion}
                    dockAnchor={dockAnchor}
                    boardRef={boardRef}
                  />
                );
              })}
        </div>
        {camera.mode === "fit" ? null : (
          <>
            <FleetBeacons
              formations={formations}
              worldOf={worldOf}
              view={view}
              size={size}
              onSelect={(sessionId) => {
                select({ sessionId, key: null });
                setCamera({ mode: "focus", sessionId });
              }}
            />
            <FleetMinimap
              formations={formations}
              worldOf={worldOf}
              view={view}
              size={size}
              onMove={(x, y) =>
                setCamera({
                  mode: "free",
                  scale: view.s,
                  tx: size.width / 2 - x * view.s,
                  ty: size.height / 2 - y * view.s,
                })
              }
            />
          </>
        )}
        {hover.card ? (
          <FleetHoverCard card={hover.card} formations={formations} nowMs={nowMs} />
        ) : null}
        {formations.length === 0 ? (
          <p className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-token-text-tertiary">
            {intl.formatMessage({
              id: "agents.agentsSurface.noneActive",
              defaultMessage: "No Agent is working right now.",
            })}
          </p>
        ) : null}
        {complete ? null : (
          <p className="pointer-events-none absolute top-2 left-1/2 -translate-x-1/2 rounded-md bg-token-main-surface-primary px-2 py-1 text-xs text-token-text-tertiary ring-[0.5px] ring-token-border">
            {intl.formatMessage({
              id: "agents.agentsSurface.incomplete",
              defaultMessage: "More chats are working than this view can show.",
            })}
          </p>
        )}
        {commandChat ? (
          <FleetCommandBar
            key={selection ? fleetTargetId(selection) : ""}
            portRef={port}
            chat={commandChat}
            unit={selectedUnit}
            parent={selectedParent}
            nowMs={nowMs}
            focused={camera.mode === "focus" && camera.sessionId === commandChat.sessionId}
            stopArmed={stopArmed}
            onOpen={() => selection && open(selection)}
            onFocus={() => setCamera({ mode: "focus", sessionId: commandChat.sessionId })}
            onFit={() => setCamera({ mode: "fit" })}
            onArmStop={() => setStopArmed(true)}
            onStopped={() => setStopArmed(false)}
            visible={visible}
          />
        ) : null}
      </div>
      {footer}
    </div>
  );
}

/** A formation, plus its flight into Recent once its moment has passed. */
function FleetFormationSlot({
  leaving,
  dockAnchor,
  boardRef,
  ...props
}: Omit<Parameters<typeof FleetFormationView>[0], "entering" | "flight"> & {
  readonly leaving: boolean;
  readonly dockAnchor: () => HTMLElement | null;
  readonly boardRef: RefObject<HTMLDivElement | null>;
}) {
  const [entering] = useState(props.eventful);
  const [flight, setFlight] = useState<{ readonly x: number; readonly y: number } | null>(null);
  useLayoutEffect(() => {
    // The formation first renders where it is with the flight's transition, then flies a frame later.
    const frame = requestAnimationFrame(() => {
      if (!leaving) return setFlight(null);
      const anchor = dockAnchor()?.getBoundingClientRect();
      const board = boardRef.current?.getBoundingClientRect();
      if (anchor && board) setFlight({ x: anchor.left - board.left, y: anchor.top - board.top });
    });
    return () => cancelAnimationFrame(frame);
  }, [leaving, dockAnchor, boardRef]);
  return (
    <FleetFormationView
      {...props}
      entering={entering}
      flight={leaving ? flight : null}
      leaving={leaving}
    />
  );
}

/**
 * When the camera moves, the board renders crisply at its new scale at once and glides there:
 * it first draws the new frame where the old one was, then lets it settle into place.
 */
function useCameraFlip(
  worldRef: RefObject<HTMLDivElement | null>,
  { s, tx, ty }: { readonly s: number; readonly tx: number; readonly ty: number },
  /** The geometry drawn: a view never glides from cards to the board or back. */
  geometry: "board" | "cards",
  /** Reduced motion, a hidden tab, or a board that has not been measured yet: move without gliding. */
  still: boolean,
  /** Set by a gesture that already moved the picture there, so the board does not glide again. */
  settledByGestureRef: RefObject<boolean>,
) {
  const previous = useRef({ s, tx, ty, geometry });
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = { s, tx, ty, geometry };
    const world = worldRef.current;
    const gesture = settledByGestureRef.current;
    settledByGestureRef.current = false;
    if (!world || still) return;
    const regeometry = before.geometry !== geometry;
    if (
      !regeometry &&
      before.s === s &&
      Math.abs(before.tx - tx) < 0.5 &&
      Math.abs(before.ty - ty) < 0.5
    )
      return;
    // Formations and tiles move with the camera, never on their own; after a gesture the picture
    // is already where it belongs, and a change of geometry simply redraws, so only that holds.
    world.classList.add(styles.jumping!);
    let frame = 0;
    if (!gesture && !regeometry) {
      const ratio = before.s / s;
      world.style.transition = "none";
      world.style.transform = `translate(${before.tx - ratio * tx}px, ${before.ty - ratio * ty}px) scale(${ratio})`;
      frame = requestAnimationFrame(() => {
        world.style.transition = "transform 320ms cubic-bezier(0.2, 0.7, 0.2, 1)";
        world.style.transform = "";
      });
    }
    const reset = () => {
      world.classList.remove(styles.jumping!);
      world.style.transition = "";
      world.style.transform = "";
    };
    const settle = window.setTimeout(reset, 360);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(settle);
      reset();
    };
  }, [worldRef, s, tx, ty, geometry, still, settledByGestureRef]);
}

/**
 * A closer look by pinch, the wheel or a drag. The board follows the gesture by moving its
 * picture, then renders crisply at the scale where the gesture rests.
 */
function useFreeCamera(
  worldRef: RefObject<HTMLDivElement | null>,
  view: { readonly s: number; readonly tx: number; readonly ty: number },
  commit: (next: { readonly scale: number; readonly tx: number; readonly ty: number }) => void,
) {
  const viewRef = useRef(view);
  useLayoutEffect(() => {
    viewRef.current = view;
  });
  type Live = {
    s: number;
    tx: number;
    ty: number;
    base: { s: number; tx: number; ty: number };
    timer: number;
  };
  const liveRef = useRef<Live | null>(null);
  const draggingRef = useRef(false);
  const movedRef = useRef(false);
  const releaseRef = useRef<(() => void) | null>(null);
  const settle = () => {
    const settled = liveRef.current;
    liveRef.current = null;
    const world = worldRef.current;
    if (world) {
      world.style.transform = "";
      world.style.transition = "";
    }
    if (!settled) return;
    const at = viewRef.current;
    const unchanged =
      Math.abs(settled.s - at.s) < 1e-4 &&
      Math.abs(settled.tx - at.tx) < 0.5 &&
      Math.abs(settled.ty - at.ty) < 0.5;
    if (!unchanged) commit({ scale: settled.s, tx: settled.tx, ty: settled.ty });
  };
  useEffect(
    () => () => {
      releaseRef.current?.();
      if (liveRef.current) window.clearTimeout(liveRef.current.timer);
    },
    [],
  );
  const preview = (next: { s: number; tx: number; ty: number }) => {
    const world = worldRef.current;
    const state = liveRef.current ?? { base: viewRef.current, timer: 0, ...viewRef.current };
    window.clearTimeout(state.timer);
    const ratio = next.s / state.base.s;
    if (world) {
      world.style.transition = "none";
      world.style.transform = `translate(${next.tx - ratio * state.base.tx}px, ${next.ty - ratio * state.base.ty}px) scale(${ratio})`;
    }
    liveRef.current = {
      ...next,
      base: state.base,
      // A drag commits on release; wheel and pinch settle after a short rest.
      timer: draggingRef.current ? 0 : window.setTimeout(settle, 140),
    };
  };
  const current = () => liveRef.current ?? viewRef.current;
  return {
    zoom: (event: ReactWheelEvent<HTMLDivElement>) => {
      const rect = event.currentTarget.getBoundingClientRect();
      const at = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      const now = current();
      const s = Math.min(
        1.6,
        Math.max(
          FLEET_SCALES.at(-1)!,
          now.s * Math.exp(-Math.max(-12, Math.min(12, event.deltaY)) * 0.018),
        ),
      );
      const worldX = (at.x - now.tx) / now.s;
      const worldY = (at.y - now.ty) / now.s;
      preview({ s, tx: at.x - worldX * s, ty: at.y - worldY * s });
    },
    pan: (dx: number, dy: number) => {
      const now = current();
      preview({ s: now.s, tx: now.tx + dx, ty: now.ty + dy });
    },
    startDrag: (event: ReactPointerEvent<HTMLDivElement>) => {
      releaseRef.current?.();
      draggingRef.current = true;
      movedRef.current = false;
      let x = event.clientX;
      let y = event.clientY;
      const move = (moveEvent: PointerEvent) => {
        const dx = moveEvent.clientX - x;
        const dy = moveEvent.clientY - y;
        if (!movedRef.current && Math.abs(dx) + Math.abs(dy) < 4) return;
        movedRef.current = true;
        x = moveEvent.clientX;
        y = moveEvent.clientY;
        const now = current();
        preview({ s: now.s, tx: now.tx + dx, ty: now.ty + dy });
      };
      const release = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", end);
        window.removeEventListener("pointercancel", end);
        releaseRef.current = null;
      };
      const end = () => {
        release();
        draggingRef.current = false;
        settle();
        window.setTimeout(() => {
          movedRef.current = false;
        }, 0);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", end);
      window.addEventListener("pointercancel", end);
      releaseRef.current = release;
    },
    dragged: () => movedRef.current,
  };
}

interface HoverCard {
  readonly target: FleetTarget;
  readonly rect: DOMRect;
  readonly board: DOMRect;
}

/** A card with the details a tile has no room for, after a short rest. */
function useHoverCard(boardRef: RefObject<HTMLDivElement | null>) {
  const [card, setCard] = useState<HoverCard | null>(null);
  const timer = useRef(0);
  const current = useRef<string | null>(null);
  const hide = () => {
    window.clearTimeout(timer.current);
    current.current = null;
    setCard(null);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return {
    card,
    hide,
    track: (element: HTMLElement, tier: string, leadTier: string) => {
      const node = element.closest<HTMLElement>("[data-fleet-target]");
      const id = node?.dataset.fleetTarget;
      if (id === current.current) return;
      window.clearTimeout(timer.current);
      current.current = id ?? null;
      setCard(null);
      const target = parseTarget(id);
      if (!node || !target || target.key === MORE_KEY) return;
      const roomy =
        node.dataset.fleetCell === undefined &&
        (target.key === null ? leadTier === "card" || leadTier === "chip" : tier === "card");
      if (roomy) return;
      timer.current = window.setTimeout(() => {
        const board = boardRef.current?.getBoundingClientRect();
        if (board) setCard({ target, rect: node.getBoundingClientRect(), board });
      }, 280);
    },
  };
}

function FleetHoverCard({
  card,
  formations,
  nowMs,
}: {
  readonly card: HoverCard;
  readonly formations: readonly FleetFormation[];
  readonly nowMs: number;
}) {
  const intl = useIntl();
  const formation = formations.find(
    (candidate) => candidate.chat.sessionId === card.target.sessionId,
  );
  const unit =
    formation && card.target.key
      ? [...walkFleetUnits(formation.received)].find(
          (candidate) => candidate.key === card.target.key,
        )
      : undefined;
  const conversation =
    useQuery(conversationIdentityQueryOptions(formation?.chat.rootThreadId ?? "")).data ?? null;
  const identity = useAgentIdentity(
    unit ? unit.row.agent : (formation?.chat.agent ?? conversation?.agent),
  );
  if (!formation) return null;
  const status = unit
    ? fleetUnitStatus(unit, nowMs, intl)
    : agentsChatStatus(formation.chat, nowMs, intl);
  const width = 272;
  const left = Math.min(
    Math.max(8, card.rect.left - card.board.left + card.rect.width / 2 - width / 2),
    card.board.width - width - 8,
  );
  const above = card.rect.top - card.board.top > 96;
  return (
    <div
      role="tooltip"
      className="pointer-events-none absolute z-30 flex flex-col gap-0.5 rounded-lg bg-token-main-surface-primary px-3 py-2 text-xs/4 shadow-[0_12px_32px_-12px_rgb(0_0_0/0.45)] ring-[0.5px] ring-token-border"
      style={{
        width,
        left,
        ...(above
          ? { bottom: card.board.height - (card.rect.top - card.board.top) + 6 }
          : { top: card.rect.bottom - card.board.top + 6 }),
      }}
    >
      <span className="truncate text-sm/5 font-medium text-token-foreground">
        {unit ? unit.row.displayName : conversation?.title}
      </span>
      <span className="truncate text-token-text-secondary">
        <span
          className={cn(
            status.tone === "attention" && "text-(--color-text-warning)",
            status.tone === "failed" && "text-danger",
          )}
        >
          {status.text}
        </span>
        {identity ? ` · ${agentIdentityText(identity, "agent")}` : null}
      </span>
      {unit ? (
        <span className="truncate text-token-text-tertiary">{conversation?.title}</span>
      ) : formation.chat.line ? (
        <span className="line-clamp-2 text-token-text-tertiary">{formation.chat.line}</span>
      ) : null}
    </div>
  );
}

/** The readout beside the scope picker: what needs its person first, then the work in flight. */
function FleetReadout({
  counts,
  onNextNeedsYou,
  camera,
  onFit,
}: {
  readonly counts: FleetCounts;
  readonly onNextNeedsYou: () => void;
  readonly camera: FleetCamera["mode"];
  readonly onFit: () => void;
}) {
  const intl = useIntl();
  const figure = (value: ReactNode, label: string, className?: string) => (
    <span className={cn("flex shrink-0 items-baseline gap-1 whitespace-nowrap", className)}>
      <span className="text-sm font-semibold text-token-foreground tabular-nums">{value}</span>
      <span className="text-xs text-token-text-tertiary">{label}</span>
    </span>
  );
  return (
    <div
      className="flex min-w-0 flex-1 items-center gap-4 overflow-hidden @container"
      data-fleet-readout=""
    >
      {counts.waiting > 0 ? (
        <button
          type="button"
          onClick={onNextNeedsYou}
          className="flex h-6 shrink-0 cursor-interaction items-center gap-1.5 rounded-md bg-(--color-background-warning-solid) pr-1 pl-2 text-xs font-medium whitespace-nowrap text-white hover:bg-(--color-background-warning-solid-hover)"
        >
          {intl.formatMessage(
            {
              id: "agents.fleet.needsYou",
              defaultMessage: "{count, plural, one {# needs you} other {# need you}}",
            },
            { count: counts.waiting },
          )}
          <ShortcutKeycaps
            keys={[intl.formatMessage({ id: "agents.fleet.spaceKey", defaultMessage: "Space" })]}
            density="compact"
            tone="current"
          />
        </button>
      ) : null}
      {figure(
        counts.working,
        intl.formatMessage({ id: "agents.fleet.working", defaultMessage: "working" }),
      )}
      {counts.queued > 0
        ? figure(
            counts.queued,
            intl.formatMessage({ id: "agents.fleet.queued", defaultMessage: "queued" }),
            "@max-[34rem]:hidden",
          )
        : null}
      {counts.total > 0
        ? figure(
            <>
              {counts.back}
              <span className="font-normal text-token-text-tertiary">/{counts.total}</span>
            </>,
            intl.formatMessage({ id: "agents.fleet.back", defaultMessage: "back" }),
            "@max-[30rem]:hidden",
          )
        : null}
      <span className="ml-auto" />
      {camera === "fit" ? null : (
        <button
          type="button"
          onClick={onFit}
          className="flex h-6 shrink-0 cursor-interaction items-center gap-1.5 rounded-md px-2 text-xs text-token-foreground hover:bg-token-foreground/5"
        >
          {intl.formatMessage({ id: "agents.fleet.fitAll", defaultMessage: "Show all" })}
          <ShortcutKeycaps keys={["F"]} density="compact" />
        </button>
      )}
    </div>
  );
}

type WorldOf = (
  id: string,
) => { readonly x: number; readonly y: number; readonly span: 1 | 2 } | null;

/** While looking closer, a chat that needs its person and sits off screen pins to the edge nearest it. */
function FleetBeacons({
  formations,
  worldOf,
  view,
  size,
  onSelect,
}: {
  readonly formations: readonly FleetFormation[];
  readonly worldOf: WorldOf;
  readonly view: { readonly s: number; readonly tx: number; readonly ty: number };
  readonly size: { readonly width: number; readonly height: number };
  readonly onSelect: (sessionId: string) => void;
}) {
  const intl = useIntl();
  const margin = 18;
  return formations.flatMap((formation) => {
    if (formation.chat.state !== "waiting") return [];
    const world = worldOf(formation.chat.sessionId);
    if (!world) return [];
    const lead = formation.layouts[world.span].lead;
    const x = (world.x + lead.x + lead.w / 2) * view.s + view.tx;
    const y = (world.y + lead.y + lead.h / 2) * view.s + view.ty;
    if (x > margin && y > margin && x < size.width - margin && y < size.height - margin) return [];
    const cx = size.width / 2;
    const cy = size.height / 2;
    const k = Math.min(
      (cx - margin) / Math.abs(x - cx || 1e-6),
      (cy - margin) / Math.abs(y - cy || 1e-6),
    );
    let bx = cx + (x - cx) * k;
    let by = cy + (y - cy) * k;
    if (bx > size.width - 210 && by < 136) by = 136;
    return [
      <button
        key={formation.chat.sessionId}
        type="button"
        aria-label={intl.formatMessage({
          id: "agents.fleet.showWaiting",
          defaultMessage: "Show the chat that needs you",
        })}
        onClick={(event) => {
          event.stopPropagation();
          onSelect(formation.chat.sessionId);
        }}
        className="absolute z-10 flex size-6 -translate-1/2 cursor-interaction items-center justify-center"
        style={{ left: bx, top: by }}
      >
        <span className="size-2.5 rotate-45 rounded-[2px] bg-(--color-background-warning-solid) shadow-[0_0_10px_var(--color-text-warning)]" />
      </button>,
    ];
  });
}

/** While looking closer, the whole fleet in miniature, with the part in view outlined. */
function FleetMinimap({
  formations,
  worldOf,
  view,
  size,
  onMove,
}: {
  readonly formations: readonly FleetFormation[];
  readonly worldOf: WorldOf;
  readonly view: { readonly s: number; readonly tx: number; readonly ty: number };
  readonly size: { readonly width: number; readonly height: number };
  readonly onMove: (worldX: number, worldY: number) => void;
}) {
  const intl = useIntl();
  const placed = formations.flatMap((formation) => {
    const world = worldOf(formation.chat.sessionId);
    return world ? [{ formation, world, layout: formation.layouts[world.span] }] : [];
  });
  if (placed.length === 0) return null;
  const x0 = Math.min(...placed.map((item) => item.world.x));
  const y0 = Math.min(...placed.map((item) => item.world.y)) - FLEET.labelPx;
  const x1 = Math.max(...placed.map((item) => item.world.x + item.layout.w));
  const y1 = Math.max(...placed.map((item) => item.world.y + item.layout.h));
  const width = 180;
  const height = 110;
  const k = Math.min((width - 16) / (x1 - x0), (height - 16) / (y1 - y0));
  const ox = (width - (x1 - x0) * k) / 2 - x0 * k;
  const oy = (height - (y1 - y0) * k) / 2 - y0 * k;
  const rect = (r: FleetRect, at: { x: number; y: number }) => ({
    x: ox + (at.x + r.x) * k,
    y: oy + (at.y + r.y) * k,
    width: Math.max(1, r.w * k),
    height: Math.max(1, r.h * k),
  });
  return (
    <svg
      role="img"
      aria-label={intl.formatMessage({
        id: "agents.fleet.minimap",
        defaultMessage: "Overview of the whole board",
      })}
      data-fleet-minimap=""
      width={width}
      height={height}
      className="absolute top-3 right-3 z-10 cursor-interaction rounded-lg bg-token-main-surface-primary shadow-[0_10px_30px_-12px_rgb(0_0_0/0.5)] ring-[0.5px] ring-token-border"
      onClick={(event) => {
        event.stopPropagation();
        const bounds = event.currentTarget.getBoundingClientRect();
        onMove((event.clientX - bounds.left - ox) / k, (event.clientY - bounds.top - oy) / k);
      }}
    >
      {placed.map(({ formation, world, layout }) => (
        <g key={formation.chat.sessionId}>
          <rect
            {...rect({ x: 0, y: 0, w: layout.w, h: layout.h }, world)}
            rx={2}
            fill="none"
            className={
              formation.chat.state === "waiting"
                ? "stroke-(--color-text-warning)"
                : "stroke-token-foreground/15"
            }
          />
          <rect
            {...rect(layout.lead, world)}
            rx={1}
            fill={fleetAccent(formation.chat.agent)}
            fillOpacity={0.7}
          />
          {layout.tiles.map((tile) =>
            tile.kind === "unit" ? (
              <rect
                key={tile.unit.key}
                {...rect(tile.rect, world)}
                fill={
                  tile.unit.state === "running"
                    ? fleetAccent(tile.unit.row.agent)
                    : tile.unit.state === "failed"
                      ? "var(--color-text-danger)"
                      : "currentColor"
                }
                fillOpacity={
                  tile.unit.state === "running" || tile.unit.state === "failed" ? 0.9 : 0.12
                }
                className="text-token-foreground"
              />
            ) : null,
          )}
        </g>
      ))}
      <rect
        x={ox + (-view.tx / view.s) * k}
        y={oy + (-view.ty / view.s) * k}
        width={(size.width / view.s) * k}
        height={(size.height / view.s) * k}
        fill="none"
        strokeWidth={1.5}
        className="stroke-token-foreground"
      />
    </svg>
  );
}
