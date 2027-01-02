import { useState } from "react";
import { Close16Icon, RetryIcon, WaitsForIcon } from "@/components/shared/icons";
import { chatWaitPhrase, chatWaitStopLabel, chatWaitWakesBy } from "@/lib/chat-wait";
import { toastFailure } from "@/lib/failure-toast";
import { useIntl } from "@/lib/i18n";
import type { SessionWaitsOwner } from "@/lib/use-session-waits";
import { useRoutedWebLink } from "@/lib/web-link-navigation";
import type { ChatWaitEntry } from "../../../../../shared/chat-wait";
import { CodexShimmerText } from "../shared/codex-shimmer-text";
import {
  ThreadSummaryPanelIconButton,
  ThreadSummaryPanelRow,
  ThreadSummaryPanelStopButton,
} from "./thread-summary-panel-row";
import {
  ThreadSummaryPanelCountBadge,
  ThreadSummaryPanelSection,
} from "./thread-summary-panel-section";

const SECONDARY_CLASS_NAME = "truncate text-token-text-tertiary";
const FAILED_CLASS_NAME = "truncate text-danger";

/** What a person is doing to a Wait while Core takes it. */
type Resolving = "stop" | "wake_again";

function WaitRow({
  wait,
  stranded,
  resolving,
  onResolve,
}: {
  wait: ChatWaitEntry;
  /** Its wake could not reach the chat. */
  stranded: boolean;
  resolving: Resolving | undefined;
  onResolve: ((action: Resolving) => void) | undefined;
}) {
  const intl = useIntl();
  const routeLink = useRoutedWebLink();
  const phrase = chatWaitPhrase(wait, intl);
  // A Wait that ended stays until its chat accepts the wake, which a pause on the work holds.
  const ended = wait.state !== "waiting";
  // How the Wait stands, and whether that is still under way.
  const status: {
    readonly text: string | null;
    readonly pending: boolean;
    readonly failed?: boolean;
  } = resolving
    ? {
        text:
          resolving === "stop"
            ? intl.formatMessage({
                id: "conversation.threadSummaryWaitsSection.stopping",
                defaultMessage: "Stopping…",
              })
            : intl.formatMessage({
                id: "conversation.threadSummaryWaitsSection.waking",
                defaultMessage: "Waking the chat…",
              }),
        pending: true,
      }
    : stranded
      ? {
          text: intl.formatMessage({
            id: "conversation.threadSummaryWaitsSection.couldNotWake",
            defaultMessage: "Couldn’t wake the chat",
          }),
          pending: false,
          failed: true,
        }
      : !ended
        ? { text: chatWaitWakesBy(wait.summary, wait, intl), pending: false }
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
            <span className={status.failed ? FAILED_CLASS_NAME : SECONDARY_CLASS_NAME}>
              {status.text}
            </span>
          )}
        </span>
      }
      labelClassName="min-w-0 flex-1"
      title={[phrase, status.text, stranded ? wait.wakeError : null, wait.pullRequestUrl]
        .filter(Boolean)
        .join("\n")}
      icon={<WaitsForIcon className="icon-xs" />}
      {...(wait.pullRequestUrl
        ? routeLink({ url: wait.pullRequestUrl, initiator: "chat_summary_wait" })
        : {})}
      actions={
        resolving || !onResolve ? undefined : stranded ? (
          <>
            <ThreadSummaryPanelIconButton
              tooltip={intl.formatMessage({
                id: "conversation.threadSummaryWaitsSection.wakeAgain",
                defaultMessage: "Wake again",
              })}
              label={intl.formatMessage({
                id: "conversation.threadSummaryWaitsSection.wakeAgainLabel",
                defaultMessage: "Wake the chat again with what Nodex saw",
              })}
              onClick={() => onResolve("wake_again")}
            >
              <RetryIcon className="icon-xs" />
            </ThreadSummaryPanelIconButton>
            <ThreadSummaryPanelIconButton
              tooltip={intl.formatMessage({
                id: "conversation.threadSummaryWaitsSection.dismiss",
                defaultMessage: "Dismiss",
              })}
              label={intl.formatMessage({
                id: "conversation.threadSummaryWaitsSection.dismissLabel",
                defaultMessage: "Dismiss without waking the chat",
              })}
              onClick={() => onResolve("stop")}
            >
              <Close16Icon className="icon-xs" />
            </ThreadSummaryPanelIconButton>
          </>
        ) : ended ? undefined : (
          <ThreadSummaryPanelStopButton
            tooltip={intl.formatMessage({
              id: "conversation.threadSummaryWaitsSection.stopWaiting",
              defaultMessage: "Stop waiting",
            })}
            label={chatWaitStopLabel(wait, intl)}
            onClick={() => onResolve("stop")}
          />
        )
      }
    />
  );
}

/**
 * What Nodex watches to wake this chat: how each condition stood when Nodex last looked and when
 * it wakes the chat anyway, with the pull request it watches. A person who may manage the chat can
 * stop waiting, which ends the Wait without waking the chat. A Wait whose wake could not reach the
 * chat stays here until the chat runs again, so a person can wake the chat with it once more or
 * dismiss it.
 */
export function ThreadSummaryWaitsSection({ waits }: { waits: SessionWaitsOwner }) {
  const intl = useIntl();
  // A person's choice shows at once; the row changes when the chat's Waits are read again.
  const [resolving, setResolving] = useState<ReadonlyMap<string, Resolving>>(() => new Map());
  const resolve = (waitId: string, action: Resolving) => {
    setResolving((current) => new Map(current).set(waitId, action));
    void (action === "stop" ? waits.stop(waitId) : waits.wakeAgain(waitId))
      .catch((cause: unknown) => {
        toastFailure(
          action === "stop"
            ? intl.formatMessage({
                id: "conversation.threadSummaryWaitsSection.stopError",
                defaultMessage: "Couldn’t stop waiting",
              })
            : intl.formatMessage({
                id: "conversation.threadSummaryWaitsSection.wakeAgainError",
                defaultMessage: "Couldn’t wake the chat again",
              }),
          cause,
        );
      })
      .finally(() =>
        setResolving((current) => {
          const next = new Map(current);
          next.delete(waitId);
          return next;
        }),
      );
  };
  const row = (wait: ChatWaitEntry, stranded: boolean) => (
    <WaitRow
      key={wait.waitId}
      wait={wait}
      stranded={stranded}
      resolving={resolving.get(wait.waitId)}
      onResolve={waits.canManage ? (action) => resolve(wait.waitId, action) : undefined}
    />
  );
  return (
    <ThreadSummaryPanelSection
      sectionKey="waits"
      title={intl.formatMessage({
        id: "conversation.threadSummaryWaitsSection.waiting",
        defaultMessage: "Waiting",
      })}
      titleSuffix={
        <ThreadSummaryPanelCountBadge count={waits.live.length + waits.stranded.length} />
      }
    >
      {waits.stranded.map((wait) => row(wait, true))}
      {waits.live.map((wait) => row(wait, false))}
    </ThreadSummaryPanelSection>
  );
}
