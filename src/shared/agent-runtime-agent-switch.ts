import type {
  AgentRuntimeOperations,
  AgentSnapshot,
  AgentWire,
  ModelSelection,
} from "@nodex/agent-runtime/contracts";
import { agentRuntimeModelSelectionsEqual } from "./agent-runtime-provider";
import { defineMessages } from "./i18n/messages";

export const AGENT_RUNTIME_AGENT_SWITCH_MESSAGES = defineMessages({
  unsupported: {
    id: "shared.agentRuntimeAgentSwitch.unsupported",
    defaultMessage:
      "This chat can't continue on another Agent. Start a new chat to use this model.",
  },
  starting: {
    id: "shared.agentRuntimeAgentSwitch.starting",
    defaultMessage: "Wait for the current reply to start, then choose another Agent.",
  },
  modelLocked: {
    id: "shared.agentRuntimeAgentSwitch.modelLocked",
    defaultMessage:
      "This Agent keeps its model for the whole chat. Start a new chat to use this model.",
  },
  systemPrompt: {
    id: "shared.agentRuntimeAgentSwitch.systemPrompt",
    defaultMessage:
      "This chat keeps its own system prompt, which this Agent can’t use. Start a new chat to use this model.",
  },
});
type SwitchMessage =
  (typeof AGENT_RUNTIME_AGENT_SWITCH_MESSAGES)[keyof typeof AGENT_RUNTIME_AGENT_SWITCH_MESSAGES];

type AgentRuntimeProvider = AgentRuntimeOperations["providers.read"]["output"][number];
type Projection = Pick<
  AgentSnapshot["projection"],
  "thread" | "runs" | "providerThreads" | "providerSessions"
>;
type Selection = AgentWire<ModelSelection>;

const ACTIVE_RUN_STATUSES = new Set(["preparing", "starting", "running", "waiting"]);
const isLiveSession = (session: Projection["providerSessions"][number]) =>
  session.status !== "stopped" && session.status !== "error";

/** The provider session serving the chat's current work: its active Run's, then its own. */
function conversationProviderSession(projection: Projection) {
  const activeRun = projection.runs.findLast((run) => ACTIVE_RUN_STATUSES.has(run.status));
  const providerThreadId = activeRun?.providerThreadId ?? projection.thread.activeProviderThreadId;
  const providerThread =
    projection.providerThreads.find((thread) => thread.id === providerThreadId) ??
    projection.providerThreads.find(
      (thread) => thread.appThreadId === projection.thread.id && thread.providerSessionId !== null,
    );
  const sessionId = providerThread?.providerSessionId ?? null;
  return sessionId === null
    ? (projection.providerSessions.findLast(isLiveSession) ?? null)
    : (projection.providerSessions.find((session) => session.id === sessionId) ?? null);
}

/**
 * Why a started chat cannot hand its conversation to another Agent now, or null when it can.
 * Its provider session answers from its capability. Without one, a Run that is still starting
 * cannot hand over yet; a chat with no Runs can; a finished chat can while its Agent keeps the
 * native conversation the handoff reads from, even after that Agent's process detached, and
 * before its next conversation starts after a clear or rewind.
 */
export function agentRuntimeAgentSwitchRefusal(projection: Projection): SwitchMessage | null {
  const messages = AGENT_RUNTIME_AGENT_SWITCH_MESSAGES;
  const session = conversationProviderSession(projection);
  if (session)
    return session.capabilities.sessions.supportsProviderSwitchingViaHandoff
      ? null
      : messages.unsupported;
  if (projection.runs.some((run) => ACTIVE_RUN_STATUSES.has(run.status))) return messages.starting;
  if (projection.runs.length === 0) return null;
  return projection.providerThreads.some(
    (thread) =>
      thread.id === projection.thread.activeProviderThreadId &&
      thread.appThreadId === projection.thread.id &&
      thread.providerInstanceId === projection.thread.modelSelection.instanceId &&
      (thread.nativeThreadRef !== null || thread.firstRunOrdinal === null),
  )
    ? null
    : messages.unsupported;
}

type SwitchableProvider = Pick<
  AgentRuntimeProvider,
  "instanceId" | "requiresNewThreadForModelChange" | "replacesSystemPrompt"
>;

/** Why a started chat cannot move to another model of its own Agent, or null when it can. */
export const agentRuntimeModelSwitchRefusal = (
  providers: readonly SwitchableProvider[],
  instanceId: string,
): SwitchMessage | null =>
  providers.some(
    (provider) => provider.instanceId === instanceId && provider.requiresNewThreadForModelChange,
  )
    ? AGENT_RUNTIME_AGENT_SWITCH_MESSAGES.modelLocked
    : null;

/** Why a started chat's next message cannot use this Agent and model, or null when it can. */
export function agentRuntimeSelectionRefusal(input: {
  readonly chat: {
    readonly modelSelection: Pick<Selection, "instanceId" | "model">;
    /** The chat's own system prompt, when it does not have the standard one. */
    readonly systemPrompt?: unknown;
  };
  readonly next: Pick<Selection, "instanceId" | "model">;
  /** {@link agentRuntimeAgentSwitchRefusal} for the chat. */
  readonly agentSwitchRefusal: SwitchMessage | null;
  readonly providers: readonly SwitchableProvider[];
}): SwitchMessage | null {
  const { chat, next, providers } = input;
  if (chat.modelSelection.instanceId === next.instanceId)
    return chat.modelSelection.model === next.model
      ? null
      : agentRuntimeModelSwitchRefusal(providers, next.instanceId);
  if (input.agentSwitchRefusal) return input.agentSwitchRefusal;
  return chat.systemPrompt === undefined ||
    providers.find(({ instanceId }) => instanceId === next.instanceId)?.replacesSystemPrompt
    ? null
    : AGENT_RUNTIME_AGENT_SWITCH_MESSAGES.systemPrompt;
}

/**
 * The choice a started chat's next message carries: the person's pending choice while it
 * differs from what the chat last ran, otherwise none, so the chat's own selection applies.
 */
export function agentRuntimePendingSelection(
  observed: Selection,
  pending: Selection | undefined,
): Selection | null {
  return pending && !agentRuntimeModelSelectionsEqual(observed, pending) ? pending : null;
}
