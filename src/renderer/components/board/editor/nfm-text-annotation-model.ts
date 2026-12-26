import { getBlockInfo, getNodeById } from "@blocknote/core";
import type { Node } from "@tiptap/pm/model";
import type { EditorState } from "@tiptap/pm/state";
import { writeMarkdown } from "../../../../shared/nodex-markdown";
import type {
  PageAnnotationPoint,
  PageAnnotationSource,
  PageTextAnnotation,
  TextAnnotation,
} from "../../../../shared/thread-text-selection";
import { getNfmBlockSelectionIds } from "./nfm-block-selection";

/** What an annotation covers: text, or whole Blocks when it has no text of its own to mark. */
export interface NfmAnnotationRange {
  readonly from: number;
  readonly to: number;
  readonly wholeBlocks: boolean;
}

/** Whole Blocks as Nodex Markdown, children included. */
export type WriteNfmBlocks = (blockIds: readonly string[]) => string;

const blockIdOf = (node: Node): string | null =>
  node.type.name === "blockContainer" && typeof node.attrs.id === "string" ? node.attrs.id : null;

/** The text inside a range, without the empty edges a drag across Blocks picks up. */
function resolveTextRange(doc: Node, from: number, to: number): NfmAnnotationRange | null {
  let start: number | null = null;
  let end = from;
  doc.nodesBetween(from, to, (node, position) => {
    if (!node.isTextblock) return true;
    const left = Math.max(from, position + 1);
    const right = Math.min(to, position + 1 + node.content.size);
    if (left < right) {
      start ??= left;
      end = right;
    }
    return false;
  });
  if (start === null || !quoteText(doc, start, end)) return null;
  return { from: start, to: end, wholeBlocks: false };
}

function resolveBlocksRange(doc: Node, blockIds: readonly string[]): NfmAnnotationRange | null {
  const positions = blockIds.flatMap((blockId) => getNodeById(blockId, doc) ?? []);
  if (positions.length === 0) return null;
  return {
    from: Math.min(...positions.map(({ posBeforeNode }) => posBeforeNode)),
    to: Math.max(...positions.map(({ node, posBeforeNode }) => posBeforeNode + node.nodeSize)),
    wholeBlocks: true,
  };
}

/** Inline objects such as mentions, and Blocks without text, read as the Markdown they stand for. */
function quoteLeaf(node: Node): string {
  if (node.type.name === "hardBreak") return "\n";
  const content = { type: node.type.name, props: node.attrs };
  return writeMarkdown(
    node.isInline ? [{ type: "paragraph", content: [content] }] : [content],
  ).trim();
}

const quoteText = (doc: Node, from: number, to: number): string =>
  doc.textBetween(from, to, "\n", quoteLeaf).trim();

/**
 * The range an annotation of the current selection covers: the given or selected Blocks, the
 * selected text, or the text of the Block a bare caret is in.
 */
export function resolveNfmAnnotationSelection(
  { doc, selection }: EditorState,
  blockIds: readonly string[] = getNfmBlockSelectionIds(selection),
): NfmAnnotationRange | null {
  if (blockIds.length > 0) return resolveBlocksRange(doc, blockIds);
  if (selection.empty) {
    const { $from } = selection;
    return $from.parent.isTextblock ? resolveTextRange(doc, $from.start(), $from.end()) : null;
  }
  const from = Math.min(...selection.ranges.map(({ $from }) => $from.pos));
  const to = Math.max(...selection.ranges.map(({ $to }) => $to.pos));
  const text = resolveTextRange(doc, from, to);
  if (text) return text;
  const covered: string[] = [];
  doc.nodesBetween(from, to, (node) => {
    const blockId = blockIdOf(node);
    if (blockId) covered.push(blockId);
  });
  return resolveBlocksRange(doc, covered);
}

/** An end of a text range as the Block it is in and the characters before it there. */
function describePoint(doc: Node, position: number): PageAnnotationPoint | null {
  const resolved = doc.resolve(position);
  for (let depth = resolved.depth; depth > 0; depth -= 1) {
    const content = resolved.node(depth);
    if (!content.type.isInGroup("blockContent")) continue;
    const blockId = blockIdOf(resolved.node(depth - 1));
    if (!blockId) return null;
    const offset = content.textBetween(0, position - resolved.start(depth), "", "\ufffc").length;
    return { blockId, offset };
  }
  return null;
}

/** The quote and the address of a range in the document as it stands. */
export function describeNfmAnnotationRange(
  doc: Node,
  range: NfmAnnotationRange,
  writeBlocks: WriteNfmBlocks,
): (Pick<TextAnnotation, "text"> & Pick<PageAnnotationSource, "start" | "end">) | null {
  if (!range.wholeBlocks) {
    const text = quoteText(doc, range.from, range.to);
    const start = describePoint(doc, range.from);
    const end = describePoint(doc, range.to);
    return text && start && end ? { text, start, end } : null;
  }
  const blockIds: string[] = [];
  doc.nodesBetween(range.from, range.to, (node, position) => {
    const blockId = blockIdOf(node);
    if (!blockId || position < range.from || position + node.nodeSize > range.to) return true;
    blockIds.push(blockId);
    return false;
  });
  const [first] = blockIds;
  const last = blockIds.at(-1);
  if (!first || !last) return null;
  const text = writeBlocks(blockIds).trim();
  return text ? { text, start: { blockId: first }, end: { blockId: last } } : null;
}

interface BlockText {
  /** Where the Block's own text starts in the document. */
  readonly start: number;
  readonly content: Node;
}

function readBlockText(doc: Node, blockId: string): BlockText | null {
  const position = getNodeById(blockId, doc);
  if (!position) return null;
  const block = getBlockInfo(position);
  if (!block.isBlockContainer) return null;
  return { start: block.blockContent.beforePos + 1, content: block.blockContent.node };
}

function resolvePoint(
  { start, content }: BlockText,
  offset: number,
  side: "start" | "end",
): number | null {
  let seen = 0;
  let resolved: number | null = null;
  content.descendants((node, position) => {
    if (resolved !== null) return false;
    const length = node.isText ? node.nodeSize : node.isLeaf ? 1 : 0;
    if (length === 0) return true;
    // At a boundary the range starts with what follows and ends with what came before.
    if (side === "start" ? offset < seen + length : offset <= seen + length)
      resolved = start + position + offset - seen;
    seen += length;
    return false;
  });
  return resolved;
}

/** The occurrence of a quote in its Block closest to where it used to start. */
function findQuoteNear(block: BlockText, quote: string, offset: number): NfmAnnotationRange | null {
  let text = "";
  let textblocks = 0;
  const from: number[] = [];
  const to: number[] = [];
  const push = (value: string, position: (index: number) => readonly [number, number]) => {
    for (let index = 0; index < value.length; index += 1) {
      const [left, right] = position(index);
      from.push(left);
      to.push(right);
    }
    text += value;
  };
  block.content.descendants((node, position) => {
    const start = block.start + position;
    if (node.isTextblock && textblocks++ > 0) push("\n", () => [start, start]);
    if (node.isText) push(node.text ?? "", (index) => [start + index, start + index + 1]);
    else if (node.isLeaf) push(quoteLeaf(node), () => [start, start + node.nodeSize]);
  });
  const expected = block.start + offset;
  let nearest: NfmAnnotationRange | null = null;
  for (let index = text.indexOf(quote); index >= 0; index = text.indexOf(quote, index + 1)) {
    const candidate = { from: from[index]!, to: to[index + quote.length - 1]!, wholeBlocks: false };
    if (nearest && Math.abs(candidate.from - expected) >= Math.abs(nearest.from - expected)) break;
    nearest = candidate;
  }
  return nearest;
}

/**
 * Finds an annotation's content without having followed the edits since: at its recorded
 * address while that still reads the same, otherwise where the quote now stands in its Block.
 */
export function findNfmAnnotationRange(
  doc: Node,
  { text, source: { start, end } }: Pick<PageTextAnnotation, "text" | "source">,
): NfmAnnotationRange | null {
  if (start.offset === undefined || end.offset === undefined)
    return resolveBlocksRange(doc, [start.blockId, end.blockId]);
  const first = readBlockText(doc, start.blockId);
  const last = start.blockId === end.blockId ? first : readBlockText(doc, end.blockId);
  if (!first || !last) return null;
  const from = resolvePoint(first, start.offset, "start");
  const to = resolvePoint(last, end.offset, "end");
  if (from !== null && to !== null && from < to && quoteText(doc, from, to) === text)
    return { from, to, wholeBlocks: false };
  return first === last ? findQuoteNear(first, text, start.offset) : null;
}
