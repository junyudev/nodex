import { MOD_VIEW_METHODS } from "../../../src/shared/mods/nodex-tools";
import type { ModToastTone } from "../../../src/shared/mods/nodex-tools";
import { request } from "./connection";

/** What a view can ask Nodex to do. Each one works the same wherever the view is open. */

interface ToolResult {
  readonly content?: readonly { readonly type: string; readonly text?: string }[];
  readonly structuredContent?: unknown;
  readonly isError?: boolean;
}

/** A tool's structured content, or else its text, read as JSON when it is JSON. */
function toolValue(result: unknown): unknown {
  const { content = [], structuredContent, isError } = (result ?? {}) as ToolResult;
  const text = content
    .flatMap((part) => (part.type === "text" ? [part.text ?? ""] : []))
    .join("\n");
  if (isError) throw new Error(text || "The tool failed.");
  if (structuredContent !== undefined) return structuredContent;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** Calls a tool on the view's own `server` and returns its value. */
export async function callTool<Value = unknown>(name: string, args: object = {}): Promise<Value> {
  return toolValue(await request("tools/call", { name, arguments: args })) as Value;
}

/** Calls a Nodex tool that the Mod declares under `nodex`. */
export async function callNodex<Value = unknown>(name: string, args: object = {}): Promise<Value> {
  return toolValue(
    await request(MOD_VIEW_METHODS.callNodexTool, { name, arguments: args }),
  ) as Value;
}

/** Sends a message to the chat this view is beside. */
export async function sendMessage(text: string): Promise<void> {
  await request("ui/message", { role: "user", content: [{ type: "text", text }] });
}

/**
 * Opens a new chat with one of the Mod's own system prompts chosen, a message written, or both.
 * The person sends it.
 */
export async function startChat(
  chat: { readonly systemPrompt?: string; readonly message?: string } = {},
): Promise<void> {
  await request(MOD_VIEW_METHODS.startChat, chat);
}

export async function copyText(text: string): Promise<void> {
  await request(MOD_VIEW_METHODS.writeClipboard, { text });
}

/** Asks the person where to save a file. Resolves to whether they saved it. */
export async function saveFile(file: {
  readonly name: string;
  readonly text?: string;
  readonly dataUrl?: string;
  readonly mimeType?: string;
}): Promise<boolean> {
  const { name, ...content } = file;
  const result = await request(MOD_VIEW_METHODS.saveFile, { ...content, suggestedName: name });
  return (result as { readonly status?: string }).status === "saved";
}

/** Opens an `https:` or `nodex:` address. Prefer a Link, or `href` on an Item. */
export async function openLink(href: string): Promise<void> {
  await request("ui/open-link", { url: href });
}

/** Shows one short line that goes away. A new one replaces the last. */
export function toast(message: string, options: { readonly tone?: ModToastTone } = {}): void {
  void request(MOD_VIEW_METHODS.showToast, { message, ...options }).catch(() => undefined);
}

/** Asks the person for access to something Nodex keeps private. Resolves to the answer. */
export async function requestAccess(access: "agent-history"): Promise<boolean> {
  const result = await request(MOD_VIEW_METHODS.setAccess, { access, granted: true });
  return (result as { readonly access?: unknown }).access === "granted";
}
