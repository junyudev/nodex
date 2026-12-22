import type {
  DynamicToolCallOutputContentItem,
  ThreadItemEntry,
} from "@nodex/codex-app-server-protocol/v2";
import * as Effect from "effect/Effect";
import { field } from "../orchestration-v2/unknownField.ts";
import { createHash } from "node:crypto";

import type { ImportedClaudeWorkflow } from "./ClaudeImportWorkflow.ts";

/** Each page commits on its own, so its size bounds what an interrupted import repeats. */
const FROZEN_PAGE_ENTRIES = 25;
const FROZEN_PAGE_BYTES = 8 * 1024 * 1024;

export type NativeImportHistoryEntry = ThreadItemEntry & {
  readonly workflow?: ImportedClaudeWorkflow;
};

/** Frozen source boundary; copies never acquire the source's native execution identity. */
export interface NativeImportBoundary {
  readonly boundaryItemId: string | null;
  readonly boundaryTurnId: string | null;
  readonly historyMode: "legacy" | "paginated" | "claude" | "antigravity";
  readonly sourceCwd: string;
  readonly sourceRevision: string | null;
}

export function nativeReadPath(item: ThreadItemEntry["item"]): string | undefined {
  if (item.type !== "dynamicToolCall" || item.tool !== "Read") return undefined;
  const value = field(item.arguments, "path") ?? field(item.arguments, "file_path");
  return typeof value === "string" ? value.trim() : undefined;
}

/** A restarted reader can continue only when the captured prefix is unchanged. */
export function frozenNativeImportSource(
  entries: readonly NativeImportHistoryEntry[],
  sourceCwd: string,
  historyMode: "claude" | "antigravity",
) {
  const revision = (prefix: readonly NativeImportHistoryEntry[]) =>
    createHash("sha256").update(JSON.stringify(prefix)).digest("hex");
  const last = entries.at(-1);
  const indices = new Map(entries.map((entry, index) => [entry.item.id, index]));
  let verifiedBoundary: NativeImportBoundary | undefined;
  let end = -1;
  const changed = () =>
    new Error("The source conversation changed while its history was being copied.");
  return {
    capture: () =>
      Effect.succeed({
        boundaryItemId: last?.item.id ?? null,
        boundaryTurnId: last?.turnId ?? null,
        historyMode,
        sourceCwd,
        sourceRevision: revision(entries),
      }),
    page: (boundary: NativeImportBoundary, cursor: string | null) =>
      Effect.try({
        try: () => {
          if (boundary.boundaryItemId === null) return { data: [], nextCursor: null };
          if (boundary !== verifiedBoundary) {
            const index = indices.get(boundary.boundaryItemId);
            if (
              index === undefined ||
              entries[index]?.turnId !== boundary.boundaryTurnId ||
              boundary.sourceRevision !== revision(entries.slice(0, index + 1))
            )
              throw changed();
            end = index;
            verifiedBoundary = boundary;
          }
          const after = cursor === null ? -1 : indices.get(cursor);
          if (after === undefined || after > end) throw changed();
          const start = after + 1;
          const data: NativeImportHistoryEntry[] = [];
          let bytes = 0;
          for (const entry of entries.slice(
            start,
            Math.min(start + FROZEN_PAGE_ENTRIES, end + 1),
          )) {
            const size = Buffer.byteLength(JSON.stringify(entry), "utf8");
            // A step larger than a page is a page of its own.
            if (data.length > 0 && bytes + size > FROZEN_PAGE_BYTES) break;
            data.push(entry);
            bytes += size;
          }
          return { data, nextCursor: start + data.length <= end ? data.at(-1)!.item.id : null };
        },
        catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
      }),
    close: Effect.void,
  };
}

export function nativeReadContent(
  text: string | undefined,
  image: { readonly mimeType: string; readonly base64: string } | undefined,
): DynamicToolCallOutputContentItem[] {
  const content: DynamicToolCallOutputContentItem[] = [];
  if (text !== undefined) content.push({ type: "inputText", text });
  if (image !== undefined) {
    content.push({ type: "inputImage", imageUrl: `data:${image.mimeType};base64,${image.base64}` });
  }
  return content;
}
