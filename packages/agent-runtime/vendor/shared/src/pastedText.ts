/** Text a person pasted into a message, too long to sit between their words, so it is a file. */
export interface PastedTextInfo {
  /** Its first line with words, to recognize the text without opening the file. */
  readonly preview: string;
  readonly characterCount: number;
}

export const PASTED_TEXT_FILE_NAME = "Pasted text.txt";
const PREVIEW_MAX_CHARS = 80;
/** Whitespace can only shrink, so a preview never needs more of a huge text than this. */
const PREVIEW_SOURCE_CHARS = 2_000;

export function describePastedText(text: string): PastedTextInfo {
  const start = text.trimStart().slice(0, PREVIEW_SOURCE_CHARS);
  // A line of only brackets, rules or fences says nothing about the text it opens.
  const line = start.split(/[\r\n]+/u).find((entry) => /[\p{L}\p{N}]/u.test(entry)) ?? start;
  const words = Array.from(line.replaceAll(/\s+/gu, " ").trim());
  const preview =
    words.length > PREVIEW_MAX_CHARS
      ? `${words
          .slice(0, PREVIEW_MAX_CHARS - 1)
          .join("")
          .trimEnd()}…`
      : words.join("");
  return { preview: preview || "Pasted text", characterCount: text.length };
}

const PART_OF_MESSAGE =
  "The user pasted it as part of this message. Read it before you answer.";
const WHOLE_MESSAGE =
  "The user sent it as their message, so it holds their request. Read it before you answer.";

/** What an Agent reads in place of the text. The file keeps the words out of its context until read. */
export const pastedTextNote = (
  pasted: PastedTextInfo & {
    readonly path: string;
    /** The message has no words of its own. */
    readonly wholeMessage: boolean;
  },
): string =>
  `[Pasted text "${pasted.preview}" (${pasted.characterCount} characters) is saved at: ${pasted.path}. ${
    pasted.wholeMessage ? WHOLE_MESSAGE : PART_OF_MESSAGE
  }]`;

/** Reads a note back, for a conversation whose Agent keeps only the text it was sent. */
export function readPastedTextNote(
  text: string,
): (PastedTextInfo & { readonly path: string }) | null {
  const ending = [PART_OF_MESSAGE, WHOLE_MESSAGE].find((sentence) =>
    text.endsWith(`. ${sentence}]`),
  );
  if (ending === undefined) return null;
  const match = /^\[Pasted text "(.*)" \((\d+) characters\) is saved at: ([^\n]+)$/u.exec(
    text.slice(0, -`. ${ending}]`.length),
  );
  return match === null
    ? null
    : { preview: match[1]!, characterCount: Number(match[2]), path: match[3]! };
}
