import {
  latestSnoozeInstant,
  parseSnoozeOption,
  resolveSnoozeOption,
  type SnoozeOption,
} from "@nodex/mobile-protocol/snooze-options";
import { useEffect, useState } from "react";
import { getIntl, useIntl } from "@/lib/i18n";
import {
  describeSnoozeDistance,
  formatChatSnoozeTime,
  SNOOZE_CUSTOM,
  SNOOZE_UNTIL_WOKEN,
  snoozeChoices,
  type SnoozeEnd,
} from "./chat-snooze";
import type { CommandPaletteCommand } from "./command-palette";

const SNOOZE_COMMAND_PREFIX = "snoozeThread:";
const UNTIL_PREFIX = "until:";
const WOKEN = "woken";
const CUSTOM = "custom";
const SNOOZE_COMMAND_PRIORITY = 1066;
const DEFAULT_PHRASE_MINUTES = 9 * 60;

/** What a snooze command does once it runs; an option counts from that moment. */
export type SnoozeCommand =
  | { readonly kind: "snooze"; readonly until: SnoozeEnd }
  | { readonly kind: "custom" };

export const isSnoozeCommandId = (id: string): boolean => id.startsWith(SNOOZE_COMMAND_PREFIX);

export function readSnoozeCommand(id: string, now: Date): SnoozeCommand | null {
  if (!isSnoozeCommandId(id)) return null;
  const action = id.slice(SNOOZE_COMMAND_PREFIX.length);
  if (action === CUSTOM) return { kind: "custom" };
  if (action === WOKEN) return { kind: "snooze", until: null };
  if (action.startsWith(UNTIL_PREFIX))
    return { kind: "snooze", until: action.slice(UNTIL_PREFIX.length) };
  const option = parseSnoozeOption(action);
  return option && { kind: "snooze", until: resolveSnoozeOption(option, now).toISOString() };
}

/**
 * The word every snooze command starts with, so a palette opened on it lists only those. The
 * space after it leaves the caret where a time can follow.
 */
export const snoozeCommandQuery = () =>
  `${getIntl().formatMessage({
    id: "lib.commandPaletteCommands.snoozeQuery",
    defaultMessage: "Snooze",
  })} `;

const snoozeCommand = (
  action: string,
  title: string,
  position: number,
  extra: Partial<CommandPaletteCommand>,
): CommandPaletteCommand => ({
  kind: "command",
  id: `${SNOOZE_COMMAND_PREFIX}${action}`,
  group: "Chat",
  title,
  subtitle: "",
  keywords: ["snooze", "later", "chat"],
  // Every snooze command stays together, in its menu's order.
  priority: SNOOZE_COMMAND_PRIORITY - position / 100,
  ...extra,
});

/** The choices every snooze menu has, for the chat on screen. */
export function buildSnoozeCommands(
  options: readonly SnoozeOption[],
  now: Date,
  disabled: boolean,
): readonly CommandPaletteCommand[] {
  const intl = getIntl();
  const named = (name: string) =>
    intl.formatMessage(
      { id: "lib.commandPaletteCommands.snoozeChoice", defaultMessage: "Snooze: {choice}" },
      { choice: name },
    );
  const choices = snoozeChoices(options, now, intl.locale);
  return [
    ...choices.map((choice, index) =>
      snoozeCommand(choice.id, named(choice.name), index, { disabled, detail: choice.when }),
    ),
    snoozeCommand(WOKEN, named(intl.formatMessage(SNOOZE_UNTIL_WOKEN)), choices.length, {
      disabled,
    }),
    snoozeCommand(CUSTOM, intl.formatMessage(SNOOZE_CUSTOM), choices.length + 1, { disabled }),
  ];
}

/** The time a query names after the word that snoozes: "Snooze fri 3pm", "延后到周五下午3点". */
export function readSnoozePhrase(query: string): string | null {
  const phrase = /^(?:snooze(?:\s+(?:until|till|to))?\s+|(?:延后|稍后)(?:到|至)?\s*)(\S.*)$/iu.exec(
    query.trim(),
  )?.[1];
  return phrase?.replace(/^for\s+/iu, "in ") ?? null;
}

type PhraseReader = typeof import("./custom-snooze-time");
const loadPhraseReader = (): Promise<PhraseReader> => import("./custom-snooze-time");

/**
 * Reads a typed time as the one command it asks for. The reader loads with the first phrase, and
 * the command appears once the time reads and a snooze may end then.
 */
export function useSnoozePhraseCommand(
  query: string,
  enabled: boolean,
): (query: string) => CommandPaletteCommand | null {
  const intl = useIntl();
  const [openedAt] = useState(() => new Date());
  const [parser, setParser] = useState<PhraseReader | null>(null);
  const wanted = enabled && parser === null && readSnoozePhrase(query) !== null;
  useEffect(() => {
    if (!wanted) return;
    let current = true;
    void loadPhraseReader().then((module) => {
      if (current) setParser(module);
    });
    return () => {
      current = false;
    };
  }, [wanted]);
  return (nextQuery) => {
    const phrase = enabled && parser ? readSnoozePhrase(nextQuery) : null;
    if (!phrase || !parser) return null;
    const parsed = parser.parseSnoozePhrase(phrase, openedAt, intl.locale, DEFAULT_PHRASE_MINUTES);
    if (parsed.kind !== "time") return null;
    const at = parser.snoozeDraftInstant(parsed.draft);
    if (at <= openedAt || at > latestSnoozeInstant(openedAt)) return null;
    const until = at.toISOString();
    return snoozeCommand(
      `${UNTIL_PREFIX}${until}`,
      intl.formatMessage(
        { id: "shared.snoozeMenu.snoozeUntil", defaultMessage: "Snooze until {time}" },
        { time: formatChatSnoozeTime(until, openedAt, intl.locale) },
      ),
      0,
      { detail: describeSnoozeDistance(at, openedAt) },
    );
  };
}
