import { useRef, type RefObject } from "react";
import {
  appendDictatedText,
  type ComposerDictationSplit,
  type DictationTranscriptSegment,
} from "@/features/dictation/composer-dictation-target";
import { buildPromptDoc } from "./composer-prompt-document";
import type { ComposerPromptEditorHandle } from "./composer-prompt-editor";

/**
 * Where a message's speech is written: into its editor, which shows it as it is recognized, and
 * into its draft once that editor is gone, so leaving loses nothing that was said.
 */
export function useComposerDictationDraft({
  editorRef,
  readDraft,
  writeDraft,
}: {
  readonly editorRef: RefObject<ComposerPromptEditorHandle | null>;
  readonly readDraft: () => string;
  readonly writeDraft: (text: string) => void;
}) {
  // The editor speech began in, which finishes it even after another one takes its place.
  const dictated = useRef<ComposerPromptEditorHandle | null>(null);
  const isShown = (editor: ComposerPromptEditorHandle | null) =>
    editor?.getElement()?.isConnected === true;

  return {
    transcript: {
      start: (split?: ComposerDictationSplit) => {
        dictated.current = editorRef.current;
        dictated.current?.readDictation()?.start(split);
      },
      update: (text: string, segment?: DictationTranscriptSegment) =>
        dictated.current?.readDictation()?.update(text, segment),
      preserve: () => dictated.current?.readDictation()?.preserve(),
      cancel: () => {
        const editor = dictated.current;
        if (!editor) return;
        const previous = editor.getPersistedText();
        editor.readDictation()?.cancel();
        if (!isShown(editor) && readDraft() === previous) writeDraft(editor.getPersistedText());
        dictated.current = null;
      },
    },
    /** Puts the finished transcript in the message and answers what it says now; null if cancelled. */
    insert: async (transcript: string): Promise<string | null> => {
      const editor = dictated.current ?? editorRef.current;
      const dictation = editor?.readDictation();
      const result =
        editor && dictation
          ? await dictation.finish(transcript, () => {
              const draft = readDraft();
              return draft === editor.getPersistedText()
                ? dictation.document
                : buildPromptDoc(draft);
            })
          : undefined;
      if (result === "cancelled") return null;
      if (result === "finished" && editor) {
        const text = editor.getText();
        if (isShown(editor)) editor.focus();
        else writeDraft(editor.getPersistedText());
        return text;
      }
      if (!transcript.trim()) return editor?.getText() ?? readDraft();
      if (editor && isShown(editor)) return editor.insertDictationText(transcript);
      const next = appendDictatedText(readDraft(), transcript);
      writeDraft(next);
      return next;
    },
    /** Adds a recovered transcript after everything the message says. */
    append: (transcript: string): void => {
      const editor = editorRef.current;
      if (editor && isShown(editor)) {
        editor.focusAtEnd();
        editor.insertDictationText(transcript);
      } else writeDraft(appendDictatedText(editor?.getText() ?? readDraft(), transcript));
    },
  };
}
