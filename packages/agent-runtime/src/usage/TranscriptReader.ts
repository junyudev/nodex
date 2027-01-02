// Cold scans span tens of gigabytes; buffer streaming with a line gate is far cheaper than materializing files.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";

import { byteLines, readChunks } from "../utils/byteLines.ts";
import type { TranscriptFormat, TranscriptRecord } from "./UsageRecord.ts";

export interface TranscriptFile {
  readonly path: string;
  readonly size: number;
  readonly mtimeMs: number;
}

/** Resume only if the bytes before `resumeOffset` still match: the file may have been rewritten. */
export interface ResumePoint {
  readonly resumeOffset: number;
  readonly guardLength: number;
  readonly guardHash: number;
}
export interface TranscriptPosition extends ResumePoint {
  readonly state: unknown;
}

export interface TranscriptReadResult {
  readonly records: readonly TranscriptRecord[];
  readonly position: TranscriptPosition;
  readonly resumed: boolean;
  readonly session: { readonly sessionId: string; readonly subagent: boolean };
}

const GUARD_LENGTH = 64;
const CARRIAGE_RETURN = 0x0d;
const STAT_CONCURRENCY = 32;
const READ_BYTES = 256 * 1024;
/** A larger line is a pasted payload, never a usage record, and parsing it would stall the Runtime. */
const MAX_LINE_BYTES = 64 * 1024 * 1024;

function fnv1a(buffer: Buffer): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < buffer.length; index += 1) {
    hash ^= buffer[index]!;
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Directories are walked, never followed: a transcript home holds no symlinked history. */
export async function listTranscriptFiles(root: string): Promise<{
  readonly files: readonly TranscriptFile[];
  readonly failedPaths: number;
}> {
  const candidates: string[] = [];
  let failedPaths = 0;
  const walk = async (directory: string): Promise<void> => {
    let entries;
    try {
      entries = await NodeFSP.readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) failedPaths += 1;
      return;
    }
    for (const entry of entries) {
      const child = NodePath.join(directory, entry.name);
      if (entry.isDirectory()) await walk(child);
      else if (entry.name.endsWith(".jsonl") || entry.name.endsWith(".jsonl.zst")) {
        candidates.push(child);
      }
    }
  };
  await walk(root);

  const found: Array<TranscriptFile | undefined> = Array.from({ length: candidates.length });
  const queue = candidates.entries();
  const statQueued = async (): Promise<void> => {
    for (const [index, path] of queue) {
      try {
        const stats = await NodeFSP.stat(path);
        found[index] = { path, size: stats.size, mtimeMs: stats.mtimeMs };
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
          failedPaths += 1;
        }
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(STAT_CONCURRENCY, candidates.length) }, statQueued),
  );
  return { files: found.filter((file) => file !== undefined), failedPaths };
}

export async function resumePointAt(
  handle: NodeFSP.FileHandle,
  resumeOffset: number,
): Promise<ResumePoint> {
  const guardLength = Math.min(GUARD_LENGTH, resumeOffset);
  if (guardLength === 0) return { resumeOffset, guardLength, guardHash: 0 };
  const window = Buffer.alloc(guardLength);
  await handle.read(window, 0, guardLength, resumeOffset - guardLength);
  return { resumeOffset, guardLength, guardHash: fnv1a(window) };
}

export async function canResumeAt(
  handle: NodeFSP.FileHandle,
  position: ResumePoint,
): Promise<boolean> {
  if (position.guardLength <= 0 || position.guardLength > GUARD_LENGTH) return false;
  try {
    const window = Buffer.alloc(position.guardLength);
    const { bytesRead } = await handle.read(
      window,
      0,
      position.guardLength,
      position.resumeOffset - position.guardLength,
    );
    return bytesRead === position.guardLength && fnv1a(window) === position.guardHash;
  } catch {
    return false;
  }
}

// Matching bytes keeps exact ASCII matching without decoding each line as UTF-8.
function lineGate(markers: TranscriptFormat<unknown>["lineMarkers"]) {
  const gates = markers.map((entry) =>
    typeof entry === "string"
      ? { marker: Buffer.from(entry), unless: null }
      : { marker: Buffer.from(entry.marker), unless: Buffer.from(entry.unless) },
  );
  return (line: Buffer) =>
    gates.some(
      ({ marker, unless }) => line.includes(marker) && (unless === null || !line.includes(unless)),
    );
}

/**
 * Only whole lines count, so an unfinished tail is read again once it ends. A compressed file is a
 * finished snapshot and has no byte position to resume, so it always parses whole. Returns null on a
 * read failure: treating it as an empty transcript would hide usage until the file next changes.
 */
export async function readTranscript<State>(
  filePath: string,
  format: TranscriptFormat<State>,
  resumeFrom?: TranscriptPosition,
): Promise<TranscriptReadResult | null> {
  const compressed = filePath.endsWith(".jsonl.zst");
  let handle: NodeFSP.FileHandle;
  try {
    handle = await NodeFSP.open(filePath, "r");
  } catch {
    return null;
  }

  try {
    let state = format.initialState();
    let resumed = false;
    let start = 0;
    if (
      !compressed &&
      resumeFrom !== undefined &&
      resumeFrom.resumeOffset > 0 &&
      format.isState(resumeFrom.state) &&
      (await canResumeAt(handle, resumeFrom))
    ) {
      state = resumeFrom.state;
      start = resumeFrom.resumeOffset;
      resumed = true;
    }

    const mightMatter = lineGate(format.lineMarkers);
    const records: TranscriptRecord[] = [];
    const parse = (line: Buffer) => {
      if (!mightMatter(line)) return;
      const content =
        line.length > 0 && line[line.length - 1] === CARRIAGE_RETURN ? line.subarray(0, -1) : line;
      for (const record of format.parseLine(content.toString("utf8"), state)) records.push(record);
    };

    let resumeOffset = start;
    const lines = byteLines({
      maxLineBytes: MAX_LINE_BYTES,
      onLine: (line, offset) => {
        parse(line);
        resumeOffset = start + offset + line.length + 1;
      },
    });
    if (compressed) {
      const stream = handle
        .createReadStream({ highWaterMark: READ_BYTES })
        .compose(NodeZlib.createZstdDecompress());
      for await (const chunk of stream as AsyncIterable<Buffer>) lines.push(chunk);
      // A compressed snapshot is complete, so its last line counts even without a newline.
      lines.end();
    } else {
      await readChunks(handle, { start, chunkBytes: READ_BYTES }, lines.push);
    }

    return {
      records,
      position: { ...(await resumePointAt(handle, compressed ? 0 : resumeOffset)), state },
      resumed,
      session: format.describeSession({ path: filePath, state }),
    };
  } catch {
    return null;
  } finally {
    await handle.close().catch(() => undefined);
  }
}
