import type { FileHandle } from "node:fs/promises";

const NEWLINE = 0x0a;
const INITIAL_LINE_BYTES = 256 * 1024;

/**
 * Splits chunks of a file into lines, copying only a line that spans chunks. A line is valid until
 * `onLine` returns, and a chunk until `push` does, so the caller can read into one buffer.
 */
export function byteLines(input: {
  readonly maxLineBytes: number;
  /** `offset` counts from the first chunk. The line excludes its newline. */
  readonly onLine: (line: Buffer, offset: number) => void;
  /** A line over the limit is dropped, not delivered. */
  readonly onOversizedLine?: () => void;
}) {
  let pending = Buffer.allocUnsafeSlow(INITIAL_LINE_BYTES);
  let pendingBytes = 0;
  let oversized = false;
  let lineOffset = 0;
  const hold = (segment: Buffer) => {
    const bytes = pendingBytes + segment.length;
    if (oversized || bytes > input.maxLineBytes) {
      if (!oversized) input.onOversizedLine?.();
      oversized = true;
      return;
    }
    if (bytes > pending.length) {
      const grown = Buffer.allocUnsafeSlow(Math.max(pending.length * 2, bytes));
      pending.copy(grown, 0, 0, pendingBytes);
      pending = grown;
    }
    segment.copy(pending, pendingBytes);
    pendingBytes = bytes;
  };
  let read = 0;
  return {
    push: (chunk: Buffer) => {
      let start = 0;
      let newline = chunk.indexOf(NEWLINE);
      while (newline !== -1) {
        let line = chunk.subarray(start, newline);
        if (pendingBytes > 0) {
          hold(line);
          line = pending.subarray(0, pendingBytes);
        }
        if (!oversized) input.onLine(line, lineOffset);
        pendingBytes = 0;
        oversized = false;
        start = newline + 1;
        lineOffset = read + start;
        newline = chunk.indexOf(NEWLINE, start);
      }
      if (start < chunk.length) hold(chunk.subarray(start));
      read += chunk.length;
    },
    /** Delivers a last line that no newline ended. */
    end: () => {
      if (pendingBytes > 0 && !oversized)
        input.onLine(pending.subarray(0, pendingBytes), lineOffset);
      pendingBytes = 0;
    },
  };
}

/**
 * Reads a file through one buffer that every `onChunk` call shares. A new buffer per read, which a
 * file stream allocates, makes V8 walk the whole Runtime heap again every few dozen megabytes.
 */
export async function readChunks(
  handle: FileHandle,
  input: { readonly start: number; readonly chunkBytes: number },
  onChunk: (chunk: Buffer) => void,
): Promise<void> {
  const buffer = Buffer.allocUnsafeSlow(input.chunkBytes);
  let position = input.start;
  while (true) {
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
    if (bytesRead === 0) return;
    onChunk(buffer.subarray(0, bytesRead));
    position += bytesRead;
  }
}
