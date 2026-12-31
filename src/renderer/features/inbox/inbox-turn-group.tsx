import { useState, type ReactNode } from "react";
import {
  ChatIcon,
  CheckmarkIcon,
  ChevronRightIcon,
  SuccessCircleIcon,
} from "@/components/shared/icons";
import { NodexButton } from "@/components/ui/button";
import { NodexCheckbox } from "@/components/ui/settings";
import { PageTurnChip } from "@/components/workbench/page-turn-chip";
import { FormattedMessage, useIntl } from "@/lib/i18n";
import { presentSessionTitle } from "@/lib/session-title-presentation";
import { cn } from "@/lib/utils";
import { inboxRowKey, type InboxItem } from "../../../shared/inbox";
import type { InboxTurnGroup, InboxTurnLine } from "./inbox-turn-groups";

/** One Page of a chat's results, which opens to what the chat said about it. */
function TurnLine({
  line,
  children,
}: {
  readonly line: InboxTurnLine;
  readonly children: ReactNode;
}) {
  const intl = useIntl();
  const { item } = line;
  const turn = item.turn?.turn;
  // Finished work can be accepted from its title; anything else needs its words read.
  const [open, setOpen] = useState(turn?.reason !== "review");
  if (!turn) return null;
  return (
    <li
      data-inbox-page-id={item.pageId}
      className="border-t border-token-border/60 first:border-t-0"
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        className="cursor-interaction flex min-h-8 w-full min-w-0 items-center gap-2 px-3 text-left text-sm hover:bg-token-foreground/[0.04]"
      >
        <ChevronRightIcon
          className={cn(
            "icon-2xs shrink-0 text-token-description-foreground transition-transform duration-150",
            open && "rotate-90",
          )}
        />
        <span className="min-w-0 flex-1 truncate text-token-foreground">
          {line.items.length > 1
            ? intl.formatMessage(
                {
                  id: "inbox.inboxTurnGroup.aboutSeveral",
                  defaultMessage: "About {count} of these",
                },
                { count: line.items.length },
              )
            : item.title}
        </span>
        {/* The card asks for what still needs words; finished work waits quietly beside it. */}
        {turn.reason === "review" ? (
          <span className="inline-flex shrink-0 items-center gap-1 text-xs/4 text-token-description-foreground">
            <SuccessCircleIcon className="size-3.5 shrink-0" />
            <FormattedMessage id="inbox.inboxTurnGroup.readyLine" defaultMessage="Ready" />
          </span>
        ) : (
          <PageTurnChip
            turn={turn}
            holder={{
              you: true,
              name: intl.formatMessage({
                id: "inbox.inboxTurnRow.readerName",
                defaultMessage: "You",
              }),
            }}
          />
        )}
      </button>
      {open ? <div className="pl-5">{children}</div> : null}
    </li>
  );
}

/**
 * One chat's results, when it worked on several Pages at once: what it finished, accepted
 * together, and what still needs the reader's words. Each Page keeps its own decision a line away.
 */
export function InboxTurnGroupCard({
  group,
  project,
  selected,
  highlighted,
  selectionActive,
  onSelect,
  onOpenChat,
  onAccept,
  renderTurn,
}: {
  readonly group: InboxTurnGroup;
  readonly project: ReactNode;
  readonly selected: ReadonlySet<string>;
  readonly highlighted: boolean;
  readonly selectionActive: boolean;
  /** Selects every row of the group, or none of them. */
  /** Left out while something is written for messages, which a Turn cannot join. */
  readonly onSelect?: (rowKeys: readonly string[], selected: boolean) => void;
  readonly onOpenChat: (sessionId: string) => void;
  readonly onAccept: (items: readonly InboxItem[]) => void;
  /** The Turn's own content and moves, inside its line. */
  readonly renderTurn: (item: InboxItem) => ReactNode;
}) {
  const intl = useIntl();
  const { chat, items, lines, reviews } = group;
  const rowKeys = items.map(inboxRowKey);
  const allSelected = rowKeys.every((key) => selected.has(key));
  const attention = lines.filter((line) => line.item.turn?.turn.reason !== "review").length;
  return (
    <div className="group/message flex flex-col items-start gap-1">
      {project ? <div className="flex max-w-[80%] min-w-0 px-1">{project}</div> : null}
      <div className="flex w-full flex-row-reverse items-start justify-end gap-1">
        <span
          className={cn(
            "mt-1.5 flex size-6 shrink-0 items-center justify-center transition-opacity",
            allSelected || selectionActive
              ? "opacity-100"
              : "opacity-0 group-hover/message:opacity-100 focus-within:opacity-100",
          )}
        >
          {onSelect ? (
            <NodexCheckbox
              ariaLabel={intl.formatMessage({
                id: "inbox.inboxTurnGroup.selectAll",
                defaultMessage: "Select all results",
              })}
              checked={allSelected}
              onCheckedChange={() => onSelect(rowKeys, !allSelected)}
            />
          ) : null}
        </span>
        <article
          data-testid="inbox-turn-group"
          data-session-id={chat.session_id}
          className={cn(
            "flex w-full max-w-[80%] flex-col overflow-hidden rounded-2xl border border-token-border",
            allSelected
              ? "outline-2 -outline-offset-1 outline-token-focus-border"
              : highlighted && "outline-2 -outline-offset-1 outline-token-focus-border/40",
          )}
        >
          <div className="flex min-w-0 items-baseline gap-2 border-b border-token-border px-3 py-2">
            <button
              type="button"
              onClick={() => onOpenChat(chat.session_id)}
              className="cursor-interaction min-w-0 truncate text-left text-sm font-medium decoration-token-description-foreground underline-offset-2 hover:underline"
            >
              {presentSessionTitle(chat.display_title, intl)}
            </button>
            <span className="ml-auto shrink-0 text-xs text-token-description-foreground">
              {[
                reviews.length > 0
                  ? intl.formatMessage(
                      {
                        id: "inbox.inboxTurnGroup.ready",
                        defaultMessage: "{count} ready",
                      },
                      { count: reviews.length },
                    )
                  : null,
                attention > 0
                  ? intl.formatMessage(
                      {
                        id: "inbox.inboxTurnGroup.needsYou",
                        defaultMessage: "{count, plural, one {# needs you} other {# need you}}",
                      },
                      { count: attention },
                    )
                  : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </div>
          <ul className="flex flex-col">
            {lines.map((line) => (
              <TurnLine key={line.item.pageId} line={line}>
                {renderTurn(line.item)}
              </TurnLine>
            ))}
          </ul>
          <div className="flex items-center justify-end gap-1.5 border-t border-token-border px-3 py-2">
            <NodexButton
              size="xs"
              variant={reviews.length > 0 ? "outline" : "primary"}
              className="gap-1.5"
              onClick={() => onOpenChat(chat.session_id)}
            >
              <ChatIcon className="icon-xs shrink-0" />
              <FormattedMessage id="inbox.inboxTurnRow.openChat" defaultMessage="Open chat" />
            </NodexButton>
            {reviews.length > 0 ? (
              <NodexButton
                size="xs"
                variant="primary"
                className="gap-1.5"
                onClick={() => onAccept(reviews)}
              >
                <CheckmarkIcon className="icon-xs shrink-0" />
                <FormattedMessage
                  id="inbox.inboxTurnGroup.accept"
                  defaultMessage="{count, plural, one {Accept} other {Accept #}}"
                  values={{ count: reviews.length }}
                />
              </NodexButton>
            ) : null}
          </div>
        </article>
      </div>
    </div>
  );
}
