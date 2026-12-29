import { Selection, TextSelection, type EditorState } from "@tiptap/pm/state";

/** Whether the caret, with nothing selected, sits before everything the document holds. */
export function isCaretAtTextStart({ doc, selection }: EditorState): boolean {
  return (
    selection instanceof TextSelection &&
    selection.empty &&
    selection.from === Selection.atStart(doc).from
  );
}
