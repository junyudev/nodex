/** One value outside React state, for what only a few components follow while others stay as they are. */
export interface ValueStore<Value> {
  readonly get: () => Value;
  readonly set: (next: Value) => void;
  readonly subscribe: (listener: () => void) => () => void;
}

/** What a component that only reads needs, for `useSyncExternalStore(subscribe, get)`. */
export type ReadableStore<Value> = Omit<ValueStore<Value>, "set">;

export const createValueStore = <Value>(initial: Value): ValueStore<Value> => {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (next) => {
      value = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
};
