import {
  baseKeymap,
  chainCommands,
  deleteSelection,
  joinBackward,
  joinForward,
  joinTextblockBackward,
  joinTextblockForward,
  lift,
  liftEmptyBlock,
  selectNodeBackward,
  selectNodeForward,
  splitBlock,
  toggleMark,
} from "@tiptap/pm/commands";
import { closeHistory } from "@tiptap/pm/history";
import { keymap } from "@tiptap/pm/keymap";
import type { MarkType, Node as ProseMirrorNode, NodeType, ResolvedPos } from "@tiptap/pm/model";
import { liftListItem, sinkListItem, splitListItem, wrapInList } from "@tiptap/pm/schema-list";
import {
  Plugin,
  TextSelection,
  type Command,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import { findWrapping } from "@tiptap/pm/transform";
import type { EditorView } from "@tiptap/pm/view";
import { resolveCodexRendererCommandPlatform } from "@/lib/codex-window-runtime";
import { MESSAGE_TEXT_FORMATS, readPageTextFormat } from "@/lib/page-text-formats";
import {
  createCodeBlock,
  isPromptList,
  promptMarks,
  promptNodes,
  promptSchema,
} from "./composer-prompt-document";
import {
  isUrlLikeComposerMentionPath,
  normalizePromptMention,
  parseComposerPromptMentionLink,
} from "./composer-prompt-mentions";

/*
 * Editing a message's formatting: the Markdown that turns into it as it is typed, and the keys
 * that work on lists, quotes and code.
 */

/** The depth of the list item a position is in, or 0. */
function itemDepth($pos: ResolvedPos): number {
  for (let depth = $pos.depth; depth > 0; depth -= 1)
    if ($pos.node(depth).type === promptNodes.list_item) return depth;
  return 0;
}

const inCode = (state: EditorState): boolean =>
  state.selection.$from.parent.type === promptNodes.code_block;

// ── Typed Markdown ─────────────────────────────────────────────────────────────

/** A paragraph that only opens a code block, with what follows the fence. */
const FENCE = /^(?:`{3,}|~{3,}) *([^`]*)$/u;

/**
 * Turns the Markdown a character completed into formatting. `from` and `to` are where the
 * matched text stands. Null leaves the text as typed.
 */
type Conversion = (
  state: EditorState,
  match: RegExpExecArray,
  from: number,
  to: number,
) => Transaction | null;

const wrapLine =
  (type: NodeType, read: (match: RegExpExecArray) => Record<string, unknown> | null): Conversion =>
  (state, match, from, to) => {
    const tr = state.tr.delete(from, to);
    const range = tr.doc.resolve(from).blockRange();
    const wrapping = range && findWrapping(range, type, read(match));
    return wrapping ? tr.wrap(range, wrapping) : null;
  };

const makeTask: Conversion = (state, match, from, to) => {
  const checked = match[1]?.toLowerCase() === "x";
  let { $from } = state.selection;
  let tr = state.tr;
  const depth = itemDepth($from);
  if (depth === 0 || depth !== $from.depth - 1 || $from.index(-1) !== 0) {
    const wrapped = wrapLine(promptNodes.bullet_list, () => null)(state, match, from, to);
    if (!wrapped) return null;
    tr = wrapped;
    $from = tr.selection.$from;
  } else {
    tr.delete(from, to);
  }
  return tr.setNodeAttribute($from.before(-1), "checked", checked);
};

const markText =
  (type: MarkType, delimiter: number): Conversion =>
  (state, match, _from, to) => {
    const text = match[1] ?? "";
    const from = to - text.length - delimiter * 2;
    const tr = state.tr
      .delete(to - delimiter, to)
      .addMark(from + delimiter, to - delimiter, type.create())
      .delete(from, from + delimiter);
    return tr.removeStoredMark(type);
  };

const linkText: Conversion = (state, match, _from, to) => {
  const [, label = "", target = ""] = match;
  const from = to - label.length - target.length - 4;
  if (isUrlLikeComposerMentionPath(target))
    return state.tr
      .delete(from + 1 + label.length, to)
      .addMark(from + 1, from + 1 + label.length, promptMarks.link.create({ href: target }))
      .delete(from, from + 1);
  // Code reads the same way, as in `rows[i](a)`, so only a path or a name is a mention.
  const mention = /^[@$]|\//u.test(`${label}\n${target}`)
    ? parseComposerPromptMentionLink(label, target)
    : null;
  return mention
    ? state.tr.replaceWith(from, to, promptNodes.mention.create(normalizePromptMention(mention)))
    : null;
};

/** By what they complete. Text before an opening mark must leave it able to open one. */
const LINE_CONVERSIONS: readonly (readonly [RegExp, Conversion])[] = [
  [/^[-*+] $/u, wrapLine(promptNodes.bullet_list, () => null)],
  [
    /^(\d{1,3})[.)] $/u,
    wrapLine(promptNodes.ordered_list, ([, start]) => ({ start: Number(start) })),
  ],
  [/^\[([ xX]?)\] $/u, makeTask],
  [/^> $/u, wrapLine(promptNodes.blockquote, () => null)],
  [
    /^(?:`{3}|~{3})([\w+#.-]*) $/u,
    (state, match, from, to) => openCode(state, from, to, match[1] ?? ""),
  ],
];
const TEXT_CONVERSIONS: readonly (readonly [RegExp, Conversion])[] = [
  [/(?<![*\\])\*\*([^\s*](?:[^*]*[^\s*])?)\*\*$/u, markText(promptMarks.strong, 2)],
  [/(?<![*\\\w])\*([^\s*](?:[^*]*[^\s*])?)\*$/u, markText(promptMarks.em, 1)],
  [/(?<![~\\])~~([^\s~](?:[^~]*[^\s~])?)~~$/u, markText(promptMarks.strike, 2)],
  [/(?<![`\\])`([^`\s](?:[^`]*[^`\s])?)`$/u, markText(promptMarks.code, 1)],
  [/(?<![!\\])\[([^[\]\n]+)\]\(([^()\s]+)\)$/u, linkText],
];

function openCode(state: EditorState, from: number, to: number, info: string): Transaction | null {
  const $from = state.doc.resolve(from);
  if ($from.parent.type !== promptNodes.paragraph || $from.parent.content.size !== to - from)
    return null;
  // An item starts with a line, so its code goes under that line.
  if (
    !$from.node(-1).canReplaceWith($from.index(-1), $from.indexAfter(-1), promptNodes.code_block)
  ) {
    const tr = state.tr.delete(from, to).insert(from + 1, createCodeBlock("", info));
    return tr.setSelection(TextSelection.create(tr.doc, from + 2));
  }
  const tr = state.tr.replaceWith($from.before(), $from.after(), createCodeBlock("", info));
  return tr.setSelection(TextSelection.create(tr.doc, $from.before() + 1));
}

/** A closing fence typed on the last line of a code block leaves the block. */
function closeCode(state: EditorState): Transaction | null {
  const { $from } = state.selection;
  const fence = /(?:^|\n)[\t ]*```$/u.exec($from.parent.textContent);
  if (!fence || $from.parentOffset !== $from.parent.content.size) return null;
  const tr = state.tr.delete($from.pos - fence[0].length, $from.pos);
  return leaveBelow(tr, tr.selection.$from.after());
}

/** Puts the caret on the line at `position`, adding one where no line follows. */
function leaveBelow(tr: Transaction, position: number): Transaction {
  if (tr.doc.resolve(position).nodeAfter?.type !== promptNodes.paragraph)
    tr.insert(position, promptNodes.paragraph.create());
  return tr.setSelection(TextSelection.create(tr.doc, position + 1));
}

/** A code block holds only text, so what else is added goes on the line below it. */
export function leaveCodeBlock(tr: Transaction): Transaction {
  const { $from } = tr.selection;
  return $from.parent.type === promptNodes.code_block ? leaveBelow(tr, $from.after()) : tr;
}

function convertTyped(state: EditorState): Transaction | null {
  const { $from, empty } = state.selection;
  if (!empty) return null;
  if (inCode(state)) return closeCode(state);
  if ($from.parent.type !== promptNodes.paragraph) return null;
  const text = $from.parent.textBetween(0, $from.parentOffset, null, "\uFFFC");
  for (const [pattern, convert] of LINE_CONVERSIONS) {
    const match = pattern.exec(text);
    if (match) return convert(state, match, $from.start(), $from.pos);
  }
  for (const [pattern, convert] of TEXT_CONVERSIONS) {
    const match = pattern.exec(text);
    if (!match) continue;
    const from = $from.pos - match[0].length;
    if (state.doc.rangeHasMark(from, $from.pos, promptMarks.code)) continue;
    const converted = convert(state, match, from, $from.pos);
    if (converted) return converted;
  }
  return null;
}

/**
 * Applies a conversion as a step of its own in the undo history: undoing it brings back the
 * characters that were typed, and undoing what came after leaves the formatting.
 */
function convert(view: EditorView): boolean {
  const transaction = convertTyped(view.state);
  if (!transaction) return false;
  view.dispatch(closeHistory(transaction).scrollIntoView());
  view.dispatch(closeHistory(view.state.tr));
  return true;
}

const COMPLETES = new Set([" ", "*", "~", "`", ")"]);

const typedMarkdownPlugin = new Plugin({
  props: {
    handleTextInput(view, from, to, text) {
      if (view.composing || !COMPLETES.has(text.at(-1) ?? "")) return false;
      const typed = view.state.tr.insertText(text, from, to);
      if (!convertTyped(view.state.apply(typed))) return false;
      view.dispatch(typed);
      return convert(view);
    },
    handleDOMEvents: {
      // An input method can type the character that completes a mark.
      compositionend(view) {
        setTimeout(() => {
          if (!view.isDestroyed && !view.composing) convert(view);
        });
        return false;
      },
    },
  },
});

// ── Lists ──────────────────────────────────────────────────────────────────────

/**
 * Keeps lists as the message says them. Neighboring lists of one kind are one list, and a
 * numbered list goes on where the one before it ended, even across blank lines.
 */
const listShapePlugin = new Plugin({
  appendTransaction(transactions, _before, state) {
    if (!transactions.some((transaction) => transaction.docChanged)) return null;
    const { tr } = state;
    const joins: number[] = [];
    const visit = (parent: ProseMirrorNode, start: number): void => {
      let list = null as { readonly type: NodeType; next: number; adjacent: boolean } | null;
      let position = start;
      for (const node of parent.children) {
        if (isPromptList(node)) {
          if (list?.type !== node.type)
            list = { type: node.type, next: (node.attrs.start as number) ?? 1, adjacent: true };
          else if (list.adjacent) joins.push(position);
          else if (node.type === promptNodes.ordered_list && node.attrs.start !== list.next)
            tr.setNodeAttribute(position, "start", list.next);
          list.next += node.childCount;
          list.adjacent = true;
        } else if (list) {
          if (node.type === promptNodes.paragraph && node.content.size === 0) list.adjacent = false;
          else list = null;
        }
        if (!node.isTextblock && !node.isLeaf) visit(node, position + 1);
        position += node.nodeSize;
      }
    };
    visit(state.doc, 0);
    for (const position of joins.reverse()) tr.join(position);
    return tr.docChanged ? tr : null;
  },
});

const toggleList =
  (type: NodeType, checked: boolean | null): Command =>
  (state, dispatch) => {
    const { $from, $to } = state.selection;
    const depth = itemDepth($from);
    if (depth === 0) {
      if (checked === null) return wrapInList(type)(state, dispatch);
      return wrapInList(type)(state, (tr) => {
        const from = tr.mapping.map($from.start(), 1);
        tr.doc.nodesBetween(from, tr.mapping.map($to.end()), (node, position) => {
          if (node.type === promptNodes.list_item)
            tr.setNodeAttribute(position, "checked", checked);
        });
        dispatch?.(tr);
      });
    }
    const list = $from.node(depth - 1);
    const item = $from.node(depth);
    if (list.type === type && (item.attrs.checked === null) === (checked === null))
      return liftListItem(promptNodes.list_item)(state, dispatch);
    const { tr } = state;
    if (list.type !== type) tr.setNodeMarkup($from.before(depth - 1), type);
    state.doc.nodesBetween($from.before(depth), $to.pos, (node, position) => {
      if (node.type === promptNodes.list_item) tr.setNodeAttribute(position, "checked", checked);
    });
    dispatch?.(tr);
    return true;
  };

// ── Lines ──────────────────────────────────────────────────────────────────────

/** A line that only holds an opening fence becomes the code block it opens. */
const openFencedCode: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (!empty || $from.parent.type !== promptNodes.paragraph) return false;
  if ($from.parentOffset !== $from.parent.content.size) return false;
  const fence = FENCE.exec($from.parent.textBetween(0, $from.parentOffset, null, "`"));
  const tr = fence && openCode(state, $from.start(), $from.pos, fence[1]?.trim() ?? "");
  if (!tr) return false;
  dispatch?.(closeHistory(tr).scrollIntoView());
  return true;
};

/** A new line of code starts as far in as the line before it. */
const breakCodeLine: Command = (state, dispatch) => {
  const { $from, $to } = state.selection;
  if (!inCode(state) || !$from.sameParent($to)) return false;
  const line = $from.parent.textBetween(0, $from.parentOffset).split("\n").at(-1) ?? "";
  dispatch?.(state.tr.insertText(`\n${/^[\t ]*/u.exec(line)![0]}`).scrollIntoView());
  return true;
};

const splitItem: Command = (state, dispatch) => {
  const { $from } = state.selection;
  const depth = itemDepth($from);
  if (depth === 0 || depth !== $from.depth - 1) return false;
  const checked = $from.node(depth).attrs.checked === null ? null : false;
  return (
    splitListItem(promptNodes.list_item, { checked })(state, dispatch) ||
    ($from.parent.content.size === 0 && liftListItem(promptNodes.list_item)(state, dispatch))
  );
};

/** Starts a new line, item or line of code; on an empty item or quoted line, leaves instead. */
const insertLine = chainCommands(
  openFencedCode,
  breakCodeLine,
  splitItem,
  liftEmptyBlock,
  splitBlock,
);

/** At the start of an item, a quote or code, takes the line out of it. */
const leaveBackward: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (!empty || $from.parentOffset > 0) return false;
  if (inCode(state)) {
    const lines = $from.parent.textContent
      .split("\n")
      .map((line) => promptNodes.paragraph.create(null, line ? promptSchema.text(line) : null));
    const tr = state.tr.replaceWith($from.before(), $from.after(), lines);
    dispatch?.(tr.setSelection(TextSelection.create(tr.doc, $from.pos)).scrollIntoView());
    return true;
  }
  if ($from.depth < 2 || $from.index(-1) > 0) return false;
  return $from.node(-1).type === promptNodes.list_item
    ? liftListItem(promptNodes.list_item)(state, dispatch)
    : lift(state, dispatch);
};

const backspace = chainCommands(
  deleteSelection,
  leaveBackward,
  joinTextblockBackward,
  joinBackward,
  selectNodeBackward,
);
const deleteForward = chainCommands(
  deleteSelection,
  joinTextblockForward,
  joinForward,
  selectNodeForward,
);

/** From the first or last line of a code block that nothing comes before or after. */
const leaveCode =
  (direction: "up" | "down"): Command =>
  (state, dispatch, view) => {
    const { $from, empty } = state.selection;
    if (!empty || !inCode(state) || view?.endOfTextblock(direction) === false) return false;
    const up = direction === "up";
    const position = up ? $from.before() : $from.after();
    const $edge = state.doc.resolve(position);
    if (up ? $edge.nodeBefore : $edge.nodeAfter) return false;
    // An item starts with a line already.
    if (!$edge.parent.canReplaceWith($edge.index(), $edge.index(), promptNodes.paragraph))
      return false;
    const tr = state.tr.insert(position, promptNodes.paragraph.create());
    dispatch?.(tr.setSelection(TextSelection.create(tr.doc, position + 1)).scrollIntoView());
    return true;
  };

/** Moves the selected lines of code in or out by one tab, as in a Page's code block. */
const indentCode =
  (out: boolean): Command =>
  (state, dispatch) => {
    const { $from, $to } = state.selection;
    if (!inCode(state) || !$from.sameParent($to)) return false;
    const { tr } = state;
    let offset = 0;
    for (const line of $from.parent.textContent.split("\n")) {
      const selected = offset <= $to.parentOffset && offset + line.length >= $from.parentOffset;
      const position = tr.mapping.map($from.start() + offset);
      if (selected && out) tr.delete(position, position + /^(?:\t| {0,2})/u.exec(line)![0].length);
      else if (selected) tr.insertText("\t", position);
      offset += line.length + 1;
    }
    dispatch?.(tr);
    return true;
  };

/** Past the end of inline code, what is typed next is not code. */
const leaveInlineCode: Command = (state, dispatch) => {
  const { selection, storedMarks } = state;
  const { $from, empty } = selection;
  if (!empty || storedMarks || !promptMarks.code.isInSet($from.marks())) return false;
  if ($from.nodeAfter && promptMarks.code.isInSet($from.nodeAfter.marks)) return false;
  dispatch?.(state.tr.removeStoredMark(promptMarks.code));
  return true;
};

/**
 * The keys that belong to what the caret is in, before the Composer's own use of them: Tab moves
 * an item or a line of code, and Enter after an opening fence opens the code.
 */
export function handlePromptEditingKey(view: EditorView, event: KeyboardEvent): boolean {
  if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return false;
  const { state } = view;
  let command: Command;
  if (event.key === "Enter" && !event.shiftKey) command = openFencedCode;
  else if (event.key !== "Tab") return false;
  else if (inCode(state)) command = indentCode(event.shiftKey);
  else if (itemDepth(state.selection.$from) > 0) {
    const move = (event.shiftKey ? liftListItem : sinkListItem)(promptNodes.list_item);
    // The first item cannot go further in, and Tab still stays in the message.
    command = (...input) => move(...input) || true;
  } else return false;
  if (!command(state, (transaction) => view.dispatch(transaction.scrollIntoView()))) return false;
  event.preventDefault();
  event.stopPropagation();
  return true;
}

/** Shows a task as done or not, from its checkbox. */
export function togglePromptTask(view: EditorView, position: number): void {
  const item = view.state.doc.nodeAt(position);
  if (item?.type !== promptNodes.list_item || !view.editable) return;
  view.dispatch(view.state.tr.setNodeAttribute(position, "checked", item.attrs.checked !== true));
}

const formatMarks = {
  bold: promptMarks.strong,
  italic: promptMarks.em,
  strike: promptMarks.strike,
  code: promptMarks.code,
} as const satisfies Record<(typeof MESSAGE_TEXT_FORMATS)[number], MarkType>;

/** Formats on the chords a Page uses, which stay the message's where they have nothing to do. */
const formatKeysPlugin = new Plugin({
  props: {
    handleKeyDown(view, event) {
      const platform = resolveCodexRendererCommandPlatform();
      const format = readPageTextFormat(event, platform, MESSAGE_TEXT_FORMATS);
      if (!format) return false;
      toggleMark(formatMarks[format])(view.state, view.dispatch);
      return true;
    },
  },
});

export const promptEditingPlugins = [
  typedMarkdownPlugin,
  listShapePlugin,
  formatKeysPlugin,
  keymap({
    ...baseKeymap,
    Enter: insertLine,
    "Shift-Enter": insertLine,
    Backspace: backspace,
    "Mod-Backspace": backspace,
    "Shift-Backspace": backspace,
    Delete: deleteForward,
    "Mod-Delete": deleteForward,
    ArrowUp: leaveCode("up"),
    ArrowDown: leaveCode("down"),
    ArrowRight: leaveInlineCode,
    "Mod-Shift-7": toggleList(promptNodes.ordered_list, null),
    "Mod-Shift-8": toggleList(promptNodes.bullet_list, null),
    "Mod-Shift-9": toggleList(promptNodes.bullet_list, false),
  }),
];
