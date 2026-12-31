import { CODEX_AGENT_BACKEND_BINDING } from "../../../shared/agent-backend";
import { getIntl } from "@/lib/i18n";
import type {
  Automation,
  AutomationEventFilter,
  AutomationExecutionEnvironment,
  AutomationExecutionKind,
  AutomationMode,
  AutomationCreateInput,
  AutomationReasoningEffort,
  AutomationStatus,
  AutomationTrigger,
  AutomationTriggerInput,
  AutomationUpdateInput,
} from "@/lib/types";
import { hasAutomationRruleFrequency } from "@/lib/automation-rrule";
import type { AgentBackendBinding } from "../../../shared/agent-backend";

export const DEFAULT_WORKBENCH_AUTOMATION_RRULE = "FREQ=DAILY;BYHOUR=9;BYMINUTE=0";
export const DEFAULT_AUTOMATION_INTELLIGENCE = {
  model: "",
  reasoningEffort: "",
  serviceTier: "",
} as const;
export const DEFAULT_WORKBENCH_AUTOMATION_EVENT_FILTER: AutomationEventFilter = {
  sourceId: null,
  repositories: [],
  events: ["check_failed"],
  labels: [],
  actorClass: "any",
};

export const DEFAULT_WORKBENCH_AUTOMATION_SCRIPT_INTERVAL_MS = 300_000;

/**
 * The trigger being edited. A clock always carries its explicit timezone; an event has none; a
 * script runs in `workingDirectory`, or the Automation's first folder while it is null.
 */
export type WorkbenchAutomationTriggerDraft =
  | { kind: "clock"; rrule: string; timezone: string }
  | { kind: "event"; filter: AutomationEventFilter }
  | { kind: "script"; command: string; intervalMs: number; workingDirectory: string | null };

function localTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** A clock in the Host's own timezone. */
export function workbenchAutomationClockTrigger(
  rrule: string = DEFAULT_WORKBENCH_AUTOMATION_RRULE,
): Extract<WorkbenchAutomationTriggerDraft, { kind: "clock" }> {
  return { kind: "clock", rrule, timezone: localTimezone() };
}

/** Another heartbeat for a chat, on that chat's Agent, at the default time until the person sets it. */
export function newHeartbeatCreateInput(
  targetSessionId: string,
  backendBinding?: AgentBackendBinding,
): AutomationCreateInput {
  return {
    kind: "heartbeat",
    targetSessionId,
    ...(backendBinding ? { backendBinding } : {}),
    name: "",
    prompt: "",
    model: null,
    reasoningEffort: null,
    trigger: workbenchAutomationClockTrigger(),
  };
}

export function defaultWorkbenchAutomationTrigger(
  kind: WorkbenchAutomationTriggerDraft["kind"],
): WorkbenchAutomationTriggerDraft {
  if (kind === "clock") return workbenchAutomationClockTrigger();
  if (kind === "script")
    return {
      kind,
      command: "",
      intervalMs: DEFAULT_WORKBENCH_AUTOMATION_SCRIPT_INTERVAL_MS,
      workingDirectory: null,
    };
  return { kind, filter: cloneEventFilter(DEFAULT_WORKBENCH_AUTOMATION_EVENT_FILTER) };
}

function cloneEventFilter(filter: AutomationEventFilter): AutomationEventFilter {
  return {
    ...filter,
    repositories: [...filter.repositories],
    events: [...filter.events],
    labels: [...filter.labels],
  };
}

/** Saved and requested triggers become drafts; a clock without a timezone keeps `timezone`. */
function draftTrigger(
  trigger: AutomationTrigger | AutomationTriggerInput,
  timezone: string = localTimezone(),
): WorkbenchAutomationTriggerDraft {
  if (trigger.kind === "clock")
    return { kind: "clock", rrule: trigger.rrule, timezone: trigger.timezone ?? timezone };
  if (trigger.kind === "script")
    return {
      kind: "script",
      command: trigger.command,
      intervalMs: trigger.intervalMs,
      workingDirectory: trigger.workingDirectory ?? null,
    };
  return { kind: "event", filter: cloneEventFilter(trigger.filter) };
}

function triggerSignature(trigger: AutomationTrigger | WorkbenchAutomationTriggerDraft): string {
  if (trigger.kind === "clock")
    return JSON.stringify([trigger.kind, trigger.rrule.trim(), trigger.timezone]);
  if (trigger.kind === "script")
    return JSON.stringify([
      trigger.kind,
      trigger.command.trim(),
      trigger.intervalMs,
      trigger.workingDirectory,
    ]);
  const { sourceId, repositories, events, labels, actorClass } = trigger.filter;
  return JSON.stringify([trigger.kind, sourceId, repositories, events, labels, actorClass]);
}

/** A heartbeat continues its chat on a clock or per script record; an event only starts new chats. */
export function workbenchAutomationTriggerForKind(
  kind: AutomationExecutionKind,
  trigger: WorkbenchAutomationTriggerDraft,
): WorkbenchAutomationTriggerDraft {
  return kind === "heartbeat" && trigger.kind === "event"
    ? defaultWorkbenchAutomationTrigger("clock")
    : trigger;
}

export interface WorkbenchAutomationDraft {
  id: string | null;
  backendBinding: AgentBackendBinding;
  kind: AutomationExecutionKind;
  status: AutomationStatus;
  projectId: string | null;
  targetSessionId: string;
  notificationPolicy?: AutomationCreateInput["notificationPolicy"];
  /** Whether a due run starts on its own or waits in the Inbox first. */
  mode: AutomationMode;
  ownerMemberId: string | null;
  scope?: Automation["scope"];
  conditionText: string;
  trigger: WorkbenchAutomationTriggerDraft;
  parkedTriggers?: Partial<
    Record<WorkbenchAutomationTriggerDraft["kind"], WorkbenchAutomationTriggerDraft>
  >;
  /** A Page every run follows as standing instructions. */
  runbookPageId: string | null;
  /** The runbook's title when it was chosen, for display only; never saved. */
  runbookTitle: string | null;
  /** The Page every run keeps up to date, instead of leaving a work Page behind. */
  maintainedPageId: string | null;
  /** That Page's title when it was chosen, for display only; never saved. */
  maintainedPageTitle: string | null;
  expectedRevision?: number;
  name: string;
  prompt: string;
  model: string;
  reasoningEffort: AutomationReasoningEffort | "";
  serviceTier: string;
  cwds: string[];
  executionEnvironment: AutomationExecutionEnvironment;
  localEnvironmentConfigPath: string;
}

export interface WorkbenchAutomationDraftValidation {
  canSave: boolean;
  error: string | null;
  missingRequirements: WorkbenchAutomationDraftRequirement[];
}

export type WorkbenchAutomationDraftRequirement =
  | "name"
  | "prompt"
  | "cwd"
  | "thread"
  | "executionEnvironment"
  | "schedule"
  | "condition"
  | "events"
  | "workspace"
  | "script";

function normalizeOptionalText(value: string): string | null {
  const normalized = value.trim();
  return normalized.length > 0 ? normalized : null;
}

function normalizeKind(kind: AutomationExecutionKind): AutomationExecutionKind {
  return kind === "cron" ? "cron" : "heartbeat";
}

function normalizeStatus(status: AutomationStatus): AutomationStatus {
  return status === "PAUSED" || status === "DELETED" ? status : "ACTIVE";
}

function normalizeExecutionEnvironment(
  executionEnvironment: AutomationExecutionEnvironment | null | undefined,
): AutomationExecutionEnvironment {
  return executionEnvironment === "local" ? "local" : "worktree";
}

export function createAutomationId(
  randomUUID: (() => string) | undefined = globalThis.crypto?.randomUUID?.bind(globalThis.crypto),
): string {
  const suffix = randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `automation-${suffix}`;
}

export function parseWorkbenchAutomationCwds(value: string): string[] {
  return value
    .split(/[\n,]/u)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

export function createWorkbenchAutomationDraft(
  input: {
    automation?: Automation | null;
    id?: string;
  } = {},
): WorkbenchAutomationDraft {
  const { automation } = input;
  const kind = normalizeKind(automation?.kind ?? "cron");
  const backendBinding = automation?.backendBinding ?? CODEX_AGENT_BACKEND_BINDING;
  return {
    id: automation?.id ?? input.id ?? createAutomationId(),
    expectedRevision: automation?.automationRevision,
    backendBinding,
    kind,
    status: normalizeStatus(automation?.status ?? "ACTIVE"),
    projectId: automation?.projectId ?? null,
    targetSessionId: automation?.targetSessionId ?? "",
    notificationPolicy: automation?.notificationPolicy,
    mode: automation?.mode ?? "run",
    ownerMemberId: automation?.ownerMemberId ?? null,
    scope: automation?.scope,
    conditionText: automation?.conditionText ?? "",
    trigger: automation
      ? draftTrigger(automation.trigger)
      : defaultWorkbenchAutomationTrigger("clock"),
    runbookPageId: automation?.runbookPageId ?? null,
    runbookTitle: automation?.runbookTitle ?? null,
    maintainedPageId: automation?.maintainedPageId ?? null,
    maintainedPageTitle: automation?.maintainedPageTitle ?? null,
    name: automation?.name ?? "",
    prompt: automation?.prompt ?? "",
    model: kind === "cron" ? (automation?.model ?? "") : "",
    reasoningEffort: kind === "cron" ? (automation?.reasoningEffort ?? "") : "",
    serviceTier: kind === "cron" ? (automation?.serviceTier ?? "") : "",
    cwds: kind === "cron" ? [...(automation?.cwds ?? [])] : [],
    executionEnvironment: automation?.executionEnvironment ?? "local",
    localEnvironmentConfigPath:
      kind === "cron" ? (automation?.localEnvironmentConfigPath ?? "") : "",
  };
}

export function createWorkbenchAutomationDraftFromCreateInput(
  input: AutomationCreateInput,
): WorkbenchAutomationDraft {
  const kind = normalizeKind(input.kind);
  const backendBinding = input.backendBinding ?? CODEX_AGENT_BACKEND_BINDING;
  return {
    id: createAutomationId(),
    backendBinding,
    kind,
    status: "ACTIVE",
    projectId: kind === "cron" ? (input.projectId ?? null) : null,
    targetSessionId: kind === "heartbeat" ? (input.targetSessionId ?? "") : "",
    notificationPolicy: input.notificationPolicy,
    mode: input.mode ?? "run",
    ownerMemberId: input.ownerMemberId ?? null,
    scope: input.scope,
    conditionText: input.conditionText ?? "",
    trigger: workbenchAutomationTriggerForKind(kind, draftTrigger(input.trigger)),
    runbookPageId: input.runbookPageId ?? null,
    runbookTitle: null,
    maintainedPageId: input.maintainedPageId ?? null,
    maintainedPageTitle: null,
    name: input.name ?? "",
    prompt: input.prompt ?? "",
    model: kind === "cron" ? (input.model ?? "") : "",
    reasoningEffort: kind === "cron" ? (input.reasoningEffort ?? "") : "",
    serviceTier: kind === "cron" ? (input.serviceTier ?? "") : "",
    cwds: kind === "cron" ? [...(input.cwds ?? [])] : [],
    executionEnvironment: input.executionEnvironment ?? (input.projectId ? "worktree" : "local"),
    localEnvironmentConfigPath: kind === "cron" ? (input.localEnvironmentConfigPath ?? "") : "",
  };
}

export function createWorkbenchAutomationDraftFromUpdateInput(input: {
  update: AutomationUpdateInput;
  automation?: Automation | null;
}): WorkbenchAutomationDraft {
  const { update, automation } = input;
  const base =
    update.expectedRevision !== undefined
      ? createWorkbenchAutomationDraftFromCreateInput(update)
      : automation
        ? createWorkbenchAutomationDraft({ automation })
        : createWorkbenchAutomationDraft({ id: update.id });
  const kind = normalizeKind(update.kind ?? base.kind);
  // An explicit null clears an override. A partial update may omit it.
  const override = (value: string | null | undefined, existing: string) =>
    value === undefined ? existing : (value ?? "");
  const intelligence =
    kind === "cron"
      ? {
          model: override(update.model, base.model),
          reasoningEffort: override(update.reasoningEffort, base.reasoningEffort),
          serviceTier: override(update.serviceTier, base.serviceTier),
        }
      : DEFAULT_AUTOMATION_INTELLIGENCE;
  return {
    ...base,
    id: update.id,
    backendBinding: update.backendBinding ?? base.backendBinding,
    expectedRevision: update.expectedRevision,
    notificationPolicy: update.notificationPolicy,
    mode: update.mode ?? automation?.mode ?? base.mode,
    ownerMemberId: update.ownerMemberId ?? automation?.ownerMemberId ?? base.ownerMemberId,
    scope: update.scope ?? automation?.scope ?? base.scope,
    conditionText: update.conditionText ?? automation?.conditionText ?? base.conditionText,
    trigger: workbenchAutomationTriggerForKind(
      kind,
      draftTrigger(
        update.trigger,
        automation?.trigger.kind === "clock" ? automation.trigger.timezone : undefined,
      ),
    ),
    runbookPageId: update.runbookPageId === undefined ? base.runbookPageId : update.runbookPageId,
    runbookTitle:
      update.runbookPageId === undefined || update.runbookPageId === base.runbookPageId
        ? base.runbookTitle
        : null,
    maintainedPageId:
      update.maintainedPageId === undefined ? base.maintainedPageId : update.maintainedPageId,
    maintainedPageTitle:
      update.maintainedPageId === undefined || update.maintainedPageId === base.maintainedPageId
        ? base.maintainedPageTitle
        : null,
    kind,
    status: normalizeStatus(update.status ?? base.status),
    projectId:
      kind === "cron" ? (update.projectId === undefined ? base.projectId : update.projectId) : null,
    targetSessionId: kind === "heartbeat" ? (update.targetSessionId ?? base.targetSessionId) : "",
    name: update.name ?? base.name,
    prompt: update.prompt ?? base.prompt,
    ...intelligence,
    cwds: kind === "cron" ? [...(update.cwds ?? base.cwds)] : [],
    executionEnvironment:
      kind === "cron"
        ? normalizeExecutionEnvironment(update.executionEnvironment ?? base.executionEnvironment)
        : "worktree",
    localEnvironmentConfigPath:
      kind === "cron" ? (update.localEnvironmentConfigPath ?? base.localEnvironmentConfigPath) : "",
  };
}

export function validateWorkbenchAutomationDraft(
  draft: WorkbenchAutomationDraft,
): WorkbenchAutomationDraftValidation {
  if (!normalizeOptionalText(draft.id ?? "")) {
    return {
      canSave: false,
      error: getIntl().formatMessage({
        id: "workbench.workbenchAutomationDraft.missingId",
        defaultMessage: "Automation id is missing.",
      }),
      missingRequirements: [],
    };
  }

  const missingRequirements = resolveWorkbenchAutomationDraftMissingRequirements(draft);
  if (missingRequirements.length > 0) {
    return {
      canSave: false,
      error: formatWorkbenchAutomationDraftRequirementError(missingRequirements[0] ?? "name"),
      missingRequirements,
    };
  }

  return {
    canSave: true,
    error: null,
    missingRequirements,
  };
}

export function resolveWorkbenchAutomationDraftMissingRequirements(
  draft: WorkbenchAutomationDraft,
): WorkbenchAutomationDraftRequirement[] {
  const missingRequirements: WorkbenchAutomationDraftRequirement[] = [];

  if (!normalizeOptionalText(draft.name)) {
    missingRequirements.push("name");
  }

  if (!normalizeOptionalText(draft.prompt)) {
    missingRequirements.push("prompt");
  }

  if (draft.kind === "heartbeat" && !normalizeOptionalText(draft.targetSessionId)) {
    missingRequirements.push("thread");
  }

  if (
    draft.kind === "cron" &&
    ((draft.projectId !== null && draft.cwds.length === 0) ||
      (draft.projectId === null &&
        (draft.cwds.length > 0 || draft.executionEnvironment === "worktree")))
  ) {
    missingRequirements.push("cwd");
  }

  if (
    draft.kind === "cron" &&
    draft.executionEnvironment !== "local" &&
    draft.executionEnvironment !== "worktree"
  ) {
    missingRequirements.push("executionEnvironment");
  }

  if (draft.trigger.kind === "event") {
    if (draft.cwds.length > 1) missingRequirements.push("workspace");
    if (!draft.projectId && !missingRequirements.includes("cwd")) missingRequirements.push("cwd");
    if (!draft.conditionText.trim()) missingRequirements.push("condition");
    if (!draft.trigger.filter.events.length) missingRequirements.push("events");
  } else if (draft.trigger.kind === "script") {
    // A script runs in a Project folder: a new chat's Project, or a heartbeat chat's.
    if (draft.kind === "cron" && !draft.projectId && !missingRequirements.includes("cwd"))
      missingRequirements.push("cwd");
    if (!draft.trigger.command.trim()) missingRequirements.push("script");
  } else if (!hasAutomationRruleFrequency(draft.trigger.rrule.trim())) {
    missingRequirements.push("schedule");
  }

  return missingRequirements;
}

function formatWorkbenchAutomationDraftRequirementError(
  requirement: WorkbenchAutomationDraftRequirement,
): string {
  const intl = getIntl();
  if (requirement === "name")
    return intl.formatMessage({
      id: "workbench.workbenchAutomationDraft.nameRequired",
      defaultMessage: "Automation name is required.",
    });
  if (requirement === "prompt")
    return intl.formatMessage({
      id: "workbench.workbenchAutomationDraft.promptRequired",
      defaultMessage: "Automation prompt is required.",
    });
  if (requirement === "condition")
    return intl.formatMessage({
      id: "workbench.workbenchAutomationDraft.conditionRequired",
      defaultMessage: "Condition is required.",
    });
  if (requirement === "events")
    return intl.formatMessage({
      id: "workbench.workbenchAutomationDraft.eventRequired",
      defaultMessage: "Choose an event kind.",
    });
  if (requirement === "workspace")
    return intl.formatMessage({
      id: "workbench.workbenchAutomationDraft.workspaceRequired",
      defaultMessage: "Choose one workspace for an event Automation.",
    });
  if (requirement === "schedule")
    return intl.formatMessage({
      id: "workbench.workbenchAutomationDraft.frequencyRequired",
      defaultMessage: "Schedule RRULE must include FREQ.",
    });
  if (requirement === "script")
    return intl.formatMessage({
      id: "workbench.workbenchAutomationDraft.scriptRequired",
      defaultMessage: "Enter the script to run.",
    });
  if (requirement === "thread")
    return intl.formatMessage({
      id: "workbench.workbenchAutomationDraft.chatRequired",
      defaultMessage: "Chat is required for automation chats.",
    });
  if (requirement === "cwd")
    return intl.formatMessage({
      id: "workbench.workbenchAutomationDraft.projectRequired",
      defaultMessage: "Project is required.",
    });
  return intl.formatMessage({
    id: "workbench.workbenchAutomationDraft.environmentRequired",
    defaultMessage: "Execution environment is required.",
  });
}

function formatWorkbenchAutomationDraftRequirementLabel(
  requirement: WorkbenchAutomationDraftRequirement,
  position: "initial" | "continuation",
): string {
  const intl = getIntl();
  if (requirement === "condition")
    return intl.formatMessage({
      id: "workbench.workbenchAutomationDraft.addCondition",
      defaultMessage: "Add condition",
    });
  if (requirement === "events")
    return intl.formatMessage({
      id: "workbench.workbenchAutomationDraft.chooseEvents",
      defaultMessage: "Choose events",
    });
  if (requirement === "workspace")
    return intl.formatMessage({
      id: "workbench.workbenchAutomationDraft.chooseWorkspace",
      defaultMessage: "Choose one workspace",
    });
  if (requirement === "script")
    return intl.formatMessage(
      {
        id: "workbench.workbenchAutomationDraft.enterScript",
        defaultMessage: "{position, select, initial {Enter a script} other {enter a script}}",
      },
      { position },
    );
  if (requirement === "name")
    return intl.formatMessage(
      {
        id: "workbench.workbenchAutomationDraft.createTitle",
        defaultMessage: "{position, select, initial {Create title} other {create title}}",
      },
      { position },
    );
  if (requirement === "prompt")
    return intl.formatMessage(
      {
        id: "workbench.workbenchAutomationDraft.addPrompt",
        defaultMessage: "{position, select, initial {Add prompt} other {add prompt}}",
      },
      { position },
    );
  if (requirement === "cwd")
    return intl.formatMessage(
      {
        id: "workbench.workbenchAutomationDraft.selectProject",
        defaultMessage: "{position, select, initial {Select project} other {select project}}",
      },
      { position },
    );
  if (requirement === "thread")
    return intl.formatMessage(
      {
        id: "workbench.workbenchAutomationDraft.selectChat",
        defaultMessage: "{position, select, initial {Select chat} other {select chat}}",
      },
      { position },
    );
  if (requirement === "executionEnvironment") {
    return intl.formatMessage(
      {
        id: "workbench.workbenchAutomationDraft.selectEnvironment",
        defaultMessage:
          "{position, select, initial {Choose where to run it} other {choose where to run it}}",
      },
      { position },
    );
  }
  return intl.formatMessage(
    {
      id: "workbench.workbenchAutomationDraft.fixSchedule",
      defaultMessage: "{position, select, initial {Fix the schedule} other {fix the schedule}}",
    },
    { position },
  );
}

function formatRequirementList(requirements: WorkbenchAutomationDraftRequirement[]): string {
  const labels = requirements.map((requirement, index) =>
    formatWorkbenchAutomationDraftRequirementLabel(
      requirement,
      index === 0 ? "initial" : "continuation",
    ),
  );
  if (labels.length === 0) return "";
  if (labels.length === 1) return labels[0] ?? "";
  return getIntl().formatList(labels, { style: "long", type: "conjunction" });
}

export function formatWorkbenchAutomationDraftSaveTooltip(input: {
  draft: WorkbenchAutomationDraft;
  action: "create" | "save";
}): string | null {
  const requirements = resolveWorkbenchAutomationDraftMissingRequirements(input.draft);
  if (requirements.length === 0) return null;
  const requirementList = formatRequirementList(requirements);
  if (!requirementList) return null;
  return getIntl().formatMessage(
    {
      id: "workbench.workbenchAutomationDraft.saveTooltip",
      defaultMessage:
        "{action, select, create {{requirements} to create} other {{requirements} to save}}",
    },
    { action: input.action, requirements: requirementList },
  );
}

/**
 * The trigger a draft saves. A script's chosen folder is sent only while it is still one of a new
 * chat's folders; otherwise Core keeps the saved folder or uses the first one.
 */
function triggerInput(
  trigger: WorkbenchAutomationTriggerDraft,
  cwds: readonly string[] | null,
): AutomationTriggerInput {
  if (trigger.kind === "clock")
    return { kind: "clock", rrule: trigger.rrule.trim(), timezone: trigger.timezone };
  if (trigger.kind === "event") return { kind: "event", filter: cloneEventFilter(trigger.filter) };
  const { workingDirectory } = trigger;
  return {
    kind: "script",
    command: trigger.command.trim(),
    intervalMs: trigger.intervalMs,
    ...(workingDirectory && (cwds === null || cwds.includes(workingDirectory))
      ? { workingDirectory }
      : {}),
  };
}

type DraftAutomationPayload = AutomationCreateInput & {
  status: AutomationStatus;
};

function buildAutomationDraftPayload(
  draft: WorkbenchAutomationDraft,
): DraftAutomationPayload | null {
  const validation = validateWorkbenchAutomationDraft(draft);
  if (!validation.canSave) return null;

  const name = normalizeOptionalText(draft.name);
  const prompt = normalizeOptionalText(draft.prompt);
  if (!name || !prompt) return null;

  const kind = normalizeKind(draft.kind);
  const isHeartbeat = kind === "heartbeat";
  const trigger = workbenchAutomationTriggerForKind(kind, draft.trigger);

  return {
    kind,
    backendBinding: draft.backendBinding,
    status: normalizeStatus(draft.status),
    projectId: isHeartbeat ? null : draft.projectId,
    targetSessionId: isHeartbeat ? normalizeOptionalText(draft.targetSessionId) : null,
    ...(draft.notificationPolicy !== undefined
      ? { notificationPolicy: draft.notificationPolicy }
      : {}),
    mode: draft.mode,
    ...(draft.scope ? { scope: draft.scope } : {}),
    ...(draft.ownerMemberId ? { ownerMemberId: draft.ownerMemberId } : {}),
    ...(draft.conditionText.trim() ? { conditionText: draft.conditionText.trim() } : {}),
    trigger: triggerInput(trigger, isHeartbeat ? null : draft.cwds),
    runbookPageId: draft.runbookPageId,
    maintainedPageId: draft.maintainedPageId,
    name,
    prompt,
    model: isHeartbeat ? null : normalizeOptionalText(draft.model),
    reasoningEffort: isHeartbeat ? null : draft.reasoningEffort || null,
    serviceTier: isHeartbeat ? null : normalizeOptionalText(draft.serviceTier),
    cwds: isHeartbeat ? [] : [...draft.cwds],
    executionEnvironment: isHeartbeat
      ? null
      : normalizeExecutionEnvironment(draft.executionEnvironment),
    localEnvironmentConfigPath: isHeartbeat
      ? null
      : normalizeOptionalText(draft.localEnvironmentConfigPath),
  };
}

export function buildAutomationCreateInput(input: {
  draft: WorkbenchAutomationDraft;
}): AutomationCreateInput | null {
  const payload = buildAutomationDraftPayload(input.draft);
  if (!payload) return null;
  return {
    kind: payload.kind,
    backendBinding: payload.backendBinding,
    projectId: payload.projectId,
    targetSessionId: payload.targetSessionId,
    ...(payload.notificationPolicy !== undefined
      ? { notificationPolicy: payload.notificationPolicy }
      : {}),
    mode: payload.mode,
    ...(payload.scope ? { scope: payload.scope } : {}),
    ...(payload.ownerMemberId ? { ownerMemberId: payload.ownerMemberId } : {}),
    ...(payload.conditionText ? { conditionText: payload.conditionText } : {}),
    trigger: payload.trigger,
    runbookPageId: payload.runbookPageId,
    maintainedPageId: payload.maintainedPageId,
    name: payload.name,
    prompt: payload.prompt,
    model: payload.model,
    reasoningEffort: payload.reasoningEffort,
    serviceTier: payload.serviceTier,
    cwds: payload.cwds,
    executionEnvironment: payload.executionEnvironment,
    localEnvironmentConfigPath: payload.localEnvironmentConfigPath,
  };
}

export function buildAutomationUpdateInput(input: {
  draft: WorkbenchAutomationDraft;
  id?: string | null;
}): AutomationUpdateInput | null {
  const payload = buildAutomationDraftPayload(input.draft);
  if (!payload) return null;
  const id = normalizeOptionalText(input.id ?? input.draft.id ?? "");
  if (!id) return null;
  return {
    id,
    ...payload,
    ...(input.draft.expectedRevision !== undefined
      ? { expectedRevision: input.draft.expectedRevision }
      : {}),
  };
}

export function isWorkbenchAutomationDraftDirty(input: {
  draft: WorkbenchAutomationDraft;
  existing: Automation | null;
}): boolean {
  const { draft, existing } = input;
  if (!existing) return true;

  return (
    JSON.stringify(draft.backendBinding) !== JSON.stringify(existing.backendBinding) ||
    normalizeKind(draft.kind) !== existing.kind ||
    draft.projectId !== existing.projectId ||
    normalizeStatus(draft.status) !== existing.status ||
    (draft.kind === "heartbeat" ? normalizeOptionalText(draft.targetSessionId) : null) !==
      existing.targetSessionId ||
    (draft.notificationPolicy !== undefined &&
      draft.notificationPolicy !== existing.notificationPolicy) ||
    draft.mode !== existing.mode ||
    JSON.stringify(draft.scope) !== JSON.stringify(existing.scope) ||
    draft.ownerMemberId !== existing.ownerMemberId ||
    triggerSignature(draft.trigger) !== triggerSignature(existing.trigger) ||
    draft.conditionText.trim() !== existing.conditionText ||
    draft.runbookPageId !== existing.runbookPageId ||
    draft.maintainedPageId !== existing.maintainedPageId ||
    normalizeOptionalText(draft.name) !== existing.name ||
    normalizeOptionalText(draft.prompt) !== existing.prompt ||
    (draft.kind === "cron" ? normalizeOptionalText(draft.model) : null) !== existing.model ||
    (draft.kind === "cron" ? draft.reasoningEffort || null : null) !== existing.reasoningEffort ||
    (draft.kind === "cron" ? normalizeOptionalText(draft.serviceTier) : null) !==
      existing.serviceTier ||
    (draft.kind === "cron"
      ? normalizeExecutionEnvironment(draft.executionEnvironment)
      : existing.executionEnvironment) !== existing.executionEnvironment ||
    (draft.kind === "cron" ? normalizeOptionalText(draft.localEnvironmentConfigPath) : null) !==
      existing.localEnvironmentConfigPath ||
    draft.cwds.length !== existing.cwds.length ||
    draft.cwds.some((cwd, index) => cwd !== existing.cwds[index])
  );
}

export function hasWorkbenchAutomationCreateDraftChanges(
  draft: WorkbenchAutomationDraft,
  initialDraft?: WorkbenchAutomationDraft | null,
): boolean {
  if (initialDraft) {
    return (
      JSON.stringify(draft.backendBinding) !== JSON.stringify(initialDraft.backendBinding) ||
      normalizeKind(draft.kind) !== normalizeKind(initialDraft.kind) ||
      draft.projectId !== initialDraft.projectId ||
      normalizeStatus(draft.status) !== normalizeStatus(initialDraft.status) ||
      normalizeOptionalText(draft.targetSessionId) !==
        normalizeOptionalText(initialDraft.targetSessionId) ||
      draft.mode !== initialDraft.mode ||
      JSON.stringify(draft.scope) !== JSON.stringify(initialDraft.scope) ||
      draft.ownerMemberId !== initialDraft.ownerMemberId ||
      triggerSignature(draft.trigger) !== triggerSignature(initialDraft.trigger) ||
      draft.conditionText.trim() !== initialDraft.conditionText.trim() ||
      draft.runbookPageId !== initialDraft.runbookPageId ||
      draft.maintainedPageId !== initialDraft.maintainedPageId ||
      normalizeOptionalText(draft.name) !== normalizeOptionalText(initialDraft.name) ||
      normalizeOptionalText(draft.prompt) !== normalizeOptionalText(initialDraft.prompt) ||
      normalizeOptionalText(draft.model) !== normalizeOptionalText(initialDraft.model) ||
      (draft.reasoningEffort || "") !== (initialDraft.reasoningEffort || "") ||
      normalizeOptionalText(draft.serviceTier) !==
        normalizeOptionalText(initialDraft.serviceTier) ||
      draft.cwds.length !== initialDraft.cwds.length ||
      draft.cwds.some((cwd, index) => cwd !== initialDraft.cwds[index]) ||
      normalizeExecutionEnvironment(draft.executionEnvironment) !==
        normalizeExecutionEnvironment(initialDraft.executionEnvironment) ||
      normalizeOptionalText(draft.localEnvironmentConfigPath) !==
        normalizeOptionalText(initialDraft.localEnvironmentConfigPath)
    );
  }

  return (
    draft.backendBinding.instanceId !== CODEX_AGENT_BACKEND_BINDING.instanceId ||
    normalizeKind(draft.kind) !== "cron" ||
    draft.projectId !== null ||
    normalizeStatus(draft.status) !== "ACTIVE" ||
    normalizeOptionalText(draft.targetSessionId) !== null ||
    draft.mode !== "run" ||
    draft.ownerMemberId !== null ||
    triggerSignature(draft.trigger) !==
      triggerSignature(defaultWorkbenchAutomationTrigger("clock")) ||
    draft.conditionText.trim() !== "" ||
    draft.runbookPageId !== null ||
    draft.maintainedPageId !== null ||
    normalizeOptionalText(draft.name) !== null ||
    normalizeOptionalText(draft.prompt) !== null ||
    normalizeOptionalText(draft.model) !== null ||
    draft.reasoningEffort !== "" ||
    normalizeOptionalText(draft.serviceTier) !== null ||
    draft.cwds.length > 0 ||
    normalizeExecutionEnvironment(draft.executionEnvironment) !== "local" ||
    normalizeOptionalText(draft.localEnvironmentConfigPath) !== null
  );
}
