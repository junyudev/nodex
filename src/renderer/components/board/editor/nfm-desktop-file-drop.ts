import { getNearestBlockPos } from "@blocknote/core";
import { DropCursorExtension, type DropCursorOptions } from "@blocknote/core/extensions";
import type { EditorView } from "@tiptap/pm/view";
import type { NfmEditorOwner } from "./nfm-editor-owner";
import { pasteNfmMarkdownFile } from "./nfm-paste-commands";
import {
  captureBlockLineTarget,
  clipboardFilesFromDataTransfer,
  normalizeClipboardFileDraftItems,
  type PasteResourceDraftItem,
  type PasteResourceTarget,
} from "./paste-resource";

/** What files dropped from the desktop add on the line where they land in a Page body. */
export type NfmDesktopFileDrop =
  | { readonly kind: "markdown"; readonly item: PasteResourceDraftItem & { readonly file: File } }
  | { readonly kind: "images"; readonly files: readonly File[] }
  | { readonly kind: "attachments"; readonly items: readonly PasteResourceDraftItem[] };

const MARKDOWN_FILE_NAME = /\.(?:md|markdown)$/iu;

/** Reads a drop synchronously, while its items are still readable. */
export function readNfmDesktopFileDrop(dataTransfer: DataTransfer): NfmDesktopFileDrop | null {
  const files = clipboardFilesFromDataTransfer(dataTransfer);
  if (files.length === 0) return null;
  const items = normalizeClipboardFileDraftItems(files);
  const [only] = items;
  if (items.length === 1 && only?.kind === "file" && only.file && isMarkdownFile(only.file))
    return { kind: "markdown", item: { ...only, file: only.file } };
  if (items.every((item) => item.kind === "file" && item.file?.type.startsWith("image/")))
    return { kind: "images", files };
  return { kind: "attachments", items };
}

const isMarkdownFile = (file: File): boolean =>
  MARKDOWN_FILE_NAME.test(file.name) || file.type === "text/markdown";

const isDesktopFileDrag = (event: DragEvent, view: EditorView): boolean =>
  !view.dragging && (event.dataTransfer?.types.includes("Files") ?? false);

/**
 * The line between Blocks where dropped files land: beside the Block under the pointer, on the
 * side of its middle the pointer is on. `pos` is that line in the document.
 */
export function resolveNfmFileDropLine(
  view: EditorView,
  clientX: number,
  clientY: number,
): {
  readonly blockId: string;
  readonly placement: "before" | "after";
  readonly pos: number;
} | null {
  const hit = view.posAtCoords({ left: clientX, top: clientY });
  if (!hit) return null;
  const { node, posBeforeNode } = getNearestBlockPos(view.state.doc, hit.pos);
  const blockId: unknown = node.attrs.id;
  const element = view.nodeDOM(posBeforeNode);
  if (typeof blockId !== "string" || !(element instanceof HTMLElement)) return null;
  const rect = element.getBoundingClientRect();
  return clientY > rect.top + rect.height / 2
    ? { blockId, placement: "after", pos: posBeforeNode + node.nodeSize }
    : { blockId, placement: "before", pos: posBeforeNode };
}

/** The drop cursor shows a desktop file drag as the line its drop adds Blocks on. */
export const nfmFileDropCursorHooks = {
  computeDropPosition: ({ event, view, defaultPosition }) => {
    if (!isDesktopFileDrag(event, view)) return defaultPosition;
    const line = resolveNfmFileDropLine(view, event.clientX, event.clientY);
    return line && { pos: line.pos, orientation: "block-horizontal" };
  },
} as const satisfies NonNullable<DropCursorOptions["hooks"]>;

export interface NfmDesktopFileDropPorts {
  /** Whether a dropped Markdown file's text is small enough to paste directly. */
  readonly fitsDirectly: (text: string) => boolean;
  readonly pasteImages: (files: readonly File[], target: PasteResourceTarget) => void;
  /** Asks how to add the files and folders: as a saved copy or a link to the original. */
  readonly offerAttachments: (
    items: readonly PasteResourceDraftItem[],
    target: PasteResourceTarget,
  ) => void;
}

type DropOwner = Pick<NfmEditorOwner, "editor" | "getActiveStructuralSession">;

/**
 * Takes files dropped from the desktop into this editor's body and adds them on the line the drop
 * cursor shows, as a paste of them would: a Markdown file adds its Blocks, images become image
 * Blocks, and other files and folders are offered as attachments. Drops into a nested editor
 * belong to that editor.
 */
export function setupNfmDesktopFileDrop(
  container: HTMLElement,
  owner: DropOwner,
  readPorts: () => NfmDesktopFileDropPorts | null,
): () => void {
  const onDrop = (event: Event) => {
    // BlockNote re-dispatches a drop beside the editor as a plain Event carrying the same data.
    const drag = event as DragEvent;
    const editor = owner.editor;
    const view = editor.prosemirrorView;
    const target = event.target;
    if (!view || !isDesktopFileDrag(drag, view)) return;
    if (!(target instanceof Node) || !view.dom.contains(target)) return;
    const element = target instanceof Element ? target : target.parentElement;
    if (element?.closest(".nfm-editor") !== container || !editor.isEditable) return;

    event.preventDefault();
    event.stopPropagation();
    (
      editor.getExtension(DropCursorExtension) as { clearDropCursor?: () => void } | undefined
    )?.clearDropCursor?.();
    const ports = readPorts();
    const drop = ports && drag.dataTransfer ? readNfmDesktopFileDrop(drag.dataTransfer) : null;
    const line = resolveNfmFileDropLine(view, drag.clientX, drag.clientY);
    if (!ports || !drop || !line) return;

    const lineTarget = captureBlockLineTarget(editor, line.blockId, line.placement);
    if (drop.kind === "images") ports.pasteImages(drop.files, lineTarget);
    else if (drop.kind === "attachments") ports.offerAttachments(drop.items, lineTarget);
    else
      void pasteNfmMarkdownFile({
        owner,
        file: drop.item.file,
        target: lineTarget,
        fitsDirectly: ports.fitsDirectly,
        offerAsAttachment: () => ports.offerAttachments([drop.item], lineTarget),
      });
  };
  container.addEventListener("drop", onDrop, true);
  return () => container.removeEventListener("drop", onDrop, true);
}
