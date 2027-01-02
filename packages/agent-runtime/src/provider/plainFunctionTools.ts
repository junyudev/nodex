import { createHash } from "node:crypto";
import { NODEX_APP_MCP_SERVER } from "@nodex/runtime-shared/nodexAppMcp";

/**
 * Codex groups MCP tools and several of its own in `namespace` tools and names a call by namespace
 * and tool. Many services that speak the Responses API know only `function` tools and drop the
 * groups without an error. These functions write a request with one function per tool, and give
 * each call in the response its namespace back.
 */

type Json = Record<string, unknown>;

export interface NamespacedTool {
  readonly namespace: string;
  readonly name: string;
}

/** The tools one request declared, by the function name the service knows each one by. */
export type PlainTools = ReadonlyMap<string, NamespacedTool>;

/** The longest function name services accept. */
const NAME_LIMIT = 64;

/** The most functions services accept in one request. They refuse the whole request above it. */
const FUNCTION_LIMIT = 128;

const isJson = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

interface ToolGroup extends Json {
  readonly name: string;
  readonly tools: readonly Json[];
}

const isToolGroup = (tool: unknown): tool is ToolGroup =>
  isJson(tool) &&
  tool.type === "namespace" &&
  typeof tool.name === "string" &&
  Array.isArray(tool.tools) &&
  tool.tools.every(isJson);

const isToolCall = (item: unknown): item is Json & { name: string } =>
  isJson(item) &&
  (item.type === "function_call" || item.type === "custom_tool_call") &&
  typeof item.name === "string";

/**
 * `mcp__nodex_app` and `fetch` become `mcp__nodex_app__fetch`. The name depends on nothing else, so
 * a call keeps it for as long as it stays in the conversation. One that is too long, or holds a
 * character services refuse, ends in a digest that keeps it unique.
 */
export function plainToolName({ namespace, name }: NamespacedTool): string {
  const joined = `${namespace}__${name}`;
  const accepted = joined.replace(/[^\w-]/gu, "_");
  if (accepted === joined && joined.length <= NAME_LIMIT) return joined;
  const digest = createHash("sha256").update(joined).digest("hex").slice(0, 8);
  return `${accepted.slice(0, NAME_LIMIT - digest.length - 1)}_${digest}`;
}

/** What Codex writes for a namespace whose owner describes nothing. */
const saysNothing = (namespace: string, description: string) =>
  description === "" || description === `Tools in the ${namespace} namespace.`;

/** The tools of an MCP server the person added, rather than Codex's own or Nodex's. */
const isAdded = ({ name }: ToolGroup) =>
  name.startsWith("mcp__") && name !== `mcp__${NODEX_APP_MCP_SERVER}`;

/** The groups that stay as Codex declared them, because their functions would be too many. */
function groupsOverLimit(tools: readonly unknown[]): ReadonlySet<string> {
  const groups = tools.filter(isToolGroup);
  let room = FUNCTION_LIMIT - (tools.length - groups.length);
  const over = new Set<string>();
  for (const group of [
    ...groups.filter((group) => !isAdded(group)),
    ...groups.filter((group) => isAdded(group)),
  ]) {
    if (group.tools.length > room) over.add(group.name);
    else room -= group.tools.length;
  }
  return over;
}

/** Codex's web search, which the service runs, and the record of each search in the conversation. */
const isWebSearch = (entry: unknown) =>
  isJson(entry) && (entry.type === "web_search" || entry.type === "web_search_call");

/**
 * Declares a request's grouped tools as functions. A model outside `webSearchModels` also gets no
 * web search, nor the record of searches another model made earlier in the conversation, because a
 * service that does not know them can refuse the whole request.
 */
export function toPlainRequest(
  request: Json,
  webSearchModels: readonly string[],
): {
  readonly request: Json;
  readonly tools: PlainTools;
} {
  const searches = webSearchModels.some((model) => model === request.model);
  const known = (entries: unknown): readonly unknown[] | undefined =>
    Array.isArray(entries) ? entries.filter((entry) => searches || !isWebSearch(entry)) : undefined;
  const declared = known(request.tools);
  const input = known(request.input);
  const tools = new Map<string, NamespacedTool>();
  const over = groupsOverLimit(declared ?? []);
  const declare = (tool: unknown): unknown[] => {
    if (!isToolGroup(tool) || over.has(tool.name)) return [tool];
    const namespace = tool.name;
    const shared = typeof tool.description === "string" ? tool.description.trim() : "";
    return tool.tools.map((member, index) => {
      const reference = { namespace, name: String(member.name) };
      const name = plainToolName(reference);
      tools.set(name, reference);
      if (index > 0 || saysNothing(namespace, shared)) return { ...member, name };
      // A group's description has no place of its own among functions, so its first tool carries it.
      const own = typeof member.description === "string" ? member.description : "";
      return { ...member, name, description: `${own}\n\nAll ${namespace} tools: ${shared}`.trim() };
    });
  };
  const rename = (item: unknown): unknown => {
    if (!isToolCall(item) || typeof item.namespace !== "string") return item;
    const { namespace, ...call } = item;
    if (namespace === "" || over.has(namespace)) return item;
    return { ...call, name: plainToolName({ namespace, name: item.name }) };
  };
  return {
    request: {
      ...request,
      ...(declared ? { tools: declared.flatMap(declare) } : {}),
      ...(input ? { input: input.map(rename) } : {}),
    },
    tools,
  };
}

/** One line of a response stream, with the tool calls it carries named the way Codex named them. */
export function restoreToolCalls(line: string, tools: PlainTools): string {
  if (!line.startsWith("data:") || !/"(?:function|custom_tool)_call"/u.test(line)) return line;
  let event: unknown;
  try {
    event = JSON.parse(line.slice("data:".length));
  } catch {
    return line;
  }
  if (!isJson(event)) return line;
  const response = isJson(event.response) ? event.response : undefined;
  let restored = false;
  for (const item of [event.item, ...(Array.isArray(response?.output) ? response.output : [])]) {
    if (!isToolCall(item)) continue;
    // Some gateways split `mcp__server__tool` themselves, which breaks a shortened name.
    const split = typeof item.namespace === "string" && item.namespace !== "";
    const tool = tools.get(split ? `${String(item.namespace)}__${item.name}` : item.name);
    if (!tool) continue;
    Object.assign(item, tool);
    restored = true;
  }
  return restored ? `data: ${JSON.stringify(event)}` : line;
}
