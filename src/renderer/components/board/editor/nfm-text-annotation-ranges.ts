import {
  captureCollaborativeRange,
  createExtension,
  isCollaborativeReplay,
  isSameCollaborativeRange,
  resolveCollaborativeRange,
  type CollaborativeRangeBookmark,
} from "@blocknote/core";
import { Plugin, PluginKey, type EditorState, type Transaction } from "@tiptap/pm/state";
import type { NfmAnnotationRange } from "./nfm-text-annotation-model";

/** Annotations on this editor's content; null once the content an annotation covers is gone. */
export type NfmAnnotationRanges = ReadonlyMap<string, NfmAnnotationRange | null>;

const NO_RANGES: NfmAnnotationRanges = new Map();
const annotationRangesKey = new PluginKey<NfmAnnotationRanges>("nfm-text-annotation-ranges");

interface TrackedContent {
  readonly wholeBlocks: boolean;
  /** Every pair of ends the range has had, the one it was made on first. */
  readonly bookmarks: readonly CollaborativeRangeBookmark[];
}

/**
 * Undo can restore ends that a split or a deletion replaced, so the earliest pair that is intact
 * wins. Without one, the range is what the latest pair still holds.
 */
function resolveTracked(state: EditorState, tracked: TrackedContent): NfmAnnotationRange | null {
  const resolved = tracked.bookmarks.map((bookmark) => resolveCollaborativeRange(state, bookmark));
  const range = resolved.find((candidate) => candidate?.intact) ?? resolved.at(-1);
  return range ? { from: range.from, to: range.to, wholeBlocks: tracked.wholeBlocks } : null;
}

/**
 * Keeps annotated ranges on their content while it is edited. Edits made here map exactly. A
 * replay of shared content, which is also how Undo arrives, replaces the whole document, so
 * those resolve through bookmarks taken from the shared content itself.
 */
function createAnnotationRangesPlugin(): Plugin<NfmAnnotationRanges> {
  const content = new Map<string, TrackedContent>();
  const follow = (
    transaction: Transaction,
    state: EditorState,
    id: string,
    range: NfmAnnotationRange | null,
  ): NfmAnnotationRange | null => {
    if (isCollaborativeReplay(transaction)) {
      const tracked = content.get(id);
      const resolved = tracked ? resolveTracked(state, tracked) : null;
      return resolved && resolved.to <= transaction.doc.content.size ? resolved : null;
    }
    if (!range) return null;
    const from = transaction.mapping.map(range.from, 1);
    const to = transaction.mapping.map(range.to, -1);
    return from < to ? { ...range, from, to } : null;
  };
  return new Plugin<NfmAnnotationRanges>({
    key: annotationRangesKey,
    state: {
      init: () => NO_RANGES,
      apply: (transaction, ranges, previous) => {
        const next = transaction.getMeta(annotationRangesKey) as NfmAnnotationRanges | undefined;
        if (next) return next;
        if (!transaction.docChanged || ranges.size === 0) return ranges;
        return new Map(
          [...ranges].map(([id, range]) => [id, follow(transaction, previous, id, range)]),
        );
      },
    },
    view: () => ({
      // The sync plugin's view runs first, so the shared content already holds this document.
      update: ({ state }) => {
        const ranges = readNfmAnnotationRanges(state);
        for (const id of content.keys()) if (!ranges.has(id)) content.delete(id);
        for (const [id, range] of ranges) {
          const bookmark = range && captureCollaborativeRange(state, range);
          if (!bookmark) continue;
          const bookmarks = content.get(id)?.bookmarks ?? [];
          const known = bookmarks.some((earlier) => isSameCollaborativeRange(earlier, bookmark));
          if (known) continue;
          content.set(id, {
            wholeBlocks: range.wholeBlocks,
            bookmarks: [...bookmarks, bookmark],
          });
        }
      },
    }),
  });
}

export const nfmTextAnnotationRangesExtension = createExtension(() => ({
  key: "nfm-text-annotation-ranges",
  prosemirrorPlugins: [createAnnotationRangesPlugin()],
}));

export function readNfmAnnotationRanges(state: EditorState): NfmAnnotationRanges {
  return annotationRangesKey.getState(state) ?? NO_RANGES;
}

export function setNfmAnnotationRanges(
  editor: { transact: <T>(callback: (transaction: Transaction) => T) => T },
  ranges: NfmAnnotationRanges,
): void {
  editor.transact((transaction) => {
    transaction.setMeta(annotationRangesKey, ranges).setMeta("addToHistory", false);
  });
}
