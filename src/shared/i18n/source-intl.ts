import { createIntl, createIntlCache, IntlErrorCode } from "@formatjs/intl";
import { SOURCE_LOCALE } from "./locales";

/** Formats product copy in English, for a reader whose surface has no display language of its own. */
export const sourceIntl = createIntl(
  {
    locale: SOURCE_LOCALE,
    defaultLocale: SOURCE_LOCALE,
    messages: {},
    onError: (error) => {
      if (error.code !== IntlErrorCode.MISSING_TRANSLATION) console.error(error);
    },
  },
  createIntlCache(),
);
