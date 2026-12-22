/** Marker stored in Excalidraw element customData to identify Nodex cards. */
const CARD_ELEMENT_TYPE = "nodex-card-reference";
const LEGACY_CARD_ELEMENT_TYPE = "nodex-card";

interface ExcalidrawElementLike {
  id?: string;
  customData?: Record<string, unknown>;
  label?: { text: string };
  [key: string]: unknown;
}

function asElementRecord(element: unknown): ExcalidrawElementLike | null {
  if (!element || typeof element !== "object") return null;
  return element as ExcalidrawElementLike;
}

/** Type guard: does this Excalidraw element represent an Nodex card? */
export function isCardElement(element: unknown): boolean {
  const type = asElementRecord(element)?.customData?.type;
  return type === CARD_ELEMENT_TYPE || type === LEGACY_CARD_ELEMENT_TYPE;
}

/** Extract pageId from an Nodex card element. Returns null for non-card elements. */
export function getPageIdFromElement(element: unknown): string | null {
  if (!isCardElement(element)) return null;
  const customData = asElementRecord(element)?.customData;
  const pageId = customData?.targetBlockId ?? customData?.pageId;
  return typeof pageId === "string" ? pageId : null;
}

/** Disposable display hint; opening a reference never depends on Database membership. */
export function getPageTitleHintFromElement(element: unknown): string | undefined {
  if (!isCardElement(element)) return undefined;
  const record = asElementRecord(element);
  const titleHint = record?.customData?.titleHint;
  if (typeof titleHint === "string" && titleHint.length > 0) return titleHint;
  const label = record?.label?.text;
  return typeof label === "string" && label.length > 0 ? label : undefined;
}
