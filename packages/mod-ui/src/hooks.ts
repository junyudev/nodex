import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ModUiSurface } from "../../../src/shared/mods/ui/protocol";
import { CONTEXT_CHANGED, listen, readHostContext, request } from "./connection";
import { readLaunch } from "./launch";

export interface NodexContext {
  /** Where the view is open. */
  readonly surface: ModUiSurface;
  /** Nodex's display language, such as `en-US` or `zh-CN`. */
  readonly language: string;
  readonly theme: "light" | "dark";
  readonly timeZone: string;
}

const subscribeContext = (changed: () => void) => listen(CONTEXT_CHANGED, changed);

/** Where the view is open and how Nodex looks now. */
export function useNodex(): NodexContext {
  const {
    locale = "en-US",
    theme = "light",
    timeZone = "UTC",
  } = useSyncExternalStore(subscribeContext, readHostContext);
  const { surface } = readLaunch();
  return { surface, language: locale, theme, timeZone };
}

const STORED_PREFIX = "stored:";
const storedListeners = new Set<() => void>();
const subscribeStored = (changed: () => void) => {
  storedListeners.add(changed);
  window.addEventListener("storage", changed);
  return () => {
    storedListeners.delete(changed);
    window.removeEventListener("storage", changed);
  };
};

/** Puts a preview's sample values where `useStored` looks for them. */
export function seedStored(values: Readonly<Record<string, unknown>>): void {
  for (const [key, value] of Object.entries(values))
    localStorage.setItem(STORED_PREFIX + key, JSON.stringify(value));
}

function parseStored<Value>(text: string | null, initial: Value): Value {
  if (text === null) return initial;
  try {
    return JSON.parse(text) as Value;
  } catch {
    return initial;
  }
}

/**
 * State that is still there when the view opens again. Every native view of the Mod in this Space
 * reads the same value under a key and follows it live.
 */
export function useStored<Value>(
  key: string,
  initial: Value,
): [Value, (next: Value | ((previous: Value) => Value)) => void] {
  const name = STORED_PREFIX + key;
  const text = useSyncExternalStore(subscribeStored, () => localStorage.getItem(name));
  const [fallback] = useState(initial);
  const value = useMemo(() => parseStored(text, fallback), [text, fallback]);
  const store = useCallback(
    (next: Value | ((previous: Value) => Value)) => {
      const current = parseStored(localStorage.getItem(name), fallback);
      const written =
        typeof next === "function" ? (next as (previous: Value) => Value)(current) : next;
      if (written === undefined) localStorage.removeItem(name);
      else localStorage.setItem(name, JSON.stringify(written));
      for (const changed of storedListeners) changed();
    },
    [name, fallback],
  );
  return [value, store];
}

export interface Loaded<Value> {
  /** The last value that loaded. It stays while a new one loads. */
  readonly data: Value | undefined;
  readonly error: string | undefined;
  readonly loading: boolean;
  readonly reload: () => void;
}

/** Loads a value now and again whenever `deps` change or `reload` is called. */
export function useLoad<Value>(
  load: () => Promise<Value> | Value,
  deps: readonly unknown[] = [],
): Loaded<Value> {
  const [state, setState] = useState<Omit<Loaded<Value>, "reload">>({
    data: undefined,
    error: undefined,
    loading: true,
  });
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(load);
  useEffect(() => {
    latest.current = load;
  });
  useEffect(() => {
    let current = true;
    Promise.resolve()
      .then(() => {
        if (current)
          setState((previous) => (previous.loading ? previous : { ...previous, loading: true }));
        return latest.current();
      })
      .then(
        (data) => {
          if (current) setState({ data, error: undefined, loading: false });
        },
        (error: unknown) => {
          if (!current) return;
          const message = error instanceof Error ? error.message : String(error);
          setState((previous) => ({ ...previous, error: message, loading: false }));
        },
      );
    return () => {
      current = false;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies, react-hooks/exhaustive-deps -- The caller says what its load depends on, as in an effect.
  }, [attempt, ...deps]);
  const reload = useCallback(() => setAttempt((count) => count + 1), []);
  return { ...state, reload };
}

const FILE_EXTENSION = "openai/resource";
const FILE_CHANGED = "notifications/resources/updated";

async function readText(uri: string): Promise<string> {
  const result = (await request("resources/read", {
    uri,
    _meta: { [FILE_EXTENSION]: { representation: "text" } },
  })) as { readonly contents?: readonly { readonly text?: string }[] };
  return result.contents?.[0]?.text ?? "";
}

/** The text file this view is open for, read again whenever it changes on disk. */
export function useFile(): Loaded<string> & { readonly name: string | undefined } {
  const uri = readLaunch().file?.resourceUri;
  const loaded = useLoad(() => (uri ? readText(uri) : ""), [uri]);
  const { reload } = loaded;
  useEffect(() => {
    if (!uri) return;
    const stop = listen(FILE_CHANGED, reload);
    // Files on another computer cannot be watched; the view still shows what it read.
    void request("resources/subscribe", { uri }).catch(() => undefined);
    return () => {
      stop();
      void request("resources/unsubscribe", { uri }).catch(() => undefined);
    };
  }, [uri, reload]);
  return { ...loaded, name: readLaunch().file?.name };
}
