import {
  appScope,
  scopedAtom,
  scopedAtomFamily,
  useScopeHandle,
  useScopedAtom,
} from "@/lib/maitai";
import {
  EMPTY_THREAD_TEXT_SELECTION_CONTEXT,
  hasThreadTextSelections,
  type TextAnnotation,
  type ThreadTextSelectionContext,
} from "../../../shared/thread-text-selection";
import { composerChatKeyId, type ComposerChatKey } from "@/lib/composer-draft-intents";

export interface ThreadTextSelectionDraftSnapshot extends ThreadTextSelectionContext {
  readonly activeAnnotationId: string | null;
  readonly annotationMode: "create" | "edit";
  readonly annotationDraft: string;
}

interface ThreadTextSelectionDraft extends ThreadTextSelectionDraftSnapshot {
  readonly focusNonce: number;
  readonly submitNonce: number;
}

const emptyDraft: ThreadTextSelectionDraft = {
  ...EMPTY_THREAD_TEXT_SELECTION_CONTEXT,
  activeAnnotationId: null,
  annotationMode: "create",
  annotationDraft: "",
  focusNonce: 0,
  submitNonce: 0,
};

const draftFamily = scopedAtomFamily({
  scope: appScope,
  debugLabel: "thread-text-selection-draft",
  key: (key: string) => key,
  create: () =>
    scopedAtom<ThreadTextSelectionDraft>(appScope, emptyDraft, {
      debugLabel: "thread-text-selection-draft-value",
    }),
});

/** The annotations as they would be sent now, with an open comment kept on its annotation. */
export function readAuthoredTextAnnotations(
  draft: Pick<
    ThreadTextSelectionDraftSnapshot,
    "textAnnotations" | "activeAnnotationId" | "annotationDraft"
  >,
): TextAnnotation[] {
  if (draft.activeAnnotationId === null) return draft.textAnnotations;
  return draft.textAnnotations.map((entry) =>
    entry.id === draft.activeAnnotationId
      ? { ...entry, annotation: draft.annotationDraft.trim() || undefined }
      : entry,
  );
}

/**
 * One draft shared by a chat's composer, its transcript and the Pages shown beside it. The chat's
 * composer key survives its first Turn, so annotations made before it stay with their draft.
 */
export function useThreadTextSelectionDraft(chat: ComposerChatKey | null | undefined) {
  const app = useScopeHandle(appScope);
  const definition = draftFamily(chat ? composerChatKeyId(chat) : "");
  const [draft, setDraft] = useScopedAtom(definition);
  return {
    draft,
    readSnapshot(): ThreadTextSelectionDraftSnapshot {
      const current = app.get(definition);
      return {
        textAnnotations: current.textAnnotations,
        selectedTextAttachments: current.selectedTextAttachments,
        activeAnnotationId: current.activeAnnotationId,
        annotationMode: current.annotationMode,
        annotationDraft: current.annotationDraft,
      };
    },
    restoreSaved(context: ThreadTextSelectionContext) {
      if (!chat || !hasThreadTextSelections(context)) return;
      setDraft((current) =>
        hasThreadTextSelections(current) ? current : { ...emptyDraft, ...context },
      );
    },
    addAnnotation(annotation: TextAnnotation) {
      if (!chat) return;
      setDraft((current) => ({
        ...current,
        textAnnotations: [...readAuthoredTextAnnotations(current), annotation],
        activeAnnotationId: annotation.id,
        annotationMode: "create",
        annotationDraft: "",
      }));
    },
    editAnnotation(id: string | null) {
      setDraft((current) => ({
        ...current,
        activeAnnotationId: id,
        annotationMode: "edit",
        annotationDraft: current.textAnnotations.find((entry) => entry.id === id)?.annotation ?? "",
      }));
    },
    /** Follows quoted content as its surface edits it; numbers and comments stay as they are. */
    relocateAnnotations(moved: ReadonlyMap<string, Pick<TextAnnotation, "text" | "source">>) {
      setDraft((current) => ({
        ...current,
        textAnnotations: current.textAnnotations.map((entry) => ({
          ...entry,
          ...moved.get(entry.id),
        })),
      }));
    },
    updateAnnotation(id: string, comment: string) {
      setDraft((current) =>
        current.activeAnnotationId === id ? { ...current, annotationDraft: comment } : current,
      );
    },
    finishAnnotation(direct = false) {
      setDraft((current) => ({
        ...current,
        textAnnotations: readAuthoredTextAnnotations(current),
        activeAnnotationId: null,
        annotationDraft: "",
        focusNonce: current.focusNonce + 1,
        submitNonce: direct ? current.submitNonce + 1 : current.submitNonce,
      }));
    },
    escapeAnnotation() {
      setDraft((current) => ({
        ...current,
        activeAnnotationId: null,
        annotationDraft: "",
        textAnnotations:
          current.annotationMode === "create"
            ? current.textAnnotations.filter((entry) => entry.id !== current.activeAnnotationId)
            : current.textAnnotations,
      }));
    },
    consumeSubmission() {
      setDraft((current) => ({ ...current, submitNonce: 0 }));
    },
    consumeFocus() {
      setDraft((current) => ({ ...current, focusNonce: 0 }));
    },
    removeAnnotation(id: string) {
      setDraft((current) => ({
        ...current,
        textAnnotations: current.textAnnotations.filter((entry) => entry.id !== id),
        activeAnnotationId: current.activeAnnotationId === id ? null : current.activeAnnotationId,
      }));
    },
    removeSelection(id: string) {
      setDraft((current) => ({
        ...current,
        selectedTextAttachments: current.selectedTextAttachments.filter((entry) => entry.id !== id),
      }));
    },
    replace(context: ThreadTextSelectionContext, append = false) {
      setDraft((current) => ({
        ...current,
        activeAnnotationId: null,
        textAnnotations: append
          ? mergeById(current.textAnnotations, context.textAnnotations)
          : context.textAnnotations,
        selectedTextAttachments: append
          ? mergeById(current.selectedTextAttachments, context.selectedTextAttachments)
          : context.selectedTextAttachments,
      }));
    },
    clear() {
      setDraft(emptyDraft);
    },
  };
}

function mergeById<T extends { id: string }>(current: readonly T[], added: readonly T[]): T[] {
  const incoming = new Set(added.map((entry) => entry.id));
  return [...current.filter((entry) => !incoming.has(entry.id)), ...added];
}
