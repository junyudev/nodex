import { isModifierKey } from "./keyboard-action-runtime";
import type { SurfaceHistoryDirection, SurfaceHistorySnapshot } from "../../shared/surface-history";
import type { SurfaceHistoryControls } from "./surface-history/controls";

interface FocusedHistoryRegistration {
  readonly controls: SurfaceHistoryControls;
  readonly contentEditableRoot?: () => HTMLElement | null;
}
const registrations = new Map<HTMLElement, FocusedHistoryRegistration>();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());
const notifyAfterFocus = () => queueMicrotask(notify);
let pendingInput: {
  readonly element: HTMLElement;
  readonly controls: SurfaceHistoryControls;
  readonly release: () => void;
} | null = null;

export function historyKeyDirection(event: KeyboardEvent): SurfaceHistoryDirection | null {
  if (event.isComposing || event.altKey || (!event.metaKey && !event.ctrlKey)) return null;
  if (event.key.toLowerCase() === "z") return event.shiftKey ? "redo" : "undo";
  if (event.key.toLowerCase() === "y" && !event.shiftKey) return "redo";
  return null;
}

/**
 * Undo and Redo input, including a modifier pressed to begin the shortcut, addresses the current
 * history owner. It is never an interaction that moves input ownership elsewhere.
 */
export function isHistoryInput(event: Event): boolean {
  if (event instanceof KeyboardEvent)
    return isModifierKey(event.key) || historyKeyDirection(event) !== null;
  return (
    event instanceof InputEvent &&
    (event.inputType === "historyUndo" || event.inputType === "historyRedo")
  );
}

const focusedRegistration = (
  target: Element | null = document.activeElement,
): FocusedHistoryRegistration | null => {
  if (!(target instanceof HTMLElement)) return null;
  for (let element: HTMLElement | null = target; element; element = element.parentElement) {
    const registered = registrations.get(element);
    if (!registered) continue;
    const native = target.closest(
      'input, textarea, [contenteditable], [role="textbox"], [role="combobox"]',
    );
    const editing =
      native &&
      (native.matches('input, textarea, [role="textbox"], [role="combobox"]') ||
        native.getAttribute("contenteditable") !== "false");
    if (native?.getAttribute("contenteditable") === "false" && registered.contentEditableRoot)
      return null;
    if (editing && native !== registered.contentEditableRoot?.()) return null;
    return registered;
  }
  return null;
};

const routeFocusedHistory = (event: Event, direction: SurfaceHistoryDirection): boolean => {
  if (event.defaultPrevented) return false;
  const registration = focusedRegistration(event.target instanceof Element ? event.target : null);
  if (!registration) return false;
  event.preventDefault();
  event.stopPropagation();
  registration.controls.request(direction);
  return true;
};

const handleFocusedHistoryKeyDown = (event: KeyboardEvent): void => {
  const direction = historyKeyDirection(event);
  if (direction) routeFocusedHistory(event, direction);
};

const handleFocusedHistoryBeforeInput = (event: InputEvent): void => {
  if (event.isComposing) return;
  if (event.inputType === "historyUndo") routeFocusedHistory(event, "undo");
  if (event.inputType === "historyRedo") routeFocusedHistory(event, "redo");
};

const attachFocusedHistoryInput = (): void => {
  if (registrations.size !== 1) return;
  document.addEventListener("keydown", handleFocusedHistoryKeyDown, true);
  document.addEventListener("beforeinput", handleFocusedHistoryBeforeInput, true);
};

const detachFocusedHistoryInput = (): void => {
  if (registrations.size !== 0) return;
  document.removeEventListener("keydown", handleFocusedHistoryKeyDown, true);
  document.removeEventListener("beforeinput", handleFocusedHistoryBeforeInput, true);
};

/** Whether the keyboard is nowhere in particular, as after its element has gone or been blurred. */
export const isUnclaimedFocus = (document: Document): boolean => {
  const active = document.activeElement;
  return !active || active === document.body || active === document.documentElement;
};

/**
 * Some actions leave the keyboard nowhere: structural preparation blurs its editor for a while,
 * and a drop takes the Block that had the keyboard away. Keep only history input on the surface
 * the action was made in; an explicit user interaction wins, and so does a newer lease, which an
 * older completion cannot end.
 */
export function retainPendingHistoryInput(
  element: HTMLElement,
  controls: SurfaceHistoryControls,
): { readonly release: () => void; readonly isCurrent: () => boolean } {
  pendingInput?.release();
  const document = element.ownerDocument;
  const window = document.defaultView;
  const release = () => {
    if (pendingInput !== lease) return;
    pendingInput = null;
    document.removeEventListener("keydown", onKeyDown, true);
    document.removeEventListener("beforeinput", onBeforeInput, true);
    document.removeEventListener("pointerdown", release, true);
    document.removeEventListener("focusin", release, true);
    window?.removeEventListener("blur", release);
    unsubscribe();
    notify();
  };
  const available = () => {
    if (element.isConnected && isUnclaimedFocus(document)) return true;
    if (!element.isConnected) release();
    return false;
  };
  const route = (event: Event, direction: SurfaceHistoryDirection) => {
    if (event.defaultPrevented || !available()) return;
    event.preventDefault();
    event.stopPropagation();
    controls.request(direction);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const direction = historyKeyDirection(event);
    if (direction) return route(event, direction);
    if (!isHistoryInput(event)) release();
  };
  const onBeforeInput = (event: InputEvent) => {
    if (event.isComposing) return release();
    if (event.inputType === "historyUndo") return route(event, "undo");
    if (event.inputType === "historyRedo") return route(event, "redo");
    release();
  };
  const lease = { element, controls, release };
  const unsubscribe = controls.subscribe(notify);
  pendingInput = lease;
  document.addEventListener("keydown", onKeyDown, true);
  document.addEventListener("beforeinput", onBeforeInput, true);
  document.addEventListener("pointerdown", release, true);
  document.addEventListener("focusin", release, true);
  window?.addEventListener("blur", release);
  notify();
  return { release, isCurrent: () => pendingInput === lease && element.isConnected };
}

/** The nearest mounted surface wins, except independent native editing targets. */
export function readFocusedHistory(): SurfaceHistorySnapshot | null {
  if (pendingInput?.element.isConnected && isUnclaimedFocus(document))
    return pendingInput.controls.snapshot();
  return focusedRegistration()?.controls.snapshot() ?? null;
}

export function registerFocusedHistory(
  element: HTMLElement,
  registration: FocusedHistoryRegistration,
): () => void {
  registrations.set(element, registration);
  attachFocusedHistoryInput();
  const unsubscribe = registration.controls.subscribe(notify);
  notify();
  return () => {
    unsubscribe();
    if (registrations.get(element) === registration) registrations.delete(element);
    detachFocusedHistoryInput();
    notify();
  };
}

export function subscribeFocusedHistory(listener: () => void): () => void {
  if (listeners.size === 0) {
    document.addEventListener("focusin", notify);
    document.addEventListener("focusout", notifyAfterFocus);
    window.addEventListener("focus", notify);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    document.removeEventListener("focusin", notify);
    document.removeEventListener("focusout", notifyAfterFocus);
    window.removeEventListener("focus", notify);
  };
}

/** Route native menus through the same focused input owner as browser history input. */
export function dispatchFocusedHistory(direction: SurfaceHistoryDirection): void {
  const target = document.activeElement ?? document.body;
  const registration = focusedRegistration(target instanceof Element ? target : null);
  if (registration) {
    registration.controls.request(direction);
    return;
  }
  const request = new InputEvent("beforeinput", {
    inputType: direction === "undo" ? "historyUndo" : "historyRedo",
    bubbles: true,
    cancelable: true,
  });
  if (!target.dispatchEvent(request)) return;
  // Standard inputs retain Chromium's native history. This fallback never runs
  // after an editor has claimed the intent, even when its own history is empty.
  document.execCommand(direction);
}
