import { makeWorkbenchSceneKey } from "../../shared/workbench-scene";

export function makeWorkbenchSessionPanelOwnerKey(sessionId: string): string {
  return makeWorkbenchSceneKey({ kind: "session", sessionId });
}

/** Identifies one group of a Scene's panel, or the panel itself when no group is named. */
export function makeWorkbenchPanelSlotKey(panelOwnerKey: string, leafId?: string | null): string {
  return leafId ? `${panelOwnerKey}:${leafId}` : panelOwnerKey;
}

export function makeWorkbenchSessionPanelSlotKey(
  sessionId: string,
  leafId?: string | null,
): string {
  return makeWorkbenchPanelSlotKey(makeWorkbenchSessionPanelOwnerKey(sessionId), leafId);
}

export function resolveWorkbenchPanelSlotLeafId(key: string, sessionId: string): string | null {
  const leafPrefix = `${makeWorkbenchSessionPanelOwnerKey(sessionId)}:`;
  if (!key.startsWith(leafPrefix)) return null;
  return key.slice(leafPrefix.length) || null;
}

export function clearTransientPanelSelection(
  current: Record<string, string>,
  ...keys: string[]
): Record<string, string> {
  if (!keys.some((key) => key in current)) return current;
  const next = { ...current };
  for (const key of keys) delete next[key];
  return next;
}
