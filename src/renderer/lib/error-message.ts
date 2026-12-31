import { getIntl } from "./i18n";

/** Use the supplied reason when there is one. Pass "" when a title already explains the failure. */
export function errorMessage(error: unknown, fallback?: string): string {
  const message = error && typeof error === "object" && "message" in error ? error.message : error;
  const reason = typeof message === "string" ? message.trim() : "";
  if (reason) return reason;
  return (
    fallback ??
    getIntl().formatMessage({
      id: "lib.errorMessage.somethingWentWrong",
      defaultMessage: "Something went wrong.",
    })
  );
}
