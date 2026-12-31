import { FormattedMessage, useIntl } from "@/lib/i18n";
import { WebsiteGitHubIcon } from "@/components/shared/icons/website-icons";
import { useRoutedWebLink } from "@/lib/web-link-navigation";
import {
  INBOX_ENTRY_KINDS,
  type InboxEntryKind,
  type InboxItem,
  type InboxPageStatus,
  type InboxPlace,
} from "../../../shared/inbox";
import {
  AutomationMoreIcon,
  AutomationsIcon,
  CheckmarkIcon,
  SnoozeIcon,
  DeleteIcon,
  DispatchIcon,
  ForkIcon,
  ImportantFilledIcon,
  ImportantIcon,
  InboxIcon,
  NoteIcon,
  PageIcon,
  QueuedFollowUpIcon,
  RefreshIcon,
  SendToChatIcon,
  TagsIcon,
  TodoIcon,
} from "@/components/shared/icons";
import {
  NodexDropdownItem,
  NodexDropdownMenu,
  NodexDropdownSelectedIcon,
  NodexDropdownSeparator,
  NodexDropdownSummarySubmenuItem,
} from "@/components/ui/dropdown";
import { NodexButton } from "@/components/ui/button";
import { NodexTooltip } from "@/components/ui/tooltip";
import { NodexCheckbox } from "@/components/ui/settings";
import { PageChatActivityControl } from "@/components/workbench/page-chat-activity-control";
import { StatusIcon } from "@/lib/status-presentation";
import type { PageChatActivitySummary } from "@/lib/types";
import { cn } from "@/lib/utils";
import { INBOX_KIND_ICONS, InboxIconAction } from "./inbox-icon-action";
import { describeBackFromSnooze } from "./inbox-snooze";
import { useInboxClock } from "./use-inbox-clock";
import { InboxArrivalRing, InboxImportantStar } from "./inbox-important";
import { InboxMessageDocument } from "./inbox-message-document";
import { NodexAuthor } from "./inbox-nodex";
import {
  INBOX_KIND_LABELS,
  formatInboxTime,
  inboxBriefHeadline,
  inboxReadsAsBrief,
  inboxEntryKind,
  inboxMenuHolds,
  INBOX_HOLD_LABELS,
  type InboxHold,
  inboxPageStatusMark,
  inboxSourceChatOffers,
  type InboxRowOffers,
  type InboxSourceChatOffer,
} from "./inbox-presentation";

export interface InboxMessageMenuHandlers {
  readonly onDispatch: () => void;
  /** Hands an Agent's message back to the chat that sent it, or to a fork of that chat. */
  readonly onReturnToSource?: (type: InboxSourceChatOffer) => void;
  /** Absent while suggestions are off. */
  readonly onSuggestAgain?: () => void;
  readonly onSetDone: (done: boolean) => void;
  /** Holds the message the way its row does not already offer. */
  readonly onHold: (hold: InboxHold) => void;
  readonly onSetKind: (kind: InboxEntryKind) => void;
  readonly onSetImportant: (important: boolean) => void;
  /** Moves what an Agent noticed into the Inbox, or back to Follow-ups. */
  readonly onPlace: (place: InboxPlace) => void;
  readonly onDelete: () => void;
}

/**
 * The message's less frequent actions: the first icon in its row, ahead of the others. It holds
 * only what the message does not already offer, so no action appears twice. A Nodex post takes no
 * advice: nothing about it is suggested, dispatched or classified, so it has no menu.
 */
export function InboxMessageMenu({
  item,
  handlers,
  rowOffers,
}: {
  readonly item: InboxItem;
  readonly handlers: InboxMessageMenuHandlers;
  readonly rowOffers: InboxRowOffers;
}) {
  const intl = useIntl();
  if (item.source.kind === "nodex") return null;
  const kind = inboxEntryKind(item);
  const sourceChat = item.source.kind === "agent" ? item.source.label : null;
  const suggestAgain =
    item.waiting && !rowOffers.suggest && !item.automationDecision ? handlers.onSuggestAgain : null;
  const holds = inboxMenuHolds(item, rowOffers);
  const canMarkDone = item.waiting && !rowOffers.done;
  const sourceChatOffers =
    sourceChat && handlers.onReturnToSource ? inboxSourceChatOffers(item) : [];
  // Only what an Agent noticed has two places to wait in.
  const otherPlace: InboxPlace | null =
    item.place === "follow_ups" ? "inbox" : item.movedToInbox ? "follow_ups" : null;
  const hasHandlingActions =
    !rowOffers.handleManually ||
    sourceChatOffers.length > 0 ||
    suggestAgain ||
    holds.length > 0 ||
    canMarkDone;
  return (
    <NodexDropdownMenu
      align="end"
      triggerTooltipContent="Message actions"
      triggerButton={
        <NodexButton
          size="icon-xs"
          variant="ghost"
          aria-label={intl.formatMessage({
            id: "inbox.inboxMessage.messageActions",
            defaultMessage: "Message actions",
          })}
          className="text-token-description-foreground hover:text-token-foreground"
        >
          <AutomationMoreIcon className="icon-xs" />
        </NodexButton>
      }
    >
      {rowOffers.handleManually ? null : (
        <NodexDropdownItem
          leftSlot={<DispatchIcon className="icon-xs" />}
          onSelect={handlers.onDispatch}
        >
          <FormattedMessage
            id="inbox.inboxMessage.handleManually"
            defaultMessage="Handle manually"
          />
        </NodexDropdownItem>
      )}
      {sourceChatOffers.map((type) => (
        <NodexDropdownItem
          key={type}
          leftSlot={
            type === "fork_chat" ? (
              <ForkIcon className="icon-xs" />
            ) : (
              <SendToChatIcon className="icon-xs" />
            )
          }
          onSelect={() => handlers.onReturnToSource?.(type)}
        >
          {type === "fork_chat"
            ? intl.formatMessage(
                { id: "inbox.inboxMessage.forkSource", defaultMessage: "Fork “{chat}”" },
                { chat: sourceChat },
              )
            : intl.formatMessage(
                {
                  id: "inbox.inboxMessage.sendBackToSource",
                  defaultMessage: "Send back to “{chat}”",
                },
                { chat: sourceChat },
              )}
        </NodexDropdownItem>
      ))}
      {/* A held Automation decision carries its frozen action, never routing advice. */}
      {suggestAgain ? (
        <NodexDropdownItem leftSlot={<RefreshIcon className="icon-xs" />} onSelect={suggestAgain}>
          <FormattedMessage id="inbox.inboxMessage.suggestAgain" defaultMessage="Suggest again" />
        </NodexDropdownItem>
      ) : null}
      {holds.map((hold) => (
        <NodexDropdownItem
          key={hold}
          leftSlot={
            hold === "notes" ? <NoteIcon className="icon-xs" /> : <TodoIcon className="icon-xs" />
          }
          onSelect={() => handlers.onHold(hold)}
        >
          {intl.formatMessage(INBOX_HOLD_LABELS[hold])}
        </NodexDropdownItem>
      ))}
      {canMarkDone ? (
        <NodexDropdownItem
          leftSlot={<CheckmarkIcon className="icon-xs" />}
          onSelect={() => handlers.onSetDone(true)}
        >
          <FormattedMessage id="inbox.inboxMessage.markDone" defaultMessage="Mark done" />
        </NodexDropdownItem>
      ) : null}
      {hasHandlingActions ? <NodexDropdownSeparator /> : null}
      {item.waiting ? (
        <NodexDropdownItem
          leftSlot={
            item.important ? (
              <ImportantFilledIcon className="icon-xs" />
            ) : (
              <ImportantIcon className="icon-xs" />
            )
          }
          onSelect={() => handlers.onSetImportant(!item.important)}
        >
          {item.important
            ? intl.formatMessage({
                id: "inbox.inboxMessage.unmarkImportant",
                defaultMessage: "Unmark important",
              })
            : intl.formatMessage({
                id: "inbox.inboxMessage.markImportant",
                defaultMessage: "Mark important",
              })}
        </NodexDropdownItem>
      ) : null}
      {otherPlace ? (
        <NodexDropdownItem
          leftSlot={
            otherPlace === "inbox" ? (
              <InboxIcon className="icon-xs" />
            ) : (
              <QueuedFollowUpIcon className="icon-xs" />
            )
          }
          onSelect={() => handlers.onPlace(otherPlace)}
        >
          {otherPlace === "inbox"
            ? intl.formatMessage({
                id: "inbox.inboxMessage.moveToInbox",
                defaultMessage: "Move to Inbox",
              })
            : intl.formatMessage({
                id: "inbox.inboxMessage.returnToFollowUps",
                defaultMessage: "Return to Follow-ups",
              })}
        </NodexDropdownItem>
      ) : null}
      {/* What kind of thought it is only steers suggestions, so it is corrected here, not shown. */}
      <NodexDropdownSummarySubmenuItem
        label={intl.formatMessage({ id: "inbox.inboxMessage.kind", defaultMessage: "Kind" })}
        leftSlot={<TagsIcon className="icon-xs" />}
        value={
          kind
            ? intl.formatMessage(INBOX_KIND_LABELS[kind])
            : intl.formatMessage({ id: "inbox.inboxMessage.noKind", defaultMessage: "None" })
        }
      >
        {INBOX_ENTRY_KINDS.map((option) => {
          const KindIcon = INBOX_KIND_ICONS[option];
          return (
            <NodexDropdownItem
              key={option}
              leftSlot={<KindIcon className="icon-xs" />}
              rightSlot={option === kind ? <NodexDropdownSelectedIcon /> : null}
              onSelect={() => handlers.onSetKind(option)}
            >
              {intl.formatMessage(INBOX_KIND_LABELS[option])}
            </NodexDropdownItem>
          );
        })}
      </NodexDropdownSummarySubmenuItem>
      <NodexDropdownSeparator />
      <NodexDropdownItem
        tone="danger"
        leftSlot={<DeleteIcon className="icon-xs" />}
        onSelect={handlers.onDelete}
      >
        <FormattedMessage id="inbox.inboxMessage.delete" defaultMessage="Delete" />
      </NodexDropdownItem>
    </NodexDropdownMenu>
  );
}

/** The Board status of a Page that has moved on; it only says where the Page stands. */
function InboxPageStatusMark({ status }: { readonly status: InboxPageStatus }) {
  const intl = useIntl();
  return (
    <NodexTooltip tooltipContent={status.label} side="top">
      <span
        role="img"
        aria-label={intl.formatMessage(
          { id: "inbox.inboxMessage.statusValue", defaultMessage: "Status: {value1}" },
          { value1: status.label },
        )}
        className="flex h-5 items-center pr-1"
      >
        <StatusIcon statusId={status.id} className="size-3.5" />
      </span>
    </NodexTooltip>
  );
}

/** Whether a message names its sender: the reader's own needs no introduction. */
const namesSender = (item: InboxItem) => item.source.kind !== "user";

/** Who sent a message, when that is not the reader, and the way to where it came from. */
export function InboxMessageSender({
  item,
  onOpenChat,
  onOpenAutomation,
}: {
  readonly item: InboxItem;
  readonly onOpenChat: (sessionId: string) => void;
  /** Opens the automation a waiting run came from. */
  readonly onOpenAutomation?: (automationId: string) => void;
}) {
  const intl = useIntl();
  const routeLink = useRoutedWebLink();
  return item.source.kind === "nodex" ? (
    <NodexAuthor />
  ) : item.source.kind === "github" ? (
    <a
      href={item.source.url}
      {...routeLink({ url: item.source.url, initiator: "inbox_github_sender" })}
      className="inline-flex min-w-0 items-center gap-1 hover:text-token-foreground"
    >
      <WebsiteGitHubIcon className="icon-2xs shrink-0" />
      <span className="truncate">
        {item.source.repository} #{item.source.number} · @{item.source.actorLogin}
      </span>
    </a>
  ) : item.source.kind === "agent" ? (
    <button
      type="button"
      disabled={!item.source.sessionId}
      onClick={() =>
        item.source.kind === "agent" && item.source.sessionId && onOpenChat(item.source.sessionId)
      }
      className="cursor-interaction min-w-0 truncate hover:text-token-foreground disabled:cursor-default disabled:hover:text-token-description-foreground"
    >
      {intl.formatMessage(
        { id: "inbox.inboxMessage.fromSource", defaultMessage: "From {source}" },
        { source: item.source.label },
      )}
    </button>
  ) : item.source.kind === "automation" ? (
    <button
      type="button"
      disabled={!onOpenAutomation}
      onClick={() =>
        item.source.kind === "automation" && onOpenAutomation?.(item.source.automationId)
      }
      className="cursor-interaction flex min-w-0 items-center gap-1 hover:text-token-foreground disabled:cursor-default disabled:hover:text-token-description-foreground"
    >
      <AutomationsIcon className="icon-2xs shrink-0" />
      <span className="min-w-0 truncate">
        {intl.formatMessage(
          { id: "inbox.inboxMessage.fromSource", defaultMessage: "From {source}" },
          { source: item.source.label },
        )}
      </span>
    </button>
  ) : item.source.kind === "command_line" ? (
    <span className="min-w-0 truncate">
      {intl.formatMessage(
        { id: "inbox.inboxMessage.fromSource", defaultMessage: "From {source}" },
        { source: item.source.label },
      )}
    </span>
  ) : null;
}

/**
 * One captured message in the Inbox: a card holding the message and, joined beneath it, what
 * Nodex made of it, with the ways to act in one row under the card. The user's own messages
 * sit on the right like chat user messages; messages another Agent or the command line sent
 * sit on the left, name their source and read as a brief: the title, then the opening lines.
 */
export function InboxMessage({
  item,
  selected,
  highlighted = false,
  selectionActive,
  onToggleSelected,
  linkedChats,
  onOpenChat,
  onOpenAutomation,
  onOpenPage,
  onUnmarkImportant,
  arrivalToken = null,
  project = null,
  editor,
  messageActions,
  strip,
  actions,
}: {
  readonly item: InboxItem;
  readonly selected: boolean;
  /** Lit while the reader points at the kind of move this row's advice is, in Nodex's line. */
  readonly highlighted?: boolean;
  /** While any message is selected, every row shows its checkbox. */
  readonly selectionActive: boolean;
  /** Left out where the row can neither join nor leave the selection. */
  readonly onToggleSelected?: () => void;
  /**
   * The chats the message's Page is linked to, shown at the start of its text; null when its row
   * already opens the chat.
   */
  readonly linkedChats: PageChatActivitySummary | null;
  /** Opens a chat: the one that sent the message, or one its Page is linked to. */
  readonly onOpenChat: (sessionId: string) => void;
  /** Opens the automation a waiting run came from. */
  readonly onOpenAutomation?: (automationId: string) => void;
  /** Opens the message's Page, from the action on its text or from its time. */
  readonly onOpenPage: () => void;
  readonly onUnmarkImportant: () => void;
  /** Set while the reader has just been brought to this message; changes on every arrival. */
  readonly arrivalToken?: number | null;
  /** Names the message's Project, where messages from every Project share the stream. */
  readonly project?: React.ReactNode;
  /** Takes the message text's place while the user rewrites it. */
  readonly editor: React.ReactNode;
  /**
   * Copy and Edit. They follow `Open page` on the text's bottom-right corner, shown while the
   * message is hovered or one of them is focused.
   */
  readonly messageActions: React.ReactNode;
  /** What Nodex made of the message, inside the card; null leaves the message alone. */
  readonly strip: React.ReactNode;
  /** The row of ways to act, under the card and exactly as wide. */
  readonly actions: React.ReactNode;
}) {
  const intl = useIntl();
  const fromUser = item.source.kind === "user";
  const sender = namesSender(item);
  // A message that was set aside says so while it waits again, so its age is no surprise.
  const now = new Date(useInboxClock());
  const backFromSnooze = item.waiting
    ? describeBackFromSnooze(item.snooze, now, intl.locale)
    : null;
  const status = inboxPageStatusMark(item);
  // What someone else sent is written for the reader: a brief, led by its title once it has one.
  const brief = inboxReadsAsBrief(item);
  const headline = inboxBriefHeadline(item);
  const chats = linkedChats && linkedChats.relatedCount > 0 ? linkedChats : null;
  // Where the message's Page already stands, read before its words: its Board status once it
  // has left Triage, then its chats.
  const marks =
    status || chats ? (
      <span data-testid="inbox-page-marks" className="flex items-center">
        {status ? <InboxPageStatusMark status={status} /> : null}
        {chats ? (
          <PageChatActivityControl
            pageId={item.pageId}
            summary={chats}
            onOpenChat={onOpenChat}
            className="hover:bg-current/10"
          />
        ) : null}
      </span>
    ) : null;
  // The checkbox and, beside the bubble, an important message's star. The time hangs beneath on
  // the bubble's side, so a star never moves it.
  const gutter = (
    <span
      className={cn(
        "relative mt-1.5 flex shrink-0 items-center gap-1",
        fromUser ? "flex-row" : "flex-row-reverse",
      )}
    >
      {item.rowKind === "intake" ? (
        <>
          <span
            className={cn(
              "flex size-6 items-center justify-center transition-opacity",
              selected || selectionActive
                ? "opacity-100"
                : "opacity-0 group-hover/message:opacity-100 focus-within:opacity-100",
            )}
          >
            {onToggleSelected ? (
              <NodexCheckbox
                ariaLabel={
                  selected
                    ? intl.formatMessage({
                        id: "inbox.inboxMessage.deselectMessage",
                        defaultMessage: "Deselect message",
                      })
                    : intl.formatMessage({
                        id: "inbox.inboxMessage.selectMessage",
                        defaultMessage: "Select message",
                      })
                }
                checked={selected}
                onCheckedChange={onToggleSelected}
              />
            ) : null}
          </span>
          <InboxImportantStar important={item.important} onUnmark={onUnmarkImportant} />
        </>
      ) : null}
      {/* The exact time surfaces only after a lingering hover and takes no room. It is also a
          link to the message's Page, so it can be chosen only once it shows; it is named by the
          time it reads. */}
      <NodexTooltip
        tooltipContent={intl.formatMessage({
          id: "inbox.inboxMessage.openPage",
          defaultMessage: "Open page",
        })}
        side="bottom"
      >
        <button
          type="button"
          onClick={onOpenPage}
          className={cn(
            "cursor-interaction invisible absolute top-full mt-1 text-[11px] whitespace-nowrap text-token-description-foreground opacity-0 transition-[opacity,visibility] duration-200 select-none hover:text-token-foreground hover:underline",
            "group-hover/message:visible group-hover/message:opacity-100 group-hover/message:delay-1000",
            fromUser ? "right-0" : "left-0",
          )}
        >
          <time dateTime={item.submittedAt}>{formatInboxTime(item.submittedAt, intl)}</time>
        </button>
      </NodexTooltip>
    </span>
  );

  return (
    <article
      data-testid="inbox-message"
      data-inbox-page-id={item.pageId}
      data-inbox-source={item.source.kind}
      className={cn(
        "group/message flex flex-col gap-1 [--inbox-card-radius:var(--radius-2xl)]",
        fromUser ? "items-end" : "items-start",
      )}
    >
      {item.handback ? (
        <p className="max-w-[80%] whitespace-pre-wrap text-xs text-token-description-foreground">
          {intl.formatMessage(
            {
              id: "inbox.inboxMessage.handback",
              defaultMessage: "<chat>{title}</chat> sent this back: {reason}",
            },
            {
              title: item.handback.chat.display_title,
              reason: item.handback.reason,
              chat: (chunks) => (
                <button
                  type="button"
                  className="cursor-interaction hover:text-token-foreground"
                  onClick={() => onOpenChat(item.handback!.chat.session_id)}
                >
                  {chunks}
                </button>
              ),
            },
          )}
        </p>
      ) : null}
      {backFromSnooze ? (
        <p
          data-testid="inbox-back-from-snooze"
          className="flex max-w-[80%] items-center gap-1 px-1 text-xs text-token-description-foreground"
        >
          <SnoozeIcon className="icon-2xs shrink-0" />
          <span className="truncate">{backFromSnooze}</span>
        </p>
      ) : null}
      {/* Where the message belongs, then who sent it: read before its words, on one line. */}
      {project || sender ? (
        <div
          data-testid="inbox-message-context"
          className="flex max-w-[80%] min-w-0 items-center gap-1.5 px-1 text-xs text-token-description-foreground"
        >
          {project}
          {project && sender ? <span aria-hidden="true">·</span> : null}
          {sender ? (
            <InboxMessageSender
              item={item}
              onOpenChat={onOpenChat}
              onOpenAutomation={onOpenAutomation}
            />
          ) : null}
        </div>
      ) : null}
      <div
        className={cn(
          "flex w-full items-start gap-1",
          fromUser ? "justify-end" : "flex-row-reverse justify-end",
        )}
      >
        {gutter}
        <div
          className={cn(
            "flex max-w-[80%] min-w-[min(18rem,80%)] flex-col gap-1.5",
            // A rewrite gets the stream's full message width to work in.
            editor == null ? "w-fit" : "w-full",
          )}
        >
          {/* One object: the message on top and, joined to it, the strip about it. */}
          <div
            data-testid="inbox-message-unit"
            className={cn(
              "relative flex flex-col overflow-hidden rounded-(--inbox-card-radius) border",
              fromUser ? "border-background-user-message" : "border-token-border",
              selected
                ? "outline-2 -outline-offset-1 outline-token-focus-border"
                : highlighted && "outline-2 -outline-offset-1 outline-token-focus-border/40",
            )}
          >
            <div
              className={cn(
                "relative px-3 py-2 break-words",
                fromUser
                  ? "bg-background-user-message text-text-user-message"
                  : "text-token-foreground",
                !fromUser && strip != null && "border-b border-token-border",
              )}
            >
              {editor ??
                (brief ? (
                  <div className="flex min-w-0 flex-col gap-0.5">
                    {headline ? (
                      <h3
                        data-testid="inbox-message-headline"
                        className="text-size-chat flex min-w-0 items-start leading-relaxed font-medium"
                      >
                        {marks}
                        <button
                          type="button"
                          onClick={onOpenPage}
                          className="cursor-interaction min-w-0 text-left decoration-token-description-foreground underline-offset-2 hover:underline"
                        >
                          {headline}
                        </button>
                      </h3>
                    ) : null}
                    <InboxMessageDocument
                      item={item}
                      brief
                      recede={headline != null}
                      lead={headline ? undefined : marks}
                    />
                  </div>
                ) : (
                  <InboxMessageDocument item={item} lead={marks} />
                ))}
              {editor == null ? (
                // Floats over the end of the last line on the text's own color, so showing it
                // never moves the text. It stays above all of the text, even beside a live mark
                // animating in the first line, which can lift that line into its own layer.
                // The message is its Page's body, so the way to that Page sits on it too.
                <div
                  data-testid="inbox-message-actions"
                  className={cn(
                    "pointer-events-none absolute right-1.5 bottom-1 z-10 flex items-center gap-0.5 rounded-md opacity-0 transition-opacity",
                    "group-hover/message:pointer-events-auto group-hover/message:opacity-100 focus-within:opacity-100",
                    fromUser ? "bg-background-user-message" : "bg-token-main-surface-primary",
                  )}
                >
                  <InboxIconAction
                    label={intl.formatMessage({
                      id: "inbox.inboxMessage.openPage",
                      defaultMessage: "Open page",
                    })}
                    icon={PageIcon}
                    onClick={onOpenPage}
                  />
                  {messageActions}
                </div>
              ) : null}
            </div>
            {strip == null ? null : (
              <div data-testid="inbox-triage" className="px-3 py-2.5">
                {strip}
              </div>
            )}
            <InboxArrivalRing token={arrivalToken} />
          </div>
          {actions == null ? null : (
            <div data-testid="inbox-actions" className="pl-1">
              {actions}
            </div>
          )}
        </div>
      </div>
    </article>
  );
}
