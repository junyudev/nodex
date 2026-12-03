import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { parseSync, Visitor } from "oxc-parser";

const MAX_ROLLOUT_FILES = 16;
const MAX_ROLLOUT_BYTES = 8 * 1024 * 1024;

// Allow tool search, a skill read, and one follow-up lookup before Browser setup.
export const MAX_BROWSER_DISCOVERY_TOOL_CALLS = 3;

export interface PaidAgentRolloutTurnContext {
  readonly turnId: string | null;
  readonly model: string | null;
  readonly effort: string | null;
}

export interface PaidAgentRolloutToolCall {
  readonly type: string;
  readonly name: string | null;
  readonly server: string | null;
  readonly tool: string | null;
  readonly status: string | null;
}

export interface PaidAgentRolloutEvidence {
  readonly threadId: string;
  readonly modelProvider: string | null;
  readonly turnContexts: readonly PaidAgentRolloutTurnContext[];
  readonly toolCalls: readonly PaidAgentRolloutToolCall[];
  readonly malformedLineCount: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const stringOrNull = (value: unknown): string | null => (typeof value === "string" ? value : null);

const listRolloutFiles = async (directory: string): Promise<string[]> => {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const candidate = path.join(directory, entry.name);
      if (entry.isDirectory()) return await listRolloutFiles(candidate);
      return entry.isFile() && entry.name.endsWith(".jsonl") ? [candidate] : [];
    }),
  );
  return nested.flat();
};

const parseJsonLines = (
  contents: string,
): { records: Record<string, unknown>[]; malformed: number } => {
  const records: Record<string, unknown>[] = [];
  let malformed = 0;
  for (const line of contents.split("\n")) {
    if (!line.trim()) continue;
    try {
      const value: unknown = JSON.parse(line);
      if (isRecord(value)) records.push(value);
      else malformed += 1;
    } catch {
      malformed += 1;
    }
  }
  return { records, malformed };
};

const namedResponseCalls = [
  "function_call",
  "tool_search_call",
  "local_shell_call",
  "web_search_call",
  "image_generation_call",
] as const;

const isToolCallPayload = (payload: Record<string, unknown>): boolean => {
  const type = stringOrNull(payload.type);
  if (!type || type.endsWith("_output")) return false;
  return type.includes("tool_call") || namedResponseCalls.some((kind) => kind === type);
};

/** What each call before Browser setup did, in allowlisted categories without arguments. */
type DiscoveryStep = "tool_search" | "skill_read" | "js" | "shell" | "resource_probe" | "other";

interface BrowserDiscoveryClassification {
  readonly toolCallsBeforeFirstBrowserJs: number | null;
  readonly stepsBeforeSetup: readonly DiscoveryStep[];
  readonly toolKinds: readonly string[];
  readonly browserSkillReadOrInvoked: boolean;
  readonly forbiddenProbe: boolean;
  readonly reportedPageTokenAndFinalMarker: boolean;
}

const readCallArguments = (value: unknown): Record<string, unknown> => {
  if (isRecord(value)) return value;
  if (typeof value !== "string") return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

const isBrowserSetup = (code: string): boolean => {
  const { program, errors } = parseSync("browser-discovery.mjs", code);
  if (errors.length > 0) return false;
  let importsClient = false;
  let callsSetup = false;
  new Visitor({
    ImportExpression(node) {
      const source = code.slice(node.source.start, node.source.end);
      importsClient ||= /(?:^|[/'"`])browser-client\.mjs['"`]/u.test(source);
    },
    CallExpression({ callee }) {
      if (callee.type === "Identifier") callsSetup ||= callee.name === "setupBrowserRuntime";
      if (callee.type === "MemberExpression" && callee.property.type === "Identifier") {
        callsSetup ||= callee.property.name === "setupBrowserRuntime";
      }
    },
  }).visit(program);
  return importsClient && callsSetup;
};

type CodeModeArguments = {
  readonly literals: readonly string[];
  readonly commands: readonly string[];
  readonly resourceProbe: boolean;
};

const literalText = (node: unknown): string | null => {
  if (!isRecord(node)) return null;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  if (
    node.type !== "TemplateLiteral" ||
    !Array.isArray(node.expressions) ||
    node.expressions.length > 0 ||
    !Array.isArray(node.quasis)
  )
    return null;
  return node.quasis
    .map((quasi) => (isRecord(quasi) && isRecord(quasi.value) ? quasi.value.cooked : null))
    .map((cooked) => (typeof cooked === "string" ? cooked : ""))
    .join("");
};

/** Code mode runs nested tool calls from one script, so their arguments are its string literals. */
const codeModeArguments = (script: string): CodeModeArguments => {
  const literals: string[] = [];
  const commands: string[] = [];
  const { program, errors } = parseSync("code-mode.mjs", script);
  if (errors.length === 0) {
    new Visitor({
      Literal(node) {
        const text = literalText(node);
        if (text !== null) literals.push(text);
      },
      TemplateLiteral(node) {
        const text = literalText(node);
        if (text !== null) literals.push(text);
      },
      Property(node) {
        const key =
          node.key.type === "Identifier"
            ? node.key.name
            : node.key.type === "Literal"
              ? String(node.key.value)
              : null;
        const text = literalText(node.value);
        if (text !== null && (key === "cmd" || key === "command")) commands.push(text);
      },
    }).visit(program);
  }
  return {
    literals,
    commands,
    resourceProbe: /(?:list_mcp_resources|list_mcp_resource_templates|read_mcp_resource)/u.test(
      script,
    ),
  };
};

const shellTools = new Set([
  "exec_command",
  "shell_command",
  "local_shell_call",
  "shell",
  "write_stdin",
]);
const resourceProbe =
  /(?:^|__)(?:list_mcp_resources|list_mcp_resource_templates|read_mcp_resource)$/u;
const forbiddenShellProbe =
  /\/Applications(?:[/'"\s]|$)|--remote-debugging|\bnodex(?:["'])?\s+[^;&|\n]*--help\b|(?:^|[\s/;|&("'`])(?:ps|lsof)(?=$|[\s;|&)"'`])/mu;
const outputHasBrowserInstructions = (output: unknown): boolean => {
  const text = typeof output === "string" ? output : (JSON.stringify(output) ?? "");
  return text.includes("browser-client.mjs") && text.includes("setupBrowserRuntime");
};

/** The exact Thread's rollout includes deferred tool search and failed calls absent from the UI. */
export const classifyBrowserDiscovery = (
  items: readonly Record<string, unknown>[],
  markers: { readonly pageToken: string; readonly finalMarker: string },
): BrowserDiscoveryClassification => {
  let firstBrowserJs: number | null = null;
  let priorCallCount = 0;
  let forbiddenProbe = false;
  let browserSkillReadOrInvoked = false;
  let finalAnswer = "";
  const toolKinds = new Set<string>();
  const steps: DiscoveryStep[] = [];
  const possibleSkillReads = new Set<string>();

  for (const item of items) {
    if (item.type === "message" && item.role === "assistant" && item.phase !== "commentary") {
      finalAnswer = Array.isArray(item.content)
        ? item.content
            .filter(isRecord)
            .filter((part) => part.type === "output_text")
            .map((part) => stringOrNull(part.text) ?? "")
            .join("")
        : "";
    }
    if (item.type === "function_call_output" || item.type === "custom_tool_call_output") {
      if (typeof item.call_id === "string" && possibleSkillReads.has(item.call_id)) {
        browserSkillReadOrInvoked ||= outputHasBrowserInstructions(item.output);
      }
    }
    if (firstBrowserJs !== null || !isToolCallPayload(item)) continue;

    const name = stringOrNull(item.name) ?? stringOrNull(item.tool) ?? String(item.type);
    const server = (stringOrNull(item.namespace) ?? stringOrNull(item.server) ?? "").replace(
      /__$/u,
      "",
    );
    const isJs =
      name === "mcp__node_repl__js" ||
      (name === "js" && (server === "mcp__node_repl" || server === "node_repl"));
    const args = readCallArguments(item.arguments);
    const code = stringOrNull(args.code) ?? "";
    const isShell = shellTools.has(name);
    const isResourceProbe = resourceProbe.test(name);
    const command =
      stringOrNull(args.cmd) ??
      stringOrNull(args.command) ??
      (name === "write_stdin" ? stringOrNull(args.chars) : null) ??
      (item.type === "local_shell_call" &&
      isRecord(item.action) &&
      Array.isArray(item.action.command)
        ? item.action.command.join(" ")
        : "");
    const skillInput = command || code || JSON.stringify(item.arguments ?? item.input ?? "");
    if (
      typeof item.call_id === "string" &&
      (/SKILL\.md\b/u.test(skillInput) || /(?:^|__)skill$/u.test(name))
    ) {
      possibleSkillReads.add(item.call_id);
    }
    const nested =
      item.type === "custom_tool_call" && typeof item.input === "string"
        ? codeModeArguments(item.input)
        : null;
    if ((isJs && isBrowserSetup(code)) || nested?.literals.some(isBrowserSetup)) {
      firstBrowserJs = priorCallCount;
      continue;
    }
    priorCallCount += 1;
    const readsSkill = /SKILL\.md\b/u.test(skillInput) || /(?:^|__)skill$/u.test(name);
    const nestedScript = nested ? String(item.input) : "";
    steps.push(
      isResourceProbe || nested?.resourceProbe
        ? "resource_probe"
        : readsSkill
          ? "skill_read"
          : item.type === "tool_search_call" || /\btool_search\b/u.test(nestedScript)
            ? "tool_search"
            : isJs || /node_repl/u.test(nestedScript)
              ? "js"
              : isShell || (nested?.commands.length ?? 0) > 0
                ? "shell"
                : "other",
    );
    forbiddenProbe ||=
      isResourceProbe ||
      (isShell && forbiddenShellProbe.test(command)) ||
      nested?.resourceProbe === true ||
      nested?.commands.some((nestedCommand) => forbiddenShellProbe.test(nestedCommand)) === true;
    // Keep model-controlled names out of evidence; unknown calls still count.
    const kind = namedResponseCalls.find((candidate) => candidate === item.type) ?? "tool_call";
    toolKinds.add(
      isJs
        ? "js"
        : isResourceProbe
          ? "mcp_resource_probe"
          : isShell
            ? name
            : nested
              ? "code_mode"
              : kind,
    );
  }

  return {
    toolCallsBeforeFirstBrowserJs: firstBrowserJs,
    stepsBeforeSetup: firstBrowserJs === null ? steps : steps.slice(0, firstBrowserJs),
    toolKinds: [...toolKinds],
    browserSkillReadOrInvoked,
    forbiddenProbe,
    reportedPageTokenAndFinalMarker:
      finalAnswer.includes(markers.pageToken) && finalAnswer.includes(markers.finalMarker),
  };
};

/** Extracts a bounded, allowlisted diagnostic summary from the exact thread rollout. */
export async function readPaidAgentRolloutEvidence(
  codexHome: string,
  threadId: string,
  markers?: { readonly pageToken: string; readonly finalMarker: string },
): Promise<
  (PaidAgentRolloutEvidence & { readonly discovery?: BrowserDiscoveryClassification }) | null
> {
  const files = (await listRolloutFiles(path.join(codexHome, "sessions")))
    .sort()
    .slice(-MAX_ROLLOUT_FILES);
  for (const file of files.reverse()) {
    const metadata = await stat(file);
    if (metadata.size > MAX_ROLLOUT_BYTES) {
      throw new Error(`Paid Agent rollout exceeds the ${MAX_ROLLOUT_BYTES}-byte evidence bound`);
    }
    const parsed = parseJsonLines(await readFile(file, "utf8"));
    const sessionMeta = parsed.records.find(
      (record) =>
        record.type === "session_meta" &&
        isRecord(record.payload) &&
        record.payload.id === threadId,
    );
    if (!sessionMeta || !isRecord(sessionMeta.payload)) continue;

    const turnContexts: PaidAgentRolloutTurnContext[] = [];
    const toolCalls: PaidAgentRolloutToolCall[] = [];
    const responseItems: Record<string, unknown>[] = [];
    for (const record of parsed.records) {
      if (!isRecord(record.payload)) continue;
      const payload = record.payload;
      if (record.type === "turn_context") {
        turnContexts.push({
          turnId: stringOrNull(payload.turn_id),
          model: stringOrNull(payload.model),
          effort: stringOrNull(payload.effort),
        });
      }
      if (record.type !== "response_item") continue;
      if (markers) responseItems.push(payload);
      if (isToolCallPayload(payload)) {
        toolCalls.push({
          type: stringOrNull(payload.type) ?? "unknown",
          name: stringOrNull(payload.name),
          server: stringOrNull(payload.server),
          tool: stringOrNull(payload.tool),
          status: stringOrNull(payload.status),
        });
      }
    }
    return {
      threadId,
      modelProvider: stringOrNull(sessionMeta.payload.model_provider),
      turnContexts,
      toolCalls,
      malformedLineCount: parsed.malformed,
      ...(markers ? { discovery: classifyBrowserDiscovery(responseItems, markers) } : {}),
    };
  }
  return null;
}
