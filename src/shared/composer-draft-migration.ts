import { COMPOSER_DRAFTS_STORAGE_KEY, decodeComposerDraftMap } from "./saved-composer-draft";
import type { PersistedAtomState } from "./ipc-api";
import { personalStateKeySpace, spaceStorageKeyFor } from "./space-personal-state";

const PROMPT_KEY = "composer-prompt-drafts-v1";
const IMAGE_KEY = "composer-image-drafts-v1";

function composerDraftKeys(key: string) {
  if (key === PROMPT_KEY || key === IMAGE_KEY)
    return { prompt: PROMPT_KEY, image: IMAGE_KEY, target: COMPOSER_DRAFTS_STORAGE_KEY };

  const spaceId = personalStateKeySpace(key);
  if (!spaceId) return null;
  const [, , memberId, atomKey] = JSON.parse(key) as [string, string, string | null, string];
  if (atomKey !== PROMPT_KEY && atomKey !== IMAGE_KEY) return null;
  const space = { spaceId, memberId };
  const prompt = spaceStorageKeyFor(space, PROMPT_KEY);
  const image = spaceStorageKeyFor(space, IMAGE_KEY);
  if (key !== prompt && key !== image) return null;
  return { prompt, image, target: spaceStorageKeyFor(space, COMPOSER_DRAFTS_STORAGE_KEY) };
}

export function migrateComposerDrafts(state: PersistedAtomState): PersistedAtomState {
  let next = state;
  for (const key of Object.keys(state)) {
    const keys = composerDraftKeys(key);
    if (!keys || !Object.hasOwn(next, key)) continue;
    if (next === state) next = { ...state };
    const prompts = Object.fromEntries(
      Object.entries(asRecord(next[keys.prompt])).flatMap(([alias, raw]) =>
        typeof raw === "string" ? [[alias, decodeLegacyPrompt(raw)] as const] : [],
      ),
    );
    const images = asRecord(next[keys.image]);
    const migrated = decodeComposerDraftMap(
      Object.fromEntries(
        [...new Set([...Object.keys(prompts), ...Object.keys(images)])].map((alias) => [
          alias,
          { prompt: prompts[alias], images: images[alias] },
        ]),
      ),
    );
    const existing = asRecord(next[keys.target]);
    if (Object.keys(migrated).length > 0) next[keys.target] = { ...migrated, ...existing };
    delete next[keys.prompt];
    delete next[keys.image];
  }
  return next;
}

/** A saved prompt was plain text or a versioned record around that text. */
function decodeLegacyPrompt(text: string): string {
  if (text.trimStart().startsWith("{")) {
    try {
      const value = asRecord(JSON.parse(text));
      if (value.version === 1 && typeof value.text === "string") return value.text;
    } catch {
      // A plain prompt may begin with a brace.
    }
  }
  return text;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
