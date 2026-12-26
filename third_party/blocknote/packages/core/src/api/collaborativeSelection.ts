import {
  AllSelection,
  type EditorState,
  NodeSelection,
  Selection,
  TextSelection,
  type Transaction,
} from "prosemirror-state";
import type { ProsemirrorBinding } from "y-prosemirror";
import {
  absolutePositionToRelativePosition,
  relativePositionToAbsolutePosition,
  ySyncPluginKey,
} from "y-prosemirror";
import * as Y from "yjs";
import type { BlockNoteEditor } from "../editor/BlockNoteEditor.js";
import type { BlockSchema } from "../schema/blocks/types.js";
import type { InlineContentSchema } from "../schema/inlineContent/types.js";
import type { StyleSchema } from "../schema/styles/types.js";

export interface CollaborativeSelectionBookmark {
  readonly type: "all" | "node" | "text";
  readonly anchor: Y.RelativePosition;
  readonly head: Y.RelativePosition;
}

interface CollaborativeSelectionSyncState {
  readonly doc: Y.Doc;
  readonly type: Y.AbstractType<unknown>;
  readonly binding?: ProsemirrorBinding;
}

const getCollaborativeStateSync = (
  editorState: EditorState,
): (CollaborativeSelectionSyncState & { binding: ProsemirrorBinding }) | null => {
  const state = ySyncPluginKey.getState(editorState) as
    | CollaborativeSelectionSyncState
    | undefined;
  if (!state?.binding) return null;
  return { ...state, binding: state.binding };
};

const getCollaborativeSelectionSyncState = <
  BSchema extends BlockSchema,
  ISchema extends InlineContentSchema,
  SSchema extends StyleSchema,
>(
  editor: BlockNoteEditor<BSchema, ISchema, SSchema>,
) => getCollaborativeStateSync(editor.prosemirrorState);

const getSelectionType = (
  selection: Selection,
): CollaborativeSelectionBookmark["type"] => {
  if (selection instanceof AllSelection) return "all";
  if (selection instanceof NodeSelection) return "node";
  return "text";
};

/**
 * Captures a collaborative selection independently from the current
 * ProseMirror document shape. The returned Yjs-relative positions remain
 * attached to the same logical content while remote changes are applied.
 */
export function captureCollaborativeSelection<
  BSchema extends BlockSchema,
  ISchema extends InlineContentSchema,
  SSchema extends StyleSchema,
>(
  editor: BlockNoteEditor<BSchema, ISchema, SSchema>,
): CollaborativeSelectionBookmark | null {
  const syncState = getCollaborativeSelectionSyncState(editor);
  if (!syncState?.binding) return null;

  const selection = editor.prosemirrorState.selection;
  return {
    type: getSelectionType(selection),
    anchor: absolutePositionToRelativePosition(
      selection.anchor,
      syncState.binding.type,
      syncState.binding.mapping,
    ),
    head: absolutePositionToRelativePosition(
      selection.head,
      syncState.binding.type,
      syncState.binding.mapping,
    ),
  };
}

/**
 * Restores a selection captured from the same collaborative fragment. Call
 * this after mounting so y-prosemirror has reconciled the EditorView with the
 * latest Y.Doc state.
 */
export function restoreCollaborativeSelection<
  BSchema extends BlockSchema,
  ISchema extends InlineContentSchema,
  SSchema extends StyleSchema,
>(
  editor: BlockNoteEditor<BSchema, ISchema, SSchema>,
  bookmark: CollaborativeSelectionBookmark,
): boolean {
  const view = editor.prosemirrorView;
  if (!view) return false;

  const syncState = getCollaborativeSelectionSyncState(editor);
  if (!syncState?.binding) return false;

  const anchor = relativePositionToAbsolutePosition(
    syncState.doc,
    syncState.binding.type,
    bookmark.anchor,
    syncState.binding.mapping,
  );
  const head = relativePositionToAbsolutePosition(
    syncState.doc,
    syncState.binding.type,
    bookmark.head,
    syncState.binding.mapping,
  );
  if (anchor === null || head === null) return false;

  const state = editor.prosemirrorState;
  const clampedAnchor = Math.min(Math.max(anchor, 0), state.doc.content.size);
  const clampedHead = Math.min(Math.max(head, 0), state.doc.content.size);
  let selection: Selection;

  try {
    if (bookmark.type === "all") {
      selection = new AllSelection(state.doc);
    } else if (bookmark.type === "node") {
      selection = NodeSelection.create(state.doc, clampedAnchor);
    } else {
      selection = TextSelection.between(
        state.doc.resolve(clampedAnchor),
        state.doc.resolve(clampedHead),
      );
    }
  } catch {
    selection = Selection.near(state.doc.resolve(clampedHead));
  }

  view.dispatch(
    state.tr.setSelection(selection).setMeta("addToHistory", false),
  );
  return true;
}

/** A document range held by its content, so text added outside either end stays outside. */
export interface CollaborativeRangeBookmark {
  readonly from: Y.RelativePosition;
  readonly to: Y.RelativePosition;
}

/**
 * Whether a transaction replays shared content into the editor. It replaces the document as a
 * whole, so its step mapping says nothing about where a position went.
 */
export function isCollaborativeReplay(transaction: Transaction): boolean {
  const change = transaction.getMeta(ySyncPluginKey) as
    | { readonly isChangeOrigin?: boolean }
    | undefined;
  return change?.isChangeOrigin === true;
}

/**
 * Captures a range of the state's document. Call it only once y-prosemirror has written that
 * document to the shared type, which it does as its plugin view updates.
 */
export function captureCollaborativeRange(
  state: EditorState,
  range: { readonly from: number; readonly to: number },
): CollaborativeRangeBookmark | null {
  const sync = getCollaborativeStateSync(state);
  if (!sync || sync.binding.type.length === 0) return null;
  const { type, mapping } = sync.binding;
  const from = absolutePositionToRelativePosition(range.from, type, mapping);
  const end = Y.createAbsolutePositionFromRelativePosition(
    absolutePositionToRelativePosition(range.to, type, mapping),
    type.doc ?? sync.doc,
  );
  if (!end) return null;
  return { from, to: Y.createRelativePositionFromTypeIndex(end.type, end.index, -1) };
}

/** Whether the content one end is held by still exists, or was brought back by Undo. */
function isEndIntact(doc: Y.Doc, position: Y.RelativePosition): boolean {
  let id = position.item;
  while (id) {
    if (Y.getState(doc.store, id.client) <= id.clock) return false;
    const item = Y.getItem(doc.store, id);
    if (!(item instanceof Y.Item)) return false;
    if (!item.redone) return !item.deleted;
    id = Y.createID(
      item.redone.client,
      item.redone.clock + id.clock - item.id.clock,
    );
  }
  return true;
}

/**
 * Where a captured range stands after a replay, or null once nothing of it is left. It is intact
 * while the content at both ends exists; otherwise it has shrunk to what remains between them.
 */
export function resolveCollaborativeRange(
  state: EditorState,
  bookmark: CollaborativeRangeBookmark,
): { from: number; to: number; intact: boolean } | null {
  const sync = getCollaborativeStateSync(state);
  if (!sync) return null;
  const { type, mapping } = sync.binding;
  const doc = type.doc ?? sync.doc;
  const from = relativePositionToAbsolutePosition(doc, type, bookmark.from, mapping);
  const to = relativePositionToAbsolutePosition(doc, type, bookmark.to, mapping);
  if (from === null || to === null || from >= to) return null;
  const intact = isEndIntact(doc, bookmark.from) && isEndIntact(doc, bookmark.to);
  return { from, to, intact };
}

export function isSameCollaborativeRange(
  left: CollaborativeRangeBookmark,
  right: CollaborativeRangeBookmark,
): boolean {
  return (
    Y.compareRelativePositions(left.from, right.from) &&
    Y.compareRelativePositions(left.to, right.to)
  );
}
