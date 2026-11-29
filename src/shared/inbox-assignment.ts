import { isAutomaticInboxAgentChoice, type InboxAgentChoice } from "./inbox";
import type { AgentSelection } from "./work-graph";

/*
 * What a message's sender chose to do its work, kept as its Page's Agent Assignee, and how the
 * Inbox reads it back. Only the Inbox's work after startup uses these, so they stay apart from
 * the Inbox contract Main loads before its first window.
 */

/** An Agent assignment as the Inbox runs it, at the model's own speed. */
export const inboxAgentChoiceOf = (selection: AgentSelection): InboxAgentChoice => ({
  instanceId: selection.instanceId,
  model: selection.model,
  reasoningEffort: selection.effort,
  serviceTier: null,
});

/**
 * A choice as an Agent assignment, which names an exact Agent and model; null for a choice that
 * leaves either to Nodex. An assignment carries no speed, so its chat runs at the model's own.
 */
export const agentSelectionOfInboxChoice = (choice: InboxAgentChoice): AgentSelection | null =>
  isAutomaticInboxAgentChoice(choice) || !choice.instanceId || !choice.model
    ? null
    : { instanceId: choice.instanceId, model: choice.model, effort: choice.reasoningEffort };

/**
 * What the messages of one decision were assigned to do their work: the newest assigned
 * message's Agent, so a group follows the latest choice its sender made. Null when none is.
 */
export const inboxAssignedAgent = (
  messages: readonly {
    readonly pageId: string;
    readonly submittedAt: string;
    readonly agent: AgentSelection | null;
  }[],
): AgentSelection | null => {
  let newest: (typeof messages)[number] | null = null;
  for (const message of messages) {
    if (!message.agent) continue;
    if (
      !newest ||
      message.submittedAt > newest.submittedAt ||
      (message.submittedAt === newest.submittedAt && message.pageId > newest.pageId)
    )
      newest = message;
  }
  return newest?.agent ?? null;
};
