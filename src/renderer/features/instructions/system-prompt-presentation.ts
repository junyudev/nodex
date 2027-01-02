import { defineMessage, defineMessages, type IntlShape } from "@/lib/i18n";
import {
  isSystemPromptReady,
  type ChatSystemPrompt,
  type SavedSystemPrompt,
} from "../../../shared/system-prompts";

export const MODS_TITLE = defineMessage({ id: "systemPrompts.mods", defaultMessage: "Mods" });
const MESSAGES = defineMessages({
  standard: {
    id: "systemPrompts.standard",
    defaultMessage: "Standard",
    description: "The system prompt a chat has unless the person chose another one",
  },
  instructions: {
    id: "systemPrompts.receives.instructions",
    defaultMessage: "your instructions",
  },
  empty: { id: "instructions.summary.emptyText", defaultMessage: "Nothing written yet" },
});

/** The name of what a chat has when no system prompt is chosen. */
export const standardSystemPromptTitle = (intl: Pick<IntlShape, "formatMessage">): string =>
  intl.formatMessage(MESSAGES.standard);

/** One line on what a chat started with it receives. */
export function systemPromptReceives(
  {
    text,
    nodex,
    mods,
    instructions,
    mod,
  }: Pick<ChatSystemPrompt, "text" | "nodex" | "mods" | "instructions"> & {
    readonly mod?: Pick<NonNullable<ChatSystemPrompt["mod"]>, "name"> | undefined;
  },
  intl: Pick<IntlShape, "formatMessage" | "formatList">,
): string {
  const main = {
    main: text === null ? ("agent" as const) : mod ? ("mod" as const) : ("yours" as const),
    mod: mod?.name ?? "",
  };
  const rest = [
    ...(nodex ? ["Nodex"] : []),
    ...(mods ? [intl.formatMessage(MODS_TITLE)] : []),
    // A Mod's skills and tools come with its prompt, even where other Mods' stay out.
    ...(!mods && mod && text === null ? [mod.name] : []),
    ...(instructions ? [intl.formatMessage(MESSAGES.instructions)] : []),
  ];
  return rest.length === 0
    ? intl.formatMessage(
        {
          id: "systemPrompts.receives.only",
          defaultMessage:
            "{main, select, yours {Only your prompt} mod {Only what {mod} brings} other {Only the Agent’s prompt}}",
          description: "What a chat receives when nothing is added to its main prompt",
        },
        main,
      )
    : intl.formatMessage(
        {
          id: "systemPrompts.receives.with",
          defaultMessage:
            "{main, select, yours {Your prompt} mod {From {mod}} other {The Agent’s prompt}}, with {rest}",
          description:
            "What a chat receives; {rest} is a list such as “Nodex, Mods, and your instructions”",
        },
        { ...main, rest: intl.formatList(rest, { type: "conjunction" }) },
      );
}

/** One line for the row of a system prompt the person keeps. */
export const systemPromptSummary = (
  prompt: SavedSystemPrompt,
  intl: Pick<IntlShape, "formatMessage" | "formatList">,
): string =>
  isSystemPromptReady(prompt)
    ? systemPromptReceives({ ...prompt, text: prompt.main === "yours" ? prompt.text : null }, intl)
    : intl.formatMessage(MESSAGES.empty);
