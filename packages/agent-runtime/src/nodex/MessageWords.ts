/** Which words of a message are whose, and where it keeps words besides its text. */
import type {
  OrchestrationMessageContext,
  OrchestrationV2MessageMods,
} from "@nodex/runtime-contracts";

/** What the sender wrote, for people. `text` is what the Agent reads, also after a rewrite. */
export const writtenWords = (message: {
  readonly text: string;
  readonly mods?: Pick<OrchestrationV2MessageMods, "written"> | undefined;
}): string => message.mods?.written ?? message.text;

/** A message that starts with a slash is a command to the Agent's own program. */
const isCommandText = (text: string): boolean => text.trimStart().startsWith("/");

/** Whether rewrites may run on the text: there are words, and a person or an Agent wrote them. */
export const isRewritableText = (text: string): boolean =>
  text.trim() !== "" && !isCommandText(text);

/** What a message keeps about the guards that checked it, or nothing when no Mod took part. */
export const guardMods = ({
  from,
  without,
  changes = [],
  rewriting = [],
}: {
  readonly from: NonNullable<OrchestrationV2MessageMods["checkedFrom"]>;
  readonly without: readonly string[];
} & Partial<Pick<OrchestrationV2MessageMods, "changes" | "rewriting">>):
  | OrchestrationV2MessageMods
  | undefined =>
  changes.length || rewriting.length || without.length
    ? {
        changes,
        ...(rewriting.length ? { rewriting, checkedFrom: from } : {}),
        ...(without.length ? { without } : {}),
      }
    : undefined;

/** What is kept about a message that no rewrite will reach any more. */
export const withoutPendingRewrite = (
  stored: OrchestrationV2MessageMods,
): OrchestrationV2MessageMods => {
  const { rewriting: _, checkedFrom: _from, ...mods } = stored;
  return mods;
};

/**
 * A note a Mod added beside the words when it rewrote a message. Its label is the Mod's name and
 * its payload holds the `text`.
 */
export const MOD_NOTE_CONTEXT_KIND = "nodex-mod-note";

/** Notes belong to one hand-over, so words that are sent again leave the earlier ones behind. */
export const withoutModNotes = (
  context: OrchestrationMessageContext,
): OrchestrationMessageContext => ({
  ...context,
  records: context.records.filter(({ kind }) => kind !== MOD_NOTE_CONTEXT_KIND),
});

const CONTEXT_LABEL_MAX_CHARS = 200;
/** A context record's label is a short name, whatever a Mod puts in it. */
export const contextLabel = (label: string): string => label.slice(0, CONTEXT_LABEL_MAX_CHARS);

/** Visits every string in a JSON value, and puts in place what `map` returns. */
export const mapStrings = (value: unknown, map: (text: string) => string): unknown => {
  if (typeof value === "string") return map(value);
  if (Array.isArray(value)) return value.map((entry) => mapStrings(entry, map));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, mapStrings(entry, map)]),
  );
};

/** Visits the words in a message's context in a fixed order, and puts in place what `map` returns. */
export const mapContextWords = (
  context: OrchestrationMessageContext,
  map: (text: string) => string,
): OrchestrationMessageContext => ({
  ...context,
  records: context.records.map((record) => ({
    ...record,
    label: contextLabel(map(record.label)),
    payload: mapStrings(record.payload, map),
  })),
});
