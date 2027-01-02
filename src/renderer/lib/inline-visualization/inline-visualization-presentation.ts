import { isReplyHtmlDocument } from "../../../shared/reply-html";

export type InlineVisualizationVariant = "inline" | "live";

/**
 * Room around a fragment for what it paints past its content, such as a focus ring. It stays
 * outside the measured size and placement. A complete page is its own surface and needs none.
 */
export const inlineVisualizationPaintGutter = (html: string): number =>
  isReplyHtmlDocument(html) ? 0 : 10;

export function inlineVisualizationContentWidth(nativeWidth: number, gutter: number): number {
  return Math.max(0, nativeWidth - gutter);
}

export function inlineVisualizationContentBounds(
  viewport: { readonly width: number; readonly height: number },
  gutter: number,
): { x: number; y: number; width: number; height: number } | null {
  if (![viewport.width, viewport.height].every(Number.isFinite)) return null;
  if (viewport.width <= gutter || viewport.height <= gutter) return null;
  return {
    x: gutter / 2,
    y: gutter / 2,
    width: inlineVisualizationContentWidth(viewport.width, gutter),
    height: viewport.height - gutter,
  };
}
