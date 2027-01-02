import { useQuery, type QueryClient } from "@tanstack/react-query";
import { agentGuidanceSaved } from "@/features/instructions/use-agent-guidance";
import { getIntl, useIntl } from "@/lib/i18n";
import {
  isModSystemPromptId,
  startingSystemPrompt,
  systemPromptOptions,
  type ModSystemPromptEntry,
  type StartingSystemPrompt,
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
  /** What the person starts this Project's chats with, if not the standard one. */
  readonly projectDefaultId: string | undefined;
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
    projectDefaultId: projectId === null ? undefined : settings?.projectSystemPrompts[projectId],
  };
}

/**
 * What a chat about to start will start on, as its composer shows it: the person's last edits are
 * saved first, and the ones Mods bring are read only when the answer can be one of them.
 */
export async function readStartingSystemPrompt(
  client: QueryClient,
  projectId: string | null,
  chosenId: string | null | undefined,
): Promise<StartingSystemPrompt | null> {
  if (chosenId === null) return null;
  await agentGuidanceSaved(client);
  const { systemPrompts, projectSystemPrompts } = await client.ensureQueryData(
    agentRuntimeSettingsQueryOptions(),
  );
  const projectDefaultId = projectId === null ? undefined : projectSystemPrompts[projectId];
  const startingWith = (fromMods: readonly ModSystemPromptEntry[]) =>
    startingSystemPrompt(
      systemPromptOptions(systemPrompts, fromMods, getIntl()),
      chosenId,
      projectDefaultId,
    );
  const own = startingWith(NO_MOD_PROMPTS);
  const namesMods = [chosenId, projectDefaultId].some(
    (id) => id !== undefined && isModSystemPromptId(id),
  );
  return own?.chosen || !namesMods
    ? own
    : startingWith(await client.ensureQueryData(modSystemPromptsQueryOptions(projectId)));
}
