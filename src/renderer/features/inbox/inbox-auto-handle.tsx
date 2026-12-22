import { defineMessages, useIntl } from "@/lib/i18n";
import { INBOX_AUTO_HANDLES, type InboxAutoHandle } from "../../../shared/inbox";
import { CompactChevronDownIcon } from "@/components/shared/icons";
import {
  NodexDropdownItem,
  NodexDropdownMenu,
  NodexDropdownSelectedIcon,
} from "@/components/ui/dropdown";
import { cn } from "@/lib/utils";

/** Each kind of decision Nodex can make without asking, in the words Settings uses for it. */
export const INBOX_AUTO_HANDLE_LABELS = defineMessages({
  start_my_requests: {
    id: "inbox.inboxAutoHandle.startMyRequests",
    defaultMessage: "Start what I clearly ask for",
  },
  return_follow_ups: {
    id: "inbox.inboxAutoHandle.returnFollowUps",
    defaultMessage: "Return follow-ups to their chats",
  },
  file_messages: {
    id: "inbox.inboxAutoHandle.fileMessages",
    defaultMessage: "File messages",
  },
  answer_chats: {
    id: "inbox.inboxAutoHandle.answerChats",
    defaultMessage: "Answer chats waiting on me",
  },
  start_batches: {
    id: "inbox.inboxAutoHandle.startBatches",
    defaultMessage: "Start batches of follow-ups",
  },
} satisfies Record<InboxAutoHandle, unknown>);

export const INBOX_AUTO_HANDLE_HINTS = defineMessages({
  start_my_requests: {
    id: "inbox.inboxAutoHandle.startMyRequestsHint",
    defaultMessage: "Your own request for work now starts a chat instead of waiting.",
  },
  return_follow_ups: {
    id: "inbox.inboxAutoHandle.returnFollowUpsHint",
    defaultMessage: "What an Agent left for you goes back to its chat, or a fork of it.",
  },
  file_messages: {
    id: "inbox.inboxAutoHandle.fileMessagesHint",
    defaultMessage:
      "Notes go to Notes, todos to Todo, work to its Project, and what needs nothing more is marked done.",
  },
  answer_chats: {
    id: "inbox.inboxAutoHandle.answerChatsHint",
    defaultMessage: "Nodex replies when your words or preferences settle the answer.",
  },
  start_batches: {
    id: "inbox.inboxAutoHandle.startBatchesHint",
    defaultMessage:
      "One batch at a time, while its Agent has usage to spare. You still accept each result.",
  },
} satisfies Record<InboxAutoHandle, unknown>);

/** A choice of kinds as Settings stores it: in Settings' own order, each once. */
export const toggleInboxAutoHandle = (
  current: readonly InboxAutoHandle[],
  kind: InboxAutoHandle,
  on: boolean,
): readonly InboxAutoHandle[] =>
  INBOX_AUTO_HANDLES.filter((candidate) => (candidate === kind ? on : current.includes(candidate)));

/**
 * The Inbox gear's compact form of the same choice: one line that says how much Nodex decides on
 * its own, opening the kinds to switch in place.
 */
export function InboxAutoHandleMenu({
  value,
  disabled = false,
  onChange,
}: {
  readonly value: readonly InboxAutoHandle[];
  readonly disabled?: boolean;
  readonly onChange: (next: readonly InboxAutoHandle[]) => void;
}) {
  const intl = useIntl();
  const label = intl.formatMessage({
    id: "inbox.inboxAutoHandle.withoutAsking",
    defaultMessage: "Without asking",
  });
  return (
    <div className="flex items-center justify-between gap-3 text-xs text-token-text-secondary">
      <span className="min-w-0">
        {label}
        <span className="block text-token-description-foreground">
          {intl.formatMessage({
            id: "inbox.inboxAutoHandle.withoutAskingHint",
            defaultMessage: "Everything else waits for you.",
          })}
        </span>
      </span>
      <NodexDropdownMenu
        align="end"
        contentWidth="panel"
        disabled={disabled}
        triggerButton={
          <button
            type="button"
            aria-label={label}
            disabled={disabled}
            className={cn(
              "cursor-interaction flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-token-foreground hover:bg-token-foreground/5 disabled:cursor-default disabled:opacity-50",
            )}
          >
            <span className="tabular-nums">
              {intl.formatMessage(
                {
                  id: "inbox.inboxAutoHandle.summary",
                  defaultMessage: "{count, plural, =0 {Nothing} other {# of {total}}}",
                },
                { count: value.length, total: INBOX_AUTO_HANDLES.length },
              )}
            </span>
            <CompactChevronDownIcon className="icon-2xs shrink-0" />
          </button>
        }
      >
        {INBOX_AUTO_HANDLES.map((kind) => {
          const on = value.includes(kind);
          return (
            <NodexDropdownItem
              key={kind}
              closeOnClick={false}
              allowWrap
              subTextAllowWrap
              subText={intl.formatMessage(INBOX_AUTO_HANDLE_HINTS[kind])}
              rightSlot={on ? <NodexDropdownSelectedIcon /> : null}
              onSelect={() => onChange(toggleInboxAutoHandle(value, kind, !on))}
            >
              {intl.formatMessage(INBOX_AUTO_HANDLE_LABELS[kind])}
            </NodexDropdownItem>
          );
        })}
      </NodexDropdownMenu>
    </div>
  );
}
