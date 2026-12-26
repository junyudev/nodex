import type { SessionStoreEntry } from "@anthropic-ai/claude-agent-sdk";
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import * as fs from "node:fs/promises";
import { byteLines, readChunks } from "../utils/byteLines.ts";

/** Shorter strings cost less in memory than the disk reads that would replace them. */
const MIN_PAYLOAD_BYTES = 16 * 1024;
/** Text the copy holds in memory. Payloads stay on disk, so they do not count. */
const MAX_TEXT_BYTES = 512 * 1024 * 1024;
const CHUNK_BYTES = 1024 * 1024;
const SPACE = 0x20;
const QUOTE = 0x22;
const BACKSLASH = 0x5c;

interface ByteRange {
  readonly offset: number;
  readonly length: number;
}

/** Index of the quote that ends the JSON string opened at `open`, or -1. */
function closingQuote(line: Buffer, open: number): number {
  let close = line.indexOf(QUOTE, open + 1);
  while (close !== -1) {
    let escapes = close;
    while (line[escapes - 1] === BACKSLASH) escapes -= 1;
    if ((close - escapes) % 2 === 0) return close;
    close = line.indexOf(QUOTE, close + 1);
  }
  return -1;
}

export interface ClaudeTranscriptCopy {
  /** The transcript's records, with a reference in place of each payload. */
  readonly load: () => Promise<SessionStoreEntry[]>;
  /** Writes records that came from `load` to a new file, with their payloads. */
  readonly write: (target: string, entries: readonly SessionStoreEntry[]) => Promise<void>;
  readonly close: () => Promise<void>;
}

/**
 * Copies a transcript whose records change on the way, without reading its images and documents
 * into memory. They are most of a long transcript, and one copy would otherwise take several times
 * the file's size from the process that serves every other chat.
 */
export async function openClaudeTranscriptCopy(
  file: string,
  options: { readonly followLinks: boolean },
): Promise<ClaudeTranscriptCopy> {
  const source = await fs.open(
    file,
    constants.O_RDONLY | (options.followLinks ? 0 : constants.O_NOFOLLOW),
  );
  try {
    const stat = await source.stat();
    if (!stat.isFile() || (!options.followLinks && stat.nlink !== 1))
      throw new Error("Claude history must be a regular file.");
  } catch (cause) {
    await source.close();
    throw cause;
  }
  // Unguessable, so text in the conversation can never pass for a reference.
  const marker = `nodex-payload:${randomBytes(16).toString("hex")}:`;
  const reference = new RegExp(`${marker}(\\d+)`, "g");
  const payloads: ByteRange[] = [];

  const withoutPayloads = (line: Buffer, lineOffset: number): string => {
    if (line.length < MIN_PAYLOAD_BYTES) return line.toString("utf8");
    let text = "";
    let copied = 0;
    let open = line.indexOf(QUOTE);
    while (open !== -1) {
      const close = closingQuote(line, open);
      if (close === -1) break;
      const start = open + 1;
      if (close - start >= MIN_PAYLOAD_BYTES) {
        const value = line.subarray(start, close);
        // Encoded data has neither. Prose stays: a fork takes its title from it.
        if (!value.includes(BACKSLASH) && !value.includes(SPACE)) {
          text += `${line.toString("utf8", copied, start)}${marker}${payloads.length}`;
          payloads.push({ offset: lineOffset + start, length: value.length });
          copied = close;
        }
      }
      open = line.indexOf(QUOTE, close + 1);
    }
    return text + line.toString("utf8", copied);
  };

  return {
    load: async () => {
      const entries: SessionStoreEntry[] = [];
      let textBytes = 0;
      const refuse = () => {
        throw new Error("Claude transcript is too long to copy.");
      };
      const keep = (line: Buffer, lineOffset: number) => {
        const text = withoutPayloads(line, lineOffset).replace(/^\uFEFF/, "");
        textBytes += text.length;
        if (textBytes > MAX_TEXT_BYTES) refuse();
        try {
          entries.push(JSON.parse(text) as SessionStoreEntry);
        } catch {
          // Claude Code also skips a line that a crash left unfinished.
        }
      };
      const lines = byteLines({
        maxLineBytes: MAX_TEXT_BYTES,
        onLine: keep,
        onOversizedLine: refuse,
      });
      await readChunks(source, { start: 0, chunkBytes: CHUNK_BYTES }, lines.push);
      lines.end();
      return entries;
    },
    write: async (target, entries) => {
      const output = await fs.open(
        target,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        0o600,
      );
      try {
        let text = "";
        const flush = async () => {
          const written = text;
          text = "";
          if (written.length > 0) await output.writeFile(written);
        };
        const buffer = Buffer.allocUnsafe(CHUNK_BYTES);
        const writePayload = async ({ offset, length }: ByteRange) => {
          let done = 0;
          while (done < length) {
            const wanted = Math.min(length - done, buffer.length);
            const { bytesRead } = await source.read(buffer, 0, wanted, offset + done);
            if (bytesRead === 0) throw new Error("Claude transcript changed while it was copied.");
            await output.writeFile(buffer.subarray(0, bytesRead));
            done += bytesRead;
          }
        };
        for (const entry of entries) {
          const line = JSON.stringify(entry);
          let copied = 0;
          for (const match of line.matchAll(reference)) {
            text += line.slice(copied, match.index);
            await flush();
            await writePayload(payloads[Number(match[1])]!);
            copied = match.index + match[0].length;
          }
          text += `${line.slice(copied)}\n`;
          if (text.length >= CHUNK_BYTES) await flush();
        }
        await flush();
        await output.sync();
      } catch (cause) {
        await fs.unlink(target);
        throw cause;
      } finally {
        await output.close();
      }
    },
    close: () => source.close(),
  };
}
