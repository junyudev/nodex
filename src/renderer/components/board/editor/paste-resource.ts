import type { PasteResourceSettings } from "../../../lib/paste-resource-settings";
import { DEFAULT_PASTE_RESOURCE_SETTINGS } from "../../../lib/paste-resource-settings";
import { readNodexClipboardFragment } from "../../../../shared/clipboard-paste";
import { readPageTextPaste } from "../../../../shared/markdown";
import { pasteNfmBlocks, type NfmBlocksPasteEditor } from "./nfm-paste-blocks";
import {
  captureNfmBlockTarget,
  captureNfmPasteTarget,
  type NfmPasteTarget,
} from "./nfm-paste-target";
import { isEmptyParagraphBlock } from "./nfm-empty-paragraph";

export interface PasteResourceTarget {
  readonly selection?: NfmPasteTarget;
  selectedBlockIds: string[];
  selectedBlockTypes?: string[];
  currentBlockId: string | null;
  currentBlockType?: string | null;
  canInsertInline: boolean;
  replaceCurrentEmptyParagraph: boolean;
  /** The side of the current Block new Blocks go: after it unless a drop's line is above it. */
  readonly placement?: "before" | "after";
}

export interface PasteResourceDraftItem {
  kind: "text" | "file" | "folder";
  name: string;
  path?: string;
  file?: File;
  mimeType?: string;
  bytes?: number;
}

export interface PasteResourceDialogState {
  target: PasteResourceTarget;
  items: PasteResourceDraftItem[];
  textPayload?: string;
  htmlPayload?: string;
  markdownPayload?: string;
  blocknoteHtmlPayload?: string;
  allowLink: boolean;
}

interface ClipboardFileSource {
  readonly files?: ArrayLike<File> | null;
  readonly items?: ArrayLike<{
    readonly kind: string;
    getAsFile(): File | null;
  }> | null;
}

/** Chromium may expose screenshot clipboard bytes only through DataTransferItem.getAsFile(). */
export function clipboardFilesFromDataTransfer(source: ClipboardFileSource): File[] {
  const files = Array.from(source.files ?? []);
  if (files.length > 0) return files;
  return Array.from(source.items ?? []).flatMap((item) => {
    if (item.kind !== "file") return [];
    const file = item.getAsFile();
    return file ? [file] : [];
  });
}

/** Asks how to add files and folders; only items with an original path can stay as links. */
export function fileAttachmentDialog(
  target: PasteResourceTarget,
  items: readonly PasteResourceDraftItem[],
): PasteResourceDialogState {
  return { target, items: [...items], allowLink: items.every((item) => Boolean(item.path)) };
}

export function canMaterializePasteResourceItems(items: PasteResourceDraftItem[]): boolean {
  return items.every((item) => item.kind !== "folder");
}

type SelectionBlockLike = {
  id: string;
  type?: string;
  content?: unknown;
  children?: SelectionBlockLike[];
};
type PasteTargetSelectionEditor = {
  readonly prosemirrorView?: Parameters<typeof captureNfmPasteTarget>[0];
  schema?: {
    blockSchema?: Record<string, { content?: string }>;
  };
  getSelection: () => { blocks: SelectionBlockLike[] } | undefined;
  getTextCursorPosition: () => { block: SelectionBlockLike };
};

export interface PasteAttachmentInlineContent {
  type: "attachment";
  props: {
    kind: "text" | "file" | "folder";
    mode: "materialized" | "link";
    source: string;
    name: string;
    mimeType?: string;
    bytes?: number;
    origin?: string;
  };
}

type PasteTargetMutationEditor = {
  document?: Array<{ id?: string }>;
  insertInlineContent: unknown;
  replaceBlocks: unknown;
  insertBlocks: unknown;
};

/** Insert already-materialized blocks at the position captured before asynchronous work began. */
export function insertBlocksAtPasteTarget(
  editor: PasteTargetMutationEditor,
  target: PasteResourceTarget,
  blocks: unknown[],
): boolean {
  if (blocks.length === 0) return false;

  const replaceBlocks = editor.replaceBlocks as (
    blockIds: string[],
    blocksToInsert: unknown[],
  ) => unknown;
  const insertBlocks = editor.insertBlocks as (
    blocksToInsert: unknown[],
    referenceBlockId: string,
    placement: "before" | "after",
  ) => unknown;

  if (target.selectedBlockIds.length > 0) {
    replaceBlocks.call(editor, target.selectedBlockIds, blocks);
    return true;
  }

  if (target.currentBlockId && target.replaceCurrentEmptyParagraph) {
    replaceBlocks.call(editor, [target.currentBlockId], blocks);
    return true;
  }

  if (target.currentBlockId) {
    insertBlocks.call(editor, blocks, target.currentBlockId, target.placement ?? "after");
    return true;
  }

  return false;
}

function canBlockAcceptInlineContent(
  editor: PasteTargetSelectionEditor,
  block: SelectionBlockLike | undefined,
): boolean {
  if (!block?.type) return false;
  return editor.schema?.blockSchema?.[block.type]?.content === "inline";
}

function collectBlockTypes(block: SelectionBlockLike): string[] {
  return [
    ...(typeof block.type === "string" ? [block.type] : []),
    ...(block.children ?? []).flatMap(collectBlockTypes),
  ];
}

export function capturePasteResourceTarget(
  editor: PasteTargetSelectionEditor,
): PasteResourceTarget {
  let selectedBlockIds: string[] = [];
  let selectedBlockTypes: string[] = [];
  try {
    const selection = editor.getSelection();
    if (selection?.blocks?.length) {
      selectedBlockIds = selection.blocks.map((block) => block.id);
      selectedBlockTypes = selection.blocks.flatMap(collectBlockTypes);
    }
  } catch {
    selectedBlockIds = [];
  }

  try {
    const currentBlock = editor.getTextCursorPosition().block as SelectionBlockLike | undefined;
    return {
      ...(editor.prosemirrorView
        ? { selection: captureNfmPasteTarget(editor.prosemirrorView) }
        : {}),
      selectedBlockIds,
      selectedBlockTypes,
      currentBlockId: currentBlock?.id ?? null,
      currentBlockType: currentBlock?.type ?? null,
      canInsertInline: canBlockAcceptInlineContent(editor, currentBlock),
      replaceCurrentEmptyParagraph: isEmptyParagraphBlock(currentBlock ?? null),
    };
  } catch {
    return {
      selectedBlockIds,
      selectedBlockTypes,
      currentBlockId: null,
      currentBlockType: null,
      canInsertInline: false,
      replaceCurrentEmptyParagraph: false,
    };
  }
}

/**
 * A target on the line beside a Block, where a drop adds whole Blocks. An empty paragraph there is
 * replaced, as a paste into it would be.
 */
export function captureBlockLineTarget(
  editor: Pick<PasteTargetSelectionEditor, "prosemirrorView"> & {
    getBlock: (blockId: string) => SelectionBlockLike | undefined;
  },
  blockId: string,
  placement: "before" | "after",
): PasteResourceTarget {
  return {
    selection: captureNfmBlockTarget(editor.prosemirrorView, blockId),
    selectedBlockIds: [],
    currentBlockId: blockId,
    canInsertInline: false,
    replaceCurrentEmptyParagraph: isEmptyParagraphBlock(editor.getBlock(blockId)),
    placement,
  };
}

function createAttachmentInlineSequence(attachments: PasteAttachmentInlineContent[]): unknown[] {
  return attachments.flatMap((attachment, index) => {
    if (index === 0) return [attachment];
    return [{ type: "text", text: " ", styles: {} }, attachment];
  });
}

function createAttachmentParagraph(attachments: PasteAttachmentInlineContent[]) {
  return {
    type: "paragraph" as const,
    content: createAttachmentInlineSequence(attachments),
    children: [],
  };
}

export function insertAttachmentsAtPasteTarget(
  editor: PasteTargetMutationEditor,
  target: PasteResourceTarget,
  attachments: PasteAttachmentInlineContent[],
): boolean {
  if (attachments.length === 0) return false;

  const insertInlineContent = editor.insertInlineContent as (
    content: unknown[],
    options?: { updateSelection?: boolean },
  ) => unknown;
  if (target.canInsertInline) {
    insertInlineContent.call(editor, createAttachmentInlineSequence(attachments), {
      updateSelection: true,
    });
    return true;
  }

  const paragraph = createAttachmentParagraph(attachments);
  return insertBlocksAtPasteTarget(editor, target, [paragraph]);
}

function slugifyFileName(value: string): string {
  const normalized = value
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001F]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized) return "pasted-text";

  const compact = normalized
    .slice(0, 48)
    .trim()
    .replace(/\s+/g, "-")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase();
  return compact || "pasted-text";
}

export function derivePastedTextAttachmentName(text: string): string {
  const firstLine = text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0);

  if (!firstLine) return "Pasted text";
  return firstLine.length > 80 ? `${firstLine.slice(0, 80).trimEnd()}...` : firstLine;
}

export function createPastedTextUploadFile(text: string): File {
  const attachmentName = derivePastedTextAttachmentName(text);
  const fileName = `${slugifyFileName(attachmentName)}.txt`;
  return new File([text], fileName, { type: "text/plain" });
}

export function shouldPromptForOversizedText(
  text: string,
  currentDocumentLength: number,
  settings: PasteResourceSettings = DEFAULT_PASTE_RESOURCE_SETTINGS,
): boolean {
  if (!text.trim()) return false;
  return (
    text.length >= settings.textPromptCharThreshold ||
    currentDocumentLength + text.length >= settings.descriptionSoftLimit
  );
}

/** Replays a paste the oversized-text prompt held back, reading its copy as the paste would. */
export function continueInlinePaste(
  editor: NfmBlocksPasteEditor,
  dialogState: Pick<
    PasteResourceDialogState,
    "textPayload" | "htmlPayload" | "markdownPayload" | "blocknoteHtmlPayload"
  >,
): boolean {
  const blocknoteHtml =
    dialogState.blocknoteHtmlPayload?.trim() ||
    readNodexClipboardFragment(dialogState.htmlPayload ?? "") ||
    "";
  if (blocknoteHtml.length > 0) {
    editor.pasteHTML(blocknoteHtml, true);
    return true;
  }
  const html = dialogState.htmlPayload?.trim() ?? "";
  const copy: Record<string, string> = {
    "text/plain": dialogState.textPayload ?? "",
    "text/markdown": dialogState.markdownPayload?.trim() ?? "",
    "text/html": html,
  };
  const types = Object.keys(copy).filter((type) => copy[type]);
  if (pasteNfmBlocks(editor, readPageTextPaste({ types, getData: (type) => copy[type] ?? "" })))
    return true;
  if (html.length === 0) return false;
  editor.pasteHTML(html);
  return true;
}

export function normalizeClipboardFileDraftItems(files: File[]): PasteResourceDraftItem[] {
  return files.map((file) => ({
    ...(typeof window !== "undefined" && window.api?.getPathInfoForFile
      ? (() => {
          const pathInfo = window.api.getPathInfoForFile?.(file);
          if (!pathInfo) {
            return {
              kind: "file" as const,
              name: file.name || "Untitled file",
              file,
              mimeType: file.type || undefined,
              bytes: file.size,
            };
          }

          return {
            kind: pathInfo.kind,
            name: pathInfo.name || file.name || "Untitled file",
            path: pathInfo.path,
            file,
            mimeType: file.type || undefined,
            ...(pathInfo.kind === "file"
              ? { bytes: typeof pathInfo.bytes === "number" ? pathInfo.bytes : file.size }
              : {}),
          };
        })()
      : {
          kind: "file" as const,
          name: file.name || "Untitled file",
          file,
          mimeType: file.type || undefined,
          bytes: file.size,
        }),
  }));
}
