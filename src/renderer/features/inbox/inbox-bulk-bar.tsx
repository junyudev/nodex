import type { ReactNode } from "react";
import { motion } from "motion/react";
import {
  CheckmarkIcon,
  CloseIcon,
  DeleteIcon,
  DispatchIcon,
  NoteIcon,
  RefreshIcon,
  TodoIcon,
} from "@/components/shared/icons";
import { SnoozeMenu } from "@/components/shared/snooze-menu";
import { NodexButton } from "@/components/ui/button";
import { FLOATING_PILL_CLASS } from "@/components/ui/floating-pill";
import { NodexTooltip } from "@/components/ui/tooltip";
import { FormattedMessage, useIntl } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import {
  inboxNewChatAction,
  inboxScopeProjectId,
  isSettleableTurnReason,
  MAX_INBOX_BATCH_PAGES,
  type InboxItem,
} from "../../../shared/inbox";
import { inboxAssignedAgent } from "../../../shared/inbox-assignment";
import { messageTextOf } from "../../../shared/message-content";
import type { Project } from "../../../shared/types";
import type { InboxAgents } from "./inbox-agent-picker";
import {
  InboxDispatchEditor,
  draftAsSent,
  draftFromAction,
  type InboxDispatchDraft,
} from "./inbox-dispatch-editor";
import { InboxIconAction } from "./inbox-icon-action";
import { INBOX_FLOATING_BAR_CLASS, NodexMarkGlyph } from "./inbox-nodex-bar";
import { INBOX_HOLD_LABELS } from "./inbox-presentation";
import { INBOX_EASE_OUT } from "./inbox-stream-item";
import { describeInboxMoveBreakdown, type InboxConfirmableMove } from "./inbox-tidy";
import type { InboxActions } from "./use-inbox-actions";
import { messageRow } from "./use-inbox-selection";

/** What Nodex can be asked about the selected rows, where it advises them. */
export interface InboxBulkAdvice {
  /** Asks for each row's advice; resolves whether Nodex took it. */
  readonly onSuggest: (items: readonly InboxItem[]) => Promise<boolean>;
  readonly onTell: (items: readonly InboxItem[]) => void;
}

/**
 * The tools for the rows the reader selected, floating over them. Messages can be filed, kept and
 * deleted together; a selection with Turns can only be confirmed, set aside or advised, and
 * settled when each one's chat only stopped.
 */
export function InboxBulkBar({
  items,
  moves,
  projects,
  agents,
  actions,
  advice,
  arrange,
  draft,
  onDraftChange,
  onConfirm,
  onDelete,
  onDecided,
  onClear,
}: {
  readonly items: readonly InboxItem[];
  /** What confirming the selection would do, where Nodex advised any of it. */
  readonly moves: readonly InboxConfirmableMove[];
  readonly projects: readonly Project[];
  readonly agents: InboxAgents;
  readonly actions: InboxActions;
  /** Absent where Nodex is not asked row by row. */
  readonly advice: InboxBulkAdvice | null;
  /** Moves the selected follow-ups between batches. */
  readonly arrange: ReactNode;
  /** What the reader is writing for all of them, which goes on naming the messages it is for. */
  readonly draft: InboxDispatchDraft | null;
  readonly onDraftChange: (draft: InboxDispatchDraft | null) => void;
  readonly onConfirm: () => void;
  readonly onDelete: () => void;
  /** Hears which rows were handled, once Core has taken it. */
  readonly onDecided: (rows: readonly Pick<InboxItem, "rowKind" | "pageId">[]) => void;
  readonly onClear: () => void;
}) {
  const intl = useIntl();
  const messages = items.every((item) => item.rowKind === "intake");
  const settles = items.every(
    (item) => isSettleableTurnReason(item.turn?.turn.reason) && item.turn?.active_chat,
  );
  const pageIds = items.map((item) => item.pageId);
  const tooManyForOne = items.length > MAX_INBOX_BATCH_PAGES;
  // Selected messages are decided together in the Inbox that owns them, which in the Library
  // Inbox can be a Project's.
  const projectId = items[0] ? inboxScopeProjectId(items[0].scope) : null;
  const deselectIfDone = (decision: Promise<boolean>) =>
    void decision.then((done) => {
      if (done) onDecided(items);
    });
  const count = intl.formatMessage(
    { id: "inbox.inboxRoute.selectedCount", defaultMessage: "{count} selected" },
    { count: items.length },
  );
  return (
    <motion.div
      key={draft ? "editor" : "bar"}
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 6 }}
      transition={{ duration: 0.18, ease: INBOX_EASE_OUT }}
      className={cn(
        "absolute bottom-full z-10 mb-2",
        draft ? "inset-x-toolbar" : "left-1/2 max-w-full -translate-x-1/2",
      )}
    >
      {draft ? (
        <div className={cn(FLOATING_PILL_CLASS, "p-2")}>
          <InboxDispatchEditor
            embedded
            draft={draft}
            onEdit={onDraftChange}
            projects={projects}
            agents={agents}
            inboxProjectId={projectId}
            assigned={inboxAssignedAgent(items)}
            onCancel={() => onDraftChange(null)}
            onSubmit={async (action, choice) => {
              const basis = draft.basis ?? [];
              // Refused rows come back selected, with what was written for them.
              onDraftChange(draftAsSent(draft, action, choice));
              const done = await actions.dispatch(
                basis.map(({ pageId }) => pageId),
                action,
                basis,
                choice,
              );
              if (done) onDecided(basis.map(messageRow));
            }}
          />
        </div>
      ) : (
        <div data-testid="inbox-bulk-bar" className={INBOX_FLOATING_BAR_CLASS}>
          {/* What confirming would do, when Nodex has advised any of the rows. */}
          <NodexTooltip side="top" tooltipContent={count} disabled={moves.length === 0}>
            <span
              data-testid="inbox-bulk-summary"
              className="mr-1.5 min-w-0 truncate text-sm whitespace-nowrap text-token-foreground tabular-nums"
            >
              {moves.length > 0 ? describeInboxMoveBreakdown(moves, intl).join(" · ") : count}
            </span>
          </NodexTooltip>
          {arrange}
          {advice ? (
            <>
              <InboxIconAction
                label={
                  messages
                    ? intl.formatMessage({
                        id: "inbox.inboxRoute.suggestTogether",
                        defaultMessage: "Suggest together",
                      })
                    : intl.formatMessage({
                        id: "inbox.inboxTriage.suggest",
                        defaultMessage: "Suggest",
                      })
                }
                icon={RefreshIcon}
                disabled={messages && tooManyForOne}
                onClick={() => deselectIfDone(advice.onSuggest(items))}
              />
              <InboxIconAction
                label={intl.formatMessage({
                  id: "inbox.inboxRoute.tellNodexAboutSelection",
                  defaultMessage: "Tell Nodex how to handle these",
                })}
                icon={NodexMarkGlyph}
                onClick={() => advice.onTell(items)}
              />
            </>
          ) : null}
          {messages ? (
            <InboxIconAction
              label={intl.formatMessage({
                id: "inbox.inboxRoute.handleManually",
                defaultMessage: "Handle manually",
              })}
              icon={DispatchIcon}
              disabled={tooManyForOne}
              onClick={() => {
                const text = items.map((item) => messageTextOf(item.body)).join("\n\n");
                onDraftChange({
                  ...draftFromAction(inboxNewChatAction(projectId, text), text),
                  basis: items.map((item) => item.basis),
                });
              }}
            />
          ) : null}
          <SnoozeMenu
            align="start"
            onChoose={(snoozedUntil) => deselectIfDone(actions.snooze(pageIds, snoozedUntil))}
          />
          {settles ? (
            <InboxIconAction
              label={intl.formatMessage({
                id: "inbox.inboxRoute.settleChats",
                defaultMessage: "Settle chats",
              })}
              icon={CheckmarkIcon}
              onClick={() => deselectIfDone(actions.settleTurns(items))}
            />
          ) : null}
          {messages ? (
            <>
              <InboxIconAction
                label={intl.formatMessage(INBOX_HOLD_LABELS.todo)}
                icon={TodoIcon}
                onClick={() => deselectIfDone(actions.keep(pageIds))}
              />
              <InboxIconAction
                label={intl.formatMessage(INBOX_HOLD_LABELS.notes)}
                icon={NoteIcon}
                onClick={() =>
                  deselectIfDone(
                    actions.saveToNotes(
                      pageIds,
                      items.map((item) => item.basis),
                    ),
                  )
                }
              />
              <InboxIconAction
                label={intl.formatMessage({
                  id: "inbox.inboxRoute.markDone",
                  defaultMessage: "Mark done",
                })}
                icon={CheckmarkIcon}
                onClick={() => deselectIfDone(actions.setState(pageIds, "done"))}
              />
              <InboxIconAction
                label={intl.formatMessage({
                  id: "inbox.inboxRoute.delete",
                  defaultMessage: "Delete",
                })}
                icon={DeleteIcon}
                tone="danger"
                onClick={onDelete}
              />
            </>
          ) : null}
          <span aria-hidden="true" className="mx-1 h-4 w-px shrink-0 bg-token-border" />
          {moves.length > 0 ? (
            <NodexButton
              size="xs"
              variant="primary"
              data-testid="inbox-confirm-selected"
              className="shrink-0 rounded-full"
              onClick={onConfirm}
            >
              <FormattedMessage
                id="inbox.inboxRoute.confirmSelected"
                defaultMessage="Confirm {count}"
                values={{ count: moves.length }}
              />
            </NodexButton>
          ) : null}
          <InboxIconAction
            label={intl.formatMessage({
              id: "inbox.inboxRoute.clearSelection",
              defaultMessage: "Clear selection",
            })}
            icon={CloseIcon}
            onClick={onClear}
          />
        </div>
      )}
    </motion.div>
  );
}
