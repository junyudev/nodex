import type { AgentTurnItem } from "@nodex/agent-runtime/contracts";

const NODEX_APP_SERVER = /^nodex[-_ ]?app$/iu;
/**
 * Runtime execution plumbing: model listing and task polling explain nothing a delegated
 * task row does not already show, so these calls never reach the transcript.
 */
const HIDDEN_TASK_TOOLS = new Set(["list_agent_models", "task_status", "task_wait"]);
/** Calls whose effect stands on its own, a task's row or the Turn's steps, unless they failed. */
const SHOWN_BY_EFFECT_TOOLS = new Set(["delegate_task", "task_cancel", "update_steps"]);

/**
 * Providers spell application tools differently (Claude `mcp__server__tool`, Codex
 * `server.tool`); presentation keys on one namespace and the bare tool name.
 */
export function parseAgentRuntimeToolName(toolName: string | null): {
  readonly namespace: string | null;
  readonly tool: string;
} {
  const name = toolName?.trim() || "Tool";
  const qualified = /^mcp__(.+?)__(.+)$/u.exec(name);
  const dot = name.indexOf(".");
  const [namespace, tool] = qualified
    ? [qualified[1]!, qualified[2]!]
    : dot > 0 && dot < name.length - 1
      ? [name.slice(0, dot), name.slice(dot + 1)]
      : [null, name];
  return {
    namespace:
      namespace === null ? null : NODEX_APP_SERVER.test(namespace) ? "nodex_app" : namespace,
    tool,
  };
}

/** Whether a transcript leaves this call out, since another row already says what it did. */
export function isAgentRuntimeToolHidden(
  item: Pick<Extract<AgentTurnItem, { type: "dynamic_tool" }>, "toolName" | "status">,
): boolean {
  const { namespace, tool } = parseAgentRuntimeToolName(item.toolName);
  if (namespace !== "nodex_app") return false;
  return (
    HIDDEN_TASK_TOOLS.has(tool) || (SHOWN_BY_EFFECT_TOOLS.has(tool) && item.status !== "failed")
  );
}
