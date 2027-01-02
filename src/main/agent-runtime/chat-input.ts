import {
  PROMPT_HISTORY_STORAGE_KEY,
  decodePromptHistory,
  encodePromptHistory,
} from "../../shared/prompt-history";
import { COMPOSER_DRAFTS_STORAGE_KEY } from "../../shared/saved-composer-draft";
import { personalStateKeyName } from "../../shared/space-personal-state";
import type { PersistedAtomStore } from "../local-store/persisted-atoms";

const without = <Value>(
  entries: Record<string, Value>,
  belongs: (key: string) => boolean,
): Record<string, Value> | null => {
  const kept = Object.entries(entries).filter(([key]) => !belongs(key));
  return kept.length === Object.keys(entries).length ? null : Object.fromEntries(kept);
};

/**
 * Forgets what the person typed in a chat that is gone: the messages ↑ brings back, and a draft
 * left unsent. A Composer files both under its chat's Session or Thread, whichever it knew then,
 * and a draft under several names that contain one of them.
 */
export function forgetChatInput(store: PersistedAtomStore, chatIds: readonly string[]): void {
  for (const [key, stored] of Object.entries(store.readState())) {
    const name = personalStateKeyName(key);
    if (name === PROMPT_HISTORY_STORAGE_KEY) {
      const histories = decodePromptHistory(stored);
      const kept = Array.isArray(histories)
        ? null
        : without(histories, (scope) => chatIds.includes(scope));
      if (kept) store.update({ key, value: encodePromptHistory(kept) });
    }
    if (name === COMPOSER_DRAFTS_STORAGE_KEY && typeof stored === "object" && stored !== null) {
      const kept = without({ ...stored }, (alias) => chatIds.some((id) => alias.includes(id)));
      if (kept) store.update({ key, value: kept });
    }
  }
}
