import { z } from "zod";

/** Room for the longest main prompts Agents ship with, several times over. */
export const SYSTEM_PROMPT_TEXT_MAX_LENGTH = 64_000;
export const SYSTEM_PROMPT_NAME_MAX_LENGTH = 120;

/** What a draft, a launch or an Agent names a system prompt by: a saved one's UUID, or a Mod's. */
export const SystemPromptIdSchema = z.string().min(1).max(512);
