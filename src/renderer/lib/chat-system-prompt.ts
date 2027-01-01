import type { QueryClient } from "@tanstack/react-query";
import { systemPromptTitle } from "@/features/instructions/system-prompt-presentation";
import { getIntl } from "@/lib/i18n";
import {
  chatSystemPrompt,
  isSystemPromptReady,
  type ChatSystemPrompt,
} from "../../shared/system-prompts";
import { agentRuntimeSettingsQueryOptions } from "./agent-runtime-settings";

/**
 * The words a chat starts with for the system prompt chosen in its composer. A prompt the person
 * has since deleted or emptied leaves the standard one, as the composer shows.
 */
export async function readChatSystemPrompt(
  client: QueryClient,
  systemPromptId: string | undefined,
): Promise<ChatSystemPrompt | undefined> {
  if (systemPromptId === undefined) return undefined;
  const { systemPrompts } = await client.ensureQueryData(agentRuntimeSettingsQueryOptions());
  const saved = systemPrompts.find(({ id }) => id === systemPromptId);
  return saved && isSystemPromptReady(saved)
    ? chatSystemPrompt(saved, systemPromptTitle(saved, getIntl()))
    : undefined;
}
