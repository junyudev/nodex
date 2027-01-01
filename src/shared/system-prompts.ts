import { z } from "zod";
import { createUuidV7 } from "./uuid-v7.ts";

/** Room for the longest main prompts Agents ship with, several times over. */
export const SYSTEM_PROMPT_TEXT_MAX_LENGTH = 64_000;
export const SYSTEM_PROMPT_NAME_MAX_LENGTH = 120;
export const SYSTEM_PROMPTS_MAX_COUNT = 32;

const text = z.string().max(SYSTEM_PROMPT_TEXT_MAX_LENGTH);
const receives = {
  /** Whether a chat has Nodex's tools and the guidance for using them. */
  nodex: z.boolean(),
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
});
export type ChatSystemPrompt = z.infer<typeof ChatSystemPromptSchema>;

/** A new one is the person's own words in place of the Agent's; the rest stays until turned off. */
export function newSystemPrompt(): SavedSystemPrompt {
  return {
    id: createUuidV7(),
    name: "",
    main: "yours",
    text: "",
    nodex: true,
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

/** The copy a chat starts with, under the name the person reads it by. */
export function chatSystemPrompt(
  { main, text, nodex, instructions }: SavedSystemPrompt,
  name: string,
): ChatSystemPrompt {
  return { name, text: main === "yours" ? text : null, nodex, instructions };
}
