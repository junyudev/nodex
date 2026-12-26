import { BlockNoteEditor } from "@blocknote/core";
import { TextSelection } from "@tiptap/pm/state";
import { afterEach, describe, expect, test } from "vite-plus/test";
import * as Y from "yjs";
import { createPageDocumentGenesis } from "../../../../shared/block-documents/block-document-codec";
import { writeMarkdown, type MarkdownBlock } from "../../../../shared/nodex-markdown";
import type { PageTextAnnotation } from "../../../../shared/thread-text-selection";
import { createNfmEditorExtensions, NFM_DISABLED_EXTENSIONS } from "./nfm-editor-extensions";
import { createNfmEditorModeOptions } from "./nfm-editor-source";
import { nfmSchema } from "./nfm-schema";
import {
  describeNfmAnnotationRange,
  findNfmAnnotationRange,
  resolveNfmAnnotationSelection,
} from "./nfm-text-annotation-model";
import { readNfmAnnotationRanges, setNfmAnnotationRanges } from "./nfm-text-annotation-ranges";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).toReversed()) cleanup();
});

/** Two windows on one Page: an edit in either reaches the other through the shared Document. */
function openPage(markdown: string) {
  let nextBlock = 0;
  const genesis = createPageDocumentGenesis({
    documentId: "annotated-page",
    title: "Annotated",
    markdown,
    allocateBlockId: () => `block-${++nextBlock}`,
  });
  const document = new Y.Doc();
  Y.applyUpdate(document, genesis.update);
  genesis.document.destroy();
  const open = (clientSessionId: string) => {
    const { extensions = [], ...options } = createNfmEditorModeOptions({
      kind: "collaborative-document",
      documentId: "annotated-page",
      storeEpoch: "store",
      generation: 1,
      clientSessionId,
      fragment: document.getXmlFragment("body"),
      user: { name: clientSessionId, color: "#2563eb" },
    });
    const editor = BlockNoteEditor.create({
      ...options,
      schema: nfmSchema,
      disableExtensions: [...NFM_DISABLED_EXTENSIONS, "history"],
      extensions: [...extensions, ...createNfmEditorExtensions()],
    });
    editor.mount(globalThis.document.createElement("div"));
    cleanups.push(() => editor._tiptapEditor.destroy());
    return editor;
  };
  cleanups.push(() => document.destroy());
  return { local: open("local"), remote: open("remote") };
}

type PageEditor = ReturnType<typeof openPage>["local"];

const describeRange = (
  editor: PageEditor,
  range: Parameters<typeof describeNfmAnnotationRange>[1],
) =>
  describeNfmAnnotationRange(editor.prosemirrorState.doc, range, (blockIds) =>
    writeMarkdown(blockIds.map((id) => editor.getBlock(id)) as unknown as MarkdownBlock[]),
  );

function textPosition(editor: PageEditor, text: string): number {
  let found = -1;
  editor.prosemirrorState.doc.descendants((node, position) => {
    const index = found < 0 && node.isText ? node.text!.indexOf(text) : -1;
    if (index >= 0) found = position + index;
  });
  if (found < 0) throw new Error(`Expected ${text}`);
  return found;
}

function selectRange(editor: PageEditor, from: number, to: number) {
  editor.transact((transaction) =>
    transaction.setSelection(TextSelection.create(transaction.doc, from, to)),
  );
}

const select = (editor: PageEditor, first: string, last = first) =>
  selectRange(editor, textPosition(editor, first), textPosition(editor, last) + last.length);

function annotate(editor: PageEditor, blockIds?: readonly string[]) {
  const range = resolveNfmAnnotationSelection(editor.prosemirrorState, blockIds);
  if (!range) throw new Error("Expected something to annotate");
  setNfmAnnotationRanges(editor, new Map([["note", range]]));
  return describeRange(editor, range);
}

const readAnnotation = (editor: PageEditor) => {
  const range = readNfmAnnotationRanges(editor.prosemirrorState).get("note");
  return range ? describeRange(editor, range) : null;
};

const insert = (editor: PageEditor, position: number, text: string) =>
  editor.transact((transaction) => transaction.insertText(text, position));

describe("Page annotation ranges", () => {
  test("quotes text by Block and offset, without the empty edges of the selection", () => {
    const { local } = openPage("Alpha beta\n\nGamma delta\n\nOmega");
    select(local, "beta", "Gamma");
    expect(annotate(local)).toEqual({
      text: "beta\nGamma",
      start: { blockId: "block-1", offset: 6 },
      end: { blockId: "block-2", offset: 5 },
    });

    // Dragging on to the start of the next Block selects none of its text.
    selectRange(local, textPosition(local, "Gamma"), textPosition(local, "Omega"));
    expect(annotate(local)).toMatchObject({ text: "Gamma delta", end: { offset: 11 } });
  });

  test("a bare caret annotates its Block's text and an empty Block nothing", () => {
    const { local } = openPage("Alpha beta");
    local.setTextCursorPosition("block-1", "end");
    expect(annotate(local)).toMatchObject({ text: "Alpha beta", start: { offset: 0 } });

    const { local: empty } = openPage("");
    empty.setTextCursorPosition(empty.document[0]!.id, "start");
    expect(resolveNfmAnnotationSelection(empty.prosemirrorState)).toBeNull();
  });

  test("follows typing, a split and Undo in this window", () => {
    const { local } = openPage("Alpha beta gamma");
    select(local, "beta");
    annotate(local);

    insert(local, textPosition(local, "Alpha"), "An ");
    insert(local, textPosition(local, "eta"), "l");
    expect(readAnnotation(local)).toMatchObject({ text: "bleta", start: { offset: 9 } });

    // Text added at either edge is not what was annotated.
    insert(local, textPosition(local, "bleta"), "x");
    insert(local, textPosition(local, "bleta") + 5, "y");
    expect(readAnnotation(local)).toMatchObject({ text: "bleta" });

    const split = textPosition(local, "eta");
    local.transact((transaction) => transaction.split(split, 2));
    expect(readAnnotation(local)?.text).toBe("bl\neta");
    local.undo();
    expect(readAnnotation(local)).toMatchObject({ text: "beta", start: { offset: 6 } });
  });

  test("comes back when Undo restores the text it was on", () => {
    const { local } = openPage("Alpha beta gamma");
    select(local, "beta");
    annotate(local);
    const from = textPosition(local, "beta");
    local.transact((transaction) => transaction.delete(from - 1, from + 5));
    expect(readAnnotation(local)).toBeNull();
    local.undo();
    expect(readAnnotation(local)).toMatchObject({ text: "beta", start: { offset: 6 } });
  });

  test("stays on its text while another window edits around, inside and over it", () => {
    const { local, remote } = openPage("Alpha beta gamma\n\nOmega");
    select(local, "beta");
    annotate(local);

    remote.insertBlocks([{ type: "paragraph", content: "First" }], "block-1", "before");
    insert(remote, textPosition(remote, "Alpha"), "An ");
    insert(remote, textPosition(remote, "eta"), "l");
    insert(remote, textPosition(remote, "bleta") + 5, "!");
    expect(readAnnotation(local)).toEqual({
      text: "bleta",
      start: { blockId: "block-1", offset: 9 },
      end: { blockId: "block-1", offset: 14 },
    });

    const last = textPosition(remote, "eta") + 2;
    remote.transact((transaction) => transaction.delete(last, last + 1));
    expect(readAnnotation(local)?.text).toBe("blet");

    remote.removeBlocks(["block-1"]);
    expect(readAnnotation(local)).toBeNull();
  });

  test("whole Blocks keep their children and shrink with what is removed", () => {
    const { local, remote } = openPage("- One\n  - Nested\n- Two\n- Three");
    const [one, two] = local.document;
    expect(annotate(local, [one!.id, two!.id])).toEqual({
      text: "- One\n  - Nested\n- Two",
      start: { blockId: one!.id },
      end: { blockId: two!.id },
    });
    remote.removeBlocks([two!.id]);
    expect(readAnnotation(local)).toEqual({
      text: "- One\n  - Nested",
      start: { blockId: one!.id },
      end: { blockId: one!.id },
    });
  });

  test("a reopened Page finds the quote again near where it was, or not at all", () => {
    const { local } = openPage("beta one beta two beta");
    const find = (text: string, offset: number) => {
      const annotation: Pick<PageTextAnnotation, "text" | "source"> = {
        text,
        source: {
          kind: "page",
          pageId: "page",
          titleSnapshot: "Annotated",
          start: { blockId: "block-1", offset },
          end: { blockId: "block-1", offset: offset + text.length },
        },
      };
      const range = findNfmAnnotationRange(local.prosemirrorState.doc, annotation);
      return range && describeRange(local, range)?.start.offset;
    };
    expect(find("beta", 9)).toBe(9);
    expect(find("beta", 11)).toBe(9);
    expect(find("beta", 17)).toBe(18);
    expect(find("gone", 9)).toBeNull();
  });
});
