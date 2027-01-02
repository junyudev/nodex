import { z } from "zod";
import { NODEX_PLUGIN_NAMESPACE } from "../agent-plugins/types";
import { modSystemPromptId } from "../system-prompts";
import type { ModManifest } from "./manifest";

/** The result metadata with which a command opens a new chat. */
export const MOD_NEW_CHAT_RESULT = `${NODEX_PLUGIN_NAMESPACE}/new-chat`;

/** What a Mod asks for, in a command's result or from a view. */
const modNewChatRequest = z.strictObject({
  /** The id of one of the Mod's own system prompts. */
  systemPrompt: z.string().max(128).optional(),
  message: z.string().max(20_000).optional(),
});

/** A new chat a Mod prepared. The person reads it, changes it and sends it. */
export interface ModNewChat {
  readonly systemPromptId?: string;
  readonly message: string;
}

/** Reads what a Mod asks for. It can choose only a system prompt it brings itself. */
export function readModNewChat(
  pluginId: string,
  mod: Pick<ModManifest, "systemPrompts"> | null,
  value: unknown,
):
  | { readonly status: "read"; readonly chat: ModNewChat }
  | { readonly status: "rejected"; readonly message: string } {
  const request = modNewChatRequest.safeParse(value);
  if (!request.success)
    return { status: "rejected", message: "A new chat takes a systemPrompt id and a message." };
  const { systemPrompt, message = "" } = request.data;
  if (systemPrompt === undefined) return { status: "read", chat: { message: message.trim() } };
  if (!mod?.systemPrompts.some(({ id }) => id === systemPrompt))
    return { status: "rejected", message: `The Mod has no system prompt "${systemPrompt}".` };
  return {
    status: "read",
    chat: {
      systemPromptId: modSystemPromptId(pluginId, systemPrompt),
      message: message.trim(),
    },
  };
}
