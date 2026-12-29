export type ComposerDictationSplit = () => number | null;
export type ComposerDictationFinish = "finished" | "not-active" | "cancelled";
export interface DictationTranscriptSegment {
  readonly id: number;
  readonly text: string;
}

/** The provisional transcript an editor holds while speech is captured and transcribed. */
export interface ComposerDictationTarget {
  start(split?: ComposerDictationSplit): void;
  update(text: string, segment?: DictationTranscriptSegment): void;
  finish(text: string): Promise<ComposerDictationFinish>;
  preserve(): void;
  cancel(): void;
}

export function formatDictationReplacement(before: string, remaining: string, after: string) {
  const prefix =
    remaining && before && !/[\s([{“‘]$/u.test(before) && /^[\p{L}\p{N}]/u.test(remaining)
      ? " "
      : "";
  const suffix =
    remaining && /[\p{L}\p{N}\p{M}]$/u.test(remaining) && /^[\p{L}\p{N}]/u.test(after) ? " " : "";
  return { replacement: prefix + remaining + suffix, trailingSpace: suffix.length };
}

/** Speech added to a draft whose editor is gone. */
export function appendDictatedText(current: string, transcript: string): string {
  const text = transcript.trim();
  if (!text) return current;
  return `${current}${current && !/\s$/u.test(current) ? " " : ""}${text}`;
}
