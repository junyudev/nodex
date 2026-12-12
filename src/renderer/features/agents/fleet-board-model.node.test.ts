import type { AgentSubagentOverviewItem } from "@nodex/agent-runtime/contracts";
import { describe, expect, test } from "vite-plus/test";
import type { SubagentOverviewRow } from "../local-conversation/agent-runtime-subagent-overview";
import type { AgentsMapChat } from "../../../shared/agents-map";
import {
  FLEET_CARD,
  FLEET_FAILURE_HOLD_MS,
  FLEET_FOLD_FADE_MS,
  FLEET_GROW_DELAY_MS,
  FLEET_RETURN_HOLD_MS,
  FLEET_SCALES,
  fitFleet,
  fleetFormationWidth,
  fleetHomeRoute,
  fleetUnits,
  layoutFleetCard,
  layoutFleetFormation,
  packFleet,
  packFleetCards,
  projectFleetFormation,
  shownFleetUnits,
  type FleetPackItem,
  type FleetUnit,
  type FleetUnitState,
} from "./fleet-board-model";

function unit(
  key: string,
  state: FleetUnitState = "completed",
  overrides: Partial<SubagentOverviewRow> = {},
  children: FleetUnit[] = [],
): FleetUnit {
  return {
    key,
    state,
    children,
    row: {
      threadId: key,
      identityThreadId: key,
      parentThreadId: "root",
      displayName: key,
      actorName: key,
      agentRole: null,
      spawnModel: null,
      objective: null,
      status: state === "running" ? "active" : state === "waiting" ? "waiting" : "done",
      statusSummary: null,
      startedAtMs: 0,
      lastActivityAtMs: 0,
      completedAtMs: null,
      recencyAtMs: 0,
      diffStats: null,
      canOpen: true,
      canInteract: true,
      ...overrides,
    },
  };
}

const workflow = (
  key: string,
  phases: { queued?: number; running?: number; completed?: number }[],
) =>
  unit(key, "running", {
    workflow: {
      phases: phases.map((agents, index) => ({
        title: `phase ${index}`,
        reached: true,
        agents: { queued: 0, running: 0, completed: 0, failed: 0, stopped: 0, ...agents },
      })),
    },
  });

const tileAt = (layout: ReturnType<typeof layoutFleetFormation>, key: string) => {
  const tile = layout.tiles.find(
    (candidate) => candidate.kind === "unit" && candidate.unit.key === key,
  );
  return tile ? { x: tile.rect.x, y: tile.rect.y } : null;
};

describe("layoutFleetFormation", () => {
  test("a chat without subagents is its lead alone, as wide as a formation", () => {
    const layout = layoutFleetFormation([], 0, 1);
    expect(layout.solo).toBe(true);
    expect(layout.lead.w).toBe(fleetFormationWidth(1) - 28);
    expect(layout.tiles).toHaveLength(0);
  });

  test("tiles fill the slots beside the lead first, and a new subagent never moves an earlier one", () => {
    const four = ["a", "b", "c", "d"].map((key) => unit(key));
    const before = layoutFleetFormation(four, 0, 1);
    expect(new Set(four.map((u) => tileAt(before, u.key)!.y)).size).toBe(2);
    const after = layoutFleetFormation(
      [...four, unit("e"), workflow("w", [{ completed: 3 }]), unit("f")],
      0,
      1,
    );
    for (const u of four) expect(tileAt(after, u.key)).toEqual(tileAt(before, u.key));
    // The fifth tile opens a row beneath the lead; a later tile backfills that row before the squad.
    expect(tileAt(after, "e")!.y).toBeGreaterThan(tileAt(after, "a")!.y);
    expect(tileAt(after, "f")!.y).toBe(tileAt(after, "e")!.y);
    expect(tileAt(after, "w")!.y).toBeGreaterThan(tileAt(after, "f")!.y);
  });

  test("a subagent that starts delegating keeps its tile, so nothing after it moves", () => {
    const keys = ["a", "b", "c", "d", "e"];
    const before = layoutFleetFormation(
      keys.map((key) => unit(key)),
      0,
      1,
    );
    const busy = unit(
      "a",
      "running",
      {},
      ["w", "x", "y", "z"].map((key) => unit(key, "running")),
    );
    const after = layoutFleetFormation([busy, ...keys.slice(1).map((key) => unit(key))], 0, 1);
    for (const key of keys) expect(tileAt(after, key)).toEqual(tileAt(before, key));
  });

  test("subagents the board did not receive end the grid as one counted tile", () => {
    const layout = layoutFleetFormation([unit("a")], 7, 1);
    expect(layout.tiles.at(-1)).toMatchObject({ kind: "more", count: 7 });
  });

  test("a workflow's cells group by phase with finished agents first, and overflow is counted", () => {
    const layout = layoutFleetFormation(
      [workflow("w", [{ running: 1, completed: 2 }, { queued: 2 }])],
      0,
      1,
    );
    const squad = layout.squads[0]!;
    expect(squad.cells.map((cell) => cell.state)).toEqual([
      "completed",
      "completed",
      "running",
      "queued",
      "queued",
    ]);
    // The phases sit apart.
    expect(squad.cells[3]!.x - squad.cells[2]!.x).toBeGreaterThan(
      squad.cells[1]!.x - squad.cells[0]!.x,
    );
    const huge = layoutFleetFormation([workflow("big", [{ completed: 400 }])], 0, 1).squads[0]!;
    expect(huge.overflow).toBe(400 - huge.cells.length);
  });

  test("only the routes that lead to live work are live, and results travel home to the lead", () => {
    const layout = layoutFleetFormation(
      ["a", "b", "c", "d", "e"].map((key) => unit(key, key === "e" ? "running" : "completed")),
      0,
      1,
    );
    const e = layout.stems.find((stem) => stem.key === "e")!;
    expect(layout.live.some((segment) => segment.y1 === e.rail)).toBe(true);
    const railOfA = layout.stems.find((stem) => stem.key === "a")!.rail;
    expect(layout.live.some((segment) => segment.y1 === railOfA && segment.x1 !== segment.x2)).toBe(
      false,
    );
    const route = fleetHomeRoute(layout, "e")!;
    expect(route[0]).toEqual([e.x, e.tile]);
    expect(route.at(-1)![1]).toBe(layout.lead.y + layout.lead.h);
  });
});

describe("packFleet and fitFleet", () => {
  const item = (
    id: string,
    height = 160,
    tiles = 4,
    card: Record<"roomy" | "snug" | "line", number> = { roomy: 110, snug: 56, line: 40 },
  ): FleetPackItem => ({
    id,
    height: { 1: height, 2: height / 2 },
    tiles,
    card: (density) => card[density],
  });

  test("a formation keeps its column as others grow, and a new one takes the shortest column", () => {
    const first = packFleet([item("a", 600), item("b"), item("c")], 0.5, 1200, null);
    expect([...first.assign.values()].map((entry) => entry.column)).toEqual([0, 1, 2]);
    const grown = packFleet(
      [item("a", 600), item("b", 900), item("c"), item("d")],
      0.5,
      1200,
      first,
    );
    expect(grown.assign.get("b")!.column).toBe(1);
    expect(grown.assign.get("d")!.column).toBe(2);
  });

  test("a change in column count deals every formation again", () => {
    const wide = packFleet([item("a"), item("b"), item("c")], 0.5, 1200, null);
    const narrow = packFleet([item("a"), item("b"), item("c")], 0.5, 760, wide);
    expect(narrow.columns).toBe(2);
    expect(narrow.assign.get("c")!.column).toBe(0);
  });

  test("a formation spans two columns past fourteen tiles and returns to one only at seven", () => {
    const spanAt = (tiles: readonly number[]) => {
      let pack = null as ReturnType<typeof packFleet> | null;
      return tiles.map((count) => {
        pack = packFleet([item("x"), item("a", 600, count)], 0.5, 1200, pack);
        return pack.assign.get("a")!;
      });
    };
    expect(spanAt([14, 15, 9, 8, 7, 12, 14]).map(({ span }) => span)).toEqual([
      1, 2, 2, 2, 1, 1, 1,
    ]);
    // Narrowing keeps the formation in its column, and so does growing at the board's edge.
    expect(new Set(spanAt([15, 3]).map(({ column }) => column)).size).toBe(1);
    const edge = packFleet([item("x"), item("y"), item("a", 160, 3)], 0.5, 1200, null);
    expect(edge.assign.get("a")).toEqual({ column: 2, span: 1 });
    expect(
      packFleet([item("x"), item("y"), item("a", 160, 20)], 0.5, 1200, edge).assign.get("a"),
    ).toEqual({ column: 2, span: 1 });
  });

  test("a big formation spans two columns only where the board has three", () => {
    expect(packFleet([item("a", 600, 15)], 0.5, 1200, null).assign.get("a")!.span).toBe(2);
    expect(packFleet([item("a", 600, 15)], 0.5, 760, null).assign.get("a")!.span).toBe(1);
  });

  test("the board shrinks at once, never past its width, and grows only after holding with the pointer away", () => {
    const items = Array.from({ length: 9 }, (_, index) => item(`c${index}`, 300));
    const size = { width: 1400, height: 760 };
    const first = fitFleet(items, size, null, { nowMs: 0, pointerInside: false });
    expect(first.step.kind).toBe("board");
    expect(first.pack.height).toBeLessThanOrEqual(size.height);
    expect(fleetFormationWidth(1) * first.pack.scale).toBeLessThanOrEqual(size.width);
    // Growth that no longer fits steps down right away.
    const crowded = [...items, ...Array.from({ length: 9 }, (_, index) => item(`d${index}`, 300))];
    const shrunk = fitFleet(crowded, size, first.memory, { nowMs: 10, pointerInside: true });
    expect(shrunk.memory.index).toBeGreaterThan(first.memory.index);
    // Room to grow again waits for the pointer to leave and for the delay to pass.
    const held = fitFleet(items, size, shrunk.memory, { nowMs: 20, pointerInside: true });
    expect(held.memory.index).toBe(shrunk.memory.index);
    const waiting = fitFleet(items, size, held.memory, { nowMs: 30, pointerInside: false });
    expect(waiting.memory.index).toBe(shrunk.memory.index);
    const grown = fitFleet(items, size, waiting.memory, {
      nowMs: 30 + FLEET_GROW_DELAY_MS,
      pointerInside: false,
    });
    expect(grown.memory.index).toBe(first.memory.index);
    // A new area fits at once, without waiting to grow.
    const resized = fitFleet(items, { width: 2600, height: 1400 }, shrunk.memory, {
      nowMs: 40,
      pointerInside: true,
    });
    expect(resized.memory.index).toBeLessThan(shrunk.memory.index);
    // A tab too narrow even for a card never draws a formation wider than itself.
    const tiny = fitFleet([item("a")], { width: 200, height: 900 }, null, {
      nowMs: 0,
      pointerInside: false,
    });
    expect(tiny.step.kind).toBe("board");
    expect(fleetFormationWidth(1) * tiny.pack.scale).toBeLessThanOrEqual(200);
    expect(FLEET_SCALES).toContain(tiny.pack.scale);
  });

  test("where formations would stop naming their subagents, cards take over before the board shrinks further", () => {
    const fleet = (count: number) =>
      Array.from({ length: count }, (_, index) => item(`c${index}`, 200, 3));
    // Narrower than a formation at the smallest scale whose tiles still name their subagents.
    const narrow = { width: 380, height: 800 };
    const at = (count: number, size = narrow) =>
      fitFleet(fleet(count), size, null, { nowMs: 0, pointerInside: false });
    // A wide tab keeps formations to scale.
    expect(at(6, { width: 1400, height: 800 }).step).toEqual({ kind: "board", scale: 0.85 });
    // A narrow one shows the roomiest cards that fit, one column of them.
    expect(at(4).step).toEqual({ kind: "cards", density: "roomy" });
    const snug = at(12);
    expect(snug.step).toEqual({ kind: "cards", density: "snug" });
    expect(snug.cards!.columns).toBe(1);
    expect(snug.cards!.height).toBeLessThanOrEqual(narrow.height);
    expect(at(16).step).toEqual({ kind: "cards", density: "line" });
    // A fleet too big even for one-row cards shrinks the board, which still finds every formation.
    const huge = at(60);
    expect(huge.step.kind).toBe("board");
    expect(huge.cards).toBeNull();
    expect(huge.pack.positions.size).toBe(60);
    // While cards show, a closer look still has the board to go to.
    expect(snug.pack.positions.size).toBe(12);
  });

  test("cards take the fewest legible columns that fit, and keep them", () => {
    const items = Array.from({ length: 5 }, (_, index) => item(`c${index}`));
    // One column while it fits; a second once the first runs out of height.
    expect(packFleetCards(items, "snug", { width: 700, height: 800 }, null).columns).toBe(1);
    const two = packFleetCards(items, "snug", { width: 700, height: 200 }, null);
    expect(two.columns).toBe(2);
    expect(two.columnWidth).toBeGreaterThanOrEqual(FLEET_CARD.minColumn.snug);
    const grown = packFleetCards(
      [item("c0", 160, 4, { roomy: 0, snug: 400, line: 0 }), ...items.slice(1)],
      "snug",
      { width: 700, height: 200 },
      two,
    );
    for (const [id, entry] of two.assign) expect(grown.assign.get(id)).toEqual(entry);
    expect(
      packFleetCards(items, "snug", { width: 2000, height: 800 }, null).columnWidth,
    ).toBeLessThanOrEqual(FLEET_CARD.maxColumn);
  });
});

describe("layoutFleetCard", () => {
  test("a card hangs its subagents as chips on the trunk beneath its lead, and results travel home up it", () => {
    const units = [
      unit("a", "running"),
      unit("b", "running"),
      unit("c", "completed"),
      unit("d", "running"),
      workflow("w", [{ running: 2, completed: 3 }]),
    ];
    const card = layoutFleetCard(units, 2, "snug", 485);
    expect(card.kind).toBe("card");
    expect(card.leadStyle).toBe("row");
    expect(card.label).toBe(false);
    const chips = card.tiles.filter((tile) => tile.kind === "unit" && tile.unit.key !== "w");
    // Three chips to a row at this width, in delegation order, then the workflow's own row.
    expect(new Set(chips.slice(0, 3).map((tile) => tile.rect.y)).size).toBe(1);
    expect(chips[3]!.rect.y).toBeGreaterThan(chips[0]!.rect.y);
    expect(card.tiles.find((tile) => tile.kind === "more")).toMatchObject({ count: 2 });
    expect(card.squads[0]!.cells).toHaveLength(5);
    for (const tile of card.tiles) {
      expect(tile.rect.y).toBeGreaterThanOrEqual(card.lead.y + card.lead.h);
      expect(tile.rect.x + tile.rect.w).toBeLessThanOrEqual(card.w);
    }
    expect(card.h).toBeGreaterThan(
      Math.max(...card.tiles.map((tile) => tile.rect.y + tile.rect.h)),
    );
    // Only routes to live work are live: the finished chip's row still is, through its neighbours.
    expect(card.live.length).toBeGreaterThan(0);
    const route = fleetHomeRoute(card, "d")!;
    expect(route.at(-1)).toEqual([card.trunkX, card.lead.y + card.lead.h]);
    // A roomy card carries its label above and a lead of rows; a lone lead is just its row.
    const roomy = layoutFleetCard(units, 0, "roomy", 485);
    expect(roomy.label).toBe(true);
    expect(roomy.leadStyle).toBe("card");
    const solo = layoutFleetCard([], 0, "snug", 485);
    expect(solo.solo).toBe(true);
    expect(solo.h).toBe(FLEET_CARD.lead.snug + 2 * FLEET_CARD.pad.snug);
  });

  test("at the tightest density a chat is one row, its subagents marks at the row's end", () => {
    const units = Array.from({ length: 14 }, (_, index) => unit(`u${index}`, "running"));
    const line = layoutFleetCard(units, 0, "line", 300);
    expect(line.h).toBe(FLEET_CARD.lead.line + 2 * FLEET_CARD.pad.line);
    const marks = line.tiles.filter((tile) => tile.kind === "unit");
    expect(marks).toHaveLength(FLEET_CARD.pips - 1);
    expect(line.tiles.at(-1)).toMatchObject({ kind: "more", count: 14 - marks.length });
    for (const tile of line.tiles)
      expect(tile.rect.x).toBeGreaterThanOrEqual(line.lead.x + line.lead.w);
    expect(line.stems).toHaveLength(0);
  });
});

describe("fleetUnits", () => {
  const item = (
    id: string,
    overrides: Partial<AgentSubagentOverviewItem> = {},
  ): AgentSubagentOverviewItem => ({
    id,
    taskId: id,
    delegatedAt: "2026-12-12T10:00:00Z",
    updatedAt: "2026-12-12T10:05:00Z",
    threadId: "root",
    runId: "run",
    parentTaskId: null,
    parentTaskChildThreadId: null,
    origin: "app_owned",
    driver: "codex",
    providerInstanceId: "codex",
    providerThreadId: null,
    childThreadId: `child-${id}`,
    title: id,
    model: "gpt-6.3-astra",
    status: "completed",
    startedAt: "2026-12-12T10:00:00Z",
    completedAt: "2026-12-12T10:04:00Z",
    attention: null,
    ...overrides,
  });
  const page = (items: AgentSubagentOverviewItem[]) => ({
    items,
    nextCursor: null,
    hasMore: false,
    totalCount: items.length,
  });

  test("subagents nest under their delegator in delegation order; an unloaded delegator's work hangs from the lead", () => {
    const units = fleetUnits("root", {
      active: page([
        item("late", { status: "running", delegatedAt: "2026-12-12T10:09:00Z", completedAt: null }),
        item("nested", {
          parentTaskId: "parent",
          parentTaskChildThreadId: "child-parent",
          status: "running",
          completedAt: null,
        }),
        item("orphan", {
          parentTaskId: "gone",
          parentTaskChildThreadId: "child-gone",
          status: "running",
          completedAt: null,
        }),
      ]),
      terminal: page([item("parent", { delegatedAt: "2026-12-12T09:00:00Z" })]),
    });
    expect(units.map((u) => u.key)).toEqual(["child-parent", "child-orphan", "child-late"]);
    expect(units[0]!.children.map((u) => u.key)).toEqual(["child-nested"]);
    expect(units[0]!.state).toBe("completed");
    expect(units[2]!.state).toBe("running");
  });
});

describe("results folding into the lead", () => {
  const ended = (key: string, completedAtMs: number, state: FleetUnitState = "completed") =>
    unit(key, state, { completedAtMs });

  test("work under way stays, a result stays a moment, and a failure stays longer", () => {
    const units = [
      unit("live", "running"),
      unit("asks", "waiting"),
      ended("fresh", 1_000),
      ended("old", 0),
      ended("failed", 0, "failed"),
      workflow("flow", [{ completed: 3, queued: 1 }]),
    ];
    const at = (atMs: number) =>
      shownFleetUnits(units, { atMs, holds: [] }).units.map((u) => u.key);
    expect(at(FLEET_RETURN_HOLD_MS)).toEqual(["live", "asks", "fresh", "failed", "flow"]);
    expect(at(FLEET_RETURN_HOLD_MS + 1_000)).toEqual(["live", "asks", "failed", "flow"]);
    expect(at(FLEET_FAILURE_HOLD_MS)).toEqual(["live", "asks", "flow"]);
  });

  test("a result fades just before it folds", () => {
    const units = [ended("a", 0), ended("b", 5_000)];
    const fadesAt = FLEET_RETURN_HOLD_MS - FLEET_FOLD_FADE_MS;
    const early = shownFleetUnits(units, { atMs: 10, holds: [] });
    expect(early.fading.size).toBe(0);
    expect(early.nextChangeMs).toBe(fadesAt);
    const fading = shownFleetUnits(units, { atMs: fadesAt, holds: [] });
    expect([...fading.fading]).toEqual(["a"]);
    expect(fading.nextChangeMs).toBe(FLEET_RETURN_HOLD_MS);
    const gone = shownFleetUnits(units, { atMs: FLEET_RETURN_HOLD_MS + 5_000, holds: [] });
    expect(gone.units).toEqual([]);
    expect(gone.nextChangeMs).toBeNull();
  });

  test("a hold keeps what came due within it, fades it out once let go, and never revives the rest", () => {
    // "early" had folded before the pointer arrived; "a" and "b" came due while it rested there.
    const units = [ended("early", -FLEET_RETURN_HOLD_MS), ended("a", 0), ended("b", 5_000)];
    const arrived = 30_000;
    const left = FLEET_RETURN_HOLD_MS * 3;
    const shownAt = (atMs: number, toMs: number | null) =>
      shownFleetUnits(units, { atMs, holds: [{ key: null, fromMs: arrived, toMs }] });
    const held = shownAt(left, null);
    expect(held.units.map((u) => u.key)).toEqual(["a", "b"]);
    expect(held.fading.size).toBe(0);
    expect(held.nextChangeMs).toBeNull();
    const released = shownAt(left, left);
    expect(released.units.map((u) => u.key)).toEqual(["a", "b"]);
    expect([...released.fading]).toEqual(["a", "b"]);
    expect(released.nextChangeMs).toBe(left + FLEET_FOLD_FADE_MS);
    expect(shownAt(left + FLEET_FOLD_FADE_MS, left).units).toEqual([]);
  });

  test("a result stays while work beneath it goes on, or while the selection holds it", () => {
    const parent = unit("parent", "completed", { completedAtMs: 0 }, [
      unit("child", "running"),
      ended("sibling", 0),
    ]);
    const atMs = FLEET_FAILURE_HOLD_MS;
    const chosen = { key: "chosen", fromMs: -Infinity };
    const shown = shownFleetUnits([parent, ended("chosen", 0)], {
      atMs,
      holds: [{ ...chosen, toMs: null }],
    });
    expect(shown.units.map((u) => u.key)).toEqual(["parent", "chosen"]);
    expect(shown.units[0]!.children.map((u) => u.key)).toEqual(["child"]);
    // Once the selection moves on, the tile it kept fades out from that moment.
    const released = shownFleetUnits([ended("chosen", 0)], {
      atMs,
      holds: [{ ...chosen, toMs: atMs }],
    });
    expect([...released.fading]).toEqual(["chosen"]);
    // Nothing folded: the board draws the very tree it received.
    const live = [unit("a", "running")];
    expect(shownFleetUnits(live, { atMs, holds: [] }).units).toBe(live);
  });

  test("a formation counts only live work it did not receive as more", () => {
    const page = (items: AgentSubagentOverviewItem[], totalCount: number) => ({
      items,
      nextCursor: null,
      hasMore: totalCount > items.length,
      totalCount,
    });
    const item = (id: string, status: AgentSubagentOverviewItem["status"]) =>
      ({
        id,
        taskId: id,
        delegatedAt: "2026-12-12T10:00:00Z",
        updatedAt: "2026-12-12T10:05:00Z",
        threadId: "root",
        runId: "run",
        parentTaskId: null,
        parentTaskChildThreadId: null,
        origin: "app_owned",
        driver: "codex",
        providerInstanceId: "codex",
        providerThreadId: null,
        childThreadId: `child-${id}`,
        title: id,
        model: null,
        status,
        startedAt: "2026-12-12T10:00:00Z",
        completedAt: status === "running" ? null : "2026-12-12T10:04:00Z",
        attention: null,
      }) satisfies AgentSubagentOverviewItem;
    const chat = {
      sessionId: "chat",
      rootThreadId: "root",
      subagentCount: { total: 40, live: 3 },
      subagents: {
        active: page([item("a", "running"), item("b", "running")], 3),
        terminal: page([item("done", "completed")], 37),
      },
    } as unknown as AgentsMapChat;
    const formation = projectFleetFormation(chat, {
      atMs: Date.parse("2026-12-12T11:00:00Z"),
      holds: [],
    });
    expect(formation.received).toHaveLength(3);
    expect(formation.units.map((u) => u.key)).toEqual(["child-a", "child-b"]);
    expect(formation.hidden).toBe(1);
    expect(formation.layouts[1].tiles.at(-1)).toMatchObject({ kind: "more", count: 1 });
  });
});
