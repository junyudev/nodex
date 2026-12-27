import { DEFAULT_SNOOZE_OPTIONS, SnoozeOptionsSchema } from "@nodex/mobile-protocol/snooze-options";

export const SNOOZE_OPTIONS_CHANGED_CHANNEL = "snooze-options-changed";

/** The Profile's snooze options as settings keep them, one short text each. */
export type SnoozeOptionTexts = readonly string[];

export const sameSnoozeOptions = (left: SnoozeOptionTexts, right: SnoozeOptionTexts): boolean =>
  left.length === right.length && left.every((text, index) => text === right[index]);

/** Reads a stored list; one that does not read as a whole falls back to the defaults. */
export const readSnoozeOptions = (value: unknown): SnoozeOptionTexts =>
  SnoozeOptionsSchema.safeParse(value).data ?? DEFAULT_SNOOZE_OPTIONS;
