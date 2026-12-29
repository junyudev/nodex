import { INLINE_MARKDOWN_VISUAL_CLASS_NAME } from "@/components/shared/inline-markdown-code";
import {
  Fragment,
  Schema,
  Slice,
  type Mark,
  type Node as ProseMirrorNode,
  type ResolvedPos,
} from "@tiptap/pm/model";
import { TextSelection, type Transaction } from "@tiptap/pm/state";
import {
  readDraftMarkdown,
  writeDraftMarkdown,
  type DraftBlock,
  type DraftText,
} from "../../../../../shared/nodex-markdown";
import {
  composerMentionLinkPattern,
  normalizePromptMention,
  parseComposerPromptMentionLink,
  promptMentionNode,
  serializeComposerPromptMentionLink,
  type ComposerPromptMentionAttrs,
} from "./composer-prompt-mentions";

/**
 * A message being written. Its text is Nodex Markdown, and this document is that text with a few
 * kinds of formatting drawn: bold, italic, strikethrough, inline code, links, lists, quotes and
 * code blocks. Everything else stays the source its author typed and takes effect once sent.
 *
 * Nodex Markdown owns the language both ways (`readDraftMarkdown`, `writeDraftMarkdown`). This
 * module only gives a draft the shape an editor holds, with its mentions as chips.
 */
export const promptSchema = new Schema({
  nodes: {
    doc: { content: "block+" },
    /** One line of the message. */
    paragraph: {
      content: "inline*",
      group: "block",
      parseDOM: [{ tag: "p" }],
      toDOM: () => ["p", 0],
    },
    bullet_list: {
      content: "list_item+",
      group: "block",
      parseDOM: [{ tag: "ul" }],
      toDOM: () => ["ul", { class: "list-disc pl-5" }, 0],
    },
    ordered_list: {
      content: "list_item+",
      group: "block",
      attrs: { start: { default: 1, validate: "number" } },
      parseDOM: [
        {
          tag: "ol",
          getAttrs: (element) => ({ start: (element as HTMLOListElement).start || 1 }),
        },
      ],
      toDOM: (node) => {
        const start = node.attrs.start as number;
        const digits = String(start + node.childCount - 1).length;
        // Longer numbers get the room their digits take, so they stay inside the composer.
        const style = digits > 2 ? `padding-inline-start:${digits + 1}ch` : null;
        return ["ol", { start, style, class: "list-decimal pl-5 tabular-nums" }, 0];
      },
    },
    list_item: {
      content: "paragraph block*",
      defining: true,
      /** Whether a task is done. An ordinary item has no checkbox. */
      attrs: { checked: { default: null, validate: "boolean|null" } },
      parseDOM: [{ tag: "li" }],
      toDOM: () => ["li", 0],
    },
    blockquote: {
      content: "block+",
      group: "block",
      defining: true,
      parseDOM: [{ tag: "blockquote" }],
      toDOM: () => ["blockquote", { class: "border-s-2 border-gray-300 ps-4 italic" }, 0],
    },
    code_block: {
      content: "text*",
      marks: "",
      group: "block",
      code: true,
      defining: true,
      /** What follows the opening fence, such as the language. */
      attrs: { info: { default: "", validate: "string" } },
      parseDOM: [{ tag: "pre", preserveWhitespace: "full" }],
      toDOM: (node) => [
        "pre",
        {
          "data-language": codeLanguage(node) || null,
          spellcheck: "false",
          class:
            "relative my-1 rounded-md bg-token-text-code-block-background px-2.5 py-2 font-mono text-size-chat-sm wrap-anywhere whitespace-pre-wrap after:pointer-events-none after:absolute after:top-1 after:right-2 after:font-sans after:text-xs after:text-token-description-foreground after:content-[attr(data-language)] electron:bg-token-list-hover-background/60",
        },
        ["code", 0],
      ],
    },
    mention: promptMentionNode,
    text: { group: "inline" },
  },
  marks: {
    link: {
      attrs: { href: { validate: "string" } },
      inclusive: false,
      parseDOM: [
        { tag: "a[href]", getAttrs: (element) => ({ href: element.getAttribute("href") }) },
      ],
      toDOM: (mark) => [
        "a",
        {
          href: mark.attrs.href as string,
          title: mark.attrs.href as string,
          class:
            "text-token-text-link-foreground underline decoration-current/50 decoration-[0.5px]",
        },
        0,
      ],
    },
    strong: {
      parseDOM: [{ tag: "strong" }, { tag: "b" }],
      toDOM: () => ["strong", { class: "font-semibold" }, 0],
    },
    em: { parseDOM: [{ tag: "em" }, { tag: "i" }], toDOM: () => ["em", 0] },
    strike: {
      parseDOM: [{ tag: "s" }, { tag: "del" }],
      toDOM: () => ["s", 0],
    },
    code: {
      code: true,
      parseDOM: [{ tag: "code" }],
      toDOM: () => ["code", { class: INLINE_MARKDOWN_VISUAL_CLASS_NAME, spellcheck: "false" }, 0],
    },
  },
});

export const promptNodes = promptSchema.nodes;
export const promptMarks = promptSchema.marks;

export const isPromptList = (node: ProseMirrorNode): boolean =>
  node.type === promptNodes.bullet_list || node.type === promptNodes.ordered_list;

/** Whether text put here, up to `$to`, is code: Markdown, mentions and keywords mean nothing in it. */
export function isPromptCode($from: ResolvedPos, $to = $from): boolean {
  if (!$from.sameParent($to)) return false;
  if ($from.parent.type === promptNodes.code_block) return true;
  const marks = $from.pos === $to.pos ? $from.marks() : $from.marksAcross($to);
  return promptMarks.code.isInSet(marks ?? []) !== undefined;
}

export const codeLanguage = (node: ProseMirrorNode): string =>
  (node.attrs.info as string).split(/\s/u, 1)[0] ?? "";

/**
 * A mention's own link can hold what a Markdown link cannot, such as a path with spaces, so
 * Nodex Markdown reads and writes this link in its place. The target spells out the original.
 */
const STAND_IN = /\[([^\]\n]*)\]\(nodex-mention:([0-9a-f]+)\)/gu;
const STAND_IN_TARGET = /^nodex-mention:([0-9a-f]+)$/u;

function mentionStandIn(link: string): string {
  let hex = "";
  for (let index = 0; index < link.length; index += 1)
    hex += link.charCodeAt(index).toString(16).padStart(4, "0");
  return `nodex-mention:${hex}`;
}

const standInLink = (hex: string): string =>
  hex.replace(/.{4}/gu, (unit) => String.fromCharCode(Number.parseInt(unit, 16)));

const withStandIns = (markdown: string): string =>
  markdown.includes("](")
    ? markdown.replace(composerMentionLinkPattern(), (link, label: string, path: string) =>
        parseComposerPromptMentionLink(label, path) ? `[@](${mentionStandIn(link)})` : link,
      )
    : markdown;

/** Each `@` in a stand-in is one mention; formatting may stand between two of them. */
const withoutStandIns = (markdown: string): string =>
  markdown.includes("(nodex-mention:")
    ? markdown.replace(STAND_IN, (_, label: string, hex: string) =>
        label.replaceAll("@", () => standInLink(hex)),
      )
    : markdown;

function readMentionLink(link: string): ComposerPromptMentionAttrs | null {
  const [match] = link.matchAll(composerMentionLinkPattern());
  const mention = match ? parseComposerPromptMentionLink(match[1] ?? "", match[2] ?? "") : null;
  return mention && normalizePromptMention(mention);
}

/**
 * The text each Block was read from. ProseMirror keeps the nodes an edit leaves alone, so a node
 * still found here says exactly what its author wrote, whatever changed around it.
 */
const blockSources = new WeakMap<ProseMirrorNode, string>();
const documentTexts = new WeakMap<ProseMirrorNode, string>();

/** The document a message is edited as. */
export function buildPromptDoc(markdown: string): ProseMirrorNode {
  const blocks = readBlocks(readDraftMarkdown(withStandIns(markdown)));
  const doc = promptNodes.doc.create(
    null,
    blocks.length > 0 ? blocks : promptNodes.paragraph.create(),
  );
  documentTexts.set(doc, markdown);
  return doc;
}

/** The message a document says. A document nobody edited says the text it was read from. */
export function readPromptDocText(doc: ProseMirrorNode): string {
  const known = documentTexts.get(doc);
  if (known !== undefined) return known;
  const text = withoutStandIns(writeDraftMarkdown(writeBlocks(doc)));
  documentTexts.set(doc, text);
  return text;
}

function readBlocks(blocks: readonly DraftBlock[]): ProseMirrorNode[] {
  return blocks.map((block) => {
    const node = readBlock(block);
    if (block.source !== undefined) blockSources.set(node, block.source);
    return node;
  });
}

function readBlock(block: DraftBlock): ProseMirrorNode {
  switch (block.type) {
    case "line":
      return promptNodes.paragraph.create(null, readInline(block.content));
    case "code":
      return createCodeBlock(withoutStandIns(block.text), withoutStandIns(block.info));
    case "quote":
      return promptNodes.blockquote.create(null, readBlocks(block.blocks));
    case "list": {
      const items = block.items.map((item) =>
        promptNodes.list_item.create({ checked: item.checked ?? null }, readBlocks(item.blocks)),
      );
      return block.start === undefined
        ? promptNodes.bullet_list.create(null, items)
        : promptNodes.ordered_list.create({ start: block.start }, items);
    }
  }
}

export const createCodeBlock = (text: string, info = ""): ProseMirrorNode =>
  promptNodes.code_block.create({ info }, text ? promptSchema.text(text) : null);

function readInline(content: readonly DraftText[]): ProseMirrorNode[] {
  return content.flatMap((run) => {
    const marks: Mark[] = [];
    if (run.bold) marks.push(promptMarks.strong.create());
    if (run.italic) marks.push(promptMarks.em.create());
    if (run.strike) marks.push(promptMarks.strike.create());
    const standIn = run.href ? STAND_IN_TARGET.exec(run.href)?.[1] : undefined;
    const mention = standIn ? readMentionLink(standInLink(standIn)) : null;
    if (mention)
      return Array.from(run.text, () => promptNodes.mention.create(mention, null, marks));
    if (run.code) marks.push(promptMarks.code.create());
    if (run.href) marks.push(promptMarks.link.create({ href: run.href }));
    return [promptSchema.text(withoutStandIns(run.text), marks)];
  });
}

function writeBlocks(parent: ProseMirrorNode): DraftBlock[] {
  return parent.children.map((node) => {
    const source = blockSources.get(node);
    const block = writeBlock(node);
    return source === undefined ? block : { ...block, source };
  });
}

function writeBlock(node: ProseMirrorNode): DraftBlock {
  switch (node.type) {
    case promptNodes.code_block:
      return {
        type: "code",
        info: withStandIns(node.attrs.info as string),
        text: withStandIns(node.textContent),
      };
    case promptNodes.blockquote:
      return { type: "quote", blocks: writeBlocks(node) };
    case promptNodes.bullet_list:
    case promptNodes.ordered_list:
      return {
        type: "list",
        ...(node.type === promptNodes.ordered_list ? { start: node.attrs.start as number } : {}),
        items: node.children.map((item) => ({
          ...(item.attrs.checked === null ? {} : { checked: item.attrs.checked as boolean }),
          blocks: writeBlocks(item),
        })),
      };
    default:
      return { type: "line", content: node.children.map(writeInline) };
  }
}

function writeInline(node: ProseMirrorNode): DraftText {
  const { strong, em, strike, code, link } = promptMarks;
  const has = (type: typeof strong) => type.isInSet(node.marks) !== undefined;
  const style = {
    ...(has(strong) ? { bold: true } : {}),
    ...(has(em) ? { italic: true } : {}),
    ...(has(strike) ? { strike: true } : {}),
  };
  if (node.type === promptNodes.mention) {
    const written = serializeComposerPromptMentionLink(node.attrs as ComposerPromptMentionAttrs);
    return { text: "@", ...style, href: mentionStandIn(written) };
  }
  const isCode = has(code);
  const href = link.isInSet(node.marks)?.attrs.href as string | undefined;
  return {
    text: isCode ? withStandIns(node.text ?? "") : (node.text ?? ""),
    ...style,
    ...(isCode ? { code: true } : {}),
    ...(href === undefined ? {} : { href }),
  };
}

/** Text read as part of a message, to go into another one. */
export function buildPromptTextSlice(markdown: string): Slice {
  const { content } = buildPromptDoc(markdown);
  // Only lines join the text around them; lists, quotes and code stay whole.
  const open = (node: ProseMirrorNode | null) => (node?.type === promptNodes.paragraph ? 1 : 0);
  return new Slice(content, open(content.firstChild), open(content.lastChild));
}

/** Puts message text in place of the selection. */
export function insertPromptText(transaction: Transaction, markdown: string): Transaction {
  const { doc, selection } = transaction;
  if (isPromptCode(selection.$from, selection.$to))
    return transaction.insertText(markdown.replace(/\r\n?/gu, "\n"));
  const isWhole =
    selection.from <= TextSelection.atStart(doc).from &&
    selection.to >= TextSelection.atEnd(doc).to;
  if (!isWhole) {
    const slice = buildPromptTextSlice(markdown);
    return transaction.replaceSelection(joinedToList(selection.$from, slice));
  }
  // A whole message keeps its Blocks as they are, each with the text it was read from.
  transaction.replaceWith(0, doc.content.size, buildPromptDoc(markdown).content);
  return transaction.setSelection(TextSelection.atEnd(transaction.doc));
}

/** Items put into a list continue it. */
export function joinedToList($at: ResolvedPos, slice: Slice): Slice {
  const only = slice.content.childCount === 1 ? slice.content.child(0) : null;
  const list = $at.depth >= 3 ? $at.node(-2) : null;
  if (slice.openStart > 0 || !only || only.type !== list?.type) return slice;
  return new Slice(slice.content, 3, 3);
}

/**
 * What a selection holds, without the Blocks around it: part of a list item's text is only text,
 * while several items are still a list.
 */
export function selectedPromptContent(slice: Slice): Slice {
  let { content, openStart, openEnd } = slice;
  while (openStart > 0 && openEnd > 0 && content.childCount === 1) {
    const only = content.child(0);
    if (only.isTextblock || (isPromptList(only) && only.childCount > 1)) break;
    content = only.content;
    openStart -= 1;
    openEnd -= 1;
  }
  return new Slice(content, openStart, openEnd);
}

/** The Markdown a selection's content says. */
export function writePromptSlice(slice: Slice): string {
  const { content } = slice;
  const only = content.childCount === 1 ? content.child(0) : null;
  // Part of a code block is only the code in it.
  if (only?.type === promptNodes.code_block && slice.openStart > 0) return only.textContent;
  const blocks = content.firstChild?.isInline
    ? Fragment.from(promptNodes.paragraph.create(null, content))
    : content;
  return readPromptDocText(promptNodes.doc.create(null, blocks));
}

export function isPromptDocEmpty(doc: ProseMirrorNode): boolean {
  const only = doc.childCount === 1 ? doc.child(0) : null;
  return only?.type === promptNodes.paragraph && only.content.size === 0;
}
