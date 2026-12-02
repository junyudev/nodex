import {
  createIntl,
  createIntlCache,
  type IntlShape,
  type MessageDescriptor,
} from "@formatjs/intl";
import cardsZhCN from "@nodex/insights-cards/catalogs/zh-CN.json";
import { useSyncExternalStore } from "react";

import zhCN from "./catalogs/zh-CN.json";

export type { IntlShape, MessageDescriptor };

export type InsightsLocale = "en-US" | "zh-CN";

/** Marks a message for extraction; the id and default text stay with the code that shows it. */
export const defineMessage = <Message extends MessageDescriptor>(message: Message) => message;

/** Insights speaks English and Simplified Chinese; any Chinese tag reads as the latter. */
export const resolveLocale = (tag: string | null | undefined): InsightsLocale =>
  tag?.toLowerCase().startsWith("zh") ? "zh-CN" : "en-US";

const cache = createIntlCache();
const catalogs: Readonly<Record<InsightsLocale, Record<string, string>>> = {
  "en-US": {},
  "zh-CN": { ...cardsZhCN, ...zhCN },
};

const make = (locale: InsightsLocale): IntlShape =>
  createIntl(
    {
      locale,
      defaultLocale: "en-US",
      messages: catalogs[locale],
      // English is the source text, so a missing entry is never an error worth reporting.
      onError: () => undefined,
    },
    cache,
  );

let current = make("en-US");
const listeners = new Set<() => void>();

export function setLocale(tag: string | null | undefined) {
  const locale = resolveLocale(tag);
  if (locale === current.locale) return;
  current = make(locale);
  document.documentElement.lang = locale;
  for (const listener of listeners) listener();
}

export const getIntl = () => current;

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useIntl = () => useSyncExternalStore(subscribe, getIntl, getIntl);
