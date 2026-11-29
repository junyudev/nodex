import type {
  OrchestrationV2SubagentWorkflow,
  OrchestrationV2WorkflowAgent,
  OrchestrationV2WorkflowRunPhase,
  OrchestrationV2WorkflowRunSummary,
} from "@nodex/runtime-contracts";

type Phase = Omit<OrchestrationV2WorkflowRunPhase, "agents" | "reached"> & {
  readonly agents: OrchestrationV2WorkflowAgent[];
  reached: boolean;
};

export function buildWorkflowRunPhases(
  workflow: OrchestrationV2SubagentWorkflow,
): readonly OrchestrationV2WorkflowRunPhase[] {
  const planned: Phase[] = (workflow.plan ?? []).map((phase) => ({
    ...phase,
    reached: false,
    agents: [],
  }));
  const byTitle = new Map<string, Phase>();
  for (const phase of planned) {
    if (phase.title !== null && !byTitle.has(phase.title)) byTitle.set(phase.title, phase);
  }

  const unplanned: { readonly index: number; readonly phase: Phase }[] = [];
  const byIndex = new Map<number, Phase>();
  for (const runtime of workflow.phases.toSorted((left, right) => left.index - right.index)) {
    const declared = byTitle.get(runtime.title);
    const phase = declared ?? { title: runtime.title, reached: true, agents: [] };
    phase.reached = true;
    byIndex.set(runtime.index, phase);
    if (declared === undefined) unplanned.push({ index: runtime.index, phase });
  }
  for (const { phase } of unplanned) {
    if (phase.title !== null && !byTitle.has(phase.title)) byTitle.set(phase.title, phase);
  }

  const outside: Phase = { title: null, reached: true, agents: [] };
  for (const member of workflow.agents.toSorted((left, right) => left.index - right.index)) {
    const runtime = member.phaseIndex === undefined ? undefined : byIndex.get(member.phaseIndex);
    if (runtime !== undefined || member.phaseTitle === undefined) {
      (runtime ?? outside).agents.push(member);
      continue;
    }
    const title = member.phaseTitle;
    const phase = byTitle.get(title) ?? { title, reached: true, agents: [] };
    if (!byTitle.has(title)) {
      byTitle.set(title, phase);
      unplanned.push({ index: member.phaseIndex ?? Infinity, phase });
    }
    phase.reached = true;
    phase.agents.push(member);
  }
  return [
    ...planned,
    ...unplanned.toSorted((left, right) => left.index - right.index).map(({ phase }) => phase),
    ...(outside.agents.length === 0 ? [] : [outside]),
  ];
}

export function summarizeWorkflowRun(
  workflow: OrchestrationV2SubagentWorkflow,
): OrchestrationV2WorkflowRunSummary {
  const {
    plan: _plan,
    runHandles: _handles,
    agents: _agents,
    phases: _phases,
    ...summary
  } = workflow;
  return {
    ...summary,
    phases: buildWorkflowRunPhases(workflow).map(({ title, reached, agents }) => {
      const counts = { queued: 0, running: 0, completed: 0, failed: 0, stopped: 0 };
      for (const member of agents) counts[member.state]++;
      return { title, reached, agents: counts };
    }),
  };
}
