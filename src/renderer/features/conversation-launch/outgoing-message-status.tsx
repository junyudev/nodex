import { useCallback, useSyncExternalStore } from "react";
import { toastFailure } from "@/lib/failure-toast";
import { useIntl } from "@/lib/i18n";
import { useTimeReached } from "@/lib/use-elapsed";
import { cn } from "@/lib/utils";
import { outgoingMessageOwner, type OutgoingMessage } from "./outgoing-message-owner";

/** A normal send is over well before this; only a slow one says that it is still on its way. */
const SENDING_NOTICE_DELAY_MS = 2_000;

/** The message once its sending has taken noticeably long; null before, after and without one. */
export function useSlowOutgoingMessage(
  messageId: string | null | undefined,
): OutgoingMessage | null {
  const read = useCallback(
    () =>
      (messageId &&
        outgoingMessageOwner
          .getSnapshot()
          .submissions.find((row) => row.clientUserMessageId === messageId)) ||
      null,
    [messageId],
  );
  const message = useSyncExternalStore(outgoingMessageOwner.subscribe, read);
  const sending = message?.withdrawal && message.failure === null ? message : null;
  const slow = useTimeReached(sending ? sending.acceptedAt + SENDING_NOTICE_DELAY_MS : null);
  return slow ? sending : null;
}

/** Says that a message is still being sent and lets the person take it back. */
export function OutgoingMessageStatus({
  message,
  className,
}: {
  message: OutgoingMessage;
  className?: string;
}) {
  const intl = useIntl();
  const withdrawing = message.withdrawal === "requested";
  return (
    <span className={cn("flex items-center gap-1.5 text-xs text-token-text-tertiary", className)}>
      <span role="status">
        {withdrawing
          ? intl.formatMessage({
              id: "conversation.outgoingMessageStatus.cancelling",
              defaultMessage: "Cancelling…",
            })
          : intl.formatMessage({
              id: "conversation.outgoingMessageStatus.sending",
              defaultMessage: "Sending…",
            })}
      </span>
      {withdrawing ? null : (
        <button
          type="button"
          className="cursor-interaction rounded-sm text-token-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          aria-label={intl.formatMessage({
            id: "conversation.outgoingMessageStatus.cancelLabel",
            defaultMessage: "Cancel sending",
          })}
          onClick={() => {
            outgoingMessageOwner.withdraw(message.clientUserMessageId).catch((error: unknown) =>
              toastFailure(
                intl.formatMessage({
                  id: "conversation.outgoingMessageStatus.cancelFailed",
                  defaultMessage: "Could not cancel this message",
                }),
                error,
                { id: "outgoing-message-cancel-failed" },
              ),
            );
          }}
        >
          {intl.formatMessage({
            id: "conversation.outgoingMessageStatus.cancel",
            defaultMessage: "Cancel",
          })}
        </button>
      )}
    </span>
  );
}
