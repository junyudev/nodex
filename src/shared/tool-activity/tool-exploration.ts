import type { MessageIntl } from "../i18n/messages";
import type { CodexDynamicToolCallView } from "../types";
import { normalizeExplorationPath, resolveExplorationPath } from "./command-actions";

export type Exploration =
  | { type: "read"; path: string; name: string }
  | { type: "listFiles"; path: string | null }
  | { type: "search"; path: string | null; query: string | null }
  | { type: "fetch"; url: string };

function shortPath(path: string, cwd?: string) {
  const base = normalizeExplorationPath(cwd);
  const full = normalizeExplorationPath(path);
  if (!base || !full) return path;
  if (full === base) return ".";
  const prefix = base.endsWith("/") ? base : base + "/";
  return full.startsWith(prefix) ? full.slice(prefix.length) : path;
}

// Only unqualified provider tools share these conventions. Keep foreign MCP names,
// authored titles, raw arguments and result inspectors intact.
export function toolExploration(call: CodexDynamicToolCallView | undefined): Exploration | null {
  if (!call || call.namespace) return null;
  const args = call.arguments;
  if (!args || typeof args !== "object" || Array.isArray(args)) return null;
  const field = (...keys: string[]) => {
    for (const key of keys) {
      const value = args[key];
      if (typeof value === "string" && value.length > 0) return value;
    }
    return null;
  };
  const path = field(
    "file_path",
    "filePath",
    "path",
    "file",
    "AbsolutePath",
    "DirectoryPath",
    "SearchPath",
    "target_directory",
  );
  const target = path ? shortPath(path, call.cwd) : null;
  switch (call.tool.toLowerCase()) {
    case "read":
    case "read_file":
    case "view_file":
      return path && target
        ? { type: "read", path: resolveExplorationPath(path, call.cwd) ?? path, name: target }
        : null;
    case "ls":
    case "list":
    case "list_dir":
    case "list_files":
      return { type: "listFiles", path: target };
    case "grep":
    case "glob":
    case "search":
    case "grep_search":
    case "find_by_name":
      return {
        type: "search",
        path: target,
        query: field("pattern", "query", "Query", "SearchTerm", "glob", "Glob"),
      };
    case "webfetch":
    case "web_fetch":
    case "read_url_content": {
      const url = field("url", "Url", "URL");
      return url ? { type: "fetch", url } : null;
    }
    default:
      return null;
  }
}
export function isLocalExploration(call: CodexDynamicToolCallView | undefined) {
  const action = toolExploration(call);
  return !!action && action.type !== "fetch" && !!call && toolPhase(call) !== "failed";
}
export const explorationMessages = {
  read: {
    id: "conversation.explore.read",
    defaultMessage:
      "{phase, select, active {Reading} failed {Couldn't read} other {Read}} {target}",
  },
  list: {
    id: "conversation.explore.list",
    defaultMessage:
      "{phase, select, active {Listing} failed {Couldn't list} other {Listed}} {target}",
  },
  listIn: {
    id: "conversation.explore.listIn",
    defaultMessage:
      "{phase, select, active {Listing files in} failed {Couldn't list files in} other {Listed files in}} {target}",
  },
  search: {
    id: "conversation.explore.search",
    defaultMessage:
      "{phase, select, active {Searching for} failed {Couldn't search for} other {Searched for}} {target}",
  },
  searchIn: {
    id: "conversation.explore.searchIn",
    defaultMessage:
      "{phase, select, active {Searching for} failed {Couldn't search for} other {Searched for}} {target} in {path}",
  },
  fetch: {
    id: "conversation.explore.fetch",
    defaultMessage:
      "{phase, select, active {Fetching} failed {Couldn't fetch} other {Fetched}} {target}",
  },
  files: { id: "conversation.explore.files", defaultMessage: "files" },
} as const;
export function toolPhase(call: CodexDynamicToolCallView) {
  if (call.status === "failed" || call.success === false) return "failed";
  return call.completed ? "completed" : "active";
}
export function explorationLabel(call: CodexDynamicToolCallView, intl: MessageIntl) {
  const action = toolExploration(call);
  if (!action) return null;
  const phase = toolPhase(call);
  return formatExploration(action, phase, intl);
}

export function formatExploration(
  action: Exploration,
  phase: "active" | "failed" | "completed",
  intl: MessageIntl,
) {
  const m = explorationMessages;
  switch (action.type) {
    case "read":
      return intl.formatMessage(m.read, { phase, target: action.name });
    case "fetch":
      return intl.formatMessage(m.fetch, { phase, target: action.url });
    case "listFiles":
      return intl.formatMessage(action.path ? m.listIn : m.list, {
        phase,
        target: action.path ?? intl.formatMessage(m.files),
      });
    case "search":
      return intl.formatMessage(action.path ? m.searchIn : m.search, {
        phase,
        target: action.query ?? intl.formatMessage(m.files),
        path: action.path,
      });
  }
}
