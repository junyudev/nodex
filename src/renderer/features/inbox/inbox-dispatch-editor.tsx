import { useQuery, useQueryClient } from "@tanstack/react-query";
import { projectSessionDetailQueryOptions } from "@/lib/query-options";
import { presentSessionTitle } from "@/lib/session-title-presentation";
import { FormattedMessage, defineMessage, useIntl, type MessageDescriptor } from "@/lib/i18n";
import { useInboxSkillAvailability, InboxSkillToggles } from "./inbox-skill-review";
import { useEffect, useMemo, useState, type ReactNode, type ComponentProps } from "react";
import type {
  InboxDispatchAction,
  InboxChat,
  InboxAgentChoice,
  InboxItem,
  InboxProposal,
  InboxPageBasis,
  InboxSuggestedSkill,
} from "../../../shared/inbox";
import type { Project } from "../../../shared/types";
import { messageTextOf } from "../../../shared/message-content";
import { NodexButton } from "@/components/ui/button";
import { NodexOptionPicker } from "@/components/ui/dropdown";
import { CompactChevronDownIcon } from "@/components/shared/icons";
import type { AgentSelection } from "../../../shared/work-graph";
import {
  inboxActionSkills,
  inboxNewChatAction,
  inboxPromptWithAdditions,
} from "../../../shared/inbox";
import { inboxAgentChoiceOf } from "../../../shared/inbox-assignment";
import { prefetchChatRecents, useChatSearch } from "@/lib/chat-search";
import type { ChatCatalogEntry } from "../../../shared/chat-search";
import { cn } from "@/lib/utils";
import { INBOX_ACTION_ICONS } from "./inbox-icon-action";
import { InboxAgentPicker, type InboxAgents } from "./inbox-agent-picker";
import { isChatAction } from "./inbox-presentation";
import { useInboxChatWorktree } from "./inbox-chat-location";
import { sameInboxAgentChoice } from "./inbox-agent-model";

type ActionType = InboxDispatchAction["type"];

const INBOX_CHAT_LIMIT = 50;

/** A chat search result as an Inbox destination. */
const inboxChatOf = (chat: ChatCatalogEntry): InboxChat => ({
  sessionId: chat.sessionId,
  projectId: chat.projectId,
  projectName: chat.projectName,
  displayTitle: chat.title,
  threadId: chat.threadId,
  archived: false,
  unread: chat.unread,
  executionRef: null,
  status: null,
});

const ACTION_LABELS: Readonly<Record<ActionType, MessageDescriptor>> = {
  plan: defineMessage({ id: "inbox.inboxDispatchEditor.plan", defaultMessage: "Plan" }),
  execute_decision: defineMessage({ id: "inbox.inboxDispatchEditor.run", defaultMessage: "Run" }),
  keep: defineMessage({ id: "inbox.inboxDispatchEditor.addToTodo", defaultMessage: "Add to Todo" }),
  mark_done: defineMessage({
    id: "inbox.inboxDispatchEditor.markDone",
    defaultMessage: "Mark done",
  }),
  save_to_notes: defineMessage({
    id: "inbox.inboxDispatchEditor.saveToNotes",
    defaultMessage: "Save to Notes",
  }),
  snooze: defineMessage({ id: "inbox.inboxDispatchEditor.snooze", defaultMessage: "Snooze" }),
  new_chat: defineMessage({ id: "inbox.inboxDispatchEditor.newChat", defaultMessage: "New chat" }),
  send_to_chat: defineMessage({
    id: "inbox.inboxDispatchEditor.sendToChat",
    defaultMessage: "Send to chat",
  }),
  fork_chat: defineMessage({
    id: "inbox.inboxDispatchEditor.forkChat",
    defaultMessage: "Fork chat",
  }),
  move_to_project: defineMessage({
    id: "inbox.inboxDispatchEditor.moveToProject",
    defaultMessage: "Move to Project",
  }),
};

const CONFIRM_LABELS: Readonly<Record<ActionType, MessageDescriptor>> = {
  plan: defineMessage({ id: "inbox.inboxDispatchEditor.startPlan", defaultMessage: "Start plan" }),
  execute_decision: defineMessage({ id: "inbox.inboxDispatchEditor.run", defaultMessage: "Run" }),
  keep: defineMessage({ id: "inbox.inboxDispatchEditor.addToTodo", defaultMessage: "Add to Todo" }),
  mark_done: defineMessage({
    id: "inbox.inboxDispatchEditor.markDone",
    defaultMessage: "Mark done",
  }),
  save_to_notes: defineMessage({
    id: "inbox.inboxDispatchEditor.saveToNotes",
    defaultMessage: "Save to Notes",
  }),
  snooze: defineMessage({ id: "inbox.inboxDispatchEditor.snooze", defaultMessage: "Snooze" }),
  new_chat: defineMessage({
    id: "inbox.inboxDispatchEditor.startChat",
    defaultMessage: "Start chat",
  }),
  send_to_chat: defineMessage({ id: "inbox.inboxDispatchEditor.send", defaultMessage: "Send" }),
  fork_chat: defineMessage({
    id: "inbox.inboxDispatchEditor.forkChat",
    defaultMessage: "Fork chat",
  }),
  move_to_project: defineMessage({ id: "inbox.inboxDispatchEditor.move", defaultMessage: "Move" }),
};

/** The Automation action a held decision can still be admitted to. */
export interface InboxDispatchAutomationDecision {
  readonly automationId: string;
  /** The Automation's Agent; an admission may choose another Agent for this decision only. */
  readonly taskAgent: InboxAgentChoice | null;
  /** A Heartbeat continues its own chat on its own Agent. */
  readonly heartbeat: boolean;
}

/**
 * A held decision admits its Automation action or is handed on like any message. Skipping it is
 * `Mark done`, so it offers no Keep. Other messages cannot admit an Automation action.
 */
const actionTypesFor = (
  decisionId: string | null | undefined,
  forkable: boolean,
): readonly ActionType[] =>
  (Object.keys(ACTION_LABELS) as ActionType[]).filter(
    (type) =>
      // Plans, snoozes and finishing a message come from a suggestion or the row itself.
      type !== "plan" &&
      type !== "snooze" &&
      type !== "mark_done" &&
      (type !== "fork_chat" || forkable) &&
      (decisionId ? type !== "keep" && type !== "save_to_notes" : type !== "execute_decision"),
  );

export interface InboxDispatchDraft {
  readonly snoozedUntil?: string;
  readonly parentPageId?: string | null;
  readonly plan?: Extract<InboxDispatchAction, { type: "plan" }>;
  readonly proposal?: InboxProposal;
  readonly chat?: InboxChat | null;
  readonly basis?: readonly InboxPageBasis[];
  readonly type: ActionType;
  readonly projectId: string | null;
  readonly sessionId: string | null;
  readonly prompt: string;
  readonly skills?: readonly InboxSuggestedSkill[];
  readonly droppedSkillNames?: readonly string[];
  /** What a new chat runs on when chosen for this decision; the Inbox's own when unset. */
  readonly agent?: InboxAgentChoice | null;
  /** Whether a new chat runs in its Page's worktree; the Inbox's setting when unset. */
  readonly worktree?: boolean | null;
  readonly newWorktree?: boolean | null;
  /**
   * The chat an Agent's message came from. It is where Send to chat starts, and the chat Fork
   * chat forks; only a message with one can be forked.
   */
  readonly sourceSessionId?: string | null;
  /** The immutable decision being reviewed, independent of its originating Automation. */
  readonly decisionId?: string | null;
  /** Present for an automation's waiting run, which can run its task. */
  readonly automationDecision?: InboxDispatchAutomationDecision | null;
}

export function draftFromAction(
  action: InboxDispatchAction,
  fallbackPrompt: string,
): InboxDispatchDraft {
  switch (action.type) {
    case "plan":
      return {
        type: "plan",
        plan: action,
        projectId: null,
        sessionId: null,
        prompt: fallbackPrompt,
      };
    case "snooze":
      return {
        type: "snooze",
        snoozedUntil: action.snoozedUntil,
        projectId: null,
        sessionId: null,
        prompt: fallbackPrompt,
      };
    case "save_to_notes":
      return {
        type: "save_to_notes",
        parentPageId: action.parentPageId,
        projectId: null,
        sessionId: null,
        prompt: fallbackPrompt,
      };
    case "keep":
    case "mark_done":
      return { type: action.type, projectId: null, sessionId: null, prompt: fallbackPrompt };
    // The editor writes plain text: the additions kept on the row become paragraphs of it.
    case "new_chat":
      return {
        type: "new_chat",
        projectId: action.projectId,
        sessionId: null,
        prompt: inboxPromptWithAdditions(action.prompt, action.additions),
        ...(action.skills?.length ? { skills: action.skills } : {}),
        agent: action.agent,
        worktree: action.worktree ?? null,
      };
    case "fork_chat":
    case "send_to_chat":
      return {
        type: action.type,
        ...(action.type === "fork_chat"
          ? { newWorktree: action.newWorktree, sourceSessionId: action.sessionId }
          : {}),
        projectId: null,
        sessionId: action.sessionId,
        prompt: inboxPromptWithAdditions(action.prompt, action.additions),
        ...(action.skills?.length ? { skills: action.skills } : {}),
      };
    case "move_to_project":
      return {
        type: "move_to_project",
        projectId: action.projectId,
        sessionId: null,
        prompt: fallbackPrompt,
      };
    case "execute_decision":
      return {
        type: "execute_decision",
        decisionId: action.decisionId,
        projectId: null,
        sessionId: null,
        prompt: fallbackPrompt,
        agent: action.agent,
      };
  }
}

/** The draft as its reader sent it, to be there again when the decision is refused. */
export const draftAsSent = (
  draft: InboxDispatchDraft,
  action: InboxDispatchAction,
  chat: InboxChat | null,
): InboxDispatchDraft => ({
  ...draft,
  ...draftFromAction(action, draft.prompt),
  chat: chat ?? draft.chat ?? null,
});

/**
 * A new decision still reviews the complete source group of the previous handoff. It starts
 * from the action as the row has it, including a model chosen there and the additions kept.
 */
export function draftForInboxItem(
  item: InboxItem,
  projectId: string | null,
  edited: InboxDispatchAction | null = null,
  automationDecision: InboxDispatchAutomationDecision | null = null,
  droppedSkillNames?: readonly string[],
): InboxDispatchDraft {
  const proposal = item.proposal;
  const action = edited ?? proposal?.action;
  const draft = draftFromAction(
    action ?? inboxNewChatAction(projectId, messageTextOf(item.body)),
    messageTextOf(item.body),
  );
  const sourceSessionId =
    (item.source.kind === "agent" ? item.source.sessionId : null) ?? draft.sourceSessionId ?? null;
  return {
    ...draft,
    ...(proposal?.state !== "open" && draft.skills ? { skills: [] } : {}),
    sourceSessionId,
    basis: proposal?.basis ?? [item.basis],
    chat: proposal?.chat ?? null,
    decisionId:
      action?.type === "execute_decision"
        ? action.decisionId
        : (item.automationDecision?.dispatchId ?? null),
    automationDecision,
    ...(droppedSkillNames?.length ? { droppedSkillNames } : {}),
    ...(proposal?.state === "open" ? { proposal } : {}),
  };
}

/** Returns the exact action a draft authorizes, or null while it is incomplete. */
export function actionFromDraft(draft: InboxDispatchDraft): InboxDispatchAction | null {
  const prompt = draft.prompt.trim();
  switch (draft.type) {
    case "plan":
      return draft.plan ?? null;
    case "snooze":
      return draft.snoozedUntil ? { type: "snooze", snoozedUntil: draft.snoozedUntil } : null;
    case "save_to_notes":
      return { type: "save_to_notes", parentPageId: draft.parentPageId ?? null };
    case "keep":
      return { type: "keep" };
    case "mark_done":
      return { type: "mark_done" };
    case "new_chat":
      return prompt
        ? {
            type: "new_chat",
            projectId: draft.projectId,
            prompt,
            agent: draft.agent ?? null,
            worktree: draft.worktree ?? null,
            additions: [],
            ...(draft.skills?.length ? { skills: draft.skills } : {}),
          }
        : null;
    case "fork_chat":
    case "send_to_chat":
      return prompt && draft.sessionId
        ? {
            type: draft.type,
            ...(draft.type === "fork_chat" ? { newWorktree: draft.newWorktree } : {}),
            sessionId: draft.sessionId,
            prompt,
            additions: [],
            ...(draft.skills?.length ? { skills: draft.skills } : {}),
          }
        : null;
    case "move_to_project":
      return draft.projectId ? { type: "move_to_project", projectId: draft.projectId } : null;
    case "execute_decision":
      return draft.decisionId
        ? {
            type: "execute_decision",
            decisionId: draft.decisionId,
            agent: draft.agent ?? null,
          }
        : null;
  }
}

function PickerTrigger({
  label,
  children,
  ...buttonProps
}: ComponentProps<"button"> & {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <button
      {...buttonProps}
      type="button"
      aria-label={label}
      className="cursor-interaction inline-flex h-7 max-w-[240px] min-w-0 items-center gap-1 rounded-lg px-2 text-sm text-token-foreground hover:bg-token-list-hover-background"
    >
      <span className="min-w-0 truncate">{children}</span>
      <CompactChevronDownIcon className="icon-2xs shrink-0 text-token-description-foreground" />
    </button>
  );
}

/**
 * Where a draft points once its action changes. A new chat keeps a Project already chosen, else
 * starts in the messages' own; moving keeps a choice only while it leaves their own Project.
 */
const projectForType = (
  type: ActionType,
  current: InboxDispatchDraft,
  ownProjectId: string | null,
): string | null => {
  if (type === "new_chat") {
    if (current.type === "new_chat") return current.projectId;
    return current.type === "move_to_project" && current.projectId !== null
      ? current.projectId
      : ownProjectId;
  }
  if (type === "move_to_project" && current.projectId === ownProjectId) return null;
  return current.projectId;
};

/**
 * Edits the exact action a user authorizes. The same form serves suggested and hand-written
 * dispatches, so there is one way to say where a message goes. A new chat starts in the
 * messages' own Project unless the person chooses another, and the messages follow their work.
 */
export function InboxDispatchEditor({
  draft,
  onEdit,
  projects,
  agents,
  inboxProjectId = null,
  assigned = null,
  embedded = false,
  onSubmit,
  onCancel,
  onEditTask,
}: {
  /** Its owner keeps it, so what is written outlives the row and the view it was written in. */
  readonly draft: InboxDispatchDraft;
  readonly onEdit: (draft: InboxDispatchDraft) => void;
  /** What a new chat can run on, and the Inbox's own choice it starts from. */
  readonly agents: InboxAgents;
  /** Inside a message's strip the form takes the strip's frame instead of its own. */
  readonly embedded?: boolean;
  readonly projects: readonly Project[];
  /**
   * The Project whose Inbox owns the messages, or null for the Library's: where a new chat starts
   * unless another is chosen, and where Move to Project cannot go.
   */
  readonly inboxProjectId?: string | null;
  /** What the messages were assigned to do their work, which a new chat starts on. */
  readonly assigned?: AgentSelection | null;
  /** `chat` is the chosen chat when the action sends to one. */
  readonly onSubmit: (
    action: InboxDispatchAction,
    chat: InboxChat | null,
    droppedSkillNames?: readonly string[],
  ) => Promise<unknown>;
  readonly onCancel: () => void;
  /** Opens an automationDecision's task, where its folders, workspace and schedule change for every run. */
  readonly onEditTask?: (automationId: string) => void;
}) {
  const intl = useIntl();
  const baseAgent = assigned ? inboxAgentChoiceOf(assigned) : agents.settings.chatAgent;
  const setDraft = (edit: (current: InboxDispatchDraft) => InboxDispatchDraft) =>
    onEdit(edit(draft));
  const [submitting, setSubmitting] = useState(false);
  const activeProjects = useMemo(
    () => projects.filter((project) => project.lifecycle === "active"),
    [projects],
  );
  const [chatQuery, setChatQuery] = useState("");
  const [chatOpen, setChatOpen] = useState(false);
  // Every started chat can take the messages; their own Project's chats are listed first.
  const chatSearch = useChatSearch({
    enabled: chatOpen,
    query: chatQuery,
    limit: INBOX_CHAT_LIMIT,
    startedOnly: true,
    preferredProjectId: inboxProjectId ?? undefined,
  });
  // A send names its chat, so the chat list is read while the action shows, before it opens.
  const queryClient = useQueryClient();
  const sendsToChat = draft.type === "send_to_chat";
  useEffect(() => {
    if (!sendsToChat) return;
    void prefetchChatRecents(queryClient, {
      limit: INBOX_CHAT_LIMIT,
      startedOnly: true,
      preferredProjectId: inboxProjectId ?? undefined,
    });
  }, [inboxProjectId, queryClient, sendsToChat]);
  const chats = chatSearch.matches.flatMap(({ chat }) =>
    chat.archived ? [] : [inboxChatOf(chat)],
  );
  const choosableProjects =
    draft.type === "move_to_project" && inboxProjectId !== null
      ? activeProjects.filter((project) => project.id !== inboxProjectId)
      : activeProjects;
  // A fork is always of the chat the message came from; sending starts from that chat too.
  const sourceSessionId = draft.sourceSessionId ?? null;
  const selectType = (type: ActionType) =>
    setDraft((current) => ({
      ...current,
      type,
      ...(type === "fork_chat"
        ? { sessionId: sourceSessionId }
        : type === "send_to_chat" && current.sessionId === null
          ? { sessionId: sourceSessionId }
          : {}),
      projectId: projectForType(type, current, inboxProjectId),
    }));
  const action = actionFromDraft(draft);
  const chatWorktree = useInboxChatWorktree(
    draft.type === "new_chat" ? draft : null,
    activeProjects,
    agents,
  );
  const skillAvailability = useInboxSkillAvailability(draft.proposal, action);
  const droppedSkillNames = [
    ...new Set([...(draft.droppedSkillNames ?? []), ...skillAvailability.unavailable]),
  ];
  const projectName = (projectId: string | null) =>
    projectId === null
      ? intl.formatMessage({
          id: "inbox.inboxDispatchEditor.noProject",
          defaultMessage: "No Project",
        })
      : (activeProjects.find((project) => project.id === projectId)?.name ??
        intl.formatMessage({
          id: "inbox.inboxDispatchEditor.chooseProject",
          defaultMessage: "Choose a Project",
        }));
  const chosenChat =
    [...chats, draft.chat, draft.proposal?.chat].find(
      (chat) => chat?.sessionId === draft.sessionId,
    ) ?? null;
  const sourceChat = useQuery({
    ...projectSessionDetailQueryOptions(sourceSessionId ?? ""),
    enabled: sourceSessionId !== null,
  }).data;
  const chatTitle =
    (chosenChat ? presentSessionTitle(chosenChat, intl) : null) ??
    (sourceChat && draft.sessionId === sourceSessionId
      ? presentSessionTitle(sourceChat, intl)
      : null) ??
    (draft.sessionId
      ? intl.formatMessage({
          id: "inbox.inboxDispatchEditor.selectedChat",
          defaultMessage: "Selected chat",
        })
      : intl.formatMessage({
          id: "inbox.inboxDispatchEditor.chooseAChat",
          defaultMessage: "Choose a chat",
        }));

  const submit = async () => {
    if (!action || skillAvailability.pending) return;
    setSubmitting(true);
    const chat = action.type === "send_to_chat" || action.type === "fork_chat" ? chosenChat : null;
    await (droppedSkillNames.length
      ? onSubmit(action, chat, droppedSkillNames)
      : onSubmit(action, chat));
    setSubmitting(false);
  };

  return (
    <div
      data-testid="inbox-dispatch-editor"
      className={cn(
        "flex w-full flex-col gap-2",
        embedded ? "min-w-[min(26rem,100%)] pb-0.5" : "rounded-2xl bg-token-foreground/4 p-2",
      )}
    >
      <div
        className="flex flex-wrap items-center gap-1"
        role="radiogroup"
        aria-label={intl.formatMessage({
          id: "inbox.inboxDispatchEditor.action",
          defaultMessage: "Action",
        })}
      >
        {actionTypesFor(draft.decisionId, sourceSessionId !== null).map((type) => {
          const Icon = INBOX_ACTION_ICONS[type];
          return (
            <button
              key={type}
              type="button"
              role="radio"
              aria-checked={draft.type === type}
              onClick={() => selectType(type)}
              className={cn(
                "cursor-interaction inline-flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-sm",
                draft.type === type
                  ? "bg-token-main-surface-primary text-token-foreground shadow-[0_0_0_0.5px_var(--color-token-border)]"
                  : "text-token-description-foreground hover:text-token-foreground",
              )}
            >
              <Icon className="icon-xs" />
              {intl.formatMessage(ACTION_LABELS[type])}
            </button>
          );
        })}
      </div>

      {draft.type === "new_chat" || draft.type === "move_to_project" ? (
        <div className="flex items-center gap-2 px-1 text-sm text-token-description-foreground">
          <span>
            <FormattedMessage id="inbox.inboxDispatchEditor.project" defaultMessage="Project" />
          </span>
          <NodexOptionPicker
            search="filter"
            searchAriaLabel="Search Projects"
            searchPlaceholder="Search Projects…"
            triggerButton={
              <PickerTrigger
                label={intl.formatMessage({
                  id: "inbox.inboxDispatchEditor.project",
                  defaultMessage: "Project",
                })}
              >
                {projectName(draft.projectId)}
              </PickerTrigger>
            }
            value={draft.projectId ?? "projectless"}
            options={[
              ...(draft.type === "new_chat"
                ? [
                    {
                      value: "projectless",
                      label: intl.formatMessage({
                        id: "inbox.inboxDispatchEditor.noProject",
                        defaultMessage: "No Project",
                      }),
                    },
                  ]
                : []),
              ...choosableProjects.map((project) => ({ value: project.id, label: project.name })),
            ]}
            onValueChange={(value) =>
              setDraft((current) => ({
                ...current,
                projectId: value === "projectless" ? null : value,
              }))
            }
          />
        </div>
      ) : null}

      {draft.type === "send_to_chat" ? (
        <div className="flex items-center gap-2 px-1 text-sm text-token-description-foreground">
          <span>
            <FormattedMessage id="inbox.inboxDispatchEditor.chat" defaultMessage="Chat" />
          </span>
          <NodexOptionPicker
            search="filter"
            filterOptions={false}
            onSearchChange={setChatQuery}
            open={chatOpen}
            onOpenChange={setChatOpen}
            searchAriaLabel="Search chats"
            searchPlaceholder="Search chats…"
            triggerButton={
              <PickerTrigger
                label={intl.formatMessage({
                  id: "inbox.inboxDispatchEditor.chat",
                  defaultMessage: "Chat",
                })}
              >
                {chatTitle}
              </PickerTrigger>
            }
            value={draft.sessionId ?? ""}
            options={chats.flatMap((chat) =>
              chat.sessionId
                ? [
                    {
                      value: chat.sessionId,
                      label: presentSessionTitle(chat, intl),
                      subText:
                        chat.projectName ??
                        intl.formatMessage({
                          id: "inbox.inboxDispatchEditor.noProject",
                          defaultMessage: "No Project",
                        }),
                      searchText: `${presentSessionTitle(chat, intl)} ${chat.projectName ?? ""}`,
                    },
                  ]
                : [],
            )}
            emptyMessage={
              chatSearch.failed
                ? intl.formatMessage({
                    id: "inbox.inboxDispatchEditor.couldnTLoadChats",
                    defaultMessage: "Couldn’t load chats",
                  })
                : !chatSearch.settled || chatSearch.pending
                  ? intl.formatMessage({
                      id: "inbox.inboxDispatchEditor.loadingChats",
                      defaultMessage: "Loading chats…",
                    })
                  : intl.formatMessage({
                      id: "inbox.inboxDispatchEditor.noMatchingChats",
                      defaultMessage: "No matching chats",
                    })
            }
            footer={
              chatSearch.failed ? (
                <NodexButton size="xs" variant="ghost" onClick={chatSearch.retry}>
                  <FormattedMessage id="inbox.inboxDispatchEditor.retry" defaultMessage="Retry" />
                </NodexButton>
              ) : null
            }
            onValueChange={(sessionId) => {
              const chat = chats.find((entry) => entry.sessionId === sessionId) ?? null;
              setDraft((current) => ({ ...current, sessionId, chat }));
            }}
            contentMaxHeight="tall"
          />
        </div>
      ) : null}

      {draft.type === "fork_chat" ? (
        <div className="flex min-w-0 items-center gap-2 px-1 text-sm text-token-description-foreground">
          <span className="shrink-0">
            <FormattedMessage id="inbox.inboxDispatchEditor.chat" defaultMessage="Chat" />
          </span>
          <span className="min-w-0 truncate text-token-foreground">{chatTitle}</span>
        </div>
      ) : null}

      {draft.type === "new_chat" || draft.type === "send_to_chat" || draft.type === "fork_chat" ? (
        <textarea
          aria-label={intl.formatMessage({
            id: "inbox.inboxDispatchEditor.prompt",
            defaultMessage: "Prompt",
          })}
          value={draft.prompt}
          rows={4}
          onChange={(event) => {
            const prompt = event.currentTarget.value;
            setDraft((current) => ({ ...current, prompt }));
          }}
          className="w-full resize-y rounded-xl bg-token-main-surface-primary px-3 py-2 text-sm leading-relaxed text-token-foreground outline-none shadow-[0_0_0_0.5px_var(--color-token-border)] focus-visible:shadow-[0_0_0_1px_var(--color-token-focus-border)]"
        />
      ) : null}

      {action && draft.proposal && isChatAction(action) ? (
        <InboxSkillToggles
          skills={inboxActionSkills(draft.proposal.action)}
          dropped={droppedSkillNames}
          unavailable={skillAvailability.unavailable}
          pending={skillAvailability.pending}
          onToggle={(name) =>
            setDraft((current) => {
              const dropped = current.droppedSkillNames ?? [];
              return {
                ...current,
                droppedSkillNames: dropped.includes(name)
                  ? dropped.filter((candidate) => candidate !== name)
                  : [...dropped, name],
              };
            })
          }
        />
      ) : null}
      {draft.type === "execute_decision" && draft.automationDecision ? (
        // The message is this run's instructions; everything else is the task's own.
        <div className="flex min-w-0 items-center gap-1 px-1 text-sm text-token-description-foreground">
          <span className="min-w-0 truncate">
            <FormattedMessage
              id="inbox.inboxDispatchEditor.runsWithThisMessageAs"
              defaultMessage="Runs with this message as its instructions"
            />
          </span>
          {onEditTask ? (
            <NodexButton
              size="xs"
              variant="ghost"
              className="shrink-0"
              onClick={() => onEditTask(draft.automationDecision!.automationId)}
            >
              <FormattedMessage
                id="inbox.inboxDispatchEditor.editAutomation"
                defaultMessage="Edit automation"
              />
            </NodexButton>
          ) : null}
        </div>
      ) : null}

      <div className="flex min-w-0 items-center gap-1">
        {draft.type === "execute_decision" &&
        draft.automationDecision?.taskAgent &&
        !draft.automationDecision.heartbeat ? (
          // One run may use another model; the task keeps its own.
          <InboxAgentPicker
            agents={agents}
            purpose="chat"
            scope="message"
            value={draft.agent ?? draft.automationDecision.taskAgent}
            trigger="inline"
            onChange={(next) =>
              setDraft((current) => ({
                ...current,
                agent:
                  current.automationDecision?.taskAgent &&
                  sameInboxAgentChoice(next, current.automationDecision.taskAgent)
                    ? null
                    : next,
              }))
            }
          />
        ) : null}
        {draft.type === "new_chat" && (draft.agent || assigned || agents.settingsReady) ? (
          // What the chat starts on sits beside the button that starts it, as in the composer:
          // what its messages were assigned to, else the Inbox's own. Until the Inbox's settings
          // arrive its default is unknown, so it is left out rather than guessed; the chat still
          // starts on that default. Where a chat in a Project works is chosen in the same menu,
          // and shows on its trigger.
          <InboxAgentPicker
            agents={agents}
            purpose="chat"
            scope="message"
            value={draft.agent ?? baseAgent}
            worktree={
              chatWorktree !== null
                ? {
                    value: chatWorktree,
                    onChange: (worktree) =>
                      setDraft((current) => ({
                        ...current,
                        worktree:
                          worktree === agents.settings.newChatsUseWorktrees ? null : worktree,
                      })),
                  }
                : undefined
            }
            trigger="inline"
            onChange={(next) =>
              setDraft((current) => ({
                ...current,
                agent: sameInboxAgentChoice(next, baseAgent) ? null : next,
              }))
            }
          />
        ) : null}
        <NodexButton size="xs" variant="ghost" className="ms-auto" onClick={onCancel}>
          <FormattedMessage id="inbox.inboxDispatchEditor.cancel" defaultMessage="Cancel" />
        </NodexButton>
        <NodexButton
          size="xs"
          variant="primary"
          disabled={!action || submitting || skillAvailability.pending}
          onClick={() => void submit()}
        >
          {intl.formatMessage(CONFIRM_LABELS[draft.type])}
        </NodexButton>
      </div>
    </div>
  );
}
