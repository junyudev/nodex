import { describe, expect, test } from "vitest";
import type {
  CodexCanonicalStep,
  CodexCanonicalTodoListItem,
} from "../../../../shared/codex-conversation-state/codex-conversation-state";
import { projectCodexItemViewToTranscriptEntry } from "../../../../shared/codex-transcript-entry-projection";
import { projectCodexCanonicalTurnItemViews } from "../../../../shared/codex-canonical-item-projector";
import {
  buildTurnSteps,
  glanceTurnSteps,
  readTurnSteps,
  windowTurnSteps,
  type TurnStepsInput,
} from "./turn-steps";

const steps = (...statuses: CodexCanonicalStep["status"][]): CodexCanonicalStep[] =>
  statuses.map((status, index) => ({ step: `Step ${index + 1}`, status }));

const buildModel = (list: readonly CodexCanonicalStep[], input: Partial<TurnStepsInput> = {}) =>
  buildTurnSteps({
    list: { goal: null, steps: list },
    turnStatus: "inProgress",
    isLatestTurn: true,
    awaitsPerson: false,
    awaitsOutside: false,
    agentsAtWork: 0,
    backgroundAtWork: false,
    brief: false,
    ...input,
  });
const build = (...args: Parameters<typeof buildModel>) => {
  const { steps: shown, currentIndex, placement } = buildModel(...args);
  return { marks: shown.map(({ mark }) => mark).join(" "), currentIndex, placement };
};

const midway = steps("completed", "completed", "inProgress", "pending");

describe("turn steps", () => {
  test("follow the Turn from working to waiting, stopping and ending", () => {
    expect(build(midway)).toEqual({
      marks: "done done running pending",
      currentIndex: 2,
      placement: "live",
    });
    expect(build(midway, { awaitsPerson: true })).toEqual({
      marks: "done done waiting pending",
      currentIndex: 2,
      placement: "live",
    });
    for (const turnStatus of ["interrupted", "failed"] as const)
      expect(build(midway, { turnStatus })).toEqual({
        marks: "done done stopped pending",
        currentIndex: 2,
        placement: "live",
      });
    expect(build(midway, { turnStatus: "interrupted", isLatestTurn: false })).toMatchObject({
      marks: "done done stopped pending",
      placement: "settled",
    });
    // Work that ended with steps left must not look as if it still runs.
    expect(build(midway, { turnStatus: "completed" })).toEqual({
      marks: "done done pending pending",
      currentIndex: null,
      placement: "settled",
    });
  });

  test("stay in place while the chat waits for something outside it", () => {
    const waiting = { turnStatus: "completed", awaitsOutside: true } as const;
    expect(build(midway, waiting)).toEqual({
      marks: "done done waiting pending",
      currentIndex: 2,
      placement: "live",
    });
    expect(build(midway, { ...waiting, isLatestTurn: false }).placement).toBe("settled");
    expect(build(steps("completed", "completed"), waiting).placement).toBe("settled");
  });

  test("stay in place while Agents work that no step is linked to", () => {
    const waiting = { turnStatus: "completed", agentsAtWork: 2 } as const;
    expect(build(midway, waiting)).toEqual({
      marks: "done done waiting pending",
      currentIndex: 2,
      placement: "live",
    });
    // The reply itself is still working beside them.
    expect(build(midway, { agentsAtWork: 2 }).marks).toBe("done done running pending");
    expect(build(midway, { ...waiting, isLatestTurn: false }).placement).toBe("settled");
    expect(build(steps("completed", "completed"), waiting).placement).toBe("settled");
  });

  test("wait for work that lasts before they take any room", () => {
    const brief = { brief: true } as const;
    expect(build(midway, brief).placement).toBe("early");
    // Stopped that soon, they only fold into the Turn's row.
    expect(build(midway, { ...brief, turnStatus: "interrupted" }).placement).toBe("settled");
    expect(build(midway, { ...brief, turnStatus: "completed" }).placement).toBe("settled");
    // What others do, or what holds the work up, shows at once.
    expect(build(midway, { ...brief, awaitsPerson: true }).placement).toBe("live");
    expect(build(midway, { ...brief, agentsAtWork: 1 }).placement).toBe("live");
    expect(
      build(midway, { ...brief, turnStatus: "completed", awaitsOutside: true }).placement,
    ).toBe("live");
    const linked = [{ ...midway[2]!, taskThreadId: "child" }, midway[3]!];
    expect(build(linked, brief).placement).toBe("live");
  });

  test("stay in place for work left running only while a step is left", () => {
    const left = { turnStatus: "completed", backgroundAtWork: true } as const;
    expect(build(midway, left)).toEqual({
      marks: "done done waiting pending",
      currentIndex: 2,
      placement: "live",
    });
    expect(build(midway, { ...left, isLatestTurn: false }).placement).toBe("settled");
    // A server left running never ends, so it must not keep finished work open.
    const finished = steps("completed", "completed");
    finished[1] = { ...finished[1]!, finishedByReply: true };
    expect(build(finished, left)).toEqual({
      marks: "done done",
      currentIndex: null,
      placement: "settled",
    });
  });

  test("keep the Agent's own step apart from those other Agents do", () => {
    const parallel = steps("inProgress", "inProgress", "inProgress", "pending").map((step, index) =>
      index < 2 ? { ...step, taskThreadId: `child-${index}` } : step,
    );
    expect(build(parallel)).toEqual({
      marks: "delegated delegated running pending",
      currentIndex: 2,
      placement: "live",
    });
    expect(build(parallel, { awaitsPerson: true }).marks).toBe(
      "delegated delegated waiting pending",
    );
    // With no step of its own the Agent waits for the others, whether or not its reply ended.
    const handedOver = [...parallel.slice(0, 2), ...steps("pending")];
    for (const turnStatus of ["inProgress", "completed"] as const)
      expect(buildModel(handedOver, { turnStatus })).toMatchObject({
        currentIndex: null,
        awaitedAgents: 2,
        focusIndex: 0,
        placement: "live",
      });
    expect(buildModel(handedOver, { turnStatus: "completed", isLatestTurn: false })).toMatchObject({
      awaitedAgents: 0,
      placement: "settled",
    });
  });

  test("leave a step its task did not finish to the Agent", () => {
    const list = steps("completed", "failed", "pending");
    list[1] = { ...list[1]!, taskThreadId: "child" };
    expect(build(list, { turnStatus: "completed" })).toEqual({
      marks: "done failed pending",
      currentIndex: null,
      placement: "settled",
    });
  });

  test("end on a step the reply finished, unless the chat's work goes on", () => {
    const list = steps("completed", "completed");
    list[1] = { ...list[1]!, finishedByReply: true };
    const ended = { turnStatus: "completed" } as const;
    const done = { marks: "done done", currentIndex: null, placement: "settled" };
    expect(build(list, ended)).toEqual(done);
    expect(build(list, { ...ended, awaitsOutside: true })).toEqual({
      marks: "done waiting",
      currentIndex: 1,
      placement: "live",
    });
    expect(build(list, { ...ended, awaitsOutside: true, isLatestTurn: false })).toEqual(done);
    // An Agent still at work will wake the chat, so nothing claims the work is finished yet.
    expect(build(list, { ...ended, agentsAtWork: 1 }).marks).toBe("done waiting");
  });

  test("stand on one step when the provider marks several or none", () => {
    const several = steps("completed", "inProgress", "inProgress", "pending");
    expect(build(several).marks).toBe("done running pending pending");
    expect(build(several, { awaitsPerson: true }).marks).toBe("done waiting pending pending");
    expect(build(steps("completed", "pending", "pending"))).toMatchObject({
      marks: "done running pending",
      currentIndex: 1,
    });
    expect(build(steps("completed", "completed")).currentIndex).toBeNull();
  });

  test("read a list as the protocol spells it, from the latest one in the Turn", () => {
    const lists: CodexCanonicalTodoListItem[] = [
      { type: "todo-list", id: "first", explanation: null, plan: steps("inProgress") },
      { type: "todo-list", id: "second", goal: "Ship it", explanation: null, plan: midway },
    ];
    const entries = projectCodexCanonicalTurnItemViews({
      threadId: "thread",
      turnId: "turn",
      turnStatus: "inProgress",
      observedAtMs: 1,
      items: lists,
    }).map((view, index) => projectCodexItemViewToTranscriptEntry(view, "live", index));
    expect(readTurnSteps(entries)).toEqual({ goal: "Ship it", steps: midway });
    expect(readTurnSteps([])).toBeNull();
  });

  test("window a long list around its current step without hiding a single one", () => {
    expect(windowTurnSteps(12, 5)).toEqual({ start: 0, end: 12 });
    expect(windowTurnSteps(20, 0)).toEqual({ start: 0, end: 12 });
    expect(windowTurnSteps(20, 9)).toEqual({ start: 6, end: 18 });
    expect(windowTurnSteps(20, 19)).toEqual({ start: 8, end: 20 });
    expect(windowTurnSteps(20, null)).toEqual({ start: 8, end: 20 });
    expect(windowTurnSteps(13, 0)).toEqual({ start: 0, end: 13 });
    expect(windowTurnSteps(13, 12)).toEqual({ start: 0, end: 13 });
  });

  test("show at a glance the step to keep in sight between its neighbours", () => {
    expect(glanceTurnSteps(2, 1)).toEqual({ start: 0, end: 2 });
    expect(glanceTurnSteps(9, 0)).toEqual({ start: 0, end: 3 });
    expect(glanceTurnSteps(9, 3)).toEqual({ start: 2, end: 5 });
    expect(glanceTurnSteps(9, 8)).toEqual({ start: 6, end: 9 });
    expect(glanceTurnSteps(9, null)).toEqual({ start: 6, end: 9 });
  });
});
