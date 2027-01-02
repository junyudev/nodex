/**
 * Nodex tools a Mod's code may call when its `mod.json` declares them. Each one runs on the
 * person's authority rather than an Agent turn, so a tool joins this list only once it has an
 * executor that needs no turn. The person approves the declared tools when they review the Mod.
 *
 * - `get_usage_history`: how much the person's Agents were used.
 * - `write_text`: asks the person's small model to write something. It uses their plan, and what
 *   the Mod asks goes to that model's provider.
 */
export const MOD_NODEX_TOOLS = ["get_usage_history", "write_text"] as const;

export type ModNodexToolName = (typeof MOD_NODEX_TOOLS)[number];

export const isModNodexTool = (name: string): name is ModNodexToolName =>
  (MOD_NODEX_TOOLS as readonly string[]).includes(name);

/** Requests a Mod view sends Nodex beyond the MCP Apps protocol. */
export const MOD_VIEW_METHODS = {
  /** `{ name, arguments? }` → MCP `CallToolResult`, for a Nodex tool the Mod declares. */
  callNodexTool: "app.jyu.nodex/tools/call",
  /** `{ image: pngDataUrl } | { text }` → `{}`. */
  writeClipboard: "app.jyu.nodex/clipboard/write",
  /** `{ dataUrl } | { text }, suggestedName, mimeType?` → `{ status: "saved" | "cancelled" }`. */
  saveFile: "app.jyu.nodex/files/save",
  /** `{ access: "agent-history", granted }` → `{ access }`, after Nodex asks the person. */
  setAccess: "app.jyu.nodex/access/set",
  /** `{ message, tone? }` → `{}`. One line that goes away; a view shows one at a time. */
  showToast: "app.jyu.nodex/toast/show",
  /** `{ systemPrompt?, message? }` → `{}`. Opens a new chat that the person then sends. */
  startChat: "app.jyu.nodex/chats/new",
} as const;

export const MOD_TOAST_TONES = ["info", "success", "warning", "danger"] as const;
export type ModToastTone = (typeof MOD_TOAST_TONES)[number];
