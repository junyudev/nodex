import { useEffect } from "react";
import { z } from "zod";
import {
  persistedAtom,
  usePersistedAtomValue,
  useSetPersistedAtom,
  type PersistedAtomDefinition,
} from "./maitai";
import { spaceStorageKey } from "./renderer-space";

const MAX_RECENT_PROJECTS = 20;
const definitions = new Map<string, PersistedAtomDefinition<readonly string[]>>();

/** The Projects last worked in, newest first. Each Space has its own Projects, so its own list. */
function recentProjectIdsAtom(): PersistedAtomDefinition<readonly string[]> {
  const storageKey = spaceStorageKey("nodex:recent-projects:v1");
  const existing = definitions.get(storageKey);
  if (existing) return existing;
  const definition = persistedAtom<readonly string[]>({
    debugLabel: "recent-projects",
    storageKey,
    defaultValue: [],
    hydration: "eager",
    synchronization: "cross-window",
    decode: (value) => z.array(z.string().min(1)).max(MAX_RECENT_PROJECTS).catch([]).parse(value),
  });
  definitions.set(storageKey, definition);
  return definition;
}

export function useRecentProjectIds(): readonly string[] {
  return usePersistedAtomValue(recentProjectIdsAtom()).value;
}

/** Counts each Project the window arrives in as the one used last. */
export function useRecordRecentProject(projectId: string | null): void {
  const write = useSetPersistedAtom(recentProjectIdsAtom());
  useEffect(() => {
    if (!projectId) return;
    void write((current) =>
      current[0] === projectId
        ? current
        : [projectId, ...current.filter((id) => id !== projectId)].slice(0, MAX_RECENT_PROJECTS),
    ).catch(() => {
      // The order still holds for this window; the next visit writes it again.
    });
  }, [projectId, write]);
}
