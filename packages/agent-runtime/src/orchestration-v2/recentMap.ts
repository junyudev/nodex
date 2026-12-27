/** Remembers the `capacity` entries set most recently. */
export const makeRecentMap = <K, V>(capacity: number) => {
  const entries = new Map<K, V>();
  return {
    get: (key: K) => entries.get(key),
    set: (key: K, value: V) => {
      entries.delete(key);
      entries.set(key, value);
      if (entries.size > capacity) entries.delete(entries.keys().next().value!);
    },
  };
};
