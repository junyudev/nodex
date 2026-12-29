import { z } from "zod";
import {
  isAbsoluteComposerImagePath,
  isManagedComposerImageSource,
} from "./composer-image-reference";
import {
  EMPTY_THREAD_TEXT_SELECTION_CONTEXT,
  TextAnnotationSchema,
  ThreadTextSelectionSchema,
  hasThreadTextSelections,
  readTextAnnotationEntries,
  type ThreadTextSelectionContext,
} from "./thread-text-selection";
import { PastedTextInfoSchema } from "./schemas/pasted-text";
import type {
  CodexLiveFileAttachment,
  CodexPastedTextAttachment,
  CodexReviewDiffCommentAttachment,
} from "./types";

export const COMPOSER_DRAFTS_STORAGE_KEY = "composer-drafts-v2";

/** An image in a saved draft keeps its host and reference to a saved file. */
export interface PersistedComposerImage {
  readonly id: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly hostId: string;
  readonly managedSource: string | null;
  readonly localPath: string | null;
}

export interface ComposerFileAttachment {
  readonly uiId: string;
  readonly attachment: CodexLiveFileAttachment;
}

export interface SavedComposerPastedText {
  readonly id: string;
  readonly attachment: CodexPastedTextAttachment;
}

export interface SavedComposerDraft {
  /** The editor's serialized text; mentions are Markdown links within it. */
  readonly prompt: string;
  readonly images: readonly PersistedComposerImage[];
  readonly files: readonly ComposerFileAttachment[];
  readonly addedFiles: readonly ComposerFileAttachment[];
  /** Pasted text that has its own file. Text still being saved is not part of a draft yet. */
  readonly pastedTexts: readonly SavedComposerPastedText[];
  readonly reviewComments: readonly CodexReviewDiffCommentAttachment[];
  readonly textSelections: ThreadTextSelectionContext;
  readonly goalMode: boolean;
}

export type SavedComposerDraftParts = Omit<SavedComposerDraft, "prompt">;
export type ComposerDraftMap = Record<string, SavedComposerDraft>;

export const EMPTY_COMPOSER_DRAFT: SavedComposerDraft = {
  prompt: "",
  images: [],
  files: [],
  addedFiles: [],
  pastedTexts: [],
  reviewComments: [],
  textSelections: EMPTY_THREAD_TEXT_SELECTION_CONTEXT,
  goalMode: false,
};

const nonBlank = z.string().refine((value) => value.trim().length > 0);
const line = z.number().int().positive();
const liveFile = z.object({
  label: nonBlank,
  path: nonBlank,
  fsPath: nonBlank,
  startLine: line.nullish(),
  endLine: line.nullish(),
  hostId: nonBlank.optional(),
  dictation: z.object({ durationMs: z.number().int().nonnegative() }).optional(),
  inText: z.boolean().optional(),
});
const fileAttachment = z.object({ uiId: nonBlank, attachment: liveFile });
const pastedText = z.object({
  id: nonBlank,
  attachment: z.object({
    file: liveFile,
    hostId: nonBlank.optional(),
    ...PastedTextInfoSchema.shape,
  }),
});
const reviewSide = z.enum(["left", "right"]);
const reviewComment = z.object({
  id: nonBlank,
  type: z.literal("comment"),
  content: z.array(z.object({ content_type: z.literal("text"), text: z.string() })).min(1),
  position: z.object({
    side: reviewSide,
    path: nonBlank,
    line,
    start_line: line.optional(),
    start_side: reviewSide.optional(),
  }),
  localDiffHunk: z.string().optional(),
  source: z
    .object({
      kind: z.literal("review-diff"),
      label: z.string().optional(),
      sessionKey: z.string().optional(),
    })
    .optional(),
  createdAt: z.number(),
});

export function hasSavedComposerDraftContent(draft: SavedComposerDraft): boolean {
  return Boolean(
    draft.prompt.length ||
    draft.images.length ||
    draft.files.length ||
    draft.addedFiles.length ||
    draft.pastedTexts.length ||
    draft.reviewComments.length ||
    hasThreadTextSelections(draft.textSelections) ||
    draft.goalMode,
  );
}

export function decodeComposerDraftMap(value: unknown): ComposerDraftMap {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).flatMap(([alias, raw]) => {
      const draft = decodeSavedComposerDraft(raw);
      return alias.trim() && hasSavedComposerDraftContent(draft) ? [[alias, draft] as const] : [];
    }),
  );
}

function decodeSavedComposerDraft(value: unknown): SavedComposerDraft {
  if (!isRecord(value)) return EMPTY_COMPOSER_DRAFT;
  return {
    prompt: typeof value.prompt === "string" ? value.prompt : "",
    images: decodePersistedComposerImages(value.images),
    files: decodeComposerFiles(value.files),
    addedFiles: decodeComposerFiles(value.addedFiles),
    pastedTexts: parseEntries(value.pastedTexts, pastedText),
    reviewComments: decodeComposerReviewComments(value.reviewComments),
    textSelections: decodeSavedComposerTextSelections(value.textSelections),
    goalMode: value.goalMode === true,
  };
}

export function decodeComposerFiles(value: unknown): ComposerFileAttachment[] {
  return parseEntries(value, fileAttachment);
}

export function decodeComposerReviewComments(value: unknown): CodexReviewDiffCommentAttachment[] {
  return parseEntries(value, reviewComment);
}

export function decodeSavedComposerTextSelections(value: unknown): ThreadTextSelectionContext {
  if (!isRecord(value)) return EMPTY_THREAD_TEXT_SELECTION_CONTEXT;
  return {
    textAnnotations: parseEntries(readTextAnnotationEntries(value), TextAnnotationSchema),
    selectedTextAttachments: parseEntries(value.selectedTextAttachments, ThreadTextSelectionSchema),
  };
}

export function decodePersistedComposerImages(value: unknown): PersistedComposerImage[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown) => {
    if (!isRecord(item)) return [];
    const id = optionalString(item.id);
    const filename = optionalString(item.filename);
    const mimeType = optionalString(item.mimeType);
    const hostId = optionalString(item.hostId);
    const managedSource = optionalString(item.managedSource);
    const localPath = optionalString(item.localPath);
    if (!id || !filename || !mimeType || !hostId) return [];
    if (managedSource && !isManagedComposerImageSource(managedSource)) return [];
    if (localPath && !isAbsoluteComposerImagePath(localPath)) return [];
    if (!managedSource && !localPath) return [];
    return [{ id, filename, mimeType, hostId, managedSource, localPath }];
  });
}

const optionalString = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value : null;

function parseEntries<T>(value: unknown, schema: z.ZodType<T>): T[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown) => {
    const result = schema.safeParse(item);
    return result.success ? [result.data] : [];
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
