import type { ComponentType, ReactNode } from "react";
import { CheckmarkIcon, SnoozeIcon } from "@/components/shared/icons";
import {
  describeSnoozeReturn,
  formatSnoozeElapsed,
  formatSnoozeRemaining,
} from "@/lib/chat-snooze";
import { useIntl } from "@/lib/i18n";
import { useMinuteNow } from "@/lib/use-minute-now";
import type { ThreadStageActions } from "../../thread-stage-types";
import { ComposerFloatingLine, ComposerFloatingLineAction } from "./composer-floating-line";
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
 * Where the reader would reply to a chat they set aside, one line says so and brings it back.
 * Sending a message brings the chat back too, so the line goes with it.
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
  return (
    <ComposerFloatingLine data-composer-rest={rest.kind} className="pl-2.5">
      <RestReading rest={rest} now={now} />
      <ComposerFloatingLineAction
        key={rest.kind}
        label={
          rest.kind === "snoozed"
            ? intl.formatMessage({
                id: "conversation.composerRestLine.wake",
                defaultMessage: "Wake now",
              })
            : intl.formatMessage({
                id: "conversation.composerRestLine.reopen",
                defaultMessage: "Reopen",
              })
        }
        run={() =>
          rest.kind === "snoozed" ? actions.onSetThreadSnooze?.(null) : actions.onReopenThread?.()
        }
        // The owners of both actions report their own failures.
        onError={() => {}}
      />
    </ComposerFloatingLine>
  );
}

function RestReading({ rest, now }: { readonly rest: ChatRest; readonly now: Date }): ReactNode {
  const intl = useIntl();
  if (rest.kind === "settled") {
    const amount = formatSnoozeElapsed(rest.at, now);
    return (
      <RestText icon={CheckmarkIcon}>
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
      </RestText>
    );
  }
  if (rest.until === null)
    return (
      <RestText icon={SnoozeIcon}>
        {intl.formatMessage({
          id: "conversation.composerRestLine.snoozed",
          defaultMessage: "Snoozed",
        })}
      </RestText>
    );
  return (
    <NodexTooltip tooltipContent={describeSnoozeReturn(rest.until, now)}>
      <span className="flex min-w-0">
        <RestText icon={SnoozeIcon}>
          {intl.formatMessage(
            {
              id: "conversation.composerRestLine.snoozedFor",
              defaultMessage: "Snoozed, {amount} left",
            },
            { amount: formatSnoozeRemaining(rest.until, now) },
          )}
        </RestText>
      </span>
    </NodexTooltip>
  );
}

function RestText({
  icon: Icon,
  children,
}: {
  readonly icon: ComponentType<{ className?: string }>;
  readonly children: ReactNode;
}) {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <Icon className="icon-xs shrink-0 text-token-description-foreground" />
      <span className="min-w-0 truncate">{children}</span>
    </span>
  );
}
