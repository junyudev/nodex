import { describe, expect, test } from "vite-plus/test";
import { getIntl } from "@/lib/i18n";
import { workflowRunDisplayName } from "@/lib/workflow-run-name";
import {
  currentWorkflowPhaseIndex,
  defaultOpenWorkflowPhases,
  formatWorkflowDuration,
  summarizeWorkflowRunPhases,
  visibleWorkflowAgents,
  workflowAgentPreview,
  workflowPhaseElapsedMs,
  workflowPhaseState,
  workflowReturnedValue,
  workflowRunTotals,
  type WorkflowAgentState,
  type WorkflowRunAgent,
  type WorkflowRunPhase,
} from "./workflow-run-presentation";

function agent(
  index: number,
  state: WorkflowAgentState,
  overrides: Partial<WorkflowRunAgent> = {},
): WorkflowRunAgent {
  return { index, label: `agent-${index}`, state, ...overrides };
}

function phase(
  title: string | null,
  agents: readonly WorkflowRunAgent[],
  reached = agents.length > 0,
): WorkflowRunPhase {
  return { title, reached, agents };
}

const summary = (...phases: WorkflowRunPhase[]) => summarizeWorkflowRunPhases(phases);

describe("workflow phase state", () => {
  test("a phase without agents is ahead of a live run and empty once the run ends", () => {
    const [ahead] = summary(phase("Verify", []));
    expect(workflowPhaseState(ahead!, true)).toBe("upcoming");
    expect(workflowPhaseState(ahead!, false)).toBe("empty");
  });

  test("a phase with work left is running, or queued until any agent has finished", () => {
    const [waiting, between] = summary(
      phase("Build", [agent(1, "queued"), agent(2, "queued")]),
      phase("Verify", [agent(3, "completed"), agent(4, "queued")]),
    );
    expect(workflowPhaseState(waiting!, true)).toBe("queued");
    expect(workflowPhaseState(between!, true)).toBe("running");
  });

  test("a settled phase reads failed over stopped over done", () => {
    const [failed, stopped, done] = summary(
      phase("A", [agent(1, "completed"), agent(2, "failed"), agent(3, "stopped")]),
      phase("B", [agent(4, "completed"), agent(5, "stopped")]),
      phase("C", [agent(6, "completed")]),
    );
    expect(workflowPhaseState(failed!, false)).toBe("failed");
    expect(workflowPhaseState(stopped!, false)).toBe("stopped");
    expect(workflowPhaseState(done!, false)).toBe("completed");
  });
});

describe("workflow run reading", () => {
  const phases = summary(
    phase("Critique", [agent(1, "completed"), agent(2, "completed")]),
    phase("Build", [agent(3, "completed"), agent(4, "running"), agent(5, "failed")]),
    phase("Verify", []),
  );

  test("totals count every agent once and settled includes every ending", () => {
    expect(workflowRunTotals(phases)).toMatchObject({
      total: 5,
      settled: 4,
      completed: 3,
      failed: 1,
      running: 1,
    });
  });

  test("the current phase is the first with work left, else the latest one reached", () => {
    expect(currentWorkflowPhaseIndex(phases, true)).toBe(1);
    const between = summary(
      phase("Critique", [agent(1, "completed")]),
      phase("Report", [], true),
      phase("Verify", [], false),
    );
    expect(currentWorkflowPhaseIndex(between, true)).toBe(1);
    expect(currentWorkflowPhaseIndex(between, false)).toBeNull();
  });

  test("a live run opens its working and failed phases; a clean finish opens none", () => {
    expect([...defaultOpenWorkflowPhases(phases, true)]).toEqual([1]);
    const clean = summary(phase("A", [agent(1, "completed")]), phase("B", [agent(2, "completed")]));
    expect([...defaultOpenWorkflowPhases(clean, false)]).toEqual([]);
    const single = summary(phase(null, [agent(1, "completed")]), phase("Unreached", [], false));
    expect([...defaultOpenWorkflowPhases(single, false)]).toEqual([0]);
  });
});

describe("workflow names", () => {
  test("a slug reads as words and a written name stays as written", () => {
    const fallback = "Workflow";
    expect(workflowRunDisplayName({ name: "promo-film-foundation" }, fallback)).toBe(
      "Promo film foundation",
    );
    expect(workflowRunDisplayName({ name: "review_changes" }, fallback)).toBe("Review changes");
    expect(workflowRunDisplayName({ name: "Release audit" }, fallback)).toBe("Release audit");
    expect(workflowRunDisplayName({ name: "iOS-port" }, fallback)).toBe("iOS-port");
    expect(workflowRunDisplayName({ description: "Audit the release" }, fallback)).toBe(
      "Audit the release",
    );
    expect(workflowRunDisplayName({}, fallback)).toBe(fallback);
  });
});

describe("workflow members", () => {
  test("a long phase shows its first agents and every failure past the cut", () => {
    const agents = Array.from({ length: 14 }, (_, index) =>
      agent(index, index === 12 ? "failed" : "completed"),
    );
    const shown = visibleWorkflowAgents(agents, false, 10);
    expect(shown.agents.map((member) => member.index)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 12]);
    expect(shown.hidden).toBe(3);
    expect(visibleWorkflowAgents(agents, true, 10).hidden).toBe(0);
    // Hiding a single member would cost a row of its own; it shows instead.
    expect(visibleWorkflowAgents(agents.slice(0, 11), false, 10).hidden).toBe(0);
  });

  test("a phase lasts from its first start to its last end, or now while it runs", () => {
    const agents = [
      agent(1, "completed", { startedAt: 1_000, durationMs: 4_000 }),
      agent(2, "completed", { startedAt: 2_000, durationMs: 6_000 }),
    ];
    expect(workflowPhaseElapsedMs(agents, 99_000)).toBe(7_000);
    expect(
      workflowPhaseElapsedMs([...agents, agent(3, "running", { startedAt: 3_000 })], 20_000),
    ).toBe(19_000);
    expect(workflowPhaseElapsedMs([agent(4, "queued")], 20_000)).toBeNull();
  });

  test("a member says what it was given while it works and what it answered once it ends", () => {
    expect(workflowAgentPreview(agent(1, "running", { prompt: "Check\n the  build" }))).toBe(
      "Check the build",
    );
    expect(
      workflowAgentPreview(agent(2, "failed", { prompt: "Check", result: "ffmpeg not found" })),
    ).toBe("ffmpeg not found");
  });

  test("durations keep their two largest units", () => {
    const intl = getIntl();
    expect(formatWorkflowDuration(42_400, intl)).toBe("42s");
    expect(formatWorkflowDuration(252_000, intl)).toBe("4m 12s");
    expect(formatWorkflowDuration(3_900_000, intl)).toBe("1h 5m");
    expect(formatWorkflowDuration(3_600_000, intl)).toBe("1h");
    expect(formatWorkflowDuration(0, intl)).toBe("0s");
  });
});

describe("what a workflow returned", () => {
  test("text reads as text unless it repeats the summary, and anything else as JSON", () => {
    const text = (value: string) => ({ json: JSON.stringify(value), truncated: false });
    expect(workflowReturnedValue(text("Ship it."), "Done")).toEqual({
      kind: "text",
      value: "Ship it.",
    });
    expect(workflowReturnedValue(text("Done"), "Done")).toBeNull();
    expect(
      workflowReturnedValue({ json: '{\n  "verdict": "staging"\n}', truncated: false }, null),
    ).toEqual({ kind: "json", value: '{\n  "verdict": "staging"\n}' });
    // A cut string is no longer a string; it shows as the JSON it is.
    expect(workflowReturnedValue({ json: '"Ship', truncated: true }, null)?.kind).toBe("json");
    expect(workflowReturnedValue(undefined, "Done")).toBeNull();
  });
});
