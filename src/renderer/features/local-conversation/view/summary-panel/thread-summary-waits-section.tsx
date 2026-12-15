import { useState } from "react";
import { WaitsForIcon } from "@/components/shared/icons";
import { chatWaitPhrase, chatWaitStopLabel, chatWaitWakesBy } from "@/lib/chat-wait";
import { toastFailure } from "@/lib/failure-toast";
import { useIntl } from "@/lib/i18n";
import type { SessionWaitsOwner } from "@/lib/use-session-waits";
import { useRoutedWebLink } from "@/lib/web-link-navigation";
import type { ChatWaitEntry } from "../../../../../shared/chat-wait";
import { CodexShimmerText } from "../shared/codex-shimmer-text";
import { ThreadSummaryPanelRow, ThreadSummaryPanelStopButton } from "./thread-summary-panel-row";
import {
  ThreadSummaryPanelCountBadge,
  ThreadSummaryPanelSection,
} from "./thread-summary-panel-section";

const SECONDARY_CLASS_NAME = "truncate text-token-text-tertiary";

function WaitRow({
  wait,
  stopping,
  onStop,
}: {
  wait: ChatWaitEntry;
  stopping: boolean;
  onStop: (() => void) | undefined;
}) {
  const intl = useIntl();
  const routeLink = useRoutedWebLink();
  const phrase = chatWaitPhrase(wait);
  // A Wait that ended stays until its chat accepts the wake, which a pause on the work holds.
  const ended = wait.state !== "waiting";
  // How the Wait stands, and whether that is still under way.
  const status: { readonly text: string | null; readonly pending: boolean } = stopping
    ? {
        text: intl.formatMessage({
          id: "conversation.threadSummaryWaitsSection.stopping",
          defaultMessage: "Stopping…",
        }),
        pending: true,
      }
    : !ended
      ? { text: chatWaitWakesBy(wait.summary, wait), pending: false }
      : wait.held
        ? {
            text: intl.formatMessage({
              id: "conversation.threadSummaryWaitsSection.wakesOnResume",
              defaultMessage: "Wakes the chat once work resumes",
            }),
            pending: false,
          }
        : {
            text: intl.formatMessage({
              id: "conversation.threadSummaryWaitsSection.waking",
              defaultMessage: "Waking the chat…",
            }),
            pending: true,
          };
  return (
    <ThreadSummaryPanelRow
      label={
        <span className="flex min-w-0 flex-col">
          <span className="truncate">{phrase}</span>
          {status.text === null ? null : status.pending ? (
            <CodexShimmerText variant="classic" className={SECONDARY_CLASS_NAME}>
              {status.text}
            </CodexShimmerText>
          ) : (
            <span className={SECONDARY_CLASS_NAME}>{status.text}</span>
          )}
        </span>
      }
      labelClassName="min-w-0 flex-1"
      title={[phrase, status.text, wait.pullRequestUrl].filter(Boolean).join("\n")}
      icon={<WaitsForIcon className="icon-xs" />}
      {...(wait.pullRequestUrl
        ? routeLink({ url: wait.pullRequestUrl, initiator: "chat_summary_wait" })
        : {})}
      actions={
        ended || stopping || !onStop ? undefined : (
          <ThreadSummaryPanelStopButton
            tooltip={intl.formatMessage({
              id: "conversation.threadSummaryWaitsSection.stopWaiting",
              defaultMessage: "Stop waiting",
            })}
            label={chatWaitStopLabel(wait)}
            onClick={onStop}
          />
        )
      }
    />
  );
}

/**
 * What Nodex watches to wake this chat: how each condition stood when Nodex last looked and when
 * it wakes the chat anyway, with the pull request it watches. A person who may manage the chat can
 * stop waiting, which ends the Wait without waking the chat.
 */
export function ThreadSummaryWaitsSection({ waits }: { waits: SessionWaitsOwner }) {
  const intl = useIntl();
  // Stop shows at once; the row leaves when the chat's Waits are read again.
  const [stopping, setStopping] = useState<ReadonlySet<string>>(() => new Set());
  const stop = (waitId: string) => {
    setStopping((current) => new Set([...current, waitId]));
    void waits
      .stop(waitId)
      .catch((cause: unknown) => {
        toastFailure(
          intl.formatMessage({
            id: "conversation.threadSummaryWaitsSection.stopError",
            defaultMessage: "Couldn’t stop waiting",
          }),
          cause,
        );
      })
      .finally(() => setStopping((current) => new Set([...current].filter((id) => id !== waitId))));
  };
  return (
    <ThreadSummaryPanelSection
      sectionKey="waits"
      title={intl.formatMessage({
        id: "conversation.threadSummaryWaitsSection.waiting",
        defaultMessage: "Waiting",
      })}
      titleSuffix={<ThreadSummaryPanelCountBadge count={waits.live.length} />}
    >
      {waits.live.map((wait) => (
        <WaitRow
          key={wait.waitId}
          wait={wait}
          stopping={stopping.has(wait.waitId)}
          onStop={waits.canStop ? () => stop(wait.waitId) : undefined}
        />
      ))}
    </ThreadSummaryPanelSection>
  );
}
