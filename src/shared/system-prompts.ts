import { z } from "zod";
import type { PluginAppPresentation } from "./agent-plugins/app-binding";
import { defineMessages, type MessageIntl } from "./i18n/messages";
import { localizeModContribution, resolveModLocalization } from "./mods/localize";
import type { ModSystemPrompt } from "./mods/manifest";
import type { ModLocalizations } from "./mods/mod-localizations";
import {
  SYSTEM_PROMPT_NAME_MAX_LENGTH,
  SYSTEM_PROMPT_TEXT_MAX_LENGTH,
} from "./system-prompt-limits";
import { createUuidV7 } from "./uuid-v7.ts";

export const SYSTEM_PROMPTS_MAX_COUNT = 32;

const text = z.string().max(SYSTEM_PROMPT_TEXT_MAX_LENGTH);
const receives = {
  /** Whether a chat has Nodex's tools and the guidance for using them. */
  nodex: z.boolean(),
  /** Whether a chat has the skills and tools of the person's Mods. */
  mods: z.boolean(),
  /** Whether a chat reads Your instructions and files such as CLAUDE.md and AGENTS.md. */
  instructions: z.boolean(),
};

/** A system prompt the person keeps to start chats with. */
export const SavedSystemPromptSchema = z.strictObject({
  id: z.string().min(1).max(128),
  name: z.string().max(SYSTEM_PROMPT_NAME_MAX_LENGTH),
  /** Whose main prompt the Agent starts from. */
  main: z.enum(["agent", "yours"]),
  /** The person's main prompt, kept while the Agent's own is chosen. */
  text,
  ...receives,
});
export type SavedSystemPrompt = z.infer<typeof SavedSystemPromptSchema>;

/** In the order the person keeps them. */
export const SavedSystemPromptsSchema = z
  .array(SavedSystemPromptSchema)
  .max(SYSTEM_PROMPTS_MAX_COUNT)
  .refine((list) => new Set(list.map(({ id }) => id)).size === list.length, {
    message: "System prompt ids must be unique.",
  });

/** What a chat keeps of the system prompt it started with: its words, never a link to the saved one. */
export const ChatSystemPromptSchema = z.strictObject({
  name: z.string().trim().min(1).max(SYSTEM_PROMPT_NAME_MAX_LENGTH),
  /** Replaces the Agent's own main prompt; null keeps the Agent's. */
  text: text.nullable(),
  ...receives,
  /** The Mod that brought it. The chat has that Mod's skills and tools even without `mods`. */
  mod: z.strictObject({ id: z.string().min(1).max(512), name: z.string().min(1) }).optional(),
});
export type ChatSystemPrompt = z.infer<typeof ChatSystemPromptSchema>;

/** How the Mod that brings a system prompt is shown, and where its page is. */
export type SystemPromptMod = Pick<PluginAppPresentation, "logoUrl" | "logoDarkUrl" | "target">;

/** One a Mod brings, as Main lists it for a Project. */
export interface ModSystemPromptEntry extends ModSystemPrompt {
  readonly pluginId: string;
  readonly pluginName: string;
  readonly localizations?: ModLocalizations;
  readonly presentation: SystemPromptMod;
}

/** A system prompt a chat can start with: the person's own, or one a Mod brings. */
export interface SystemPromptOption {
  /** What a draft, a launch or an Agent names it by. */
  readonly id: string;
  /** The copy a chat started with it keeps. */
  readonly prompt: ChatSystemPrompt;
  /** The Mod that brings it; absent for the person's own. */
  readonly from?: SystemPromptMod;
}

const UNTITLED = defineMessages({
  name: { id: "systemPrompts.untitled", defaultMessage: "Untitled system prompt" },
});

/** A system prompt's name, as the person reads it in their own language. */
export const systemPromptTitle = ({ name }: { readonly name: string }, intl: MessageIntl): string =>
  name.trim() || intl.formatMessage(UNTITLED.name);

/** A new one is the person's own words in place of the Agent's; the rest stays until turned off. */
export function newSystemPrompt(): SavedSystemPrompt {
  return {
    id: createUuidV7(),
    name: "",
    main: "yours",
    text: "",
    nodex: true,
    mods: true,
    instructions: true,
  };
}

/** Whether a chat can start on it: one that replaces the Agent's prompt needs words to replace it. */
export function isSystemPromptReady({
  main,
  text,
}: Pick<SavedSystemPrompt, "main" | "text">): boolean {
  return main === "agent" || text.trim() !== "";
}

/** Whether the person has yet to write anything in it. */
export function isSystemPromptBlank(prompt: SavedSystemPrompt): boolean {
  return prompt.name.trim() === "" && !isSystemPromptReady(prompt);
}

function savedOption(saved: SavedSystemPrompt, intl: MessageIntl): SystemPromptOption {
  const { id, main, text, nodex, mods, instructions } = saved;
  return {
    id,
    prompt: {
      name: systemPromptTitle(saved, intl),
      text: main === "yours" ? text : null,
      nodex,
      mods,
      instructions,
    },
  };
}

/** What a Mod's system prompt is named by. A saved one is named by its UUID, so the two never meet. */
export const modSystemPromptId = (pluginId: string, id: string) => `${pluginId}/${id}`;
export const isModSystemPromptId = (id: string) => id.includes("/");

function modOption(entry: ModSystemPromptEntry, intl: MessageIntl): SystemPromptOption {
  const { pluginId, pluginName, localizations, presentation } = entry;
  const { id, text, nodex, mods, instructions } = entry;
  return {
    id: modSystemPromptId(pluginId, id),
    prompt: {
      name: localizeModContribution(localizations, intl.locale, "systemPrompts", entry),
      text,
      nodex,
      mods,
      instructions,
      mod: {
        id: pluginId,
        name:
          resolveModLocalization(localizations, intl.locale, ({ displayName }) => displayName) ??
          pluginName,
      },
    },
    from: presentation,
  };
}

/** Every system prompt a chat can start with now: the person's in their order, then the Mods'. */
export const systemPromptOptions = (
  saved: readonly SavedSystemPrompt[],
  fromMods: readonly ModSystemPromptEntry[],
  intl: MessageIntl,
): readonly SystemPromptOption[] => [
  ...saved.filter(isSystemPromptReady).map((prompt) => savedOption(prompt, intl)),
  ...fromMods.map((entry) => modOption(entry, intl)),
];

/** The one with this id, or else the only one with this name in any letter case. */
export function namedSystemPrompt(
  options: readonly SystemPromptOption[],
  reference: string,
): SystemPromptOption | undefined {
  const byId = options.find(({ id }) => id === reference);
  if (byId) return byId;
  const name = reference.trim().toLowerCase();
  const named = options.filter(({ prompt }) => prompt.name.toLowerCase() === name);
  return named.length === 1 ? named[0] : undefined;
}

/** The system prompt a new chat is set to start on. */
export interface StartingSystemPrompt {
  readonly option: SystemPromptOption;
  /** Chosen for this chat, rather than what the person starts the Project's chats with. */
  readonly chosen: boolean;
}

/**
 * What a new chat starts on: the one chosen for it, or else what the person starts the Project's
 * chats with. Null chooses the standard one; a choice that is no longer there counts as none.
 */
export function startingSystemPrompt(
  options: readonly SystemPromptOption[],
  chosenId: string | null | undefined,
  projectDefaultId: string | undefined,
): StartingSystemPrompt | null {
  if (chosenId === null) return null;
  const find = (id: string | undefined) =>
    id === undefined ? undefined : options.find((option) => option.id === id);
  const chosen = find(chosenId);
  if (chosen) return { option: chosen, chosen: true };
  const option = find(projectDefaultId);
  return option ? { option, chosen: false } : null;
}

/**
 * Whether a chat with this Agent starts on it. One chosen for the chat always counts, so an Agent
 * that can't use it is refused; a Project's gives way to the Agent instead.
 */
export const startsOn = (
  starting: StartingSystemPrompt | null,
  agent: { readonly replacesSystemPrompt?: boolean | undefined } | undefined,
): SystemPromptOption | null =>
  starting && (starting.chosen || !agent || agent.replacesSystemPrompt) ? starting.option : null;

/** The person's own copy of a system prompt, to edit as they like. */
export const ownSystemPrompt = ({ prompt }: SystemPromptOption): SavedSystemPrompt => ({
  ...newSystemPrompt(),
  name: prompt.name,
  main: prompt.text === null ? "agent" : "yours",
  text: prompt.text ?? "",
  nodex: prompt.nodex,
  mods: prompt.mods,
  instructions: prompt.instructions,
});
