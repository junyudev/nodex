import { LruCache } from "./lru-cache";
import { useCallback, useSyncExternalStore } from "react";
import { readPersistedToggledState, writePersistedToggledState } from "@blocknote/core";

type Listener = () => void;

export interface BlockDisclosurePersistence {
  read: (blockId: string) => boolean | undefined;
  write: (blockId: string, expanded: boolean) => void;
}

export class MemoryBlockDisclosurePersistence implements BlockDisclosurePersistence {
  private readonly values = new Map<string, boolean>();

  read = (blockId: string): boolean | undefined => this.values.get(blockId);

  write = (blockId: string, expanded: boolean): void => {
    this.values.set(blockId, expanded);
  };
}

/**
 * Browser-profile-scoped persistence shared with BlockNote's native toggles.
 * It is intentionally not a collaborative Document or SQLite authority.
 */
export const browserBlockDisclosurePersistence: BlockDisclosurePersistence = {
  read: readPersistedToggledState,
  write: writePersistedToggledState,
};

/**
 * Per-renderer disclosure preferences keyed by stable application Block ID.
 * Mounted Blocks keep their current values; recently closed Blocks can reuse them. Active windows
 * do not fan disclosure changes into one another.
 */
export class BlockDisclosureStateStore {
  private readonly activeValues = new Map<string, boolean | null>();
  private readonly recentValues = new LruCache<string, boolean | null>(512);
  private readonly listenersByKey = new Map<string, Set<Listener>>();

  constructor(
    private readonly persistence: BlockDisclosurePersistence = new MemoryBlockDisclosurePersistence(),
  ) {}

  /** A Block nobody has toggled shows its kind's default disclosure. */
  isExpanded = (blockId: string, defaultExpanded = false): boolean => {
    this.assertBlockId(blockId);
    return this.read(blockId) ?? defaultExpanded;
  };

  subscribe = (blockId: string, listener: Listener): (() => void) => {
    this.assertBlockId(blockId);
    const listeners = this.listenersByKey.get(blockId) ?? new Set<Listener>();
    if (listeners.size === 0) {
      this.activeValues.set(blockId, this.read(blockId));
      this.recentValues.delete(blockId);
    }
    listeners.add(listener);
    this.listenersByKey.set(blockId, listeners);
    return () => {
      listeners.delete(listener);
      if (listeners.size > 0) return;
      this.listenersByKey.delete(blockId);
      this.recentValues.set(blockId, this.activeValues.get(blockId) ?? null);
      this.activeValues.delete(blockId);
    };
  };

  setExpanded = (blockId: string, expanded: boolean): void => {
    this.assertBlockId(blockId);
    // An explicit choice is recorded even when it matches the default, so a
    // default-expanded Block that the reader collapses stays collapsed.
    if (this.read(blockId) === expanded) return;

    if (this.activeValues.has(blockId)) this.activeValues.set(blockId, expanded);
    else this.recentValues.set(blockId, expanded);
    try {
      this.persistence.write(blockId, expanded);
    } catch {
      // Persistence is best-effort view state; the current renderer remains
      // authoritative for its live presentation when storage fails.
    }
    for (const listener of this.listenersByKey.get(blockId) ?? []) listener();
  };

  toggle = (blockId: string, defaultExpanded = false): void => {
    this.setExpanded(blockId, !this.isExpanded(blockId, defaultExpanded));
  };

  private read(blockId: string): boolean | null {
    const active = this.activeValues.get(blockId);
    if (active !== undefined) return active;
    const recent = this.recentValues.get(blockId);
    if (recent !== undefined) return recent;
    let value: boolean | null = null;
    try {
      value = this.persistence.read(blockId) ?? null;
    } catch {
      // An unavailable preference uses the Block kind's default.
    }
    this.recentValues.set(blockId, value);
    return value;
  }

  private assertBlockId(blockId: string): void {
    if (blockId.trim().length > 0) return;
    throw new TypeError("Block disclosure identity must be non-empty");
  }
}

export const blockDisclosureStateStore = new BlockDisclosureStateStore(
  browserBlockDisclosurePersistence,
);

export const useBlockDisclosure = (
  blockId: string,
  store: BlockDisclosureStateStore = blockDisclosureStateStore,
  defaultExpanded = false,
): readonly [boolean, (expanded: boolean) => void] => {
  const subscribe = useCallback(
    (listener: Listener) => store.subscribe(blockId, listener),
    [blockId, store],
  );
  const getSnapshot = useCallback(
    () => store.isExpanded(blockId, defaultExpanded),
    [blockId, defaultExpanded, store],
  );
  const expanded = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const setExpanded = useCallback(
    (nextExpanded: boolean) => store.setExpanded(blockId, nextExpanded),
    [blockId, store],
  );
  return [expanded, setExpanded];
};
