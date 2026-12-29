import init, * as wasm from "../generated/nodex-markdown-wasm/nodex_markdown";
import type { InitInput, SyncInitInput } from "../generated/nodex-markdown-wasm/nodex_markdown";

/** BlockNote JSON is the language boundary; identities belong to the document/editor. */
export interface MarkdownInline {
  readonly type: string;
  readonly text?: string;
  readonly href?: string;
  readonly styles?: Readonly<Record<string, boolean | string>>;
  readonly props?: Readonly<Record<string, unknown>>;
  readonly content?: readonly MarkdownInline[] | string;
}

export interface MarkdownBlock {
  readonly id?: string;
  readonly type: string;
  readonly props?: Readonly<Record<string, unknown>>;
  readonly content?: unknown;
  readonly children?: readonly MarkdownBlock[];
}

export type MarkdownReadMode = "exact" | "boundary" | "document";
export interface PortableMarkdown {
  readonly markdown: string;
  readonly exact: boolean;
}
export interface PortableMarkdownOptions {
  readonly lineBreaks?: "comment" | "document";
  readonly pageTitles?: Readonly<Record<string, string>>;
}

export class MarkdownRefusal extends Error {
  constructor(
    public readonly line: number,
    message: string,
  ) {
    super(message);
    this.name = "MarkdownRefusal";
  }
}

let initialized = false;
let initialization: Promise<void> | undefined;

/**
 * Initialize once before rendering or accepting synchronous content operations. The caller names
 * the module (a bundler asset URL, or bytes), so the loader works in every module format.
 */
export function initMarkdown(input: InitInput): Promise<void> {
  if (initialized) return Promise.resolve();
  initialization ??= init({ module_or_path: input })
    .then(() => {
      initialized = true;
    })
    .catch((error: unknown) => {
      initialization = undefined;
      throw error;
    });
  return initialization;
}

/** Main, scripts and test runtimes load the same committed module from file bytes. */
export function initMarkdownSync(module: SyncInitInput): void {
  if (initialized) return;
  wasm.initSync({ module });
  initialized = true;
}

function ready(): void {
  if (initialized) return;
  throw new Error(
    "Nodex Markdown is not initialized. Await initMarkdown() before using its synchronous API.",
  );
}

function readValue<T>(read: () => string): T {
  ready();
  try {
    return JSON.parse(read()) as T;
  } catch (error) {
    if (typeof error !== "string") throw error;
    let refusal: { line?: unknown; message?: unknown };
    try {
      refusal = JSON.parse(error) as typeof refusal;
    } catch {
      throw new Error(error, { cause: error });
    }
    if (typeof refusal.line === "number" && typeof refusal.message === "string") {
      throw new MarkdownRefusal(refusal.line, refusal.message);
    }
    throw new Error(error, { cause: error });
  }
}

export const readMarkdown = (text: string, mode: MarkdownReadMode = "boundary"): MarkdownBlock[] =>
  readValue(() => wasm.read(text, mode));
export interface MarkdownSourceSpan {
  /** Half-open offsets for JavaScript string slicing (UTF-16 code units). */
  readonly start: number;
  readonly end: number;
}

export interface LocatedMarkdown {
  readonly blocks: readonly MarkdownBlock[];
  /** Own source lines, including their endings, per block in tree preorder. */
  readonly locations: readonly (readonly MarkdownSourceSpan[])[];
}

export function readLocatedMarkdown(
  text: string,
  mode: MarkdownReadMode = "boundary",
): LocatedMarkdown {
  const { blocks, locations } = readValue<LocatedMarkdown>(() => wasm.readLocated(text, mode));
  const boundaries = [
    ...new Set(locations.flatMap((spans) => spans.flatMap(({ start, end }) => [start, end]))),
  ].sort((left, right) => left - right);
  const offsets = new Map<number, number>();
  let byte = 0;
  let offset = 0;
  const characters = text[Symbol.iterator]();
  for (const boundary of boundaries) {
    while (byte < boundary) {
      const character = characters.next().value;
      if (character === undefined) break;
      const point = character.codePointAt(0)!;
      byte += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
      offset += character.length;
    }
    if (byte !== boundary) throw new Error("Markdown returned an invalid UTF-8 source offset");
    offsets.set(boundary, offset);
  }
  return {
    blocks,
    locations: locations.map((spans) =>
      spans.map(({ start, end }) => ({
        start: offsets.get(start)!,
        end: offsets.get(end)!,
      })),
    ),
  };
}

export const readInlineMarkdown = (
  text: string,
  mode: MarkdownReadMode = "boundary",
): MarkdownInline[] => readValue(() => wasm.readInline(text, mode));
/** Keep literal text exactly as written, linking GFM bare web and mail addresses. */
export const linkLiteralAddresses = (text: string): MarkdownInline[] =>
  readValue(() => wasm.linkLiteralAddresses(text));
export function writeMarkdown(blocks: readonly MarkdownBlock[]): string {
  ready();
  return wasm.write(JSON.stringify(blocks));
}

/** Text of a message being written, with the formatting its editor draws. */
export interface DraftText {
  readonly text: string;
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly strike?: boolean;
  readonly code?: boolean;
  readonly href?: string;
}
export interface DraftItem {
  /** Whether a task is done; an ordinary item has no checkbox. */
  readonly checked?: boolean;
  /** Starts with the line that stands beside the item's marker. */
  readonly blocks: readonly DraftBlock[];
}
/** `source` is the exact text a Block was read from; keep it only while the Block is unchanged. */
export type DraftBlock = { readonly source?: string } & (
  | { readonly type: "line"; readonly content: readonly DraftText[] }
  | { readonly type: "code"; readonly info: string; readonly text: string }
  | { readonly type: "quote"; readonly blocks: readonly DraftBlock[] }
  | {
      readonly type: "list";
      /** The first number; a bulleted list has none. */
      readonly start?: number;
      readonly items: readonly DraftItem[];
    }
);

/**
 * Reads a message as its editor shows it: lines, lists, quotes and code with bold, italic,
 * strikethrough, inline code and links drawn, and everything else as the source it is.
 */
export const readDraftMarkdown = (text: string): DraftBlock[] =>
  readValue(() => wasm.readDraft(text));
/** Writes such a draft; reading the result shows the same draft. */
export function writeDraftMarkdown(blocks: readonly DraftBlock[]): string {
  ready();
  return wasm.writeDraft(JSON.stringify(blocks));
}
/**
 * Text a writer laid out, as someone would have typed it. The blank line it puts beside a list, a
 * quote or code only sets them apart, while an editor shows every line of a draft.
 */
export function withoutSeparatorLines(text: string): string {
  const blocks = readDraftMarkdown(text);
  const isLine = (block: DraftBlock | undefined) => !block || block.type === "line";
  const kept = blocks.filter(
    (block, index) =>
      block.type !== "line" ||
      block.content.length > 0 ||
      (isLine(blocks[index - 1]) && isLine(blocks[index + 1])),
  );
  return kept.length === blocks.length ? text : writeDraftMarkdown(kept);
}

/** A line that may hold nothing but the start of an item, a quote or code. */
const OPENING_LINE =
  /^[ \t]*(?:(?:(?:>|[-*+]|\d{1,9}[.)])[ \t]*)+(?:\[[ xX]\])?|(?:`{3,}|~{3,}).*)$/u;

function endsUnwritten(blocks: readonly DraftBlock[]): boolean {
  const last = blocks.at(-1);
  if (!last) return true;
  if (last.type === "line") return last.content.length === 0;
  if (last.type === "code") return last.text.trim() === "";
  return endsUnwritten(last.type === "quote" ? last.blocks : (last.items.at(-1)?.blocks ?? []));
}

/**
 * What a draft sends: it ends with the last thing written in it, not with a line, an item or a
 * code block opened and then left empty.
 */
export function trimDraftEnd(text: string): string {
  let sent = text.trimEnd();
  for (;;) {
    const line = sent.lastIndexOf("\n") + 1;
    if (!OPENING_LINE.test(sent.slice(line)) || !endsUnwritten(readDraftMarkdown(sent)))
      return sent;
    sent = sent.slice(0, line).trimEnd();
  }
}
export function writeAgentMessageMarkdown(blocks: readonly MarkdownBlock[]): string {
  ready();
  return wasm.writeAgentMessage(JSON.stringify(blocks));
}
export function writeInlineMarkdown(inline: readonly MarkdownInline[]): string {
  ready();
  return wasm.writeInline(JSON.stringify(inline));
}
export const writePortableMarkdown = (
  blocks: readonly MarkdownBlock[],
  options: PortableMarkdownOptions = {},
): PortableMarkdown =>
  readValue(() =>
    wasm.writePortable(
      JSON.stringify(blocks),
      options.lineBreaks ?? "comment",
      JSON.stringify(options.pageTitles ?? {}),
    ),
  );
export function markdownPlainText(blocks: readonly MarkdownBlock[]): string {
  ready();
  return wasm.plainText(JSON.stringify(blocks));
}
export function markdownBlockLines(blocks: readonly MarkdownBlock[]): string {
  ready();
  return wasm.blockLines(JSON.stringify(blocks));
}
export function markdownPreview(plainText: string): string {
  ready();
  return wasm.preview(plainText);
}

export function extractMarkdownText(text: string, maximumLength?: number): string {
  const plain = markdownPlainText(readMarkdown(text));
  if (maximumLength === undefined || plain.length <= maximumLength) return plain;
  return `${plain.slice(0, maximumLength).trimEnd()}...`;
}
