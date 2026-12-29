import { DOMSerializer, Fragment, Slice } from "@tiptap/pm/model";
import { Plugin, TextSelection, type Transaction } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import {
  attachNodexMessageFragment,
  readNodexMessageFragment,
} from "../../../../../shared/clipboard-paste";
import {
  readCodePaste,
  readMarkdownPaste,
  type ClipboardPayload,
  type CopiedCode,
} from "../../../../../shared/markdown";
import {
  buildPromptTextSlice,
  codeLanguage,
  createCodeBlock,
  insertPromptText,
  isPromptCode,
  joinedToList,
  promptMarks,
  promptNodes,
  promptSchema,
  selectedPromptContent,
  writePromptSlice,
} from "./composer-prompt-document";
import {
  isUrlLikeComposerMentionPath,
  mentionDisplayText,
  normalizePromptMention,
  promptMentionNode,
  type ComposerPromptMentionAttrs,
} from "./composer-prompt-mentions";
import { changePastedText } from "./composer-pasted-text-step";
import {
  handleComposerFilePaste,
  takeComposerLibraryImagePaste,
  type ComposerPastedFiles,
} from "./image-attachments/composer-image-data-transfer";

export const COMPOSER_LARGE_PASTE_CHAR_THRESHOLD = 5_000;

export function classifyComposerPaste(text: string): "inline" | "attachment" {
  return text.length >= COMPOSER_LARGE_PASTE_CHAR_THRESHOLD ? "attachment" : "inline";
}

/*
 * A copy says the same thing three ways: what was selected, exactly, for another Composer; rich
 * text for other apps; and the message's Markdown for a place that takes only text.
 */

const portableHtml = new DOMSerializer(
  {
    ...DOMSerializer.nodesFromSchema(promptSchema),
    doc: () => ["div", 0],
    paragraph: () => ["p", 0],
    bullet_list: () => ["ul", 0],
    ordered_list: (node) => ["ol", { start: node.attrs.start as number }, 0],
    list_item: () => ["li", 0],
    blockquote: () => ["blockquote", 0],
    code_block: (node) => {
      const language = codeLanguage(node);
      return ["pre", ["code", language ? { class: `language-${language}` } : {}, 0]];
    },
    mention: (node) => {
      const mention = node.attrs as ComposerPromptMentionAttrs;
      const name = mentionDisplayText(mention);
      return mention.kind === "page" ? ["a", { href: mention.path }, name] : ["span", name];
    },
  },
  {
    link: (mark) => ["a", { href: mark.attrs.href as string }, 0],
    strong: () => ["strong", 0],
    em: () => ["em", 0],
    strike: () => ["s", 0],
    code: () => ["code", 0],
  },
);

function appendPortableHtml(content: Fragment, output: HTMLElement): void {
  const { ownerDocument: document } = output;
  // Neighboring lines are one paragraph, as in the message that is sent.
  let paragraph: HTMLElement | null = null;
  content.forEach((node, _offset, index) => {
    if (node.isInline) {
      output.append(portableHtml.serializeFragment(Fragment.from(node), { document }));
      return;
    }
    if (node.type === promptNodes.paragraph) {
      if (node.content.size === 0) {
        paragraph = null;
        return;
      }
      if (paragraph) paragraph.append(document.createElement("br"));
      else {
        // An item's own line needs no paragraph around it.
        const bare = output.tagName === "LI" && index === 0;
        paragraph = bare ? output : output.appendChild(document.createElement("p"));
      }
      portableHtml.serializeFragment(node.content, { document }, paragraph);
      return;
    }
    paragraph = null;
    const element = portableHtml.serializeNode(
      node.isTextblock ? node : node.copy(Fragment.empty),
      {
        document,
      },
    ) as HTMLElement;
    output.append(element);
    if (node.type === promptNodes.list_item && node.attrs.checked !== null) {
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.disabled = true;
      checkbox.toggleAttribute("checked", node.attrs.checked === true);
      element.append(checkbox, " ");
    }
    if (!node.isTextblock) appendPortableHtml(node.content, element);
  });
}

export function writePromptClipboard(
  clipboard: Pick<DataTransfer, "clearData" | "setData">,
  selection: Slice,
  document: Document,
): void {
  const slice = selectedPromptContent(selection);
  const output = document.createElement("div");
  appendPortableHtml(slice.content, output);
  clipboard.clearData();
  clipboard.setData("text/plain", writePromptSlice(slice));
  clipboard.setData(
    "text/html",
    attachNodexMessageFragment(output.innerHTML, JSON.stringify(slice.toJSON())),
  );
}

export const promptClipboardPlugin = new Plugin({
  props: {
    clipboardTextParser: (text) => buildPromptTextSlice(text),
    clipboardTextSerializer: (slice) => writePromptSlice(selectedPromptContent(slice)),
    handleDOMEvents: {
      copy: copySelection,
      cut: copySelection,
    },
  },
});

function copySelection(view: EditorView, event: ClipboardEvent): boolean {
  const { selection, tr } = view.state;
  if (selection.empty || !event.clipboardData) return false;
  event.preventDefault();
  writePromptClipboard(event.clipboardData, selection.content(), view.dom.ownerDocument);
  if (event.type === "cut" && view.editable)
    view.dispatch(tr.deleteSelection().scrollIntoView().setMeta("uiEvent", "cut"));
  return true;
}

/** What another Composer copied. Any page can write one, so it is checked as input from outside. */
function readCopiedMessage(html: string): Slice | null {
  const fragment = readNodexMessageFragment(html);
  if (fragment === null) return null;
  try {
    const slice = Slice.fromJSON(promptSchema, JSON.parse(fragment));
    slice.content.forEach((node) => node.check());
    return new Slice(withCheckedMentions(slice.content), slice.openStart, slice.openEnd);
  } catch {
    return null;
  }
}

function withCheckedMentions(content: Fragment): Fragment {
  return Fragment.from(
    content.content.map((node) =>
      node.type === promptNodes.mention
        ? node.type.create(
            normalizePromptMention(node.attrs as ComposerPromptMentionAttrs),
            null,
            node.marks,
          )
        : node.copy(withCheckedMentions(node.content)),
    ),
  );
}

/** HTML another Agent's Composer writes mentions into; the editor reads that HTML itself. */
const MENTION_SELECTOR = (promptMentionNode.parseDOM ?? [])
  .flatMap((rule) => (rule.tag ? [rule.tag] : []))
  .join(", ");

const hasMentionHtml = (html: string): boolean =>
  html.includes("mention") &&
  new DOMParser().parseFromString(html, "text/html").querySelector(MENTION_SELECTOR) !== null;

export interface ComposerPasteOwners {
  readonly onPasteFiles?: (payload: ComposerPastedFiles) => boolean;
  /** Takes text too long for the prompt, and names it for `onPastedTextChange`. */
  readonly onLargeTextPaste?: (text: string) => string | null;
}

/**
 * Pastes into a message: its images and its long text beside the words, and everything else
 * among them, with the formatting it was copied with.
 */
export function handleComposerPaste(
  view: EditorView,
  event: ClipboardEvent,
  { onPasteFiles, onLargeTextPaste }: ComposerPasteOwners,
): boolean {
  if (handleComposerFilePaste(event, onPasteFiles)) return true;
  const library = takeComposerLibraryImagePaste(event, onPasteFiles);
  if (library?.text === null) {
    event.preventDefault();
    return true;
  }
  const { clipboardData } = event;
  if (!clipboardData) return false;
  const clipboard: ClipboardPayload = {
    types: Array.from(clipboardData.types ?? []),
    getData: (format) => clipboardData.getData(format),
  };
  const html = clipboard.getData("text/html");
  const readByEditor = !library && hasMentionHtml(html);
  const markdown = library ? library.text : readByEditor ? null : readMarkdownPaste(clipboard);
  const plain = clipboard.getData("text/plain");
  if (pasteLargeText(view, event, markdown ?? plain, onLargeTextPaste)) return true;
  const { $from, $to } = view.state.selection;
  const transaction = isPromptCode($from, $to)
    ? plain && insertPromptText(view.state.tr, plain)
    : (pasteAddress(view, plain) ??
      pasteCopiedMessage(view, library ? "" : html) ??
      pasteCode(view, readCodePaste(clipboard)) ??
      (markdown === null ? null : insertPromptText(view.state.tr, markdown)));
  if (!transaction) return false;
  event.preventDefault();
  view.dispatch(transaction.scrollIntoView().setMeta("paste", true).setMeta("uiEvent", "paste"));
  return true;
}

/** Long text joins the message as a card beside its words, in place of what was selected. */
function pasteLargeText(
  view: EditorView,
  event: ClipboardEvent,
  text: string,
  onLargeTextPaste: ComposerPasteOwners["onLargeTextPaste"],
): boolean {
  const { clipboardData } = event;
  if (
    (clipboardData?.files?.length ?? 0) > 0 ||
    Array.from(clipboardData?.items ?? []).some((item) => item.kind === "file")
  )
    return false;
  if (classifyComposerPaste(text) !== "attachment") return false;
  const id = onLargeTextPaste?.(text);
  if (!id) return false;
  event.preventDefault();
  view.dispatch(changePastedText(view.state.tr.deleteSelection(), id, true).scrollIntoView());
  return true;
}

/** An address pasted over words links them. */
function pasteAddress(view: EditorView, plain: string): Transaction | null {
  const { selection, tr } = view.state;
  const href = plain.trim();
  if (selection.empty || !selection.$from.sameParent(selection.$to)) return null;
  if (/\s/u.test(href) || !isUrlLikeComposerMentionPath(href)) return null;
  return tr
    .addMark(selection.from, selection.to, promptMarks.link.create({ href }))
    .setSelection(TextSelection.create(tr.doc, selection.to));
}

function pasteCopiedMessage(view: EditorView, html: string): Transaction | null {
  const slice = readCopiedMessage(html);
  const { selection, tr } = view.state;
  return slice && tr.replaceSelection(joinedToList(selection.$from, slice));
}

/** Several lines of code are a code block, with room to write after it. One line is text. */
function pasteCode(view: EditorView, code: CopiedCode | null): Transaction | null {
  if (!code) return null;
  const { tr } = view.state;
  if (!code.text.includes("\n")) return tr.insertText(code.text);
  tr.replaceSelection(new Slice(Fragment.from(createCodeBlock(code.text, code.language)), 0, 0));
  const { $from } = tr.selection;
  if ($from.parent.type !== promptNodes.code_block) return tr;
  const after = $from.after();
  if (!tr.doc.resolve(after).nodeAfter) tr.insert(after, promptNodes.paragraph.create());
  return tr.setSelection(TextSelection.near(tr.doc.resolve(after)));
}
