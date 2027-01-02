import { useCallback, useSyncExternalStore } from "react";
import { toastFailure } from "@/lib/failure-toast";
import { useIntl, type IntlShape } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { HeldMessage } from "../../../shared/mods/messages";
import { outgoingMessageOwner, type OutgoingMessage } from "./outgoing-message-owner";

/** The message a Mod held, while the person decides what becomes of it. */
export function useHeldMessage(messageId: string | null | undefined): OutgoingMessage | null {
  const read = useCallback(
    () =>
      (messageId &&
        outgoingMessageOwner
          .getSnapshot()
          .submissions.find((row) => row.clientUserMessageId === messageId && row.failure?.held)) ||
      null,
    [messageId],
  );
  return useSyncExternalStore(outgoingMessageOwner.subscribe, read, read);
}

const holders = ({ heldBy }: HeldMessage, intl: Pick<IntlShape, "formatList">) =>
  intl.formatList(
    heldBy.map(({ name }) => name),
    { type: "conjunction" },
  );

/** Who held a message, and why. The reason names the Mod. */
export function HeldMessageReason({
  held,
  className,
}: {
  readonly held: HeldMessage;
  readonly className?: string;
}) {
  const intl = useIntl();
  return (
    <span role="status" className={cn("min-w-0 break-words", className)}>
      <span className="text-danger">
        {intl.formatMessage({ id: "messageMods.notSent", defaultMessage: "Not sent" })}
      </span>
      {held.message ? (
        <span className="whitespace-pre-line text-token-text-secondary">{` · ${held.message}`}</span>
      ) : null}
    </span>
  );
}

/**
 * What the person can do with a held message: change its words, or leave the Mod out of it. Without
 * a Mod to name, Nodex could not read which ones check the message, and it can be sent again.
 */
export function HeldMessageActions({
  message,
  held,
}: {
  readonly message: OutgoingMessage;
  readonly held: HeldMessage;
}) {
  const intl = useIntl();
  const { clientUserMessageId: messageId } = message;
  const button =
    "cursor-interaction shrink-0 rounded-sm text-token-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";
  return (
    <span className="flex shrink-0 items-center gap-2.5 text-xs">
      <button
        type="button"
        className={button}
        onClick={() => {
          outgoingMessageOwner.withdraw(messageId).catch((error: unknown) =>
            toastFailure(
              intl.formatMessage({
                id: "messageMods.editFailed",
                defaultMessage: "Could not take this message back",
              }),
              error,
              { id: "held-message-edit-failed" },
            ),
          );
        }}
      >
        {intl.formatMessage({ id: "messageMods.edit", defaultMessage: "Edit" })}
      </button>
      <button
        type="button"
        className={button}
        onClick={() => {
          void outgoingMessageOwner.sendWithout(
            messageId,
            held.heldBy.map(({ modId }) => modId),
          );
        }}
      >
        {intl.formatMessage(
          {
            id: "messageMods.sendWithout",
            defaultMessage:
              "{count, plural, =0 {Send again} one {Send without {names}} other {Send without them}}",
          },
          { count: held.heldBy.length, names: holders(held, intl) },
        )}
      </button>
    </span>
  );
}

/** Below a message a Mod held: who held it and why, and what the person can do. */
export function HeldMessageNotice({
  message,
  held,
}: {
  readonly message: OutgoingMessage;
  readonly held: HeldMessage;
}) {
  return (
    <div className="me-1 flex min-w-0 flex-wrap items-baseline justify-end gap-x-2.5 gap-y-0.5 text-end text-xs">
      <HeldMessageReason held={held} />
      <HeldMessageActions message={message} held={held} />
    </div>
  );
}
