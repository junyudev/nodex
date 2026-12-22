import { FormattedMessage, useIntl, type MessageDescriptor, defineMessage } from "@/lib/i18n";
import { useExecutionHold } from "@/lib/execution-holds-runtime";
import { isRemoteSpace } from "@/lib/renderer-space";
import { InboxActivity, InboxActivityFilters } from "./inbox-activity";
import { InboxProblemRow } from "./inbox-problem-row";
import {
  SpaceExecutionPause,
  SpaceExecutionResume,
} from "@/components/workbench/execution-hold-controls";
import { useInboxClock } from "./use-inbox-clock";
import { consumeInboxEntryOpen, useInboxEntryOpen } from "../../lib/inbox-entry-navigation";
import { InboxTurnRow } from "./inbox-turn-row";
import { useReviewDecisions } from "@/lib/page-accept-undo";
import { decisionOnTurn } from "@/lib/review-decision";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  inboxNewChatAction,
  inboxRowKey,
  inboxScopeKey,
  inboxScopeProjectId,
  isSettleableTurnReason,
  type InboxItem,
  type InboxScope,
  type ActivityFilter,
  type InboxSendInput,
} from "../../../shared/inbox";
import { inboxAssignedAgent } from "../../../shared/inbox-assignment";
import {
  inboxSuggestionPolicy,
  inboxSuggestionsOffered,
} from "../../../shared/inbox-suggestion-policy";
import type { Project } from "../../../shared/types";
import { messageTextOf } from "../../../shared/message-content";
import { extractMarkdownText } from "../../../shared/nodex-markdown";
import {
  NoteIcon,
  TodoIcon,
  BoardIcon,
  AerialViewIcon,
  CheckmarkIcon,
  ClockIcon,
  CloseIcon,
  DeleteIcon,
  DispatchIcon,
  ListLayoutIcon,
  InboxIcon,
  MoreActionsIcon,
  NewChatIcon,
  RefreshIcon,
} from "@/components/shared/icons";
import { useApplicationPending } from "@/bootstrap/application-surface";
import { NodexButton } from "@/components/ui/button";
import {
  NodexDropdownItem,
  NodexDropdownMenu,
  NodexDropdownSeparator,
} from "@/components/ui/dropdown";
import { NodexTooltip } from "@/components/ui/tooltip";
import {
  SURFACE_TOOLBAR_ROW_CLASS,
  surfaceViewPillClassName,
} from "@/components/workbench/surface-toolbar";
import { AERIAL_VIEW_TITLE } from "@/lib/workbench-panel-actions";
import { ToolbarIconButton } from "@/components/workbench/workbench-panel-controls";
import {
  TOOLBAR_BUTTON_BASE_CLASS,
  TOOLBAR_BUTTON_GHOST_CLASS,
} from "@/lib/workbench-toolbar-control-styles";
import { useRowFolds } from "@/lib/use-row-folds";
import { usePageChatActivitySummaries } from "@/lib/use-page-chat-activity-summaries";
import { cn } from "@/lib/utils";
import { ThreadTimestampSeparator } from "@/features/local-conversation/view/shared/thread-timestamp-separator";
import { captureStartLabel, captureStartRequest } from "./inbox-capture-card";
import { InboxComposer } from "./inbox-composer";
import {
  InboxDispatchEditor,
  draftAsSent,
  draftFromAction,
  type InboxDispatchDraft,
} from "./inbox-dispatch-editor";
import { InboxDeleteDialog, type InboxDeleteRequest } from "./inbox-delete-dialog";
import { InboxIconAction } from "./inbox-icon-action";
import { InboxImportantBar } from "./inbox-important";
import { InboxMessage, InboxMessageMenu } from "./inbox-message";
import { followUpHandoffAction } from "./follow-ups";
import { INBOX_EASE_OUT, InboxStreamItem } from "./inbox-stream-item";
import {
  inboxChatPageIds,
  inboxBuriedImportant,
  inboxRowProject,
  inboxTimestampSeparators,
  INBOX_HOLD_LABELS,
  inboxRowAction,
  type InboxOutcomeTarget,
  type InboxRowEdit,
  type InboxRowOffers,
} from "./inbox-presentation";
import {
  describeInboxMoveBreakdown,
  inboxConfirmableMoves,
  inboxUnadvisedRows,
  type InboxConfirmableMove,
  type InboxMoveVerb,
} from "./inbox-tidy";
import {
  InboxNodexBar,
  InboxNodexProgress,
  InboxNodexTrigger,
  INBOX_FLOATING_BAR_CLASS,
  NodexMarkGlyph,
} from "./inbox-nodex-bar";
import { useInboxTidy } from "./use-inbox-tidy";
import { useInboxAgents, type InboxAgents } from "./inbox-agent-picker";
import { InboxAgentsPopover } from "./inbox-agents-popover";
import { InboxPlanningSummary } from "./inbox-planning-summary";
import { InboxProjectLabel } from "./inbox-project-label";
import { InboxSuggestionPauseNotice } from "./inbox-suggestion-pause-notice";
import { InboxTriage } from "./inbox-triage";
import { InboxCaptureRecovery } from "./inbox-capture-recovery";
import { useInboxCapture, useInboxSending } from "./use-inbox-capture";
import { useInboxImageAccess } from "./use-inbox-image-access";
import { useInboxJump, useInboxMessagesInView } from "./use-inbox-important";
import { useInboxActions } from "./use-inbox-actions";
import { useOpenInboxNotes } from "./use-open-inbox-notes";
import { useAutomationsQuery } from "@/lib/use-automations-query";
import { useInboxDepartures } from "./use-inbox-departures";
import { placeInStream, sentInboxItem, waitsInInbox } from "./inbox-intents";
import {
  useInboxActivity,
  useInboxSnooze,
  useInboxStream,
  useInboxSummary,
  useShowPagesBesideNewChat,
} from "./use-inbox";
import { SnoozeMenu } from "@/components/shared/snooze-menu";
import { InboxSnoozeView } from "./inbox-snooze-view";
import { INBOX_STICK_TO_BOTTOM_PX, type InboxView } from "./inbox-viewport";
import { initialInboxPlace, initiallyFollowsInbox, useInboxViewport } from "./use-inbox-viewport";

/**
 * The Inbox holds what needs the reader now, Snoozed what they set aside to need them again, and
 * Activity what was handled or done.
 */
const INBOX_VIEWS = {
  inbox: {
    label: defineMessage({ id: "inbox.inboxRoute.inbox", defaultMessage: "Inbox" }),
    icon: InboxIcon,
  },
  snoozed: {
    label: defineMessage({ id: "inbox.inboxRoute.snoozed", defaultMessage: "Snoozed" }),
    icon: ClockIcon,
  },
  activity: {
    label: defineMessage({ id: "inbox.inboxRoute.activity", defaultMessage: "Activity" }),
    icon: ListLayoutIcon,
  },
} as const satisfies Record<InboxView, { label: MessageDescriptor; icon: unknown }>;

/**
 * How the header gives way as its tab narrows: first its tools gather into a menu, then the other
 * views show only their glyphs and counts, and last the current view does too, so the reader sees
 * where they are for as long as there is room. Inbox settings and a paused Space stay in view.
 */
const INBOX_HEADER_FOLDS = ["fold-tools", "fold-other-views", "fold-current-view"] as const;

/**
 * When a view's name folds, by whether the view is current: how many folds the header needs by
 * then, and its pill, name and count after; whole class names, for Tailwind.
 */
const VIEW_FOLD = {
  current: {
    folds: INBOX_HEADER_FOLDS.indexOf("fold-current-view") + 1,
    pill: "group-data-fold-current-view/inbox-header:px-2",
    name: "group-data-fold-current-view/inbox-header:sr-only",
    count: "group-data-fold-current-view/inbox-header:ml-1",
  },
  other: {
    folds: INBOX_HEADER_FOLDS.indexOf("fold-other-views") + 1,
    pill: "group-data-fold-other-views/inbox-header:px-2",
    name: "group-data-fold-other-views/inbox-header:sr-only",
    count: "group-data-fold-other-views/inbox-header:ml-1",
  },
} as const;

export interface InboxRouteProps {
  /**
   * Which Inbox to show. Each is the Home tab of its Scene: the Library Inbox of its own Scene,
   * a Project's Inbox of that Project's.
   */
  readonly scope: InboxScope;
  readonly windowSessionId: string;
  readonly projects: readonly Project[];
  readonly onOpenSession: (sessionId: string) => void;
  /** Opens a Project's own Inbox, from a row of it in the all-Projects Inbox. */
  readonly onOpenProject?: (projectId: string) => void;
  /** Opens an automation in Automations, from a run of it waiting here. */
  readonly onOpenAutomation?: (automationId: string) => void;
  readonly onOpenPage: (pageId: string) => void;
  readonly onOpenDatabase: (databaseId: string) => void;
  readonly onOpenSettings: () => void;
  /** Opens Customize → Instructions, where this desktop's Agents are customized. */
  readonly onOpenInstructions?: () => void;
  readonly onOpenGitHubSettings: () => void;
  readonly onOpenAgents: () => void;
  /** Whether this Inbox is the visible surface; only then does its first load hold startup. */
  readonly visible?: boolean;
}

function InboxHeader({
  view,
  inboxCount,
  snoozedCount,
  databaseId,
  databaseLabel,
  agents,
  onViewChange,
  onOpenAgents,
  onOpenDatabase,
  onOpenNotes,
  onOpenSettings,
  onOpenInstructions,
}: {
  readonly view: InboxView;
  readonly inboxCount: number;
  /** Messages set aside; they wait outside the Inbox's own count. */
  readonly snoozedCount: number;
  readonly databaseId: string | null;
  /** What the Database button opens: the Inbox's own Database or the Project's Board. */
  readonly databaseLabel: string;
  readonly agents: InboxAgents;
  readonly onViewChange: (view: InboxView) => void;
  readonly onOpenAgents: () => void;
  readonly onOpenDatabase: (databaseId: string) => void;
  /** Opens where this Inbox's saved notes live, beside the Board its todos go to. */
  readonly onOpenNotes: () => void;
  readonly onOpenSettings: () => void;
  readonly onOpenInstructions?: () => void;
}) {
  const intl = useIntl();
  const headerRef = useRef<HTMLElement>(null);
  const viewsRef = useRef<HTMLDivElement>(null);
  const folded = useRowFolds(headerRef, viewsRef, INBOX_HEADER_FOLDS);
  // The Agents at a glance, then where decided messages go: todos to the Board, notes to Notes.
  // Inline while they fit, gathered into the menu once the header folds them.
  const tools = [
    {
      id: "aerial",
      label: intl.formatMessage(AERIAL_VIEW_TITLE),
      Icon: AerialViewIcon,
      open: onOpenAgents,
    },
    ...(databaseId
      ? [
          {
            id: "database",
            label: databaseLabel,
            Icon: BoardIcon,
            open: () => onOpenDatabase(databaseId),
          },
        ]
      : []),
    {
      id: "notes",
      label: intl.formatMessage({ id: "inbox.inboxRoute.openNotes", defaultMessage: "Open Notes" }),
      Icon: NoteIcon,
      open: onOpenNotes,
    },
  ];
  const { paused } = useExecutionHold({ kind: "space" });
  const moreLabel = intl.formatMessage({
    id: "inbox.inboxRoute.moreActions",
    defaultMessage: "More actions",
  });
  return (
    // An Inbox is its Scene's Home tab, so it tops the tab like a Board's views do.
    <header
      ref={headerRef}
      className={cn(SURFACE_TOOLBAR_ROW_CLASS, "group/inbox-header shrink-0")}
    >
      <div
        ref={viewsRef}
        role="tablist"
        aria-label={intl.formatMessage({
          id: "inbox.inboxRoute.inboxView",
          defaultMessage: "Inbox view",
        })}
        // As tall as the row and inset at its ends, so a scrolling tab list keeps focus rings whole.
        className="hide-scrollbar -ml-1.5 flex min-w-0 flex-1 items-center self-stretch overflow-x-auto px-0.5"
      >
        {(["inbox", "snoozed", "activity"] as const).map((option) => {
          const ViewIcon = INBOX_VIEWS[option].icon;
          const label = intl.formatMessage(INBOX_VIEWS[option].label);
          const count = option === "inbox" ? inboxCount : option === "snoozed" ? snoozedCount : 0;
          const current = view === option;
          const viewFold = VIEW_FOLD[current ? "current" : "other"];
          return (
            // A folded view keeps its name for assistive technology and a pointer's hover.
            <NodexTooltip
              key={option}
              tooltipContent={label}
              side="bottom"
              disabled={folded < viewFold.folds}
            >
              <button
                type="button"
                role="tab"
                aria-selected={current}
                onClick={() => onViewChange(option)}
                className={cn(
                  surfaceViewPillClassName({ active: current }),
                  "mx-0.5 group-data-fold-other-views/inbox-header:mx-0",
                  viewFold.pill,
                )}
              >
                <ViewIcon className="size-4 shrink-0 text-current" />
                <span className={cn("ml-1.5", viewFold.name)}>{label}</span>
                {count > 0 ? (
                  <span
                    className={cn(
                      "ml-1.5 font-normal text-token-text-tertiary tabular-nums",
                      viewFold.count,
                    )}
                  >
                    {count}
                  </span>
                ) : null}
              </button>
            </NodexTooltip>
          );
        })}
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        <SpaceExecutionResume />
        <div className="flex items-center gap-0.5 group-data-fold-tools/inbox-header:hidden">
          <SpaceExecutionPause />
          {tools.map(({ id, label, Icon, open }) => (
            <ToolbarIconButton key={id} label={label} onClick={open}>
              <Icon className="icon-sm" />
            </ToolbarIconButton>
          ))}
        </div>
        <NodexDropdownMenu
          align="end"
          side="bottom"
          triggerTooltipContent={moreLabel}
          triggerTooltipSide="bottom"
          triggerButton={
            <button
              type="button"
              aria-label={moreLabel}
              className={cn(
                TOOLBAR_BUTTON_BASE_CLASS,
                TOOLBAR_BUTTON_GHOST_CLASS,
                "hidden group-data-fold-tools/inbox-header:flex",
              )}
            >
              <MoreActionsIcon className="icon-sm" />
            </button>
          }
        >
          {tools.map(({ id, label, Icon, open }) => (
            <NodexDropdownItem key={id} leftSlot={<Icon className="icon-xs" />} onSelect={open}>
              {label}
            </NodexDropdownItem>
          ))}
          {!paused ? (
            <>
              <NodexDropdownSeparator />
              <SpaceExecutionPause item />
            </>
          ) : null}
        </NodexDropdownMenu>
        {!isRemoteSpace() ? (
          <InboxAgentsPopover
            agents={agents}
            onOpenSettings={onOpenSettings}
            onOpenInstructions={onOpenInstructions}
          />
        ) : null}
      </div>
    </header>
  );
}

function EmptyState({
  everUsed,
  projectName,
  planning,
}: {
  readonly everUsed: boolean;
  /** Set for a Project's Inbox. */
  readonly projectName: string | null;
  /** How the Inbox plans the next messages, beneath an empty Inbox. */
  readonly planning: ReactNode;
}) {
  const intl = useIntl();
  if (!everUsed) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-5 px-6 py-6">
        <div className="flex flex-col items-center gap-2 text-center">
          <p className="text-base font-medium text-token-foreground">
            {projectName
              ? intl.formatMessage(
                  {
                    id: "inbox.inboxRoute.nothingInValueYet",
                    defaultMessage: "Nothing in {value1} yet",
                  },
                  { value1: projectName },
                )
              : intl.formatMessage({
                  id: "inbox.inboxRoute.nothingInYourInboxYet",
                  defaultMessage: "Nothing in your Inbox yet",
                })}
          </p>
          <p className="max-w-sm text-sm text-balance text-token-description-foreground">
            {projectName
              ? intl.formatMessage({
                  id: "inbox.inboxRoute.dropThoughtsTodosAndQuestions",
                  defaultMessage:
                    "Drop thoughts, todos, and questions about this Project. Each becomes a Page on its Board, and Nodex suggests what to do with it.",
                })
              : intl.formatMessage({
                  id: "inbox.inboxRoute.dropAThoughtATodo",
                  defaultMessage:
                    "Drop a thought, a todo, or a question. Review a suggestion or decide where it goes.",
                })}
          </p>
        </div>
        {planning}
      </div>
    );
  }
  return (
    <motion.div
      data-testid="inbox-zero"
      initial={{ opacity: 0, scale: 0.97 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ duration: 0.35, ease: INBOX_EASE_OUT }}
      className="flex flex-1 flex-col items-center justify-center gap-5 px-6 py-6"
    >
      <div className="flex flex-col items-center gap-3 text-center">
        <motion.span
          initial={{ scale: 0.6, rotate: -12 }}
          animate={{ scale: 1, rotate: 0 }}
          transition={{ type: "spring", stiffness: 420, damping: 22, delay: 0.08 }}
          className="flex size-10 items-center justify-center rounded-full bg-token-foreground/[0.05] text-token-foreground"
        >
          <CheckmarkIcon className="icon-sm" />
        </motion.span>
        <div className="flex flex-col gap-1">
          <p className="text-base font-medium text-token-foreground">
            <FormattedMessage id="inbox.inboxRoute.allClear" defaultMessage="All clear" />
          </p>
          <p className="text-sm text-token-description-foreground">
            <FormattedMessage
              id="inbox.inboxRoute.everythingYouDroppedHereHas"
              defaultMessage="Everything you dropped here has somewhere to be."
            />
          </p>
        </div>
      </div>
      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.25, duration: 0.4, ease: INBOX_EASE_OUT }}
        className="flex w-full justify-center"
      >
        {planning}
      </motion.div>
    </motion.div>
  );
}

/** Groups share one suggestion; it renders on the newest message in the group. */
/** The Inbox's row edits with one row's replaced, or dropped when it has none. */
function withRowEdit(
  edits: Readonly<Record<string, InboxRowEdit>>,
  pageId: string,
  edit: InboxRowEdit | null,
): Readonly<Record<string, InboxRowEdit>> {
  const next = Object.fromEntries(Object.entries(edits).filter(([key]) => key !== pageId));
  return edit ? { ...next, [pageId]: edit } : next;
}

function groupAnchors(items: readonly InboxItem[]): ReadonlyMap<string, string> {
  const anchorByProposal = new Map<string, string>();
  for (const item of items) {
    const proposal = item.proposal;
    if (proposal && proposal.pageIds.length > 1)
      anchorByProposal.set(proposal.proposalId, item.pageId);
  }
  return anchorByProposal;
}

type StreamEntry =
  | { readonly kind: "time"; readonly key: string; readonly sentAtMs: number }
  | { readonly kind: "message"; readonly key: string; readonly item: InboxItem };

/** One flat keyed list, so a time separator leaves with the message it introduces. */
function streamEntries(items: readonly InboxItem[], nowMs: number): readonly StreamEntry[] {
  const separators = inboxTimestampSeparators(items, nowMs);
  return items.flatMap((item, index): StreamEntry[] => {
    const sentAtMs = separators[index];
    const key = inboxRowKey(item);
    const message: StreamEntry = { kind: "message", key, item };
    return sentAtMs == null ? [message] : [{ kind: "time", key: `time:${key}`, sentAtMs }, message];
  });
}

export function InboxRoute({
  scope,
  windowSessionId,
  projects,
  onOpenSession,
  onOpenProject,
  onOpenAutomation,
  onOpenPage,
  onOpenDatabase,
  onOpenSettings,
  onOpenInstructions,
  onOpenGitHubSettings,
  onOpenAgents,
  visible = true,
}: InboxRouteProps) {
  const intl = useIntl();
  // Keeps the automations behind waiting runs current while the Inbox shows them.
  useAutomationsQuery();
  const entryOpen = useInboxEntryOpen(scope);
  const scopeKey = inboxScopeKey(scope);
  const inboxProjectId = inboxScopeProjectId(scope);
  const projectName = inboxProjectId
    ? (projects.find((project) => project.id === inboxProjectId)?.name ??
      intl.formatMessage({ id: "inbox.inboxRoute.thisProject", defaultMessage: "this Project" }))
    : null;
  // Returning to an Inbox lands in the view, the Activity filter, and at the place, the reader
  // left.
  const [initialPlace] = useState(() => initialInboxPlace(scopeKey));
  const [view, setView] = useState<InboxView>(initialPlace.view);
  const [activityFilter, setActivityFilter] = useState<ActivityFilter>(initialPlace.activityFilter);
  const [followsInitially] = useState(() => initiallyFollowsInbox(scopeKey));
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [manualDrafts, setManualDrafts] = useState<Readonly<Record<string, InboxDispatchDraft>>>(
    {},
  );
  const [bulkDraft, setBulkDraft] = useState<InboxDispatchDraft | null>(null);
  // What the reader changed on a suggestion before deciding, by row, so confirming several rows
  // together sends each as its row shows it.
  const [rowEdits, setRowEdits] = useState<Readonly<Record<string, InboxRowEdit>>>({});
  // The kind of move whose rows are lit while the pointer rests on it in Nodex's line.
  const [highlightVerb, setHighlightVerb] = useState<InboxMoveVerb | null>(null);
  // Set while the composer addresses Nodex: an instruction for these rows, or the whole Inbox.
  const [instructing, setInstructing] = useState<{
    readonly pageIds: readonly string[] | null;
    readonly rows: string;
  } | null>(null);
  const [deleteRequest, setDeleteRequest] = useState<InboxDeleteRequest | null>(null);
  // An external navigation request changes the view before rendering it. A handled message is
  // found among the messages Activity holds.
  if (visible && entryOpen && view !== entryOpen.view) {
    setSelected(new Set());
    setBulkDraft(null);
    setView(entryOpen.view);
  }
  if (
    visible &&
    entryOpen?.view === "activity" &&
    activityFilter !== "all" &&
    activityFilter !== "messages"
  ) {
    setActivityFilter("messages");
  }
  const stream = useInboxStream(scope);
  const activity = useInboxActivity(scope, activityFilter, view === "activity");
  const snoozed = useInboxSnooze(scope, view === "snoozed");
  const summary = useInboxSummary(scope);
  // The view shown pages through its own window.
  const shown = view === "inbox" ? stream : view === "snoozed" ? snoozed : activity;
  useApplicationPending(visible && (shown.isPending || summary.isPending));
  // The Inbox's preferences arrive with the Agents they name.
  const agents = useInboxAgents();
  const settings = agents.settings;
  const showPagesBesideNewChat = useShowPagesBesideNewChat();
  // A review the reader accepted leaves at once, while its Undo is still offered.
  const reviewDecisions = useReviewDecisions();
  // A message this window sends shows from the click on, before Core has taken it in.
  const sending = useInboxSending(windowSessionId, scope);
  const streamItems = placeInStream(
    stream.items.filter((item) => !decisionOnTurn(reviewDecisions, item.turn?.turn)),
    sending.filter(waitsInInbox).map(sentInboxItem),
  );
  // A message decided here shows where it went in its place before it leaves the Inbox.
  const departures = useInboxDepartures(view === "inbox" ? streamItems : []);
  const notesPageId = summary.data?.notesPageId ?? null;
  const openNotes = useOpenInboxNotes(scope, notesPageId, onOpenPage);
  const actions = useInboxActions(
    projects,
    scope,
    windowSessionId,
    summary.data?.storeEpoch ?? null,
    view === "snoozed" ? [...stream.items, ...snoozed.items] : stream.items,
    {
      // A saved note opens where Core put it, beside this Inbox like any message's Page.
      onOpenNotes: onOpenPage,
      onOpenChat: onOpenSession,
      onDecided: (items, decision) => {
        if (view !== "inbox") return;
        // A message says where it went in its place; a Turn set aside simply leaves.
        departures.depart(
          items.filter((item) => item.rowKind === "intake"),
          decision,
        );
      },
      onReturned: departures.recall,
      onAccepted: (pageIds, decision) => {
        departures.update(pageIds, decision);
        if (
          decision.kind === "chat" &&
          decision.sessionId &&
          (decision.type === "new_chat" || decision.type === "fork_chat")
        )
          showPagesBesideNewChat({
            sessionId: decision.sessionId,
            // The Pages open as this Inbox opens them beside itself.
            pages: pageIds.map((pageId) => ({
              pageId,
              titleSnapshot: stream.items.find((item) => item.pageId === pageId)?.title,
            })),
          });
      },
    },
  );
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(followsInitially);
  const contentRef = useRef<HTMLDivElement>(null);
  // The Inbox reads like a conversation, oldest first; Activity reads newest first.
  const inboxItems = view === "inbox" ? departures.items.toReversed() : [];
  // A Nodex post about a card that no chat works on yet can start it from the post.
  const linkedChats = usePageChatActivitySummaries(inboxChatPageIds(inboxItems));
  const nowMs = useInboxClock();
  const policy = inboxSuggestionPolicy(settings, agents.providers, nowMs);
  const suggestionsOffered = !isRemoteSpace() && inboxSuggestionsOffered(policy);
  const entries = streamEntries(inboxItems, nowMs);
  const anchors = groupAnchors(inboxItems);
  const keysByPage = new Map(
    inboxItems.map((item) => [
      item.pageId,
      item.pageKey ??
        intl.formatMessage({
          id: "inbox.inboxRoute.anotherMessage",
          defaultMessage: "another message",
        }),
    ]),
  );
  // A decided row is no longer there to act on; it is selected again only if it comes back.
  const selectedItems = inboxItems.filter(
    (item) =>
      (item.rowKind === "intake" || item.rowKind === "turn") &&
      selected.has(inboxRowKey(item)) &&
      !(item.rowKind === "intake" && departures.outcomeOf(item.pageId)),
  );
  // Messages can be filed, kept and deleted together; a selection with Turns can only be
  // confirmed, set aside or advised, and settled when each one's chat only stopped.
  const selectedMessages = selectedItems.filter((item) => item.rowKind === "intake");
  const selectionIsMessages = selectedMessages.length === selectedItems.length;
  const selectionSettles =
    selectedItems.length > 0 &&
    selectedItems.every(
      (item) => isSettleableTurnReason(item.turn?.turn.reason) && item.turn?.active_chat,
    );
  const selectedMoves = inboxConfirmableMoves(selectedItems, nowMs);
  // What Nodex's line offers: every move the Inbox's advice holds, and the rows it has not seen.
  const inboxMoves = inboxConfirmableMoves(inboxItems, nowMs);
  const unadvisedCount = suggestionsOffered ? inboxUnadvisedRows(inboxItems).length : 0;
  const rowKeysOf = (moves: readonly InboxConfirmableMove[]) =>
    moves.flatMap((move) =>
      move.kind === "proposal"
        ? move.proposal.pageIds.map((pageId) => `intake:${pageId}`)
        : [inboxRowKey(move.item)],
    );
  const highlighted: ReadonlySet<string> = new Set(
    highlightVerb ? rowKeysOf(inboxMoves.filter((move) => move.verb === highlightVerb)) : [],
  );
  const chooseMoves = (verb: InboxMoveVerb | null) => {
    setHighlightVerb(null);
    setLineOpen(false);
    const chosen = inboxMoves.filter((move) => !verb || move.verb === verb);
    setSelected(new Set(rowKeysOf(chosen)));
    // What was chosen may be out of view; the earliest of it is brought into view.
    const first = chosen[0];
    if (first)
      jump.jump(
        first.kind === "proposal"
          ? (first.proposal.pageIds[0] ?? first.item.pageId)
          : first.item.pageId,
      );
  };
  // When a tidy settles, the rows Nodex can handle are selected for one confirmation.
  const tidy = useInboxTidy({
    items: stream.items,
    updatedAt: stream.updatedAt,
  });
  // Nodex's line opens from its mark in the composer, or by itself after the reader asked Nodex.
  const [lineOpen, setLineOpen] = useState(false);
  const nodexLineShown = view === "inbox" && !instructing && (tidy.active || lineOpen);
  // Opening the line at the newest rows keeps them in view above it, as new content would.
  const openLine = () => {
    const scroller = scrollRef.current;
    if (
      scroller &&
      scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < INBOX_STICK_TO_BOTTOM_PX
    )
      stickToBottomRef.current = true;
    setLineOpen(true);
  };
  // A pointer or Escape elsewhere puts the line away, as a menu would be.
  useEffect(() => {
    if (!lineOpen || tidy.active) return;
    const away = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest("[data-inbox-nodex-surface]"))
        return;
      setLineOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setLineOpen(false);
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", escape);
    };
  }, [lineOpen, tidy.active, setLineOpen]);
  const startTidy = async (instruction: string | null, pageIds: readonly string[] | null) => {
    const tidied = await actions.requestTidy(instruction, pageIds);
    if (!tidied) return false;
    stickToBottomRef.current = true;
    tidy.begin(tidied.pageIds);
    // The reader asked, so what Nodex makes of it stays in view until they act or look away.
    setLineOpen(true);
    return true;
  };
  const stopTidy = () => {
    for (const pageId of tidy.advisingPageIds) void actions.stopSuggestion(pageId);
    tidy.end();
  };
  const rowEditFor = (pageIds: readonly string[], proposalId: string) => {
    for (const pageId of pageIds) {
      const edit = rowEdits[pageId];
      if (edit?.proposalId === proposalId) return edit;
    }
    return null;
  };
  const confirm = async (moves: readonly InboxConfirmableMove[]) => {
    setHighlightVerb(null);
    setLineOpen(false);
    const { failed } = await actions.confirmMoves(moves, (proposal) => {
      const edit = rowEditFor(proposal.pageIds, proposal.proposalId);
      return edit && edit.revision === proposal.revision
        ? {
            action: inboxRowAction(proposal.action, edit),
            droppedSkillNames: edit.droppedSkillNames ?? [],
          }
        : null;
    });
    // Rows that could not be handled stay selected beside their reason, ready to try again.
    const decided = new Set<string>();
    for (const move of moves) {
      if (failed.includes(move)) continue;
      decided.add(inboxRowKey(move.item));
      if (move.kind === "proposal")
        for (const pageId of move.proposal.pageIds) decided.add(`intake:${pageId}`);
    }
    setSelected((current) => new Set([...current].filter((key) => !decided.has(key))));
  };

  const viewport = useInboxViewport({
    scopeKey,
    view,
    activityFilter,
    scrollRef,
    stickToBottomRef,
    anchorIds:
      view === "activity"
        ? activity.rows.map((row) => row.id)
        : (view === "inbox" ? stream : snoozed).items.map((item) => item.pageId),
    ready: !shown.isPending,
    hasNextPage: shown.hasNextPage,
    isFetchingNextPage: shown.isFetchingNextPage,
    fetchNextPage: shown.fetchNextPage,
  });

  // An important message out of view is pointed back to, however far back it waits, once the
  // stream it would be found in has loaded.
  const important = view === "inbox" && !stream.isPending ? (summary.data?.important ?? []) : [];
  const importantInView = useInboxMessagesInView(
    scrollRef,
    important.map((message) => message.pageId),
  );
  const buriedImportant = inboxBuriedImportant(
    important,
    summary.data?.importantCount ?? 0,
    importantInView,
  );
  const jump = useInboxJump({
    scrollRef,
    stickToBottomRef,
    hasNextPage: shown.hasNextPage,
    isFetchingNextPage: shown.isFetchingNextPage,
    fetchNextPage: shown.fetchNextPage,
  });
  const jumpToEntry = jump.jump;
  useLayoutEffect(() => {
    if (!visible || !entryOpen || view !== entryOpen.view || shown.isPending) return;
    jumpToEntry(entryOpen.pageId);
    consumeInboxEntryOpen(entryOpen);
  }, [visible, entryOpen, view, shown.isPending, jumpToEntry]);

  const following = view === "inbox" && inboxItems.length > 0;
  // While the reader is at the bottom, the Inbox follows new content like a conversation.
  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    const content = contentRef.current;
    if (!following || !scroller || !content) return;
    const follow = () => {
      if (stickToBottomRef.current) scroller.scrollTop = scroller.scrollHeight;
    };
    follow();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(follow);
    observer.observe(content);
    return () => observer.disconnect();
  }, [following]);

  const changeView = (next: InboxView) => {
    setSelected(new Set());
    setBulkDraft(null);
    setView(next);
  };
  const changeActivityFilter = (next: ActivityFilter) => {
    if (next === activityFilter) return;
    // Another filter is another timeline: it opens at its newest facts.
    viewport.followLatest("activity", next);
    setActivityFilter(next);
  };
  const toggleSelected = (rowKey: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(rowKey)) next.delete(rowKey);
      else next.add(rowKey);
      return next;
    });
  const clearSelection = () => {
    setSelected(new Set());
    setBulkDraft(null);
  };
  /** Rows that were handled are no longer selected; ones selected since then still are. */
  const deselect = (items: readonly InboxItem[]) => {
    const handled = new Set(items.map(inboxRowKey));
    setSelected((current) => new Set([...current].filter((key) => !handled.has(key))));
    setBulkDraft(null);
  };
  const send = async (intent: InboxSendInput) => {
    stickToBottomRef.current = true;
    viewport.followLatest("inbox");
    if (view !== "inbox") changeView("inbox");
    return await actions.send(intent);
  };
  const imageAccess = useInboxImageAccess(scope.kind === "project" ? scope : { kind: "library" });
  const capture = useInboxCapture({
    windowSessionId,
    scope,
    storeEpoch: summary.data?.storeEpoch ?? null,
    visiblePageIds: stream.items.map((item) => item.pageId),
    onSend: send,
  });
  const [replyFocusToken, setReplyFocusToken] = useState(0);
  const replyTo = (item: InboxItem, text?: string) => {
    capture.changeDraft((draft) => ({
      ...draft,
      // Advised words start the reply only when the reader has not begun one.
      ...(text && !draft.text.trim() ? { text } : {}),
      replyTo: {
        pageId: item.pageId,
        label: item.title,
        ...(item.turn ? { turnEpisode: item.turn.turn.episode } : {}),
      },
    }));
    setReplyFocusToken((token) => token + 1);
  };
  // The composer can address Nodex instead of the Inbox: one sentence on how to handle the whole
  // Inbox or the selected rows, which Nodex follows when it advises them again.
  const tellNodex = (pageIds: readonly string[] | null) => {
    setLineOpen(false);
    setInstructing({
      pageIds,
      rows: pageIds
        ? intl.formatMessage(
            {
              id: "inbox.inboxRoute.instructingSelected",
              defaultMessage: "{count, plural, one {the selected row} other {# selected rows}}",
            },
            { count: pageIds.length },
          )
        : intl.formatMessage({
            id: "inbox.inboxRoute.instructingInbox",
            defaultMessage: "the Inbox",
          }),
    });
    setReplyFocusToken((token) => token + 1);
  };
  const sendInstruction = async () => {
    if (!instructing) return;
    const text = capture.draft.text.trim();
    if (!text) return;
    if (!(await startTidy(text, instructing.pageIds))) return;
    capture.changeDraft((draft) => ({ ...draft, text: "" }));
    setInstructing(null);
    if (instructing.pageIds) clearSelection();
  };
  const setManualDraft = (pageId: string, draft: InboxDispatchDraft | null) =>
    setManualDrafts((current) => {
      const next = { ...current };
      if (draft) next[pageId] = draft;
      else delete next[pageId];
      return next;
    });
  const requestDelete = (items: readonly InboxItem[]) =>
    setDeleteRequest({
      items,
      preview: items.length === 1 && items[0] ? extractMarkdownText(items[0].body) : null,
    });
  const openTarget = (target: InboxOutcomeTarget) =>
    target.kind === "session" ? onOpenSession(target.sessionId) : onOpenDatabase(target.databaseId);

  // The all-Projects Inbox says which Project each row belongs to; a Project's own has no need.
  const projectLabel = (item: InboxItem) => {
    const project = inboxRowProject(item, scope, projects);
    return project ? (
      <InboxProjectLabel
        project={project}
        onOpen={onOpenProject && (() => onOpenProject(project.id))}
      />
    ) : null;
  };

  const renderMessage = (item: InboxItem) => {
    if (item.rowKind === "problem")
      return (
        <InboxProblemRow
          item={item}
          project={projectLabel(item)}
          onOpenPage={onOpenPage}
          onOpenGitHubSettings={onOpenGitHubSettings}
        />
      );
    if (item.rowKind === "turn" && item.turn) {
      const data = item.turn;
      const rowKey = inboxRowKey(item);
      return (
        <InboxTurnRow
          item={item}
          project={projectLabel(item)}
          selected={selected.has(rowKey)}
          highlighted={highlighted.has(rowKey)}
          selectionActive={selectedItems.length > 0}
          suggestionsOffered={suggestionsOffered}
          onToggleSelected={() => toggleSelected(rowKey)}
          onOpenPage={() => onOpenPage(item.pageId)}
          onOpenChat={() =>
            data.active_chat ? onOpenSession(data.active_chat.session_id) : onOpenPage(item.pageId)
          }
          onReply={(text) => replyTo(item, text)}
          onDecide={(decision, adviceId) => actions.decideTurn(item, decision, adviceId)}
          onSuggest={() => void actions.requestTidy(null, [item.pageId])}
          onStopSuggestion={() => void actions.stopSuggestion(item.pageId)}
        />
      );
    }
    const proposal = item.proposal;
    const anchor = proposal ? anchors.get(proposal.proposalId) : undefined;
    const menu = (rowOffers: InboxRowOffers, handleManually: () => void) => (
      <InboxMessageMenu
        item={item}
        rowOffers={rowOffers}
        handlers={{
          onDispatch: handleManually,
          onReturnToSource:
            item.source.kind === "agent" && item.source.sessionId
              ? (type) => {
                  if (item.source.kind !== "agent" || !item.source.sessionId) return;
                  void actions.dispatch(
                    [item.pageId],
                    followUpHandoffAction(type, item.source.sessionId),
                    [item.basis],
                  );
                }
              : undefined,
          onSuggestAgain: suggestionsOffered
            ? () =>
                void actions.requestSuggestion(
                  proposal?.pageIds ?? [item.pageId],
                  proposal?.basis ?? [item.basis],
                )
            : undefined,
          onSetDone: (done) => void actions.setState([item.pageId], done ? "done" : "open"),
          onHold: (hold) =>
            void (hold === "notes"
              ? actions.saveToNotes([item.pageId], [item.basis])
              : actions.keep([item.pageId])),
          onSetKind: (kind) => void actions.setKind(item.pageId, kind),
          onSetImportant: (marked) => void actions.setImportant(item.pageId, marked),
          onDelete: () => requestDelete([item]),
        }}
      />
    );
    return (
      <InboxTriage
        item={item}
        projects={projects}
        agents={agents}
        policy={policy}
        decided={departures.outcomeOf(item.pageId)}
        actions={actions}
        manualDraft={manualDrafts[item.pageId] ?? null}
        groupedWithKey={anchor && anchor !== item.pageId ? (keysByPage.get(anchor) ?? null) : null}
        menu={menu}
        members={(proposal?.pageIds ?? []).flatMap((pageId) => {
          const member = inboxItems.find((entry) => entry.pageId === pageId);
          return member
            ? [
                {
                  pageId,
                  label: member.pageKey ?? member.title,
                  preview: extractMarkdownText(member.body),
                  submittedAt: member.submittedAt,
                  agent: member.agent,
                },
              ]
            : [];
        })}
        onOpenPage={onOpenPage}
        onOpenSession={onOpenSession}
        onOpenAutomation={onOpenAutomation}
        onManualDraftChange={(draft) => setManualDraft(item.pageId, draft)}
        onReply={item.source.kind === "nodex" ? () => replyTo(item) : undefined}
        rowEdit={rowEdits[item.pageId] ?? null}
        onRowEditChange={(update) =>
          setRowEdits((current) =>
            withRowEdit(current, item.pageId, update(current[item.pageId] ?? null)),
          )
        }
      >
        {(triage) => (
          <InboxMessage
            item={item}
            selected={selected.has(inboxRowKey(item))}
            highlighted={highlighted.has(inboxRowKey(item))}
            selectionActive={selectedItems.length > 0}
            onToggleSelected={() => toggleSelected(inboxRowKey(item))}
            linkedChats={triage.opensChat ? null : (linkedChats.get(item.pageId) ?? null)}
            onOpenChat={onOpenSession}
            onOpenAutomation={onOpenAutomation}
            onOpenPage={() => onOpenPage(item.pageId)}
            onUnmarkImportant={() => void actions.setImportant(item.pageId, false)}
            arrivalToken={jump.arrival.pageId === item.pageId ? jump.arrival.token : null}
            project={projectLabel(item)}
            editor={triage.editor}
            messageActions={triage.messageActions}
            strip={triage.strip}
            actions={triage.actions}
          />
        )}
      </InboxTriage>
    );
  };

  const selectedPageIds = selectedItems.map((item) => item.pageId);
  // Selected messages are decided together in the Inbox that owns them, which in the Library
  // Inbox can be a Project's.
  const selectionProjectId = inboxScopeProjectId(selectedItems[0]?.scope ?? scope);
  const combinedText = selectedItems.map((item) => messageTextOf(item.body)).join("\n\n");
  const loadEarlier = shown.hasNextPage ? (
    <button
      type="button"
      disabled={shown.isFetchingNextPage}
      onClick={() => {
        stickToBottomRef.current = false;
        void shown.fetchNextPage();
      }}
      className="cursor-interaction self-center rounded-lg px-2 py-1 text-xs text-token-description-foreground hover:text-token-foreground"
    >
      {shown.isFetchingNextPage
        ? intl.formatMessage({ id: "inbox.inboxRoute.loading", defaultMessage: "Loading…" })
        : view === "inbox"
          ? intl.formatMessage({
              id: "inbox.inboxRoute.showEarlierMessages",
              defaultMessage: "Show earlier messages",
            })
          : intl.formatMessage({ id: "inbox.inboxRoute.showMore", defaultMessage: "Show more" })}
    </button>
  ) : null;
  const failed = shown.error ?? (view === "inbox" ? summary.error : null);
  const retry = () => {
    void shown.retry();
    void summary.refetch();
  };
  const loaded =
    view === "activity"
      ? activity.rows.length > 0
      : (view === "inbox" ? stream : snoozed).items.length > 0;

  const header = (
    <InboxHeader
      view={view}
      inboxCount={summary.data?.inboxCount ?? 0}
      snoozedCount={summary.data?.snoozedCount ?? 0}
      databaseId={summary.data?.databaseId ?? null}
      databaseLabel={
        inboxProjectId
          ? intl.formatMessage({
              id: "inbox.inboxRoute.openDatabase",
              defaultMessage: "Open Database",
            })
          : intl.formatMessage({
              id: "inbox.inboxRoute.openInboxAsADatabase",
              defaultMessage: "Open Inbox as a Database",
            })
      }
      onOpenNotes={() => void openNotes()}
      onViewChange={changeView}
      agents={agents}
      onOpenDatabase={onOpenDatabase}
      onOpenAgents={onOpenAgents}
      onOpenSettings={onOpenSettings}
      onOpenInstructions={onOpenInstructions}
    />
  );

  return (
    <div
      data-testid="inbox-route"
      data-inbox-scope={inboxProjectId ? "project" : "library"}
      data-workbench-inbox-focus={visible ? scopeKey : undefined}
      className="flex h-full min-h-0 w-full flex-col"
    >
      {header}
      <div
        data-testid={view === "activity" ? "inbox-activity" : undefined}
        className="relative flex min-h-0 flex-1 flex-col"
      >
        {view === "activity" ? (
          <InboxActivityFilters filter={activityFilter} onChange={changeActivityFilter} />
        ) : null}
        <InboxImportantBar buried={buriedImportant} nowMs={nowMs} onJump={jump.jump} />
        <div
          ref={scrollRef}
          data-testid="inbox-stream"
          data-inbox-view={view}
          onScroll={(event) => {
            viewport.onScroll();
            if (view !== "inbox") return;
            const element = event.currentTarget;
            stickToBottomRef.current =
              element.scrollHeight - element.scrollTop - element.clientHeight <
              INBOX_STICK_TO_BOTTOM_PX;
          }}
          // Both gutters stay reserved, so a scrollbar appearing never nudges the stream sideways.
          className="flex min-h-0 flex-1 flex-col overflow-y-auto [scrollbar-gutter:stable_both-edges]"
        >
          {failed ? (
            <div
              role="status"
              className="mx-auto flex w-full max-w-(--thread-content-max-width) items-center gap-2 px-toolbar py-2 text-sm text-token-description-foreground"
            >
              <span>
                {intl.formatMessage(
                  {
                    id: "inbox.inboxRoute.viewLoadFailed",
                    defaultMessage:
                      "{loaded, select, true {Couldn’t refresh {view}} other {Couldn’t load {view}}}",
                  },
                  { loaded: String(loaded), view: intl.formatMessage(INBOX_VIEWS[view].label) },
                )}
              </span>
              <NodexButton size="xs" variant="ghost" onClick={retry}>
                <FormattedMessage id="inbox.inboxRoute.retry" defaultMessage="Retry" />
              </NodexButton>
            </div>
          ) : null}
          {shown.isPending || (failed && !loaded) ? null : view === "activity" ? (
            <div className="mx-auto flex w-full max-w-(--thread-content-max-width) flex-1 flex-col gap-3 px-toolbar pt-2 pb-6">
              <InboxActivity
                rows={activity.rows}
                filter={activityFilter}
                arrival={jump.arrival}
                onOpenPage={onOpenPage}
                onOpenSession={onOpenSession}
                onOpenAutomation={onOpenAutomation}
                onOpenGitHubSettings={onOpenGitHubSettings}
                onOpenTarget={openTarget}
                onReturn={(pageId) => void actions.setState([pageId], "open")}
                onSetDone={(pageId, done) =>
                  void actions.setState([pageId], done ? "done" : "open")
                }
                onDelete={(item) => requestDelete([item])}
              />
              {loadEarlier}
            </div>
          ) : view === "snoozed" ? (
            <div
              data-testid="inbox-snooze"
              className="mx-auto flex w-full max-w-(--thread-content-max-width) flex-1 flex-col gap-3 px-toolbar pt-3 pb-6"
            >
              <InboxSnoozeView
                items={snoozed.items}
                projectLabel={projectLabel}
                onOpenPage={onOpenPage}
                onReturn={(pageId) => void actions.wake([pageId])}
                onReschedule={(pageId, snoozedUntil) =>
                  void actions.snooze([pageId], snoozedUntil, true)
                }
                onHold={(item, hold) =>
                  void (hold === "notes"
                    ? actions.saveToNotes([item.pageId], [item.basis])
                    : actions.keep([item.pageId]))
                }
                onSetDone={(pageId) => void actions.setState([pageId], "done")}
                onDelete={(item) => requestDelete([item])}
              />
              {loadEarlier}
            </div>
          ) : inboxItems.length === 0 ? (
            <EmptyState
              everUsed={(summary.data?.entryCount ?? 0) > 0}
              projectName={projectName}
              planning={
                <InboxPlanningSummary
                  agents={agents}
                  policy={policy}
                  nowMs={nowMs}
                  projectName={projectName}
                />
              }
            />
          ) : (
            <div
              ref={contentRef}
              // Like a conversation, a short Inbox rests against the composer.
              className="mx-auto mt-auto flex w-full max-w-(--thread-content-max-width) shrink-0 flex-col px-toolbar pt-6 pb-3"
            >
              {loadEarlier}
              <AnimatePresence initial={false}>
                {entries.map((entry) =>
                  entry.kind === "time" ? (
                    <motion.div key={entry.key} layout="position" exit={{ opacity: 0 }}>
                      <ThreadTimestampSeparator sentAtMs={entry.sentAtMs} />
                    </motion.div>
                  ) : (
                    <InboxStreamItem
                      key={entry.key}
                      onHoldChange={(held) => departures.hold(entry.item.pageId, held)}
                    >
                      {renderMessage(entry.item)}
                    </InboxStreamItem>
                  ),
                )}
              </AnimatePresence>
              {/* Room for Nodex's line while it shows, so it never covers the newest row. It is
                  content, so a reader following the newest rows follows it too. */}
              {nodexLineShown ? <div aria-hidden="true" className="h-11 shrink-0" /> : null}
            </div>
          )}
        </div>
      </div>
      <div
        className={cn(
          "relative mx-auto flex w-full max-w-(--thread-content-max-width) shrink-0 flex-col px-toolbar pb-6",
          // Only the Inbox has a composer; the draft stays as it was for it.
          view !== "inbox" && "hidden",
        )}
      >
        {/* Selection tools, and a tidy under way, float over the stream, so neither ever resizes
            or shifts it. */}
        <AnimatePresence>
          {tidy.active ? (
            <motion.div
              key="nodex-advising"
              data-inbox-nodex-surface
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 6 }}
              transition={{ duration: 0.18, ease: INBOX_EASE_OUT }}
              className="absolute bottom-full left-1/2 z-10 mb-2 -translate-x-1/2"
            >
              <InboxNodexProgress total={tidy.total} remaining={tidy.remaining} onStop={stopTidy} />
            </motion.div>
          ) : selectedItems.length > 0 ? (
            <motion.div
              key={bulkDraft ? "bulk-editor" : "bulk-bar"}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 6 }}
              transition={{ duration: 0.18, ease: INBOX_EASE_OUT }}
              className={cn(
                "absolute bottom-full z-10 mb-2",
                bulkDraft ? "inset-x-toolbar" : "left-1/2 max-w-full -translate-x-1/2",
              )}
            >
              {bulkDraft ? (
                <div className="rounded-2xl border border-token-border bg-token-main-surface-primary p-2 shadow-lg">
                  <InboxDispatchEditor
                    embedded
                    initial={bulkDraft}
                    projects={projects}
                    agents={agents}
                    inboxProjectId={selectionProjectId}
                    assigned={inboxAssignedAgent(
                      inboxItems.filter((entry) =>
                        (bulkDraft.basis ?? []).some((basis) => basis.pageId === entry.pageId),
                      ),
                    )}
                    onCancel={() => setBulkDraft(null)}
                    onSubmit={async (action, choice) => {
                      // Refused rows come back selected, with what was written for them.
                      setBulkDraft(draftAsSent(bulkDraft, action, choice));
                      const done = await actions.dispatch(
                        (bulkDraft.basis ?? []).map((basis) => basis.pageId),
                        action,
                        bulkDraft.basis ?? [],
                        choice,
                      );
                      if (done) deselect(selectedItems);
                      return done;
                    }}
                  />
                </div>
              ) : (
                <div data-testid="inbox-bulk-bar" className={INBOX_FLOATING_BAR_CLASS}>
                  {/* What confirming would do, when Nodex has advised any of the rows. */}
                  <NodexTooltip
                    side="top"
                    tooltipContent={intl.formatMessage(
                      { id: "inbox.inboxRoute.selectedCount", defaultMessage: "{count} selected" },
                      { count: selectedItems.length },
                    )}
                    disabled={selectedMoves.length === 0}
                  >
                    <span
                      data-testid="inbox-bulk-summary"
                      className="mr-1.5 min-w-0 truncate text-sm whitespace-nowrap text-token-foreground tabular-nums"
                    >
                      {selectedMoves.length > 0
                        ? describeInboxMoveBreakdown(selectedMoves, intl).join(" · ")
                        : intl.formatMessage(
                            {
                              id: "inbox.inboxRoute.selectedCount",
                              defaultMessage: "{count} selected",
                            },
                            { count: selectedItems.length },
                          )}
                    </span>
                  </NodexTooltip>
                  {suggestionsOffered ? (
                    selectionIsMessages ? (
                      <InboxIconAction
                        label={intl.formatMessage({
                          id: "inbox.inboxRoute.suggestTogether",
                          defaultMessage: "Suggest together",
                        })}
                        icon={RefreshIcon}
                        disabled={selectedItems.length > 16}
                        onClick={() =>
                          void actions
                            .requestSuggestion(
                              selectedPageIds,
                              selectedItems.map((item) => item.basis),
                            )
                            .then((done) => {
                              if (done) clearSelection();
                            })
                        }
                      />
                    ) : (
                      <InboxIconAction
                        label={intl.formatMessage({
                          id: "inbox.inboxTriage.suggest",
                          defaultMessage: "Suggest",
                        })}
                        icon={RefreshIcon}
                        onClick={() =>
                          void startTidy(null, selectedPageIds).then((asked) => {
                            if (asked) clearSelection();
                          })
                        }
                      />
                    )
                  ) : null}
                  {suggestionsOffered ? (
                    <InboxIconAction
                      label={intl.formatMessage({
                        id: "inbox.inboxRoute.tellNodexAboutSelection",
                        defaultMessage: "Tell Nodex how to handle these",
                      })}
                      icon={NodexMarkGlyph}
                      onClick={() => tellNodex(selectedPageIds)}
                    />
                  ) : null}
                  {selectionIsMessages ? (
                    <InboxIconAction
                      label={intl.formatMessage({
                        id: "inbox.inboxRoute.handleManually",
                        defaultMessage: "Handle manually",
                      })}
                      icon={DispatchIcon}
                      disabled={selectedItems.length > 16}
                      onClick={() =>
                        setBulkDraft({
                          ...draftFromAction(
                            inboxNewChatAction(selectionProjectId, combinedText),
                            combinedText,
                          ),
                          basis: selectedItems.map((item) => item.basis),
                        })
                      }
                    />
                  ) : null}
                  <SnoozeMenu
                    align="start"
                    onChoose={(snoozedUntil) =>
                      void actions.snooze(selectedPageIds, snoozedUntil).then((done) => {
                        if (done) deselect(selectedItems);
                      })
                    }
                  />
                  {selectionSettles ? (
                    <InboxIconAction
                      label={intl.formatMessage({
                        id: "inbox.inboxRoute.settleChats",
                        defaultMessage: "Settle chats",
                      })}
                      icon={CheckmarkIcon}
                      onClick={() =>
                        void actions.settleTurns(selectedItems).then((done) => {
                          if (done) deselect(selectedItems);
                        })
                      }
                    />
                  ) : null}
                  {selectionIsMessages ? (
                    <>
                      <InboxIconAction
                        label={intl.formatMessage(INBOX_HOLD_LABELS.todo)}
                        icon={TodoIcon}
                        onClick={() =>
                          void actions.keep(selectedPageIds).then((done) => {
                            if (done) deselect(selectedItems);
                          })
                        }
                      />
                      <InboxIconAction
                        label={intl.formatMessage(INBOX_HOLD_LABELS.notes)}
                        icon={NoteIcon}
                        onClick={() =>
                          void actions
                            .saveToNotes(
                              selectedPageIds,
                              selectedItems.map((item) => item.basis),
                            )
                            .then((done) => {
                              if (done) deselect(selectedItems);
                            })
                        }
                      />
                      <InboxIconAction
                        label={intl.formatMessage({
                          id: "inbox.inboxRoute.markDone",
                          defaultMessage: "Mark done",
                        })}
                        icon={CheckmarkIcon}
                        onClick={() =>
                          void actions.setState(selectedPageIds, "done").then((done) => {
                            if (done) deselect(selectedItems);
                          })
                        }
                      />
                      <InboxIconAction
                        label={intl.formatMessage({
                          id: "inbox.inboxRoute.delete",
                          defaultMessage: "Delete",
                        })}
                        icon={DeleteIcon}
                        tone="danger"
                        onClick={() => requestDelete(selectedItems)}
                      />
                    </>
                  ) : null}
                  <span aria-hidden="true" className="mx-1 h-4 w-px shrink-0 bg-token-border" />
                  {selectedMoves.length > 0 ? (
                    <NodexButton
                      size="xs"
                      variant="primary"
                      data-testid="inbox-confirm-selected"
                      className="shrink-0 rounded-full"
                      onClick={() => void confirm(selectedMoves)}
                    >
                      <FormattedMessage
                        id="inbox.inboxRoute.confirmSelected"
                        defaultMessage="Confirm {count}"
                        values={{ count: selectedMoves.length }}
                      />
                    </NodexButton>
                  ) : null}
                  <InboxIconAction
                    label={intl.formatMessage({
                      id: "inbox.inboxRoute.clearSelection",
                      defaultMessage: "Clear selection",
                    })}
                    icon={CloseIcon}
                    onClick={clearSelection}
                  />
                </div>
              )}
            </motion.div>
          ) : nodexLineShown ? (
            <motion.div
              key="nodex-line"
              data-inbox-nodex-surface
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 6 }}
              transition={{ duration: 0.18, ease: INBOX_EASE_OUT }}
              // As wide as the composer at most, centred above it.
              className="pointer-events-none absolute inset-x-toolbar bottom-full z-10 mb-2 flex justify-center [&>*]:pointer-events-auto"
            >
              <InboxNodexBar
                moves={inboxMoves}
                unadvised={unadvisedCount}
                askOffered={suggestionsOffered}
                onConfirm={() => void confirm(inboxMoves)}
                onAsk={() => void startTidy(null, null)}
                onTell={() => tellNodex(null)}
                onChoose={chooseMoves}
                onHighlight={setHighlightVerb}
              />
            </motion.div>
          ) : null}
        </AnimatePresence>
        {actions.pendingDecisions.map(({ key, prepared }) => (
          <div
            key={key}
            role="status"
            className="mb-2 flex min-w-0 items-center gap-2 px-2 text-sm text-token-description-foreground"
          >
            <details className="min-w-0 flex-1">
              <summary className="cursor-interaction">
                <FormattedMessage
                  id="inbox.inboxRoute.handoffNotConfirmed"
                  defaultMessage="Handoff not confirmed"
                />
              </summary>
              {prepared.action && "prompt" in prepared.action ? (
                <p className="whitespace-pre-wrap">{prepared.action.prompt}</p>
              ) : null}
              {summary.data && prepared.storeEpoch !== summary.data.storeEpoch ? (
                <p className="mt-1 text-xs">
                  <FormattedMessage
                    id="inbox.inboxRoute.fromBeforeAProfileRestore"
                    defaultMessage="From before a Profile restore. Review the current message before trying again."
                  />
                </p>
              ) : null}
            </details>
            {summary.data && prepared.storeEpoch !== summary.data.storeEpoch ? (
              <NodexButton
                size="xs"
                variant="ghost"
                onClick={() => void actions.forgetDecision(key)}
              >
                <FormattedMessage id="inbox.inboxRoute.clear" defaultMessage="Clear" />
              </NodexButton>
            ) : (
              <NodexButton
                size="xs"
                variant="ghost"
                disabled={!summary.data}
                onClick={() => void actions.retryDecision(key)}
              >
                <FormattedMessage id="inbox.inboxRoute.retry" defaultMessage="Retry" />
              </NodexButton>
            )}
          </div>
        ))}
        <InboxCaptureRecovery
          captures={capture.pending}
          storeEpoch={summary.data?.storeEpoch ?? null}
          ready={capture.ready}
          onRetry={capture.retry}
          onRecover={capture.recover}
        />
        {!isRemoteSpace() && policy.kind === "paused" && view === "inbox" ? (
          <InboxSuggestionPauseNotice pause={policy.pause} nowMs={nowMs} />
        ) : null}
        {capture.validationError ? (
          <p role="alert" className="mb-2 text-xs text-token-error-foreground">
            {capture.validationError}
          </p>
        ) : null}
        {capture.error ? (
          <div
            role="alert"
            className="mb-2 flex items-center gap-2 text-xs text-token-error-foreground"
          >
            {capture.canEdit
              ? intl.formatMessage({
                  id: "inbox.inboxRoute.draftCouldNotBeSaved",
                  defaultMessage: "Draft could not be saved. Your text is still here.",
                })
              : intl.formatMessage({
                  id: "inbox.inboxRoute.couldnTLoadYourSaved",
                  defaultMessage: "Couldn’t load your saved draft.",
                })}
            <NodexButton size="xs" variant="ghost" onClick={() => void capture.retryPersistence()}>
              <FormattedMessage id="inbox.inboxRoute.retry" defaultMessage="Retry" />
            </NodexButton>
          </div>
        ) : null}
        <InboxComposer
          draft={capture.draft}
          onDraftChange={capture.changeDraft}
          images={imageAccess}
          disabled={!capture.ready || capture.savingDraft}
          readOnly={!capture.canEdit || capture.savingDraft}
          onSend={instructing ? sendInstruction : capture.submit}
          alternate={{
            label: captureStartLabel(projectName, intl),
            icon: NewChatIcon,
            run: () => capture.submit({ start: captureStartRequest(scope) }),
          }}
          // A team Space's host runs its Inbox with its own Agents.
          agentChoice={isRemoteSpace() ? undefined : { agents, sends: "capture" }}
          focusToken={replyFocusToken}
          leadingAccessory={
            !instructing && !isRemoteSpace() ? (
              <span data-inbox-nodex-surface className="flex">
                <InboxNodexTrigger
                  count={inboxMoves.length}
                  open={nodexLineShown}
                  onToggle={() => (lineOpen ? setLineOpen(false) : openLine())}
                />
              </span>
            ) : null
          }
          instructing={
            instructing ? { rows: instructing.rows, onStop: () => setInstructing(null) } : undefined
          }
          placeholder={
            projectName
              ? intl.formatMessage(
                  {
                    id: "inbox.inboxRoute.addAThoughtToValue",
                    defaultMessage: "Add a thought to {value1}…",
                  },
                  { value1: projectName },
                )
              : undefined
          }
        />
      </div>
      {deleteRequest ? (
        <InboxDeleteDialog
          request={deleteRequest}
          onCancel={() => setDeleteRequest(null)}
          onConfirm={() => {
            const { items } = deleteRequest;
            setDeleteRequest(null);
            void actions.delete(items.map((item) => item.pageId)).then((done) => {
              if (done) deselect(items);
            });
          }}
        />
      ) : null}
    </div>
  );
}
