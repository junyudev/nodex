import {
  runbookInstructions,
  scriptRecordEvidence,
  type AutomationRunbook,
  type AutomationScriptRecordEvidence,
} from "../shared/automation-heartbeat";
export {
  buildAutomationHeartbeatPrompt,
  type AutomationRunbook,
} from "../shared/automation-heartbeat";
import type { Automation } from "../shared/types";

export function buildCodexProjectlessThreadInstructions(input: {
  cwd: string;
  outputDirectory: string | null;
  workspaceBrowserRoot: string | null;
}): string {
  const outputRoot = input.outputDirectory ?? input.workspaceBrowserRoot ?? input.cwd;
  const splitOutputDirectory =
    input.outputDirectory !== null && input.outputDirectory !== input.cwd;

  return [
    "### Projectless Chat",
    "This projectless thread starts in a directory Nodex generated for it.",
    "Prefer answering inline in chat unless using local files would make the result more useful.",
    splitOutputDirectory
      ? `Use work/ for intermediate files, scratch analysis, scripts, drafts, and temporary assets. Use ${outputRoot} only for user-facing deliverables that should appear as outputs.`
      : `When using local files for this projectless thread, write scratch files, drafts, generated assets, and other outputs under ${outputRoot}.`,
    splitOutputDirectory
      ? `When referring to saved deliverables in the final response, link only files from ${outputRoot}.`
      : null,
    "Do not write directly in the home directory unless the user explicitly asks.",
  ]
    .filter((line): line is string => line !== null)
    .join("\n");
}

export function buildAutomationRunPrompt(
  automation: Pick<Automation, "id" | "name" | "prompt" | "lastRunAt">,
  instructions = automation.prompt,
  runbook?: AutomationRunbook | null,
  records?: readonly AutomationScriptRecordEvidence[],
): string {
  const lastRun =
    automation.lastRunAt === null ? "never" : new Date(automation.lastRunAt).toISOString();

  return [
    `Automation: ${automation.name}`,
    `Automation ID: ${automation.id}`,
    `Last run: ${lastRun}`,
    "",
    instructions,
    ...runbookInstructions(runbook),
    ...scriptRecordEvidence(records),
    "",
    AUTOMATION_REPORT_INSTRUCTIONS,
  ].join("\n");
}

export const AUTOMATION_REPORT_INSTRUCTIONS =
  "If you find something the person should see or cannot do the job, call report_work with ready, blocked or failed and a short summary. Otherwise finish without reporting and Nodex will close the run quietly. Never send Inbox messages for results.";
