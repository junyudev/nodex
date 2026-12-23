import type * as Core from "../../shared/core-modules/automation-module";
import type {
  AutomationAttention,
  AutomationOccurrence,
  AutomationOccurrenceRun,
  AutomationFailure,
  Automation,
  AutomationCreateInput,
  AutomationTrigger,
} from "../../shared/types";
import { normalizeCodexServiceTier } from "../../shared/codex-service-tier";
import { CODEX_AGENT_BACKEND_BINDING } from "../../shared/agent-backend";
import { AgentBackendBindingSchema } from "../../shared/schemas/agent-backend";
import type {
  AutomationApplyResult,
  AutomationIntent,
  AutomationReadSnapshot,
} from "../../main/core-client/types";

export type CoreAutomation = Extract<
  AutomationReadSnapshot["value"],
  { readonly kind: "automations" }
>["window"]["items"][number];

export type CoreAutomationRun = Extract<
  AutomationReadSnapshot["value"],
  { readonly kind: "runs" }
>["window"]["items"][number];

const projectAutomationTrigger = (trigger: CoreAutomation["trigger"]): AutomationTrigger => {
  if (trigger.kind === "clock") {
    return {
      kind: "clock",
      rrule: trigger.rrule,
      timezone: trigger.timezone,
      nextRunAt: trigger.next_run_at_ms ?? null,
    };
  }
  if (trigger.kind === "script") {
    return {
      kind: "script",
      command: trigger.command,
      intervalMs: trigger.interval_ms,
      workingDirectory: trigger.working_directory,
      nextCheckAt: trigger.next_check_at_ms ?? null,
    };
  }
  const { filter } = trigger;
  return {
    kind: "event",
    filter: {
      sourceId: filter.source_id ?? null,
      repositories: [...(filter.repositories ?? [])],
      events: [...filter.events],
      labels: [...(filter.labels ?? [])],
      actorClass: filter.actor_class ?? "any",
    },
  };
};

export const projectAutomation = (definition: CoreAutomation): Automation => {
  const backendBinding = definition.backend_binding;
  return {
    id: definition.automation_id,
    readiness: null,
    ...(definition.import_origin && { importOrigin: definition.import_origin }),
    scope:
      definition.scope.kind === "project"
        ? { kind: "project", projectId: definition.scope.project_id }
        : { kind: "space" },
    automationRevision: definition.automation_revision,
    kind: definition.kind,
    status: definition.status,
    projectId: definition.project_id ?? null,
    targetSessionId: definition.target_session_id ?? null,
    notificationPolicy: definition.notification_policy,
    mode: definition.mode,
    ownerMemberId: definition.owner_member_id,
    conditionText: definition.condition_text,
    trigger: projectAutomationTrigger(definition.trigger),
    runbookPageId: definition.runbook_page_id ?? null,
    runbookTitle: definition.runbook_title ?? null,
    maintainedPageId: definition.maintained_page_id ?? null,
    maintainedPageTitle: definition.maintained_page_title ?? null,
    heldDecision: definition.held_decision
      ? {
          dispatchId: definition.held_decision.dispatch_id,
          pageId: definition.held_decision.page_id,
          inboxProjectId: definition.held_decision.inbox_project_id ?? null,
          firstScheduledFor: definition.held_decision.first_scheduled_for_ms,
          lastScheduledFor: definition.held_decision.last_scheduled_for_ms,
          missedCount: definition.held_decision.missed_count,
        }
      : null,
    name: definition.name,
    prompt: definition.prompt,
    model: definition.model ?? null,
    reasoningEffort: definition.reasoning_effort ?? null,
    serviceTier: normalizeCodexServiceTier(definition.service_tier),
    backendBinding,
    cwds: [...definition.cwds],
    executionEnvironment: definition.execution_environment,
    localEnvironmentConfigPath: definition.local_environment_config_path ?? null,
    lastRunAt: definition.last_run_at_ms ?? null,
    createdAt: definition.created_at_ms,
    updatedAt: definition.updated_at_ms,
  };
};

export const projectFailure = (failure: Core.AutomationFailure): AutomationFailure => ({
  code: failure.code,
  stage: failure.stage,
  params: failure.params,
  detail: failure.detail ?? null,
});
const projectOccurrenceRun = (run: Core.AutomationOccurrenceRun): AutomationOccurrenceRun => ({
  runId: run.run_id,
  sessionId: run.session_id ?? null,
  pageId: run.page_id ?? null,
  state: run.state,
  summary: run.summary ?? null,
  sourceCwd: run.source_cwd ?? null,
  readAt: run.read_at_ms ?? null,
  createdAt: run.created_at_ms,
  settledAt: run.settled_at_ms ?? null,
});

export const projectAutomationRun = (run: CoreAutomationRun) => ({
  ...projectOccurrenceRun(run),
  maintainedPageId: run.maintained_page_id ?? null,
  agentSelection: run.agent_selection ?? null,
  automationId: run.automation_id,
  sessionTitle: run.session_title ?? null,
  notificationPolicy: run.notification_policy,
});
export type AutomationRun = ReturnType<typeof projectAutomationRun>;

export const projectAutomationOccurrence = (
  item: Core.AutomationOccurrence,
): AutomationOccurrence => ({
  id: item.dispatch_id,
  automationId: item.automation_id,
  trigger: item.trigger,
  mode: item.mode,
  occurredAt: item.occurred_at_ms,
  firstDueAt: item.first_due_at_ms ?? null,
  lastDueAt: item.last_due_at_ms ?? null,
  missedCount: item.missed_count,
  outcome: item.outcome,
  failure: item.failure ? projectFailure(item.failure) : null,
  attempts: item.attempts,
  reason: item.reason ?? null,
  matched: item.matched ?? null,
  record: item.record
    ? { id: item.record.id, title: item.record.title ?? null, url: item.record.url ?? null }
    : null,
  pageId: item.page_id ?? null,
  runs: item.runs.map(projectOccurrenceRun),
  archivedAt: item.archived_at_ms ?? null,
  createdAt: item.created_at_ms,
  settledAt: item.settled_at_ms ?? null,
});

export const projectAutomationAttention = (
  item: Core.AutomationAttention,
): AutomationAttention => ({
  automationId: item.automation_id,
  running: item.running,
  unreadRuns: item.unread_runs.map((run) => ({
    runId: run.run_id,
    sessionId: run.session_id ?? null,
  })),
  problem: item.problem
    ? {
        problemId: item.problem.problem_id,
        failure: projectFailure(item.problem.failure),
        consecutiveFailures: item.problem.consecutive_failures,
        lastFailureAt: item.problem.last_failure_at_ms,
      }
    : null,
});

type CoreAutomationInput = Extract<AutomationIntent, { kind: "create_automation" }>["automation"];

const toCoreAutomationTrigger = (
  trigger: AutomationCreateInput["trigger"],
): CoreAutomationInput["trigger"] => {
  if (trigger.kind === "clock") {
    return { kind: "clock", rrule: trigger.rrule, timezone: trigger.timezone ?? null };
  }
  if (trigger.kind === "script") {
    return {
      kind: "script",
      command: trigger.command,
      interval_ms: trigger.intervalMs,
      working_directory: trigger.workingDirectory ?? null,
    };
  }
  const { filter } = trigger;
  return {
    kind: "event",
    filter: {
      source_id: filter.sourceId,
      repositories: filter.repositories,
      events: filter.events,
      labels: filter.labels,
      actor_class: filter.actorClass,
    },
  };
};

export const toCoreAutomationInput = (input: AutomationCreateInput): CoreAutomationInput => {
  const backendBinding = input.backendBinding ?? CODEX_AGENT_BACKEND_BINDING;
  if (!AgentBackendBindingSchema.safeParse(backendBinding).success)
    throw new Error("Choose an available Agent for this Automation.");
  return {
    kind: input.kind,
    scope:
      input.scope?.kind === "project"
        ? { kind: "project" as const, project_id: input.scope.projectId }
        : (input.scope ?? null),
    mode: input.mode ?? null,
    owner_member_id: input.ownerMemberId ?? null,
    condition_text: input.conditionText ?? null,
    trigger: toCoreAutomationTrigger(input.trigger),
    runbook_page_id: input.runbookPageId ?? null,
    maintained_page_id: input.maintainedPageId ?? null,
    project_id: input.projectId ?? null,
    target_session_id: input.targetSessionId ?? null,
    notification_policy: input.notificationPolicy ?? null,
    name: input.name,
    prompt: input.prompt ?? null,
    model: input.model ?? null,
    reasoning_effort: input.reasoningEffort ?? null,
    service_tier: normalizeCodexServiceTier(input.serviceTier),
    backend_binding: backendBinding,
    cwds: input.cwds ?? null,
    execution_environment: input.executionEnvironment ?? null,
    local_environment_config_path: input.localEnvironmentConfigPath ?? null,
  };
};

export function finiteDateMilliseconds(value: Date, label: string): number;
export function finiteDateMilliseconds(
  value: Date | null | undefined,
  label: string,
): number | null;
export function finiteDateMilliseconds(
  value: Date | null | undefined,
  label: string,
): number | null {
  if (value === null || value === undefined) return null;
  const milliseconds = value.getTime();
  if (Number.isFinite(milliseconds)) return milliseconds;
  throw new Error(`Scheduled Page ${label} is invalid`);
}

export const requireAutomation = (
  committed: AutomationApplyResult,
  automationId: string,
): CoreAutomation => {
  const definition = committed.outcome.automations.find(
    (candidate) => candidate.automation_id === automationId,
  );
  if (definition) return definition;
  throw new Error("Core Automation commit omitted its Definition result");
};

export const requireAutomationRun = (
  committed: AutomationApplyResult,
  runId: string,
): CoreAutomationRun => {
  const run = committed.outcome.runs.find((candidate) => candidate.run_id === runId);
  if (run) return run;
  throw new Error("Core Automation commit omitted its Run result");
};
