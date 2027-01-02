import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { canResumeAt, resumePointAt, type ResumePoint } from "../usage/TranscriptReader.ts";
import { byteLines, readChunks } from "../utils/byteLines.ts";
import {
  emptyClaudeConversation,
  readClaudeConversation,
  type ClaudeConversationState,
  type ConversationChange,
} from "./ClaudeConversation.ts";

export interface ClaudeConversationFile {
  readonly sessionId: string;
  readonly home: string;
  readonly path: string;
  readonly size: number;
  readonly mtimeMs: number;
}
export interface ConversationPosition extends ResumePoint {
  readonly state: ClaudeConversationState;
}
export interface ConversationRead {
  /** The changes continue from the given position. Otherwise they are the whole conversation. */
  readonly resumed: boolean;
  readonly changes: readonly ConversationChange[];
  readonly position: ConversationPosition;
}

const SESSION_FILE = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl$/u;
const READ_BYTES = 256 * 1024;
const MAX_LINE_BYTES = 64 * 1024 * 1024;
const STAT_CONCURRENCY = 32;

const missing = (cause: unknown) =>
  cause instanceof Error &&
  "code" in cause &&
  (cause.code === "ENOENT" || cause.code === "ENOTDIR");

/** A file that only cannot be read right now is not gone. */
export const isConversationFileGone = (path: string): Promise<boolean> =>
  NodeFSP.stat(path).then(() => false, missing);

/** Names every session file in a home without opening or even measuring one. */
async function* sessionFiles(home: string, onUnreadable?: () => void) {
  const list = async (directory: string) => {
    try {
      return await NodeFSP.readdir(directory, { withFileTypes: true });
    } catch (cause) {
      if (!missing(cause)) onUnreadable?.();
      return [];
    }
  };
  const projects = NodePath.join(home, "projects");
  for (const folder of await list(projects)) {
    if (!folder.isDirectory()) continue;
    const directory = NodePath.join(projects, folder.name);
    for (const entry of await list(directory)) {
      const sessionId = entry.isFile() ? SESSION_FILE.exec(entry.name)?.[1] : undefined;
      if (sessionId) yield { sessionId, path: NodePath.join(directory, entry.name) };
    }
  }
}

/** Whether a home names a conversation other than these. Nothing in any file is read. */
export async function hasClaudeConversation(
  homes: readonly string[],
  except: ReadonlySet<string>,
): Promise<boolean> {
  for (const home of homes)
    for await (const { sessionId } of sessionFiles(home)) if (!except.has(sessionId)) return true;
  return false;
}

/**
 * Claude Code keeps each conversation in `projects/<folder>/<session>.jsonl`. Subagent transcripts
 * sit one level deeper and belong to the conversation that started them, so they are never listed.
 */
export async function listClaudeConversationFiles(home: string): Promise<{
  readonly files: readonly ClaudeConversationFile[];
  /** False when part of the home could not be read, so an absent file is not known to be gone. */
  readonly complete: boolean;
}> {
  let complete = true;
  const found: { readonly sessionId: string; readonly path: string }[] = [];
  for await (const file of sessionFiles(home, () => (complete = false))) found.push(file);
  const files: ClaudeConversationFile[] = [];
  const queue = found.values();
  const statQueued = async () => {
    for (const { sessionId, path } of queue) {
      try {
        const { size, mtimeMs } = await NodeFSP.stat(path);
        files.push({ sessionId, home, path, size, mtimeMs });
      } catch (cause) {
        if (!missing(cause)) complete = false;
      }
    }
  };
  await Promise.all(Array.from({ length: STAT_CONCURRENCY }, statQueued));
  return { files, complete };
}

/** Only whole lines count: a session still being written ends in one that is read next time. */
export async function readClaudeConversationFile(
  path: string,
  from: ConversationPosition | null,
): Promise<ConversationRead> {
  const handle = await NodeFSP.open(path, "r");
  try {
    const read = async (position: ConversationPosition | null) => {
      const conversation = readClaudeConversation(position?.state ?? emptyClaudeConversation(), {
        resumed: position !== null,
      });
      const start = position?.resumeOffset ?? 0;
      let resumeOffset = start;
      const lines = byteLines({
        maxLineBytes: MAX_LINE_BYTES,
        onLine: (line, offset) => {
          conversation.line(line);
          resumeOffset = start + offset + line.length + 1;
        },
      });
      await readChunks(handle, { start, chunkBytes: READ_BYTES }, lines.push);
      return { ...conversation.finish(), resumeOffset };
    };
    let resumed = from !== null && from.resumeOffset > 0 && (await canResumeAt(handle, from));
    let result = await read(resumed ? from : null);
    if (result.lost) {
      resumed = false;
      result = await read(null);
    }
    return {
      resumed,
      changes: result.changes,
      position: { ...(await resumePointAt(handle, result.resumeOffset)), state: result.state },
    };
  } finally {
    await handle.close().catch(() => undefined);
  }
}
