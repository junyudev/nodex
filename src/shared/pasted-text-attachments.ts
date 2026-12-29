import {
  PASTED_TEXT_FILE_NAME,
  describePastedText,
  pastedTextNote,
  readPastedTextNote,
  type PastedTextInfo,
} from "@nodex/agent-runtime/pasted-text";
import type { AgentRuntimeMessageUpload } from "./agent-runtime-api";
import { PastedTextInfoSchema } from "./schemas/pasted-text";
import type {
  CodexLiveFileAttachment,
  CodexPastedTextAttachment,
  CodexUserPastedTextAttachment,
} from "./types";

export { PASTED_TEXT_FILE_NAME, describePastedText, type PastedTextInfo };

export const COMPOSER_PASTED_TEXT_MAX_BYTES = 10 * 1024 * 1024;
/** The longest pasted text that can go back between the words without slowing the editor. */
export const COMPOSER_PASTED_TEXT_INLINE_MAX_CHARS = 25_000;

export interface CreatePastedTextAttachmentInput {
  readonly text: string;
  readonly hostId?: string;
}

export interface ReadPastedTextAttachmentInput {
  readonly file: CodexLiveFileAttachment;
}

export interface RemovePastedTextAttachmentInput {
  readonly file: CodexLiveFileAttachment;
}

export type CreatePastedTextAttachmentResult = CodexPastedTextAttachment;

/** What a stored attachment says about pasted text, or null for any other attachment. */
export function storedPastedText(attachment: {
  readonly type: string;
  readonly source?: unknown;
}): PastedTextInfo | null {
  const { source } = attachment;
  if (attachment.type !== "file" || typeof source !== "object" || source === null) return null;
  const { _tag, ...pasted } = source as { readonly _tag?: unknown };
  if (_tag !== "pasted-text") return null;
  const parsed = PastedTextInfoSchema.safeParse(pasted);
  return parsed.success ? parsed.data : null;
}

/** The files a message takes with it. An Agent reads each one at its own pace, by its path. */
export const pastedTextUploads = (
  attachments: readonly CodexPastedTextAttachment[] | undefined,
): AgentRuntimeMessageUpload[] =>
  (attachments ?? []).map(({ file, preview, characterCount }) => ({
    name: PASTED_TEXT_FILE_NAME,
    path: file.fsPath || file.path,
    pastedText: { preview, characterCount },
  }));

export const pastedTextFile = (path: string): CodexLiveFileAttachment => ({
  label: PASTED_TEXT_FILE_NAME,
  path,
  fsPath: path,
});

/** Pasted text as the Composer holds it, from its file and what the message says about it. */
export const pastedTextAttachment = (
  path: string,
  { preview, characterCount }: PastedTextInfo,
): CodexPastedTextAttachment => ({
  file: pastedTextFile(path),
  preview,
  characterCount,
});

/** The text a chat on its Space's host hands over in place of a file. */
export const decodeTextDataUrl = (dataUrl: string): string =>
  new TextDecoder().decode(
    Uint8Array.from(atob(dataUrl.slice(dataUrl.indexOf(",") + 1)), (character) =>
      character.charCodeAt(0),
    ),
  );

type TextEntry = { readonly type: string; readonly text?: string };

/** The notes a Codex conversation receives for pasted text, which stays a file on its host. */
export const pastedTextNotes = (
  attachments: readonly CodexPastedTextAttachment[],
  wholeMessage: boolean,
): string[] =>
  attachments.map(({ file, preview, characterCount }) =>
    pastedTextNote({ preview, characterCount, path: file.path, wholeMessage }),
  );

/**
 * Tells the notes for pasted text apart from what the person wrote, so each shows as itself. A
 * Codex conversation knows each one by its file.
 */
export function splitPastedTextNotes<T extends TextEntry>(
  input: readonly T[],
): { readonly input: T[]; readonly pastedTexts: CodexUserPastedTextAttachment[] } {
  const pastedTexts: CodexUserPastedTextAttachment[] = [];
  const words = input.filter((entry) => {
    const note = entry.type === "text" && entry.text ? readPastedTextNote(entry.text) : null;
    if (!note) return true;
    const { path, ...info } = note;
    pastedTexts.push({
      type: "pasted-text",
      id: path,
      source: path,
      ...info,
    });
    return false;
  });
  return { input: words, pastedTexts };
}
