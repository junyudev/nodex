import { persistedAtom, usePersistedAtomValue, useSetPersistedAtom } from "@/lib/maitai";
import {
  isNewTabToolKind,
  type NewTabShortcutPreference,
  type NewTabToolKind,
} from "./workbench-new-tab-model";
import { PANEL_NEW_TAB_ACTIONS } from "./workbench-panel-actions";

const toolKinds = new Set<string>(
  PANEL_NEW_TAB_ACTIONS.map(({ kind }) => kind).filter(isNewTabToolKind),
);

/** Views of Mods come and go; an arrangement remembers this many tools at most. */
const MAX_ARRANGED_TOOLS = 100;

const isStoredToolKind = (value: unknown): value is NewTabToolKind =>
  typeof value === "string" && (toolKinds.has(value) || /^app:.{1,512}$/su.test(value));

function decodeToolKinds(values: readonly unknown[]): NewTabToolKind[] {
  const kinds = new Set<NewTabToolKind>();
  for (const value of values) {
    if (isStoredToolKind(value)) kinds.add(value);
    if (kinds.size === MAX_ARRANGED_TOOLS) break;
  }
  return [...kinds];
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Reads an arrangement; anything malformed falls back to the default. */
export function decodeNewTabShortcutPreference(value: unknown): NewTabShortcutPreference | null {
  if (!isRecord(value)) return null;
  // An arrangement saved by an earlier version is filed under its panel.
  const { order, pinned } = isRecord(value.right) ? value.right : value;
  if (!Array.isArray(order) || !Array.isArray(pinned)) return null;
  return { order: decodeToolKinds(order), pinned: decodeToolKinds(pinned) };
}

const newTabShortcutsAtom = persistedAtom<NewTabShortcutPreference | null>({
  debugLabel: "new-tab-shortcuts",
  storageKey: "nodex:new-tab-shortcuts:v1",
  defaultValue: null,
  hydration: "eager",
  decode: decodeNewTabShortcutPreference,
});

/** The person's New tab arrangement, shared by every New tab and window. */
export function useNewTabShortcutPreference(): {
  /** Null until the person pins, unpins or reorders, and again after Reset to default. */
  readonly preference: NewTabShortcutPreference | null;
  /** False while the stored arrangement is still loading. */
  readonly ready: boolean;
  readonly update: (next: NewTabShortcutPreference | null) => void;
} {
  const loadable = usePersistedAtomValue(newTabShortcutsAtom);
  const write = useSetPersistedAtom(newTabShortcutsAtom);
  const update = (next: NewTabShortcutPreference | null) => {
    void write(next).catch(() => {
      // The preference stays applied in this window. The next change retries the write.
    });
  };
  return {
    preference: loadable.value,
    ready: loadable.status !== "loading",
    update,
  };
}
