import {
  beginWorkbenchFocus,
  canReceiveWorkbenchFocus,
  isInWorkbenchOverlay,
  readWorkbenchFocusedElement,
  workbenchPanelContainsFocus,
  type WorkbenchFocusAttempt,
} from "./workbench-focus-landing";
import { classifyKeyboardActionPath } from "./keyboard-action-runtime";

const TERMINAL_SURFACE_SELECTOR = "[data-codex-terminal]";
/**
 * How long a request waits for its Terminal to mount: a window's first Terminal takes about 400ms
 * and later ones under 100ms. Past this the user has moved on, and the cursor must not jump.
 */
const TERMINAL_FOCUS_REQUEST_MS = 1_000;

interface TerminalSurfaceLike {
  readonly kind: string;
  readonly config: object;
}

const mountedTerminals = new Map<string, () => void>();
let pendingRequest: { readonly terminalId: string; readonly end: () => void } | null = null;
let focusBeforeTerminal: HTMLElement | null = null;

function readTerminalId(surface: TerminalSurfaceLike | null | undefined): string | null {
  if (surface?.kind !== "terminal" || !("terminalSessionId" in surface.config)) return null;
  const { terminalSessionId } = surface.config;
  return typeof terminalSessionId === "string" ? terminalSessionId : null;
}

function focusTerminal(focus: () => void, ownerDocument: Document): void {
  // A palette that is closing still holds the keyboard while it fades, and no longer needs it.
  if (ownerDocument.activeElement?.closest("[role='dialog']:not([data-closed])")) return;
  focus();
}

/**
 * Moves the cursor into a Session tab's or Scene surface's Terminal, now if it is mounted and
 * otherwise when it mounts; any other surface is ignored. Call this only once a user's request to
 * use that Terminal has been carried out: restoring a layout, switching Scenes or an Agent
 * revealing a Terminal leaves the cursor where it is.
 */
export function requestTerminalFocus(
  surface: TerminalSurfaceLike | null | undefined,
  ownerDocument: Document = document,
): void {
  const terminalId = readTerminalId(surface);
  if (!terminalId) return;
  pendingRequest?.end();
  const focus = mountedTerminals.get(terminalId);
  if (focus) {
    focusTerminal(focus, ownerDocument);
    return;
  }
  const end = () => {
    pendingRequest = null;
    clearTimeout(expiry);
    ownerDocument.removeEventListener("pointerdown", end, true);
  };
  const expiry = setTimeout(end, TERMINAL_FOCUS_REQUEST_MS);
  ownerDocument.addEventListener("pointerdown", end, true);
  pendingRequest = { terminalId, end };
}

/** Called by a Terminal's view once its input exists; answers a request waiting for it. */
export function registerTerminalFocusTarget(
  terminalId: string,
  focus: () => void,
  ownerDocument: Document = document,
): () => void {
  mountedTerminals.set(terminalId, focus);
  if (pendingRequest?.terminalId === terminalId) {
    pendingRequest.end();
    focusTerminal(focus, ownerDocument);
  }
  return () => {
    if (mountedTerminals.get(terminalId) === focus) mountedTerminals.delete(terminalId);
  };
}

export function terminalHoldsFocus(
  terminalSessionId: string,
  ownerDocument: Document = document,
): boolean {
  const surface = ownerDocument.getElementById(`terminal-panel-${terminalSessionId}`);
  return surface?.contains(ownerDocument.activeElement) === true;
}

/**
 * Records what the cursor left to enter a Terminal, so leaving the Terminal can return to it. A
 * press beside every field leaves the earlier place, as the cursor was not at work there.
 */
export function rememberFocusBeforeTerminal(previous: HTMLElement | null): void {
  if (!previous || previous.closest(TERMINAL_SURFACE_SELECTOR)) return;
  if (isInWorkbenchOverlay(previous)) return;
  // What has the cursor inside an embedded page is known only to that page.
  const embeddedPage = previous.localName === "webview";
  if (embeddedPage || classifyKeyboardActionPath([previous]) === "editable")
    focusBeforeTerminal = previous;
}

/** Someone asks for a Terminal from `origin`, which is where the cursor belongs afterwards. */
export function beginTerminalVisit(origin: HTMLElement | null): void {
  focusBeforeTerminal = origin?.closest(TERMINAL_SURFACE_SELECTOR) ? null : origin;
}

/**
 * Returns the cursor from a Terminal to where it was before, as long as that still shows. Call it
 * before changing what shows, so that nothing that appears takes the cursor for itself.
 */
export function returnFocusFromTerminal(
  options: { readonly panelHides: boolean },
  ownerDocument: Document = document,
): boolean {
  pendingRequest?.end();
  const active = readWorkbenchFocusedElement(ownerDocument);
  if (!active?.closest(TERMINAL_SURFACE_SELECTOR)) return false;
  const previous = focusBeforeTerminal;
  focusBeforeTerminal = null;
  if (!canReceiveWorkbenchFocus(previous)) return false;
  if (options.panelHides && workbenchPanelContainsFocus(previous)) return false;
  previous.focus({ preventScroll: true });
  return ownerDocument.activeElement === previous;
}

/**
 * Returns the cursor to where the user was working when the content panel hides, falling back to
 * the Scene's composer. A cursor already outside the panel stays put, as there is nothing to hand
 * back.
 */
export function returnFocusFromPanel(
  fallback: (attempt: WorkbenchFocusAttempt) => void,
  ownerDocument: Document = document,
): void {
  const active = readWorkbenchFocusedElement(ownerDocument);
  if (active && !workbenchPanelContainsFocus(active)) return;
  if (returnFocusFromTerminal({ panelHides: true }, ownerDocument)) return;
  const attempt = beginWorkbenchFocus(ownerDocument);
  requestAnimationFrame(() => {
    if (!attempt.moved()) fallback(attempt);
  });
}
