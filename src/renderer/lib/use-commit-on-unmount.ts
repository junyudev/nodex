import { useEffect, useEffectEvent } from "react";

/**
 * Saves a pending edit when its field goes away. A field that saves on blur gets no blur when a
 * shortcut closes its tab, so what was typed would be lost. `commit` does nothing when no edit is
 * pending.
 */
export function useCommitOnUnmount(commit: () => void): void {
  const commitLatest = useEffectEvent(commit);
  useEffect(() => () => commitLatest(), []);
}
