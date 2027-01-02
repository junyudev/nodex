import type { PageSearchMatch } from "../../shared/types";

/** Where a Page opens for a search result: its text, a picture in its body, or one of its Files. */
export type PageSearchReveal = { readonly kind: "page-search" } & (
  | { readonly place: "text"; readonly blockId: string; readonly text: string }
  | { readonly place: "picture"; readonly blockId: string }
  | { readonly place: "file"; readonly fileId: string }
);

export type PageTextReveal = Extract<PageSearchReveal, { readonly place: "text" }>;

/** Core returns excerpts with original text. Use a contiguous highlight as the Find query. */
export function pageSearchReveal(
  matches: readonly PageSearchMatch[],
): PageSearchReveal | undefined {
  for (const match of matches) {
    if (match.source === "picture")
      return match.blockId
        ? { kind: "page-search", place: "picture", blockId: match.blockId }
        : { kind: "page-search", place: "file", fileId: match.fileId };
    if (match.source !== "body" || !match.blockId) continue;

    const text = match.parts.find((part) => part.highlighted && part.text.trim())?.text.trim();
    if (text) return { kind: "page-search", place: "text", blockId: match.blockId, text };
  }
  return undefined;
}
