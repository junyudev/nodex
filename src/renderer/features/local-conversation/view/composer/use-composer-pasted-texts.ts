import { useCallback, useEffect, useMemo, type RefObject } from "react";
import {
  createPastedTextAttachment,
  readPastedTextAttachment,
  removePastedTextAttachment,
} from "@/lib/api";
import { toastFailure } from "@/lib/failure-toast";
import { isHostedChat } from "@/lib/hosted-chat";
import { getIntl } from "@/lib/i18n";
import { errorMessage } from "@/lib/error-message";
import { useScopeHandle, useScopedAtomValue, type ScopeHandle } from "@/lib/maitai";
import { ComposerScope } from "@/lib/workbench-ui-scopes";
import { readWorkspaceFileText } from "@/lib/workspace-file-operations";
import {
  COMPOSER_PASTED_TEXT_MAX_BYTES,
  describePastedText,
} from "../../../../../shared/pasted-text-attachments";
import {
  composerPastedTextAttachmentsAtom,
  createComposerAttachmentId,
  readyComposerPastedText,
  type ComposerPastedTextAttachment,
} from "./composer-draft-state";
import type { ComposerPromptEditorHandle } from "./composer-prompt-editor";

export interface PastedTextFiles {
  readonly create: typeof createPastedTextAttachment;
  readonly remove: typeof removePastedTextAttachment;
}

/**
 * The pasted texts of one Composer: those in the draft, and those its editor can bring back with
 * undo. Text gets a file as soon as it is pasted. The file goes once its card was taken out of the
 * draft and undo can no longer return it. Main removes the files of a sent message when its chat
 * has it: until then it may still be on its way after a restart.
 */
export function createComposerPastedTexts(
  composer: Pick<ScopeHandle, "get" | "set">,
  files: PastedTextFiles,
) {
  const detached = new Map<string, { item: ComposerPastedTextAttachment; index: number }>();
  const read = () => composer.get(composerPastedTextAttachmentsAtom);
  const write = (items: readonly ComposerPastedTextAttachment[]) =>
    composer.set(composerPastedTextAttachmentsAtom, items);

  /** Updates a text wherever it is. Returns false once nothing holds it. */
  const update = (item: ComposerPastedTextAttachment): boolean => {
    const entry = detached.get(item.id);
    if (entry) {
      entry.item = item;
      return true;
    }
    const items = read();
    if (!items.some(({ id }) => id === item.id)) return false;
    write(items.map((current) => (current.id === item.id ? item : current)));
    return true;
  };

  const save = async (id: string, text: string, hostId: string): Promise<void> => {
    const info = describePastedText(text);
    try {
      const attachment = await files.create({ text, hostId });
      if (!update(readyComposerPastedText(id, attachment)))
        await files.remove({ file: attachment.file });
    } catch (error) {
      update({
        id,
        status: "failed",
        ...info,
        text,
        error: errorMessage(
          error,
          getIntl().formatMessage({
            id: "conversation.composerPastedTexts.saveFailed",
            defaultMessage: "This text couldn’t be saved.",
          }),
        ),
      });
    }
  };

  return {
    /** Starts saving pasted text, which joins the draft once the editor attaches it. */
    add(text: string, hostId: string): string {
      const id = createComposerAttachmentId("pasted_text");
      detached.set(id, {
        item: { id, status: "pending", ...describePastedText(text), text },
        index: read().length,
      });
      void save(id, text, hostId);
      return id;
    },
    retry(id: string, hostId: string): void {
      const item = read().find((current) => current.id === id);
      if (item?.status !== "failed") return;
      const { error: _error, ...rest } = item;
      update({ ...rest, status: "pending" });
      void save(id, item.text, hostId);
    },
    /** Follows the editor, which also reports a change it undoes. */
    setAttached(id: string, attached: boolean): void {
      const items = read();
      const index = items.findIndex((item) => item.id === id);
      if (attached) {
        const entry = detached.get(id);
        detached.delete(id);
        if (entry && index < 0) write(items.toSpliced(entry.index, 0, entry.item));
      } else if (index >= 0) {
        detached.set(id, { item: items[index]!, index });
        write(items.toSpliced(index, 1));
      }
    },
    /** Undo can no longer return what was taken out, so its files go. */
    forgetDetached(): void {
      for (const { item } of detached.values())
        if (item.status === "ready")
          void files.remove({ file: item.attachment.file }).catch(() => undefined);
      detached.clear();
    },
  };
}

/** The text behind a card. A hosted chat's window reads no files but the ones pasted into it. */
export const readPastedText = async (item: ComposerPastedTextAttachment, hostId: string) => {
  if (item.status !== "ready") return item.text;
  const { file } = item.attachment;
  if (isHostedChat()) return readPastedTextAttachment({ file });
  const { contents } = await readWorkspaceFileText({
    hostId,
    path: file.path,
    maxBytes: COMPOSER_PASTED_TEXT_MAX_BYTES,
  });
  return contents;
};

export type ComposerPastedTexts = ReturnType<typeof useComposerPastedTexts>;

export function useComposerPastedTexts(
  hostId: string,
  editorRef: RefObject<ComposerPromptEditorHandle | null>,
) {
  const composer = useScopeHandle(ComposerScope);
  const items = useScopedAtomValue(composerPastedTextAttachmentsAtom);
  const owner = useMemo(
    () =>
      createComposerPastedTexts(composer, {
        create: createPastedTextAttachment,
        remove: removePastedTextAttachment,
      }),
    [composer],
  );
  // The editor's undo history ends with the Composer, or when it turns to another chat.
  useEffect(() => () => owner.forgetDetached(), [owner]);

  const add = useCallback((text: string) => owner.add(text, hostId), [hostId, owner]);
  const retry = useCallback((id: string) => owner.retry(id, hostId), [hostId, owner]);
  const remove = useCallback((id: string) => editorRef.current?.detachPastedText(id), [editorRef]);
  const showInTextField = useCallback(
    (item: ComposerPastedTextAttachment) => {
      void readPastedText(item, hostId).then(
        (text) => editorRef.current?.detachPastedText(item.id, text),
        (error: unknown) =>
          toastFailure(
            getIntl().formatMessage({
              id: "conversation.composerPastedTexts.showFailed",
              defaultMessage: "Couldn’t show the pasted text",
            }),
            error,
          ),
      );
    },
    [editorRef, hostId],
  );
  return {
    items,
    add,
    retry,
    remove,
    showInTextField,
    setAttached: owner.setAttached,
    forgetDetached: owner.forgetDetached,
  };
}
