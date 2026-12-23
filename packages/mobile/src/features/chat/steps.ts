import type { ChatItem } from "@nodex/mobile-protocol";

import type { IconName } from "../../ui/icons";

/** How a step reads on the phone, by the rules and words the desktop's work groups use. */
export type Step = Extract<ChatItem, { kind: "activity" }>;

const CATEGORY_ICONS: Readonly<Record<Step["category"], IconName>> = {
  command: "terminal",
  file: "edit",
  image: "photo",
  search: "search",
  web: "globe",
  tool: "tool",
  agent: "agent",
  plan: "list",
  other: "tool",
};

const EXPLORE_ICONS = {
  read: "read",
  list: "folder",
  search: "search",
  skill: "skill",
} as const satisfies Record<string, IconName>;

/** What a Nodex tool acted on; one this phone does not know yet shows as a tool. */
const SUBJECT_ICONS: Readonly<Partial<Record<string, IconName>>> = {
  account: "settings",
  chat: "chat",
  database: "database",
  inbox: "inbox",
  page: "page",
  plugin: "plugin",
  project: "folder",
  schedule: "clock",
  search: "search",
  terminal: "terminal",
};

export const stepIcon = ({ action, category }: Step): IconName => {
  if (action?.type === "explore") return EXPLORE_ICONS[action.subjects[0] ?? "read"];
  if (action?.type === "tool") {
    if (action.source !== null) return "plugin";
    return SUBJECT_ICONS[action.subject ?? ""] ?? "tool";
  }
  return CATEGORY_ICONS[category];
};

/** A title around the command in it, which is set as code: `Ran `, `vp test`, and nothing after. */
export const commandParts = ({ action, title }: Step): readonly [string, string, string] | null => {
  if (action?.type !== "command") return null;
  const at = title.indexOf(action.line);
  return at < 0 || action.line === ""
    ? null
    : [title.slice(0, at), action.line, title.slice(at + action.line.length)];
};

/** How long a step took, once that is worth saying: `12s`, `3m 5s`, `1h 4m`. */
export const formatDuration = (milliseconds: number | null | undefined): string | null => {
  const seconds = Math.round((milliseconds ?? 0) / 1000);
  if (seconds < 1) return null;
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return seconds % 60 > 0 ? `${minutes}m ${seconds % 60}s` : `${minutes}m`;
  return minutes % 60 > 0
    ? `${Math.floor(minutes / 60)}h ${minutes % 60}m`
    : `${Math.floor(minutes / 60)}h`;
};

/** How an opened step ended, in a word or two. */
export const stepOutcome = ({ status, action, title }: Step): string | null => {
  const exitCode = action?.type === "command" ? action.exitCode : null;
  switch (status) {
    case "running":
      return "Running";
    case "failed":
      return exitCode === null ? "Failed" : `Exit code ${exitCode}`;
    case "declined":
      return action?.type === "command" ? (title.split(" ", 1)[0] ?? null) : "Didn't finish";
    case "done":
      return exitCode === 0 ? "Success" : null;
  }
};

const following = (clause: string): string => clause.charAt(0).toLowerCase() + clause.slice(1);
const some = (count: number, one: string, more: string): string[] =>
  count === 0 ? [] : [count === 1 ? one : more];
const listed = (names: readonly string[]): string =>
  names.length < 3
    ? names.join(" and ")
    : `${names.slice(0, -1).join(", ")}, and ${names.at(-1) ?? ""}`;

/** One line for what a stretch of work did, its kinds in the desktop's order. */
export const workSummary = (steps: readonly Step[]): string => {
  const integrations = new Set<string>();
  const files = new Set<string>();
  /** The Agent's own tools and Nodex's, each clause with how many steps it stands for. */
  const tools = new Map<string, { title: string; count: number }>();
  const count = { skills: 0, viewed: 0, generated: 0, commands: 0, agents: 0 };
  let read = false;
  let web = false;
  let planned = false;
  for (const step of steps) {
    const { action, category } = step;
    if (action?.type === "tool") {
      if (action.source !== null) integrations.add(action.source);
      else {
        const key = (step.status === "done" ? action.repeat : null) ?? step.title;
        const known = tools.get(key);
        tools.set(key, { title: known?.title ?? step.title, count: (known?.count ?? 0) + 1 });
      }
    } else if (action?.type === "explore") {
      const skills = action.subjects.filter((subject) => subject === "skill").length;
      count.skills += skills;
      read ||= skills < action.subjects.length;
    } else if (action?.type === "edit") {
      for (const { path } of action.files) files.add(path);
      if (action.files.length === 0) files.add(step.id);
    } else if (category === "command") count.commands += 1;
    else if (category === "file") files.add(step.detail ?? step.id);
    else if (category === "search") read = true;
    else if (category === "web") web = true;
    else if (category === "agent") count.agents += 1;
    else if (category === "plan") planned = true;
    else if (category === "image")
      count[step.imageAction === "generate" ? "generated" : "viewed"] += 1;
    else if (category === "tool") {
      const known = tools.get(step.title);
      tools.set(step.title, { title: step.title, count: (known?.count ?? 0) + 1 });
    }
  }
  const clauses = [
    ...(integrations.size > 0 ? [`Used ${listed([...integrations])}`] : []),
    ...some(count.skills, "Loaded a Skill", "Loaded Skills"),
    ...some(files.size, "Edited a file", "Edited files"),
    ...(read ? ["Read files"] : []),
    ...some(count.viewed, "Viewed an image", "Viewed images"),
    ...some(count.generated, "Generated an image", "Generated images"),
    ...some(count.commands, "Ran a command", "Ran commands"),
    ...(web ? ["Searched the web"] : []),
    ...some(count.agents, "Worked with a subagent", "Worked with subagents"),
    ...[...tools].map(([key, tool]) =>
      tool.count > 1 && key.includes("{count}")
        ? key.replace("{count}", String(tool.count))
        : tool.title,
    ),
    ...(planned ? ["Updated the steps"] : []),
  ];
  return (
    clauses.map((clause, index) => (index === 0 ? clause : following(clause))).join(", ") ||
    "Worked"
  );
};

export interface DiffRun {
  readonly kind: "added" | "removed" | "context" | "gap";
  /** The run's lines; for a `gap`, where the file continues. */
  readonly text: string;
}

const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)/u;

/**
 * A file's hunks as runs of like lines, so a long diff draws in few pieces, up to a number of
 * lines. The first gap is left out when the file is shown from its start.
 */
export const diffRuns = (
  diff: string,
  limit: number,
): { readonly runs: readonly DiffRun[]; readonly hiddenLines: number } => {
  const runs: { kind: DiffRun["kind"]; lines: string[] }[] = [];
  const lines = diff.split("\n").filter((line) => !line.startsWith("\\ No newline"));
  for (const line of lines.slice(0, limit)) {
    const hunk = HUNK.exec(line);
    if (hunk) {
      if (Number(hunk[1]) > 1 || runs.length > 0)
        runs.push({ kind: "gap", lines: [`Line ${hunk[1]}`] });
      continue;
    }
    const kind = line.startsWith("+") ? "added" : line.startsWith("-") ? "removed" : "context";
    const last = runs.at(-1);
    if (last?.kind === kind) last.lines.push(line);
    else runs.push({ kind, lines: [line] });
  }
  return {
    runs: runs.map((run) => ({ kind: run.kind, text: run.lines.join("\n") })),
    hiddenLines: Math.max(0, lines.length - limit),
  };
};
