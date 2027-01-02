import { Buffer } from "node:buffer";
import { field } from "../orchestration-v2/unknownField.ts";

/**
 * Reads one Claude Code session file as the conversation a person would recognize: what they typed,
 * what the Agent answered, and the commands and files it touched. Everything else Claude Code records
 * there, such as tool output, notices and compaction summaries, stays out.
 */
export type ConversationRole = "user" | "assistant" | "command_execution" | "file_change";
export interface ConversationItem {
  /** The identity an import gives the same message, so a hit can be found again in the copy. */
  readonly itemId: string;
  readonly runId: string;
  readonly role: ConversationRole;
  readonly text: string;
  readonly at: string;
}

/** What later lines of the same file need to know about the ones before. */
export interface ClaudeConversationState {
  /** Items kept so far. A rewind lowers it. */
  kept: number;
  customTitle: string | null;
  generatedTitle: string | null;
  firstPrompt: string | null;
  cwd: string | null;
  branch: string | null;
  startedAt: string | null;
  lastMessageAt: string | null;
  /** Recent entries with the number of items kept once each was read. */
  entries: readonly (readonly [uuid: string, kept: number])[];
}

export type ConversationChange =
  | { readonly kind: "append"; readonly items: readonly ConversationItem[] }
  /** The person went back to an earlier message: what followed it is no longer the conversation. */
  | { readonly kind: "rewind"; readonly kept: number };

/** Enough to recognize a rewind within the latest turns without reading the file again. */
const REMEMBERED_ENTRIES = 64;
/** Longer text is a pasted document. Its opening is enough to recognize and find it. */
export const MAX_MESSAGE_CHARS = 200_000;
/** The same bound Nodex applies to commands in its own chats. */
const MAX_COMMAND_CHARS = 4096;
const MAX_TITLE_CHARS = 200;

const TOOL_RESULT = Buffer.from('"tool_result"');
const ENTRY_ID = Buffer.from('"uuid":"');
const ENTRY_ID_LENGTH = 36;
/** Lines worth parsing. Everything else can only matter as the place a rewind returned to. */
const READABLE = [
  '"type":"user"',
  '"type":"assistant"',
  '"type":"custom-title"',
  '"type":"ai-title"',
  '"queued_command"',
].map((marker) => Buffer.from(marker));

export const emptyClaudeConversation = (): ClaudeConversationState => ({
  kept: 0,
  customTitle: null,
  generatedTitle: null,
  firstPrompt: null,
  cwd: null,
  branch: null,
  startedAt: null,
  lastMessageAt: null,
  entries: [],
});

const nonEmpty = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;
const titleOf = (value: string) => value.replace(/\s+/gu, " ").trim().slice(0, MAX_TITLE_CHARS);
const tag = (source: string, name: string) =>
  new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, "u").exec(source)?.[1]?.trim() ?? "";

/** What the person typed, without the markup Claude Code wraps around it. Null when nobody typed it. */
export function claudePromptText(source: string): string | null {
  const text = source.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gu, "").trim();
  if (!text || /^\[Request interrupted by user[^\]]*\]$/u.test(text)) return null;
  if (/^<(?:local-command-|bash-stdout|bash-stderr|task-notification)/u.test(text)) return null;
  const command = tag(text, "command-name");
  if (command) return `${command} ${tag(text, "command-args")}`.trim();
  const shell = tag(text, "bash-input");
  return shell ? `! ${shell}` : text;
}

const blocksOf = (content: unknown): readonly unknown[] =>
  typeof content === "string"
    ? [{ type: "text", text: content }]
    : Array.isArray(content)
      ? content
      : [];

function promptOf(entry: unknown): string | null {
  const origin = field(field(entry, "origin"), "kind");
  if (
    field(entry, "isMeta") === true ||
    field(entry, "isCompactSummary") === true ||
    field(entry, "isVisibleInTranscriptOnly") === true ||
    origin === "task-notification" ||
    origin === "coordinator"
  )
    return null;
  const text = blocksOf(field(field(entry, "message"), "content"))
    .flatMap((block) => {
      const value = field(block, "type") === "text" ? field(block, "text") : undefined;
      return typeof value === "string" ? [value] : [];
    })
    .join("\n\n");
  return claudePromptText(text);
}

/** Something the person typed while the Agent was working is stored beside the turn, not as one. */
function queuedPromptOf(entry: unknown): string | null {
  const attachment = field(entry, "attachment");
  const prompt = field(attachment, "prompt");
  return field(attachment, "type") === "queued_command" &&
    field(attachment, "commandMode") === "prompt" &&
    field(attachment, "isMeta") !== true &&
    field(attachment, "origin") === undefined &&
    typeof prompt === "string"
    ? claudePromptText(prompt)
    : null;
}

function actionOf(block: unknown): { role: ConversationRole; text: string } | null {
  const input = field(block, "input");
  switch (field(block, "name")) {
    case "Bash": {
      const command = nonEmpty(field(input, "command"));
      return command
        ? { role: "command_execution", text: command.slice(0, MAX_COMMAND_CHARS) }
        : null;
    }
    case "Edit":
    case "MultiEdit":
    case "Write":
    case "NotebookEdit": {
      const path = nonEmpty(field(input, "file_path") ?? field(input, "notebook_path"));
      return path ? { role: "file_change", text: path } : null;
    }
    default:
      return null;
  }
}

/**
 * Follows one file line by line. A resumed read only remembers the latest entries, so `lost` reports
 * a prompt that continues from an older one; the caller then reads the file from its beginning.
 */
export function readClaudeConversation(
  initial: ClaudeConversationState,
  options: { readonly resumed: boolean },
) {
  const state = { ...initial };
  const entries = new Map(initial.entries);
  const changes: ConversationChange[] = [];
  let appended: ConversationItem[] = [];
  let lost = false;

  const keep = (items: readonly ConversationItem[]) => {
    for (const item of items) {
      appended.push({ ...item, text: item.text.slice(0, MAX_MESSAGE_CHARS) });
      state.kept += 1;
    }
  };
  const flush = () => {
    if (appended.length) changes.push({ kind: "append", items: appended });
    appended = [];
  };
  const returnTo = (parent: unknown) => {
    if (typeof parent !== "string") return;
    const kept = entries.get(parent);
    if (kept === undefined) lost ||= options.resumed;
    else if (kept < state.kept) {
      flush();
      changes.push({ kind: "rewind", kept });
      state.kept = kept;
    }
  };
  const remember = (uuid: string) => {
    if (!entries.has(uuid)) entries.set(uuid, state.kept);
  };

  const readEntry = (entry: unknown) => {
    const type = field(entry, "type");
    if (type === "custom-title") state.customTitle = nonEmpty(field(entry, "customTitle"));
    if (type === "ai-title")
      state.generatedTitle = nonEmpty(field(entry, "aiTitle")) ?? state.generatedTitle;
    const uuid = field(entry, "uuid");
    const at = field(entry, "timestamp");
    // A resumed session can repeat entries it already holds.
    if (field(entry, "isSidechain") === true || typeof uuid !== "string" || entries.has(uuid))
      return;
    if (typeof at !== "string" || Number.isNaN(Date.parse(at))) return remember(uuid);
    state.cwd ??= nonEmpty(field(entry, "cwd"));
    state.branch = nonEmpty(field(entry, "gitBranch")) ?? state.branch;
    const said = (items: readonly ConversationItem[]) => {
      state.startedAt ??= at;
      state.lastMessageAt = at;
      keep(items);
    };
    if (type === "user" || type === "attachment") {
      const prompt = type === "user" ? promptOf(entry) : queuedPromptOf(entry);
      if (prompt) {
        if (type === "user") returnTo(field(entry, "parentUuid"));
        if (state.kept === 0 || state.firstPrompt === null) state.firstPrompt = titleOf(prompt);
        said([{ itemId: uuid, runId: uuid, role: "user", text: prompt, at }]);
      }
    } else if (type === "assistant" && field(field(entry, "message"), "model") !== "<synthetic>") {
      const items = blocksOf(field(field(entry, "message"), "content")).flatMap((block, index) => {
        const identity = { itemId: `${uuid}:${index}`, runId: uuid, at };
        if (field(block, "type") === "text") {
          const text = nonEmpty(field(block, "text"));
          return text ? [{ ...identity, role: "assistant" as const, text }] : [];
        }
        const action = field(block, "type") === "tool_use" ? actionOf(block) : null;
        return action ? [{ ...identity, ...action }] : [];
      });
      if (items.length) said(items);
    }
    remember(uuid);
  };

  return {
    line: (line: Buffer) => {
      // Tool results are most of a long file and hold every image the Agent saw. Nothing in them is
      // part of the conversation, but a person can return to the entry that carries one.
      if (!line.includes(TOOL_RESULT) && READABLE.some((marker) => line.includes(marker))) {
        let entry: unknown;
        try {
          entry = JSON.parse(line.toString("utf8"));
        } catch {
          return;
        }
        readEntry(entry);
        return;
      }
      const start = line.lastIndexOf(ENTRY_ID);
      if (start === -1) return;
      const from = start + ENTRY_ID.length;
      remember(line.toString("latin1", from, from + ENTRY_ID_LENGTH));
    },
    finish: () => {
      flush();
      return {
        changes,
        lost,
        state: { ...state, entries: [...entries].slice(-REMEMBERED_ENTRIES) },
      };
    },
  };
}

export const claudeConversationTitle = (state: ClaudeConversationState): string | null =>
  state.customTitle ?? state.generatedTitle ?? state.firstPrompt;
