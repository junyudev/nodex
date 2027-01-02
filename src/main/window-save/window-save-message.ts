import { MAX_INBOX_MESSAGE_BYTES, MAX_INBOX_TITLE_LENGTH } from "../../shared/schemas/inbox";
import { messageImageBlock } from "../../shared/message-content";
import { writeMarkdown, type MarkdownBlock } from "../../shared/nodex-markdown";
import {
  createDateMentionDateTimeValue,
  currentIsoTime,
  dateToIsoDate,
} from "../../shared/rich-text/date-mention";
import type { WindowSaveRecord } from "./window-save-outbox";

const oneLine = (value: string): string => value.replace(/\s+/gu, " ").trim();
/** Cuts without splitting a character, whichever unit the limit counts. */
const cutUnits = (value: string, units: number): string =>
  value.length <= units ? value : value.slice(0, units).replace(/[\uD800-\uDBFF]$/, "");
const cutBytes = (value: string, bytes: number): string =>
  Buffer.byteLength(value) <= bytes
    ? value
    : Buffer.from(value)
        .subarray(0, bytes)
        .toString("utf8")
        .replace(/\uFFFD+$/u, "");

export const windowSaveTitle = ({ appName, windowTitle }: WindowSaveRecord): string =>
  cutUnits(oneLine(windowTitle ?? "") || oneLine(appName) || "App", MAX_INBOX_TITLE_LENGTH);

/** Text as its window showed it, without the control characters a message cannot hold. */
const readableText = (value: string): string =>
  value
    .replace(/\r\n?/gu, "\n")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/gu, "")
    .trim();

/** When it was captured, as the clock on this computer read. */
const wallTime = (at: number): string => {
  const date = new Date(at);
  return createDateMentionDateTimeValue(dateToIsoDate(date), currentIsoTime(date));
};

/**
 * A saved window as an Inbox message: its picture, then one line that says where it came from, then
 * its text, folded so a long window never fills the Inbox. The text is one literal block, so search
 * finds it, an Agent receives all of it, and nothing the window said reads as markup.
 */
export function windowSaveMessage(
  record: WindowSaveRecord,
  fileId: string | null,
  labels: { readonly text: string; readonly shortenedText: string },
): { readonly title: string; readonly body: string } {
  const title = windowSaveTitle(record);
  const appName = oneLine(record.appName);
  const wholeText = readableText(record.text);
  const source: MarkdownBlock = {
    type: "paragraph",
    content: [
      { type: "text", text: title, styles: { bold: true } },
      {
        type: "text",
        text: appName && appName !== title ? ` · ${appName} · ` : " · ",
        styles: {},
      },
      { type: "dateMention", props: { start: wallTime(record.capturedAt) } },
    ],
  };
  const write = (text: string): string => {
    const blocks: MarkdownBlock[] = [...(fileId ? [messageImageBlock(fileId)] : []), source];
    if (text)
      blocks.push({
        type: "toggleListItem",
        content: [
          {
            type: "text",
            text:
              record.textTruncated || text.length < wholeText.length
                ? labels.shortenedText
                : labels.text,
            styles: {},
          },
        ],
        children: [
          {
            type: "codeBlock",
            props: { language: "text" },
            content: [{ type: "text", text, styles: {} }],
          },
        ],
      });
    return writeMarkdown(blocks);
  };
  // Markup grows with the number of lines, so what fits is known only once it is written.
  let text = wholeText;
  let body = write(text);
  while (Buffer.byteLength(body) > MAX_INBOX_MESSAGE_BYTES) {
    const share = MAX_INBOX_MESSAGE_BYTES / Buffer.byteLength(body);
    text = cutBytes(text, Math.floor(Buffer.byteLength(text) * share * 0.98)).trimEnd();
    body = write(text);
  }
  return { title, body };
}
