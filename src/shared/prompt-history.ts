/** The messages ↑ brings back in a Composer, by chat, new chat or Project. */
export const PROMPT_HISTORY_STORAGE_KEY = "prompt-history";
export const GLOBAL_PROMPT_HISTORY_SCOPE = "global";

/** An array is a history from before they had scopes. */
export type PromptHistoryState = string[] | Record<string, string[]>;

interface PromptHistoryEnvelopeV1 {
  readonly version: 1;
  readonly histories: Record<string, string[]>;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function decodePromptHistory(value: unknown): PromptHistoryState {
  if (isRecord(value) && value.version === 1 && isRecord(value.histories)) {
    return decodePromptHistory(value.histories);
  }

  if (isStringArray(value)) {
    return [...value];
  }

  if (!isRecord(value)) {
    return [];
  }

  const next: Record<string, string[]> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (isStringArray(entry)) {
      next[key] = [...entry];
    }
  }

  return next;
}

export function encodePromptHistory(value: PromptHistoryState): PromptHistoryEnvelopeV1 {
  return {
    version: 1,
    histories: Array.isArray(value)
      ? { [GLOBAL_PROMPT_HISTORY_SCOPE]: [...value] }
      : Object.fromEntries(Object.entries(value).map(([scope, history]) => [scope, [...history]])),
  };
}
