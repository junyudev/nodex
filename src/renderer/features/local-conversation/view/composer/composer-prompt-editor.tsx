import { subscribeDocumentFontsReady } from "@/lib/document-font-readiness";
import { isCaretAtTextStart } from "@/lib/caret-at-text-start";
import { yieldBoldAtTextStart } from "@/lib/keyboard-action-runtime";
import { cn } from "@/lib/utils";
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  type RefObject,
} from "react";
import {
  COMPOSER_PROMPT_SCROLL_CLASS_NAME,
  COMPOSER_PROMPT_TEXT_CLASS_NAME,
} from "@/components/composer/composer-surface";
import type { ComposerPredictionResult } from "../../../../../shared/composer-prediction";
import {
  handleComposerPredictionKey,
  composerPredictionPluginKey,
  createComposerPredictionPlugin,
  setComposerPrediction,
  setComposerPredictionDocument,
  type ComposerPredictionInteraction,
} from "./composer-prediction-plugin";
import { appendDictatedText } from "@/features/dictation/composer-dictation-target";
import {
  composerDictationPlugin,
  createComposerDictationEditor,
  type ComposerDictationEditor,
} from "./composer-dictation-editor";
import { readComposerEditorSelection } from "./composer-editor-selection";
import { changePastedText, readPastedTextChanges } from "./composer-pasted-text-step";
import { history, redo, undo } from "@tiptap/pm/history";
import { keymap } from "@tiptap/pm/keymap";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { EditorState, Plugin, Selection, TextSelection, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet, EditorView } from "@tiptap/pm/view";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import {
  composerSuggestionPluginKey,
  createComposerSuggestionPlugin,
  createComposerSuggestionTransaction,
  inactiveComposerSuggestionState,
  readComposerSuggestionState,
  type ComposerSlashSuggestionSource,
  type ComposerSuggestionState,
  type ComposerSuggestionTransactionMeta,
} from "./composer-suggestion-state";
import type { ComposerPastedFiles } from "./image-attachments/composer-image-data-transfer";
import {
  createComposerPromptKeywordsPlugin,
  type ComposerPromptKeyword,
} from "./composer-prompt-keywords";
import { handleComposerPaste, promptClipboardPlugin } from "./composer-prompt-clipboard";
import {
  buildPromptDoc,
  insertPromptText,
  isPromptDocEmpty,
  promptSchema,
  readPromptDocText,
} from "./composer-prompt-document";
import {
  handlePromptEditingKey,
  leaveCodeBlock,
  promptEditingPlugins,
} from "./composer-prompt-editing";
import {
  createMentionNodeView,
  normalizePromptMention,
  projectPromptMentionMetadata,
  serializeComposerPromptMentionLink,
  type ComposerPromptMentionInput,
  type ComposerPromptMentionMetadataInventory,
} from "./composer-prompt-mentions";
import { createPromptItemNodeView } from "./composer-prompt-item-view";

export type ComposerSuggestionAction =
  | "backspace"
  | "complete-query"
  | "dismiss"
  | "insert-mention"
  | "next"
  | "previous";

export interface ComposerPromptEditorHandle {
  readDictation: () => ComposerDictationEditor | null;
  getElement: () => HTMLElement | null;
  focus: () => void;
  focusAtEnd: () => void;
  focusAtSelection: (range?: { from: number; to: number } | null) => void;
  setText: (text: string) => string;
  setPromptText: (text: string) => string;
  insertText: (text: string) => string;
  insertDictationText: (text: string) => string;
  insertMention: (mention: ComposerPromptMentionInput) => string;
  /** Takes pasted text out of the message, or puts it at the cursor as words. Undo reverses it. */
  detachPastedText: (id: string, words?: string) => void;
  completeSuggestionQuery: (query: string) => void;
  replaceTextRange: (range: { from: number; to: number; text: string }) => string;
  clearRange: (range: { from: number; to: number }) => string;
  toggleContextSuggestions: () => void;
  openSlashSubmenu: (source: ComposerSlashSuggestionSource | null) => void;
  closeSuggestions: () => void;
  dismissSuggestions: () => void;
  getSelection: () => { from: number; to: number } | null;
  getSuggestionState: () => ComposerSuggestionState;
  getText: () => string;
  getPersistedText: () => string;
  isCursorAtEnd: () => boolean;
  syncMentionMetadata: (inventory: ComposerPromptMentionMetadataInventory) => void;
}

function withLiveDictation(
  handle: Omit<ComposerPromptEditorHandle, "readDictation">,
  dictation: RefObject<ComposerDictationEditor | null>,
): ComposerPromptEditorHandle {
  return {
    ...handle,
    // Keep the live reader off the handle's property descriptors.
    readDictation: () => dictation.current,
  };
}

interface ComposerPromptEditorProps {
  value: string;
  placeholder: string;
  /** What the message is for, where the placeholder does not say it. */
  label?: string;
  disabled: boolean;
  /** False where the message goes to no chat, so a chat's focus never lands in it. */
  chatComposer?: boolean;
  singleLine?: boolean;
  compact?: boolean;
  allowSlashCommands?: boolean;
  /** False where a message carries only its words, so `@` and `$` complete nothing. */
  allowMentions?: boolean;
  /** Words the chat's Agent reacts to in a message; highlighted and explained on hover. */
  promptKeywords?: readonly ComposerPromptKeyword[];
  onChange: (value: string) => void;
  onOpenSkill?: (skill: { readonly name: string; readonly path: string }) => void;
  onKeyDown: (event: KeyboardEvent) => boolean;
  /** Takes text too long for the prompt, and names it for `onPastedTextChange`. */
  onLargeTextPaste?: (text: string) => string | null;
  /** Pasted text joined or left the message, by an edit or by undoing one. */
  onPastedTextChange?: (id: string, attached: boolean) => void;
  onPasteFiles?: (payload: ComposerPastedFiles) => boolean;
  onSuggestionStateChange?: (state: ComposerSuggestionState) => void;
  onSuggestionAction?: (action: ComposerSuggestionAction) => boolean;
  onIntrinsicContentWidthChange?: (widthPx: number) => void;
  prediction?: ComposerPredictionResult | null;
  onPredictionInteraction?: (interaction: ComposerPredictionInteraction) => void;
  "data-composer-prompt-frame"?: "true";
  className?: string;
}

export function measureComposerPromptIntrinsicWidth(element: HTMLElement): number {
  const hasContent = Boolean(
    element.textContent?.length || element.querySelector("[data-composer-mention='true']"),
  );
  if (!hasContent) return 0;

  const previousStyle = element.getAttribute("style");
  try {
    element.style.position = "fixed";
    element.style.visibility = "hidden";
    element.style.width = "max-content";
    element.style.minWidth = "0";
    element.style.maxWidth = "none";
    return Math.max(0, element.getBoundingClientRect().width);
  } finally {
    if (previousStyle === null) {
      element.removeAttribute("style");
    } else {
      element.setAttribute("style", previousStyle);
    }
  }
}

function buildPromptEditorAttributes({
  label,
  chatComposer,
  singleLine,
  disabled,
  compact,
}: {
  label: string;
  chatComposer: boolean;
  singleLine: boolean;
  disabled: boolean;
  compact: boolean;
}): Record<string, string> {
  return {
    role: "textbox",
    "aria-multiline": "true",
    "aria-label": label,
    ...(disabled ? { "aria-disabled": "true" } : {}),
    "data-virtualkeyboard": "true",
    "data-message-editor": "true",
    ...(chatComposer ? { "data-codex-composer": "true" } : {}),
    // Explicit focusability keeps the caret through readonly submit state. Skip it on Tab
    // while it cannot take input.
    tabindex: disabled ? "-1" : "0",
    spellcheck: "true",
    translate: "no",
    style: [
      "font-size: var(--codex-chat-font-size)",
      "height: auto",
      "resize: none",
      `min-height: ${compact ? "0" : singleLine ? "1.25rem" : "2.75rem"}`,
    ].join("; "),
  };
}

function replacePromptTextRange(
  transaction: Transaction,
  range: { from: number; to: number; text: string },
): Transaction {
  if (!/[\r\n]/u.test(range.text)) {
    return transaction.insertText(range.text, range.from, range.to);
  }

  const textSelection = TextSelection.create(transaction.doc, range.from, range.to);
  return insertPromptText(transaction.setSelection(textSelection), range.text);
}

function getPromptDocEndSelection(doc: ProseMirrorNode) {
  return TextSelection.atEnd(doc);
}

function createPromptPlaceholderPlugin(
  placeholderRef: { current: string },
  disabled: () => boolean,
): Plugin {
  return new Plugin({
    props: {
      decorations(state) {
        if (!isPromptDocEmpty(state.doc)) return null;
        const prediction = composerPredictionPluginKey.getState(state);
        if (
          prediction &&
          !prediction.hiddenForComposition &&
          !disabled() &&
          !readComposerSuggestionState(state).active
        )
          return null;

        const firstParagraph = state.doc.firstChild;
        if (!firstParagraph) return null;

        return DecorationSet.create(state.doc, [
          Decoration.node(0, firstParagraph.nodeSize, {
            class: "placeholder",
            "data-placeholder": placeholderRef.current,
          }),
        ]);
      },
    },
  });
}

// Plugin definitions are shared. Each EditorState owns a separate undo history.
const promptHistory = history();
const promptHistoryKeys = keymap({ "Mod-z": undo, "Shift-Mod-z": redo, "Mod-y": redo });

function createPromptEditorState(
  value: string,
  placeholderRef: { current: string },
  allowSlashCommands = true,
  predictionOptions: Parameters<typeof createComposerPredictionPlugin>[0],
  promptKeywordsRef: { readonly current: readonly ComposerPromptKeyword[] | undefined },
  allowMentionsRef: { readonly current: boolean },
): EditorState {
  const doc = buildPromptDoc(value);
  return EditorState.create({
    schema: promptSchema,
    doc,
    selection: getPromptDocEndSelection(doc),
    // Direct EditorView handlers own composer shortcuts first. Unconsumed
    // editing keys fall through to ProseMirror's structural commands.
    plugins: [
      composerDictationPlugin,
      promptHistory,
      promptHistoryKeys,
      createComposerSuggestionPlugin({
        allowSlashCommands,
        allowMentions: () => allowMentionsRef.current,
      }),
      createComposerPredictionPlugin(predictionOptions),
      ...promptEditingPlugins,
      promptClipboardPlugin,
      createPromptPlaceholderPlugin(placeholderRef, predictionOptions.disabled),
      createComposerPromptKeywordsPlugin(promptKeywordsRef),
    ],
  });
}

export const ComposerPromptEditor = forwardRef<
  ComposerPromptEditorHandle,
  ComposerPromptEditorProps
>(function ComposerPromptEditor(
  {
    value,
    placeholder,
    label = placeholder,
    disabled,
    chatComposer = true,
    singleLine = false,
    compact = false,
    allowSlashCommands = true,
    allowMentions = true,
    promptKeywords,
    onChange,
    onOpenSkill,
    onKeyDown,
    onLargeTextPaste,
    onPastedTextChange,
    onPasteFiles,
    onSuggestionStateChange,
    onSuggestionAction,
    onIntrinsicContentWidthChange,
    prediction = null,
    onPredictionInteraction,
    "data-composer-prompt-frame": dataComposerPromptFrame,
    className,
  },
  ref,
) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const dictationRef = useRef<ComposerDictationEditor | null>(null);
  const valueRef = useRef(value);
  const onChangeRef = useRef(onChange);
  const onKeyDownRef = useRef(onKeyDown);
  const onLargeTextPasteRef = useRef(onLargeTextPaste);
  const onPastedTextChangeRef = useRef(onPastedTextChange);
  const onPasteFilesRef = useRef(onPasteFiles);
  const onSuggestionStateChangeRef = useRef(onSuggestionStateChange);
  const onSuggestionActionRef = useRef(onSuggestionAction);
  const onIntrinsicContentWidthChangeRef = useRef(onIntrinsicContentWidthChange);
  const placeholderRef = useRef(placeholder);
  const attributesRef = useRef<Record<string, string>>({});
  const allowSlashCommandsRef = useRef(allowSlashCommands);
  const allowMentionsRef = useRef(allowMentions);
  const promptKeywordsRef = useRef(promptKeywords);
  const disabledRef = useRef(disabled);
  const predictionRef = useRef(prediction);
  const onPredictionInteractionRef = useRef(onPredictionInteraction);
  const mentionInventoryRef = useRef<ComposerPromptMentionMetadataInventory | null>(null);
  const attributes = useMemo(
    () => buildPromptEditorAttributes({ label, chatComposer, singleLine, compact, disabled }),
    [label, chatComposer, singleLine, compact, disabled],
  );
  useLayoutEffect(() => {
    const redraw =
      placeholderRef.current !== placeholder ||
      attributesRef.current !== attributes ||
      promptKeywordsRef.current !== promptKeywords;
    valueRef.current = value;
    onChangeRef.current = onChange;
    onKeyDownRef.current = onKeyDown;
    onLargeTextPasteRef.current = onLargeTextPaste;
    onPastedTextChangeRef.current = onPastedTextChange;
    onPasteFilesRef.current = onPasteFiles;
    onSuggestionStateChangeRef.current = onSuggestionStateChange;
    onSuggestionActionRef.current = onSuggestionAction;
    onIntrinsicContentWidthChangeRef.current = onIntrinsicContentWidthChange;
    placeholderRef.current = placeholder;
    attributesRef.current = attributes;
    allowSlashCommandsRef.current = allowSlashCommands;
    allowMentionsRef.current = allowMentions;
    promptKeywordsRef.current = promptKeywords;
    disabledRef.current = disabled;
    predictionRef.current = prediction;
    onPredictionInteractionRef.current = onPredictionInteraction;
    // setProps also recomputes editability and decorations. Mount already uses these values.
    if (redraw) {
      viewRef.current?.setProps({ attributes });
    }
  });

  const predictionOptions = useMemo(
    () => ({
      initialPrediction: () => predictionRef.current,
      parsePromptText: (text: string) => {
        const doc = buildPromptDoc(text);
        return mentionInventoryRef.current
          ? projectPromptMentionMetadata(doc, mentionInventoryRef.current)
          : doc;
      },
      getText: readPromptDocText,
      disabled: () => disabledRef.current,
      onInteraction: (interaction: ComposerPredictionInteraction) =>
        onPredictionInteractionRef.current?.(interaction),
    }),
    [],
  );

  const emitSuggestionState = useCallback((view: EditorView | null) => {
    onSuggestionStateChangeRef.current?.(
      view ? readComposerSuggestionState(view.state) : inactiveComposerSuggestionState(),
    );
  }, []);

  const reportIntrinsicContentWidth = useCallback(() => {
    const element = viewRef.current?.dom;
    if (!(element instanceof HTMLElement)) return;
    onIntrinsicContentWidthChangeRef.current?.(measureComposerPromptIntrinsicWidth(element));
  }, []);

  const dispatchSuggestionMeta = useCallback(
    (view: EditorView, meta: ComposerSuggestionTransactionMeta) => {
      view.dispatch(createComposerSuggestionTransaction(view.state, meta));
    },
    [],
  );

  const handleSuggestionKeyDown = useCallback(
    (view: EditorView, event: KeyboardEvent): boolean => {
      const suggestion = readComposerSuggestionState(view.state);
      if (!suggestion.active) return false;

      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        dispatchSuggestionMeta(view, { type: "dismiss" });
        onSuggestionActionRef.current?.("dismiss");
        return true;
      }

      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const handled =
          onSuggestionActionRef.current?.(event.key === "ArrowDown" ? "next" : "previous") === true;
        if (!handled) return false;
        event.preventDefault();
        event.stopPropagation();
        return true;
      }

      if (event.key === "Enter" || event.key === "Tab") {
        const action = event.key === "Tab" ? "complete-query" : "insert-mention";
        if (onSuggestionActionRef.current?.(action) !== true) return false;
        event.preventDefault();
        event.stopPropagation();
        return true;
      }

      if (event.key === "Backspace" && suggestion.kind === "slash-command") {
        const range = suggestion.range;
        const selectionOutsideRange =
          suggestion.activation === "synthetic" &&
          range !== null &&
          (!view.state.selection.empty ||
            view.state.selection.from < range.from ||
            view.state.selection.from > range.to);
        if (selectionOutsideRange) {
          dispatchSuggestionMeta(view, { type: "close" });
          onSuggestionActionRef.current?.("backspace");
          return true;
        }
        if (suggestion.query.length > 0) return false;
        if (suggestion.source !== null) {
          dispatchSuggestionMeta(view, {
            type: "set-source",
            source: null,
          });
          onSuggestionActionRef.current?.("backspace");
          return true;
        }
        if (suggestion.activation === "synthetic") {
          dispatchSuggestionMeta(view, { type: "close" });
          onSuggestionActionRef.current?.("backspace");
          return true;
        }
      }

      return false;
    },
    [dispatchSuggestionMeta],
  );

  const setText = useCallback((text: string) => {
    const view = viewRef.current;
    if (!view) {
      onChangeRef.current(text);
      return text;
    }

    const transaction = view.state.tr.replaceWith(
      0,
      view.state.doc.content.size,
      buildPromptDoc(text).content,
    );
    transaction.setSelection(getPromptDocEndSelection(transaction.doc)).scrollIntoView();
    view.dispatch(transaction);
    return readPromptDocText(view.state.doc);
  }, []);

  const replaceTextRange = useCallback((range: { from: number; to: number; text: string }) => {
    const view = viewRef.current;
    if (!view) {
      const nextValue = `${valueRef.current.slice(0, range.from)}${range.text}${valueRef.current.slice(range.to)}`;
      onChangeRef.current(nextValue);
      return nextValue;
    }

    const from = Math.max(0, Math.min(range.from, view.state.doc.content.size));
    const to = Math.max(from, Math.min(range.to, view.state.doc.content.size));
    view.dispatch(
      replacePromptTextRange(view.state.tr, {
        from,
        to,
        text: range.text,
      }).scrollIntoView(),
    );
    view.focus();
    return readPromptDocText(view.state.doc);
  }, []);

  const focusAtSelection = useCallback((range?: { from: number; to: number } | null) => {
    const view = viewRef.current;
    if (!view) return;
    const { doc, tr } = view.state;
    const selection =
      range && range.to <= doc.content.size
        ? TextSelection.between(doc.resolve(range.from), doc.resolve(range.to))
        : getPromptDocEndSelection(doc);
    view.dispatch(tr.setSelection(selection).scrollIntoView());
    view.focus();
  }, []);

  useImperativeHandle(
    ref,
    () =>
      withLiveDictation(
        {
          getElement: () => viewRef.current?.dom ?? null,
          focus: () => {
            const view = viewRef.current;
            // A message being sent takes no input, and still keeps the caret for the next one.
            if (view?.editable) view.focus();
            else view?.dom.focus({ preventScroll: true });
          },
          focusAtEnd: () => focusAtSelection(),
          focusAtSelection,
          setText,
          setPromptText: setText,
          insertText: (text: string) => {
            const view = viewRef.current;
            if (!view) {
              const nextValue = `${valueRef.current}${text}`;
              onChangeRef.current(nextValue);
              return nextValue;
            }

            const { from, to } = view.state.selection;
            view.dispatch(
              replacePromptTextRange(view.state.tr, { from, to, text }).scrollIntoView(),
            );
            view.focus();
            return readPromptDocText(view.state.doc);
          },
          insertDictationText: (transcript: string) => {
            const text = transcript.trim();
            const view = viewRef.current;
            const current = view ? readPromptDocText(view.state.doc) : valueRef.current;
            if (!text) return current;
            if (!view) {
              const next = appendDictatedText(current, text);
              onChangeRef.current(next);
              return next;
            }
            const { doc } = view.state;
            const { from, to } = readComposerEditorSelection(view) ?? getPromptDocEndSelection(doc);
            const before = doc.textBetween(Math.max(0, from - 1), from, "\n");
            const after = doc.textBetween(to, Math.min(doc.content.size, to + 1), "\n");
            const inserted = `${before && !/\s$/u.test(before) ? " " : ""}${text}${after && !/^\s/u.test(after) ? " " : ""}`;
            const transaction = replacePromptTextRange(view.state.tr, { from, to, text: inserted });
            transaction.setSelection(
              TextSelection.create(transaction.doc, transaction.mapping.map(to)),
            );
            view.dispatch(transaction.scrollIntoView());
            view.focus();
            return readPromptDocText(view.state.doc);
          },
          completeSuggestionQuery: (query) => {
            const view = viewRef.current;
            if (!view) return;
            const suggestion = readComposerSuggestionState(view.state);
            if (!suggestion.active || !suggestion.range) return;
            replaceTextRange({ ...suggestion.range, text: `${suggestion.trigger ?? "@"}${query}` });
          },
          insertMention: (mention) => {
            const view = viewRef.current;
            const normalizedMention = normalizePromptMention(mention);
            if (!normalizedMention.name || !normalizedMention.path) {
              return dictationRef.current
                ? readPromptDocText(dictationRef.current.document)
                : view
                  ? readPromptDocText(view.state.doc)
                  : valueRef.current;
            }
            if (!view) {
              const nextValue = `${valueRef.current}${serializeComposerPromptMentionLink(normalizedMention)} `;
              onChangeRef.current(nextValue);
              return nextValue;
            }

            const suggestion = readComposerSuggestionState(view.state);
            let transaction = view.state.tr;
            const { from, to } =
              (suggestion.active && suggestion.range) || leaveCodeBlock(transaction).selection;
            const mentionNode = promptSchema.nodes.mention.create(normalizedMention);
            const stepsBefore = transaction.mapping.maps.length;
            transaction = transaction.replaceRangeWith(from, to, mentionNode);
            const mentionEnd =
              transaction.mapping.slice(stepsBefore).map(from, -1) + mentionNode.nodeSize;
            const resolvedEnd = transaction.doc.resolve(mentionEnd);
            const nextTextCharacter =
              resolvedEnd.parentOffset < resolvedEnd.parent.content.size
                ? resolvedEnd.parent.childAfter(resolvedEnd.parentOffset).node?.text?.[0]
                : undefined;
            const cursor =
              nextTextCharacter && /\s/u.test(nextTextCharacter) ? mentionEnd : mentionEnd + 1;
            if (cursor > mentionEnd) {
              transaction = transaction.insertText(" ", mentionEnd);
            }
            transaction
              .setSelection(
                TextSelection.create(
                  transaction.doc,
                  Math.min(cursor, transaction.doc.content.size),
                ),
              )
              .setMeta(composerSuggestionPluginKey, { type: "close" })
              .scrollIntoView();
            view.dispatch(transaction);
            view.focus();
            return readPromptDocText(view.state.doc);
          },
          detachPastedText: (id, words = "") => {
            const view = viewRef.current;
            if (!view) {
              if (words) onChangeRef.current(`${valueRef.current}${words}`);
              onPastedTextChangeRef.current?.(id, false);
              return;
            }
            const transaction = view.state.tr;
            if (words) insertPromptText(transaction, words);
            view.dispatch(changePastedText(transaction, id, false).scrollIntoView());
            view.focus();
          },
          replaceTextRange,
          clearRange: (range) => replaceTextRange({ ...range, text: "" }),
          toggleContextSuggestions: () => {
            const view = viewRef.current;
            if (!view) return;
            const suggestion = readComposerSuggestionState(view.state);
            dispatchSuggestionMeta(
              view,
              suggestion.active &&
                suggestion.activation === "synthetic" &&
                suggestion.trigger === "+"
                ? { type: "close" }
                : {
                    type: "open-synthetic",
                    from: view.state.selection.from,
                    kind: "at-mention",
                    trigger: "+",
                  },
            );
            view.focus();
          },
          openSlashSubmenu: (source) => {
            const view = viewRef.current;
            if (!view) return;
            const suggestion = readComposerSuggestionState(view.state);
            if (
              suggestion.active &&
              suggestion.kind === "slash-command" &&
              suggestion.range !== null
            ) {
              const queryFrom = suggestion.anchorPos ?? suggestion.range.from;
              const transaction = view.state.tr;
              if (suggestion.range.to > queryFrom) {
                transaction.delete(queryFrom, suggestion.range.to);
              }
              view.dispatch(
                transaction.setMeta(composerSuggestionPluginKey, {
                  type: "set-source",
                  source,
                } satisfies ComposerSuggestionTransactionMeta),
              );
            } else if (source !== null) {
              const transaction = view.state.tr;
              if (!transaction.selection.empty) {
                transaction.setSelection(
                  TextSelection.create(transaction.doc, transaction.selection.to),
                );
              }
              view.dispatch(
                transaction.setMeta(composerSuggestionPluginKey, {
                  type: "open-synthetic",
                  from: transaction.selection.from,
                  kind: "slash-command",
                  trigger: "/",
                } satisfies ComposerSuggestionTransactionMeta),
              );
              dispatchSuggestionMeta(view, { type: "set-source", source });
            }
            view.focus();
          },
          closeSuggestions: () => {
            const view = viewRef.current;
            if (!view) return;
            dispatchSuggestionMeta(view, { type: "close" });
          },
          dismissSuggestions: () => {
            const view = viewRef.current;
            if (!view) return;
            dispatchSuggestionMeta(view, { type: "dismiss" });
          },
          getSelection: () => {
            const view = viewRef.current;
            if (!view) return null;
            const { from, to } = readComposerEditorSelection(view) ?? view.state.selection;
            return { from, to };
          },
          getSuggestionState: () => {
            const view = viewRef.current;
            return view
              ? readComposerSuggestionState(view.state)
              : inactiveComposerSuggestionState();
          },
          getText: () => {
            const view = viewRef.current;
            return dictationRef.current
              ? readPromptDocText(dictationRef.current.document)
              : view
                ? readPromptDocText(view.state.doc)
                : valueRef.current;
          },
          getPersistedText: () => {
            const view = viewRef.current;
            return dictationRef.current
              ? readPromptDocText(dictationRef.current.document)
              : view
                ? readPromptDocText(view.state.doc)
                : valueRef.current;
          },
          isCursorAtEnd: () => {
            const view = viewRef.current;
            if (!view || !view.state.selection.empty) return false;

            const domSelection = view.dom.ownerDocument.getSelection();
            if (!domSelection || !domSelection.isCollapsed || domSelection.rangeCount === 0)
              return false;
            if (!domSelection.anchorNode || !view.dom.contains(domSelection.anchorNode))
              return false;

            const endPosition = getPromptDocEndSelection(view.state.doc).from;
            if (view.state.selection.from !== endPosition) return false;

            try {
              return (
                view.posAtDOM(domSelection.anchorNode, domSelection.anchorOffset) === endPosition
              );
            } catch {
              return true;
            }
          },
          syncMentionMetadata: (inventory) => {
            mentionInventoryRef.current = inventory;
            const view = viewRef.current;
            if (!view) return;
            const doc = projectPromptMentionMetadata(view.state.doc, inventory);
            const transaction = view.state.tr;
            doc.descendants((node, position) => {
              const previous = view.state.doc.nodeAt(position);
              if (node.type.name === "mention" && previous && !node.sameMarkup(previous))
                transaction.setNodeMarkup(position, undefined, node.attrs);
            });
            if (transaction.docChanged) view.dispatch(transaction);
            const predictionState = composerPredictionPluginKey.getState(view.state);
            if (predictionState)
              setComposerPredictionDocument(
                view,
                projectPromptMentionMetadata(predictionState.doc, inventory),
              );
          },
        },
        dictationRef,
      ),
    [dispatchSuggestionMeta, focusAtSelection, replaceTextRange, setText],
  );

  const focusedSelectionRef = useRef<ReturnType<Selection["toJSON"]> | null>(null);
  useLayoutEffect(() => {
    const mount = mountRef.current;
    if (!mount || viewRef.current) return;

    const view = new EditorView(mount, {
      nodeViews: { mention: createMentionNodeView, list_item: createPromptItemNodeView },
      state: createPromptEditorState(
        valueRef.current,
        placeholderRef,
        allowSlashCommandsRef.current,
        predictionOptions,
        promptKeywordsRef,
        allowMentionsRef,
      ),
      editable: () => !disabledRef.current,
      attributes: attributesRef.current,
      // The caret keeps the edge of the code block it is in on screen, not only its own line.
      scrollThreshold: 12,
      scrollMargin: 12,
      handleKeyDown: (currentView, event) =>
        handleSuggestionKeyDown(currentView, event) ||
        handleComposerPredictionKey(currentView, event) ||
        handlePromptEditingKey(currentView, event) ||
        onKeyDownRef.current(event),
      handlePaste: (currentView, event) =>
        handleComposerPaste(currentView, event, {
          onPasteFiles: onPasteFilesRef.current,
          onLargeTextPaste: onLargeTextPasteRef.current,
        }),
      dispatchTransaction(transaction) {
        const currentView = viewRef.current;
        if (!currentView) return;

        const nextState = currentView.state.apply(transaction);
        currentView.updateState(nextState);
        reportIntrinsicContentWidth();
        const nextValue = readPromptDocText(nextState.doc);

        if (nextValue !== valueRef.current) {
          onChangeRef.current(nextValue);
        }
        for (const change of readPastedTextChanges(transaction))
          onPastedTextChangeRef.current?.(change.id, change.attached);
        emitSuggestionState(currentView);
      },
    });

    viewRef.current = view;
    const releaseYield = yieldBoldAtTextStart(view.dom, () => isCaretAtTextStart(view.state));
    dictationRef.current = createComposerDictationEditor(view);
    emitSuggestionState(view);
    reportIntrinsicContentWidth();
    // This effect can run again without the component going away, under StrictMode or an Activity.
    // Rebuilding the editor then must not take the cursor from someone about to type.
    const rebuiltFrom = focusedSelectionRef.current;
    focusedSelectionRef.current = null;
    if (rebuiltFrom) {
      view.dispatch(view.state.tr.setSelection(Selection.fromJSON(view.state.doc, rebuiltFrom)));
      view.focus();
    }

    return () => {
      focusedSelectionRef.current = view.hasFocus() ? view.state.selection.toJSON() : null;
      dictationRef.current?.dispose();
      releaseYield();
      view.destroy();
      viewRef.current = null;
    };
  }, [
    emitSuggestionState,
    handleSuggestionKeyDown,
    predictionOptions,
    reportIntrinsicContentWidth,
  ]);

  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view) return;

    if (readPromptDocText(view.state.doc) === value) return;
    view.updateState(
      createPromptEditorState(
        value,
        placeholderRef,
        allowSlashCommandsRef.current,
        predictionOptions,
        promptKeywordsRef,
        allowMentionsRef,
      ),
    );
    emitSuggestionState(view);
    reportIntrinsicContentWidth();
  }, [emitSuggestionState, predictionOptions, reportIntrinsicContentWidth, value]);

  useLayoutEffect(() => {
    const view = viewRef.current;
    if (view) setComposerPrediction(view, prediction);
  }, [prediction]);

  useEffect(
    () => subscribeDocumentFontsReady(reportIntrinsicContentWidth),
    [reportIntrinsicContentWidth],
  );

  const activateSkill = (event: React.SyntheticEvent) => {
    if (!onOpenSkill || !(event.target instanceof Element)) return;
    const chip = event.target.closest<HTMLElement>('[data-mention-kind="skill"]');
    if (!chip?.dataset.mentionName) return;
    event.preventDefault();
    event.stopPropagation();
    onOpenSkill({ name: chip.dataset.mentionName, path: chip.dataset.promptLinkHref ?? "" });
  };
  return (
    <div
      onClickCapture={activateSkill}
      onKeyDownCapture={(event) => {
        if (event.key === "Enter" && !event.nativeEvent.isComposing) activateSkill(event);
      }}
      data-composer-prompt-frame={dataComposerPromptFrame}
      data-nodex-keyboard-context={dataComposerPromptFrame ? "composer" : undefined}
      data-single-line={singleLine ? "true" : "false"}
      className={cn(
        COMPOSER_PROMPT_TEXT_CLASS_NAME,
        "[&_.ProseMirror]:focus-visible:outline-none h-auto [&_.ProseMirror]:h-auto [&_.ProseMirror]:resize-none [&_.ProseMirror]:whitespace-pre-wrap [&_.ProseMirror_p]:m-0 [&_.ProseMirror]:leading-(--composer-prompt-line-height,1.25rem)",
        singleLine
          ? "max-h-5 overflow-hidden [&_.ProseMirror]:min-h-5"
          : `${COMPOSER_PROMPT_SCROLL_CLASS_NAME} [&_.ProseMirror]:min-h-[2rem]`,
        disabled ? "opacity-60" : null,
        className,
      )}
      ref={mountRef}
    />
  );
});

export type ComposerPromptEditorKeyboardEvent = ReactKeyboardEvent<HTMLElement> | KeyboardEvent;
