import type { AgentSubagentOverview } from "@nodex/agent-runtime/contracts";
import type { AgentsMapChat } from "../../../shared/agents-map";
import type { SubagentOverviewRow } from "../local-conversation/agent-runtime-subagent-overview";
import { projectAgentRuntimeSubagentOverview } from "../local-conversation/agent-runtime-subagent-overview";

/*
 * Aerial view draws every live chat as a formation on one board that always fits its tab. A
 * formation is the chat's lead card with a grid of unit tiles beside and beneath it, one per
 * subagent at work or just back; a workflow run takes a row of cells, one per agent. Delegation is
 * a bus: a trunk from the lead, a rail under each row and a stem into each tile. Results older than
 * a moment fold into the lead's count, so the board spends its room on work under way.
 *
 * Geometry is in board units. The board renders at one scale from a short ladder, so growth never
 * shrinks everything a little, and the scale chooses how much each tile says.
 */

export const FLEET = {
  tileW: 164,
  tileH: 50,
  colGap: 8,
  railGap: 16,
  pad: 14,
  soloH: 58,
  cell: 15,
  cellGap: 4,
  phaseGap: 7,
  gapX: 30,
  gapY: 16,
  /** The label above a formation keeps its size in pixels at every scale. */
  labelPx: 22,
} as const;

/** Formation columns: a formation is four tiles wide, or eight when it spans two board columns. */
export type FleetSpan = 1 | 2;
const colsOf = (span: FleetSpan) => (span === 2 ? 8 : 4);
const innerWidth = (span: FleetSpan) =>
  colsOf(span) * FLEET.tileW + (colsOf(span) - 1) * FLEET.colGap;
export const fleetFormationWidth = (span: FleetSpan) => innerWidth(span) + 2 * FLEET.pad;
const LEAD_W = 2 * FLEET.tileW + FLEET.colGap;
const LEAD_H = 2 * FLEET.tileH + FLEET.railGap;
const TRUNK_X = FLEET.pad + FLEET.tileW + FLEET.colGap / 2;
/**
 * A formation with more tiles than this spans two board columns where the board has room, and
 * returns to one at half as many, so a formation near the line never flips between widths.
 */
const SPAN_TILES = 14;

/** The scales the board snaps to, largest first. */
export const FLEET_SCALES = [1, 0.85, 0.7, 0.56, 0.45, 0.36, 0.29, 0.23, 0.18, 0.14] as const;

/** How much a tile says at a scale: everything, its name, its avatar, or only its state. */
export type FleetTier = "card" | "chip" | "glyph" | "pip";

export function fleetTileTier(scale: number): FleetTier {
  const width = FLEET.tileW * scale;
  return width >= 134 ? "card" : width >= 84 ? "chip" : width >= 34 ? "glyph" : "pip";
}

export function fleetLeadTier(scale: number): FleetTier {
  const height = LEAD_H * scale;
  return height >= 96 ? "card" : height >= 64 ? "chip" : height >= 26 ? "glyph" : "pip";
}

export interface FleetRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

// ---------------------------------------------------------------------------------- units

/** How a unit's work stands, as its tile shows it. */
export type FleetUnitState = "running" | "waiting" | "completed" | "failed" | "stopped";

export interface FleetUnit {
  readonly key: string;
  readonly row: SubagentOverviewRow;
  readonly state: FleetUnitState;
  /** The subagents this one delegated to, in delegation order. */
  readonly children: readonly FleetUnit[];
}

export const isFleetUnitLive = (state: FleetUnitState) =>
  state === "running" || state === "waiting";

/** Whether a workflow run still has agents at work or waiting to start. */
export const isFleetWorkflowBusy = (unit: FleetUnit) =>
  unit.row.workflow?.phases.some((phase) => phase.agents.running > 0 || phase.agents.queued > 0) ??
  false;

/** Whether a unit's work is under way, counting a workflow run by its agents. */
export const isFleetUnitWorking = (unit: FleetUnit) =>
  isFleetUnitLive(unit.state) || isFleetWorkflowBusy(unit);

function unitState(row: SubagentOverviewRow): FleetUnitState {
  if (row.status === "waiting") return "waiting";
  if (row.status === "active") return "running";
  if (row.status === "unknown") return "stopped";
  const outcome = row.outcome ?? "completed";
  return outcome === "failed"
    ? "failed"
    : outcome === "stopped" || outcome === "cancelled"
      ? "stopped"
      : "completed";
}

const delegationOrder = (left: SubagentOverviewRow, right: SubagentOverviewRow) =>
  (left.delegatedAtMs ?? left.startedAtMs ?? 0) - (right.delegatedAtMs ?? right.startedAtMs ?? 0) ||
  left.threadId.localeCompare(right.threadId);

/**
 * A chat's subagents as a tree in delegation order. A subagent whose delegator the board did not
 * receive hangs from the lead, so a bounded page never hides work.
 */
export function fleetUnits(
  rootThreadId: string,
  overview: AgentSubagentOverview | null,
): readonly FleetUnit[] {
  if (!overview) return [];
  const rows = projectAgentRuntimeSubagentOverview(rootThreadId, overview).rows ?? [];
  const known = new Set(rows.map((row) => row.threadId));
  const byParent = new Map<string, SubagentOverviewRow[]>();
  for (const row of rows) {
    const parent = row.parentThreadId && known.has(row.parentThreadId) ? row.parentThreadId : "";
    byParent.set(parent, [...(byParent.get(parent) ?? []), row]);
  }
  const build = (parent: string, seen: ReadonlySet<string>): FleetUnit[] =>
    (byParent.get(parent) ?? [])
      .filter((row) => !seen.has(row.threadId))
      .toSorted(delegationOrder)
      .map((row) => ({
        key: row.threadId,
        row,
        state: unitState(row),
        children: build(row.threadId, new Set([...seen, row.threadId])),
      }));
  return build("", new Set());
}

export function* walkFleetUnits(units: readonly FleetUnit[]): Generator<FleetUnit> {
  for (const unit of units) {
    yield unit;
    yield* walkFleetUnits(unit.children);
  }
}

// ---------------------------------------------------------------------------------- returns

/**
 * How long a subagent keeps its tile once its work ends: long enough to see its result come home,
 * then the tile folds into the lead's count. The chat itself keeps the full list.
 */
export const FLEET_RETURN_HOLD_MS = 90_000;
/** A failure keeps its tile longer: it is the result most worth a look. */
export const FLEET_FAILURE_HOLD_MS = 10 * 60_000;
/** A tile fades over its last moment before it folds. */
export const FLEET_FOLD_FADE_MS = 700;

function foldsAtMs(unit: FleetUnit): number {
  const ended = unit.row.completedAtMs ?? unit.row.lastActivityAtMs ?? 0;
  return ended + (unit.state === "failed" ? FLEET_FAILURE_HOLD_MS : FLEET_RETURN_HOLD_MS);
}

export interface FleetShownUnits {
  readonly units: readonly FleetUnit[];
  /** Tiles in their last moment before they fold. */
  readonly fading: ReadonlySet<string>;
  /** When what the formation shows next changes with the clock alone. */
  readonly nextChangeMs: number | null;
}

/**
 * A stretch in which the board held its results: the pointer resting on it holds every unit, the
 * selection holds its own. A result that came due within it stays until the hold lets go, then
 * fades out; one that had already folded stays folded.
 */
export interface FleetFoldHold {
  /** The unit it holds, or every unit. */
  readonly key: string | null;
  readonly fromMs: number;
  /** When it let go, or null while it holds. */
  readonly toMs: number | null;
}

export interface FleetFoldView {
  readonly atMs: number;
  readonly holds: readonly FleetFoldHold[];
}

function heldFoldsAtMs(unit: FleetUnit, holds: readonly FleetFoldHold[]): number {
  const due = foldsAtMs(unit);
  let foldsAt = due;
  for (const hold of holds) {
    if ((hold.key !== null && hold.key !== unit.key) || due <= hold.fromMs) continue;
    if (hold.toMs === null) return Infinity;
    if (due <= hold.toMs) foldsAt = Math.max(foldsAt, hold.toMs + FLEET_FOLD_FADE_MS);
  }
  return foldsAt;
}

/**
 * What a formation draws at `atMs`: work under way, and work that ended a moment ago, so its
 * return is seen. A unit also stays while anything beneath it does, and while a hold keeps it.
 */
export function shownFleetUnits(units: readonly FleetUnit[], view: FleetFoldView): FleetShownUnits {
  const fading = new Set<string>();
  let next = Infinity;
  const prune = (list: readonly FleetUnit[]): readonly FleetUnit[] => {
    let changed = false;
    const kept = list.flatMap((unit) => {
      const children = prune(unit.children);
      const same = children === unit.children;
      const keep = () => (same ? unit : { ...unit, children });
      if (!same) changed = true;
      if (isFleetUnitWorking(unit)) return [keep()];
      const foldsAt = heldFoldsAtMs(unit, view.holds);
      if (foldsAt > view.atMs) {
        const fadesAt = foldsAt - FLEET_FOLD_FADE_MS;
        if (foldsAt !== Infinity) next = Math.min(next, view.atMs < fadesAt ? fadesAt : foldsAt);
        if (view.atMs >= fadesAt && children.length === 0) fading.add(unit.key);
        return [keep()];
      }
      if (children.length > 0) return [keep()];
      changed = true;
      return [];
    });
    return changed ? kept : list;
  };
  const shown = prune(units);
  return { units: shown, fading, nextChangeMs: next === Infinity ? null : next };
}

// ---------------------------------------------------------------------------------- workflow cells

/** One agent of a workflow run; a workflow's agents are counted, not named. */
export type FleetCellState = "queued" | "running" | "completed" | "failed" | "stopped";

export interface FleetCell {
  readonly x: number;
  readonly y: number;
  readonly state: FleetCellState;
}

const CELL_ORDER: readonly FleetCellState[] = [
  "completed",
  "failed",
  "stopped",
  "running",
  "queued",
];
/** A squad row shows at most this many rows of cells; the rest are counted on its tile. */
const MAX_CELL_ROWS = 4;

/**
 * A squad's cells in reading order. A workflow's agents group by phase, finished ones first
 * within each phase, so the row fills from the left as the run progresses.
 */
function squadCells(unit: FleetUnit): readonly (readonly FleetCellState[])[] {
  return (unit.row.workflow?.phases ?? [])
    .map((phase) =>
      CELL_ORDER.flatMap((state) => Array<FleetCellState>(phase.agents[state]).fill(state)),
    )
    .filter((group) => group.length > 0);
}

// ---------------------------------------------------------------------------------- formation layout

export type FleetTile =
  | {
      readonly kind: "unit";
      readonly unit: FleetUnit;
      readonly row: number;
      readonly rect: FleetRect;
    }
  | {
      readonly kind: "more";
      readonly count: number;
      readonly row: number;
      readonly rect: FleetRect;
    };

export interface FleetSquad {
  readonly unit: FleetUnit;
  /** The panel the cells sit on, to the right of the squad's own tile. */
  readonly panel: FleetRect;
  readonly cells: readonly FleetCell[];
  /** Cells beyond the rows a squad shows. */
  readonly overflow: number;
  /** The short line from the squad's tile to its panel. */
  readonly link: FleetSegment;
}

export interface FleetSegment {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

export interface FleetStem {
  readonly key: string;
  readonly x: number;
  readonly rail: number;
  readonly tile: number;
  readonly row: number;
  readonly state: FleetUnitState;
}

export interface FleetFormationLayout {
  /** Drawn on the scaled board, or as a card measured in pixels. */
  readonly kind: "board" | "card";
  readonly span: FleetSpan;
  /** No subagent is shown: the lead alone. */
  readonly solo: boolean;
  /** The lead is a card of rows, or a single row. */
  readonly leadStyle: "card" | "row";
  /** The label rides above the formation; otherwise the lead's row names the Project. */
  readonly label: boolean;
  /** How much the lead and the tiles say. A card fixes it; on the board the scale decides. */
  readonly tiers: { readonly lead: FleetTier; readonly tile: FleetTier } | null;
  /** A workflow cell's size. */
  readonly cell: number;
  /** Where the trunk runs that carries results home to the lead. */
  readonly trunkX: number;
  readonly w: number;
  readonly h: number;
  readonly lead: FleetRect;
  readonly tiles: readonly FleetTile[];
  readonly squads: readonly FleetSquad[];
  readonly stems: readonly FleetStem[];
  /** The whole comb, drawn faintly. */
  readonly bus: readonly FleetSegment[];
  /** The parts of the comb that lead to live work. */
  readonly live: readonly FleetSegment[];
}

/** A workflow takes a row of cells; any other subagent keeps its tile, whatever it delegates. */
const isSquad = (unit: FleetUnit) => unit.row.workflow !== undefined;

interface LayoutRow {
  readonly kind: "tiles" | "squad";
  readonly cells: (FleetUnit | "more" | null)[];
  readonly squad: FleetUnit | null;
  readonly from: number;
  readonly h: number;
}

const cellsX = FLEET.pad + FLEET.tileW + FLEET.colGap + 6;
const cellsWidth = (span: FleetSpan) => innerWidth(span) - FLEET.tileW - FLEET.colGap - 12;
interface CellGeometry {
  readonly cell: number;
  readonly gap: number;
  readonly phaseGap: number;
  readonly rows: number;
  readonly minHeight: number;
}
const BOARD_CELLS: CellGeometry = {
  cell: FLEET.cell,
  gap: FLEET.cellGap,
  phaseGap: FLEET.phaseGap,
  rows: MAX_CELL_ROWS,
  minHeight: FLEET.tileH,
};
interface SquadPlan {
  readonly height: number;
  readonly cells: readonly {
    readonly dx: number;
    readonly line: number;
    readonly state: FleetCellState;
  }[];
  readonly lines: number;
  readonly overflow: number;
}

/** Where a squad's cells fall: phases flow left to right with a gap between them, wrapping by row. */
function planSquad(unit: FleetUnit, width: number, geometry: CellGeometry): SquadPlan {
  const pitch = geometry.cell + geometry.gap;
  const cells: { dx: number; line: number; state: FleetCellState }[] = [];
  let line = 0;
  let x = 0;
  let overflow = 0;
  squadCells(unit).forEach((group, groupIndex) => {
    if (groupIndex > 0 && x > 0) x += geometry.phaseGap;
    for (const state of group) {
      if (x + geometry.cell > width + 0.5) {
        line++;
        x = 0;
      }
      if (line >= geometry.rows) overflow++;
      else cells.push({ dx: x, line, state });
      x += pitch;
    }
  });
  const lines = Math.min(line + 1, geometry.rows);
  return {
    height: Math.max(geometry.minHeight, lines * pitch - geometry.gap + 8),
    cells,
    lines,
    overflow,
  };
}

const BOARD_LAYOUT = {
  kind: "board",
  label: true,
  tiers: null,
  cell: FLEET.cell,
  trunkX: TRUNK_X,
} as const;

/**
 * Where everything in one formation sits. The lead fills the top-left two-by-two; tiles fill the
 * free slots in delegation order, a new one never moving an earlier one; a squad takes a row of
 * its own beneath. `hidden` live subagents the board did not receive end the grid as one tile.
 */
export function layoutFleetFormation(
  units: readonly FleetUnit[],
  hidden: number,
  span: FleetSpan,
): FleetFormationLayout {
  const P = FLEET.pad;
  const cols = colsOf(span);
  if (units.length === 0 && hidden === 0) {
    const h = FLEET.soloH + 2 * P;
    return {
      ...BOARD_LAYOUT,
      span,
      solo: true,
      leadStyle: "row",
      w: fleetFormationWidth(span),
      h,
      lead: { x: P, y: P, w: innerWidth(span), h: FLEET.soloH },
      tiles: [],
      squads: [],
      stems: [],
      bus: [],
      live: [],
    };
  }
  const tileRow = (index: number): LayoutRow => ({
    kind: "tiles",
    cells: Array(cols).fill(null),
    squad: null,
    from: index < 2 ? 2 : 0,
    h: FLEET.tileH,
  });
  const rows: LayoutRow[] = [tileRow(0), tileRow(1)];
  const placeTile = (item: FleetUnit | "more") => {
    for (const row of rows) {
      if (row.kind !== "tiles") continue;
      for (let column = row.from; column < cols; column++)
        if (row.cells[column] === null) {
          row.cells[column] = item;
          return;
        }
    }
    const row = tileRow(rows.length);
    row.cells[0] = item;
    rows.push(row);
  };
  for (const unit of units) {
    if (isSquad(unit))
      rows.push({
        kind: "squad",
        cells: [],
        squad: unit,
        from: 0,
        h: planSquad(unit, cellsWidth(span), BOARD_CELLS).height,
      });
    else placeTile(unit);
  }
  if (hidden > 0) placeTile("more");

  const colX = (column: number) => P + column * (FLEET.tileW + FLEET.colGap);
  const leadBottom = P + LEAD_H;
  const leadRight = P + LEAD_W;
  const tiles: FleetTile[] = [];
  const squads: FleetSquad[] = [];
  const stems: FleetStem[] = [];
  const bus: FleetSegment[] = [];
  const live: FleetSegment[] = [];
  let y = P;
  let bottom = leadBottom + P;
  let trunkEnd: number | null = null;
  let liveTrunkEnd: number | null = null;
  rows.forEach((row, index) => {
    const top = y;
    const rail = top + row.h + FLEET.railGap / 2;
    y += row.h + FLEET.railGap;
    const placed: { tile: FleetTile; unit: FleetUnit | null }[] = [];
    if (row.kind === "tiles")
      row.cells.forEach((item, column) => {
        if (item === null) return;
        const rect = { x: colX(column), y: top, w: FLEET.tileW, h: FLEET.tileH };
        placed.push(
          item === "more"
            ? { tile: { kind: "more", count: hidden, row: index, rect }, unit: null }
            : { tile: { kind: "unit", unit: item, row: index, rect }, unit: item },
        );
      });
    else if (row.squad) {
      const unit = row.squad;
      const rect = {
        x: colX(0),
        y: top + (row.h - FLEET.tileH) / 2,
        w: FLEET.tileW,
        h: FLEET.tileH,
      };
      placed.push({ tile: { kind: "unit", unit, row: index, rect }, unit });
      const plan = planSquad(unit, cellsWidth(span), BOARD_CELLS);
      const pitch = FLEET.cell + FLEET.cellGap;
      const cellsTop = top + (row.h - (plan.lines * pitch - FLEET.cellGap)) / 2;
      const cells = plan.cells.map((cell) => ({
        x: cellsX + cell.dx,
        y: cellsTop + cell.line * pitch,
        state: cell.state,
      }));
      const used = cells.reduce((right, cell) => Math.max(right, cell.x + FLEET.cell), cellsX);
      squads.push({
        unit,
        panel: { x: cellsX - 6, y: top, w: used - cellsX + 12, h: row.h },
        cells,
        overflow: plan.overflow,
        link: {
          x1: rect.x + rect.w,
          y1: rect.y + FLEET.tileH / 2,
          x2: cellsX - 6,
          y2: rect.y + FLEET.tileH / 2,
        },
      });
    }
    if (placed.length === 0) return;
    bottom = Math.max(bottom, rail + 10);
    for (const { tile, unit } of placed) {
      tiles.push(tile);
      const x = tile.rect.x + tile.rect.w / 2;
      stems.push({
        key: unit?.key ?? "more",
        x,
        rail,
        tile: tile.rect.y + tile.rect.h,
        row: index,
        state: unit ? fleetTileState(unit) : "running",
      });
    }
    const rowStems = stems.filter((stem) => stem.row === index);
    const liveXs = rowStems.filter((stem) => isFleetUnitLive(stem.state)).map((stem) => stem.x);
    if (index === 0) {
      const far = Math.max(...rowStems.map((stem) => stem.x));
      bus.push({ x1: leadRight, y1: rail, x2: far, y2: rail });
      if (liveXs.length) live.push({ x1: leadRight, y1: rail, x2: Math.max(...liveXs), y2: rail });
      return;
    }
    // Rails flow outward from the trunk, so a pulse always travels away from the lead.
    for (const side of [1, -1] as const) {
      const xs = rowStems.map((stem) => stem.x).filter((x) => Math.sign(x - TRUNK_X) === side);
      if (xs.length === 0) continue;
      const end = side > 0 ? Math.max(...xs) : Math.min(...xs);
      bus.push({ x1: TRUNK_X, y1: rail, x2: end, y2: rail });
      const lives = liveXs.filter((x) => Math.sign(x - TRUNK_X) === side);
      if (lives.length)
        live.push({
          x1: TRUNK_X,
          y1: rail,
          x2: side > 0 ? Math.max(...lives) : Math.min(...lives),
          y2: rail,
        });
    }
    trunkEnd = rail;
    if (liveXs.length) liveTrunkEnd = rail;
  });
  if (trunkEnd !== null) bus.unshift({ x1: TRUNK_X, y1: leadBottom, x2: TRUNK_X, y2: trunkEnd });
  if (liveTrunkEnd !== null)
    live.unshift({ x1: TRUNK_X, y1: leadBottom, x2: TRUNK_X, y2: liveTrunkEnd });
  return {
    ...BOARD_LAYOUT,
    span,
    solo: false,
    leadStyle: "card",
    w: fleetFormationWidth(span),
    h: bottom,
    lead: { x: P, y: P, w: LEAD_W, h: LEAD_H },
    tiles,
    squads,
    stems,
    bus,
    live,
  };
}

/** How a unit's tile shows its work: a workflow run is at work while any of its agents is. */
export function fleetTileState(unit: FleetUnit): FleetUnitState {
  return isFleetWorkflowBusy(unit) && !isFleetUnitLive(unit.state) ? "running" : unit.state;
}

/** The way a result travels home: down its stem, along the rail, up the trunk, into the lead. */
export function fleetHomeRoute(
  layout: FleetFormationLayout,
  key: string,
): readonly (readonly [number, number])[] | null {
  const stem = layout.stems.find((candidate) => candidate.key === key);
  if (!stem) return null;
  const route: [number, number][] = [
    [stem.x, stem.tile],
    [stem.x, stem.rail],
  ];
  // On the board the first row hangs beside the lead, so its rail runs straight into it.
  if (layout.kind === "board" && stem.row === 0)
    route.push([layout.lead.x + layout.lead.w, stem.rail]);
  else route.push([layout.trunkX, stem.rail], [layout.trunkX, layout.lead.y + layout.lead.h]);
  return route;
}

// ---------------------------------------------------------------------------------- cards

/**
 * Where the board runs out of room for legible formations, each formation becomes a card measured
 * in pixels: its lead as a row, or a short card at the roomiest density, and its subagents as
 * chips beneath on the same trunk and rails. At the tightest density a chat is one row, its
 * subagents small marks at the row's end.
 */
export type FleetCardDensity = "roomy" | "snug" | "line";

export const FLEET_CARD = {
  pad: { roomy: 8, snug: 4, line: 4 },
  lead: { roomy: 80, snug: 30, line: 28 },
  chipH: 24,
  chipMinW: 120,
  gap: 6,
  railGap: 8,
  indent: 18,
  pip: 8,
  pipGap: 3,
  pips: 10,
  /** The space between cards in a column; a roomy card also carries its label above. */
  gapY: { roomy: 14, snug: 6, line: 4 },
  gapX: 16,
  /** A column is never narrower than this, so a card's title and chips stay legible. */
  minColumn: { roomy: 340, snug: 280, line: 230 },
  maxColumn: 560,
} as const;

const CARD_CELLS: CellGeometry = {
  cell: 10,
  gap: 3,
  phaseGap: 6,
  rows: 2,
  minHeight: FLEET_CARD.chipH,
};

/** How much a card's lead and chips say at a density. */
export const fleetCardTiers = (density: FleetCardDensity) =>
  ({
    lead: density === "roomy" ? "card" : "chip",
    tile: density === "line" ? "pip" : "chip",
  }) as const satisfies { lead: FleetTier; tile: FleetTier };

/** One formation as a card `width` pixels wide. */
export function layoutFleetCard(
  units: readonly FleetUnit[],
  hidden: number,
  density: FleetCardDensity,
  width: number,
): FleetFormationLayout {
  const C = FLEET_CARD;
  const P = C.pad[density];
  const base = {
    kind: "card",
    span: 1,
    label: density === "roomy",
    leadStyle: density === "roomy" ? "card" : "row",
    tiers: fleetCardTiers(density),
    cell: CARD_CELLS.cell,
    trunkX: P + C.indent / 2,
    w: width,
    squads: [],
  } as const;
  const solo = units.length === 0 && hidden === 0;
  if (density === "line") {
    // Every subagent is a mark at the row's end; more than fit, and live work the board did not
    // receive, are counted.
    const overflow = units.length + (hidden > 0 ? 1 : 0) > C.pips;
    const shown = Math.min(units.length, overflow ? C.pips - 1 : C.pips);
    const more = units.length - shown + hidden;
    const pitch = C.pip + C.pipGap;
    const zone = solo ? 0 : shown * pitch + (more > 0 ? 22 : 0) + 6;
    const leadH = C.lead.line;
    const lead = { x: P, y: P, w: width - 2 * P - zone, h: leadH };
    const top = P + (leadH - C.pip) / 2;
    const tiles: FleetTile[] = units.slice(0, shown).map((unit, index) => ({
      kind: "unit",
      unit,
      row: 0,
      rect: { x: lead.x + lead.w + 6 + index * pitch, y: top, w: C.pip, h: C.pip },
    }));
    if (more > 0)
      tiles.push({
        kind: "more",
        count: more,
        row: 0,
        rect: { x: lead.x + lead.w + 6 + shown * pitch, y: P + (leadH - 16) / 2, w: 20, h: 16 },
      });
    return { ...base, solo, h: leadH + 2 * P, lead, tiles, stems: [], bus: [], live: [] };
  }

  const leadH = C.lead[density];
  const lead = { x: P, y: P, w: width - 2 * P, h: leadH };
  if (solo)
    return { ...base, solo, h: leadH + 2 * P, lead, tiles: [], stems: [], bus: [], live: [] };
  const left = P + C.indent;
  const room = width - left - P;
  const perRow = Math.max(1, Math.floor((room + C.gap) / (C.chipMinW + C.gap)));
  const chipW = (room - (perRow - 1) * C.gap) / perRow;
  const tiles: FleetTile[] = [];
  const squads: FleetSquad[] = [];
  const stems: FleetStem[] = [];
  const bus: FleetSegment[] = [];
  const live: FleetSegment[] = [];
  let y = P + leadH + C.railGap / 2;
  let row = 0;
  let lastRail: number | null = null;
  let lastLiveRail: number | null = null;
  const endRow = (rowStems: readonly FleetStem[], rail: number) => {
    stems.push(...rowStems);
    const xs = rowStems.map((stem) => stem.x);
    bus.push({ x1: base.trunkX, y1: rail, x2: Math.max(...xs), y2: rail });
    const liveXs = rowStems.filter((stem) => isFleetUnitLive(stem.state)).map((stem) => stem.x);
    if (liveXs.length) {
      live.push({ x1: base.trunkX, y1: rail, x2: Math.max(...liveXs), y2: rail });
      lastLiveRail = rail;
    }
    lastRail = rail;
    row++;
  };
  // Chips fill rows in delegation order; a workflow takes a row of its own with its cells.
  const grid: (FleetUnit | "more")[] = [
    ...units.filter((unit) => !isSquad(unit)),
    ...(hidden > 0 ? (["more"] as const) : []),
  ];
  for (let start = 0; start < grid.length; start += perRow) {
    const rowStems: FleetStem[] = [];
    grid.slice(start, start + perRow).forEach((item, column) => {
      const rect = { x: left + column * (chipW + C.gap), y, w: chipW, h: C.chipH };
      tiles.push(
        item === "more"
          ? { kind: "more", count: hidden, row, rect }
          : { kind: "unit", unit: item, row, rect },
      );
      rowStems.push({
        key: item === "more" ? "more" : item.key,
        x: rect.x + 12,
        rail: y + C.chipH + C.railGap / 2,
        tile: y + C.chipH,
        row,
        state: item === "more" ? "running" : fleetTileState(item),
      });
    });
    endRow(rowStems, y + C.chipH + C.railGap / 2);
    y += C.chipH + C.railGap;
  }
  for (const unit of units.filter(isSquad)) {
    const tileW = Math.min(chipW, 180);
    const panelX = left + tileW + C.gap;
    const plan = planSquad(unit, width - P - panelX - 12, CARD_CELLS);
    const rowH = plan.height;
    const rect = { x: left, y: y + (rowH - C.chipH) / 2, w: tileW, h: C.chipH };
    tiles.push({ kind: "unit", unit, row, rect });
    const pitch = CARD_CELLS.cell + CARD_CELLS.gap;
    const cellsTop = y + (rowH - (plan.lines * pitch - CARD_CELLS.gap)) / 2;
    const cells = plan.cells.map((cell) => ({
      x: panelX + 6 + cell.dx,
      y: cellsTop + cell.line * pitch,
      state: cell.state,
    }));
    const used = cells.reduce(
      (right, cell) => Math.max(right, cell.x + CARD_CELLS.cell),
      panelX + 6,
    );
    const linkY = rect.y + C.chipH / 2;
    squads.push({
      unit,
      panel: { x: panelX, y, w: used - panelX + 6, h: rowH },
      cells,
      overflow: plan.overflow,
      link: { x1: rect.x + rect.w, y1: linkY, x2: panelX, y2: linkY },
    });
    const rail = y + rowH + C.railGap / 2;
    endRow(
      [
        {
          key: unit.key,
          x: rect.x + 12,
          rail,
          tile: rect.y + C.chipH,
          row,
          state: fleetTileState(unit),
        },
      ],
      rail,
    );
    y += rowH + C.railGap;
  }
  const leadBottom = P + leadH;
  if (lastRail !== null)
    bus.unshift({ x1: base.trunkX, y1: leadBottom, x2: base.trunkX, y2: lastRail });
  if (lastLiveRail !== null)
    live.unshift({ x1: base.trunkX, y1: leadBottom, x2: base.trunkX, y2: lastLiveRail });
  return { ...base, solo, h: (lastRail ?? leadBottom) + P, lead, tiles, squads, stems, bus, live };
}

/** How many tiles a formation lays out in its grid, which decides how wide it may be. */
export const fleetGridTiles = (units: readonly FleetUnit[], hidden: number) =>
  units.filter((unit) => !isSquad(unit)).length + (hidden > 0 ? 1 : 0);

function spanFor(tiles: number, previous: FleetSpan | null, columns: number): FleetSpan {
  if (columns < 3) return 1;
  return tiles > (previous === 2 ? SPAN_TILES / 2 : SPAN_TILES) ? 2 : 1;
}

// ---------------------------------------------------------------------------------- board packing

export interface FleetPackItem {
  readonly id: string;
  /** Formation heights in board units, for each span it may take. */
  readonly height: Readonly<Record<FleetSpan, number>>;
  /** Tiles in the formation's grid. */
  readonly tiles: number;
  /** The formation's height as a card of a density and width, in pixels. */
  readonly card: (density: FleetCardDensity, width: number) => number;
}

export interface FleetPackMemory {
  readonly columns: number;
  /** Each formation's board column, kept for its whole life, and its span. */
  readonly assign: ReadonlyMap<string, { readonly column: number; readonly span: FleetSpan }>;
}

export interface FleetPack extends FleetPackMemory {
  readonly scale: number;
  readonly positions: ReadonlyMap<
    string,
    { readonly x: number; readonly y: number; readonly span: FleetSpan }
  >;
  /** Pixel size of the packed board at its scale. */
  readonly width: number;
  readonly height: number;
}

/**
 * Packs formations into board columns in the order their work started. A formation keeps the
 * column it first took; a new one takes the shortest. Only a change in the column count deals
 * every formation again.
 */
export function packFleet(
  items: readonly FleetPackItem[],
  scale: number,
  availableWidth: number,
  memory: FleetPackMemory | null,
): FleetPack {
  const colW = fleetFormationWidth(1) * scale;
  const gapX = FLEET.gapX * scale;
  const gapY = FLEET.gapY * scale + FLEET.labelPx;
  const columns = Math.max(1, Math.floor((availableWidth + gapX) / (colW + gapX)));
  const kept = memory && memory.columns === columns ? memory.assign : new Map<string, never>();
  const heights = Array<number>(columns).fill(0);
  const assign = new Map<string, { column: number; span: FleetSpan }>();
  const positions = new Map<string, { x: number; y: number; span: FleetSpan }>();
  for (const item of items) {
    const previous = kept.get(item.id);
    let span = spanFor(item.tiles, previous?.span ?? null, columns);
    // A formation widens only where it stands, so it never changes column to do so.
    if (previous && previous.column + span > columns) span = previous.span;
    let column: number;
    if (previous && previous.column + span <= columns) column = previous.column;
    else {
      column = 0;
      let best = Infinity;
      for (let candidate = 0; candidate + span <= columns; candidate++) {
        const top = Math.max(...heights.slice(candidate, candidate + span));
        if (top < best - 0.01) {
          best = top;
          column = candidate;
        }
      }
    }
    const top = Math.max(...heights.slice(column, column + span));
    assign.set(item.id, { column, span });
    positions.set(item.id, { x: column * (colW + gapX), y: top + FLEET.labelPx, span });
    for (let index = column; index < column + span; index++)
      heights[index] = top + item.height[span] * scale + gapY;
  }
  const usedColumns = Math.min(
    columns,
    Math.max(0, ...[...assign.values()].map(({ column, span }) => column + span)),
  );
  return {
    scale,
    columns,
    assign,
    positions,
    width: usedColumns * colW + Math.max(0, usedColumns - 1) * gapX,
    height: Math.max(0, ...heights) - (items.length ? FLEET.gapY * scale : 0),
  };
}

export interface FleetCardPack extends FleetPackMemory {
  readonly density: FleetCardDensity;
  readonly columnWidth: number;
  readonly positions: ReadonlyMap<string, { readonly x: number; readonly y: number }>;
  readonly width: number;
  readonly height: number;
}

/**
 * Packs cards into the fewest columns that fit the tab, so each is as wide as it may be, in the
 * order their work started. Like the board, a card keeps its column while the column count holds.
 */
export function packFleetCards(
  items: readonly FleetPackItem[],
  density: FleetCardDensity,
  size: { readonly width: number; readonly height: number },
  memory: FleetPackMemory | null,
): FleetCardPack {
  const most = Math.max(
    1,
    Math.floor((size.width + FLEET_CARD.gapX) / (FLEET_CARD.minColumn[density] + FLEET_CARD.gapX)),
  );
  let pack = packCardColumns(items, density, size.width, 1, memory);
  for (let columns = 2; columns <= most && pack.height > size.height; columns++)
    pack = packCardColumns(items, density, size.width, columns, memory);
  return pack;
}

function packCardColumns(
  items: readonly FleetPackItem[],
  density: FleetCardDensity,
  availableWidth: number,
  columns: number,
  memory: FleetPackMemory | null,
): FleetCardPack {
  const C = FLEET_CARD;
  const columnWidth = Math.min(C.maxColumn, (availableWidth - (columns - 1) * C.gapX) / columns);
  const label = density === "roomy" ? FLEET.labelPx : 0;
  const kept = memory && memory.columns === columns ? memory.assign : new Map<string, never>();
  const heights = Array<number>(columns).fill(0);
  const assign = new Map<string, { column: number; span: FleetSpan }>();
  const positions = new Map<string, { x: number; y: number }>();
  for (const item of items) {
    const previous = kept.get(item.id);
    let column = previous && previous.column < columns ? previous.column : 0;
    if (!previous)
      heights.forEach((height, candidate) => {
        if (height < heights[column]! - 0.01) column = candidate;
      });
    const top = heights[column]!;
    assign.set(item.id, { column, span: 1 });
    positions.set(item.id, { x: column * (columnWidth + C.gapX), y: top + label });
    heights[column] = top + label + item.card(density, columnWidth) + C.gapY[density];
  }
  const used = Math.min(
    columns,
    Math.max(0, ...[...assign.values()].map(({ column }) => column + 1)),
  );
  return {
    density,
    columns,
    columnWidth,
    assign,
    positions,
    width: used * columnWidth + Math.max(0, used - 1) * C.gapX,
    height: Math.max(0, ...heights) - (items.length ? C.gapY[density] : 0),
  };
}

/** One step down the ladder the board takes as its fleet outgrows the tab. */
export type FleetStep =
  | { readonly kind: "board"; readonly scale: number }
  | { readonly kind: "cards"; readonly density: FleetCardDensity };

const boardSteps = (legible: boolean) =>
  FLEET_SCALES.filter(
    (scale) => (fleetTileTier(scale) !== "glyph" && fleetTileTier(scale) !== "pip") === legible,
  ).map((scale): FleetStep => ({ kind: "board", scale }));

/**
 * The board draws formations to scale while its tiles can still name their subagents. Past that,
 * cards measured in pixels say more in the same room; only a fleet too big even for one-row cards
 * shrinks the board further.
 */
export const FLEET_STEPS: readonly FleetStep[] = [
  ...boardSteps(true),
  { kind: "cards", density: "roomy" },
  { kind: "cards", density: "snug" },
  { kind: "cards", density: "line" },
  ...boardSteps(false),
];

export interface FleetFitMemory {
  /** The area this fit was made for; a new area fits again at once. */
  readonly width: number;
  readonly height: number;
  /** The step of FLEET_STEPS the board stands on. */
  readonly index: number;
  /** The board's top offset within its slack, chosen when its step changes and then held. */
  readonly offsetY: number;
  /** When a roomier step first fitted with room to spare, while the board waits to grow. */
  readonly growSince: number | null;
  readonly pack: FleetPackMemory | null;
  readonly cards: FleetPackMemory | null;
}

export interface FleetFit {
  readonly step: FleetStep;
  /** The board at its scale; while the fleet shows as cards, where a closer look finds formations. */
  readonly pack: FleetPack;
  readonly cards: FleetCardPack | null;
  readonly memory: FleetFitMemory;
  /** Where the chosen layout sits within the available area. */
  readonly offset: { readonly x: number; readonly y: number };
}

/** How long a roomier step must keep fitting before the board grows to it. */
export const FLEET_GROW_DELAY_MS = 1_400;

interface FleetStepFit {
  readonly fits: boolean;
  readonly width: number;
  readonly height: number;
  readonly pack: FleetPack | null;
  readonly cards: FleetCardPack | null;
}

/**
 * Chooses the board's step. It shrinks at once when the fleet stops fitting, so nothing is ever
 * cut off; it grows only when a roomier step fits with room to spare, has kept fitting for a
 * moment, and the pointer is off the board, so a growing fleet never flips between two steps and
 * nothing moves under a click.
 */
export function fitFleet(
  items: readonly FleetPackItem[],
  size: { readonly width: number; readonly height: number },
  memory: FleetFitMemory | null,
  input: { readonly nowMs: number; readonly pointerInside: boolean },
): FleetFit {
  const tried: FleetStepFit[] = [];
  const attempt = (index: number): FleetStepFit => {
    const known = tried[index];
    if (known) return known;
    const step = FLEET_STEPS[index]!;
    let result: FleetStepFit;
    if (step.kind === "board") {
      const pack = packFleet(items, step.scale, size.width, memory?.pack ?? null);
      result = {
        fits: pack.height <= size.height && fleetFormationWidth(1) * step.scale <= size.width,
        width: pack.width,
        height: pack.height,
        pack,
        cards: null,
      };
    } else {
      const cards = packFleetCards(items, step.density, size, memory?.cards ?? null);
      result = {
        fits: cards.height <= size.height && size.width >= FLEET_CARD.minColumn[step.density],
        width: cards.width,
        height: cards.height,
        pack: null,
        cards,
      };
    }
    tried[index] = result;
    return result;
  };
  let fit = FLEET_STEPS.length - 1;
  for (let index = 0; index < FLEET_STEPS.length; index++)
    if (attempt(index).fits) {
      fit = index;
      break;
    }
  let index = Math.min(memory?.index ?? fit, FLEET_STEPS.length - 1);
  let growSince = memory?.growSince ?? null;
  const resized = memory === null || memory.width !== size.width || memory.height !== size.height;
  if (resized || fit > index) {
    index = fit;
    growSince = null;
  } else if (fit < index) {
    const roomy = attempt(fit).height <= size.height * 0.92;
    if (!roomy || input.pointerInside) growSince = null;
    else if (growSince === null) growSince = input.nowMs;
    else if (input.nowMs - growSince >= FLEET_GROW_DELAY_MS) {
      index = fit;
      growSince = null;
    }
  } else growSince = null;
  const chosen = attempt(index);
  // While the fleet shows as cards, a closer look still needs the board: take its own fit.
  let pack = chosen.pack;
  for (let next = index + 1; !pack && next < FLEET_STEPS.length; next++) {
    if (FLEET_STEPS[next]!.kind !== "board") continue;
    const candidate = attempt(next);
    if (candidate.fits || next === FLEET_STEPS.length - 1) pack = candidate.pack;
  }
  // The fleet sits a little above centre, like a composed picture; the offset holds until the
  // step changes, so a formation growing never slides the whole board.
  const slack = Math.max(0, size.height - chosen.height);
  const offsetY =
    memory === null || resized || memory.index !== index
      ? slack * 0.38
      : Math.min(memory.offsetY, slack);
  return {
    step: FLEET_STEPS[index]!,
    pack: pack!,
    cards: chosen.cards,
    memory: {
      width: size.width,
      height: size.height,
      index,
      offsetY,
      growSince,
      pack: { columns: pack!.columns, assign: pack!.assign },
      cards: chosen.cards
        ? { columns: chosen.cards.columns, assign: chosen.cards.assign }
        : (memory?.cards ?? null),
    },
    offset: { x: Math.max(0, (size.width - chosen.width) / 2), y: offsetY },
  };
}

// ---------------------------------------------------------------------------------- fleet readout

export interface FleetCounts {
  readonly chats: number;
  readonly working: number;
  readonly waiting: number;
  readonly queued: number;
  readonly back: number;
  readonly total: number;
}

/** What the board's readout counts: work under way, chats that need their person, results back. */
export function fleetCounts(
  chats: readonly Pick<AgentsMapChat, "state" | "subagentCount">[],
  unitsByChat: readonly (readonly FleetUnit[])[],
): FleetCounts {
  let working = 0;
  let waiting = 0;
  let queued = 0;
  let back = 0;
  let total = 0;
  chats.forEach((chat, index) => {
    if (chat.state === "working" || chat.state === "background") working++;
    if (chat.state === "waiting") waiting++;
    if (chat.state === "queued") queued++;
    total += chat.subagentCount.total;
    back += Math.max(0, chat.subagentCount.total - chat.subagentCount.live);
    let loadedLive = 0;
    for (const unit of walkFleetUnits(unitsByChat[index] ?? [])) {
      if (isFleetUnitLive(unit.state)) loadedLive++;
      if (unit.state === "running") working++;
    }
    // Live work beyond the units the board received still counts as working.
    working += Math.max(0, chat.subagentCount.live - loadedLive);
  });
  return { chats: chats.length, working, waiting, queued, back, total };
}

// ---------------------------------------------------------------------------------- formations

export interface FleetFormation extends FleetShownUnits {
  readonly chat: AgentsMapChat;
  /** Every subagent the board received, as a tree; `units` holds the ones it draws. */
  readonly received: readonly FleetUnit[];
  /** Live subagents the chat holds beyond the ones the board received. */
  readonly hidden: number;
  readonly tiles: number;
  readonly layouts: Readonly<Record<FleetSpan, FleetFormationLayout>>;
  /** The formation as a card of a density and width. */
  readonly card: (density: FleetCardDensity, width: number) => FleetFormationLayout;
}

/** One chat as the board draws it at a moment, laid out for either width it may take. */
export function projectFleetFormation(chat: AgentsMapChat, view: FleetFoldView): FleetFormation {
  const received = fleetUnits(chat.rootThreadId, chat.subagents);
  const shown = shownFleetUnits(received, view);
  let loadedLive = 0;
  for (const unit of walkFleetUnits(received)) if (isFleetUnitLive(unit.state)) loadedLive++;
  const hidden = Math.max(0, chat.subagentCount.live - loadedLive);
  const narrow = layoutFleetFormation(shown.units, hidden, 1);
  const tiles = fleetGridTiles(shown.units, hidden);
  const cards = new Map<string, FleetFormationLayout>();
  return {
    ...shown,
    chat,
    received,
    hidden,
    tiles,
    layouts: {
      1: narrow,
      2: tiles > SPAN_TILES / 2 ? layoutFleetFormation(shown.units, hidden, 2) : narrow,
    },
    card: (density, width) => {
      const key = `${density}:${width}`;
      let layout = cards.get(key);
      if (!layout) {
        layout = layoutFleetCard(shown.units, hidden, density, width);
        cards.set(key, layout);
      }
      return layout;
    },
  };
}

export const fleetPackItem = (formation: FleetFormation): FleetPackItem => ({
  id: formation.chat.sessionId,
  height: { 1: formation.layouts[1].h, 2: formation.layouts[2].h },
  tiles: formation.tiles,
  card: (density, width) => formation.card(density, width).h,
});

function samePackMemory(a: FleetPackMemory | null, b: FleetPackMemory | null): boolean {
  if (!a || !b) return a === b;
  if (a.columns !== b.columns || a.assign.size !== b.assign.size) return false;
  for (const [id, entry] of a.assign) {
    const other = b.assign.get(id);
    if (!other || other.column !== entry.column || other.span !== entry.span) return false;
  }
  return true;
}

/** Whether two fits remember the same thing, so the board only stores a fit that changed. */
export function sameFleetFitMemory(left: FleetFitMemory | null, right: FleetFitMemory): boolean {
  if (!left || left.index !== right.index || left.growSince !== right.growSince) return false;
  if (left.width !== right.width || left.height !== right.height) return false;
  if (Math.abs(left.offsetY - right.offsetY) > 0.5) return false;
  return samePackMemory(left.pack, right.pack) && samePackMemory(left.cards, right.cards);
}
