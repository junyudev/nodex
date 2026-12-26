import { useBlockNoteEditor, useEditorDOMElement } from "@blocknote/react";
import { Selection, type EditorState, type Transaction } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactNode,
} from "react";
import { usePageAnnotationView } from "@/features/local-conversation/page-annotation-views";
import { useThreadTextSelectionDraft } from "@/features/local-conversation/thread-text-selection-draft";
import {
  TextAnnotationLayer,
  type TextAnnotationSurface,
} from "@/features/local-conversation/view/text-annotation-layer";
import { revealComposer, type ComposerChatKey } from "@/lib/composer-draft-intents";
import { writeMarkdown, type MarkdownBlock } from "../../../../shared/nodex-markdown";
import {
  isPageTextAnnotation,
  type PageTextAnnotation,
  type TextAnnotation,
} from "../../../../shared/thread-text-selection";
import {
  describeNfmAnnotationRange,
  findNfmAnnotationRange,
  resolveNfmAnnotationSelection,
  type NfmAnnotationRange,
} from "./nfm-text-annotation-model";
import { readNfmAnnotationRanges, setNfmAnnotationRanges } from "./nfm-text-annotation-ranges";

/** Typing settles before the quotes in the composer follow it. */
const FOLLOW_DELAY_MS = 250;

interface NfmTextAnnotationValue {
  /** Annotates the given Blocks, or the current selection; false when it holds no content. */
  readonly annotate: (blockIds?: readonly string[]) => boolean;
}

const NfmTextAnnotationContext = createContext<NfmTextAnnotationValue | null>(null);

/** Annotate in this editor, when its Page is shown beside a chat. */
export function useNfmTextAnnotation(): NfmTextAnnotationValue | null {
  return useContext(NfmTextAnnotationContext);
}

interface BlockReader {
  getBlock(blockId: string): unknown;
}

const writeBlocksOf = (editor: BlockReader) => (blockIds: readonly string[]) =>
  writeMarkdown(blockIds.flatMap((blockId) => (editor.getBlock(blockId) as MarkdownBlock) ?? []));

/**
 * Annotations of this Page in the draft of the chat beside it: numbered pins, a comment on each,
 * and quotes that keep up with the Page until they are sent.
 */
export function NfmTextAnnotationProvider({
  chat,
  pageId,
  pageTitle,
  active,
  onAnnotate,
  children,
}: {
  /** The composer the annotations go to; without one the Page offers none. */
  readonly chat: ComposerChatKey | null;
  readonly pageId: string;
  readonly pageTitle: string;
  readonly active: boolean;
  /** The Agent will read the Page, so an annotation asks for pending edits to be written. */
  readonly onAnnotate: () => void;
  readonly children: ReactNode;
}) {
  const editor = useBlockNoteEditor();
  const root = useEditorDOMElement() ?? null;
  const controller = useThreadTextSelectionDraft(chat);
  const view = usePageAnnotationView(chat, pageId, active ? root : null);
  const drafted = controller.draft.textAnnotations;
  const annotations = useMemo(
    () =>
      drafted.filter(
        (entry): entry is PageTextAnnotation =>
          isPageTextAnnotation(entry) && entry.source.pageId === pageId,
      ),
    [drafted, pageId],
  );

  const annotate = (blockIds?: readonly string[]): boolean => {
    const state = editor.prosemirrorState;
    const range = resolveNfmAnnotationSelection(state, blockIds);
    const quote = range && describeNfmAnnotationRange(state.doc, range, writeBlocksOf(editor));
    if (!range || !quote) return false;
    view.claim();
    editor.transact((transaction) => {
      transaction.setSelection(Selection.near(transaction.doc.resolve(range.to), -1));
    });
    controller.addAnnotation({
      id: crypto.randomUUID(),
      text: quote.text,
      source: {
        kind: "page",
        pageId,
        titleSnapshot: pageTitle,
        start: quote.start,
        end: quote.end,
      },
    });
    onAnnotate();
    return true;
  };
  const annotateRef = useRef(annotate);
  useLayoutEffect(() => {
    annotateRef.current = annotate;
  });

  const relocate = useEffectEvent(controller.relocateAnnotations);
  useEffect(() => {
    let timer: number | null = null;
    const follow = () => {
      timer = null;
      const moved = followAnnotations(editor, annotations, pageTitle);
      if (moved.size > 0) relocate(moved);
    };
    follow();
    if (annotations.length === 0) return;
    const unsubscribe = editor.onChange(() => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(follow, FOLLOW_DELAY_MS);
    });
    return () => {
      unsubscribe();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [annotations, editor, pageTitle]);

  const surface = useMemo((): TextAnnotationSurface => {
    return {
      owns: (annotation) => isPageTextAnnotation(annotation) && annotation.source.pageId === pageId,
      locate: (_root, annotation) =>
        editor.prosemirrorView ? locateAnnotation(editor.prosemirrorView, annotation.id) : null,
      subscribe: (moved) => {
        editor._tiptapEditor.on("transaction", moved);
        return () => {
          editor._tiptapEditor.off("transaction", moved);
        };
      },
    };
  }, [editor, pageId]);

  const available = chat !== null;
  const value = useMemo(
    () => (available ? { annotate: (ids?: readonly string[]) => annotateRef.current(ids) } : null),
    [available],
  );

  return (
    <NfmTextAnnotationContext.Provider value={value}>
      {children}
      {chat && root && active && annotations.length > 0 ? (
        <TextAnnotationLayer
          root={root}
          controller={controller}
          surface={surface}
          commenting={view.inFront}
          onActivate={view.claim}
          onFinish={() => revealComposer(chat)}
        />
      ) : null}
    </NfmTextAnnotationContext.Provider>
  );
}

interface AnnotatedEditor extends BlockReader {
  readonly prosemirrorState: EditorState;
  transact: <T>(callback: (transaction: Transaction) => T) => T;
}

/** Puts each annotation on its content, and returns those whose quote or address changed. */
function followAnnotations(
  editor: AnnotatedEditor,
  annotations: readonly PageTextAnnotation[],
  pageTitle: string,
): ReadonlyMap<string, Pick<TextAnnotation, "text" | "source">> {
  const { doc } = editor.prosemirrorState;
  const tracked = readNfmAnnotationRanges(editor.prosemirrorState);
  const ranges = new Map<string, NfmAnnotationRange | null>();
  const moved = new Map<string, Pick<TextAnnotation, "text" | "source">>();
  let changed = tracked.size !== annotations.length;
  for (const annotation of annotations) {
    const range = tracked.get(annotation.id) ?? findNfmAnnotationRange(doc, annotation);
    changed ||= tracked.get(annotation.id) !== range;
    ranges.set(annotation.id, range);
    // Content that is gone leaves the annotation with the words it was made on.
    const quote = range && describeNfmAnnotationRange(doc, range, writeBlocksOf(editor));
    if (!quote) continue;
    const { text, start, end } = quote;
    const source = { ...annotation.source, titleSnapshot: pageTitle, start, end };
    if (text !== annotation.text || !samePageSource(source, annotation.source))
      moved.set(annotation.id, { text, source });
  }
  if (changed) setNfmAnnotationRanges(editor, ranges);
  return moved;
}

function samePageSource(
  left: PageTextAnnotation["source"],
  right: PageTextAnnotation["source"],
): boolean {
  return (
    left.titleSnapshot === right.titleSnapshot &&
    left.start.blockId === right.start.blockId &&
    left.start.offset === right.start.offset &&
    left.end.blockId === right.end.blockId &&
    left.end.offset === right.end.offset
  );
}

function locateAnnotation(editorView: EditorView, annotationId: string): Range | null {
  const range = readNfmAnnotationRanges(editorView.state).get(annotationId);
  if (!range) return null;
  const located = document.createRange();
  if (!range.wholeBlocks) {
    const start = editorView.domAtPos(range.from, 1);
    const end = editorView.domAtPos(range.to, -1);
    located.setStart(start.node, start.offset);
    located.setEnd(end.node, end.offset);
    return located;
  }
  const last = editorView.state.doc.resolve(range.to).nodeBefore;
  const firstBlock = editorView.nodeDOM(range.from);
  const lastBlock = last && editorView.nodeDOM(range.to - last.nodeSize);
  if (!firstBlock || !lastBlock) return null;
  located.setStartBefore(firstBlock);
  located.setEndAfter(lastBlock);
  return located;
}
