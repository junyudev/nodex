import { useState, type ReactNode } from "react";
import { SnoozeIcon } from "@/components/shared/icons";
import {
  describeSnoozeReturn,
  formatSnoozeElapsed,
  formatSnoozeRemaining,
} from "@/lib/chat-snooze";
import { useIntl } from "@/lib/i18n";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import { useMinuteNow } from "@/lib/use-minute-now";
import type { ThreadStageActions } from "../../thread-stage-types";
import { NodexTooltip } from "./local-conversation-thread-composer-deps";

/** A chat its reader set aside: snoozed until a time or until woken, or settled. */
export type ChatRest =
  | { readonly kind: "snoozed"; readonly until: string | null }
  | { readonly kind: "settled"; readonly at: number };

/** Why the open chat is away from its reader's list, when they can bring it back from here. */
export function readChatRest(
  model: {
    readonly snooze?: { readonly until: string | null } | null;
    readonly settledAt?: number | null;
  },
  actions: Pick<ThreadStageActions, "onSetThreadSnooze" | "onReopenThread">,
): ChatRest | null {
  if (model.snooze)
    return actions.onSetThreadSnooze ? { kind: "snoozed", until: model.snooze.until } : null;
  return model.settledAt != null && actions.onReopenThread
    ? { kind: "settled", at: model.settledAt }
    : null;
}

/**
 * Where the reader would reply to a chat they set aside, one quiet sentence says so and brings it
 * back. It has no surface, as a tip has none: nothing holds the composer, and sending a message
 * brings the chat back too, so the line goes with it.
 */
export function ComposerRestLine({
  rest,
  actions,
}: {
  readonly rest: ChatRest;
  readonly actions: Pick<ThreadStageActions, "onSetThreadSnooze" | "onReopenThread">;
}) {
  const intl = useIntl();
  const now = new Date(useMinuteNow());
  const [pending, setPending] = useState(false);
  // The owners of both actions report their own failures.
  const bringBack = () => {
    setPending(true);
    void runWithCleanup(
      async () =>
        void (await (rest.kind === "snoozed"
          ? actions.onSetThreadSnooze?.(null)
          : actions.onReopenThread?.())),
      { onError: () => {}, cleanup: () => setPending(false) },
    );
  };
  return (
    <div
      role="status"
      data-composer-rest={rest.kind}
      className="flex w-full animate-in justify-center pb-1.5 duration-150 fade-in-0 motion-reduce:animate-none"
    >
      {/* The page's own color behind the words keeps them clear of what scrolls beneath. */}
      <div className="flex max-w-full items-center gap-1.5 rounded-2xl bg-token-main-surface-primary px-3 py-1 text-size-chat-sm leading-5 text-token-text-secondary select-none">
        <RestReading rest={rest} now={now} />
        <span aria-hidden="true">·</span>
        <button
          type="button"
          disabled={pending}
          aria-busy={pending || undefined}
          className="shrink-0 cursor-interaction rounded-sm underline decoration-dotted underline-offset-4 hover:text-token-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-token-focus-border disabled:cursor-default disabled:opacity-60"
          onClick={bringBack}
        >
          {rest.kind === "snoozed"
            ? intl.formatMessage({
                id: "conversation.composerRestLine.wake",
                defaultMessage: "Wake now",
              })
            : intl.formatMessage({
                id: "conversation.composerRestLine.reopen",
                defaultMessage: "Reopen",
              })}
        </button>
      </div>
    </div>
  );
}

function RestReading({ rest, now }: { readonly rest: ChatRest; readonly now: Date }): ReactNode {
  const intl = useIntl();
  if (rest.kind === "settled") {
    const amount = formatSnoozeElapsed(rest.at, now);
    return (
      <span className="min-w-0 truncate">
        {amount === null
          ? intl.formatMessage({
              id: "conversation.composerRestLine.justSettled",
              defaultMessage: "Settled just now",
            })
          : intl.formatMessage(
              {
                id: "conversation.composerRestLine.settled",
                defaultMessage: "Settled {amount} ago",
              },
              { amount },
            )}
      </span>
    );
  }
  const reading = (
    <span className="flex min-w-0 items-center gap-1.5">
      <SnoozeIcon className="icon-xs" />
      <span className="min-w-0 truncate">
        {rest.until === null
          ? intl.formatMessage({
              id: "conversation.composerRestLine.snoozed",
              defaultMessage: "Snoozed",
            })
          : intl.formatMessage(
              {
                id: "conversation.composerRestLine.snoozedFor",
                defaultMessage: "Snoozed, {amount} left",
              },
              { amount: formatSnoozeRemaining(rest.until, now) },
            )}
      </span>
    </span>
  );
  return rest.until === null ? (
    reading
  ) : (
    <NodexTooltip tooltipContent={describeSnoozeReturn(rest.until, now)}>{reading}</NodexTooltip>
  );
}
