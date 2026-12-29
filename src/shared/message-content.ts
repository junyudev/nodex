import { fileSource, parseFileSource } from "./file-resources";
import {
  readMarkdown,
  trimDraftEnd,
  withoutSeparatorLines,
  writeMarkdown,
  writePortableMarkdown,
  type MarkdownBlock,
} from "./nodex-markdown";

/** Composers edit Nodex Markdown source; stored bodies are its exact text. */
export const parseMessageText = (text: string): MarkdownBlock[] => readMarkdown(text);
export const serializeMessageText = (blocks: readonly MarkdownBlock[]): string =>
  writeMarkdown(blocks);

/** Copy uses the language writer's portable form. */
export function writtenMessageText(
  blocks: readonly MarkdownBlock[],
  pageTitle?: (pageId: string) => string | null,
): string {
  const ids = new Set<string>();
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (!value || typeof value !== "object") return;
    const item = value as Record<string, unknown>;
    if (item.type === "pageMention")
      ids.add(String((item.props as Record<string, unknown>)?.targetPageId ?? ""));
    Object.values(item).forEach(visit);
  };
  if (pageTitle) visit(blocks);
  const pageTitles = Object.fromEntries(
    [...ids].flatMap((id) => {
      const title = pageTitle?.(id);
      return title ? [[id, title]] : [];
    }),
  );
  return writePortableMarkdown(blocks, { pageTitles }).markdown;
}

/**
 * A message's plain images form one run, shown as a row of images where it sits: first, where
 * a Composer writes them, or last, where a message written before images came first keeps them.
 * Any other image belongs to the text, in place.
 */
export interface MessageContent {
  readonly text: readonly MarkdownBlock[];
  readonly attachments: readonly MarkdownBlock[];
  /** Whether the row comes before the text or after it. */
  readonly attachmentsAt: "start" | "end";
}
const isPlainImage = (block: MarkdownBlock | undefined): boolean =>
  block?.type === "image" && !block.children?.length;
export function splitMessageContent(blocks: readonly MarkdownBlock[]): MessageContent {
  let start = 0;
  while (start < blocks.length && isPlainImage(blocks[start])) start += 1;
  if (start > 0)
    return {
      attachments: blocks.slice(0, start),
      text: blocks.slice(start),
      attachmentsAt: "start",
    };
  let end = blocks.length;
  while (end > 0 && isPlainImage(blocks[end - 1])) end -= 1;
  return { text: blocks.slice(0, end), attachments: blocks.slice(end), attachmentsAt: "end" };
}
export const messageTextOf = (markdown: string): string =>
  writeMarkdown(splitMessageContent(readMarkdown(markdown)).text);
export const messageImageBlock = (fileId: string): MarkdownBlock => ({
  type: "image",
  props: { url: fileSource(fileId) },
});
const libraryFileOf = (image: MarkdownBlock): string | null =>
  parseFileSource(String(image.props?.url ?? ""));

/**
 * A stored message as a Composer edits it: its text, and its images by the Library Files they
 * show. An image from elsewhere cannot be one of those, so such a message is all text.
 */
export function messageDraftOf(body: string): {
  readonly text: string;
  readonly fileIds: readonly string[];
} {
  const { text, attachments } = splitMessageContent(readMarkdown(body));
  const fileIds = attachments.flatMap((image) => libraryFileOf(image) ?? []);
  return fileIds.length === attachments.length
    ? { text: withoutSeparatorLines(serializeMessageText(text)), fileIds }
    : { text: body, fileIds: [] };
}

/** A Composer's message: its images first, as they show above the text, then the text. */
export function composeMessageText(text: string, images: readonly MarkdownBlock[]): string {
  const written = trimDraftEnd(text.replace(/\r\n?/gu, "\n"));
  return [images.length ? writeMarkdown(images) : "", written].filter(Boolean).join("\n\n");
}

/**
 * A stored message rewritten from its draft. An image it already had is written back as it was,
 * with its caption and size, though now before the text, where a Composer keeps images.
 */
export function composeMessageEdit(
  original: string,
  text: string,
  fileIds: readonly string[],
): string {
  const own = [...splitMessageContent(readMarkdown(original)).attachments];
  return composeMessageText(
    text,
    fileIds.map((fileId) => {
      const at = own.findIndex((image) => libraryFileOf(image) === fileId);
      return own.splice(at, at < 0 ? 0 : 1)[0] ?? messageImageBlock(fileId);
    }),
  );
}
