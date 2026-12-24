import { AudioInputSchema, type AudioInput } from "./schemas/audio-input";
import type { CodexLiveFileAttachment } from "./types";

/** The largest clip whose encoded form still fits in one model request. */
export const AUDIO_INPUT_MAX_BYTES = 39_321_582;

const AUDIO_INPUT_MIME_TYPES: ReadonlyMap<string, string> = new Map([
  ["wav", "audio/wav"],
  ["mp3", "audio/mpeg"],
  ["m4a", "audio/mp4"],
  ["webm", "audio/webm"],
  ["ogg", "audio/ogg"],
]);

const extensionOf = (path: string) => /\.([a-z0-9]+)$/iu.exec(path)?.[1]?.toLowerCase() ?? "";

/** The type of a file a model can hear, or null for any other file. */
export const audioInputMimeType = (path: string): string | null =>
  AUDIO_INPUT_MIME_TYPES.get(extensionOf(path)) ?? null;

/** The file extension for a recording of this type, or null when no model hears it. */
export function audioInputExtension(mimeType: string): string | null {
  const essence = mimeType.split(";", 1)[0]!.trim().toLowerCase();
  if (essence === "audio/x-wav" || essence === "audio/wave") return "wav";
  if (essence === "audio/x-m4a") return "m4a";
  return [...AUDIO_INPUT_MIME_TYPES].find(([, candidate]) => candidate === essence)?.[0] ?? null;
}

/** A size as the message shows it: MiB, rounded to at most one decimal. */
export const audioInputMebibytes = (bytes: number): number =>
  Math.round((bytes / (1024 * 1024)) * 10) / 10;

/** Only an advertised list counts: a model that has not reported its inputs hears nothing. */
export const supportsAudioInput = (
  model:
    | { readonly capabilities?: { readonly inputModalities?: readonly string[] } | null }
    | undefined,
): boolean => model?.capabilities?.inputModalities?.includes("audio") === true;

/** Whether a file is a whole clip on this computer that a model can hear. */
export const isAudioInputFile = (file: CodexLiveFileAttachment): boolean =>
  (!file.hostId || file.hostId === "local") &&
  !file.startLine &&
  !file.endLine &&
  audioInputMimeType(file.fsPath || file.path) !== null;

/** What a stored attachment sends as audio, or null for one an Agent reads as a file or image. */
export function storedAudioInput(attachment: {
  readonly type: string;
  readonly source?: unknown;
}): AudioInput | null {
  const { source } = attachment;
  if (attachment.type !== "file" || typeof source !== "object" || source === null) return null;
  const { _tag, ...audio } = source as { readonly _tag?: unknown };
  if (_tag !== "audio-input") return null;
  const parsed = AudioInputSchema.safeParse(audio);
  return parsed.success ? parsed.data : {};
}

/**
 * The link that names each clip in its message, in the order the clips were sent. Clips can share
 * a file name, so a name alone does not say which one the words still hold. Null when none does.
 */
export function audioInputLinks(
  text: string,
  names: readonly string[],
): readonly (string | null)[] {
  const unclaimed = new Map<string, string[]>();
  return names.map((name) => {
    let links = unclaimed.get(name);
    if (!links) unclaimed.set(name, (links = linksNamed(text, name)));
    return links.shift() ?? null;
  });
}

function linksNamed(text: string, name: string): string[] {
  const opening = `[${name}](`;
  const links = new Set<string>();
  for (let start = text.indexOf(opening); start >= 0; start = text.indexOf(opening, start + 1)) {
    // A path can hold parentheses of its own.
    let depth = 1;
    let end = start + opening.length;
    for (; end < text.length && depth > 0 && text[end] !== "\n"; end += 1)
      depth += text[end] === "(" ? 1 : text[end] === ")" ? -1 : 0;
    if (depth === 0) links.add(text.slice(start, end));
  }
  return [...links];
}
