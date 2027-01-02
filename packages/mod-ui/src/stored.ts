import type { ModStoredChange, ModStoredState } from "../../../src/shared/mods/storage";
import { MOD_UI_METHODS, type ModUiStoredWrite } from "../../../src/shared/mods/ui/protocol";
import { listen, request } from "./connection";

/**
 * The view's copy of what its Mod keeps. Nodex owns the values, so every view and the Mod's
 * background code share them; a view shows its own change at once and sends it on.
 */

interface Write {
  readonly value: unknown;
  /** Made where the author's code wrote it, so a refusal names that line. */
  readonly refusal: Error;
}

const kept = new Map<string, { readonly value: unknown; readonly revision: number }>();
/** What this view wrote and Nodex has not taken yet. */
const writing = new Map<string, Write>();
const listeners = new Set<() => void>();
let refused: (error: Error) => void = () => {};

const changed = () => {
  for (const listener of listeners) listener();
};

/** Changes can arrive out of order, and the newest one holds. */
function keep({ key, value, revision }: ModStoredChange) {
  if (revision >= (kept.get(key)?.revision ?? 0)) kept.set(key, { value, revision });
}

export function subscribeStored(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const readStored = (key: string): unknown => (writing.get(key) ?? kept.get(key))?.value;

/** One write of a key at a time: a field that is typed in sends its newest text, not each one. */
async function send(key: string) {
  for (let write = writing.get(key); write; write = writing.get(key)) {
    const { value, refusal } = write;
    try {
      const input: ModUiStoredWrite = { key, value };
      const taken = (await request(MOD_UI_METHODS.writeStored, { ...input })) as {
        readonly revision: number;
      };
      keep({ key, value, revision: taken.revision });
    } catch (error) {
      refusal.message = error instanceof Error ? error.message : String(error);
      refused(refusal);
    }
    if (writing.get(key) !== write) continue;
    // What Nodex refused gives way to the value it still has.
    writing.delete(key);
    changed();
  }
}

/** Stores a JSON value, or removes the key when it is undefined. */
export function writeStored(key: string, next: unknown): void {
  const json = next === undefined ? undefined : JSON.stringify(next);
  const value: unknown = json === undefined ? undefined : JSON.parse(json);
  const busy = writing.has(key);
  writing.set(key, { value, refusal: new Error() });
  changed();
  if (!busy) void send(key);
}

/** Reads what the Mod keeps, before the view draws for the first time, and follows it from there. */
export async function openStored(onRefused: (error: Error) => void): Promise<void> {
  refused = onRefused;
  listen(MOD_UI_METHODS.storedChanged, (change) => {
    keep(change as unknown as ModStoredChange);
    changed();
  });
  const { values, revision } = (await request(MOD_UI_METHODS.readStored)) as ModStoredState;
  // A change that arrived before the values may be one they already include.
  for (const [key, known] of kept) if (known.revision <= revision) kept.delete(key);
  for (const [key, value] of Object.entries(values)) keep({ key, value, revision });
}
