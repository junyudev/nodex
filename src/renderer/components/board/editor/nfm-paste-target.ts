import { createExtension, getNodeById } from "@blocknote/core";
import {
  Plugin,
  PluginKey,
  type EditorState,
  type SelectionBookmark,
  type Transaction,
} from "@tiptap/pm/state";

export interface NfmPasteTarget {
  /** Consume and restore the mapped original selection, or refuse stale/duplicate work. */
  restore(): boolean;
  release(): void;
}

interface PasteTargetView {
  readonly editable?: boolean;
  readonly state: EditorState;
  readonly isDestroyed: boolean;
  dispatch(transaction: Transaction): void;
}
interface Entry {
  /** The selection a paste restores; a target beside a Block has none. */
  readonly bookmark?: SelectionBookmark;
  readonly blockIds: readonly string[];
}
type Action =
  | { readonly kind: "capture"; readonly token: object; readonly entry: Entry }
  | { readonly kind: "release"; readonly token: object }
  | { readonly kind: "clear" };
const key = new PluginKey<ReadonlyMap<object, Entry>>("nfm-paste-target");

export const createNfmPasteTargetPlugin = () =>
  new Plugin<ReadonlyMap<object, Entry>>({
    key,
    state: {
      init: () => new Map(),
      apply: (transaction, previous) => {
        const action = transaction.getMeta(key) as Action | undefined;
        if (action?.kind === "clear") return new Map();
        if (!action && !transaction.docChanged) return previous;
        const next = new Map<object, Entry>();
        for (const [token, entry] of previous) {
          if (action?.kind === "release" && action.token === token) continue;
          if (entry.blockIds.some((id) => !getNodeById(id, transaction.doc))) continue;
          next.set(token, { ...entry, bookmark: entry.bookmark?.map(transaction.mapping) });
        }
        if (action?.kind === "capture") next.set(action.token, action.entry);
        return next;
      },
    },
  });

export const nfmPasteTargetExtension = createExtension(() => ({
  key: "nfm-paste-target",
  prosemirrorPlugins: [createNfmPasteTargetPlugin()],
}));

const dispatch = (view: PasteTargetView, action: Action) => {
  if (view.isDestroyed) return;
  view.dispatch(view.state.tr.setMeta(key, action).setMeta("addToHistory", false));
};

const capture = (
  view: PasteTargetView | undefined,
  read: (state: EditorState) => Entry,
): NfmPasteTarget => {
  if (!view || view.isDestroyed) return { restore: () => false, release: () => undefined };
  const token = {};
  dispatch(view, { kind: "capture", token, entry: read(view.state) });
  return {
    restore: () => {
      if (view.isDestroyed || view.editable === false) return false;
      const entry = key.getState(view.state)?.get(token);
      if (!entry) return false;
      const transaction = view.state.tr;
      if (entry.bookmark) transaction.setSelection(entry.bookmark.resolve(view.state.doc));
      view.dispatch(
        transaction
          .setMeta(key, { kind: "release", token } satisfies Action)
          .setMeta("addToHistory", false),
      );
      return true;
    },
    release: () => dispatch(view, { kind: "release", token }),
  };
};

/** Bookmarks live only in this editor view, never in clipboard data or document history. */
export const captureNfmPasteTarget = (view: PasteTargetView | undefined): NfmPasteTarget =>
  capture(view, ({ selection, doc }) => {
    const blockIds = new Set<string>();
    doc.nodesBetween(selection.from, selection.to, (node) => {
      if (node.type.name === "blockContainer" && typeof node.attrs.id === "string") {
        blockIds.add(node.attrs.id);
      }
    });
    return { bookmark: selection.getBookmark(), blockIds: [...blockIds] };
  });

/** A target beside one Block, such as a drop's line; it ends when that Block goes. */
export const captureNfmBlockTarget = (
  view: PasteTargetView | undefined,
  blockId: string,
): NfmPasteTarget => capture(view, () => ({ blockIds: [blockId] }));

/** Retained editors also invalidate pending work when their visible Page/view closes. */
export const clearNfmPasteTargets = (view: PasteTargetView | undefined): void => {
  if (view) dispatch(view, { kind: "clear" });
};
