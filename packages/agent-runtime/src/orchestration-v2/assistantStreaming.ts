import type { ResponseStreamingMode } from "@nodex/runtime-contracts";
import type * as ProviderAdapter from "@nodex/provider-core/server/ProviderAdapter";

// An opening fence may sit at any indentation, since fences inside list
// items are indented past the marker. A closing fence may be indented at most
// three spaces more than its opener. Deeper lines are content in the block.
const MARKDOWN_FENCE_PATTERN = /^( *)(`{3,}|~{3,})/;
// CommonMark blank lines hold only spaces and tabs. Other whitespace, such as
// a no-break space, is paragraph content.
const BLANK_LINE_PATTERN = /^[ \t]*$/;
// A bullet or ordered marker followed by whitespace, at any indentation so
// nested items count. The trailing space is required, so a partial `-` or
// `1.` never matches before the model finishes the marker.
const LIST_ITEM_START_PATTERN = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]/;
// A section title: an ATX heading, or a line of only bold text, which models
// often use as a heading.
const SECTION_TITLE_PATTERN = /^ {0,3}(?:#{1,6}(?:[ \t]|$)|\*\*(?:[^*]|\*(?!\*))+\*\*:?$)/;
// An unindented ATX heading ends the paragraph or list above it, even with no
// blank line between them. A bold line would continue the paragraph instead.
const TOP_LEVEL_HEADING_PATTERN = /^#{1,6}(?:[ \t]|$)/;

/**
 * Splits buffered assistant text at the last blank line, closing code fence,
 * or list item start that is not inside an open fenced code block. `ready` is
 * safe to deliver now because the markdown before it will not change shape as
 * more text arrives. `rest` stays buffered until the next boundary or
 * completion. Only fully terminated lines count, so a trailing partial line
 * never leaks; a list item start is the one lookahead that may sit on the
 * partial line, since tight lists have no blank lines between items and would
 * otherwise land all at once.
 *
 * A section title holds the boundary until a content line follows it, so a
 * title never lands alone and waits above a block that is still streaming.
 */
class ParagraphScanner {
  #openFence: { marker: string; indent: number } | null = null;
  #lineStart = 0;
  #lineLength = 0;
  #lineParts: string[] = [];
  #titleAwaitingContent = false;
  // The list marker has at most ten characters plus its required separator.
  #listPrefix = "";
  #listLookahead = true;
  boundary = 0;

  clone(): ParagraphScanner {
    const copy = new ParagraphScanner();
    copy.#openFence = this.#openFence;
    copy.#lineStart = this.#lineStart;
    copy.#lineLength = this.#lineLength;
    copy.#lineParts = [...this.#lineParts];
    copy.#titleAwaitingContent = this.#titleAwaitingContent;
    copy.#listPrefix = this.#listPrefix;
    copy.#listLookahead = this.#listLookahead;
    copy.boundary = this.boundary;
    return copy;
  }

  append(text: string): void {
    let start = 0;
    while (start < text.length) {
      const newline = text.indexOf("\n", start);
      const fragment = text.slice(start, newline === -1 ? text.length : newline);
      this.#lineParts.push(fragment);
      this.#lineLength += fragment.length;
      this.#lookAheadForListItem(fragment);
      if (newline === -1) return;
      this.#finishLine();
      start = newline + 1;
    }
  }

  #lookAheadForListItem(fragment: string): void {
    if (
      !this.#listLookahead ||
      this.#openFence !== null ||
      this.#lineStart === 0 ||
      this.#titleAwaitingContent
    )
      return;
    const content = this.#listPrefix === "" ? fragment.replace(/^[ \t]+/, "") : fragment;
    const start = this.#listPrefix.length;
    this.#listPrefix += content.slice(0, 11 - start);
    const marker = LIST_ITEM_START_PATTERN.exec(this.#listPrefix);
    if (marker === null) {
      if (this.#listPrefix.length === 11) this.#listLookahead = false;
      return;
    }
    if (
      /[^ \t\r]/.test(this.#listPrefix.slice(marker[0].length)) ||
      /[^ \t\r]/.test(content.slice(11 - start))
    ) {
      this.boundary = this.#lineStart;
      this.#listLookahead = false;
    }
  }

  #finishLine(): void {
    const line = this.#lineParts.join("").replace(/[ \t\r]+$/, "");
    const end = this.#lineStart + this.#lineLength + 1;
    const fenceMatch = MARKDOWN_FENCE_PATTERN.exec(line);
    if (fenceMatch) {
      const indent = fenceMatch[1]!.length;
      const marker = fenceMatch[2]!;
      if (this.#openFence === null) {
        this.#openFence = { marker, indent };
        this.#titleAwaitingContent = false;
      } else if (
        marker[0] === this.#openFence.marker[0] &&
        marker.length >= this.#openFence.marker.length &&
        indent <= this.#openFence.indent + 3 &&
        line.length === indent + marker.length
      ) {
        this.#openFence = null;
        this.boundary = end;
      }
    } else if (this.#openFence === null && BLANK_LINE_PATTERN.test(line) && this.#lineStart > 0) {
      if (!this.#titleAwaitingContent) this.boundary = end;
    } else if (this.#openFence === null) {
      if (
        this.#lineStart > 0 &&
        !this.#titleAwaitingContent &&
        TOP_LEVEL_HEADING_PATTERN.test(line)
      )
        this.boundary = this.#lineStart;
      this.#titleAwaitingContent = SECTION_TITLE_PATTERN.test(line);
    }
    this.#lineStart = end;
    this.#lineLength = 0;
    this.#lineParts = [];
    this.#listPrefix = "";
    this.#listLookahead = true;
  }
}

export function splitBufferedAssistantText(text: string): { ready: string; rest: string } {
  const scanner = new ParagraphScanner();
  scanner.append(text);
  return { ready: text.slice(0, scanner.boundary), rest: text.slice(scanner.boundary) };
}

/** Paragraph updates of one message land at most once per window. */
export const ASSISTANT_STREAMING_WINDOW_MS = 400;

type TextOffer = Extract<
  ProviderAdapter.ProviderAdapterV2Event,
  { type: "message.updated" | "turn_item.updated" }
>;

interface StreamedParagraphs {
  scanner: ParagraphScanner;
  pending: string[];
  source: string;
  ready: string;
  offered: TextOffer;
  deliveredAt: number | undefined;
  dueAt: number | undefined;
  metadata: string | undefined;
  deliveredType?: "assistant_message" | "reasoning";
  replaced: boolean;
}

function takeReady(entry: StreamedParagraphs): string {
  let remaining = entry.scanner.boundary - (entry.replaced ? 0 : entry.ready.length);
  const ready: string[] = [];
  let consumed = 0;
  for (const part of entry.pending) {
    if (remaining === 0) break;
    if (part.length > remaining) {
      ready.push(part.slice(0, remaining));
      entry.pending[consumed] = part.slice(remaining);
      break;
    }
    ready.push(part);
    remaining -= part.length;
    consumed += 1;
  }
  entry.pending.splice(0, consumed);
  return ready.join("");
}

type Offer =
  | { readonly kind: "hold" }
  | { readonly kind: "pass" }
  | { readonly kind: "settled"; readonly key: string }
  | {
      readonly kind: "text";
      readonly key: string;
      readonly event: TextOffer;
      readonly text: string;
      readonly hint: { readonly offset: number; readonly text: string } | undefined;
      readonly offeredType: string | undefined;
    };

/** Keep incomplete Markdown buffered and coalesce each newly ready suffix inside the same window. */
export function makeAssistantStreamingFilter(mode: ResponseStreamingMode) {
  const items = new Map<string, StreamedParagraphs>();
  const held = new Map<string, StreamedParagraphs>();

  const deliver = (entry: StreamedParagraphs, now: number): TextOffer => {
    const offset = entry.ready.length;
    const suffix = takeReady(entry);
    const replaced = entry.replaced;
    entry.ready = replaced ? suffix : entry.ready + suffix;
    entry.replaced = false;
    entry.deliveredAt = now;
    entry.dueAt = undefined;
    const event = entry.offered;
    if (event.type === "message.updated")
      return { ...event, message: { ...event.message, text: entry.ready } };

    // Only text and its update timestamp may change on an append. Structural or
    // provider-authored changes still go through the complete item path.
    const item = event.turnItem;
    const metadata = JSON.stringify({ ...item, text: undefined, updatedAt: undefined });
    const append =
      !replaced && entry.metadata === metadata && suffix.length > 0
        ? { offset, text: suffix }
        : undefined;
    entry.metadata = metadata;
    const { textAppend: _sourceAppend, ...base } = event;
    if (item.type !== "assistant_message" && item.type !== "reasoning") return base;
    entry.deliveredType = item.type;
    return {
      ...base,
      turnItem: { ...item, text: entry.ready },
      ...(append === undefined ? {} : { textAppend: append }),
    };
  };

  /** The streamed text `accept` would consider, or why it holds or passes `event` whole. */
  const offer = (event: ProviderAdapter.ProviderAdapterV2Event): Offer => {
    if (
      event.type === "node.updated" &&
      event.node.kind === "assistant_message" &&
      event.node.status === "running"
    )
      return { kind: "hold" };
    if (event.type !== "message.updated" && event.type !== "turn_item.updated")
      return { kind: "pass" };
    const item = event.type === "message.updated" ? event.message : event.turnItem;
    const key = `${event.type}:${item.threadId}:${item.id}`;
    const eligible =
      ("type" in item && (item.type === "assistant_message" || item.type === "reasoning")) ||
      ("role" in item && item.role === "assistant");
    if (!eligible || !("streaming" in item) || !item.streaming || !("text" in item))
      return { kind: "settled", key };
    if (mode === "turn") return { kind: "hold" };
    return {
      kind: "text",
      key,
      event,
      text: item.text,
      hint: event.type === "turn_item.updated" ? event.textAppend : undefined,
      offeredType: event.type === "turn_item.updated" ? event.turnItem.type : undefined,
    };
  };

  /** The suffix `text` adds to what `entry` has seen, and whether it replaces that text. */
  const suffixOf = (
    entry: StreamedParagraphs | undefined,
    text: string,
    hint: { readonly offset: number; readonly text: string } | undefined,
  ) => {
    const source = entry?.source ?? "";
    if (hint?.offset === source.length && hint.offset + hint.text.length === text.length)
      return { suffix: hint.text, replaced: false };
    if (text.startsWith(source)) return { suffix: text.slice(source.length), replaced: false };
    return { suffix: text, replaced: true };
  };

  /** Whether `accept` would deliver nothing for `event` at `now`. Records nothing. */
  const holds = (event: ProviderAdapter.ProviderAdapterV2Event, now: number): boolean => {
    const offered = offer(event);
    if (offered.kind === "hold") return true;
    if (offered.kind !== "text") return false;
    const entry = items.get(offered.key);
    const { suffix, replaced } = suffixOf(entry, offered.text, offered.hint);
    const scanner =
      entry === undefined || replaced ? new ParagraphScanner() : entry.scanner.clone();
    if (suffix.length > 0) scanner.append(suffix);
    const deliveredAt = entry?.deliveredAt;
    const typeChanged = deliveredAt !== undefined && offered.offeredType !== entry?.deliveredType;
    if (
      !(replaced ? deliveredAt !== undefined : (entry?.replaced ?? false)) &&
      !typeChanged &&
      scanner.boundary === (entry?.ready.length ?? 0)
    )
      return true;
    return deliveredAt !== undefined && now - deliveredAt < ASSISTANT_STREAMING_WINDOW_MS;
  };

  const accept = (
    event: ProviderAdapter.ProviderAdapterV2Event,
    now: number,
  ): ProviderAdapter.ProviderAdapterV2Event | null => {
    const offered = offer(event);
    if (offered.kind === "hold") return null;
    if (offered.kind === "pass") return event;
    const { key } = offered;
    if (offered.kind === "settled") {
      items.delete(key);
      held.delete(key);
      return event;
    }
    const { text, hint } = offered;
    let entry = items.get(key);
    if (entry === undefined) {
      entry = {
        scanner: new ParagraphScanner(),
        pending: [],
        source: "",
        ready: "",
        offered: offered.event,
        deliveredAt: undefined,
        dueAt: undefined,
        metadata: undefined,
        replaced: false,
      };
      items.set(key, entry);
    }
    const { suffix, replaced } = suffixOf(entry, text, hint);
    if (replaced) {
      entry.replaced = entry.deliveredAt !== undefined;
      entry.scanner = new ParagraphScanner();
      entry.pending = [];
    }
    entry.source = text;
    entry.offered = offered.event;
    if (suffix.length > 0) {
      entry.pending.push(suffix);
      entry.scanner.append(suffix);
    }
    const { offeredType } = offered;
    const typeChanged = entry.deliveredAt !== undefined && offeredType !== entry.deliveredType;
    if (!entry.replaced && !typeChanged && entry.scanner.boundary === entry.ready.length)
      return null;
    if (
      entry.deliveredAt !== undefined &&
      now - entry.deliveredAt < ASSISTANT_STREAMING_WINDOW_MS
    ) {
      entry.dueAt = entry.deliveredAt + ASSISTANT_STREAMING_WINDOW_MS;
      held.set(key, entry);
      return null;
    }
    held.delete(key);
    return deliver(entry, now);
  };

  const takeDue = (now: number): ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event> => {
    const due: ProviderAdapter.ProviderAdapterV2Event[] = [];
    for (const [key, entry] of held) {
      if (entry.dueAt === undefined || entry.dueAt > now) continue;
      held.delete(key);
      due.push(deliver(entry, now));
    }
    return due;
  };
  const nextDueAt = (): number | null =>
    held.size === 0 ? null : Math.min(...[...held.values()].map((entry) => entry.dueAt!));
  return { accept, holds, takeDue, nextDueAt };
}
