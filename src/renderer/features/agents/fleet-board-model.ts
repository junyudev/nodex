import type { AgentSubagentOverview } from "@nodex/agent-runtime/contracts";
import type { AgentsMapChat } from "../../../shared/agents-map";
import type { SubagentOverviewRow } from "../local-conversation/agent-runtime-subagent-overview";
import { projectAgentRuntimeSubagentOverview } from "../local-conversation/agent-runtime-subagent-overview";

/*
 * Aerial view draws every live chat as a formation on one board that always fits its tab. A
 * formation is the chat's lead card with a grid of unit tiles beside and beneath it, one per
 * subagent; a workflow run takes a row of cells, one per agent. Delegation is a bus: a trunk from
 * the lead, a rail under each row and a stem into each tile.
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
/** A formation with more tiles than this spans two board columns where the board has room. */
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
  readonly linkY: number;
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
  readonly span: FleetSpan;
  readonly solo: boolean;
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
function planSquad(unit: FleetUnit, span: FleetSpan): SquadPlan {
  const width = cellsWidth(span);
  const pitch = FLEET.cell + FLEET.cellGap;
  const cells: { dx: number; line: number; state: FleetCellState }[] = [];
  let line = 0;
  let x = 0;
  let overflow = 0;
  squadCells(unit).forEach((group, groupIndex) => {
    if (groupIndex > 0 && x > 0) x += FLEET.phaseGap;
    for (const state of group) {
      if (x + FLEET.cell > width + 0.5) {
        line++;
        x = 0;
      }
      if (line >= MAX_CELL_ROWS) overflow++;
      else cells.push({ dx: x, line, state });
      x += pitch;
    }
  });
  const lines = Math.min(line + 1, MAX_CELL_ROWS);
  return {
    height: Math.max(FLEET.tileH, lines * pitch - FLEET.cellGap + 8),
    cells,
    lines,
    overflow,
  };
}

/**
 * Where everything in one formation sits. The lead fills the top-left two-by-two; tiles fill the
 * free slots in delegation order, a new one never moving an earlier one; a squad takes a row of
 * its own beneath. `hidden` subagents the board did not receive end the grid as one tile.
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
      span,
      solo: true,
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
        h: planSquad(unit, span).height,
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
      const plan = planSquad(unit, span);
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
        linkY: rect.y + FLEET.tileH / 2,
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
        state: unit ? squadAwareState(unit) : "completed",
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
    span,
    solo: false,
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

/** A workflow's tile is live while any of its agents is. */
function squadAwareState(unit: FleetUnit): FleetUnitState {
  const phases = unit.row.workflow?.phases;
  if (phases && phases.some((phase) => phase.agents.running > 0)) return "running";
  return unit.state;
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
  if (stem.row === 0) route.push([layout.lead.x + layout.lead.w, stem.rail]);
  else route.push([TRUNK_X, stem.rail], [TRUNK_X, layout.lead.y + layout.lead.h]);
  return route;
}

/** Whether a formation is big enough to span two board columns when the board has them. */
export function fleetWantsSpan(units: readonly FleetUnit[], hidden: number): boolean {
  return units.filter((unit) => !isSquad(unit)).length + (hidden > 0 ? 1 : 0) > SPAN_TILES;
}

// ---------------------------------------------------------------------------------- board packing

export interface FleetPackItem {
  readonly id: string;
  /** Formation heights in board units, for each span it may take. */
  readonly height: Readonly<Record<FleetSpan, number>>;
  readonly wantsSpan: boolean;
}

export interface FleetPackMemory {
  readonly columns: number;
  /** Each formation's first board column and span, kept for its whole life. */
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
    // A formation keeps the width it first took for as long as the column count holds.
    const span: FleetSpan = previous ? previous.span : item.wantsSpan && columns >= 3 ? 2 : 1;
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

export interface FleetFitMemory {
  /** The area this fit was made for; a new area fits again at once. */
  readonly width: number;
  readonly height: number;
  readonly index: number;
  /** The board's top offset within its slack, chosen when its scale changes and then held. */
  readonly offsetY: number;
  /** When a larger scale first fitted with room to spare, while the board waits to grow. */
  readonly growSince: number | null;
  readonly pack: FleetPackMemory | null;
}

export interface FleetFit {
  readonly pack: FleetPack;
  readonly memory: FleetFitMemory;
  /** Where the packed board sits within the available area. */
  readonly offset: { readonly x: number; readonly y: number };
}

/** How long a larger scale must keep fitting before the board grows to it. */
export const FLEET_GROW_DELAY_MS = 1_400;

/**
 * Chooses the board's scale. It shrinks at once when the fleet stops fitting, so nothing is ever
 * cut off; it grows only when the larger scale fits with room to spare, has kept fitting for a
 * moment, and the pointer is off the board, so a growing fleet never flips between two scales and
 * nothing moves under a click.
 */
export function fitFleet(
  items: readonly FleetPackItem[],
  size: { readonly width: number; readonly height: number },
  memory: FleetFitMemory | null,
  input: { readonly nowMs: number; readonly pointerInside: boolean },
): FleetFit {
  const packs: FleetPack[] = [];
  let fit = FLEET_SCALES.length - 1;
  for (let index = 0; index < FLEET_SCALES.length; index++) {
    const scale = FLEET_SCALES[index]!;
    const pack = packFleet(items, scale, size.width, memory?.pack ?? null);
    packs[index] = pack;
    if (pack.height <= size.height && fleetFormationWidth(1) * scale <= size.width) {
      fit = index;
      break;
    }
  }
  let index = memory?.index ?? fit;
  let growSince = memory?.growSince ?? null;
  const resized = memory === null || memory.width !== size.width || memory.height !== size.height;
  if (resized || fit > index) {
    index = fit;
    growSince = null;
  } else if (fit < index) {
    const roomy = packs[fit]!.height <= size.height * 0.92;
    if (!roomy || input.pointerInside) growSince = null;
    else if (growSince === null) growSince = input.nowMs;
    else if (input.nowMs - growSince >= FLEET_GROW_DELAY_MS) {
      index = fit;
      growSince = null;
    }
  } else growSince = null;
  const pack =
    packs[index] ?? packFleet(items, FLEET_SCALES[index]!, size.width, memory?.pack ?? null);
  // The fleet sits a little above centre, like a composed picture; the offset holds until the
  // scale changes, so a formation growing never slides the whole board.
  const slack = Math.max(0, size.height - pack.height);
  const offsetY =
    memory === null || resized || memory.index !== index
      ? slack * 0.38
      : Math.min(memory.offsetY, slack);
  return {
    pack,
    memory: {
      width: size.width,
      height: size.height,
      index,
      offsetY,
      growSince,
      pack: { columns: pack.columns, assign: pack.assign },
    },
    offset: { x: Math.max(0, (size.width - pack.width) / 2), y: offsetY },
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

export interface FleetFormation {
  readonly chat: AgentsMapChat;
  readonly units: readonly FleetUnit[];
  /** Subagents the chat holds beyond the ones the board received. */
  readonly hidden: number;
  readonly wantsSpan: boolean;
  readonly layouts: Readonly<Record<FleetSpan, FleetFormationLayout>>;
}

/** One chat as the board draws it, laid out for either width it may take. */
export function projectFleetFormation(chat: AgentsMapChat): FleetFormation {
  const units = fleetUnits(chat.rootThreadId, chat.subagents);
  const loaded = [...walkFleetUnits(units)].length;
  const hidden = Math.max(0, chat.subagentCount.total - loaded);
  const narrow = layoutFleetFormation(units, hidden, 1);
  const wantsSpan = fleetWantsSpan(units, hidden);
  return {
    chat,
    units,
    hidden,
    wantsSpan,
    layouts: { 1: narrow, 2: wantsSpan ? layoutFleetFormation(units, hidden, 2) : narrow },
  };
}

export const fleetPackItem = (formation: FleetFormation): FleetPackItem => ({
  id: formation.chat.sessionId,
  height: { 1: formation.layouts[1].h, 2: formation.layouts[2].h },
  wantsSpan: formation.wantsSpan,
});

/** Whether two fits remember the same thing, so the board only stores a fit that changed. */
export function sameFleetFitMemory(left: FleetFitMemory | null, right: FleetFitMemory): boolean {
  if (!left || left.index !== right.index || left.growSince !== right.growSince) return false;
  if (left.width !== right.width || left.height !== right.height) return false;
  if (Math.abs(left.offsetY - right.offsetY) > 0.5) return false;
  const a = left.pack;
  const b = right.pack;
  if (!a || !b) return a === b;
  if (a.columns !== b.columns || a.assign.size !== b.assign.size) return false;
  for (const [id, entry] of a.assign) {
    const other = b.assign.get(id);
    if (!other || other.column !== entry.column || other.span !== entry.span) return false;
  }
  return true;
}
