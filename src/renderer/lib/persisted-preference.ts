import {
  usePersistedAtomValue,
  useSetPersistedAtom,
  type PersistedAtomDefinition,
} from "@/lib/maitai";

/** A choice kept for every window: its value, and a setter that applies it at once. */
export function usePersistedPreference<Value>(atom: PersistedAtomDefinition<Value>) {
  const { value } = usePersistedAtomValue(atom);
  const write = useSetPersistedAtom(atom);
  const set = (next: Value) => {
    void write(next).catch(() => {
      // The choice stays applied for this window; the next change retries the write.
    });
  };
  return [value, set] as const;
}
