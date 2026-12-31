import { useSyncExternalStore } from "react";
import { isBlankBrowserUrl } from "../../shared/browser-url";
import { makeWorkbenchSceneKey, type WorkbenchSceneOwner } from "../../shared/workbench-scene";
import { appScope, scopedAtom, useScopeHandle } from "./maitai";
import { useWorkbenchWindowOwner } from "./use-workbench-window-state";
import type { WorkbenchWindowPresentationState } from "./workbench-window-owner";

export function tabDrafts<Value>(debugLabel: string) {
  return scopedAtom<ReadonlyMap<string, { value: Value; release: () => void }>>(
    appScope,
    new Map(),
    { debugLabel },
  );
}

/** Only an edited tab follows its lifetime. Typing never changes the Scene or its history. */
export function useWorkbenchTabDraft<Value>(
  drafts: ReturnType<typeof tabDrafts<Value>>,
  key: string,
  keepsDraft: (state: WorkbenchWindowPresentationState) => boolean,
) {
  const owner = useWorkbenchWindowOwner();
  return useWindowDraft(
    drafts,
    key,
    (revise) =>
      owner.subscribe(() => {
        if (!keepsDraft(owner.read())) revise(() => null);
      }),
    () => keepsDraft(owner.read()),
  );
}

/** An edited document or message can outlive its view. Its owner watches until it goes away. */
export function useWindowDraft<Value>(
  drafts: ReturnType<typeof tabDrafts<Value>>,
  key: string,
  observe: (revise: (edit: (value: Value) => Value | null) => void) => () => void,
  isCurrent: () => boolean = () => true,
) {
  const app = useScopeHandle(appScope);
  const value = useSyncExternalStore(
    (listen) => app.sub(drafts, listen),
    () => app.get(drafts).get(key)?.value ?? null,
  );
  const clear = () => {
    const current = app.get(drafts);
    const draft = current.get(key);
    if (!draft) return;
    draft.release();
    const next = new Map(current);
    next.delete(key);
    app.set(drafts, next);
  };
  const write = (next: Value | null): void => {
    if (next === null) return clear();
    if (!isCurrent()) return;
    const current = app.get(drafts);
    if (current.get(key)?.value === next) return;
    const release =
      current.get(key)?.release ??
      observe((edit) => {
        const held = app.get(drafts).get(key);
        if (held) write(edit(held.value));
      });
    app.set(drafts, new Map(current).set(key, { value: next, release }));
  };
  const update = (edit: (current: Value | null) => Value | null) =>
    write(edit(app.get(drafts).get(key)?.value ?? null));
  return [value, write, update] as const;
}

const newTabSearches = tabDrafts<string>("new-tab-search");

export function useNewTabSearch(owner: WorkbenchSceneOwner, surfaceId: string) {
  const sceneKey = makeWorkbenchSceneKey(owner);
  const [value, write] = useWorkbenchTabDraft(
    newTabSearches,
    JSON.stringify([sceneKey, surfaceId]),
    (state) => {
      const tab = state.windowState.scenesByOwnerKey[sceneKey]?.panelSurfacesById[surfaceId];
      return tab?.kind === "browser" && isBlankBrowserUrl(tab.config.url);
    },
  );
  return [value, write] as const;
}
