import { posix, win32 } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { ThreadItem } from "@nodex/codex-app-server-protocol/v2";
import type { ChatItem, EditedFile, StepAction } from "@nodex/mobile-protocol";
import type { CodexCanonicalFileUpdateChange } from "../../shared/codex-conversation-state/codex-conversation-state";
import { getDisplayCommand } from "../../shared/codex-command-execution";
import {
  formatCodexMcpVisualSourceName,
  resolveCodexMcpVisualSource,
} from "../../shared/codex-mcp-tool-call";
import { projectCodexSubagentPathDisplayName } from "../../shared/codex-subagent-display";
import { readWebSearchSources, toWebSource, type WebSource } from "../../shared/codex-web-search";
import { sourceIntl } from "../../shared/i18n/source-intl";
import {
  isExplorationAction,
  normalizeExplorationPath,
  resolveExplorationPath,
  resolveExplorationSkillPathInfo,
} from "../../shared/tool-activity/command-actions";
import { resolveDynamicToolFallbackLabel } from "../../shared/tool-activity/dynamic-tool-label";
import {
  resolveMcpToolActivityLabel,
  resolveReadableMcpArgument,
} from "../../shared/tool-activity/mcp-tool-call-labels";
import {
  asFollowingClause,
  nameNodexActivity,
  readNodexToolDetail,
  resolveNodexToolActivity,
  type NodexToolResult,
} from "../../shared/tool-activity/nodex-tool-activity";
import {
  formatExploration,
  toolExploration,
  type Exploration,
} from "../../shared/tool-activity/tool-exploration";
import { formatToolResultText } from "../../shared/tool-activity/tool-output-envelope";
import { describeWebSearchAction } from "../../shared/tool-activity/web-search-display";
import type {
  CodexCommandAction,
  CodexDynamicToolCallView,
  CodexMcpToolCallView,
} from "../../shared/types";
import type { StepNames } from "./step-names";

type Activity = Extract<ChatItem, { kind: "activity" }>;
type ExploreSubject = Extract<StepAction, { type: "explore" }>["subjects"][number];

/** How far a step got. A person stopped a `stopped` one; they turned a `declined` one down. */
export type StepPhase = "running" | "done" | "failed" | "stopped" | "declined";

/** What a step says about itself, by the rules the desktop names it with, as whole sentences. */
export type StepPresentation = Pick<Activity, "title" | "detail" | "output"> &
  Partial<Pick<Activity, "action" | "outputFormat" | "category" | "status">>;

/** A title is a line or two of a phone; whatever it shortens is in the step's detail. */
const TITLE_CHARS = 240;
/** The diffs one opened step carries. A file past this keeps its counts. */
const DIFF_CHARS = 320 * 1024;

const oneLine = (text: string): string => {
  const line = text
    .slice(0, TITLE_CHARS * 8)
    .replace(/\s+/gu, " ")
    .trim();
  const chars = Array.from(line);
  return chars.length > TITLE_CHARS ? `${chars.slice(0, TITLE_CHARS - 1).join("")}…` : line;
};

const phrase = (phase: StepPhase, running: string, done: string, failed: string): string =>
  phase === "running" ? running : phase === "done" ? done : failed;

const pathName = (path: string): string =>
  (path.includes("/") ? posix : win32).basename(path) || path;

/** A path as it reads in a sentence: from the chat's folder, or by its end when it is elsewhere. */
const shortPath = (path: string, cwd: string | null): string => {
  const full = normalizeExplorationPath(path);
  if (!full) return path;
  const base = normalizeExplorationPath(cwd);
  if (full === base) return ".";
  // A folder at the root of a disk already ends with its separator.
  const folder = base?.endsWith("/") ? base : `${base}/`;
  if (base && full.startsWith(folder)) return full.slice(folder.length);
  const segments = full.split("/").filter(Boolean);
  const absolute = full.startsWith("/") || /^[a-z]:/iu.test(full);
  return absolute && segments.length > 3 ? `…/${segments.slice(-2).join("/")}` : full;
};

/** What a command wrote, as a terminal leaves it: no control codes, redrawn lines once. */
export const terminalText = (text: string): string =>
  stripVTControlCharacters(text)
    .replace(/\r\n/gu, "\n")
    .replace(/^.*\r(?=[^\n])/gmu, "")
    .replace(/\r/gu, "");

const explorationPhase = (phase: StepPhase) =>
  phase === "running" ? "active" : phase === "done" ? "completed" : "failed";

type Explored = { readonly subject: ExploreSubject; readonly label: string };

const explored = (action: Exploration, phase: StepPhase, cwd: string | null): Explored => {
  const label = (shown: Exploration) =>
    formatExploration(shown, explorationPhase(phase), sourceIntl);
  switch (action.type) {
    case "read": {
      const skill = resolveExplorationSkillPathInfo(resolveExplorationPath(action.path, cwd));
      return skill?.isSkillDefinitionFile
        ? {
            subject: "skill",
            label: `${phrase(phase, "Loading", "Loaded", "Couldn't load")} the ${skill.skillName} Skill`,
          }
        : { subject: "read", label: label({ ...action, name: pathName(action.path) }) };
    }
    case "listFiles":
    case "search": {
      const path = action.path === null ? null : shortPath(action.path, cwd);
      const shown = { ...action, path: path === "." ? null : path };
      return { subject: action.type === "search" ? "search" : "list", label: label(shown) };
    }
    case "fetch":
      return { subject: "read", label: label(action) };
  }
};

/** One sentence for everything a command looked through; repeated kinds and places read once. */
const exploredTitle = (steps: readonly Explored[]): string => {
  const labels = [...new Set(steps.map(({ label }) => label))];
  return oneLine(
    labels.map((label, index) => (index === 0 ? label : asFollowingClause(label))).join(", "),
  );
};

/** The command itself, past the step into the folder the chat already works in. */
const commandLine = (command: string, cwd: string | null): string => {
  const enter = /^\s*cd\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))\s*(?:&&|;|\n)\s*(?=\S)/u.exec(
    command,
  );
  const target = enter && (enter[1] ?? enter[2] ?? enter[3]);
  const entered =
    target && cwd && normalizeExplorationPath(target) === normalizeExplorationPath(cwd);
  return oneLine(entered ? command.slice(enter[0].length) : command);
};

export const presentCommand = ({
  command,
  actions = [],
  cwd,
  phase: reported,
  exitCode = null,
  output,
}: {
  readonly command: string;
  readonly actions?: readonly CodexCommandAction[];
  readonly cwd: string | null;
  readonly phase: StepPhase;
  readonly exitCode?: number | null;
  readonly output: string | null;
}): StepPresentation => {
  const text = getDisplayCommand(command);
  const line = commandLine(text, cwd) || "a command";
  // A command that ended with an error reads as failed, whatever its provider made of it.
  const phase = reported === "done" && exitCode !== null && exitCode !== 0 ? "failed" : reported;
  const shared = {
    detail: text,
    output: output === null ? null : terminalText(output),
    ...(phase === reported ? {} : { status: phaseStatus(phase) }),
  };
  const explores = actions.length > 0 && actions.every(isExplorationAction);
  if (explores && (phase === "running" || phase === "done")) {
    const steps = actions.map((action) => explored(action as Exploration, phase, cwd));
    return {
      ...shared,
      title: exploredTitle(steps),
      action: { type: "explore", subjects: steps.map(({ subject }) => subject) },
    };
  }
  const titles: Record<StepPhase, string> = {
    running: `Running ${line}`,
    done: `Ran ${line}`,
    failed: `Command failed (${line})`,
    stopped: `Stopped ${line}`,
    declined: `Declined ${line}`,
  };
  return { ...shared, title: titles[phase], action: { type: "command", line, exitCode } };
};

export const phaseStatus = (phase: StepPhase): Activity["status"] =>
  phase === "stopped" ? "declined" : phase;

const contentLines = (text: string): string[] => {
  const content = text.replace(/\r\n?/gu, "\n").replace(/\n$/u, "");
  return content === "" ? [] : content.split("\n");
};

/** A file's changed lines alone: a new or removed file is all one side, an edit its hunks. */
const hunks = ({ kind, diff }: CodexCanonicalFileUpdateChange): string => {
  if (kind.type === "update") {
    const lines = contentLines(diff);
    const start = lines.findIndex((line) => line.startsWith("@@"));
    return lines.slice(Math.max(0, start)).join("\n");
  }
  const mark = kind.type === "add" ? "+" : "-";
  return contentLines(diff)
    .map((line) => `${mark}${line}`)
    .join("\n");
};

const countedLines = (diff: string) => {
  const marks = diff.split("\n").map((line) => line[0]);
  return {
    additions: marks.filter((mark) => mark === "+").length,
    deletions: marks.filter((mark) => mark === "-").length,
  };
};

/** The lines an edit added and removed over its files, or null when none were measured. */
const editedLines = (files: readonly EditedFile[]) => {
  const measured = files.filter(({ additions }) => additions !== null);
  return measured.length === 0
    ? null
    : {
        additions: measured.reduce((total, file) => total + (file.additions ?? 0), 0),
        deletions: measured.reduce((total, file) => total + (file.deletions ?? 0), 0),
      };
};

export const presentEdit = ({
  changes,
  cwd,
  phase,
  failure = null,
}: {
  readonly changes: readonly CodexCanonicalFileUpdateChange[];
  readonly cwd: string | null;
  readonly phase: StepPhase;
  /** What the edit said when it failed, in place of a diff it never made. */
  readonly failure?: string | null;
}): StepPresentation => {
  let remaining = DIFF_CHARS;
  const files = changes.map((change): EditedFile => {
    const moved = change.kind.type === "update" ? change.kind.move_path : null;
    const withheld = change.diffWithheld === true || failure !== null;
    const diff = withheld ? null : hunks(change);
    const counts = change.lineCounts ?? (diff === null ? null : countedLines(diff));
    const fits = diff !== null && diff.length <= remaining;
    if (fits) remaining -= diff.length;
    return {
      path: shortPath(moved ?? change.path, cwd),
      previousPath: moved === null || moved === change.path ? null : shortPath(change.path, cwd),
      change:
        change.kind.type === "update"
          ? moved === null || moved === change.path
            ? "edit"
            : "move"
          : change.kind.type,
      additions: counts?.additions ?? null,
      deletions: counts?.deletions ?? null,
      diff: fits ? diff : null,
    };
  });
  const [only] = files;
  const single = files.length === 1 && only;
  const verbs = {
    add: ["Creating", "Created", "create"],
    edit: ["Editing", "Edited", "edit"],
    delete: ["Deleting", "Deleted", "delete"],
    move: ["Moving", "Moved", "move"],
  } as const;
  const [running, done, base] = verbs[single ? single.change : "edit"];
  const subject = !single
    ? files.length > 0
      ? `${files.length} files`
      : "files"
    : single.previousPath !== null
      ? `${pathName(single.previousPath)} to ${
          pathName(single.previousPath) === pathName(single.path)
            ? posix.dirname(single.path)
            : pathName(single.path)
        }`
      : pathName(single.path);
  const verb: Record<StepPhase, string> = {
    running,
    done,
    failed: `Couldn't ${base}`,
    stopped: `Didn't ${base}`,
    declined: `Didn't ${base}`,
  };
  return {
    title: oneLine(`${verb[phase]} ${subject}`),
    detail: files.map(({ path }) => path).join("\n") || null,
    output: failure,
    action: { type: "edit", files, lines: editedLines(files) },
  };
};

const markdownLink = (label: string, url: string): string =>
  `[${label.replace(/\s+/gu, " ").replace(/([\\[\]`*_<])/gu, "\\$1")}](<${url}>)`;

const sourceLine = ({ url, title, label }: WebSource): string =>
  title === null
    ? `- ${markdownLink(label, url)}`
    : `- ${markdownLink(title, url)} · ${new URL(url).host.replace(/^www\./u, "")}`;

export const presentWebSearch = ({
  query,
  action,
  results,
  phase,
}: {
  readonly query: string;
  readonly action: unknown;
  readonly results: readonly unknown[] | null;
  readonly phase: StepPhase;
}): StepPresentation => {
  const about = describeWebSearchAction(sourceIntl, action, query).trim();
  // Reading one page arrives as a search for its address.
  const page = toWebSource({ url: about });
  const sources = readWebSearchSources(results);
  const excerpt = (results ?? [])
    .flatMap((result) =>
      typeof result === "object" && result !== null && "snippet" in result
        ? [String(result.snippet ?? "").trim()]
        : [],
    )
    .filter(Boolean)
    .join("\n\n");
  const title = page
    ? `${phrase(phase, "Reading", "Read", "Couldn't read")} ${page.label.replace(/\/$/u, "")}`
    : `${phrase(phase, "Searching the web", "Searched the web", "Couldn't search the web")}${
        about ? ` for ${about}` : ""
      }`;
  return {
    title: oneLine(title),
    detail: page?.url ?? (about || null),
    output: sources.length > 0 ? sources.map(sourceLine).join("\n") : excerpt || null,
    outputFormat: "markdown",
  };
};

/** A Turn's steps are a record of the work rather than one call of it, so never under way. */
export const presentTurnSteps = (
  steps: readonly {
    readonly text: string;
    readonly status: string;
    /** A delegated task does this step. */
    readonly task?: object | undefined;
  }[],
  about: string | null,
): StepPresentation => {
  const done = steps.filter(({ status }) => status === "completed").length;
  const line = (text: string) => text.replace(/\s+/gu, " ").trim();
  return {
    title: steps.length > 0 ? `Steps · ${done} of ${steps.length} done` : "Steps",
    detail: about,
    output:
      steps
        .map(({ text, status, task }) => {
          if (status === "completed") return `- [x] ${line(text)}`;
          if (status === "failed") return `- [ ] ${line(text)} (didn’t finish)`;
          // The Agent's own step stands out; those it handed to other Agents move by themselves.
          return status === "running" && task === undefined
            ? `- [ ] **${line(text)}**`
            : `- [ ] ${line(text)}`;
        })
        .join("\n") || null,
    outputFormat: "markdown",
    status: "done",
  };
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A call's arguments as a person reads them: a lone word as it is, anything else indented. */
const toolArguments = (value: unknown): string | null => {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value === "string") return value;
  if (isRecord(value) && Object.keys(value).length === 0) return null;
  return JSON.stringify(value, null, 2);
};

const resultLine = (result: NodexToolResult): string => {
  const title = result.title?.trim() || (result.kind === "page" ? "Untitled page" : "Chat");
  const url =
    result.kind === "page"
      ? `nodex://pages/${result.pageId}`
      : `nodex://sessions/${result.sessionId}`;
  const key = result.kind === "page" && result.pageKey ? `${result.pageKey} ` : "";
  const excerpt = result.excerpt ? `\n  ${oneLine(result.excerpt)}` : "";
  return `- ${markdownLink(`${key}${title}`, url)}${excerpt}`;
};

/** A call led by the integration it went to, unless what it did already names it. */
const callTitle = (source: string | null, label: string, about: string | null): string => {
  const named = source !== null && !label.toLowerCase().includes(source.toLowerCase());
  return oneLine([named ? source : null, label, about].filter(Boolean).join(" · "));
};

/** The app's own tools, which are no integration of the person's. */
const APP_NAMESPACES: ReadonlySet<string> = new Set(["nodex_app", "codex_app"]);

/** What the Agent asked of a tool of its own, of Nodex, or of a provider's. */
export const presentTool = (
  call: CodexDynamicToolCallView,
  {
    cwd,
    phase,
    output,
    names,
  }: { cwd: string | null; phase: StepPhase; output: string | null; names: StepNames },
): StepPresentation => {
  const exploration = toolExploration(call);
  if (exploration) {
    const step = explored(exploration, phase, cwd);
    return {
      title: oneLine(step.label),
      detail:
        exploration.type === "read"
          ? exploration.path
          : exploration.type === "search"
            ? [exploration.query, exploration.path].filter(Boolean).join("\n") || null
            : exploration.type === "fetch"
              ? exploration.url
              : exploration.path,
      output,
      ...(exploration.type === "fetch"
        ? { category: "web" }
        : { category: "search", action: { type: "explore", subjects: [step.subject] } }),
    };
  }
  const nodex = resolveNodexToolActivity(sourceIntl, call);
  if (nodex) {
    const { document, message, results, failure } = readNodexToolDetail(call);
    const answer = document ?? message ?? (results.map(resultLine).join("\n") || null);
    return {
      title: oneLine(nameNodexActivity(sourceIntl, nodex, names)),
      detail: toolArguments(call.arguments),
      output: failure ?? answer ?? (output === null ? null : formatToolResultText(output)),
      outputFormat: failure === null && answer !== null ? "markdown" : "text",
      action: {
        type: "tool",
        source: null,
        subject: nodex.icon,
        repeat: nodex.repeat ? String(nodex.repeat.message.defaultMessage) : null,
      },
    };
  }
  const label = resolveDynamicToolFallbackLabel(sourceIntl, call);
  const about = call.displayTitle?.trim() ? null : resolveReadableMcpArgument(call.arguments);
  const source =
    !call.namespace || APP_NAMESPACES.has(call.namespace)
      ? null
      : formatCodexMcpVisualSourceName(call.namespace);
  return {
    title: callTitle(source, label, about),
    detail: toolArguments(call.arguments),
    output: output === null ? null : formatToolResultText(output),
    action: { type: "tool", source, subject: null, repeat: null },
  };
};

/** The scripting tool other tools run in; naming it says nothing about what was done. */
const SCRIPT_SOURCE = "server:node_repl";

/** A call to an integration, led by the integration's name. */
export const presentMcpTool = (
  call: CodexMcpToolCallView,
  { appName, output }: { readonly appName: string | null; readonly output: string | null },
): StepPresentation => {
  const visual = resolveCodexMcpVisualSource({
    functionName: call.functionName,
    invocation: call.invocation,
    resolvedApps: [],
    source: call.source,
  });
  const source = appName ?? (visual?.key === SCRIPT_SOURCE ? null : (visual?.name ?? null));
  const label = resolveMcpToolActivityLabel({ intl: sourceIntl, payload: call });
  const about =
    call.invocation.tool === "js" ? null : resolveReadableMcpArgument(call.invocation.arguments);
  return {
    title: callTitle(source, label, about),
    detail: toolArguments(call.invocation.arguments),
    output: output === null ? null : formatToolResultText(output),
    action: { type: "tool", source, subject: null, repeat: null },
  };
};

type CollabAgentCall = Extract<ThreadItem, { type: "collabAgentToolCall" }>;
type SubagentActivity = Extract<ThreadItem, { type: "subAgentActivity" }>;

const messaging = ["Messaging a subagent", "Messaged a subagent", "Couldn't message a subagent"];
const AGENT_CALLS: Readonly<Record<CollabAgentCall["tool"], readonly string[]>> = {
  spawnAgent: ["Creating a subagent", "Created a subagent", "Couldn't create a subagent"],
  sendInput: messaging,
  sendMessage: messaging,
  followupTask: messaging,
  resumeAgent: ["Resuming a subagent", "Resumed a subagent", "Couldn't resume a subagent"],
  wait: ["Waiting for subagents", "Waited for subagents", "Couldn't wait for subagents"],
  closeAgent: ["Closing a subagent", "Closed a subagent", "Couldn't close a subagent"],
  interruptAgent: [
    "Interrupting a subagent",
    "Interrupted a subagent",
    "Couldn't interrupt a subagent",
  ],
  listAgents: ["Listing subagents", "Listed subagents", "Couldn't list subagents"],
};

/** What an Agent did with the subagents it runs itself, with what they last said. */
export const presentAgentCall = (item: CollabAgentCall, phase: StepPhase): StepPresentation => {
  const [running = "", done = "", failed = ""] = AGENT_CALLS[item.tool] ?? [];
  const said = Object.values(item.agentsStates).flatMap((state) => state?.message?.trim() || []);
  return {
    title: phrase(phase, running, done, failed) || "Subagents",
    detail: item.prompt,
    output: said.join("\n\n") || null,
    outputFormat: "markdown",
  };
};

export const presentSubagentActivity = (item: SubagentActivity): StepPresentation => {
  const name = projectCodexSubagentPathDisplayName(item.agentPath) ?? "a subagent";
  const verb = { started: "Started", interacted: "Messaged", interrupted: "Interrupted" };
  return {
    title: item.kind === "completed" ? `Finished ${name}` : `${verb[item.kind]} ${name}`,
    detail: null,
    output: null,
  };
};
