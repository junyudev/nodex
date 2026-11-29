import { createContext, useContext, useSyncExternalStore } from "react";

export function createRightPanelOverlayHost() {
  let current: HTMLElement | null = null;
  const listeners = new Set<() => void>();
  const set = (element: HTMLElement | null) => {
    if (current === element) return;
    current = element;
    for (const listener of listeners) listener();
  };
  return {
    attach(element: HTMLElement | null) {
      if (!element) return;
      set(element);
      return () => {
        if (current === element) set(null);
      };
    },
    read: () => current,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

type RightPanelOverlayHost = ReturnType<typeof createRightPanelOverlayHost>;

export const RightPanelOverlayHostContext = createContext<{
  readonly panel: RightPanelOverlayHost;
  readonly preferred?: RightPanelOverlayHost;
} | null>(null);

const noHost = createRightPanelOverlayHost();

export function useRightPanelOverlayTarget(enabled = true): HTMLElement | null {
  const hosts = useContext(RightPanelOverlayHostContext);
  const panel = (enabled && hosts?.panel) || noHost;
  const preferred = (enabled && hosts?.preferred) || noHost;
  const panelTarget = useSyncExternalStore(panel.subscribe, panel.read);
  const preferredTarget = useSyncExternalStore(preferred.subscribe, preferred.read);
  return preferredTarget ?? panelTarget;
}
