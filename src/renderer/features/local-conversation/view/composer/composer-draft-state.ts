import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { atom, useAtomValue, type Atom } from "jotai";
import type {
  CodexComposerAppshotContext,
  CodexComposerIntent,
  CodexReviewDiffCommentAttachment,
  CodexPastedTextAttachment,
} from "@/lib/types";
import {
  addReviewDiffCommentAttachment,
  getReviewDiffCommentAttachmentsSnapshot,
  subscribeReviewDiffCommentAttachments,
} from "@/lib/review-diff-comment-attachment-store";
import { ComposerScope, RouteScope } from "@/lib/workbench-ui-scopes";
import {
  atomWithExternalStore,
  persistedAtom,
  scopedAtom,
  scopedAtomFamily,
  scopedWritableAtom,
  usePersistedAtomValue,
  useMaitaiStore,
  getConcretePersistedAtom,
  useScopeHandle,
  useSetPersistedAtom,
  type MaitaiStore,
  type ScopeHandle,
} from "@/lib/maitai";
import {
  createResolvedComposerImageAttachment,
  type ComposerImageAttachment,
} from "./image-attachments/composer-image-attachment-model";
import { isImageEditComposerAttachmentId } from "@/lib/image-edit-composer-channel";
import { getReviewDiffCommentText } from "../../../../../shared/review-diff-comments";
import {
  COMPOSER_DRAFTS_STORAGE_KEY,
  EMPTY_COMPOSER_DRAFT,
  decodeComposerDraftMap,
  decodeComposerFiles,
  decodeComposerReviewComments,
  decodePersistedComposerImages,
  decodeSavedComposerTextSelections,
  hasSavedComposerDraftContent,
  type ComposerDraftMap,
  type ComposerFileAttachment,
  type PersistedComposerImage,
  type SavedComposerDraft,
  type SavedComposerDraftParts,
} from "../../../../../shared/saved-composer-draft";
import type { PastedTextInfo } from "../../../../../shared/pasted-text-attachments";
import type { ThreadTextSelectionContext } from "../../../../../shared/thread-text-selection";
import {
  readAuthoredTextAnnotations,
  type ThreadTextSelectionDraftSnapshot,
} from "../../thread-text-selection-draft";

export type { ComposerImageAttachment } from "./image-attachments/composer-image-attachment-model";
export type { ComposerFileAttachment } from "../../../../../shared/saved-composer-draft";

/** Pasted text beside a draft's words. It keeps its text until it has a file of its own. */
export type ComposerPastedTextAttachment = PastedTextInfo & { readonly id: string } & (
    | { readonly status: "pending"; readonly text: string }
    | { readonly status: "failed"; readonly text: string; readonly error: string }
    | { readonly status: "ready"; readonly attachment: CodexPastedTextAttachment }
  );

export const readyComposerPastedText = (
  id: string,
  attachment: CodexPastedTextAttachment,
): ComposerPastedTextAttachment => ({
  id,
  status: "ready",
  preview: attachment.preview,
  characterCount: attachment.characterCount,
  attachment,
});

export const composerDraftsAtom = persistedAtom<ComposerDraftMap>({
  debugLabel: "composer-drafts",
  storageKey: COMPOSER_DRAFTS_STORAGE_KEY,
  defaultValue: {},
  hydration: "eager",
  synchronization: "cross-window",
  optimistic: true,
  writeFailure: "retain-and-error",
  decode: decodeComposerDraftMap,
  encode: (value) => ({ ...value }),
});

export function createComposerAttachmentId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/** A saved draft's images as attachments again, shown from where they were saved. */
export function restoreComposerImages(
  images: readonly PersistedComposerImage[],
  generation: number,
): readonly ComposerImageAttachment[] {
  return images.flatMap((image) => {
    const attachment = createResolvedComposerImageAttachment({
      value: {
        id: image.id,
        filename: image.filename,
        mimeType: image.mimeType,
        src: image.managedSource ?? image.localPath ?? "",
        origin: "restored",
        localPath: image.localPath,
        managedSource: image.managedSource,
        hostId: image.hostId,
      },
      id: image.id,
      generation,
    });
    return attachment ? [attachment] : [];
  });
}

export const activeComposerFocusNonceAtom = scopedAtom<number | null>(RouteScope, null, {
  debugLabel: "active-composer-focus-nonce",
});

export const composerDraftInitializedAtom = scopedAtom(ComposerScope, false, {
  debugLabel: "composer-draft-initialized",
});

export const composerAppliedIntentAtom = scopedAtom<WeakRef<CodexComposerIntent> | null>(
  ComposerScope,
  null,
  {
    debugLabel: "composer-applied-intent",
  },
);

export const composerQueuedFollowUpEditAtom = scopedAtom<NonNullable<
  CodexComposerIntent["queuedFollowUpEdit"]
> | null>(ComposerScope, null, { debugLabel: "composer-queued-follow-up-edit" });

export const composerFileAttachmentsAtom = scopedAtom<readonly ComposerFileAttachment[]>(
  ComposerScope,
  [],
  { debugLabel: "composer-file-attachments" },
);

export const composerAddedFilesAtom = scopedAtom<readonly ComposerFileAttachment[]>(
  ComposerScope,
  [],
  { debugLabel: "composer-added-files" },
);

export const composerImageAttachmentsAtom = scopedAtom<readonly ComposerImageAttachment[]>(
  ComposerScope,
  [],
  { debugLabel: "composer-image-attachments" },
);

export const composerAppshotContextsAtom = scopedAtom<readonly CodexComposerAppshotContext[]>(
  ComposerScope,
  [],
  { debugLabel: "composer-appshot-contexts" },
);

export const composerPastedTextAttachmentsAtom = scopedAtom<
  readonly ComposerPastedTextAttachment[]
>(ComposerScope, [], { debugLabel: "composer-pasted-text-attachments" });

export const composerGoalModeActiveAtom = scopedAtom(ComposerScope, false, {
  debugLabel: "composer-goal-mode-active",
});

export const clearComposerCompletedDraftAtom = scopedWritableAtom(
  ComposerScope,
  () => undefined,
  (_get, set) => {
    set(composerFileAttachmentsAtom, []);
    set(composerAddedFilesAtom, []);
    set(composerImageAttachmentsAtom, []);
    set(composerAppshotContextsAtom, []);
    set(composerPastedTextAttachmentsAtom, []);
    set(composerGoalModeActiveAtom, false);
  },
  { debugLabel: "clear-composer-completed-draft" },
);

export const composerReviewCommentAttachmentsFamily = scopedAtomFamily({
  scope: ComposerScope,
  debugLabel: "composer-review-comment-attachments",
  key: (threadId: string | null) => threadId?.trim() || "none",
  create: (threadId: string | null) =>
    atomWithExternalStore(ComposerScope, {
      debugLabel: "review-comment-attachments",
      getSnapshot: () => getReviewDiffCommentAttachmentsSnapshot(threadId),
      subscribe: subscribeReviewDiffCommentAttachments,
    }),
});

function sessionComposerDraftAlias(sessionId: string): string {
  return `session:${sessionId}`;
}

/** A root Session alias survives the first Turn attaching a Thread. */
export function buildComposerDraftAliases(
  primaryIdentity: string,
  threadId: string | null | undefined,
  rootSessionId?: string | null,
): readonly string[] {
  const primary = primaryIdentity.trim();
  if (!primary) throw new Error("Composer draft requires a primary identity");
  const aliases = [primary];
  const localAlias = threadId?.trim() ? `local:${threadId.trim()}` : null;
  if (localAlias && localAlias !== primary) aliases.push(localAlias);
  const sessionAlias = rootSessionId?.trim()
    ? sessionComposerDraftAlias(rootSessionId.trim())
    : null;
  // A new chat can change its Scene identity when Core confirms its Session. Keep one
  // address for the unsent draft until the Thread supplies its own aliases.
  if (sessionAlias && !localAlias) return [sessionAlias];
  if (sessionAlias && !aliases.includes(sessionAlias)) aliases.push(sessionAlias);
  return aliases;
}

export function readComposerDraft(
  drafts: ComposerDraftMap,
  aliases: readonly string[],
): SavedComposerDraft {
  for (const alias of aliases) {
    if (Object.hasOwn(drafts, alias)) return drafts[alias]!;
  }
  return EMPTY_COMPOSER_DRAFT;
}

export function writeComposerDraft(
  drafts: ComposerDraftMap,
  aliases: readonly string[],
  draft: SavedComposerDraft,
): ComposerDraftMap {
  if (hasSavedComposerDraftContent(draft))
    return { ...drafts, ...Object.fromEntries(aliases.map((alias) => [alias, draft])) };

  const next = { ...drafts };
  for (const alias of aliases) delete next[alias];
  return next;
}

/** If another window took the draft, leave its original contents and carry the new edits on. */
export function captureNewChatDraft(store: MaitaiStore, sessionId: string, provisional: boolean) {
  const drafts = getConcretePersistedAtom(store, composerDraftsAtom);
  const source = [sessionComposerDraftAlias(sessionId)];
  const read = () => readComposerDraft(store.jotaiStore.get(drafts).value, source);
  const before = provisional ? EMPTY_COMPOSER_DRAFT : read();
  return (sessionId: string) => {
    const edited = read();
    if (edited === before) return;
    const target = [sessionComposerDraftAlias(sessionId)];
    // An ordinary arrival places the caret at the end. A replacement or a paste may
    // instead have rewritten the prompt, in which case keep that whole edit.
    const added = edited.prompt.startsWith(before.prompt)
      ? edited.prompt.slice(before.prompt.length)
      : edited.prompt;
    return store.jotaiStore.set(drafts, (current) => {
      const saved = readComposerDraft(current, target);
      const restored = writeComposerDraft(current, source, before);
      return writeComposerDraft(restored, target, {
        ...saved,
        ...changedComposerDraftParts(before, edited),
        prompt: saved.prompt + added,
      });
    });
  };
}

export function backfillComposerDraftAliases(
  drafts: ComposerDraftMap,
  aliases: readonly string[],
): ComposerDraftMap {
  const missing = aliases.filter((alias) => !Object.hasOwn(drafts, alias));
  const draft = readComposerDraft(drafts, aliases);
  if (missing.length === 0 || !hasSavedComposerDraftContent(draft)) return drafts;
  return writeComposerDraft(drafts, missing, draft);
}

type LiveComposerDraftParts = {
  readonly images: readonly ComposerImageAttachment[];
  readonly files: readonly ComposerFileAttachment[];
  readonly addedFiles: readonly ComposerFileAttachment[];
  readonly pastedTexts: readonly ComposerPastedTextAttachment[];
  readonly reviewComments: readonly CodexReviewDiffCommentAttachment[];
  readonly textSelections: ThreadTextSelectionDraftSnapshot;
  readonly goalMode: boolean;
};

export function projectComposerDraftParts(live: LiveComposerDraftParts): SavedComposerDraftParts {
  const selections = live.textSelections;
  return {
    images: decodePersistedComposerImages(
      live.images.flatMap((image) => {
        const saved = image.materialization;
        if (!saved || image.materializationStatus !== "ready" || image.uploadStatus !== "idle")
          return [];
        if (isImageEditComposerAttachmentId(image.id)) return [];
        return [
          {
            id: image.id,
            filename: image.filename,
            mimeType: image.mimeType,
            hostId: saved.hostId,
            managedSource: saved.managedSource,
            localPath: saved.localPath,
          },
        ];
      }),
    ),
    files: decodeComposerFiles(live.files),
    addedFiles: decodeComposerFiles(live.addedFiles),
    pastedTexts: live.pastedTexts.flatMap((item) =>
      item.status === "ready" ? [{ id: item.id, attachment: item.attachment }] : [],
    ),
    reviewComments: decodeComposerReviewComments(live.reviewComments),
    textSelections: decodeSavedComposerTextSelections({
      textAnnotations: readAuthoredTextAnnotations(selections),
      selectedTextAttachments: selections.selectedTextAttachments,
    }),
    goalMode: live.goalMode,
  };
}

/** Save only the parts this Composer changed since its last local projection. */
export function changedComposerDraftParts(
  previous: SavedComposerDraftParts,
  next: SavedComposerDraftParts,
): Partial<SavedComposerDraftParts> {
  const fields = Object.keys(next) as (keyof SavedComposerDraftParts)[];
  return Object.fromEntries(
    fields.flatMap((key) =>
      JSON.stringify(previous[key]) === JSON.stringify(next[key]) ? [] : [[key, next[key]]],
    ),
  );
}

export function restoreComposerDraftParts(
  draft: SavedComposerDraft,
  composer: ScopeHandle,
  threadId: string | null,
  restoreTextSelections: (selections: ThreadTextSelectionContext) => void,
): void {
  if (!composer.get(composerImageAttachmentsAtom).length && draft.images.length > 0)
    composer.set(composerImageAttachmentsAtom, restoreComposerImages(draft.images, 0));
  if (!composer.get(composerFileAttachmentsAtom).length && draft.files.length > 0)
    composer.set(composerFileAttachmentsAtom, draft.files);
  if (!composer.get(composerAddedFilesAtom).length && draft.addedFiles.length > 0)
    composer.set(composerAddedFilesAtom, draft.addedFiles);
  if (!composer.get(composerPastedTextAttachmentsAtom).length && draft.pastedTexts.length > 0)
    composer.set(
      composerPastedTextAttachmentsAtom,
      draft.pastedTexts.map(({ id, attachment }) => readyComposerPastedText(id, attachment)),
    );
  if (draft.goalMode && !composer.get(composerGoalModeActiveAtom))
    composer.set(composerGoalModeActiveAtom, true);
  if (threadId && !getReviewDiffCommentAttachmentsSnapshot(threadId).length) {
    for (const comment of draft.reviewComments) addReviewDiffCommentAttachment(threadId, comment);
  }
  restoreTextSelections(draft.textSelections);
}

function firstNonBlankLine(text: string | undefined): string | undefined {
  return text
    ?.split("\n")
    .map((line) => line.trim())
    .find(Boolean);
}

export function readSessionComposerDraftExcerpt(
  drafts: ComposerDraftMap,
  sessionId: string,
): string | null {
  const draft = readComposerDraft(drafts, [sessionComposerDraftAlias(sessionId)]);
  if (!hasSavedComposerDraftContent(draft)) return null;

  const { textAnnotations, selectedTextAttachments } = draft.textSelections;
  const annotation = textAnnotations[0];
  const selection = annotation?.text ?? selectedTextAttachments[0]?.text;
  const quoted = selection?.trim().replace(/\s+/gu, " ");
  const review = draft.reviewComments[0];
  return (
    firstNonBlankLine(draft.prompt) ??
    draft.pastedTexts[0]?.attachment.preview ??
    firstNonBlankLine(annotation?.annotation) ??
    (quoted ? `“${quoted}”` : undefined) ??
    (review ? firstNonBlankLine(getReviewDiffCommentText(review)) : undefined) ??
    draft.images[0]?.filename ??
    draft.files[0]?.attachment.label ??
    draft.addedFiles[0]?.attachment.label ??
    // Goal mode alone is a setting, not something left unsent.
    null
  );
}

/** Only a change to this session's excerpt updates its sidebar row. */
export function useSessionComposerDraftExcerpt(sessionId: string | null): string | null {
  const store = useMaitaiStore();
  const excerptAtom = useMemo((): Atom<string | null> => {
    if (!sessionId) return NO_SESSION_DRAFT_ATOM;
    const drafts = getConcretePersistedAtom(store, composerDraftsAtom);
    return atom((get) => readSessionComposerDraftExcerpt(get(drafts).value, sessionId));
  }, [sessionId, store]);
  return useAtomValue(excerptAtom);
}

const NO_SESSION_DRAFT_ATOM: Atom<string | null> = atom(null);

export function useComposerDraft(
  threadId: string | null | undefined,
  rootSessionId?: string | null,
) {
  const composerHandle = useScopeHandle(ComposerScope);
  const store = useMaitaiStore();
  const loadable = usePersistedAtomValue(composerDraftsAtom);
  const setDrafts = useSetPersistedAtom(composerDraftsAtom);
  const aliases = useMemo(
    () => buildComposerDraftAliases(composerHandle.path, threadId, rootSessionId),
    [composerHandle.path, threadId, rootSessionId],
  );
  const saved = readComposerDraft(loadable.value, aliases);

  const backfilledAliasesRef = useRef<readonly string[] | null>(null);
  useLayoutEffect(() => {
    if (loadable.status !== "ready" || backfilledAliasesRef.current === aliases) return;
    backfilledAliasesRef.current = aliases;
    if (backfillComposerDraftAliases(loadable.value, aliases) === loadable.value) return;
    // Maitai keeps the draft and exposes the error after a failed write.
    void setDrafts((current) => backfillComposerDraftAliases(current, aliases)).catch(
      () => undefined,
    );
  }, [aliases, loadable, setDrafts]);

  const patch = useCallback(
    (fields: Partial<SavedComposerDraft>) =>
      setDrafts((current) =>
        writeComposerDraft(current, aliases, { ...readComposerDraft(current, aliases), ...fields }),
      ),
    [aliases, setDrafts],
  );
  const setPrompt = useCallback((prompt: string) => patch({ prompt }), [patch]);
  const clear = useCallback(
    () => setDrafts((current) => writeComposerDraft(current, aliases, EMPTY_COMPOSER_DRAFT)),
    [aliases, setDrafts],
  );
  const readPrompt = useCallback(
    () =>
      readComposerDraft(
        store.jotaiStore.get(getConcretePersistedAtom(store, composerDraftsAtom)).value,
        aliases,
      ).prompt,
    [aliases, store],
  );
  return useMemo(
    () => ({ status: loadable.status, saved, readPrompt, setPrompt, patch, clear }),
    [loadable.status, saved, readPrompt, setPrompt, patch, clear],
  );
}
