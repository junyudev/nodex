import { useQuery, type QueryClient } from "@tanstack/react-query";
import { agentGuidanceSaved } from "@/features/instructions/use-agent-guidance";
import { getIntl, useIntl } from "@/lib/i18n";
import {
  isModSystemPromptId,
  systemPromptOptions,
  type ModSystemPromptEntry,
  type SystemPromptOption,
} from "../../shared/system-prompts";
import { agentRuntimeSettingsQueryOptions } from "./agent-runtime-settings";
import { modSystemPromptsQueryOptions } from "./plugin-app-adapter";

const NO_MOD_PROMPTS: readonly ModSystemPromptEntry[] = [];

/** Every system prompt a chat in a Project can start with, as the person edits them. */
export function useSystemPromptOptions(
  projectId: string | null,
  enabled = true,
): {
  /** The person's own, then the ones their Mods bring, which join once they are read. */
  readonly options: readonly SystemPromptOption[];
  readonly ready: boolean;
  /** Whether the ones Mods bring are still being read, and why they couldn't be. */
  readonly fromMods: { readonly pending: boolean; readonly error: string | null };
} {
  const intl = useIntl();
  const { data: settings } = useQuery({ ...agentRuntimeSettingsQueryOptions(), enabled });
  const mods = useQuery({ ...modSystemPromptsQueryOptions(projectId), enabled });
  return {
    options: settings
      ? systemPromptOptions(settings.systemPrompts, mods.data ?? NO_MOD_PROMPTS, intl)
      : [],
    ready: settings !== undefined,
    fromMods: { pending: mods.isPending, error: mods.error?.message ?? null },
  };
}

/**
 * The system prompt chosen for a chat about to start, as its composer shows it: the person's last
 * edits are saved first, and the ones Mods bring are read when one of them is named. A choice that
 * is no longer there counts as none.
 */
export async function readChosenSystemPrompt(
  client: QueryClient,
  projectId: string | null,
  chosenId: string | undefined,
): Promise<SystemPromptOption | undefined> {
  if (chosenId === undefined) return undefined;
  await agentGuidanceSaved(client);
  const { systemPrompts } = await client.ensureQueryData(agentRuntimeSettingsQueryOptions());
  const fromMods = isModSystemPromptId(chosenId)
    ? await client.ensureQueryData(modSystemPromptsQueryOptions(projectId))
    : NO_MOD_PROMPTS;
  return systemPromptOptions(systemPrompts, fromMods, getIntl()).find(({ id }) => id === chosenId);
}
