import type { AgentRuntimeConversation } from "../../../shared/agent-runtime-api";
import { isRemoteSpace, spaceStorageKey } from "../../lib/renderer-space";

/**
 * The window's stored copy of each chat it has shown: the Runtime's own snapshot window at one
 * sequence. Opening a chat again paints this copy at once and observes from its sequence, which
 * yields exactly the current transcript, so the copy never decides what a chat says. A newer
 * copy replaces an older one; the least recently shown chats leave first. A chat that has nothing
 * to show yet has no copy: opened again, it would look like one that nobody has written in.
 *
 * Reading a copy must not wait behind storing others, so copies the window holds stay in memory
 * as well, and storing happens in one batch while the renderer is idle.
 */
export interface ConversationSnapshotStore {
  /** A known miss can go straight to the Runtime without waiting for a storage transaction. */
  mayHave(target: ConversationKey): boolean;
  /** The copy the window holds in memory right now, without waiting on storage. */
  peek(target: ConversationKey): AgentRuntimeConversation | null;
  read(target: ConversationKey): Promise<AgentRuntimeConversation | null>;
  /** Starts reading a copy someone is about to open, so opening finds it in memory. */
  prefetch(target: ConversationKey): void;
  /** Keeps this copy unless one at a later sequence is already stored, or it shows nothing. */
  write(conversation: AgentRuntimeConversation): void;
  forget(target: ConversationKey): void;
}

interface ConversationKey {
  readonly sessionId: string;
  readonly threadId: string;
}

interface WindowSnapshotStore extends ConversationSnapshotStore {
  forgetSession(sessionId: string): void;
}

/** Chats that keep a stored copy; each copy is one bounded snapshot window. */
export const STORED_CONVERSATION_LIMIT = 400;
/** Copies the window keeps in memory besides storing them, so reopening one costs nothing. */
const MEMORY_LIMIT = 24;
/** Raised when the stored records or the snapshot window they hold change shape. */
const CODEC = 2;
const DATABASE = "nodex-conversation-cache";
const SNAPSHOTS = "snapshots";
/** Small records beside each copy, so storing and evicting never reads a copy itself. */
const ENTRIES = "entries";

interface StoredSnapshot {
  readonly key: string;
  readonly conversation: AgentRuntimeConversation;
}
interface StoredEntry {
  readonly key: string;
  readonly sequence: number;
  readonly shownAt: number;
}

function trimOldest<Key>(collection: Set<Key> | Map<Key, unknown>, limit: number): void {
  for (const key of collection.keys()) {
    if (collection.size <= limit) break;
    collection.delete(key);
  }
}

const keyOf = (target: ConversationKey) => JSON.stringify([target.sessionId, target.threadId]);

const settle = (transaction: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.addEventListener("abort", () => reject(transaction.error));
    transaction.addEventListener("error", () => reject(transaction.error));
  });

const result = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.addEventListener("error", () => reject(request.error));
  });

const whenIdle = (run: () => void) => {
  if (typeof requestIdleCallback === "function") requestIdleCallback(run, { timeout: 2_000 });
  else setTimeout(run, 0);
};

const isCopyOf = (conversation: AgentRuntimeConversation | undefined, target: ConversationKey) =>
  conversation?.sessionId === target.sessionId &&
  conversation.threadId === target.threadId &&
  conversation.snapshot?.kind === "snapshot" &&
  Number.isSafeInteger(conversation.snapshot.snapshotSequence) &&
  conversation.snapshot.snapshotSequence >= 0 &&
  conversation.snapshot.projection?.thread?.id === target.threadId &&
  conversation.snapshot.projection.thread.deletedAt === null &&
  conversation.snapshot.projection.visibleTurnItems.length > 0;

export function createConversationSnapshotStore(
  factory: IDBFactory,
  name: string,
  options: { readonly limit?: number; readonly now?: () => number } = {},
): WindowSnapshotStore {
  const limit = options.limit ?? STORED_CONVERSATION_LIMIT;
  const now = options.now ?? Date.now;
  /** Most recently used last. */
  const memory = new Map<string, AgentRuntimeConversation>();
  const pending = new Map<string, AgentRuntimeConversation>();
  const reading = new Map<string, Promise<AgentRuntimeConversation | null>>();
  const deletedSessions = new Set<string>();
  let storedKeys: Set<IDBValidKey> | null = null;
  let flushing = false;
  let database: Promise<IDBDatabase> | null = null;

  const held = (key: string) => memory.get(key) ?? pending.get(key) ?? null;
  const remember = (key: string, conversation: AgentRuntimeConversation) => {
    const previous = held(key);
    if (previous && previous.snapshot.snapshotSequence > conversation.snapshot.snapshotSequence)
      return previous;
    memory.delete(key);
    memory.set(key, conversation);
    trimOldest(memory, Math.min(limit, MEMORY_LIMIT));
    return conversation;
  };
  const drop = (key: string) => {
    memory.delete(key);
    pending.delete(key);
    reading.delete(key);
    storedKeys?.delete(key);
  };

  const open = () =>
    (database ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(name, CODEC);
      request.onupgradeneeded = () => {
        const db = request.result;
        for (const store of [...db.objectStoreNames]) db.deleteObjectStore(store);
        db.createObjectStore(SNAPSHOTS, { keyPath: "key" });
        db.createObjectStore(ENTRIES, { keyPath: "key" }).createIndex("shownAt", "shownAt");
      };
      request.onsuccess = () => {
        // Another window upgrading or clearing the store also invalidates our in-memory copies.
        request.result.onversionchange = () => {
          request.result.close();
          database = null;
          memory.clear();
          pending.clear();
          reading.clear();
          storedKeys = null;
        };
        resolve(request.result);
      };
      request.addEventListener("error", () => reject(request.error));
    }).catch((error: unknown) => {
      database = null;
      throw error;
    }));

  // At most 400 keys, without deserializing transcripts. A miss after another window wrote a
  // new chat is harmless: that chat opens from the Runtime, just as on its first visit.
  void open()
    .then((db) => result(db.transaction(ENTRIES).objectStore(ENTRIES).getAllKeys()))
    .then((keys) => {
      storedKeys = new Set(keys);
    })
    .catch(() => {
      storedKeys = new Set();
    });

  const touch = async (key: string) => {
    const db = await open();
    const transaction = db.transaction(ENTRIES, "readwrite");
    const entries = transaction.objectStore(ENTRIES);
    const entry = await result<StoredEntry | undefined>(entries.get(key));
    if (entry) entries.put({ ...entry, shownAt: now() } satisfies StoredEntry);
    await settle(transaction);
  };

  const remove = async (key: string) => {
    const db = await open();
    const transaction = db.transaction([SNAPSHOTS, ENTRIES], "readwrite");
    transaction.objectStore(SNAPSHOTS).delete(key);
    transaction.objectStore(ENTRIES).delete(key);
    await settle(transaction);
  };

  const removeSession = async (prefix: string) => {
    const db = await open();
    const transaction = db.transaction([SNAPSHOTS, ENTRIES], "readwrite");
    const entries = transaction.objectStore(ENTRIES);
    for (const key of await result(entries.getAllKeys())) {
      if (typeof key !== "string" || !key.startsWith(prefix)) continue;
      entries.delete(key);
      transaction.objectStore(SNAPSHOTS).delete(key);
    }
    await settle(transaction);
  };

  /** Stores every waiting copy in one transaction, then lets the least recently shown go. */
  const flush = async () => {
    const batch = [...pending];
    pending.clear();
    try {
      if (batch.length === 0) return;
      const db = await open();
      const transaction = db.transaction([SNAPSHOTS, ENTRIES], "readwrite");
      const snapshots = transaction.objectStore(SNAPSHOTS);
      const entries = transaction.objectStore(ENTRIES);
      let added = false;
      for (const [key, conversation] of batch) {
        const sequence = conversation.snapshot.snapshotSequence;
        storedKeys?.add(key);
        const entry = await result<StoredEntry | undefined>(entries.get(key));
        if (entry && entry.sequence > sequence) {
          if (memory.get(key) === conversation) memory.delete(key);
          continue;
        }
        added ||= !entry;
        snapshots.put({ key, conversation } satisfies StoredSnapshot);
        entries.put({ key, sequence, shownAt: now() } satisfies StoredEntry);
      }
      let excess = added ? (await result(entries.count())) - limit : 0;
      if (excess > 0) {
        const cursor = entries.index("shownAt").openKeyCursor();
        cursor.onsuccess = () => {
          const row = cursor.result;
          if (!row) return;
          entries.delete(row.primaryKey);
          snapshots.delete(row.primaryKey);
          storedKeys?.delete(row.primaryKey);
          if (--excess > 0) row.continue();
        };
      }
      await settle(transaction);
      // A different window can evict a chat this window still remembers.
      if (storedKeys) trimOldest(storedKeys, limit);
    } catch {
      // A copy that could not be stored is only a slower next open.
    } finally {
      flushing = false;
      scheduleFlush();
    }
  };

  const scheduleFlush = () => {
    if (flushing || pending.size === 0) return;
    flushing = true;
    whenIdle(() => void flush());
  };

  const readStored = async (key: string) => {
    const db = await open();
    return result<StoredSnapshot | undefined>(
      db.transaction(SNAPSHOTS, "readonly").objectStore(SNAPSHOTS).get(key),
    );
  };

  const load = (target: ConversationKey, key: string) => {
    const existing = reading.get(key);
    if (existing) return existing;
    const loading: Promise<AgentRuntimeConversation | null> = readStored(key)
      .then((stored) => {
        // A deletion can race an already-started hover or open. Never put its copy back.
        if (reading.get(key) !== loading) return null;
        if (!stored || !isCopyOf(stored.conversation, target)) {
          storedKeys?.delete(key);
          if (stored) void remove(key).catch(() => {});
          return held(key);
        }
        return remember(key, stored.conversation);
      })
      .catch(() => null)
      .finally(() => {
        if (reading.get(key) === loading) reading.delete(key);
      });
    reading.set(key, loading);
    return loading;
  };

  const mayHave = (target: ConversationKey) => {
    if (deletedSessions.has(target.sessionId)) return false;
    const key = keyOf(target);
    return !storedKeys || storedKeys.has(key) || held(key) !== null;
  };

  return {
    mayHave,
    peek(target) {
      const key = keyOf(target);
      const copy = held(key);
      if (!copy) return null;
      void touch(key).catch(() => {});
      return remember(key, copy);
    },
    async read(target) {
      if (deletedSessions.has(target.sessionId)) return null;
      const key = keyOf(target);
      const copy = held(key);
      if (copy) remember(key, copy);
      const value = copy ?? (await load(target, key));
      if (value) void touch(key).catch(() => {});
      return value;
    },
    prefetch(target) {
      const key = keyOf(target);
      if (mayHave(target) && !held(key)) void load(target, key);
    },
    write(conversation) {
      if (deletedSessions.has(conversation.sessionId) || !isCopyOf(conversation, conversation))
        return;
      const key = keyOf(conversation);
      if (remember(key, conversation) !== conversation) return;
      pending.set(key, conversation);
      trimOldest(pending, limit);
      scheduleFlush();
    },
    forget(target) {
      const key = keyOf(target);
      drop(key);
      void remove(key).catch(() => {});
    },
    forgetSession(sessionId) {
      // A late settling read cannot restore a deleted Session or any of its subagents.
      deletedSessions.add(sessionId);
      trimOldest(deletedSessions, STORED_CONVERSATION_LIMIT);
      const prefix = `[${JSON.stringify(sessionId)},`;
      for (const keys of [memory.keys(), pending.keys(), reading.keys(), storedKeys ?? []]) {
        for (const key of keys) if (typeof key === "string" && key.startsWith(prefix)) drop(key);
      }
      void removeSession(prefix).catch(() => {});
    },
  };
}

let shared: WindowSnapshotStore | null | undefined;
let deletions: BroadcastChannel | null = null;

/**
 * This window's store, for its personal Space only: team Space chats run elsewhere, and a Member
 * whose access ends keeps none of their content on the device.
 */
export function conversationSnapshotStore(): WindowSnapshotStore | null {
  if (shared !== undefined) return shared;
  if (typeof indexedDB === "undefined" || isRemoteSpace()) return (shared = null);
  const name = spaceStorageKey(DATABASE);
  shared = createConversationSnapshotStore(indexedDB, name);
  if (typeof BroadcastChannel !== "undefined") {
    deletions = new BroadcastChannel(name);
    deletions.addEventListener("message", ({ data }) => {
      if (typeof data === "string") shared?.forgetSession(data);
    });
  }
  return shared;
}

/** Confirmed deletions also invalidate copies held in other windows of this Space. */
export function forgetStoredSession(sessionId: string): void {
  conversationSnapshotStore()?.forgetSession(sessionId);
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel only reaches peers of the same origin.
  deletions?.postMessage(sessionId);
}
