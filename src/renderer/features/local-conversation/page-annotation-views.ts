import { useCallback, useEffect, useSyncExternalStore } from "react";
import { composerChatKeyId, type ComposerChatKey } from "@/lib/composer-draft-intents";

/**
 * Every place a chat's annotations of one Page are drawn, the most recently used last. The same
 * Page can be open twice beside a chat; only the last one shows the comment being written.
 */
const views = new Map<string, readonly HTMLElement[]>();
const listeners = new Set<() => void>();

const viewsKey = (chat: ComposerChatKey, pageId: string) =>
  JSON.stringify([composerChatKeyId(chat), pageId]);

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function setViews(key: string, next: readonly HTMLElement[]): void {
  if (next.length > 0) views.set(key, next);
  else views.delete(key);
  for (const listener of listeners) listener();
}

function bringToFront(key: string, root: HTMLElement): void {
  const current = views.get(key) ?? [];
  if (current.at(-1) !== root) setViews(key, [...current.filter((view) => view !== root), root]);
}

export function usePageAnnotationView(
  chat: ComposerChatKey | null,
  pageId: string,
  root: HTMLElement | null,
): { readonly inFront: boolean; readonly claim: () => void } {
  const key = chat ? viewsKey(chat, pageId) : null;
  useEffect(() => {
    if (!key || !root) return;
    bringToFront(key, root);
    return () => setViews(key, views.get(key)?.filter((view) => view !== root) ?? []);
  }, [key, root]);
  const inFront = useSyncExternalStore(
    subscribe,
    () => key !== null && root !== null && views.get(key)?.at(-1) === root,
  );
  const claim = useCallback(() => {
    if (key && root) bringToFront(key, root);
  }, [key, root]);
  return { inFront, claim };
}

/** Gives the comment to a view of the Page that is on screen; false when there is none. */
export function showPageAnnotationView(chat: ComposerChatKey, pageId: string): boolean {
  const key = viewsKey(chat, pageId);
  const visible = views.get(key)?.findLast((root) => root.checkVisibility());
  if (visible) bringToFront(key, visible);
  return visible !== undefined;
}
