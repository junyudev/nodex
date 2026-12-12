import type { AgentSubagentOverviewItem } from "@nodex/agent-runtime/contracts";
import { describe, expect, test } from "vite-plus/test";
import type { SubagentOverviewRow } from "../local-conversation/agent-runtime-subagent-overview";
import {
  FLEET_GROW_DELAY_MS,
  FLEET_SCALES,
  fitFleet,
  fleetFormationWidth,
  fleetHomeRoute,
  fleetUnits,
  layoutFleetFormation,
  packFleet,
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
  const item = (id: string, height = 160, wantsSpan = false): FleetPackItem => ({
    id,
    height: { 1: height, 2: height / 2 },
    wantsSpan,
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

  test("a formation keeps the width it first took while the column count holds", () => {
    const narrow = packFleet([item("a", 600, false)], 0.5, 1200, null);
    const grown = packFleet([item("a", 900, true)], 0.5, 1200, narrow);
    expect(grown.assign.get("a")).toEqual({ column: 0, span: 1 });
  });

  test("a big formation spans two columns only where the board has three", () => {
    expect(packFleet([item("a", 600, true)], 0.5, 1200, null).assign.get("a")!.span).toBe(2);
    expect(packFleet([item("a", 600, true)], 0.5, 760, null).assign.get("a")!.span).toBe(1);
  });

  test("the board shrinks at once, never past its width, and grows only after holding with the pointer away", () => {
    const items = Array.from({ length: 9 }, (_, index) => item(`c${index}`, 300));
    const size = { width: 1400, height: 760 };
    const first = fitFleet(items, size, null, { nowMs: 0, pointerInside: false });
    expect(first.pack.height).toBeLessThanOrEqual(size.height);
    expect(fleetFormationWidth(1) * first.pack.scale).toBeLessThanOrEqual(size.width);
    // Growth that no longer fits shrinks right away.
    const crowded = [...items, ...Array.from({ length: 9 }, (_, index) => item(`d${index}`, 300))];
    const shrunk = fitFleet(crowded, size, first.memory, { nowMs: 10, pointerInside: true });
    expect(shrunk.pack.scale).toBeLessThan(first.pack.scale);
    // Room to grow again waits for the pointer to leave and for the delay to pass.
    const held = fitFleet(items, size, shrunk.memory, { nowMs: 20, pointerInside: true });
    expect(held.pack.scale).toBe(shrunk.pack.scale);
    const waiting = fitFleet(items, size, held.memory, { nowMs: 30, pointerInside: false });
    expect(waiting.pack.scale).toBe(shrunk.pack.scale);
    const grown = fitFleet(items, size, waiting.memory, {
      nowMs: 30 + FLEET_GROW_DELAY_MS,
      pointerInside: false,
    });
    expect(grown.pack.scale).toBeGreaterThan(shrunk.pack.scale);
    // A new area fits at once, without waiting to grow.
    const resized = fitFleet(items, { width: 2600, height: 1400 }, shrunk.memory, {
      nowMs: 40,
      pointerInside: true,
    });
    expect(resized.pack.scale).toBeGreaterThan(shrunk.pack.scale);
    // A tab narrower than one formation at full size never draws one wider than itself.
    const tiny = fitFleet([item("a")], { width: 300, height: 900 }, null, {
      nowMs: 0,
      pointerInside: false,
    });
    expect(fleetFormationWidth(1) * tiny.pack.scale).toBeLessThanOrEqual(300);
    expect(FLEET_SCALES).toContain(tiny.pack.scale);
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
