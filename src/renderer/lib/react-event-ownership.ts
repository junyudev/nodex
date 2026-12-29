/**
 * Whether a React event started inside the element whose handler sees it.
 *
 * React bubbles events along the component tree, so focus, pointer and key input inside a
 * portalled menu, popover or dialog reaches every component that rendered it even though its
 * DOM target lives elsewhere. A handler that tracks where the person is working ignores input
 * that only passed through this way: hovering a menu row moves focus, but it does not move the
 * person into the surface that opened the menu.
 */
export function isEventWithinCurrentTarget(event: {
  readonly currentTarget: EventTarget | null;
  readonly target: EventTarget | null;
}): boolean {
  const { currentTarget, target } = event;
  return currentTarget instanceof Node && target instanceof Node && currentTarget.contains(target);
}

interface NestedKeyEvent {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly defaultPrevented: boolean;
  readonly stopPropagation: () => void;
}

/**
 * Keeps Enter and Space on a control inside a row, card or header that also answers to them. Every
 * other key goes on to the app, so its shortcuts work while the control has focus.
 */
export function keepActivationKeys(event: Pick<NestedKeyEvent, "key" | "stopPropagation">): void {
  if (event.key === "Enter" || event.key === " ") event.stopPropagation();
}

/**
 * Keeps typing and handled chords inside an editor nested in another surface. A chord the editor
 * leaves alone goes on to the app, whose shortcuts work in every editor.
 */
export function keepNestedEditorKeys(event: NestedKeyEvent): void {
  const isChord = event.metaKey || event.ctrlKey || event.altKey;
  if (!isChord || event.defaultPrevented) event.stopPropagation();
}

const stopEvent = (event: { readonly stopPropagation: () => void }): void => {
  event.stopPropagation();
};

/** For the element that mounts an editor inside another one: the outer editor never sees its input. */
export const nestedEditorEvents = {
  onBeforeInput: stopEvent,
  onClick: stopEvent,
  onDoubleClick: stopEvent,
  onDragStart: stopEvent,
  onDrop: stopEvent,
  onInput: stopEvent,
  onKeyDown: keepNestedEditorKeys,
  onPaste: stopEvent,
  onPointerDown: stopEvent,
} as const;
