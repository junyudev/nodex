import { createContext, useContext, useState, useSyncExternalStore } from "react";
import type { ModUiSurface } from "../../../../shared/mods/ui/protocol";
import type { ModUiNode } from "../../../../shared/mods/ui/tree";
import type { ModUiStore } from "./mod-ui-store";

interface ModUiHost {
  readonly store: ModUiStore;
  readonly surface: ModUiSurface;
  /** Opens an address the person chose. */
  readonly openLink: (href: string) => void;
}

export const ModUiHostContext = createContext<ModUiHost | null>(null);
export function useModUiHost(): ModUiHost {
  const host = useContext(ModUiHostContext);
  if (!host) throw new Error("Mod elements need a view around them.");
  return host;
}

/**
 * What surrounds an element: `block` in a layout, `text` inside a line of text, and `row` at the
 * end of a list row or in a heading, where controls are small and quiet.
 */
type ModUiPlace = "block" | "text" | "row";
export const ModUiPlaceContext = createContext<ModUiPlace>("block");
export const useModUiPlace = () => useContext(ModUiPlaceContext);

/**
 * The value of a control, as in a controlled React input whose owner runs somewhere else. What the
 * person entered stays on screen until the view answers with the value it wants, so typing never
 * waits for the view and never jumps back. Without a value of its own the control keeps its state.
 */
export function useModUiValue<Value extends string | boolean>(
  node: ModUiNode,
  prop: "value" | "checked",
  event: "onChange" | "onCheck" = "onChange",
) {
  const { store } = useModUiHost();
  const [draft, setDraft] = useState<{ readonly value: Value; readonly seq: number } | null>(null);
  const answered = useSyncExternalStore(
    store.subscribe,
    () => draft === null || store.hasAcknowledged(draft.seq),
  );
  // The element table already checked the prop against its kind.
  const owned = node.props[prop] as Value | undefined;
  const value = draft && (owned === undefined || !answered) ? draft.value : owned;
  const change = (next: Value) => setDraft({ value: next, seq: store.emit(node, event, next) });
  return [value, change] as const;
}
