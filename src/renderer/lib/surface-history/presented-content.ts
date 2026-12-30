import { useEffect, type RefObject } from "react";

/** Surfaces by the Document or Database View they show; both identities are unique in a window. */
const presentations = new Map<string, Set<() => HTMLElement | null>>();

/** Announces a mounted surface that shows this content. */
export function presentContent(contentId: string, element: () => HTMLElement | null): () => void {
  const elements = presentations.get(contentId) ?? new Set();
  elements.add(element);
  presentations.set(contentId, elements);
  return () => {
    elements.delete(element);
    if (elements.size === 0 && presentations.get(contentId) === elements)
      presentations.delete(contentId);
  };
}

const isShown = (element: HTMLElement | null): boolean =>
  element?.isConnected === true &&
  element.checkVisibility?.({ visibilityProperty: true }) !== false;

/** Whether a surface on screen shows any of this content. A mounted one may be hidden. */
export const isContentPresented = (contentIds: readonly string[]): boolean =>
  contentIds.some((contentId) =>
    [...(presentations.get(contentId) ?? [])].some((element) => isShown(element())),
  );

export function usePresentedContent(
  contentId: string,
  elementRef: RefObject<HTMLElement | null>,
): void {
  useEffect(() => presentContent(contentId, () => elementRef.current), [contentId, elementRef]);
}
