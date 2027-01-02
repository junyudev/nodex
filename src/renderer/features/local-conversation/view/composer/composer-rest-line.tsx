import type { ComponentType, ReactNode } from "react";
import { CheckmarkIcon, SnoozeIcon } from "@/components/shared/icons";
import {
  describeSnoozeReturn,
  formatSnoozeElapsed,
  formatSnoozeRemaining,
} from "@/lib/chat-snooze";
import { useAgentRuntimeSessionStatus } from "@/lib/agent-runtime-session-activity";
import { chatWaitPhrase, waitingForPhrase } from "@/lib/chat-wait";
import { useIntl } from "@/lib/i18n";
import { useMinuteNow } from "@/lib/use-minute-now";
import { useSessionWaits } from "@/lib/use-session-waits";
import { useOwnBackgroundWork } from "../../agent-runtime-background-tasks";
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
 * Where the reader would reply to a chat they set aside, one line says so, names what still goes on
 * there and brings the chat back. Sending a message brings the chat back too, so the line goes with
 * it.
 */
export function ComposerRestLine({
  rest,
  chat,
  actions,
}: {
  readonly rest: ChatRest;
  readonly chat: {
    readonly sessionId: string | null;
    readonly threadId: string | null;
    readonly running: boolean;
  };
  readonly actions: Pick<ThreadStageActions, "onSetThreadSnooze" | "onReopenThread">;
}) {
  const intl = useIntl();
  const now = new Date(useMinuteNow());
  const work = useRestWork(chat);
  return (
    <ComposerFloatingLine data-composer-rest={rest.kind} className="pl-2.5">
      <RestReading rest={rest} now={now} />
      {work === null ? null : <RestWork settled={rest.kind === "settled"}>{work}</RestWork>}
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
    const amount = formatSnoozeElapsed(rest.at, now, intl);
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
    <NodexTooltip tooltipContent={describeSnoozeReturn(rest.until, now, intl.locale)}>
      <span className="flex min-w-0">
        <RestText icon={SnoozeIcon}>
          {intl.formatMessage(
            {
              id: "conversation.composerRestLine.snoozedFor",
              defaultMessage: "Snoozed, {amount} left",
            },
            { amount: formatSnoozeRemaining(rest.until, now, intl) },
          )}
        </RestText>
      </span>
    </NodexTooltip>
  );
}

/** What goes on by itself in the chat, in words, or null while nothing does. */
function useRestWork({
  sessionId,
  threadId,
  running,
}: {
  readonly sessionId: string | null;
  readonly threadId: string | null;
  readonly running: boolean;
}): string | null {
  const intl = useIntl();
  const wait = useSessionWaits(sessionId).live[0];
  const background = useOwnBackgroundWork(sessionId, threadId);
  const status = useAgentRuntimeSessionStatus(sessionId);
  // A snoozed question is the reader's to answer, and nothing goes on until they do.
  if (status === "waiting") return null;
  if (!running && wait) return chatWaitPhrase(wait, intl);
  if (!running && background !== null) return waitingForPhrase(background, intl);
  return running || status !== null
    ? intl.formatMessage({
        id: "conversation.composerRestLine.working",
        defaultMessage: "Still working",
      })
    : null;
}

function RestWork({ settled, children }: { readonly settled: boolean; readonly children: string }) {
  const intl = useIntl();
  return (
    <>
      <span aria-hidden="true" className="text-token-description-foreground">
        ·
      </span>
      <NodexTooltip
        tooltipContent={
          settled
            ? intl.formatMessage({
                id: "conversation.composerRestLine.staysSettled",
                defaultMessage: "The chat stays settled when this ends, unless it needs you",
              })
            : null
        }
      >
        <span className="min-w-0 truncate text-token-description-foreground">{children}</span>
      </NodexTooltip>
    </>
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
