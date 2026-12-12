import type { ProjectWorkspaceApplyResult } from "../../main/core-client/types";
import type { CodexApplicationEventPublisher } from "../../main/codex-application/CodexApplicationEventHub";
import { projectFailure } from "./AutomationProjection";

/** One event can be shared by several Automations. Only fresh Problem openings notify. */
export function publishAutomationProblems(
  events: CodexApplicationEventPublisher,
  { receipt, outcome }: ProjectWorkspaceApplyResult,
) {
  const first = outcome.problem_opened;
  if (!first || receipt.duplicate) return;
  for (const opened of [first, ...(outcome.additional_problems_opened ?? [])]) {
    events.publish({
      kind: "automationProblemOpened",
      value: {
        automationId: opened.automation_id,
        name: opened.automation_name,
        failure: projectFailure(opened.failure),
      },
    });
  }
}
