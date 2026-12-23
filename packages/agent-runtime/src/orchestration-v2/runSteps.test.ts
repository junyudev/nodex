import type { OrchestrationV2StepsChange } from "@nodex/runtime-contracts";
import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Result from "effect/Result";
import { PlanId, RunId, ThreadId } from "@nodex/runtime-contracts";

import {
  applyStepsChange,
  finishListByReply,
  followTask,
  listToContinue,
  reopenSteps,
  withStepDurations,
  type StepTask,
  type TodoListPlan,
} from "./runSteps.ts";

type StepList = Pick<TodoListPlan, "goal" | "steps">;

const atWork = (link: StepTask["task"]): StepTask => ({ task: link, status: "running" });
const apply = (
  previous: StepList | undefined,
  change: OrchestrationV2StepsChange,
  taskOf = atWork,
) => Result.getOrThrow(applyStepsChange(previous, change, taskOf));
const refusal = (previous: StepList | undefined, change: OrchestrationV2StepsChange) => {
  const result = applyStepsChange(previous, change, atWork);
  return Result.isFailure(result) ? result.failure : assert.fail("Expected a refusal");
};
const shown = ({ steps }: StepList) => steps.map(({ text, status }) => `${text}: ${status}`);
const task = { taskId: "task" as never, threadId: ThreadId.make("child") };

describe("applyStepsChange", () => {
  it("starts the first step and moves on by itself as steps finish", () => {
    const listed = apply(undefined, { goal: "Ship", steps: ["Look", "Build", "Check"] });
    assert.deepEqual(shown(listed), ["Look: running", "Build: pending", "Check: pending"]);
    const next = apply(listed, { done: [1] });
    assert.deepEqual(shown(next), ["Look: completed", "Build: running", "Check: pending"]);
    // Sent again after an uncertain result, the same change settles on the same list.
    assert.deepEqual(apply(next, { done: [1] }), next);
    assert.deepEqual(shown(apply(next, { done: [2, 3] })), [
      "Look: completed",
      "Build: completed",
      "Check: completed",
    ]);
    assert.equal(next.goal, "Ship");
  });

  it("keeps finished work when the list is revised around it", () => {
    const midway = apply(apply(undefined, { steps: ["Look", "Build", "Check"] }), { done: [1] });
    const revised = apply(midway, { steps: ["Look", "Migrate", "Build", "Check"] });
    assert.deepEqual(shown(revised), [
      "Look: completed",
      "Migrate: pending",
      "Build: running",
      "Check: pending",
    ]);
    assert.equal(new Set(revised.steps.map(({ id }) => id)).size, 4);
    assert.equal(revised.steps[2]?.id, midway.steps[1]?.id);
  });

  it("keeps the Agent on one step of its own beside those it handed over", () => {
    const listed = apply(undefined, { steps: ["Look", "Review", "Write"] });
    const handed = apply(listed, { tasks: [{ step: 2, ...task }] });
    assert.deepEqual(shown(handed), ["Look: running", "Review: running", "Write: pending"]);
    assert.deepEqual(handed.steps[1]?.task, task);
    assert.deepEqual(shown(apply(handed, { current: 3 })), [
      "Look: pending",
      "Review: running",
      "Write: running",
    ]);
    // The next step may need what the task brings back, and only the task finishes its step.
    assert.deepEqual(shown(apply(handed, { done: [1, 2] })), [
      "Look: completed",
      "Review: running",
      "Write: pending",
    ]);
  });

  it("takes a linked task as it stands, and lets the Agent take over what it left", () => {
    const failed = apply(
      undefined,
      { steps: ["Look", "Review", "Write"], done: [1], tasks: [{ step: 2, ...task }] },
      (link) => ({ task: link, status: "failed" }),
    );
    assert.deepEqual(shown(failed), ["Look: completed", "Review: failed", "Write: pending"]);
    const taken = apply(failed, { current: 2 });
    assert.deepEqual(shown(taken), ["Look: completed", "Review: running", "Write: pending"]);
    assert.isUndefined(taken.steps[1]?.task);
    assert.deepEqual(shown(apply(failed, { done: [2] })), [
      "Look: completed",
      "Review: completed",
      "Write: running",
    ]);
  });

  it("says what is wrong in words the Agent can act on", () => {
    assert.include(refusal(undefined, {}), "Pass steps");
    assert.include(refusal(undefined, { done: [1] }), "Pass steps first");
    assert.include(refusal(undefined, { steps: [] }), "at least one step");
    assert.include(refusal(undefined, { steps: ["Look"], done: [2] }), "There is no step 2");
    const other = { taskId: "other" as never, threadId: ThreadId.make("other-child") };
    const both = [task, other].map((link) => ({ step: 1, ...link }));
    assert.include(refusal(undefined, { steps: ["Build", "Check"], tasks: both }), "of its own");
    const linked = apply(undefined, { steps: ["Build", "Check"], tasks: both.slice(0, 1) });
    assert.include(refusal(linked, { tasks: both.slice(1) }), "of its own");
  });
});

describe("followTask", () => {
  const now = DateTime.makeUnsafe(0);
  const handed = apply(undefined, {
    steps: ["Look", "Review", "Write"],
    done: [1],
    tasks: [{ step: 2, ...task }],
  });
  const later = { ...task, taskId: "later" as never };
  const follow = (
    list: StepList,
    moved: StepTask,
    options: { readonly reopens?: boolean; readonly live?: boolean } = {},
  ) => followTask(list, moved, { reopens: false, live: true, ...options }, now);

  it("moves the Agent on once the task is done, while its reply goes on", () => {
    const completed = { task, status: "completed" } as const;
    assert.deepEqual(shown(follow(handed, completed)!), [
      "Look: completed",
      "Review: completed",
      "Write: running",
    ]);
    assert.deepEqual(shown(follow(handed, completed, { live: false })!).at(-1), "Write: pending");
    assert.deepEqual(shown(follow(handed, { task, status: "failed" })!), [
      "Look: completed",
      "Review: failed",
      "Write: pending",
    ]);
  });

  it("follows the conversation's latest task", () => {
    const sent = follow(handed, { task: later, status: "running" })!;
    // The first task's end no longer says anything about work that goes on.
    assert.isNull(follow(sent, { task, status: "completed" }));
    const accepted = follow(sent, { task: later, status: "completed" })!;
    assert.equal(accepted.steps[1]?.status, "completed");
    // Others may write to the subagent too; only its delegator takes back what it accepted.
    const more = { task, status: "running" } as const;
    assert.isNull(follow(accepted, more));
    assert.equal(follow(accepted, more, { reopens: true })?.steps[1]?.status, "running");
    const failed = follow(sent, { task: later, status: "failed" })!;
    assert.equal(follow(failed, more)?.steps[1]?.status, "running");
  });
});

describe("finishListByReply", () => {
  const at = (second: number) => DateTime.makeUnsafe(second * 1_000);
  const lastLeft = apply(undefined, { steps: ["Look", "Build"], done: [1] });

  it("finishes the last step until the work goes on", () => {
    const finished = finishListByReply(lastLeft, at(5));
    assert.deepEqual(shown(finished!), ["Look: completed", "Build: completed"]);
    const reopened = { steps: reopenSteps(finished!.steps, at(9)) };
    assert.deepEqual(shown(reopened), ["Look: completed", "Build: running"]);
    // Finished by the Agent itself, it stays finished.
    const done = apply(reopened, { done: [2] });
    assert.deepEqual(reopenSteps(done.steps, at(9)), done.steps);
  });

  it("finishes the Agent's own step when it stops to wait for its delegated tasks", () => {
    const beside = apply(undefined, {
      steps: ["Look", "Review", "Write", "Check"],
      done: [1],
      tasks: [{ step: 2, ...task }],
      current: 3,
    });
    const waiting = finishListByReply(beside, at(5))!;
    assert.deepEqual(shown(waiting), [
      "Look: completed",
      "Review: running",
      "Write: completed",
      "Check: pending",
    ]);
    // The turn that hears from the task goes on from there, not back to that step.
    assert.deepEqual(reopenSteps(waiting.steps, at(9)), waiting.steps);
  });

  it("leaves a list the Agent did not work through as it is", () => {
    const early = apply(undefined, { steps: ["Look", "Build", "Check"], done: [1] });
    const delegated = apply(lastLeft, { tasks: [{ step: 2, ...task }] });
    const done = apply(lastLeft, { done: [2] });
    for (const list of [early, delegated, done]) assert.isNull(finishListByReply(list, at(5)));
  });
});

describe("listToContinue", () => {
  const kept = (name: string, work: number, { steps }: StepList) => ({
    name,
    workStartedAt: DateTime.makeUnsafe(work),
    list: { steps },
  });
  const continued = (lists: ReturnType<typeof kept>[], taskIds: StepTask["task"]["taskId"][]) =>
    listToContinue(lists, { workStartedAt: DateTime.makeUnsafe(2), taskIds })?.name;
  const handedOver = kept(
    "handed over",
    1,
    apply(undefined, { steps: ["Build", "Check"], tasks: [{ step: 1, ...task }] }),
  );
  const open = kept("open", 2, apply(undefined, { steps: ["Rename", "Report"] }));
  const finished = kept("finished", 2, apply(undefined, { steps: ["Rename"], done: [1] }));

  it("goes on with the work the wake carries on, then with the one a reported task belongs to", () => {
    assert.equal(continued([handedOver, open], [task.taskId]), "open");
    assert.equal(continued([handedOver, finished], [task.taskId]), "handed over");
    // Nothing calls back work the person has moved on from.
    assert.equal(continued([handedOver, finished], []), undefined);
    assert.equal(continued([handedOver], []), undefined);
  });

  it("leaves a list behind that the same work has replaced", () => {
    const replaced = kept("replaced", 2, handedOver.list);
    assert.equal(continued([replaced, finished], [task.taskId]), undefined);
    assert.equal(continued([finished, replaced], [task.taskId]), "replaced");
  });
});

describe("withStepDurations", () => {
  it("times a step from when it began and keeps its delegated task", () => {
    const planOf = (list: StepList): TodoListPlan => ({
      id: PlanId.make("plan"),
      threadId: ThreadId.make("thread"),
      runId: RunId.make("run"),
      nodeId: null as never,
      kind: "todo_list",
      status: "active",
      ...list,
    });
    const at = (second: number) => DateTime.makeUnsafe(second * 1_000);
    const listed = withStepDurations(
      planOf(apply(undefined, { steps: ["Look", "Build"], tasks: [{ step: 1, ...task }] })),
      undefined,
      at(0),
    );
    const done = followTask(
      listed,
      { task, status: "completed" },
      { reopens: false, live: true },
      at(5),
    )!;
    assert.equal(done.steps[0]?.durationMs, 5_000);
    assert.deepEqual(done.steps[0]?.task, task);
    const again = withStepDurations(planOf(apply(done, { done: [2] })), done, at(12));
    assert.deepEqual(
      again.steps.map(({ durationMs }) => durationMs),
      [5_000, 7_000],
    );
  });
});
