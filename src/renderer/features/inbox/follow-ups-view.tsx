import {
  DndContext,
  DragOverlay,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { snapCenterToCursor } from "@dnd-kit/modifiers";
import { useId, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  AutomationMoreIcon,
  CheckmarkIcon,
  ChatIcon,
  ChevronRightIcon,
  ClockIcon,
  CloseIcon,
  DispatchIcon,
  EditIcon,
  PageIcon,
  TodoIcon,
} from "@/components/shared/icons";
import { SnoozeMenu } from "@/components/shared/snooze-menu";
import { NodexButton } from "@/components/ui/button";
import {
  NodexDropdownItem,
  NodexDropdownMenu,
  NodexDropdownSeparator,
} from "@/components/ui/dropdown";
import { NodexCheckbox } from "@/components/ui/settings";
import { NodexTooltip } from "@/components/ui/tooltip";
import { formatCompactRelativeTime } from "@/lib/compact-relative-time";
import { ContinuousPointerSensor } from "@/lib/continuous-pointer-sensor";
import { FormattedMessage, useIntl } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import {
  inboxRowKey,
  inboxScopeProjectId,
  MAX_INBOX_BATCH_NAME_CHARS,
  type InboxItem,
  type InboxPageBasis,
} from "../../../shared/inbox";
import { inboxAssignedAgent } from "../../../shared/inbox-assignment";
import type { Project } from "../../../shared/types";
import { batchTakes, FollowUpMoveMenu, type FollowUpArranging } from "./follow-up-arrange";
import {
  groupableFollowUps,
  type FollowUpBatchGroup,
  type FollowUpSections,
} from "./follow-ups-model";
import type { InboxAgents } from "./inbox-agent-picker";
import {
  InboxDispatchEditor,
  draftAsSent,
  draftFromAction,
  type InboxDispatchDraft,
} from "./inbox-dispatch-editor";
import { INBOX_ACTION_ICONS, InboxIconAction } from "./inbox-icon-action";
import { InboxMessageSender } from "./inbox-message";
import { InboxMessageDocument } from "./inbox-message-document";
import { NodexMarkGlyph } from "./inbox-nodex-bar";
import { describeInboxAction, INBOX_HOLD_LABELS } from "./inbox-presentation";
import { AdviceSpinner, Decision } from "./inbox-row-parts";
import {
  inboxConfirmableMove,
  inboxConfirmableMoves,
  type InboxConfirmableMove,
} from "./inbox-tidy";
import type { InboxTriageParts } from "./inbox-triage";
import type { InboxActions } from "./use-inbox-actions";
import { useInboxClock } from "./use-inbox-clock";

const DRAG_ACTIVATION_PX = 6;

type DropTarget =
  | { readonly kind: "batch"; readonly group: FollowUpBatchGroup }
  | { readonly kind: "loose" }
  | { readonly kind: "new_batch" };

/** What every row and batch of the view shares. */
interface FollowUpsContext {
  readonly projects: readonly Project[];
  readonly agents: InboxAgents;
  readonly actions: InboxActions;
  readonly arranging: FollowUpArranging;
  readonly selected: ReadonlySet<string>;
  readonly onToggleSelected: (rowKey: string) => void;
  /** Names a row's Project, where rows from every Project share the list. */
  readonly projectLabel: (item: InboxItem) => ReactNode;
  /** Every row belongs to the same Project, so a closed one need not name it. */
  readonly oneProject: boolean;
  /** The ways to decide one message, as its Inbox card offers them. */
  readonly renderTriage: (
    item: InboxItem,
    children: (parts: InboxTriageParts) => ReactNode,
  ) => ReactNode;
  readonly onConfirm: (moves: readonly InboxConfirmableMove[]) => void;
  readonly onOpenPage: (pageId: string) => void;
  readonly onOpenSession: (sessionId: string) => void;
  readonly nowMs: number;
  /** What the reader is writing for whole batches, by batch. */
  readonly batchDrafts: Readonly<Record<string, InboxDispatchDraft | null>>;
  readonly onBatchDraftChange: (batchId: string, draft: InboxDispatchDraft | null) => void;
  /** The rows under the pointer's drag. */
  readonly dragging: ReadonlySet<string>;
}

/** One follow-up on one line, which opens in place to the message and the ways to decide it. */
function FollowUpRow({
  item,
  note = null,
  project,
  context,
}: {
  readonly item: InboxItem;
  /** Why it is here, beneath its title. */
  readonly note?: ReactNode;
  readonly project: ReactNode;
  readonly context: FollowUpsContext;
}) {
  const intl = useIntl();
  const [expanded, setExpanded] = useState(false);
  const rowKey = inboxRowKey(item);
  const selected = context.selected.has(rowKey);
  const { setNodeRef, setActivatorNodeRef, listeners } = useDraggable({ id: item.pageId });
  const move = inboxConfirmableMove(item, context.nowMs);
  // In its own section the whole list is one decision, so its rows need not repeat it.
  const suggested =
    move?.kind === "proposal" && move.verb !== "mark_done"
      ? describeInboxAction(
          move.proposal.action,
          {
            targetProjectName: move.proposal.targetProjectName,
            chat: move.proposal.chat,
            now: new Date(context.nowMs),
          },
          intl,
        )
      : null;
  const advising = item.suggestionState === "pending";
  const openPage = () => context.onOpenPage(item.pageId);
  const openPageLabel = intl.formatMessage({
    id: "inbox.followUpsView.openPage",
    defaultMessage: "Open page",
  });
  return (
    <li
      ref={setNodeRef}
      data-testid="follow-up-row"
      data-inbox-page-id={item.pageId}
      className={cn(
        "group/follow-up rounded-lg",
        selected ? "bg-token-foreground/[0.07]" : "hover:bg-token-foreground/[0.04]",
        expanded && !selected && "bg-token-foreground/[0.04]",
        context.dragging.has(item.pageId) && "opacity-40",
      )}
    >
      <div className="flex min-h-8 items-center gap-1 pr-1">
        <span
          className={cn(
            "flex size-7 shrink-0 items-center justify-center transition-opacity",
            context.selected.size > 0
              ? "opacity-100"
              : "opacity-0 group-hover/follow-up:opacity-100 focus-within:opacity-100",
          )}
        >
          <NodexCheckbox
            ariaLabel={intl.formatMessage(
              {
                id: "inbox.followUpsView.select",
                defaultMessage: "Select “{title}”",
              },
              { title: item.title },
            )}
            checked={selected}
            onCheckedChange={() => context.onToggleSelected(rowKey)}
          />
        </span>
        <button
          ref={setActivatorNodeRef}
          type="button"
          {...listeners}
          aria-expanded={expanded}
          onClick={() => setExpanded((current) => !current)}
          className="cursor-interaction flex min-w-0 flex-1 flex-col self-stretch justify-center py-1.5 text-left"
        >
          <span
            className={cn(
              "text-token-foreground",
              // Opened, it heads the message, which reads at the size of a chat.
              expanded ? "text-size-chat font-medium" : "truncate text-sm",
            )}
          >
            {item.title}
          </span>
          {note && !expanded ? (
            <span className="truncate text-xs text-token-description-foreground">{note}</span>
          ) : null}
        </button>
        {/* Where it came from gives way to what can be done with it under the pointer. */}
        <span
          className={cn(
            "flex shrink-0 items-center gap-2 text-xs text-token-description-foreground",
            "group-hover/follow-up:hidden group-has-data-popup-open/follow-up:hidden",
          )}
        >
          {context.oneProject && !expanded ? null : project}
          {item.source.kind === "agent" && !expanded ? (
            <span className="hidden max-w-36 truncate @lg/follow-ups:inline">
              {item.source.label}
            </span>
          ) : null}
          <time dateTime={item.submittedAt} className="min-w-6 pr-1 text-right tabular-nums">
            {formatCompactRelativeTime(Date.parse(item.submittedAt), context.nowMs)}
          </time>
        </span>
        <span className="hidden shrink-0 items-center gap-0.5 group-hover/follow-up:flex group-has-data-popup-open/follow-up:flex">
          <FollowUpMoveMenu items={[item]} arranging={context.arranging} />
          {expanded ? null : (
            <>
              <SnoozeMenu onChoose={(until) => void context.actions.snooze([item.pageId], until)} />
              <InboxIconAction
                label={intl.formatMessage({
                  id: "inbox.inboxTriage.markDone",
                  defaultMessage: "Mark done",
                })}
                icon={CheckmarkIcon}
                onClick={() => void context.actions.setState([item.pageId], "done")}
              />
            </>
          )}
          <NodexTooltip tooltipContent={openPageLabel} side="top">
            <NodexButton
              size={item.pageKey ? "xs" : "icon-xs"}
              variant="ghost"
              aria-label={openPageLabel}
              onClick={openPage}
              className="font-mono text-[11px] text-token-description-foreground"
            >
              {item.pageKey ?? <PageIcon className="icon-xs" />}
            </NodexButton>
          </NodexTooltip>
        </span>
        {advising && !expanded ? (
          <AdviceSpinner onStop={() => void context.actions.stopSuggestion(item.pageId)} />
        ) : null}
        {suggested && move && !expanded ? (
          <span className="flex max-w-52 min-w-0 shrink">
            <Decision
              label={suggested.verb}
              target={suggested.target}
              why={
                move.kind === "proposal" ? (
                  <span className="text-token-description-foreground">
                    {move.proposal.rationale}
                  </span>
                ) : null
              }
              icon={
                move.kind === "proposal" ? INBOX_ACTION_ICONS[move.proposal.action.type] : ChatIcon
              }
              variant="outline"
              onClick={() => context.onConfirm([move])}
            />
          </span>
        ) : null}
      </div>
      {expanded
        ? context.renderTriage(item, (parts) => (
            <div className="flex flex-col gap-2 pr-2 pb-2 pl-8">
              {item.source.kind === "user" ? null : (
                <div className="flex min-w-0 text-xs text-token-description-foreground">
                  <InboxMessageSender item={item} onOpenChat={context.onOpenSession} />
                </div>
              )}
              {parts.editor ?? (
                <div className="text-sm text-token-foreground/85">
                  <InboxMessageDocument item={item} />
                </div>
              )}
              {parts.strip ? (
                <div className="border-t border-token-border/60 pt-2">{parts.strip}</div>
              ) : null}
              {parts.actions || parts.messageActions ? (
                <div className="flex items-center gap-0.5">
                  {parts.messageActions}
                  <div className="min-w-0 flex-1">{parts.actions}</div>
                </div>
              ) : null}
            </div>
          ))
        : null}
    </li>
  );
}

/** A batch's name, written in place. Leaving the field keeps what it says; Escape does not. */
function BatchNameInput({
  name,
  onDone,
}: {
  readonly name: string;
  readonly onDone: (name: string | null) => void;
}) {
  const intl = useIntl();
  const [value, setValue] = useState(name);
  const finish = (next: string) => {
    const trimmed = next.trim();
    onDone(trimmed && trimmed !== name ? trimmed : null);
  };
  return (
    <input
      autoFocus
      value={value}
      maxLength={MAX_INBOX_BATCH_NAME_CHARS}
      aria-label={intl.formatMessage({
        id: "inbox.followUpsView.batchName",
        defaultMessage: "Batch name",
      })}
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setValue(event.target.value)}
      onBlur={(event) => finish(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter") event.currentTarget.blur();
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onDone(null);
        }
      }}
      className="h-6 min-w-0 flex-1 rounded-md border border-token-focus-border bg-token-input-background px-1.5 text-sm font-medium text-token-input-foreground outline-none"
    />
  );
}

const DROP_RING = "outline-2 -outline-offset-1 outline-token-focus-border";

/**
 * Follow-ups one change can finish, decided as one: its start hands every member to the same
 * chat, and each stays its own Page that can be read, taken out or decided by itself.
 */
function FollowUpBatch({
  group,
  startsItself,
  context,
}: {
  readonly group: FollowUpBatchGroup;
  /** Whether the reader lets Nodex start it without asking. */
  readonly startsItself: boolean;
  readonly context: FollowUpsContext;
}) {
  const intl = useIntl();
  const contentId = useId();
  const [open, setOpen] = useState(true);
  const { batch, items, elsewhere } = group;
  const { actions, arranging } = context;
  const draft = context.batchDrafts[batch.batchId] ?? null;
  const setDraft = (next: InboxDispatchDraft | null) =>
    context.onBatchDraftChange(batch.batchId, next);
  const pageIds = batch.members.map(({ pageId }) => pageId);
  const naming = arranging.naming === batch.batchId;
  const { setNodeRef, isOver, active } = useDroppable({
    id: `batch:${batch.batchId}`,
    data: { target: { kind: "batch", group } satisfies DropTarget },
    disabled: !batchTakes(group, [...context.dragging]),
  });
  const receives = isOver && active !== null && !items.some((item) => item.pageId === active.id);
  const presentation = describeInboxAction(
    batch.action,
    { targetProjectName: batch.targetProjectName, chat: batch.chat },
    intl,
  );
  const targetProjectId = batch.action.type === "new_chat" ? batch.action.projectId : null;
  const more = intl.formatMessage({
    id: "inbox.followUpsView.batchActions",
    defaultMessage: "Batch actions",
  });
  return (
    <section
      ref={setNodeRef}
      data-testid="follow-up-batch"
      data-batch-id={batch.batchId}
      aria-label={batch.name}
      className={cn(
        "group/batch flex flex-col rounded-2xl border border-token-border p-1",
        receives && DROP_RING,
      )}
    >
      <div className="flex min-h-8 items-center gap-1 pr-0.5">
        <NodexButton
          size="icon-xs"
          variant="ghost"
          aria-expanded={open}
          aria-controls={contentId}
          aria-label={
            open
              ? intl.formatMessage({
                  id: "inbox.followUpsView.collapse",
                  defaultMessage: "Collapse batch",
                })
              : intl.formatMessage({
                  id: "inbox.followUpsView.expand",
                  defaultMessage: "Expand batch",
                })
          }
          onClick={() => setOpen((current) => !current)}
          className="mx-0.5 shrink-0 text-token-description-foreground aria-expanded:not-hover:bg-transparent"
        >
          <ChevronRightIcon
            className={cn("icon-2xs transition-transform duration-150", open && "rotate-90")}
          />
        </NodexButton>
        {naming ? (
          <BatchNameInput
            name={batch.name}
            onDone={(name) => {
              arranging.onNamingChange(null);
              if (name) void actions.renameBatch(batch.batchId, name);
            }}
          />
        ) : (
          <h3 className="flex min-w-0 flex-1 items-baseline gap-1.5 text-sm font-medium text-token-foreground">
            <span className="truncate">{batch.name}</span>
            <span className="shrink-0 font-normal text-token-text-tertiary tabular-nums">
              {batch.members.length}
            </span>
          </h3>
        )}
        <span className="hidden shrink-0 items-center gap-0.5 group-hover/batch:flex group-has-data-popup-open/batch:flex">
          <SnoozeMenu onChoose={(until) => void actions.snooze(pageIds, until)} />
          <InboxIconAction
            label={intl.formatMessage({
              id: "inbox.followUpsView.markAllDone",
              defaultMessage: "Mark all done",
            })}
            icon={CheckmarkIcon}
            onClick={() => void actions.setState(pageIds, "done")}
          />
        </span>
        <NodexDropdownMenu
          align="end"
          triggerTooltipContent={more}
          triggerButton={
            <NodexButton
              size="icon-xs"
              variant="ghost"
              aria-label={more}
              className="shrink-0 text-token-description-foreground hover:text-token-foreground"
            >
              <AutomationMoreIcon className="icon-xs" />
            </NodexButton>
          }
        >
          <NodexDropdownItem
            leftSlot={<DispatchIcon className="icon-xs" />}
            onSelect={() =>
              setDraft({
                ...draftFromAction(batch.action, batch.name),
                chat: batch.chat,
                basis: batch.members,
              })
            }
          >
            <FormattedMessage
              id="inbox.inboxMessage.handleManually"
              defaultMessage="Handle manually"
            />
          </NodexDropdownItem>
          <NodexDropdownItem
            leftSlot={<TodoIcon className="icon-xs" />}
            onSelect={() => void actions.keep(pageIds)}
          >
            {intl.formatMessage(INBOX_HOLD_LABELS.todo)}
          </NodexDropdownItem>
          <NodexDropdownSeparator />
          <NodexDropdownItem
            leftSlot={<EditIcon className="icon-xs" />}
            onSelect={() => arranging.onNamingChange(batch.batchId)}
          >
            <FormattedMessage id="inbox.followUpsView.rename" defaultMessage="Rename" />
          </NodexDropdownItem>
          <NodexDropdownItem
            leftSlot={<CloseIcon className="icon-xs" />}
            onSelect={() => arranging.move(pageIds, { kind: "ungrouped" })}
          >
            <FormattedMessage id="inbox.followUpsView.ungroup" defaultMessage="Ungroup" />
          </NodexDropdownItem>
        </NodexDropdownMenu>
        {draft ? null : (
          <span className="flex max-w-56 min-w-0 shrink-0">
            <Decision
              label={presentation.verb}
              target={presentation.target}
              why={
                <>
                  <span>{batch.action.prompt}</span>
                  {batch.producedBy ? (
                    <span className="text-token-description-foreground">
                      <FormattedMessage
                        id="inbox.inboxTriage.suggestedBy"
                        defaultMessage="Suggested by"
                      />{" "}
                      {batch.producedBy}
                    </span>
                  ) : null}
                </>
              }
              icon={INBOX_ACTION_ICONS[batch.action.type]}
              variant="outline"
              onClick={() =>
                void actions.dispatch(pageIds, batch.action, batch.members, batch.chat)
              }
            />
          </span>
        )}
      </div>
      {batch.rationale || startsItself ? (
        <div className="flex flex-col gap-1 pr-2 pb-1 pl-8 text-xs text-token-description-foreground">
          {batch.rationale ? <p className="text-pretty">{batch.rationale}</p> : null}
          {startsItself ? (
            <p className="flex items-center gap-1">
              <ClockIcon className="icon-2xs shrink-0" />
              <FormattedMessage
                id="inbox.followUpsView.startsItself"
                defaultMessage="Nodex starts this once its Agent has usage to spare"
              />
            </p>
          ) : null}
        </div>
      ) : null}
      {draft ? (
        <div className="px-2 pb-2">
          <InboxDispatchEditor
            embedded
            initial={draft}
            projects={context.projects}
            agents={context.agents}
            inboxProjectId={targetProjectId}
            assigned={inboxAssignedAgent(items)}
            onCancel={() => setDraft(null)}
            onSubmit={async (action, chat) => {
              // Members may have come or gone since the editor opened; it sends the ones it showed.
              const basis = draft.basis ?? batch.members;
              // A refused start brings the batch back with what was written for it.
              setDraft(draftAsSent(draft, action, chat));
              const done = await actions.dispatch(
                basis.map(({ pageId }) => pageId),
                action,
                basis,
                chat,
              );
              if (done) setDraft(null);
              return done;
            }}
          />
        </div>
      ) : null}
      {open ? (
        <ul id={contentId} className="flex flex-col">
          {items.map((item) => (
            <FollowUpRow
              key={item.pageId}
              item={item}
              // The batch already names where its work goes; only a row from elsewhere says so.
              project={
                item.scope.kind === "project" && item.scope.projectId === targetProjectId
                  ? null
                  : context.projectLabel(item)
              }
              context={context}
            />
          ))}
          {elsewhere > 0 ? (
            <li className="px-8 py-1.5 text-xs text-token-description-foreground">
              <FormattedMessage
                id="inbox.followUpsView.elsewhere"
                defaultMessage="{count, plural, one {# more in another Project} other {# more in other Projects}}"
                values={{ count: elsewhere }}
              />
            </li>
          ) : null}
        </ul>
      ) : null}
    </section>
  );
}

function SectionHeading({
  label,
  count,
  children,
}: {
  readonly label: string;
  readonly count: number;
  readonly children?: ReactNode;
}) {
  return (
    <div className="flex min-h-7 items-center gap-1.5 pr-1.5 pl-2.5">
      <h3 className="text-xs font-medium text-token-description-foreground">{label}</h3>
      <span className="flex-1 text-xs text-token-text-tertiary tabular-nums">{count}</span>
      {children}
    </div>
  );
}

/** Follow-ups in no batch, and where one dragged out of a batch lands. */
function LooseFollowUps({
  items,
  groupable,
  groups,
  context,
}: {
  readonly items: readonly InboxItem[];
  /** What `Group` asks Nodex about; empty when there is nothing it could do. */
  readonly groupable: readonly InboxPageBasis[];
  /** Whether Nodex groups new follow-ups on its own. */
  readonly groups: boolean;
  readonly context: FollowUpsContext;
}) {
  const intl = useIntl();
  const { setNodeRef, isOver, active } = useDroppable({
    id: "loose",
    data: { target: { kind: "loose" } satisfies DropTarget },
  });
  const receives = isOver && active !== null && !items.some((item) => item.pageId === active.id);
  if (items.length === 0 && context.dragging.size === 0) return null;
  const label = intl.formatMessage({
    id: "inbox.followUpsView.loose",
    defaultMessage: "Not in a batch",
  });
  return (
    <section
      ref={setNodeRef}
      aria-label={label}
      className={cn("flex flex-col rounded-2xl p-1", receives && DROP_RING)}
    >
      <SectionHeading label={label} count={items.length}>
        {groupable.length > 0 ? (
          <NodexTooltip
            side="top"
            tooltipContent={intl.formatMessage({
              id: "inbox.followUpsView.groupHint",
              defaultMessage:
                "Nodex groups what one change can finish, whichever chats noticed it, and finds what is fixed or reported twice",
            })}
          >
            <NodexButton
              size="xs"
              variant="ghost"
              className="gap-1.5 text-token-text-secondary"
              onClick={() => void context.actions.groupFollowUps(groupable)}
            >
              <NodexMarkGlyph className="icon-xs" />
              <FormattedMessage id="inbox.followUpsView.group" defaultMessage="Group" />
            </NodexButton>
          </NodexTooltip>
        ) : null}
      </SectionHeading>
      {items.length > 0 ? (
        <ul className="flex flex-col">
          {items.map((item) => (
            <FollowUpRow
              key={item.pageId}
              item={item}
              note={
                item.suggestionState === "failed"
                  ? (item.suggestionError ??
                    intl.formatMessage({
                      id: "inbox.inboxPresentation.noSuggestion",
                      defaultMessage: "No suggestion was produced",
                    }))
                  : null
              }
              project={context.projectLabel(item)}
              context={context}
            />
          ))}
        </ul>
      ) : null}
      {groups && items.some((item) => item.suggestionState === "waiting") ? (
        <p className="px-8 py-1 text-xs text-token-description-foreground">
          <FormattedMessage
            id="inbox.followUpsView.groupsItself"
            defaultMessage="Nodex groups these once five are waiting, or after a day."
          />
        </p>
      ) : null}
    </section>
  );
}

function NewBatchTarget() {
  const { setNodeRef, isOver } = useDroppable({
    id: "new-batch",
    data: { target: { kind: "new_batch" } satisfies DropTarget },
  });
  return (
    <div
      ref={setNodeRef}
      className={cn(
        "rounded-full border border-dashed border-token-border bg-token-main-surface-primary px-5 py-2 text-sm text-token-text-secondary shadow-lg",
        isOver && "border-solid border-token-focus-border text-token-foreground",
      )}
    >
      <FormattedMessage id="inbox.followUpsView.dropForNew" defaultMessage="New batch" />
    </div>
  );
}

/**
 * What Agents noticed while they did other work, laid out by what one change can finish. Nodex
 * proposes the batches and only adds to them afterwards; the reader arranges them by dragging, from
 * a row's menu or for a selection, and starts each as one chat.
 */
export function FollowUpsView({
  sections,
  nodexGroups,
  nodexStarts,
  suggestionsOffered,
  ...shared
}: {
  readonly sections: FollowUpSections;
  /** Whether Nodex groups new follow-ups on its own. */
  readonly nodexGroups: boolean;
  /** Whether the reader lets Nodex start batches without asking. */
  readonly nodexStarts: boolean;
  readonly suggestionsOffered: boolean;
} & Omit<
  FollowUpsContext,
  "nowMs" | "dragging" | "oneProject" | "batchDrafts" | "onBatchDraftChange"
>) {
  const intl = useIntl();
  const nowMs = useInboxClock();
  const [dragged, setDragged] = useState<readonly InboxItem[]>([]);
  // Kept here, because a batch leaves the view while its start is on its way.
  const [batchDrafts, setBatchDrafts] = useState<FollowUpsContext["batchDrafts"]>({});
  const sensors = useSensors(
    useSensor(ContinuousPointerSensor, {
      activationConstraint: { distance: DRAG_ACTIVATION_PX },
    }),
  );
  const { batches, finished, loose } = sections;
  const items = [...batches.flatMap((group) => group.items), ...finished, ...loose];
  if (items.length === 0)
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
        <p className="text-base font-medium text-token-foreground">
          <FormattedMessage id="inbox.followUpsView.empty" defaultMessage="No follow-ups waiting" />
        </p>
        <p className="max-w-sm text-sm text-balance text-token-description-foreground">
          <FormattedMessage
            id="inbox.followUpsView.emptyHint"
            defaultMessage="What Agents notice while they work on something else waits here, grouped by what one change can finish. It never counts toward your Inbox."
          />
        </p>
      </div>
    );
  const context: FollowUpsContext = {
    ...shared,
    nowMs,
    batchDrafts,
    onBatchDraftChange: (batchId, draft) =>
      setBatchDrafts((current) => ({ ...current, [batchId]: draft })),
    oneProject: new Set(items.map(({ scope }) => inboxScopeProjectId(scope))).size === 1,
    dragging: new Set(dragged.map((item) => item.pageId)),
  };
  const drop = ({ over }: DragEndEvent) => {
    const target = over?.data.current?.target as DropTarget | undefined;
    const moved = dragged;
    setDragged([]);
    if (!target || moved.length === 0) return;
    if (target.kind === "new_batch") {
      shared.arranging.gather(moved);
      return;
    }
    const batchId = target.kind === "batch" ? target.group.batch.batchId : null;
    // Rows dropped where they already are stay as they were.
    const pageIds = moved
      .filter((item) => (item.batch?.batchId ?? null) !== batchId)
      .map((item) => item.pageId);
    shared.arranging.move(pageIds, batchId ? { kind: "batch", batchId } : { kind: "ungrouped" });
  };
  const finishedMoves = inboxConfirmableMoves(finished, nowMs);
  const finishedLabel = intl.formatMessage({
    id: "inbox.followUpsView.finished",
    defaultMessage: "Nothing left to do",
  });
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={pointerWithin}
      onDragStart={({ active }) => {
        const own = items.find((item) => item.pageId === active.id);
        if (!own) return;
        // Dragging one of the selected rows takes all of them along.
        setDragged(
          shared.selected.has(inboxRowKey(own))
            ? items.filter((item) => shared.selected.has(inboxRowKey(item)))
            : [own],
        );
      }}
      onDragEnd={drop}
      onDragCancel={() => setDragged([])}
    >
      <div
        className={cn(
          "@container/follow-ups flex flex-col gap-3",
          // A drag aims at batches; the rows it passes over offer nothing.
          dragged.length > 0 && "pointer-events-none",
        )}
      >
        {batches.map((group) => (
          <FollowUpBatch
            key={group.batch.batchId}
            group={group}
            startsItself={nodexStarts && group.startsItself}
            context={context}
          />
        ))}
        {finished.length > 0 ? (
          <section aria-label={finishedLabel} className="flex flex-col p-1">
            <SectionHeading label={finishedLabel} count={finished.length}>
              {finishedMoves.length > 0 ? (
                <NodexButton
                  size="xs"
                  variant="outline"
                  className="gap-1.5"
                  onClick={() => shared.onConfirm(finishedMoves)}
                >
                  <CheckmarkIcon className="icon-xs" />
                  <FormattedMessage
                    id="inbox.followUpsView.markFinishedDone"
                    defaultMessage="{count, plural, one {Mark done} other {Mark # done}}"
                    values={{ count: finishedMoves.length }}
                  />
                </NodexButton>
              ) : null}
            </SectionHeading>
            <ul className="flex flex-col">
              {finished.map((item) => (
                <FollowUpRow
                  key={item.pageId}
                  item={item}
                  note={item.proposal?.rationale ?? item.proposal?.summary}
                  project={context.projectLabel(item)}
                  context={context}
                />
              ))}
            </ul>
          </section>
        ) : null}
        <LooseFollowUps
          items={loose}
          groupable={suggestionsOffered ? groupableFollowUps(sections) : []}
          groups={nodexGroups}
          context={context}
        />
      </div>
      {dragged.length > 0 ? (
        <div
          className={cn(
            // At the foot of the view, clear of the last row and of the selection bar.
            "pointer-events-none sticky z-10 mt-auto flex h-0 items-end justify-center",
            shared.selected.size > 0 ? "bottom-16" : "bottom-4",
          )}
        >
          <NewBatchTarget />
        </div>
      ) : null}
      {createPortal(
        <DragOverlay
          dropAnimation={null}
          modifiers={[snapCenterToCursor]}
          className="pointer-events-none"
          style={{ width: "max-content", height: "auto" }}
        >
          {dragged[0] ? (
            <div className="max-w-72 truncate rounded-lg border border-token-border bg-token-main-surface-primary px-3 py-1.5 text-sm text-token-foreground shadow-lg">
              {dragged.length === 1
                ? dragged[0].title
                : intl.formatMessage(
                    {
                      id: "inbox.followUpsView.dragging",
                      defaultMessage: "{count} follow-ups",
                    },
                    { count: dragged.length },
                  )}
            </div>
          ) : null}
        </DragOverlay>,
        document.body,
      )}
    </DndContext>
  );
}
