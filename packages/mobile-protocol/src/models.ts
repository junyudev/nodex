import { z } from "zod";

/**
 * What a phone sees of a Desktop Host's Profile. These are view models owned by this contract, not
 * Core or Agent Runtime shapes, so a phone and a Host of different versions keep working: Objects
 * are loose (a newer Host may add fields) and the Host maps its own models onto them.
 */

const isoTime = z.string();

export const InboxScopeSchema = z.discriminatedUnion("kind", [
  z.looseObject({ kind: z.literal("library") }),
  z.looseObject({ kind: z.literal("all") }),
  z.looseObject({ kind: z.literal("project"), projectId: z.string() }),
]);
export type InboxScope = z.infer<typeof InboxScopeSchema>;

export const LIBRARY_INBOX: InboxScope = { kind: "all" };

export const inboxScopeKey = (scope: InboxScope): string =>
  scope.kind === "project" ? `project:${scope.projectId}` : scope.kind;

export const HostInfoSchema = z.looseObject({
  /** Stable for the Profile; derived from the Host's static key. */
  id: z.string(),
  name: z.string(),
  platform: z.string(),
  appVersion: z.string(),
});
export type HostInfo = z.infer<typeof HostInfoSchema>;

/** The first message on every channel. */
export const HelloSchema = z.looseObject({
  protocol: z.number().int(),
  host: HostInfoSchema,
  deviceId: z.string(),
  spaceId: z.string(),
  spaceKind: z.enum(["personal", "team"]),
  memberId: z.string(),
  /** Where this Host can be reached right now, best first. Replaces the phone's learned routes. */
  routes: z.array(z.string()),
});
export type Hello = z.infer<typeof HelloSchema>;

/**
 * One enrollment, as Hello's `host.id` and a notification's `hostId` name it. The phone partitions
 * every local resource by it, including two Members of the same Space.
 */
export const spaceMemberKey = (spaceId: string, memberId: string) =>
  JSON.stringify([spaceId, memberId]);

export const ProjectSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  /** Whether a chat here can start in a new worktree. */
  supportsWorktree: z.boolean(),
  inboxCount: z.number().int(),
});
export type Project = z.infer<typeof ProjectSchema>;

export const ProjectListSchema = z.looseObject({
  projects: z.array(ProjectSchema),
  libraryInboxCount: z.number().int(),
});
export type ProjectList = z.infer<typeof ProjectListSchema>;

// ---------------------------------------------------------------------------------------------
// Agents

export const AgentEffortSchema = z.looseObject({
  id: z.string(),
  label: z.string(),
});
export type AgentEffort = z.infer<typeof AgentEffortSchema>;

export const AgentModelSchema = z.looseObject({
  id: z.string(),
  label: z.string(),
  /** The reasoning efforts it offers, in the Agent's own order. Empty when it offers no choice. */
  efforts: z.array(AgentEffortSchema).default([]),
  /** The effort it reasons at when none is chosen; one of `efforts`, or null when there are none. */
  defaultEffort: z.string().nullable().default(null),
});
export type AgentModel = z.infer<typeof AgentModelSchema>;

export const AgentProviderSchema = z.looseObject({
  instanceId: z.string(),
  label: z.string(),
  /** Why a chat cannot start on it right now, such as a missing sign-in. Null when ready. */
  unavailableReason: z.string().nullable(),
  models: z.array(AgentModelSchema),
});
export type AgentProvider = z.infer<typeof AgentProviderSchema>;

export const AgentChoiceSchema = z.looseObject({
  providerInstanceId: z.string(),
  model: z.string(),
  /** One of the model's `efforts`. Null, or one it does not offer, leaves it to the model. */
  reasoningEffort: z.string().nullable().default(null),
});
export type AgentChoice = z.infer<typeof AgentChoiceSchema>;

export const AgentCatalogSchema = z.looseObject({
  providers: z.array(AgentProviderSchema),
  /** What a new chat runs on when the phone chooses nothing. */
  defaultChoice: AgentChoiceSchema.nullable(),
  /** The times this Space's desktop offers for a snooze, as `parseSnoozeOption` reads them. */
  snoozeOptions: z.array(z.string()).optional(),
});
export type AgentCatalog = z.infer<typeof AgentCatalogSchema>;

// ---------------------------------------------------------------------------------------------
// Inbox

export const InboxProposalActionSchema = z.discriminatedUnion("type", [
  z.looseObject({ type: z.literal("keep") }),
  z.looseObject({ type: z.literal("save_to_notes"), parentPageId: z.string().nullable() }),
  z.looseObject({
    type: z.literal("snooze"),
    snoozedUntil: z.iso.datetime({ offset: true }),
  }),
  z.looseObject({
    type: z.literal("new_chat"),
    projectId: z.string().nullable(),
    projectName: z.string().nullable(),
    prompt: z.string(),
    /** What the suggestion adds of its own, sent after the prompt. */
    additions: z.array(z.string()).default([]),
    skills: z
      .array(z.object({ name: z.string(), reason: z.string() }))
      .max(3)
      .default([]),
    /** The decision's choice or the messages' assigned Agent. Null uses the Inbox default. */
    agent: AgentChoiceSchema.nullable().default(null),
  }),
  z.looseObject({
    type: z.literal("send_to_chat"),
    sessionId: z.string(),
    chatTitle: z.string().nullable(),
    prompt: z.string(),
    additions: z.array(z.string()).default([]),
    skills: z
      .array(z.object({ name: z.string(), reason: z.string() }))
      .max(3)
      .default([]),
  }),
  z.looseObject({
    type: z.literal("fork_chat"),
    sessionId: z.string(),
    chatTitle: z.string().nullable(),
    newWorktree: z.boolean().nullish(),
    prompt: z.string(),
    additions: z.array(z.string()).default([]),
    skills: z
      .array(z.object({ name: z.string(), reason: z.string() }))
      .max(3)
      .default([]),
  }),
  z.looseObject({
    type: z.literal("move_to_project"),
    projectId: z.string(),
    projectName: z.string().nullable(),
  }),
  z.looseObject({
    type: z.literal("execute_decision"),
    decisionId: z.string(),
    name: z.string().nullable(),
  }),
  z.looseObject({
    type: z.literal("plan"),
    summary: z.string(),
    steps: z.array(
      z.looseObject({
        key: z.string(),
        title: z.string(),
        body: z.string(),
        projectId: z.string(),
        blockedBy: z.array(z.string()),
      }),
    ),
  }),
]);
export type InboxProposalAction = z.infer<typeof InboxProposalActionSchema>;

export const InboxProposalSchema = z.looseObject({
  proposalId: z.string(),
  revision: z.number().int(),
  state: z.enum(["open", "superseded", "dismissed", "dispatching", "completed", "failed"]),
  /** The message changed after this was written. It can still be confirmed as reviewed. */
  outdated: z.boolean(),
  summary: z.string(),
  rationale: z.string().nullable(),
  // A phone and its desktop update separately, so what a suggestion adds has defaults to read as.
  origin: z.enum(["agent", "user", "automation"]).default("agent"),
  /** Who wrote it, when that is known. */
  producedBy: z.string().nullable().default(null),
  action: InboxProposalActionSchema,
  failureMessage: z.string().nullable(),
  /**
   * How a delivery failed: refused, its host unable to run it, or sent without confirmation. An
   * unconfirmed delivery may have reached its chat, so it is never sent again automatically.
   */
  failureKind: z.enum(["rejected", "unavailable", "unknown"]).nullable().default(null),
  /** Whether Retry can deliver it again as it stands; otherwise it needs a new decision. */
  retryable: z.boolean().default(false),
});
export type InboxProposal = z.infer<typeof InboxProposalSchema>;

const inboxSource = z.discriminatedUnion("kind", [
  z.looseObject({ kind: z.literal("user"), label: z.string().nullable() }),
  z.looseObject({ kind: z.literal("agent"), label: z.string().nullable() }),
  z.looseObject({ kind: z.literal("command_line"), label: z.string().nullable() }),
  z.looseObject({
    kind: z.literal("automation"),
    label: z.string().nullable(),
    automationId: z.string(),
    dispatchId: z.string(),
  }),
  z.looseObject({
    kind: z.literal("github"),
    label: z.string().nullable(),
    externalThreadId: z.string(),
    repository: z.string(),
    number: z.number().int(),
    url: z.string(),
  }),
  z.looseObject({
    kind: z.literal("nodex"),
    label: z.string().nullable(),
    purpose: z.literal("answer"),
    subjectSessionId: z.string().nullable(),
  }),
]);
const inboxEntry = {
  /** Core row identity. A Problem id never stands in for a Page id. */
  id: z.string(),
  pageKey: z.string().nullable(),
  title: z.string(),
  titleProvisional: z.boolean().default(false),
  body: z.string(),
  bodyTruncated: z.boolean(),
  submittedAt: isoTime,
  source: inboxSource,
  scope: InboxScopeSchema,
  revision: z.number().int(),
};
/** `until` is null while the work waits for its Member to wake it. */
const inboxSnooze = z.looseObject({ setAt: isoTime, until: isoTime.nullable() }).nullable();
/** Follow-ups one change can finish. Its members carry it, side by side in the window. */
export const InboxBatchSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  rationale: z.string().nullable(),
  /** Everything a start hands to one chat, including members another Project's Inbox shows. */
  pageIds: z.array(z.string()),
  action: InboxProposalActionSchema,
});
export type InboxBatch = z.infer<typeof InboxBatchSchema>;
/**
 * A message as a Composer writes it, which an edit starts from. `basis` names the content it was
 * read from, so an edit never overwrites a message that has changed since.
 */
export const InboxMessageDraftSchema = z.looseObject({
  basis: z.string(),
  text: z.string(),
  /** Its images as refs `files.read` takes, in order. */
  fileRefs: z.array(z.string()),
});
export type InboxMessageDraft = z.infer<typeof InboxMessageDraftSchema>;
export const IntakeEntrySchema = z.looseObject({
  ...inboxEntry,
  rowKind: z.literal("intake"),
  pageId: z.string(),
  important: z.boolean(),
  waiting: z.boolean(),
  kind: z.enum(["note", "todo", "question"]).nullable(),
  snooze: inboxSnooze,
  status: z.string().nullable(),
  suggestion: z.looseObject({
    state: z.enum(["none", "waiting", "pending", "settled", "failed"]),
    error: z.string().nullable(),
  }),
  proposal: InboxProposalSchema.nullable(),
  batch: InboxBatchSchema.nullable().default(null),
  chatSessionId: z.string().nullable(),
  /**
   * What `inbox.edit` starts from. Only `inbox.message` carries it, and it is null for a message
   * that is no longer the person's to rewrite.
   */
  edit: z
    .discriminatedUnion("kind", [
      z.looseObject({ kind: z.literal("available"), draft: InboxMessageDraftSchema }),
      z.looseObject({ kind: z.literal("unavailable"), reason: z.string() }),
    ])
    .nullable()
    .default(null),
});
export const TurnEntrySchema = z.looseObject({
  ...inboxEntry,
  rowKind: z.literal("turn"),
  pageId: z.string(),
  snooze: inboxSnooze,
  turn: z.looseObject({
    episode: z.string(),
    reason: z
      .enum([
        "triage",
        "delivery_recovery",
        "paused",
        "working",
        "queued",
        "question",
        "approval",
        "blocked",
        "failed",
        "stalled",
        "review",
        "reply",
        "ready_to_start",
        "starting",
        "waiting_on_prerequisite",
        "waiting",
      ])
      .nullable(),
    since: isoTime,
    options: z.array(z.string()),
    replyCapability: z.discriminatedUnion("kind", [
      z.looseObject({ kind: z.literal("available") }),
      z.looseObject({ kind: z.literal("unavailable"), reason: z.string() }),
    ]),
    chatSessionId: z.string().nullable(),
    pullRequestUrl: z.string().nullable(),
    deliveryError: z.string().nullable(),
  }),
});
export const AnswerEntrySchema = z.looseObject({
  ...inboxEntry,
  rowKind: z.literal("answer"),
  pageId: z.string(),
  chatSessionId: z.string().nullable(),
});
export const ProblemEntrySchema = z.looseObject({
  ...inboxEntry,
  rowKind: z.literal("problem"),
  pageId: z.string().nullable(),
  problem: z.looseObject({
    id: z.string(),
    fix: z.enum(["reconnect", "retry", "open_card", "open_automation"]),
    sourceId: z.string().nullable(),
    capability: z.discriminatedUnion("kind", [
      z.looseObject({ kind: z.literal("available") }),
      z.looseObject({ kind: z.literal("unavailable"), reason: z.string() }),
    ]),
  }),
});
export const InboxEntrySchema = z.discriminatedUnion("rowKind", [
  IntakeEntrySchema,
  TurnEntrySchema,
  AnswerEntrySchema,
  ProblemEntrySchema,
]);
export type InboxEntry = z.infer<typeof InboxEntrySchema>;

/**
 * What tells one row of an Inbox from another. A Page can wait as two rows at once, the message it
 * arrived as and the Turn it now has, and both carry the Page's id.
 */
export const inboxEntryKey = (entry: InboxEntry): string => `${entry.rowKind}:${entry.id}`;
export type IntakeEntry = z.infer<typeof IntakeEntrySchema>;
export const InboxWindowSchema = z.looseObject({
  items: z.array(InboxEntrySchema),
  nextCursor: z.string().nullable(),
  snoozedCount: z.number().int().nonnegative().optional(),
  followUpCount: z.number().int().nonnegative().optional(),
});
export type InboxWindow = z.infer<typeof InboxWindowSchema>;

export const InboxDecisionSchema = z.discriminatedUnion("type", [
  z.looseObject({ type: z.literal("turn_settle"), episode: z.string().min(1) }),
  z.looseObject({ type: z.literal("turn_accept"), episode: z.string() }),
  z.looseObject({ type: z.literal("turn_start"), episode: z.string() }),
  z.looseObject({
    type: z.literal("turn_reply"),
    episode: z.string(),
    text: z.string().min(1).regex(/\S/),
  }),
  z.looseObject({
    type: z.literal("problem_fix"),
    problemId: z.string(),
    fix: z.enum(["reconnect", "retry", "open_card", "open_automation"]),
  }),
  /** Authorize the message's current suggestion exactly as the phone showed it. */
  z.looseObject({
    type: z.literal("accept"),
    proposalId: z.string(),
    revision: z.number().int(),
    keptSkillNames: z.array(z.string().min(1).max(128)).max(3).optional(),
    snoozedUntil: z.iso.datetime({ offset: true }).optional(),
  }),
  z.looseObject({
    type: z.literal("start_chat"),
    projectId: z.string().nullable(),
    prompt: z.string().nullable(),
    agent: AgentChoiceSchema.nullable(),
  }),
  /** Hand a batch to one chat, with the members the phone showed. */
  z.looseObject({
    type: z.literal("start_batch"),
    batchId: z.string(),
    pageIds: z.array(z.string()).min(1).max(16),
  }),
  z.looseObject({ type: z.literal("keep") }),
  z.looseObject({
    type: z.literal("snooze"),
    /** A Turn card binds its choice to the episode it actually displayed. */
    episode: z.string().min(1).optional(),
    /** Null waits until its Member wakes it, which only a Turn with a chat can. */
    until: z.iso.datetime({ offset: true }).nullable(),
  }),
  z.looseObject({ type: z.literal("wake") }),
  z.looseObject({ type: z.literal("save_to_notes") }),
  z.looseObject({ type: z.literal("done") }),
  z.looseObject({ type: z.literal("return") }),
  z.looseObject({ type: z.literal("delete") }),
  z.looseObject({ type: z.literal("important"), important: z.boolean() }),
  z.looseObject({ type: z.literal("request_suggestion") }),
  z.looseObject({ type: z.literal("retry"), proposalId: z.string() }),
]);
export type InboxDecision = z.infer<typeof InboxDecisionSchema>;

// ---------------------------------------------------------------------------------------------
// Chats

/**
 * `waiting`: something needs the person (an approval or a question). `background`: no foreground Run
 * but delegated or background work is live.
 */
export const ChatStatusSchema = z.enum(["idle", "running", "waiting", "background", "failed"]);
export type ChatStatus = z.infer<typeof ChatStatusSchema>;

/** A short line describing live work or the last assistant reply, when available. */
const chatProgress = z.string().nullable().optional();

export const ChatActivitySchema = z.looseObject({
  sessionId: z.string(),
  status: ChatStatusSchema,
  pendingRequestCount: z.number().int(),
  /** A one-line ask suitable for a list row, when something needs the person. */
  attention: z.string().nullable(),
  progress: chatProgress,
});
export type ChatActivity = z.infer<typeof ChatActivitySchema>;

export const ChatShelfSchema = z.enum(["open", "settled", "archived"]);
export type ChatShelf = z.infer<typeof ChatShelfSchema>;

/** When this Member set the chat aside, in Unix milliseconds. */
const settledAt = z.number().int().nullable();
export const ChatSummarySchema = z.looseObject({
  sessionId: z.string(),
  title: z.string(),
  preview: z.string(),
  projectId: z.string().nullable(),
  projectName: z.string().nullable(),
  agentLabel: z.string().nullable(),
  status: ChatStatusSchema,
  pendingRequestCount: z.number().int(),
  attention: z.string().nullable(),
  progress: chatProgress,
  unread: z.boolean(),
  /** The chat is unread only to lead to a side chat that replied or asked. */
  unreadFromSideChat: z.boolean().default(false),
  pinned: z.boolean(),
  settledAt,
  archived: z.boolean(),
  /** Last time the chat came back to its Member, including an Agent asking or finishing. */
  attentionAt: z.number().int().optional(),
  /** Core holds a pending snooze until it comes due, is woken, or a new request breaks it. */
  snoozed: z.boolean().optional(),
  /** Epoch milliseconds of the last activity the list sorts by. */
  activityAt: z.number().nullable(),
  /** False for a conversation only its desktop owner can continue. */
  canSend: z.boolean(),
  /**
   * The reader may manage this chat, archiving and restoring it among the rest: they started it or
   * own the Space, as Core says. A host that does not say leaves it to the desktop.
   */
  canManage: z.boolean().default(false),
});
export type ChatSummary = z.infer<typeof ChatSummarySchema>;

export const ChatListSchema = z.looseObject({
  items: z.array(ChatSummarySchema),
  nextCursor: z.string().nullable(),
});
export type ChatList = z.infer<typeof ChatListSchema>;

/**
 * A file a phone reads through `files.read`; `ref` is opaque apart from `nodex://files/ID`. A
 * picture on the web keeps its `https:` address, which the phone loads itself.
 */
export const FileRefSchema = z.looseObject({
  ref: z.string(),
  name: z.string(),
  mimeType: z.string().nullable(),
  size: z.number().int().nullable(),
});
export type FileRef = z.infer<typeof FileRefSchema>;

/** A picture the transcript shows that its host cannot read, and why, in place of the picture. */
export const UnavailablePictureSchema = z.looseObject({
  name: z.string(),
  reason: z.string(),
});
export type UnavailablePicture = z.infer<typeof UnavailablePictureSchema>;

/** One file a step changed. Its line counts are null when the host could not measure them. */
export const EditedFileSchema = z.looseObject({
  /** Within the chat's folder when the file is inside it. */
  path: z.string(),
  /** Where a moved file came from. */
  previousPath: z.string().nullable(),
  change: z.enum(["add", "edit", "delete", "move"]),
  additions: z.number().int().nullable(),
  deletions: z.number().int().nullable(),
  /** Unified diff hunks, read with `chat.item`; null in a window, or when too large to show. */
  diff: z.string().nullable(),
});
export type EditedFile = z.infer<typeof EditedFileSchema>;

/** What a step did, where its title and category alone cannot say it. */
export const StepActionSchema = z.discriminatedUnion("type", [
  z.looseObject({
    type: z.literal("command"),
    /** The command on one line, as its row shows it; `detail` holds it as it ran. */
    line: z.string(),
    exitCode: z.number().int().nullable(),
  }),
  z.looseObject({
    type: z.literal("explore"),
    /** What was looked through, in order: a file, a folder's list, a search, or a Skill to load. */
    subjects: z.array(z.enum(["read", "list", "search", "skill"])).min(1),
  }),
  z.looseObject({
    type: z.literal("edit"),
    /** A transcript window names the first files of a very large edit; `chat.item` names them all. */
    files: z.array(EditedFileSchema),
    /** What the whole edit added and removed, or null when the host measured none of it. */
    lines: z.looseObject({ additions: z.number().int(), deletions: z.number().int() }).nullable(),
  }),
  z.looseObject({
    type: z.literal("tool"),
    /** The integration it belongs to; null for the Agent's own tools and Nodex's. */
    source: z.string().nullable(),
    /** The kind of thing a Nodex tool acted on, such as `page` or `chat`, for its icon. */
    subject: z.string().nullable(),
    /** How several of these read together, with `{count}` for how many: `Read {count} pages`. */
    repeat: z.string().nullable(),
  }),
]);
export type StepAction = z.infer<typeof StepActionSchema>;

export const ChatItemSchema = z.discriminatedUnion("kind", [
  z.looseObject({
    kind: z.literal("user"),
    id: z.string(),
    /** The identity its sender minted, so a phone recognizes a message it sent itself. */
    messageId: z.string().nullable().default(null),
    at: isoTime,
    text: z.string(),
    files: z.array(FileRefSchema),
    unavailableImages: z.array(UnavailablePictureSchema).default([]),
    /** Accepted but waiting behind the current Run. */
    queued: z.boolean(),
  }),
  z.looseObject({
    kind: z.literal("assistant"),
    id: z.string(),
    at: isoTime,
    text: z.string(),
    streaming: z.boolean(),
    /** The head of the text is omitted; `chat.item` returns all of it. */
    truncated: z.boolean(),
    unavailableImages: z.array(UnavailablePictureSchema).default([]),
  }),
  z.looseObject({
    kind: z.literal("thinking"),
    id: z.string(),
    at: isoTime,
    text: z.string(),
    streaming: z.boolean(),
    truncated: z.boolean(),
  }),
  z.looseObject({
    kind: z.literal("activity"),
    id: z.string(),
    at: isoTime,
    category: z.enum([
      "command",
      "file",
      "image",
      "search",
      "web",
      "tool",
      "agent",
      "plan",
      "other",
    ]),
    imageAction: z.enum(["view", "generate"]).optional(),
    /** A kind of step this phone does not know yet reads by its title and category. */
    action: StepActionSchema.optional().catch(undefined),
    /** What the step did, as a sentence that needs nothing beside it. */
    title: z.string(),
    /** What it was given: a command, a path, a query, a prompt or a tool's arguments. */
    detail: z.string().nullable(),
    status: z.enum(["running", "done", "failed", "declined"]),
    durationMs: z.number().nonnegative().nullable().optional(),
    /** What came back, as a bounded excerpt; `chat.item` returns the rest. */
    output: z.string().nullable(),
    /** How `output` reads best; plain text when absent. */
    outputFormat: z.enum(["text", "markdown"]).optional().catch(undefined),
    outputTruncated: z.boolean(),
    /**
     * Pictures the step showed, read through `files.read`: the copy of a picture an Agent viewed
     * or generated, or the pictures a tool returned. A transcript window names up to four;
     * `chat.item` names them all.
     */
    images: z.array(FileRefSchema).default([]),
    unavailableImages: z.array(UnavailablePictureSchema).default([]),
  }),
  z.looseObject({
    kind: z.literal("notice"),
    id: z.string(),
    at: isoTime,
    tone: z.enum(["info", "warning", "danger"]),
    text: z.string(),
  }),
]);
export type ChatItem = z.infer<typeof ChatItemSchema>;

export const ChatQuestionSchema = z.looseObject({
  id: z.string(),
  prompt: z.string(),
  header: z.string().nullable(),
  multiSelect: z.boolean(),
  options: z.array(
    z.looseObject({ id: z.string(), label: z.string(), description: z.string().nullable() }),
  ),
  allowsText: z.boolean(),
});
export type ChatQuestion = z.infer<typeof ChatQuestionSchema>;

export const ChatRequestSchema = z.discriminatedUnion("kind", [
  z.looseObject({
    kind: z.literal("approval"),
    requestId: z.string(),
    runId: z.string().nullable(),
    title: z.string(),
    /** The exact command, path or diff excerpt being approved. */
    detail: z.string().nullable(),
    options: z.array(
      z.looseObject({
        id: z.string(),
        label: z.string(),
        tone: z.enum(["primary", "default", "danger"]),
      }),
    ),
  }),
  z.looseObject({
    kind: z.literal("question"),
    requestId: z.string(),
    runId: z.string().nullable(),
    questions: z.array(ChatQuestionSchema),
  }),
]);
export type ChatRequest = z.infer<typeof ChatRequestSchema>;

/** A chat its Inbox decision has not started yet: how it is getting on, and its retry. */
export const ChatStartSchema = z.looseObject({
  state: z.enum(["starting", "uncertain", "failed"]),
  /** Present when the Space host could not start it, or may have. */
  reason: z.string().nullable(),
  /** The Inbox decision `inbox.decide` sends again, when Core would admit it. */
  retry: z.looseObject({ entryId: z.string(), proposalId: z.string() }).nullable(),
});
export type ChatStart = z.infer<typeof ChatStartSchema>;

/** How far a chat's next message may take it: null where it can go, otherwise why it cannot. */
export const ChatAgentSwitchSchema = z.looseObject({
  /** To another Agent, which receives the conversation so far. */
  otherAgentReason: z.string().nullable(),
  /** To another model of the chat's own Agent. */
  otherModelReason: z.string().nullable(),
});
export type ChatAgentSwitch = z.infer<typeof ChatAgentSwitchSchema>;

export const ChatStateSchema = z.looseObject({
  status: ChatStatusSchema,
  activeRunId: z.string().nullable(),
  queuedCount: z.number().int(),
  requests: z.array(ChatRequestSchema),
  agentLabel: z.string().nullable(),
  /**
   * What the chat's next message runs on, when its host runs it. Its effort is the one in force,
   * so a chat nobody chose an effort for reports its model's own.
   */
  agent: AgentChoiceSchema.nullable().default(null),
  /** Null when its host does not take a model for a chat it already runs. */
  agentSwitch: ChatAgentSwitchSchema.nullable().default(null),
  /** Null when this phone can send; otherwise why it cannot. */
  sendBlockedReason: z.string().nullable(),
  /**
   * Null when this phone's Member may stop the chat's current work; otherwise why not. Core lets
   * the Run's requester, the chat's owner and the Space Owners stop it.
   */
  stopBlockedReason: z.string().nullable().default(null),
  settledAt,
  archived: z.boolean().default(false),
  /** The reader may archive or restore the chat; see `ChatSummary.canManage`. */
  canManage: z.boolean().default(false),
  /** Present while an Inbox decision has not started this chat. */
  start: ChatStartSchema.nullable().optional(),
});
export type ChatState = z.infer<typeof ChatStateSchema>;

export const ChatSnapshotSchema = z.looseObject({
  sessionId: z.string(),
  /**
   * Counts what the Host has told this channel about this chat. A patch carries the revision it
   * produces: a phone drops one at or below what it holds, applies the next, and re-opens on a gap.
   */
  revision: z.number().int(),
  title: z.string(),
  projectName: z.string().nullable(),
  state: ChatStateSchema,
  /** Oldest first: the newest bounded window of the transcript. */
  items: z.array(ChatItemSchema),
  /** Pass to `chat.history` for the items before this window. */
  historyCursor: z.string().nullable(),
});
export type ChatSnapshot = z.infer<typeof ChatSnapshotSchema>;

export const ChatPatchOpSchema = z.discriminatedUnion("op", [
  z.looseObject({ op: z.literal("upsert"), item: ChatItemSchema }),
  /**
   * Text appended to an assistant or thinking item. `offset` is the UTF-16 length the phone must
   * already hold; on a mismatch it re-opens the chat.
   */
  z.looseObject({
    op: z.literal("append"),
    itemId: z.string(),
    offset: z.number().int(),
    text: z.string(),
  }),
  z.looseObject({ op: z.literal("remove"), itemId: z.string() }),
  z.looseObject({ op: z.literal("state"), state: ChatStateSchema }),
  z.looseObject({ op: z.literal("title"), title: z.string() }),
]);
export type ChatPatchOp = z.infer<typeof ChatPatchOpSchema>;

export const ChatResponseSchema = z.discriminatedUnion("kind", [
  z.looseObject({
    kind: z.literal("option"),
    optionId: z.string(),
    feedback: z.string().nullable(),
  }),
  /** Answers by question id; each is the chosen option ids or free text. */
  z.looseObject({ kind: z.literal("answers"), answers: z.record(z.string(), z.array(z.string())) }),
]);
export type ChatResponse = z.infer<typeof ChatResponseSchema>;

export const RpcErrorSchema = z.looseObject({
  code: z.enum([
    "invalid_params",
    "unknown_method",
    "not_found",
    "conflict",
    "rejected",
    "inbox_snooze_time_passed",
    "unavailable",
    "capability_unavailable",
    "internal",
  ]),
  message: z.string(),
  /** Whether repeating the same request, with the same identities, may succeed. */
  retryable: z.boolean(),
});
export type RpcError = z.infer<typeof RpcErrorSchema>;
