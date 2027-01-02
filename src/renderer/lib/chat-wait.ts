import { defineMessage, messageTable, type IntlShape, type MessageDescriptor } from "@/lib/i18n";
import { isWaitMomentLabel, type ChatWait } from "../../shared/chat-wait";

type WaitWording = Pick<ChatWait, "label" | "condition">;

const PHRASE = messageTable({
  checks: defineMessage({ id: "lib.chatWait.checks", defaultMessage: "Waiting for CI on {what}" }),
  review: defineMessage({
    id: "lib.chatWait.review",
    defaultMessage: "Waiting for a review on {what}",
  }),
  merge: defineMessage({ id: "lib.chatWait.merge", defaultMessage: "Waiting for {what} to merge" }),
  for: defineMessage({ id: "lib.chatWait.for", defaultMessage: "Waiting for {what}" }),
  until: defineMessage({ id: "lib.chatWait.until", defaultMessage: "Waiting until {time}" }),
});

const STOP = {
  checks: defineMessage({
    id: "lib.chatWait.stopChecks",
    defaultMessage: "Stop waiting for CI on {what}",
  }),
  review: defineMessage({
    id: "lib.chatWait.stopReview",
    defaultMessage: "Stop waiting for a review on {what}",
  }),
  merge: defineMessage({
    id: "lib.chatWait.stopMerge",
    defaultMessage: "Stop waiting for {what} to merge",
  }),
  for: defineMessage({ id: "lib.chatWait.stopFor", defaultMessage: "Stop waiting for {what}" }),
  until: defineMessage({
    id: "lib.chatWait.stopUntil",
    defaultMessage: "Stop waiting until {time}",
  }),
};

/** A reply waiting out its usage limit, in the words of a time Wait: when it continues. */
export function usageLimitWaitPhrase(until: string, intl: IntlShape): string {
  const at = Date.parse(until);
  return Number.isFinite(at)
    ? intl.formatMessage(
        {
          id: "lib.chatWait.usageLimitUntil",
          defaultMessage: "Waiting for the usage limit · continues {time}",
        },
        { time: formatWaitTime(at, intl) },
      )
    : intl.formatMessage({
        id: "lib.chatWait.usageLimit",
        defaultMessage: "Waiting for the usage limit",
      });
}

/**
 * What a chat waits for, in the words every surface uses: its sidebar row, its Page's Turn and
 * Aerial view. A time Wait's label is its moment, shown in the reader's own clock.
 */
export function chatWaitPhrase(wait: WaitWording, intl: IntlShape): string {
  return wordWait(wait, PHRASE, intl);
}

/** What a chat waits for that is not a Wait, such as a command it left running. */
export function waitingForPhrase(what: string, intl: IntlShape): string {
  return intl.formatMessage(PHRASE.for, { what });
}

/** The name of the action that stops a Wait, such as "Stop waiting for CI on PR #374". */
export function chatWaitStopLabel(wait: WaitWording, intl: IntlShape): string {
  return wordWait(wait, STOP, intl);
}

/**
 * Adds when Nodex wakes the chat whatever the condition does, such as "8 of 11 checks finished ·
 * wakes by 15:05". A time Wait's moment is its deadline, which its phrase already names.
 */
export function chatWaitWakesBy(
  lead: string | null,
  wait: Pick<ChatWait, "condition" | "deadlineAtMs">,
  intl: IntlShape,
): string | null {
  if (wait.condition === "time") return lead;
  const time = formatWaitTime(wait.deadlineAtMs, intl);
  return lead
    ? intl.formatMessage(
        { id: "lib.chatWait.leadWakesBy", defaultMessage: "{lead} · wakes by {time}" },
        { lead, time },
      )
    : intl.formatMessage(
        { id: "lib.chatWait.wakesBy", defaultMessage: "Wakes by {time}" },
        { time },
      );
}

function wordWait(
  wait: WaitWording,
  messages: Readonly<Record<keyof typeof PHRASE, MessageDescriptor>>,
  intl: IntlShape,
): string {
  if (wait.condition === "time" && isWaitMomentLabel(wait.label))
    return intl.formatMessage(messages.until, {
      time: formatWaitTime(Date.parse(wait.label), intl),
    });
  // A time Wait labelled in words rather than a moment reads as what it waited for.
  return intl.formatMessage(wait.condition === "time" ? messages.for : messages[wait.condition], {
    what: wait.label,
  });
}

/** Today's times read as a time; later ones carry their day. */
export function formatWaitTime(at: number, intl: IntlShape): string {
  const sameDay = new Date(at).toDateString() === new Date().toDateString();
  return sameDay
    ? intl.formatTime(at, { hour: "numeric", minute: "2-digit" })
    : intl.formatDate(at, {
        weekday: "short",
        hour: "numeric",
        minute: "2-digit",
      });
}
