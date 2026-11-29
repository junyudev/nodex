import { expect, it } from "vite-plus/test";
import type {
  OrchestrationV2SubagentWorkflow,
  OrchestrationV2WorkflowAgent,
} from "@nodex/runtime-contracts";
import { buildWorkflowRunPhases, summarizeWorkflowRun } from "./workflowRunPresentation.ts";

const member = (
  index: number,
  state: OrchestrationV2WorkflowAgent["state"],
  phaseIndex?: number,
  phaseTitle?: string,
): OrchestrationV2WorkflowAgent => ({
  index,
  label: "Member " + index,
  state,
  ...(phaseIndex === undefined ? {} : { phaseIndex }),
  ...(phaseTitle === undefined ? {} : { phaseTitle }),
});

it("keeps the declared order, then runtime order, then members outside a phase", () => {
  const workflow: OrchestrationV2SubagentWorkflow = {
    name: "Validate",
    plan: [
      { title: "Second", detail: "Work in parallel" },
      { title: "First" },
      { title: "Waiting" },
      { title: "Fallback" },
    ],
    phases: [
      { index: 6, title: "Extra" },
      { index: 3, title: "Second" },
      { index: 2, title: "Runtime" },
      { index: 1, title: "First" },
    ],
    agents: [
      member(10, "queued", 3),
      member(1, "failed", 2),
      member(9, "running", 3, "First"),
      member(7, "stopped", 100, "Fallback"),
      member(6, "completed", 1),
      member(5, "completed", undefined, "Extra"),
      member(2, "queued", 99),
      member(0, "running"),
    ],
    totalTokens: 100,
    runHandles: { transcriptDir: "/private" },
  };
  expect(
    buildWorkflowRunPhases(workflow).map(({ title, reached, detail, agents }) => [
      title,
      reached,
      detail,
      agents.map(({ index }) => index),
    ]),
  ).toEqual([
    ["Second", true, "Work in parallel", [9, 10]],
    ["First", true, undefined, [6]],
    ["Waiting", false, undefined, []],
    ["Fallback", true, undefined, [7]],
    ["Runtime", true, undefined, [1]],
    ["Extra", true, undefined, [5]],
    [null, true, undefined, [0, 2]],
  ]);

  const counts = { queued: 0, running: 0, completed: 0, failed: 0, stopped: 0 };
  expect(summarizeWorkflowRun(workflow)).toEqual({
    name: "Validate",
    totalTokens: 100,
    phases: [
      { title: "Second", reached: true, agents: { ...counts, queued: 1, running: 1 } },
      { title: "First", reached: true, agents: { ...counts, completed: 1 } },
      { title: "Waiting", reached: false, agents: counts },
      { title: "Fallback", reached: true, agents: { ...counts, stopped: 1 } },
      { title: "Runtime", reached: true, agents: { ...counts, failed: 1 } },
      { title: "Extra", reached: true, agents: { ...counts, completed: 1 } },
      { title: null, reached: true, agents: { ...counts, queued: 1, running: 1 } },
    ],
  });
});

it("omits an empty outside bucket and keeps distinct runtime indexes with the same title", () => {
  expect(
    buildWorkflowRunPhases({
      plan: [{ title: "Validate" }],
      phases: [
        { index: 3, title: "Extra" },
        { index: 1, title: "Validate" },
        { index: 2, title: "Extra" },
      ],
      agents: [member(4, "completed", 3), member(5, "completed", 2)],
    }),
  ).toEqual([
    { title: "Validate", reached: true, agents: [] },
    { title: "Extra", reached: true, agents: [member(5, "completed", 2)] },
    { title: "Extra", reached: true, agents: [member(4, "completed", 3)] },
  ]);
});
