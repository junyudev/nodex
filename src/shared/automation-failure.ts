import type { IntlShape } from "@formatjs/intl";
import { AUTOMATION_RUN_NOW_FAILURE_MARKER } from "./automation-run-now-error";
import { defineMessages, type MessageDescriptor } from "./i18n/messages";

/**
 * Where an Automation occurrence stopped: before Nodex could start it (configuration and
 * authority), while it prepared the workspace and launch, or in its chat.
 */
export type AutomationFailureStage = "admission" | "preparation" | "running";

/** The one action that repairs a failure. Clients choose how to perform it. */
export type AutomationFailureFix =
  | "choose_model"
  | "open_agent_settings"
  | "edit_automation"
  | "open_chat"
  | "retry"
  | "none";

/**
 * Every reason an occurrence can fail. Core stores the code and its parameters, never the
 * sentence, so each reader shows it in its own language.
 */
export const AUTOMATION_FAILURE_CATALOG = {
  model_off: { stage: "admission", fix: "choose_model" },
  model_unavailable: { stage: "admission", fix: "choose_model" },
  agent_unavailable: { stage: "admission", fix: "open_agent_settings" },
  no_folder: { stage: "admission", fix: "edit_automation" },
  folder_missing: { stage: "admission", fix: "edit_automation" },
  project_unavailable: { stage: "admission", fix: "edit_automation" },
  runbook_missing: { stage: "admission", fix: "edit_automation" },
  maintained_page_missing: { stage: "admission", fix: "edit_automation" },
  chat_unavailable: { stage: "admission", fix: "edit_automation" },
  chat_agent_mismatch: { stage: "admission", fix: "edit_automation" },
  owner_unavailable: { stage: "admission", fix: "edit_automation" },
  automation_changed: { stage: "admission", fix: "retry" },
  workspace_failed: { stage: "preparation", fix: "retry" },
  turn_failed: { stage: "running", fix: "open_chat" },
  usage_limited: { stage: "running", fix: "retry" },
  needs_input: { stage: "running", fix: "open_chat" },
  timed_out: { stage: "running", fix: "open_chat" },
  interrupted: { stage: "running", fix: "retry" },
  script_failed: { stage: "admission", fix: "edit_automation" },
  unknown: { stage: "running", fix: "retry" },
} as const satisfies Record<
  string,
  { readonly stage: AutomationFailureStage; readonly fix: AutomationFailureFix }
>;

export type AutomationFailureCode = keyof typeof AUTOMATION_FAILURE_CATALOG;

/**
 * A failure as Core records it. `params` holds the values its sentence names: `model` and
 * `agent` display names, an absolute `folder`, a `project` name, `resetAt` epoch milliseconds,
 * `minutes` and a failing script's `error` line, each as a string. `detail` is the original error, bounded, for diagnosis.
 */
export interface AutomationFailure {
  readonly stage: AutomationFailureStage;
  readonly code: AutomationFailureCode;
  readonly params: Readonly<Record<string, string>>;
  readonly detail: string | null;
}

export const isAutomationFailureCode = (value: string): value is AutomationFailureCode =>
  Object.hasOwn(AUTOMATION_FAILURE_CATALOG, value);

export const automationFailureFix = (failure: Pick<AutomationFailure, "code">) =>
  AUTOMATION_FAILURE_CATALOG[failure.code].fix;

const REASONS: Record<AutomationFailureCode, MessageDescriptor> = defineMessages({
  model_off: {
    id: "shared.automationFailure.modelOff",
    defaultMessage: "{model} is off in Settings → Agents",
  },
  model_unavailable: {
    id: "shared.automationFailure.modelUnavailable",
    defaultMessage: "{agent} no longer offers {model}",
  },
  agent_unavailable: {
    id: "shared.automationFailure.agentUnavailable",
    defaultMessage: "{agent} isn’t available",
  },
  no_folder: {
    id: "shared.automationFailure.noFolder",
    defaultMessage: "It has no folder to run in",
  },
  folder_missing: {
    id: "shared.automationFailure.folderMissing",
    defaultMessage: "The folder {folder} no longer exists",
  },
  project_unavailable: {
    id: "shared.automationFailure.projectUnavailable",
    defaultMessage: "Its Project {project} is archived or deleted",
  },
  runbook_missing: {
    id: "shared.automationFailure.runbookMissing",
    defaultMessage: "Its runbook was deleted",
  },
  maintained_page_missing: {
    id: "shared.automationFailure.maintainedPageMissing",
    defaultMessage: "The Page it keeps up to date was deleted",
  },
  chat_unavailable: {
    id: "shared.automationFailure.chatUnavailable",
    defaultMessage: "The chat it continues is archived or deleted",
  },
  chat_agent_mismatch: {
    id: "shared.automationFailure.chatAgentMismatch",
    defaultMessage: "A heartbeat runs on its chat’s Agent, {agent}",
  },
  owner_unavailable: {
    id: "shared.automationFailure.ownerUnavailable",
    defaultMessage: "Its owner is no longer in this Space",
  },
  automation_changed: {
    id: "shared.automationFailure.automationChanged",
    defaultMessage: "The Automation changed before this run started",
  },
  workspace_failed: {
    id: "shared.automationFailure.workspaceFailed",
    defaultMessage: "Couldn’t prepare its workspace",
  },
  turn_failed: {
    id: "shared.automationFailure.turnFailed",
    defaultMessage: "The run ended with an error",
  },
  usage_limited: {
    id: "shared.automationFailure.usageLimited",
    defaultMessage: "{agent} reached its usage limit",
  },
  needs_input: {
    id: "shared.automationFailure.needsInput",
    defaultMessage: "It stopped at a question or approval, and Automations don’t wait",
  },
  timed_out: {
    id: "shared.automationFailure.timedOut",
    defaultMessage: "It ran longer than {minutes} minutes and was stopped",
  },
  interrupted: {
    id: "shared.automationFailure.interrupted",
    defaultMessage: "Nodex stopped before it finished",
  },
  script_failed: {
    id: "shared.automationFailure.scriptFailed",
    defaultMessage: "Its script failed: {error}",
  },
  unknown: {
    id: "shared.automationFailure.unknown",
    defaultMessage: "Something went wrong",
  },
});

const PARAM_FALLBACKS: Record<"model" | "agent" | "error", MessageDescriptor> = defineMessages({
  model: { id: "shared.automationFailure.fallbackModel", defaultMessage: "Its model" },
  agent: { id: "shared.automationFailure.fallbackAgent", defaultMessage: "Its Agent" },
  error: {
    id: "shared.automationFailure.fallbackScriptError",
    defaultMessage: "it exited with an error",
  },
});

const STAGES: Record<AutomationFailureStage, MessageDescriptor> = defineMessages({
  admission: { id: "shared.automationFailure.stageAdmission", defaultMessage: "Before start" },
  preparation: { id: "shared.automationFailure.stagePreparation", defaultMessage: "Preparing" },
  running: { id: "shared.automationFailure.stageRunning", defaultMessage: "In the chat" },
});

const FIXES: Record<Exclude<AutomationFailureFix, "none">, MessageDescriptor> = defineMessages({
  choose_model: { id: "shared.automationFailure.fixChooseModel", defaultMessage: "Choose model" },
  open_agent_settings: {
    id: "shared.automationFailure.fixOpenAgentSettings",
    defaultMessage: "Open Agent settings",
  },
  edit_automation: {
    id: "shared.automationFailure.fixEditAutomation",
    defaultMessage: "Edit Automation",
  },
  open_chat: { id: "shared.automationFailure.fixOpenChat", defaultMessage: "Open chat" },
  retry: { id: "shared.automationFailure.fixRetry", defaultMessage: "Run again" },
});

const COUNTED: Record<"couldNotRun" | "resetsAt", MessageDescriptor> = defineMessages({
  couldNotRun: {
    id: "shared.automationFailure.couldNotRun",
    defaultMessage: "“{name}” couldn’t run",
  },
  resetsAt: {
    id: "shared.automationFailure.resetsAt",
    defaultMessage: "{reason} · resets {time}",
  },
});

type FailureIntl = Pick<IntlShape, "formatMessage" | "formatTime">;

/** The one sentence a person reads for a failure, in the reader's language. */
export function formatAutomationFailure(intl: FailureIntl, failure: AutomationFailure): string {
  const params = failure.params;
  const reason = intl.formatMessage(REASONS[failure.code], {
    model: params.model || intl.formatMessage(PARAM_FALLBACKS.model),
    agent: params.agent || intl.formatMessage(PARAM_FALLBACKS.agent),
    folder: params.folder ?? "",
    project: params.project ?? "",
    minutes: params.minutes ?? "",
    error: params.error || intl.formatMessage(PARAM_FALLBACKS.error),
  });
  const resetAt = failure.code === "usage_limited" ? Number(params.resetAt) : Number.NaN;
  if (!Number.isFinite(resetAt)) return reason;
  return intl.formatMessage(COUNTED.resetsAt, {
    reason,
    time: intl.formatTime(resetAt, { hour: "numeric", minute: "2-digit" }),
  });
}

export const formatAutomationFailureStage = (intl: FailureIntl, stage: AutomationFailureStage) =>
  intl.formatMessage(STAGES[stage]);

/** The fix's button label, or null when nothing the person does would help. */
export function formatAutomationFailureFix(
  intl: FailureIntl,
  fix: AutomationFailureFix,
): string | null {
  return fix === "none" ? null : intl.formatMessage(FIXES[fix]);
}

/** “<Automation>” couldn’t run — the title of a failing Automation's Problem and notification. */
export const formatAutomationCouldNotRun = (intl: FailureIntl, name: string) =>
  intl.formatMessage(COUNTED.couldNotRun, { name });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A failure read back from a Problem's evidence or another untyped boundary; null if malformed. */
export function parseAutomationFailure(value: unknown): AutomationFailure | null {
  if (!isRecord(value) || typeof value.code !== "string") return null;
  if (!isAutomationFailureCode(value.code)) return null;
  const params: Record<string, string> = {};
  if (isRecord(value.params))
    for (const [key, param] of Object.entries(value.params))
      if (typeof param === "string") params[key] = param;
  return {
    code: value.code,
    stage: AUTOMATION_FAILURE_CATALOG[value.code].stage,
    params,
    detail: typeof value.detail === "string" && value.detail ? value.detail : null,
  };
}

/** Why "Run now" was refused, read back from the rejection the renderer received. */
export function readAutomationRunNowFailure(error: unknown): AutomationFailure | null {
  const message = error instanceof Error ? error.message : String(error);
  const index = message.lastIndexOf(AUTOMATION_RUN_NOW_FAILURE_MARKER);
  if (index < 0) return null;
  try {
    return parseAutomationFailure(
      JSON.parse(message.slice(index + AUTOMATION_RUN_NOW_FAILURE_MARKER.length)),
    );
  } catch {
    return null;
  }
}

/** What a failing Automation's Problem carries, so every reader can name and fix it. */
export interface AutomationProblemEvidence {
  readonly automationId: string;
  readonly automationName: string;
  readonly dispatchId: string | null;
  readonly failure: AutomationFailure;
}

export function readAutomationProblemEvidence(evidence: unknown): AutomationProblemEvidence | null {
  if (!isRecord(evidence) || typeof evidence.automation_id !== "string") return null;
  const failure = parseAutomationFailure(evidence.failure);
  if (!failure) return null;
  return {
    automationId: evidence.automation_id,
    automationName: typeof evidence.automation_name === "string" ? evidence.automation_name : "",
    dispatchId: typeof evidence.dispatch_id === "string" ? evidence.dispatch_id : null,
    failure,
  };
}
