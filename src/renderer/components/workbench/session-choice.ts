import { useSyncExternalStore } from "react";
import type { WorkbenchLocation } from "../../../shared/workbench-layout";
import { codexInputStartMs, runFromInput } from "../../lib/codex-performance-span";
import { areWorkbenchLocationsEqual } from "../../lib/workbench-window-state";

/** Shows the chat when the frame that marks it selected has not arrived by then. */
const UNPAINTED_CHOICE_MS = 100;

let chosen: string | null = null;
let cancelPending: (() => void) | null = null;
const listeners = new Set<() => void>();

function publish(next: string | null): void {
  if (chosen === next) return;
  chosen = next;
  for (const listener of listeners) listener();
}

/**
 * Shows a chat a person chose. The sidebar marks it selected at once and the chat renders in the
 * next task, once that mark has painted, so a click answers within a frame however large the chat
 * is. A newer choice replaces one not yet shown, so moving quickly through chats renders only the
 * one the person stops on, and any other navigation in between wins over the choice. A hidden
 * window paints nothing, so it shows the chat at once.
 */
export function chooseSession(input: {
  readonly sessionId: string;
  readonly location: () => WorkbenchLocation;
  readonly show: () => void;
}): void {
  cancelPending?.();
  cancelPending = null;
  const startedAtMs = codexInputStartMs();
  if (typeof document === "undefined" || document.visibilityState !== "visible") {
    publish(null);
    runFromInput(startedAtMs, input.show);
    return;
  }
  const from = input.location();
  let frame: number | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const cancel = () => {
    if (frame !== null) window.cancelAnimationFrame(frame);
    if (timer !== null) clearTimeout(timer);
    frame = null;
    timer = null;
  };
  const show = () => {
    cancel();
    cancelPending = null;
    if (areWorkbenchLocationsEqual(from, input.location())) runFromInput(startedAtMs, input.show);
    publish(null);
  };
  frame = window.requestAnimationFrame(() => {
    frame = null;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(show, 0);
  });
  timer = setTimeout(show, UNPAINTED_CHOICE_MS);
  cancelPending = cancel;
  publish(input.sessionId);
}

/** The chat a person chose that has not rendered yet, if any. */
export function readChosenSessionId(): string | null {
  return chosen;
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** The chat a person chose that has not rendered yet, for what must move with its highlight. */
export function useChosenSessionId(): string | null {
  return useSyncExternalStore(subscribe, readChosenSessionId, () => null);
}

/** Only the rows gaining or losing the highlight change between clicks. */
export function useSessionSelected(sessionId: string | null, routeActive: boolean): boolean {
  return useSyncExternalStore(
    subscribe,
    () => (chosen === null ? routeActive : chosen === sessionId),
    () => routeActive,
  );
}

/** When leaving a Project or a pending chat, its own highlight also has to give way. */
export function useChoiceOutsideSession(routeSessionId: string | null): string | null {
  return useSyncExternalStore(
    subscribe,
    () => (routeSessionId === null ? chosen : null),
    () => null,
  );
}
