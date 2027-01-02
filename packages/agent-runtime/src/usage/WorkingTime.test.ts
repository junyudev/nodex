import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import { CodexRequestClock } from "../provider/CodexModelRequests.ts";
import { partitionWorkingTime, type TurnActivity } from "./WorkingTime.ts";

const span = (startMs: number, endMs: number) => ({ startMs, endMs });
const turn = (activity: Partial<TurnActivity>): TurnActivity => ({
  turn: span(0, 100),
  waiting: [],
  model: [],
  tools: [],
  subagents: [],
  ...activity,
});

describe("partitionWorkingTime", () => {
  it("counts each moment once, for the most telling thing that happened in it", () => {
    assert.deepEqual(
      partitionWorkingTime([
        turn({
          // Starts before the Turn, and overlaps the tools it called.
          model: [span(-20, 30), span(60, 80)],
          tools: [span(25, 50), span(40, 65)],
          // The tool stays open while it waits for an answer.
          waiting: [span(45, 55)],
          subagents: [span(0, 90)],
        }),
      ]),
      {
        totalMs: 100,
        waitingMs: 10,
        modelMs: 50,
        toolMs: 20,
        subagentMs: 10,
        otherMs: 10,
        unmeasuredMs: 0,
      },
    );
  });

  it("keeps a Turn whose Agent never timed its model apart from time nothing explains", () => {
    assert.deepEqual(
      partitionWorkingTime([turn({ tools: [span(10, 40)] }), turn({ model: [span(0, 75)] })]),
      {
        totalMs: 200,
        waitingMs: 0,
        modelMs: 75,
        toolMs: 30,
        subagentMs: 0,
        otherMs: 25,
        unmeasuredMs: 70,
      },
    );
  });
});

describe("timing Codex's requests", () => {
  const at = (ms: number) => DateTime.makeUnsafe(ms);
  const clockFor = (events: readonly (readonly [ms: number, method: string, item?: object])[]) => {
    const clock = new CodexRequestClock();
    for (const [ms, method, item] of [[0, "turn/started"] as const, ...events])
      clock.observe(method, { turnId: "turn", ...(item ? { item } : {}) }, at(ms));
    return clock;
  };
  const times = ({ timing, completedAt }: ReturnType<CodexRequestClock["finish"]>) =>
    [timing?.startedAt, timing?.firstOutputAt, completedAt].map((time) =>
      time ? DateTime.toEpochMillis(time) : null,
    );

  it("leaves a tool's time out of the request whose tokens it holds back", () => {
    const shell = { id: "shell", type: "commandExecution" };
    const clock = clockFor([
      [5_000, "item/started", shell],
      [8_000, "item/completed", shell],
    ]);
    assert.deepEqual(times(clock.finish("turn", at(8_030))), [0, null, 5_000]);
    clock.observe("item/agentMessage/delta", { turnId: "turn" }, at(8_800));
    assert.deepEqual(times(clock.finish("turn", at(9_200))), [8_030, 8_800, 8_800]);
  });

  it("takes a tool that waited for another one for no answer of the model's", () => {
    const clock = clockFor([
      [1_000, "item/started", { id: "a", type: "fileChange" }],
      [1_400, "item/started", { id: "b", type: "commandExecution" }],
      [6_000, "item/completed", { id: "a", type: "fileChange" }],
      [6_005, "item/started", { id: "c", type: "fileChange" }],
      [9_000, "item/completed", { id: "c", type: "fileChange" }],
    ]);
    assert.deepEqual(times(clock.finish("turn", at(9_010))), [0, null, 1_400]);
  });
});
