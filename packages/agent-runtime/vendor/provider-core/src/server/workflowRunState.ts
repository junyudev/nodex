import type {
  OrchestrationV2SubagentWorkflow,
  OrchestrationV2WorkflowRunSummary,
} from "@nodex/runtime-contracts";

/**
 * The run settled without a terminal outcome from these members. A reason the run ended for,
 * such as a copied conversation's retirement, becomes the result of a member that has none.
 */
export function stopUnfinishedWorkflowMembers(
  workflow: OrchestrationV2SubagentWorkflow,
  reason?: string,
): OrchestrationV2SubagentWorkflow {
  return {
    ...workflow,
    agents: workflow.agents.map((agent) =>
      agent.state === "queued" || agent.state === "running"
        ? {
            ...agent,
            state: "stopped",
            ...(reason === undefined || agent.result !== undefined ? {} : { result: reason }),
          }
        : agent,
    ),
  };
}


// Process loss can close a transcript item independently of its coordinator record.
export function stopUnfinishedWorkflowSummary(
  summary: OrchestrationV2WorkflowRunSummary,
): OrchestrationV2WorkflowRunSummary {
  return {
    ...summary,
    phases: summary.phases.map((phase) => {
      const { queued, running, stopped } = phase.agents;
      return {
        ...phase,
        agents: { ...phase.agents, queued: 0, running: 0, stopped: stopped + queued + running },
      };
    }),
  };
}
