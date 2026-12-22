import { type WorkflowStatus } from "./workflow-status";

export const LEGACY_WORKFLOW_STATUS_ORDER = [
  "draft",
  "backlog",
  "in_progress",
  "in_review",
  "done",
  "canceled",
] as const;

export type LegacyWorkflowStatus = (typeof LEGACY_WORKFLOW_STATUS_ORDER)[number];

export const WORKFLOW_STATUS_CUTOVER_MAP: Readonly<Record<LegacyWorkflowStatus, WorkflowStatus>> = {
  draft: "triage",
  backlog: "plan",
  in_progress: "doing",
  in_review: "review",
  done: "done",
  canceled: "canceled",
};
