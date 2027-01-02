import { useRoutedWebLink } from "@/lib/web-link-navigation";
import { FormattedMessage, useIntl, defineMessage } from "@/lib/i18n";
import { useState, type ReactNode } from "react";
import { useSpaceHostAvailable } from "@/lib/space-host-runtime";
import { SPACE_ACTION_REASON_MESSAGES } from "../../../shared/space-connection";
import {
  isSettleableTurnReason,
  type InboxItem,
  type InboxTurnAdvice,
  type InboxTurnDecision,
} from "../../../shared/inbox";
import { PageTurnChip } from "@/components/workbench/page-turn-chip";
import {
  ChatIcon,
  CheckmarkIcon,
  SnoozeIcon,
  CompactChevronDownIcon,
  NewChatIcon,
  OpenExternalIcon,
  RefreshIcon,
} from "@/components/shared/icons";
import { Reply, SendIcon } from "@/components/shared/icons/generic-icons";
import { InboxIconAction, InboxIconActions } from "./inbox-icon-action";
import { SnoozeMenu } from "@/components/shared/snooze-menu";
import { useAdviceArriving } from "./use-advice-arriving";
import { useInboxClock } from "./use-inbox-clock";
import { FileReadBoundary } from "@/components/board/editor/file-runtime";
import { BriefText } from "@/components/message/brief-text";
import { MessageText } from "@/components/message/message-document";
import { FileReferenceIntentProvider } from "@/lib/file-reference-intent";
import { useLibraryFileReadAuthority } from "@/lib/use-library-navigation";
import { NodexButton } from "@/components/ui/button";
import { NodexCheckbox } from "@/components/ui/settings";
import { NodexDropdownItem, NodexDropdownMenu } from "@/components/ui/dropdown";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import { readMarkdown } from "../../../shared/nodex-markdown";
import { errorMessage } from "@/lib/error-message";
import { cn } from "@/lib/utils";
import { snoozeEndsAt } from "../../../shared/chat-snooze";
import { describeBackFromSnooze, formatInboxSnoozeTime } from "./inbox-snooze";
import { inboxCurrentTurnAdvice, inboxTurnDecisionOf } from "./inbox-tidy";
import { AdviceSpinner, Decision, Notice, Settle, SolidIconAction } from "./inbox-row-parts";

/** An Inbox turn is always the reader's own. */
const READER = defineMessage({ id: "inbox.inboxTurnRow.readerName", defaultMessage: "You" });

const sameLabel = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The row explains Core's current episode and submits its exact action fence. Nodex's advice, when
 * the reader asked for it, sits beneath what the Turn says, as a message's suggestion does, and its
 * move becomes the decision at the end of the row.
 */
export function InboxTurnRow({
  item,
  project = null,
  selected = false,
  highlighted = false,
  selectionActive = false,
  embedded = false,
  suggestionsOffered = false,
  onToggleSelected,
  onOpenPage,
  onOpenChat,
  onReply,
  onDecide,
  onSuggest,
  onStopSuggestion,
}: {
  readonly item: InboxItem;
  /** Names the work's Project, where rows from every Project share the stream. */
  readonly project?: ReactNode;
  readonly selected?: boolean;
  /** Lit while the reader points at the kind of move this row's advice is, in Nodex's line. */
  readonly highlighted?: boolean;
  /** While any row is selected, every row shows its checkbox. */
  readonly selectionActive?: boolean;
  /** Inside a chat's results, whose card already names the work, frames it and opens the chat. */
  readonly embedded?: boolean;
  /** Whether Nodex can be asked for advice here. */
  readonly suggestionsOffered?: boolean;
  readonly onToggleSelected?: () => void;
  readonly onOpenPage: () => void;
  readonly onOpenChat: () => void;
  /** Opens the composer to reply, starting from the advised words when there are some. */
  readonly onReply: (draft?: string) => void;
  /** Takes one of the Turn's moves; `adviceId` names the advice it confirms. */
  readonly onDecide: (decision: InboxTurnDecision, adviceId: string | null) => Promise<unknown>;
  readonly onSuggest?: () => void;
  readonly onStopSuggestion?: () => void;
}) {
  const intl = useIntl();
  const routeLink = useRoutedWebLink();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hostAvailable = useSpaceHostAvailable();
  const nowMs = useInboxClock();
  const backFromSnooze = describeBackFromSnooze(item.snooze, new Date(nowMs), intl.locale);
  const advising = item.suggestionState === "pending" || item.suggestionState === "waiting";
  const advice = advising ? null : inboxCurrentTurnAdvice(item);
  const adviceId = advice?.advice_id ?? null;
  const arriving = useAdviceArriving(adviceId);
  const data = item.turn;
  if (!data) return null;
  const reason = data.turn.reason;
  const act = (action: () => Promise<unknown>) => {
    setPending(true);
    setError(null);
    void runWithCleanup(action, {
      onError: (cause) => {
        setError(
          errorMessage(
            cause,
            intl.formatMessage({
              id: "inbox.inboxTurnRow.couldnTCompleteThisAction",
              defaultMessage: "Couldn’t complete this action",
            }),
          ),
        );
      },
      cleanup: () => setPending(false),
    });
  };
  const replyable =
    reason === "question" ||
    reason === "review" ||
    reason === "reply" ||
    reason === "blocked" ||
    reason === "failed" ||
    reason === "stalled";
  const unavailable = replyable && !data.active_chat;

  const adviceFailed = !advising && item.suggestionState === "failed";
  const decision = advice ? inboxTurnDecisionOf(advice) : null;
  const advisedReply = decision?.type === "reply" ? decision.body : null;
  // A question's advised answer is one of its options: that option becomes the decision.
  const advisedOption =
    reason === "question" && advisedReply !== null
      ? (data.options.find((option) => sameLabel(option, advisedReply)) ?? null)
      : null;
  const decide = (move: InboxTurnDecision, confirms: boolean) =>
    act(() => onDecide(move, confirms ? adviceId : null));
  const snoozeTimePassed = decision?.type === "snooze" && snoozeEndsAt(decision) <= nowMs;
  const why = advice ? <AdviceWhy advice={advice} /> : null;

  // With a decision of its own, the row keeps one solid step: everything else steps back.
  const hasDecision = decision !== null;
  const openChatAsIcon = (reason === "question" && data.options.length > 0) || hasDecision;
  // A pending question is the Agent's exact words; everything else is written as Markdown.
  const exactQuestion = reason === "question";
  const problem =
    error ??
    data.delivery_error ??
    (unavailable
      ? intl.formatMessage({
          id: "inbox.inboxTurnRow.noActiveChatCanReceive",
          defaultMessage: "No active chat can receive a reply.",
        })
      : null);

  const strip = advising ? null : adviceFailed ? (
    <Settle id="advice-failed">
      <Notice tone="error">
        <FormattedMessage
          id="inbox.inboxTriage.couldnTSuggest"
          defaultMessage="Couldn’t suggest —"
        />{" "}
        {item.suggestionError}
      </Notice>
    </Settle>
  ) : advice ? (
    <Settle id={advice.advice_id}>
      <div data-testid="inbox-turn-advice" className="flex min-w-0 flex-col gap-1.5">
        {advisedReply !== null && advisedOption === null ? (
          // The reply it will send, read like the Turn above it.
          <div className="min-w-0 text-token-foreground">
            <MessageText text={advisedReply} brief />
          </div>
        ) : (
          <p
            className={cn(
              "min-w-0 text-sm leading-snug",
              decision ? "text-token-foreground" : "text-token-description-foreground",
            )}
          >
            {advice.summary}
          </p>
        )}
      </div>
    </Settle>
  ) : null;

  // Only a chat can wait without a return time.
  const snoozeUntilWoken = data.active_chat
    ? () => decide({ type: "snooze", until: null }, false)
    : undefined;
  const snoozeIcon =
    decision?.type === "snooze" ? null : (
      <SnoozeMenu
        onChoose={(until) => decide({ type: "snooze", until }, false)}
        onUntilWoken={snoozeUntilWoken}
      />
    );
  // A chat that only stopped asks nothing of its own: settling it sets the Turn aside with it
  // until the chat asks again, as the chat's own Settle does.
  const settleable = isSettleableTurnReason(reason) && Boolean(data.active_chat);
  const settleChat = intl.formatMessage({
    id: "inbox.inboxTurnRow.settleChat",
    defaultMessage: "Settle chat",
  });
  const settleIcon =
    settleable && decision?.type !== "settle" ? (
      <InboxIconAction
        label={settleChat}
        icon={CheckmarkIcon}
        disabled={pending}
        onClick={() => decide({ type: "settle" }, false)}
      />
    ) : null;
  const suggestIcon =
    !suggestionsOffered || adviceFailed ? null : advising ? (
      onStopSuggestion ? (
        <AdviceSpinner onStop={onStopSuggestion} />
      ) : null
    ) : onSuggest ? (
      <InboxIconAction
        label={
          advice
            ? intl.formatMessage({
                id: "inbox.inboxTriage.suggestAgain",
                defaultMessage: "Suggest again",
              })
            : intl.formatMessage({ id: "inbox.inboxTriage.suggest", defaultMessage: "Suggest" })
        }
        icon={RefreshIcon}
        onClick={onSuggest}
      />
    ) : null;

  const optionButton = (label: string, advised: boolean) => (
    <NodexButton
      key={label}
      size="xs"
      variant={advised ? "primary" : "outline"}
      disabled={pending}
      aria-disabled={(advised && arriving) || undefined}
      onClick={
        advised && arriving ? undefined : () => decide({ type: "reply", body: label }, advised)
      }
    >
      {label}
    </NodexButton>
  );
  const otherOptions = data.options.filter((option) => option !== advisedOption);

  const content = (
    <>
      <div
        className={cn(
          "flex flex-col gap-1 px-3",
          embedded ? "pb-1" : "border-b border-token-border py-2",
        )}
      >
        {/* A narrow card moves its state below the title rather than cutting the title short. */}
        {embedded ? null : (
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5">
            <button
              type="button"
              className="cursor-interaction min-w-0 flex-[1_1_10rem] truncate text-left text-sm font-medium decoration-token-description-foreground underline-offset-2 hover:underline"
              onClick={onOpenPage}
            >
              {item.title}
            </button>
            <PageTurnChip
              turn={data.turn}
              holder={{ you: true, name: intl.formatMessage(READER) }}
            />
          </div>
        )}
        <div className="min-w-0 text-sm">
          <TurnBody body={item.body} markdown={!exactQuestion} />
        </div>
      </div>
      {strip ? (
        <div
          className={cn(
            "px-3 py-2.5",
            embedded ? "border-t border-token-border/60" : "border-b border-token-border",
          )}
        >
          {strip}
        </div>
      ) : null}
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2">
        {problem ? (
          <p role="status" className="min-w-0 flex-[1_1_12rem] text-xs text-danger">
            {problem}
          </p>
        ) : null}
        <div className="ml-auto flex min-h-6 flex-wrap items-center justify-end gap-1.5">
          <InboxIconActions>
            {suggestIcon}
            {snoozeIcon}
            {settleIcon}
            {reason === "review" && data.pull_request_url ? (
              <InboxIconAction
                label={intl.formatMessage({
                  id: "inbox.inboxTurnRow.openPR",
                  defaultMessage: "Open PR",
                })}
                icon={OpenExternalIcon}
                {...routeLink({
                  url: data.pull_request_url,
                  initiator: "inbox_review_pull_request",
                })}
              />
            ) : null}
            {openChatAsIcon && !embedded ? (
              <InboxIconAction
                label={intl.formatMessage({
                  id: "inbox.inboxTurnRow.openChat",
                  defaultMessage: "Open chat",
                })}
                icon={ChatIcon}
                onClick={onOpenChat}
              />
            ) : null}
          </InboxIconActions>
          {replyable && data.active_chat ? (
            <NodexButton
              size="xs"
              variant="outline"
              className="gap-1.5"
              onClick={() =>
                onReply(advisedOption === null ? (advisedReply ?? undefined) : undefined)
              }
            >
              <Reply className="icon-xs shrink-0" />
              <FormattedMessage id="inbox.inboxTurnRow.reply" defaultMessage="Reply" />
            </NodexButton>
          ) : null}
          {/* A chat that finished without reporting can still be the end of the work. */}
          {reason === "reply" && decision?.type !== "accept" ? (
            <NodexButton
              size="xs"
              variant="outline"
              disabled={pending}
              onClick={() => decide({ type: "accept" }, false)}
            >
              <FormattedMessage id="inbox.inboxTurnRow.markDone" defaultMessage="Mark done" />
            </NodexButton>
          ) : null}
          {reason !== "ready_to_start" && !openChatAsIcon && !embedded ? (
            <NodexButton
              size="xs"
              variant={reason === "review" ? "outline" : "primary"}
              className="gap-1.5"
              onClick={onOpenChat}
            >
              {reason === "review" ? <ChatIcon className="icon-xs shrink-0" /> : null}
              <FormattedMessage id="inbox.inboxTurnRow.openChat" defaultMessage="Open chat" />
            </NodexButton>
          ) : null}
          {reason === "question" ? (
            <>
              {otherOptions
                .slice(0, advisedOption ? 3 : 4)
                .map((label) => optionButton(label, false))}
              {otherOptions.length > (advisedOption ? 3 : 4) ? (
                <NodexDropdownMenu
                  align="end"
                  triggerButton={
                    <NodexButton size="xs" variant="ghost" disabled={pending}>
                      <FormattedMessage id="inbox.inboxTurnRow.more" defaultMessage="More…" />
                    </NodexButton>
                  }
                >
                  {otherOptions.slice(advisedOption ? 3 : 4).map((label) => (
                    <NodexDropdownItem
                      key={label}
                      onSelect={() => decide({ type: "reply", body: label }, false)}
                    >
                      {label}
                    </NodexDropdownItem>
                  ))}
                </NodexDropdownMenu>
              ) : null}
            </>
          ) : null}
          {reason === "review" && decision?.type !== "accept" ? (
            <NodexButton
              size="xs"
              variant={hasDecision ? "outline" : "primary"}
              disabled={pending}
              onClick={() => decide({ type: "accept" }, false)}
            >
              <FormattedMessage id="inbox.inboxTurnRow.accept" defaultMessage="Accept" />
            </NodexButton>
          ) : null}
          {reason === "ready_to_start" && (decision?.type !== "start" || !hostAvailable) ? (
            <NodexButton
              size="xs"
              variant={hasDecision ? "outline" : "primary"}
              disabled={pending || !hostAvailable}
              onClick={() => decide({ type: "start" }, false)}
            >
              {hostAvailable
                ? intl.formatMessage({
                    id: "inbox.inboxTurnRow.start",
                    defaultMessage: "Start",
                  })
                : intl.formatMessage(SPACE_ACTION_REASON_MESSAGES.remoteAgent)}
            </NodexButton>
          ) : null}
          {/* The advised move ends the row, where every row keeps its recommended step. */}
          {advisedOption !== null ? optionButton(advisedOption, true) : null}
          {decision?.type === "reply" && advisedOption === null ? (
            <Decision
              label={
                reason === "question"
                  ? intl.formatMessage({
                      id: "inbox.inboxTurnRow.sendAnswer",
                      defaultMessage: "Send answer",
                    })
                  : intl.formatMessage({
                      id: "inbox.inboxTurnRow.sendReply",
                      defaultMessage: "Send reply",
                    })
              }
              target={null}
              icon={SendIcon}
              why={why}
              arriving={arriving}
              disabledReason={
                !data.active_chat
                  ? intl.formatMessage({
                      id: "inbox.inboxTurnRow.noActiveChatCanReceive",
                      defaultMessage: "No active chat can receive a reply.",
                    })
                  : undefined
              }
              onClick={() => decide(decision, true)}
            />
          ) : null}
          {decision?.type === "start" && reason === "ready_to_start" && hostAvailable ? (
            <Decision
              label={intl.formatMessage({
                id: "inbox.inboxTurnRow.start",
                defaultMessage: "Start",
              })}
              target={null}
              icon={NewChatIcon}
              why={why}
              arriving={arriving}
              onClick={() => decide(decision, true)}
            />
          ) : null}
          {decision?.type === "accept" ? (
            <Decision
              label={
                reason === "review"
                  ? intl.formatMessage({
                      id: "inbox.inboxTurnRow.accept",
                      defaultMessage: "Accept",
                    })
                  : intl.formatMessage({
                      id: "inbox.inboxTurnRow.markDone",
                      defaultMessage: "Mark done",
                    })
              }
              target={null}
              icon={CheckmarkIcon}
              why={why}
              arriving={arriving}
              onClick={() => decide(decision, true)}
            />
          ) : null}
          {decision?.type === "settle" && settleable ? (
            <Decision
              label={settleChat}
              target={null}
              icon={CheckmarkIcon}
              why={why}
              arriving={arriving}
              onClick={() => decide(decision, true)}
            />
          ) : null}
          {decision?.type === "snooze" ? (
            <Decision
              label={intl.formatMessage({
                id: "inbox.inboxPresentation.snooze",
                defaultMessage: "Snooze",
              })}
              target={intl.formatMessage(
                { id: "inbox.inboxPresentation.snoozeAt", defaultMessage: "Snooze · {time}" },
                { time: formatInboxSnoozeTime(decision.until, new Date(nowMs)) },
              )}
              icon={SnoozeIcon}
              why={why}
              arriving={arriving}
              disabledReason={
                snoozeTimePassed
                  ? intl.formatMessage({
                      id: "inbox.inboxTriage.thatTimeHasPassedChoose",
                      defaultMessage: "That time has passed. Choose another.",
                    })
                  : undefined
              }
              menu={
                <SnoozeMenu
                  label={intl.formatMessage({
                    id: "inbox.inboxTriage.chooseAnotherTime",
                    defaultMessage: "Choose another time",
                  })}
                  current={snoozeTimePassed ? undefined : decision.until}
                  onChoose={(until) => decide({ type: "snooze", until }, false)}
                  onUntilWoken={snoozeUntilWoken}
                  trigger={
                    <NodexButton
                      size="xs"
                      variant="primary"
                      aria-label={intl.formatMessage({
                        id: "inbox.inboxTriage.chooseAnotherTime",
                        defaultMessage: "Choose another time",
                      })}
                      className="rounded-s-none px-1.5"
                    >
                      <CompactChevronDownIcon className="icon-2xs shrink-0" />
                    </NodexButton>
                  }
                />
              }
              onClick={() => decide(decision, true)}
            />
          ) : null}
          {adviceFailed && onSuggest ? (
            <SolidIconAction
              label={intl.formatMessage({
                id: "inbox.inboxTriage.retry",
                defaultMessage: "Retry",
              })}
              icon={RefreshIcon}
              onClick={onSuggest}
            />
          ) : null}
        </div>
      </div>
    </>
  );
  if (embedded) return <div data-inbox-turn={reason}>{content}</div>;

  return (
    <div className="group/message flex flex-col items-start gap-1">
      {backFromSnooze ? (
        <p
          data-testid="inbox-back-from-snooze"
          className="flex max-w-[80%] items-center gap-1 px-1 text-xs text-token-description-foreground"
        >
          <SnoozeIcon className="icon-2xs shrink-0" />
          <span className="truncate">{backFromSnooze}</span>
        </p>
      ) : null}
      {project ? <div className="flex max-w-[80%] min-w-0 px-1">{project}</div> : null}
      <div className="flex w-full flex-row-reverse items-start justify-end gap-1">
        {onToggleSelected ? (
          <span
            className={cn(
              "mt-1.5 flex size-6 shrink-0 items-center justify-center transition-opacity",
              selected || selectionActive
                ? "opacity-100"
                : "opacity-0 group-hover/message:opacity-100 focus-within:opacity-100",
            )}
          >
            <NodexCheckbox
              ariaLabel={
                selected
                  ? intl.formatMessage({
                      id: "inbox.inboxTurnRow.deselect",
                      defaultMessage: "Deselect",
                    })
                  : intl.formatMessage({
                      id: "inbox.inboxTurnRow.select",
                      defaultMessage: "Select",
                    })
              }
              checked={selected}
              onCheckedChange={onToggleSelected}
            />
          </span>
        ) : null}
        {/* One object, as a message is: what the Turn says on top, what Nodex made of it beneath,
            and joined to both, what to do about it. It keeps to its own words' width, so the reply
            never drifts away from what it answers. */}
        <article
          data-inbox-turn={reason}
          data-inbox-page-id={item.pageId}
          className={cn(
            "flex w-fit max-w-[80%] min-w-[min(18rem,80%)] flex-col overflow-hidden rounded-2xl border border-token-border",
            selected
              ? "outline-2 -outline-offset-1 outline-token-focus-border"
              : highlighted && "outline-2 -outline-offset-1 outline-token-focus-border/40",
          )}
        >
          {content}
        </article>
      </div>
    </div>
  );
}

/** What the advice does and why, a hover away, apart from the Agent that wrote it. */
function AdviceWhy({ advice }: { readonly advice: InboxTurnAdvice }) {
  return (
    <>
      {advice.action?.type === "reply" ? <span>{advice.summary}</span> : null}
      {advice.rationale ? (
        <span className="text-token-description-foreground">{advice.rationale}</span>
      ) : null}
      {advice.produced_by ? (
        <span className="text-token-description-foreground">
          <FormattedMessage id="inbox.inboxTriage.suggestedBy" defaultMessage="Suggested by" />{" "}
          {advice.produced_by}
        </span>
      ) : null}
    </>
  );
}

/**
 * What the Turn says, read as a brief beneath the Page's title: three lines that open in place to
 * the whole text. A pending question is the Agent's exact words; everything else is Markdown, read
 * with the Library's own access to the Files it links.
 */
function TurnBody({ body, markdown }: { readonly body: string; readonly markdown: boolean }) {
  const fileAuthority = useLibraryFileReadAuthority();
  return (
    <FileReferenceIntentProvider sidePanel={false} markdownContext>
      <FileReadBoundary authority={fileAuthority}>
        <BriefText
          blocks={
            markdown
              ? readMarkdown(body)
              : [{ type: "paragraph", content: [{ type: "text", text: body, styles: {} }] }]
          }
          contentKey={body}
          recede
        />
      </FileReadBoundary>
    </FileReferenceIntentProvider>
  );
}
