import type { UnavailableDeepLink } from "../../shared/nodex-deeplink";
import { toastFailure } from "./failure-toast";
import { getIntl } from "./i18n";

const title = ({ kind }: UnavailableDeepLink): string => {
  const intl = getIntl();
  switch (kind) {
    case "page":
      return intl.formatMessage({
        id: "lib.unavailableLink.page",
        defaultMessage: "Couldn’t open the linked Page",
      });
    case "session":
      return intl.formatMessage({
        id: "lib.unavailableLink.session",
        defaultMessage: "Couldn’t open the linked chat",
      });
    case "view":
      return intl.formatMessage({
        id: "lib.unavailableLink.view",
        defaultMessage: "Couldn’t open the linked View",
      });
  }
};

const reason = (link: UnavailableDeepLink): string => {
  const intl = getIntl();
  switch (link.reason) {
    case "unqualified":
      return intl.formatMessage({
        id: "lib.unavailableLink.unqualified",
        defaultMessage: "The link doesn’t say which Space it belongs to. Copy it again in Nodex.",
      });
    case "unknown-space":
      return intl.formatMessage({
        id: "lib.unavailableLink.unknownSpace",
        defaultMessage: "It belongs to a Space you haven’t joined here.",
      });
    case "missing":
      return intl.formatMessage({
        id: "lib.unavailableLink.missing",
        defaultMessage: "It may have been deleted.",
      });
    case "unreachable":
      return intl.formatMessage({
        id: "lib.unavailableLink.unreachable",
        defaultMessage: "Nodex can’t reach its Space right now. Try again in a moment.",
      });
  }
};

/** Says why a followed link leads nowhere. The same link followed again replaces the toast. */
export const tellUnavailableLink = (link: UnavailableDeepLink): void =>
  toastFailure(title(link), reason(link), { id: "unavailable-link" });
