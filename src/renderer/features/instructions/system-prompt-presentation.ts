import { defineMessages, type IntlShape, type MessageDescriptor } from "@/lib/i18n";
import { isSystemPromptReady, type SavedSystemPrompt } from "../../../shared/system-prompts";

type Formatter = Pick<IntlShape, "formatMessage">;

const MESSAGES: Record<"untitled" | "standard" | "yours" | "agent" | "empty", MessageDescriptor> =
  defineMessages({
    untitled: { id: "systemPrompts.untitled", defaultMessage: "Untitled system prompt" },
    standard: {
      id: "systemPrompts.standard",
      defaultMessage: "Standard",
      description: "The system prompt a chat has unless the person chose one of their own",
    },
    yours: {
      id: "systemPrompts.receives.yours",
      defaultMessage:
        "{rest, select, both {Your prompt, with Nodex and your instructions} nodex {Your prompt, with Nodex} instructions {Your prompt, with your instructions} other {Only your prompt}}",
    },
    agent: {
      id: "systemPrompts.receives.agent",
      defaultMessage:
        "{rest, select, both {The Agent’s prompt, with Nodex and your instructions} nodex {The Agent’s prompt, with Nodex} instructions {The Agent’s prompt, with your instructions} other {Only the Agent’s prompt}}",
    },
    empty: { id: "instructions.summary.emptyText", defaultMessage: "Nothing written yet" },
  });

/** A system prompt's name, as the person reads it in their own language. */
export function systemPromptTitle({ name }: Pick<SavedSystemPrompt, "name">, intl: Formatter) {
  return name.trim() || intl.formatMessage(MESSAGES.untitled);
}

/** The name of what a chat has when no system prompt is chosen. */
export function standardSystemPromptTitle(intl: Formatter): string {
  return intl.formatMessage(MESSAGES.standard);
}

/** One line on what a chat started with it receives. */
export function systemPromptReceives(
  { main, nodex, instructions }: Pick<SavedSystemPrompt, "main" | "nodex" | "instructions">,
  intl: Formatter,
): string {
  const rest =
    nodex && instructions ? "both" : nodex ? "nodex" : instructions ? "instructions" : "none";
  return intl.formatMessage(MESSAGES[main], { rest });
}

/** One line for a system prompt's row in a list. */
export function systemPromptSummary(prompt: SavedSystemPrompt, intl: Formatter): string {
  return isSystemPromptReady(prompt)
    ? systemPromptReceives(prompt, intl)
    : intl.formatMessage(MESSAGES.empty);
}
