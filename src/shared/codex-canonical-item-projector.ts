import { questionRepliesText } from "@nodex/agent-runtime/orchestration/AsyncQuestionReplyBatch";
import {
  codexAnswerModerationNotice,
  codexAnswerModerationWithholdsText,
} from "./codex-answer-moderation";
import type { CodexUserMessageOrigin } from "./codex-conversation-state/codex-conversation-state";
import {
  isHistoricalAutomationPrompt,
  parseAutomationHeartbeatPrompt,
  projectAutomationHeartbeatReply,
} from "./automation-heartbeat";
import { readPageReferencesAdditionalContext, withoutPageReferenceInput } from "./page-reference";
import {
  EMPTY_THREAD_TEXT_SELECTION_CONTEXT,
  hasThreadTextSelections,
  readThreadTextSelectionAdditionalContext,
  withoutThreadTextSelectionInput,
} from "./thread-text-selection";
import { projectCodexSubagentPathDisplayName } from "./codex-subagent-display";
import { areStructurallyEqual } from "./structural-equality";
import { trimMarkdownBlankLines } from "./markdown-text-boundaries";
import {
  expandCodexAsyncQuestions,
  decodeCodexAsyncQuestionReplies,
} from "./codex-async-user-input";
import type { TurnStatus } from "@nodex/codex-app-server-protocol/v2/TurnStatus";
import {
  formatCodexContextCompactionLabel,
  resolveCodexContextCompactionStatus,
} from "./codex-context-compaction-presentation";
import {
  buildCodexFileChangeFromProtocol,
  buildCodexFileChangeMap,
  isCodexVisualizationPath,
} from "./codex-file-change";
import { resolveCodexFileChangeActivity } from "./codex-file-change-activity";
import {
  buildCodexUserAttachmentsFromContent,
  buildCodexUserAttachmentsFromInput,
} from "./codex-user-attachment-projection";
import { projectCodexParsedCommand } from "./codex-command-action-projection";
import { projectCodexMcpToolCall } from "./codex-mcp-tool-call";
import { inspectedStepImage, projectToolResultStepImages } from "./codex-step-images";
import { readWebSearchSources } from "./codex-web-search";
import { projectNativeAutomationUpdate } from "./nodex-app-tools/automation-projection";
import { AutomationTriggerSchema } from "./schemas/automation";
import { parseCodexDelegationText } from "./codex-delegation";
import { splitPastedTextNotes } from "./pasted-text-attachments";
import { decodeUntrustedAppMessage } from "./codex-untrusted-app-input";
import { projectCodexReasoningSummary } from "./codex-reasoning-projection";
import {
  buildAutomaticApprovalReviewSummary,
  normalizeAutomaticApprovalReviewPayload,
} from "./codex-transcript-special-items";
import type {
  CodexCanonicalItem,
  CodexCanonicalSteeringUserMessageItem,
  CodexCanonicalTurnParams,
  CodexCanonicalTurnState,
} from "./codex-conversation-state/codex-conversation-state";
import { buildCodexSteeringCompareKey } from "./codex-conversation-state/codex-steering-compare";
import { readCodexCanonicalThreadGoalTranscriptProjection } from "./codex-conversation-state/codex-thread-goal-transcript";
import type {
  AutomationUpdateView,
  CodexCommandAction,
  CodexDynamicToolCallView,
  CodexFileChange,
  CodexFileChangeView,
  CodexItemStatus,
  CodexItemView,
  CodexMcpToolCallView,
  CodexReviewDiffCommentAttachment,
  CodexSteeringRestoreMessage,
  CodexSteeringUserInput,
} from "./types";

export interface ProjectCodexCanonicalItemViewsOptions {
  readonly observedAtMs: number;
  readonly turnStatus: TurnStatus;
  readonly lifecycleStatusByItemId?: Readonly<Record<string, CodexItemStatus>>;
  readonly commandExecutionStartedAtMsById?: Readonly<Record<string, number>>;
  readonly interruptedCommandExecutionItemIds?: readonly string[];
  readonly isBackgroundSubagentsEnabled?: boolean;
  /** A fragment keeps its parent Turn's positional work boundary. */
  readonly lastNonUserWorkItemId?: string | null;
}

export interface ProjectCodexCanonicalTurnItemViewsInput extends ProjectCodexCanonicalItemViewsOptions {
  readonly threadId: string;
  readonly turnId: string | null;
  readonly items: readonly CodexCanonicalItem[];
}

export interface ProjectCodexCanonicalVisibleTurnItemViewsInput extends ProjectCodexCanonicalTurnItemViewsInput {
  readonly hasVisibleTurnParamsUserMessage?: boolean;
  readonly params: CodexCanonicalTurnParams;
  readonly preserveServerUserMessages?: boolean;
  /** A fragment may suppress only its parent's proven opening echo; null forbids inference. */
  readonly openingUserMessageId?: string | null;
}

export interface ProjectCodexCanonicalTurnViewsInput {
  readonly threadId: string;
  readonly turn: CodexCanonicalTurnState;
  readonly turnKey?: string;
  readonly observedAtMs: number;
  readonly isBackgroundSubagentsEnabled?: boolean;
  readonly preserveServerUserMessages?: boolean;
  readonly lastNonUserWorkItemId?: string | null;
  readonly openingUserMessageId?: string | null;
}

/** A complete turn view can include app-owned params fields absent from ThreadItem. */
export type CodexCanonicalTurnView = CodexItemView;

interface ItemProjectionContext extends ProjectCodexCanonicalItemViewsOptions {
  readonly threadId: string;
  readonly turnId: string | null;
  readonly isLastNonUserWorkItem: boolean;
}

function assertNever(value: never): never {
  throw new Error(`Unhandled canonical item: ${JSON.stringify(value)}`);
}

function buildBaseView(
  item: CodexCanonicalItem,
  context: ItemProjectionContext,
): Pick<
  CodexItemView,
  | "createdAt"
  | "itemId"
  | "rawItem"
  | "rawItemId"
  | "rawItemType"
  | "threadId"
  | "turnId"
  | "type"
  | "updatedAt"
  | "outputVersion"
> {
  return {
    threadId: context.threadId,
    turnId: context.turnId,
    itemId: item.id,
    rawItemId: item.id,
    rawItemType: item.type,
    type: item.type,
    rawItem: item,
    createdAt: context.observedAtMs,
    updatedAt: context.observedAtMs,
    ...(item.outputVersion ? { outputVersion: item.outputVersion } : {}),
  };
}

function resolveCanonicalItemStatus(
  item: CodexCanonicalItem,
  context: ItemProjectionContext,
): CodexItemStatus | undefined {
  const lifecycleStatus = context.lifecycleStatusByItemId?.[item.id];
  if (lifecycleStatus !== undefined) return lifecycleStatus;

  if (
    "status" in item &&
    (item.status === "inProgress" ||
      item.status === "completed" ||
      item.status === "failed" ||
      item.status === "declined" ||
      item.status === "interrupted")
  ) {
    return item.status;
  }

  return context.turnStatus === "inProgress" ? undefined : "completed";
}

function resolveWebSearchCompleted(
  item: Extract<
    CodexCanonicalItem,
    {
      type: "webSearch";
    }
  >,
  context: ItemProjectionContext,
): boolean {
  const lifecycleStatus = context.lifecycleStatusByItemId?.[item.id];
  if (lifecycleStatus !== undefined) return lifecycleStatus !== "inProgress";
  if (context.turnStatus !== "inProgress") return true;
  return !context.isLastNonUserWorkItem;
}

/**
 * Reports the non-positional turn-status dependencies owned by individual
 * projector branches. Item lifecycle status is carried by the canonical
 * Turn context instead of inferred from sibling position.
 */
export function doesCodexCanonicalItemProjectionChangeWithTurnStatus(
  item: CodexCanonicalItem,
  beforeStatus: TurnStatus,
  afterStatus: TurnStatus,
): boolean {
  if (beforeStatus === afterStatus) return false;

  switch (item.type) {
    case "agentMessage":
      return beforeStatus === "inProgress" || afterStatus === "inProgress";
    case "commandExecution":
      return (
        item.status === "inProgress" &&
        (beforeStatus === "interrupted") !== (afterStatus === "interrupted")
      );
    case "mcpToolCall":
      return (
        item.status === "inProgress" &&
        (beforeStatus === "inProgress") !== (afterStatus === "inProgress")
      );
    case "automaticApprovalReview":
      return (
        item.status === "inProgress" &&
        (beforeStatus === "interrupted") !== (afterStatus === "interrupted")
      );
    case "contextCompaction": {
      const statusIn = (turnStatus: TurnStatus) =>
        resolveCodexContextCompactionStatus({ completed: item.completed, turnStatus });
      return statusIn(beforeStatus) !== statusIn(afterStatus);
    }
    default:
      return false;
  }
}

const MEMORY_CITATION_MARKERS = ["<oai-mem-citation>", "[oai-mem-citation]"];
function nextMemoryCitation(text: string, start = 0): number {
  const offsets = MEMORY_CITATION_MARKERS.map((marker) => text.indexOf(marker, start)).filter(
    (offset) => offset >= 0,
  );
  return offsets.length ? Math.min(...offsets) : -1;
}
function stripUnclosedMemoryCitation(text: string): string {
  let citation = nextMemoryCitation(text);
  if (citation < 0) return text;
  let position = 0;
  while (position < text.length) {
    const opening = text.indexOf("`", position);
    if (opening < 0) break;
    let escapes = 0;
    while (text[opening - escapes - 1] === "\\") escapes += 1;
    if (escapes % 2 === 1) {
      position = opening + 1;
      continue;
    }
    let content = opening + 1;
    while (text[content] === "`") content += 1;
    const marker = text.slice(opening, content);
    let closing = text.indexOf(marker, content);
    while (closing >= 0 && (text[closing - 1] === "`" || text[closing + marker.length] === "`"))
      closing = text.indexOf(marker, closing + marker.length);
    if (closing < 0) {
      position = content;
      continue;
    }
    if (
      citation >= content &&
      citation < closing &&
      MEMORY_CITATION_MARKERS.includes(text.slice(content, closing).trim())
    )
      citation = nextMemoryCitation(text, citation + 1);
    position = closing + marker.length;
  }
  return citation < 0 ? text : text.slice(0, citation);
}

export function isCodexStartupToolPrewarmText(text: string): boolean {
  return text.startsWith("<startup_tool_prewarm>");
}

/**
 * The reply as a person reads it, with its heartbeat decision when it carries one. A reply whose
 * only text so far is an unfinished envelope stays hidden, like any other withheld prefix; a
 * settled envelope keeps its (possibly empty) reply so the beat it closes can be read.
 */
function projectAssistantReply(text: string, streaming: boolean) {
  const reply = projectAutomationHeartbeatReply(text, streaming);
  const withheld = !reply.heartbeat && reply.text.trim() === "" && text.trim() !== "";
  return {
    markdownText: withheld ? null : projectAssistantMarkdown(reply.text, streaming),
    heartbeat: reply.heartbeat,
  };
}

export function projectAssistantText(text: string, streaming: boolean): string | null {
  return projectAssistantReply(text, streaming).markdownText;
}

export function projectAssistantMarkdown(text: string, streaming: boolean): string | null {
  const withoutMemoryCitations = stripUnclosedMemoryCitation(
    text.replace(
      /(?:<oai-mem-citation>|\[oai-mem-citation\])(?:(?!(?:<oai-mem-citation>|\[oai-mem-citation\])).)*?<\/oai-mem-citation>/gs,
      "",
    ),
  );
  const partialCitationIndex = streaming ? withoutMemoryCitations.lastIndexOf("<") : -1;
  const withoutPartialCitation =
    partialCitationIndex >= 0 &&
    "<oai-mem-citation>".startsWith(withoutMemoryCitations.slice(partialCitationIndex))
      ? withoutMemoryCitations.slice(0, partialCitationIndex)
      : withoutMemoryCitations;
  const trimmedStart = withoutPartialCitation.trimStart();
  if (
    withoutPartialCitation.trim() === "<EXTERNAL SESSION IMPORTED>" ||
    trimmedStart.startsWith("[external tool call:") ||
    trimmedStart.startsWith("[external tool result]") ||
    trimmedStart.startsWith("[external tool result:")
  ) {
    return null;
  }

  let hiddenBlock: "call" | "result" | null = null;
  let removed = withoutPartialCitation !== text;
  const retainedLines: string[] = [];
  for (const line of withoutPartialCitation.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (hiddenBlock) {
      removed = true;
      if (trimmed === `[/external_agent_tool_${hiddenBlock}]`) hiddenBlock = null;
      continue;
    }

    const opener = /^\[external_agent_tool_(call|result)(?::[^\]]*)?\]$/.exec(trimmed);
    if (opener) {
      hiddenBlock = opener[1] as "call" | "result";
      removed = true;
      continue;
    }
    retainedLines.push(line);
  }

  if (!removed) return text;
  const projected = trimMarkdownBlankLines(retainedLines.join("\n").replace(/\n{3,}/g, "\n\n"));
  return projected.length === 0 ? null : projected;
}

function projectUserMessageText(content: readonly CodexSteeringUserInput[]): string {
  return content
    .flatMap((input) =>
      input.type === "text" ? [decodeUntrustedAppMessage(input)?.text ?? input.text] : [],
    )
    .join("\n");
}

export function areCodexCanonicalTurnParamsEqual(
  left: CodexCanonicalTurnParams,
  right: CodexCanonicalTurnParams,
): boolean {
  return areStructurallyEqual(left, right);
}

function isUserMessageDuplicatePreludeItem(item: CodexCanonicalItem): boolean {
  switch (item.type) {
    case "automaticApprovalReview":
    case "forkedFromConversation":
    case "modelChanged":
    case "modelRerouted":
    case "personalityChanged":
    case "remoteTaskCreated":
    case "worktreeInit":
      return true;
    default:
      return false;
  }
}

function isDuplicateServerUserMessage(input: {
  readonly items: readonly CodexCanonicalItem[];
  readonly itemIndex: number;
  readonly item: Extract<
    CodexCanonicalItem,
    {
      type: "userMessage";
    }
  >;
  readonly params: CodexCanonicalTurnParams;
}): boolean {
  const matchesClientId =
    input.item.clientId !== null &&
    input.params.clientUserMessageId != null &&
    input.item.clientId === input.params.clientUserMessageId;
  const matchesInput = areStructurallyEqual(input.item.content, input.params.input);
  if (!matchesClientId && !matchesInput) return false;

  for (let index = 0; index < input.itemIndex; index += 1) {
    const precedingItem = input.items[index];
    if (!precedingItem || !isUserMessageDuplicatePreludeItem(precedingItem)) return false;
  }
  return true;
}

function collectCodexCanonicalDuplicateUserMessageIds(
  items: readonly CodexCanonicalItem[],
  params: CodexCanonicalTurnParams,
): ReadonlySet<string> {
  const duplicateIds = new Set<string>();
  items.forEach((item, itemIndex) => {
    if (item.type !== "userMessage") return;
    if (!isDuplicateServerUserMessage({ items, itemIndex, item, params })) return;
    duplicateIds.add(item.id);
  });
  return duplicateIds;
}

/** The params-owned row keeps its display key while retaining its proven native opening identity. */
export function resolveCodexCanonicalTurnOpeningUserMessageId(
  turn: Pick<CodexCanonicalTurnState, "items" | "itemsPagination" | "params">,
): string | undefined {
  const openingId = turn.itemsPagination?.openingUserMessageId;
  if (openingId !== undefined) return openingId ?? undefined;

  const item = turn.items.find((candidate, itemIndex) => {
    if (candidate?.type !== "userMessage") return false;
    if (
      turn.itemsPagination?.hasLoadedOldest === false &&
      (candidate.clientId === null || candidate.clientId !== turn.params.clientUserMessageId)
    ) {
      return false;
    }
    return isDuplicateServerUserMessage({
      items: turn.items,
      itemIndex,
      item: candidate,
      params: turn.params,
    });
  });
  return item?.id;
}

function projectServerUserMessageAsSteered(view: CodexItemView): CodexItemView {
  return {
    ...view,
    type: "steered",
    normalizedKind: "systemEvent",
    semanticKind: "steered",
    status: "completed",
    role: undefined,
    userAttachments: undefined,
    commentAttachments: undefined,
    deliveryStatus: undefined,
    markdownText: "Steered conversation",
  };
}

export function collectCodexCanonicalUserMessageVisibilityChangedOwnerIds(input: {
  readonly beforeItems: readonly CodexCanonicalItem[];
  readonly beforeParams: CodexCanonicalTurnParams;
  readonly afterItems: readonly CodexCanonicalItem[];
  readonly afterParams: CodexCanonicalTurnParams;
}): ReadonlySet<string> {
  const beforeIds = collectCodexCanonicalDuplicateUserMessageIds(
    input.beforeItems,
    input.beforeParams,
  );
  const afterIds = collectCodexCanonicalDuplicateUserMessageIds(
    input.afterItems,
    input.afterParams,
  );
  return new Set([
    ...[...beforeIds].filter((itemId) => !afterIds.has(itemId)),
    ...[...afterIds].filter((itemId) => !beforeIds.has(itemId)),
  ]);
}

export function isReviewDiffCommentAttachment(
  value: unknown,
): value is CodexReviewDiffCommentAttachment {
  const attachment = asJsonObject(value);
  const position = asJsonObject(attachment?.position);
  if (
    attachment?.type !== "comment" ||
    typeof attachment.id !== "string" ||
    !Array.isArray(attachment.content) ||
    !attachment.content.every((part) => {
      const contentPart = asJsonObject(part);
      return contentPart?.content_type === "text" && typeof contentPart.text === "string";
    }) ||
    typeof attachment.createdAt !== "number" ||
    (position?.side !== "left" && position?.side !== "right") ||
    typeof position.path !== "string" ||
    typeof position.line !== "number"
  ) {
    return false;
  }

  return true;
}

/** Codex's own messages carry their answers only in its reply envelope. */
function questionRepliesFromUserInput(input: readonly { readonly type: string }[], text: string) {
  if (input.filter((entry) => entry.type === "text").length !== 1) return undefined;
  return decodeCodexAsyncQuestionReplies(text) ?? undefined;
}

/** A settled reply cannot keep sending pending input. Uncertain delivery stays unconfirmed. */
const runtimeInputDelivery = (
  delivery: Extract<CodexCanonicalItem, { type: "userMessage" }>["runtimeDelivery"],
  turnStatus?: TurnStatus,
) => {
  if (delivery === "not_sent") return "not-sent";
  if (delivery !== "pending" && delivery !== "unknown") return undefined;
  if (delivery === "pending" && (turnStatus === "failed" || turnStatus === "interrupted"))
    return "not-sent";
  return delivery;
};

function projectUserAutomation(text: string, origin?: CodexUserMessageOrigin) {
  const heartbeat = parseAutomationHeartbeatPrompt(text);
  const userMessageOrigin =
    (origin?.kind === "automation" && origin.automationId !== null) ||
    (!heartbeat && !isHistoricalAutomationPrompt(text))
      ? origin
      : { kind: "automation" as const, automationId: heartbeat?.automationId ?? null };
  return {
    text: heartbeat?.instructions ?? text,
    fields: {
      ...(userMessageOrigin ? { userMessageOrigin } : {}),
      ...(heartbeat ? { heartbeatPrompt: true as const } : {}),
    },
  };
}

function projectTurnParamsUserView(input: {
  readonly threadId: string;
  readonly turnId: string | null;
  readonly turnKey: string;
  readonly params: CodexCanonicalTurnParams;
  readonly rawItemId?: string;
  /** The server message this row stands in for; its sender and delivery markers carry over. */
  readonly opening?: Extract<CodexCanonicalItem, { type: "userMessage" }>;
  readonly blocked: boolean;
  readonly turnStatus?: TurnStatus;
  readonly observedAtMs: number;
  readonly goalProjection: ReturnType<typeof readCodexCanonicalThreadGoalTranscriptProjection>;
}): CodexCanonicalTurnView | null {
  const itemId = `${input.turnKey}:input`;
  const deliveryStatus = input.blocked
    ? "not-sent"
    : runtimeInputDelivery(input.opening?.runtimeDelivery, input.turnStatus);
  const textSelections = readThreadTextSelectionAdditionalContext(input.params.additionalContext);
  const pageReferences = readPageReferencesAdditionalContext(input.params.additionalContext);
  const rawCommentAttachments = input.params.commentAttachments ?? [];
  const commentAttachments = rawCommentAttachments.filter(isReviewDiffCommentAttachment);
  const { input: messageInput, pastedTexts } = splitPastedTextNotes(input.params.input);
  const rawMarkdownText = buildCodexSteeringCompareKey(
    withoutPageReferenceInput(
      withoutThreadTextSelectionInput(messageInput, textSelections),
      pageReferences,
    ).map((entry) => {
      const message = decodeUntrustedAppMessage(entry);
      return entry.type === "text" && message ? { ...entry, text: message.text } : entry;
    }),
    rawCommentAttachments,
  ).rawText;
  const automation = projectUserAutomation(rawMarkdownText, input.opening?.origin);
  const delegation = parseCodexDelegationText(rawMarkdownText);
  const questionReplies =
    input.opening?.questionReplies ??
    questionRepliesFromUserInput(input.params.input, rawMarkdownText);
  const respondedBy = input.params.questionResponse?.respondedBy ?? input.opening?.respondedBy;
  const markdownText =
    input.goalProjection?.message ??
    delegation?.input ??
    (questionReplies ? questionRepliesText(questionReplies) : automation.text);
  const userAttachments = [
    ...buildCodexUserAttachmentsFromInput(
      input.params.input,
      input.params.attachments ?? [],
      itemId,
      input.opening?.imageOriginals,
    ),
    ...pastedTexts,
    ...(input.opening?.pastedTexts ?? []),
    ...(input.opening?.recordings ?? []),
  ];
  // Turn params carry only sendable input; missing imported pictures live on the opening item.
  const unavailableImages = input.opening?.unavailableImages ?? [];
  if (
    !automation.fields.heartbeatPrompt &&
    markdownText.trim().length === 0 &&
    userAttachments.length === 0 &&
    commentAttachments.length === 0 &&
    !hasThreadTextSelections(textSelections) &&
    pageReferences.length === 0 &&
    unavailableImages.length === 0
  ) {
    return null;
  }

  return {
    threadId: input.threadId,
    turnId: input.turnId,
    itemId,
    ...(input.rawItemId ? { rawItemId: input.rawItemId, rawItemType: "userMessage" } : {}),
    type: "userMessage",
    normalizedKind: "userMessage",
    semanticKind: "userMessage",
    role: "user",
    status: !input.blocked && deliveryStatus === "not-sent" ? "failed" : "completed",
    markdownText,
    questionReplies,
    ...(respondedBy ? { respondedBy } : {}),
    ...(input.goalProjection ? { goal: true } : {}),
    ...automation.fields,
    ...(automation.fields.heartbeatPrompt && input.opening?.startedAtMs != null
      ? { startedAtMs: input.opening.startedAtMs }
      : {}),
    ...(input.opening?.inputIntent ? { userInputIntent: input.opening.inputIntent } : {}),
    ...(input.opening?.mods ? { messageMods: input.opening.mods } : {}),
    ...(deliveryStatus ? { deliveryStatus } : {}),
    ...(commentAttachments.length === 0 ? {} : { commentAttachments: [...commentAttachments] }),
    ...(hasThreadTextSelections(textSelections) ? { textSelections } : {}),
    ...(pageReferences.length ? { pageReferences } : {}),
    ...(userAttachments.length === 0 ? {} : { userAttachments }),
    ...(unavailableImages.length === 0 ? {} : { unavailableImages }),
    ...(input.goalProjection
      ? {}
      : {
          rawItem: {
            id: itemId,
            type: "userMessage",
            clientId: input.params.clientUserMessageId ?? null,
            content: [...input.params.input],
            attachments: [...(input.params.attachments ?? [])],
            commentAttachments: [...commentAttachments],
          },
        }),
    createdAt: input.observedAtMs,
    updatedAt: input.observedAtMs,
  };
}

function projectSteeringUserMessage(
  item: CodexCanonicalSteeringUserMessageItem,
  context: ItemProjectionContext,
): CodexItemView[] {
  const { input, pastedTexts } = splitPastedTextNotes(item.input);
  const rawText = projectUserMessageText(input);
  const automation = projectUserAutomation(rawText);
  const questionReplies = questionRepliesFromUserInput(item.input, rawText);
  const markdownText = questionReplies ? questionRepliesText(questionReplies) : automation.text;
  const contentAttachments = [
    ...buildCodexUserAttachmentsFromContent(item.input, item.id),
    ...pastedTexts,
  ];
  if (markdownText.trim().length === 0 && contentAttachments.length === 0) return [];

  return [
    {
      ...buildBaseView(item, context),
      normalizedKind: "userMessage",
      semanticKind: "userMessage",
      role: "user",
      status: "completed",
      markdownText,
      questionReplies,
      ...automation.fields,
      ...(item.restoreMessage.questionResponse
        ? { respondedBy: item.restoreMessage.questionResponse.respondedBy }
        : {}),
      steeringStatus: item.status,
      steeringInput: [...item.input],
      steeringCompareKey: JSON.stringify(item.compareKey),
      steeringRestoreMessage: item.restoreMessage as unknown as CodexSteeringRestoreMessage,
      steeringTargetTurnId: item.targetTurnId,
      steeringTargetTurnStartedAtMs: item.targetTurnStartedAtMs,
      ...(contentAttachments.length === 0 ? {} : { userAttachments: contentAttachments }),
    },
  ];
}

function projectCommandActions(
  item: Extract<
    CodexCanonicalItem,
    {
      type: "commandExecution";
    }
  >,
  context: ItemProjectionContext,
): CodexItemView[] {
  const actions: readonly CodexCommandAction[] =
    item.commandActions.length > 0
      ? item.commandActions
      : [{ type: "unknown", command: item.command }];
  const interrupted =
    item.status === "inProgress" &&
    (context.turnStatus === "interrupted" ||
      context.interruptedCommandExecutionItemIds?.includes(item.id) === true);
  const executionStatus: CodexItemStatus = interrupted ? "interrupted" : item.status;
  const outputExists = item.aggregatedOutput !== null || item.exitCode !== null;

  return actions.map((action, index) => {
    const callId = actions.length > 1 ? `${item.id}:${index}` : item.id;
    const command = action.command.trim();
    return {
      ...buildBaseView(item, context),
      itemId: callId,
      normalizedKind: "commandExecution",
      semanticKind: "exec",
      callId,
      ...(callId === item.id ? {} : { commandExecutionItemId: item.id }),
      command,
      cmd: command.length > 0 ? [command] : [],
      cwd: item.cwd || null,
      processId: item.processId,
      commandActions: [action],
      aggregatedOutput: outputExists ? (item.aggregatedOutput ?? "") : null,
      ...(item.outputOmitted ? { outputOmitted: true } : {}),
      exitCode: outputExists ? item.exitCode : null,
      durationMs: item.durationMs,
      startedAtMs: context.commandExecutionStartedAtMsById?.[item.id],
      status: executionStatus,
      executionStatus,
      parsedCmd: projectCodexParsedCommand(action, executionStatus !== "inProgress"),
      approvalRequestId: null,
      proposedExecpolicyAmendment: null,
    };
  });
}

function resolveFileChangeKind(
  change: Extract<
    CodexCanonicalItem,
    {
      type: "fileChange";
    }
  >["changes"][number],
): "add" | "delete" | "update" {
  return change.kind.type;
}

function projectFileChange(
  item: Extract<
    CodexCanonicalItem,
    {
      type: "fileChange";
    }
  >,
  context: ItemProjectionContext,
): CodexItemView[] {
  const ordinaryChanges: CodexFileChange[] = [];
  const visualizationKinds = new Map<string, "create" | "update">();
  for (const change of item.changes) {
    const kind = resolveFileChangeKind(change);
    const movePath = change.kind.type === "update" ? change.kind.move_path : null;
    const projectedPath = movePath ?? change.path;
    if (isCodexVisualizationPath(projectedPath)) {
      if (kind === "add") visualizationKinds.set(projectedPath, "create");
      if (kind === "update" && visualizationKinds.get(projectedPath) !== "create") {
        visualizationKinds.set(projectedPath, "update");
      }
      continue;
    }

    const projected = buildCodexFileChangeFromProtocol({
      path: change.path,
      kind,
      diff: change.diff,
      movePath,
      ...(change.lineCounts === undefined ? {} : { lineCounts: change.lineCounts }),
      ...(change.diffWithheld ? { diffWithheld: true } : {}),
    });
    if (projected) ordinaryChanges.push(projected);
  }

  const visualizationActivities =
    item.status === "inProgress" || item.status === "completed"
      ? [...visualizationKinds].map(([path, kind]) => ({ path, kind }))
      : [];

  const fileChange: CodexFileChangeView = {
    changes: buildCodexFileChangeMap(ordinaryChanges),
    ...(visualizationActivities.length === 0 ? {} : { visualizationActivities }),
  };
  const activity = resolveCodexFileChangeActivity({
    status: item.status,
    fileChange,
  });
  if (activity.visibility === "suppressed") return [];
  const projectedFileChange: CodexFileChangeView = {
    ...fileChange,
    success: activity.success,
    ...(item.outputOmitted ? { outputOmitted: true } : {}),
  };
  return [
    {
      ...buildBaseView(item, context),
      normalizedKind: "fileChange",
      semanticKind: "patch",
      callId: item.id,
      status: item.status,
      fileChange: projectedFileChange,
      approvalRequestId: null,
      grantRoot: null,
    },
  ];
}

function asJsonObject(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function parseAutomationResult(
  contentItems: Extract<
    CodexCanonicalItem,
    {
      type: "dynamicToolCall";
    }
  >["contentItems"],
): AutomationUpdateView["result"] {
  for (const contentItem of contentItems ?? []) {
    if (contentItem.type !== "inputText") continue;
    try {
      const parsed = asJsonObject(JSON.parse(contentItem.text));
      const automationId =
        typeof parsed?.automationId === "string" ? parsed.automationId.trim() : "";
      if (!automationId) continue;
      const operation =
        parsed?.operation === "create" ||
        parsed?.operation === "update" ||
        parsed?.operation === "delete"
          ? parsed.operation
          : null;
      const deleteStatus =
        parsed?.deleteStatus === "deleted" || parsed?.deleteStatus === "not_found"
          ? parsed.deleteStatus
          : undefined;
      const rawSnapshot = asJsonObject(parsed?.snapshot);
      const trigger = AutomationTriggerSchema.safeParse(rawSnapshot?.trigger);
      const snapshot:
        | NonNullable<NonNullable<AutomationUpdateView["result"]>["snapshot"]>
        | undefined =
        rawSnapshot &&
        (rawSnapshot.kind === "cron" || rawSnapshot.kind === "heartbeat") &&
        typeof rawSnapshot.name === "string" &&
        trigger.success
          ? {
              kind: rawSnapshot.kind,
              name: rawSnapshot.name,
              trigger: trigger.data,
            }
          : undefined;
      return {
        automationId,
        operation,
        ...(deleteStatus ? { deleteStatus } : {}),
        ...(snapshot ? { snapshot } : {}),
      };
    } catch {
      continue;
    }
  }
  return null;
}

function projectAutomationUpdate(
  item: Extract<
    CodexCanonicalItem,
    {
      type: "dynamicToolCall";
    }
  >,
  context: ItemProjectionContext,
): CodexItemView[] {
  if (item.status !== "completed" || item.success !== true) return [];
  const args = asJsonObject(item.arguments);
  if (!args || typeof args.operation !== "string") return [];

  const result = parseAutomationResult(item.contentItems);
  const resolvedId =
    result?.automationId ??
    (typeof args.id === "string" && args.id.trim().length > 0 ? args.id : null);
  const snapshot = result?.operation === "delete" ? result.snapshot : undefined;
  return [
    {
      ...buildBaseView(item, context),
      normalizedKind: "systemEvent",
      semanticKind: "automationUpdate",
      status: "completed",
      automationUpdate: {
        callId: item.id,
        arguments: {
          ...args,
          ...(resolvedId ? { id: resolvedId } : {}),
          ...snapshot,
        },
        result,
      },
    },
  ];
}

function projectDynamicToolCall(
  item: Extract<
    CodexCanonicalItem,
    {
      type: "dynamicToolCall";
    }
  >,
  context: ItemProjectionContext,
): CodexItemView[] {
  if (item.tool === "automations_update") return projectAutomationUpdate(item, context);
  if (item.tool === "load_workspace_dependencies") return [];

  const dynamicToolCall: CodexDynamicToolCallView = {
    callId: item.id,
    namespace: item.namespace,
    tool: item.tool,
    arguments: item.arguments,
    status: item.status,
    contentItems: item.contentItems,
    success: item.success,
    durationMs: item.durationMs,
    ...(item.cwd ? { cwd: item.cwd } : {}),
    ...(item.displayTitle ? { displayTitle: item.displayTitle } : {}),
    ...(item.outputOmitted ? { outputOmitted: true } : {}),
    completed: item.status === "completed" || item.status === "failed",
  };
  const stepImages = projectToolResultStepImages(
    item.resultImageSources,
    (item.contentItems ?? []).flatMap((content) =>
      content.type === "inputImage" ? [content.imageUrl] : [],
    ),
  );
  return [
    {
      ...buildBaseView(item, context),
      normalizedKind: "toolCall",
      semanticKind: "dynamicToolCall",
      status: item.status,
      dynamicToolCall,
      ...(stepImages.length === 0 ? {} : { stepImages }),
    },
  ];
}

function projectSubagentDisplayStatus(
  kind: Extract<
    CodexCanonicalItem,
    {
      type: "subAgentActivity";
    }
  >["kind"],
): "active" | "updated" | "interrupted" | "completed" {
  if (kind === "started") return "active";
  if (kind === "interacted") return "updated";
  if (kind === "completed") return "completed";
  return "interrupted";
}

function projectErrorMessage(message: string, willRetry: boolean): string {
  if (!willRetry) {
    try {
      const parsed = asJsonObject(JSON.parse(message));
      const error = asJsonObject(parsed?.error);
      if (typeof error?.message === "string") return error.message;
    } catch {
      return message;
    }
    return message;
  }

  const reconnect = /^Reconnecting(?:\.\.\.)?\s+(\d+)\/(\d+)$/.exec(message.trim());
  return reconnect ? `Reconnecting ${reconnect[1]}/${reconnect[2]}` : message;
}
function shouldHidePolicyError(
  item: Extract<
    CodexCanonicalItem,
    {
      type: "error";
    }
  >,
): boolean {
  if (item.errorInfo === "cyberPolicy") return true;
  try {
    const parsed = asJsonObject(JSON.parse(item.message));
    const error = asJsonObject(parsed?.error);
    const message = typeof error?.message === "string" ? error.message : item.message;
    return (
      error?.code === "bio_policy" ||
      message.startsWith(
        "Invalid prompt: we've limited access to this content for safety reasons.",
      ) ||
      message.startsWith("This content was flagged for possible biological risk.")
    );
  } catch {
    return (
      item.message.startsWith(
        "Invalid prompt: we've limited access to this content for safety reasons.",
      ) || item.message.startsWith("This content was flagged for possible biological risk.")
    );
  }
}

export function isCodexCanonicalWorkItem(item: CodexCanonicalItem): boolean {
  return (
    item.type !== "userMessage" &&
    item.type !== "hookPrompt" &&
    item.type !== "steeringUserMessage" &&
    item.type !== "steered"
  );
}

function resolveLastNonUserWorkItemIndex(items: readonly CodexCanonicalItem[]): number {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item && isCodexCanonicalWorkItem(item)) return index;
  }
  return -1;
}

function projectCanonicalItemViews(
  item: CodexCanonicalItem,
  context: ItemProjectionContext,
): CodexItemView[] {
  switch (item.type) {
    case "hookPrompt": {
      const markdownText = item.fragments.map((fragment) => fragment.text).join("\n");
      if (markdownText.trim().length === 0) return [];
      return [
        {
          ...buildBaseView(item, context),
          normalizedKind: "userMessage",
          semanticKind: "userMessage",
          role: "user",
          markdownText,
          hookFeedback: true,
        },
      ];
    }
    case "agentMessage": {
      const questions = expandCodexAsyncQuestions(item);
      if (questions.length)
        return questions.map((question) => ({
          ...buildBaseView(item, context),
          itemId: question.id,
          rawItemId: item.id,
          normalizedKind: "assistantMessage",
          semanticKind: "assistantMessage",
          role: "assistant",
          assistantPhase: "commentary",
          markdownText: question.title,
          asyncQuestion: question,
          status: resolveCanonicalItemStatus(item, context),
        }));
      const status = resolveCanonicalItemStatus(item, context);
      const streaming =
        status === "inProgress" || (status === undefined && context.turnStatus === "inProgress");
      const answerModeration = codexAnswerModerationNotice(item.moderation);
      const { markdownText, heartbeat } = codexAnswerModerationWithholdsText(answerModeration)
        ? { markdownText: "", heartbeat: null }
        : projectAssistantReply(item.text, streaming);
      if (markdownText === null) return [];
      return [
        {
          ...buildBaseView(item, context),
          normalizedKind: "assistantMessage",
          semanticKind: "assistantMessage",
          role: "assistant",
          assistantPhase: item.phase ?? undefined,
          markdownText,
          ...(heartbeat ? { heartbeatReply: heartbeat } : {}),
          ...(answerModeration ? { answerModeration } : {}),
          ...(item.importedImages?.length ? { importedImages: item.importedImages } : {}),
          status,
        },
      ];
    }
    case "functionCallOutput":
      return [];
    case "runtimeNotice":
      return [
        {
          ...buildBaseView(item, context),
          normalizedKind: "systemEvent",
          semanticKind: "runtimeNotice",
          markdownText: item.message,
          runtimeNotice: item.notice,
          status: "completed",
        },
      ];
    case "delegatedTask": {
      const { type: _type, id: _id, ...delegatedTask } = item;
      return [
        {
          ...buildBaseView(item, context),
          normalizedKind: "toolCall",
          semanticKind: "delegatedTask",
          markdownText: item.title,
          delegatedTask,
          status:
            item.status === "running" || item.status === "waiting"
              ? "inProgress"
              : item.status === "failed"
                ? "failed"
                : item.status === "completed"
                  ? "completed"
                  : "interrupted",
        },
      ];
    }
    case "plan": {
      const status = resolveCanonicalItemStatus(item, context);
      return [
        {
          ...buildBaseView(item, context),
          normalizedKind: "plan",
          semanticKind: "proposedPlan",
          role: "assistant",
          markdownText: item.text,
          status,
        },
      ];
    }
    case "reasoning": {
      const status = resolveCanonicalItemStatus(item, context);
      const markdownText = projectCodexReasoningSummary(item.summary);
      if (!markdownText) return [];
      return [
        {
          ...buildBaseView(item, context),
          normalizedKind: "reasoning",
          semanticKind: "reasoning",
          markdownText,
          status,
          ...(item.startedAtMs !== undefined || item.durationMs !== undefined
            ? {
                thought: {
                  startedAtMs: item.startedAtMs ?? null,
                  durationMs: item.durationMs ?? null,
                },
              }
            : {}),
        },
      ];
    }
    case "commandExecution":
      return projectCommandActions(item, context);
    case "fileChange":
      return projectFileChange(item, context);
    case "mcpToolCall": {
      const mcpToolCall: CodexMcpToolCallView = {
        ...projectCodexMcpToolCall(item, context.turnStatus),
        callId: item.nativeCallId ?? item.id,
        ...(item.outputOmitted ? { outputOmitted: true } : {}),
      };
      const stepImages = projectToolResultStepImages(
        item.resultImageSources,
        mcpToolCall.result?.type === "success"
          ? mcpToolCall.result.content.flatMap((block) =>
              block.type === "image"
                ? [block.source ?? `data:${block.mimeType};base64,${block.data}`]
                : [],
            )
          : [],
      );
      return [
        {
          ...buildBaseView(item, context),
          normalizedKind: "toolCall",
          semanticKind: "mcpToolCall",
          status: item.status,
          mcpToolCall,
          ...(stepImages.length === 0 ? {} : { stepImages }),
          automationUpdate: projectNativeAutomationUpdate(item),
        },
      ];
    }
    case "dynamicToolCall":
      return projectDynamicToolCall(item, context);
    case "collabAgentToolCall":
      if (context.isBackgroundSubagentsEnabled === false || item.tool === "wait") return [];
      return [
        {
          ...buildBaseView(item, context),
          normalizedKind: "toolCall",
          semanticKind: "multiAgentAction",
          status: item.status,
        },
      ];
    case "subAgentActivity":
      if (context.isBackgroundSubagentsEnabled === false) return [];
      return [
        {
          ...buildBaseView(item, context),
          normalizedKind: "systemEvent",
          semanticKind: "subAgentActivity",
          status:
            item.kind === "completed"
              ? "completed"
              : item.kind === "interrupted"
                ? "interrupted"
                : "inProgress",
          subagentActivity: {
            agentThreadId: item.agentThreadId,
            displayName: projectCodexSubagentPathDisplayName(item.agentPath),
            displayStatus: projectSubagentDisplayStatus(item.kind),
            isMessage: item.kind === "interacted",
          },
        },
      ];
    case "todo-list": {
      const markdownText = item.plan
        .map(
          (step, index) =>
            `${index + 1}. [${step.status === "completed" ? "x" : " "}] ${step.step}`,
        )
        .join("\n");
      return [
        {
          ...buildBaseView(item, context),
          normalizedKind: "plan",
          semanticKind: "todoList",
          status: item.plan.every((step) => step.status === "completed")
            ? "completed"
            : "inProgress",
          markdownText: item.goal ? `${item.goal}\n\n${markdownText}` : markdownText,
          turnSteps: { goal: item.goal ?? null, steps: item.plan },
        },
      ];
    }
    case "planImplementation":
      return [
        {
          ...buildBaseView(item, context),
          normalizedKind: "planImplementation",
          semanticKind: "planImplementation",
          status: item.isCompleted ? "completed" : "inProgress",
          markdownText: item.planContent,
        },
      ];
    case "error":
      if (item.recovery.state === "failed" && shouldHidePolicyError(item)) return [];
      return [
        {
          ...buildBaseView(item, context),
          normalizedKind: "systemEvent",
          semanticKind: item.recovery.state === "failed" ? "systemError" : "streamError",
          status:
            item.recovery.state === "retrying"
              ? "inProgress"
              : item.recovery.state === "recovered"
                ? "completed"
                : item.recovery.state === "stopped"
                  ? "interrupted"
                  : "failed",
          markdownText: projectErrorMessage(item.message, item.recovery.state === "retrying"),
          additionalDetails: item.additionalDetails,
          recovery: item.recovery,
        },
      ];
    case "automaticApprovalReview": {
      const review = normalizeAutomaticApprovalReviewPayload(item);
      if (!review) return [];
      const status =
        item.status === "inProgress" && context.turnStatus === "interrupted"
          ? "aborted"
          : item.status;
      return [
        {
          ...buildBaseView(item, context),
          normalizedKind: "systemEvent",
          semanticKind: "automaticApprovalReview",
          status: status === "inProgress" ? "inProgress" : "completed",
          markdownText: buildAutomaticApprovalReviewSummary({ ...review, status }),
        },
      ];
    }
    case "remoteTaskCreated":
      return [
        {
          ...buildBaseView(item, context),
          normalizedKind: "systemEvent",
          semanticKind: "remoteTaskCreated",
          status: "completed",
        },
      ];
    case "personalityChanged":
      return [
        {
          ...buildBaseView(item, context),
          normalizedKind: "systemEvent",
          semanticKind: "personalityChanged",
          status: "completed",
        },
      ];
    case "forkedFromConversation":
      return [
        {
          ...buildBaseView(item, context),
          normalizedKind: "systemEvent",
          semanticKind: "forkedFromConversation",
          status: "completed",
        },
      ];
    case "modelChanged":
      return [
        {
          ...buildBaseView(item, context),
          normalizedKind: "systemEvent",
          semanticKind: "modelChanged",
          status: "completed",
        },
      ];
    case "modelRerouted":
      return [
        {
          ...buildBaseView(item, context),
          normalizedKind: "systemEvent",
          semanticKind: "modelRerouted",
          status: "completed",
        },
      ];
    case "autoReviewInterruptionWarning":
      return [
        {
          ...buildBaseView(item, context),
          normalizedKind: "systemEvent",
          semanticKind: "autoReviewInterruptionWarning",
          status: "completed",
          markdownText:
            "Automatic approval review rejected too many approval requests for this turn",
        },
      ];
    case "userInputResponse":
      return [
        {
          ...buildBaseView(item, context),
          normalizedKind: "userInputResponse",
          semanticKind: "userInputResponse",
          requestId: item.requestId,
          ...(item.respondedBy ? { respondedBy: item.respondedBy } : {}),
          status: item.completed ? "completed" : "inProgress",
          markdownText:
            item.questions.length === 1
              ? "Asked 1 question"
              : `Asked ${item.questions.length} questions`,
          userInputQuestions: item.questions.map((question) => ({
            ...question,
            isOther: question.isOther ?? false,
            isSecret: question.isSecret ?? false,
            options: [...question.options],
          })),
          userInputAnswers: Object.fromEntries(
            Object.entries(item.answers).map(([id, answers]) => [id, [...answers]]),
          ),
        },
      ];
    case "mcpServerElicitation":
      return [
        {
          ...buildBaseView(item, context),
          normalizedKind: "systemEvent",
          semanticKind: "mcpServerElicitation",
          requestId: item.requestId,
          status: item.completed ? "completed" : "inProgress",
          markdownText:
            "message" in item.elicitation ? item.elicitation.message : "MCP elicitation",
        },
      ];
    case "permissionRequest":
      return [
        {
          ...buildBaseView(item, context),
          normalizedKind: "systemEvent",
          semanticKind: "permissionRequest",
          requestId: item.requestId,
          status: item.completed ? "completed" : "inProgress",
          markdownText: item.reason ?? "Permission request",
        },
      ];
    case "webSearch":
      return [
        {
          ...buildBaseView(item, context),
          normalizedKind: "toolCall",
          semanticKind: "webSearch",
          webSearch: {
            query: item.query,
            action: item.action,
            completed: resolveWebSearchCompleted(item, context),
            sources: readWebSearchSources(item.results),
          },
        },
      ];
    case "contextCompaction": {
      const status = resolveCodexContextCompactionStatus({
        completed: item.completed,
        turnStatus: context.turnStatus,
      });
      const source = item.source ?? "automatic";
      return [
        {
          ...buildBaseView(item, context),
          normalizedKind: "systemEvent",
          semanticKind: "contextCompaction",
          status,
          markdownText: formatCodexContextCompactionLabel({ status, source }),
          contextCompaction: {
            status,
            source,
            startedAtMs: status === "inProgress" ? (item.startedAtMs ?? null) : null,
          },
        },
      ];
    }
    case "worktreeInit":
      return [
        {
          ...buildBaseView(item, context),
          normalizedKind: "systemEvent",
          semanticKind: "worktreeInit",
          status: "completed",
        },
      ];
    case "userMessage": {
      const textSelections = item.textSelections ?? EMPTY_THREAD_TEXT_SELECTION_CONTEXT;
      const pageReferences = item.pageReferences ?? [];
      const { input, pastedTexts } = splitPastedTextNotes(item.content);
      const rawText = projectUserMessageText(
        withoutPageReferenceInput(
          withoutThreadTextSelectionInput(input, textSelections),
          pageReferences,
        ),
      );
      const automation = projectUserAutomation(rawText, item.origin);
      const questionReplies =
        item.questionReplies ?? questionRepliesFromUserInput(item.content, rawText);
      const markdownText = questionReplies ? questionRepliesText(questionReplies) : automation.text;
      const userAttachments = [
        ...buildCodexUserAttachmentsFromContent(item.content, item.id, item.imageOriginals),
        ...pastedTexts,
        ...(item.pastedTexts ?? []),
        ...(item.recordings ?? []),
      ];
      const pendingSteer = item.inputIntent === "pendingSteer";
      const steered =
        pendingSteer || item.inputIntent === "steer" || item.inputIntent === "promotedToSteer";
      const deliveryStatus =
        pendingSteer && item.runtimeDelivery !== "not_sent"
          ? undefined
          : runtimeInputDelivery(item.runtimeDelivery, context.turnStatus);
      const unavailableImages = item.unavailableImages ?? [];
      if (
        !automation.fields.heartbeatPrompt &&
        markdownText.trim().length === 0 &&
        userAttachments.length === 0 &&
        !hasThreadTextSelections(textSelections) &&
        pageReferences.length === 0 &&
        unavailableImages.length === 0
      )
        return [];
      return [
        {
          ...buildBaseView(item, context),
          normalizedKind: "userMessage",
          semanticKind: "userMessage",
          role: "user",
          status: deliveryStatus === "not-sent" ? "failed" : "completed",
          markdownText,
          questionReplies,
          ...(deliveryStatus ? { deliveryStatus } : {}),
          ...(steered
            ? { steeringStatus: item.runtimeDelivery === "accepted" ? "accepted" : "pending" }
            : {}),
          ...(hasThreadTextSelections(textSelections) ? { textSelections } : {}),
          ...(pageReferences.length ? { pageReferences } : {}),
          ...(userAttachments.length === 0 ? {} : { userAttachments }),
          ...(unavailableImages.length === 0 ? {} : { unavailableImages }),
          ...automation.fields,
          ...(automation.fields.heartbeatPrompt && item.startedAtMs != null
            ? { startedAtMs: item.startedAtMs }
            : {}),
          ...(item.respondedBy ? { respondedBy: item.respondedBy } : {}),
          ...(item.inputIntent ? { userInputIntent: item.inputIntent } : {}),
          ...(item.mods ? { messageMods: item.mods } : {}),
        },
      ];
    }
    case "steeringUserMessage":
      return projectSteeringUserMessage(item, context);
    case "steered":
      return [
        {
          ...buildBaseView(item, context),
          normalizedKind: "systemEvent",
          semanticKind: "steered",
          status: "completed",
          acceptedUserMessageItemId: item.id,
          markdownText: "Steered conversation",
        },
      ];
    case "imageGeneration":
      return [
        {
          ...buildBaseView(item, context),
          normalizedKind: "systemEvent",
          semanticKind: "generatedImage",
          generatedImage: {
            src: item.src,
            status: item.status,
          },
        },
      ];
    case "imageView":
      return [
        {
          ...buildBaseView(item, context),
          normalizedKind: "systemEvent",
          semanticKind: "imageView",
          status: "completed",
          ...(item.unavailableImages?.length
            ? { stepImages: [], unavailableImages: item.unavailableImages }
            : { stepImages: [inspectedStepImage(item.path, item.name)] }),
        },
      ];
    case "enteredReviewMode":
    case "exitedReviewMode":
    case "sleep":
      return [];
    default:
      return assertNever(item);
  }
}

/**
 * Projects one canonical raw turn into display views with the bundle's exact
 * per-discriminant 0/1/N policy. Protocol ingress and app-local constructors
 * establish the complete union before this exhaustive projector runs.
 */
export function projectCodexCanonicalTurnItemViews(
  input: ProjectCodexCanonicalTurnItemViewsInput,
): CodexItemView[] {
  const views: CodexItemView[] = [];
  let previousRawItemWasImageView = false;
  const lastNonUserWorkItemIndex =
    input.lastNonUserWorkItemId === undefined
      ? resolveLastNonUserWorkItemIndex(input.items)
      : input.items.findIndex((item) => item?.id === input.lastNonUserWorkItemId);

  input.items.forEach((item, rawItemIndex) => {
    const projected = projectCanonicalItemViews(item, {
      ...input,
      isLastNonUserWorkItem: rawItemIndex === lastNonUserWorkItemIndex,
    });
    if (item.type !== "imageView") {
      previousRawItemWasImageView = false;
      views.push(...projected);
      return;
    }

    const previous = views.at(-1);
    const next = projected[0];
    if (
      !previousRawItemWasImageView ||
      !previous ||
      previous.semanticKind !== "imageView" ||
      !next?.stepImages
    ) {
      previousRawItemWasImageView = true;
      views.push(...projected);
      return;
    }

    const unavailableImages = [
      ...(previous.unavailableImages ?? []),
      ...(next.unavailableImages ?? []),
    ];
    views[views.length - 1] = {
      ...previous,
      stepImages: [...(previous.stepImages ?? []), ...next.stepImages],
      ...(unavailableImages.length === 0 ? {} : { unavailableImages }),
      updatedAt: next.updatedAt,
    };
    previousRawItemWasImageView = true;
  });

  return views;
}

export function projectCodexCanonicalVisibleTurnItemViews(
  input: ProjectCodexCanonicalVisibleTurnItemViewsInput,
): CodexItemView[] {
  const duplicateUserMessageIds =
    input.openingUserMessageId === undefined
      ? collectCodexCanonicalDuplicateUserMessageIds(input.items, input.params)
      : new Set(input.openingUserMessageId === null ? [] : [input.openingUserMessageId]);
  const hasVisibleTurnParamsUserMessage =
    input.hasVisibleTurnParamsUserMessage ??
    projectTurnParamsUserView({
      threadId: input.threadId,
      turnId: input.turnId,
      turnKey: input.turnId ?? "local-turn",
      params: input.params,
      blocked: false,
      observedAtMs: input.observedAtMs,
      goalProjection: null,
    }) !== null;
  const textSelections = readThreadTextSelectionAdditionalContext(input.params.additionalContext);
  return projectCodexCanonicalTurnItemViews(input).flatMap((view) => {
    if (view.role === "assistant" && hasThreadTextSelections(textSelections))
      return [{ ...view, textSelections }];
    if (
      hasVisibleTurnParamsUserMessage &&
      input.preserveServerUserMessages !== true &&
      view.rawItemId &&
      duplicateUserMessageIds.has(view.rawItemId)
    ) {
      return [];
    }
    // Input that declares how it entered the Turn is the delivered input itself, not an echo of
    // a steering row the transcript already shows.
    if (
      input.preserveServerUserMessages === true ||
      !hasVisibleTurnParamsUserMessage ||
      view.rawItemType !== "userMessage" ||
      view.userInputIntent !== undefined
    ) {
      return [view];
    }
    return [projectServerUserMessageAsSteered(view)];
  });
}

export function isCodexCanonicalTurnPromptBlocked(turn: CodexCanonicalTurnState): boolean {
  return (
    turn.hookRuns?.some(
      ({ run }) => run.eventName === "userPromptSubmit" && run.status === "blocked",
    ) === true
  );
}

/**
 * Projects the complete canonical turn, including the app-owned user input
 * retained in turn params. The raw item projector remains the lower-level
 * boundary for lifecycle diffs; snapshot/read paths should use this adapter.
 */
export function projectCodexCanonicalTurnViews(
  input: ProjectCodexCanonicalTurnViewsInput,
): CodexCanonicalTurnView[] {
  const turnId = input.turn.turnId;
  const turnKey = input.turnKey ?? turnId;
  if (turnKey === null) {
    throw new Error("A null-id canonical turn requires its occurrence key");
  }

  const blocked = isCodexCanonicalTurnPromptBlocked(input.turn);
  const openingUserMessageId =
    input.openingUserMessageId !== undefined
      ? input.openingUserMessageId
      : resolveCodexCanonicalTurnOpeningUserMessageId(input.turn);
  const opening = input.turn.items.find(
    (item): item is Extract<CodexCanonicalItem, { type: "userMessage" }> =>
      item?.type === "userMessage" && item.id === openingUserMessageId,
  );
  const paramsView = projectTurnParamsUserView({
    threadId: input.threadId,
    turnId,
    turnKey,
    params: input.turn.params,
    rawItemId:
      input.preserveServerUserMessages === true ? undefined : (openingUserMessageId ?? undefined),
    ...(opening && input.preserveServerUserMessages !== true ? { opening } : {}),
    blocked,
    turnStatus: input.turn.status,
    observedAtMs: input.observedAtMs,
    goalProjection: readCodexCanonicalThreadGoalTranscriptProjection(input.turn),
  });
  const rawViews = projectCodexCanonicalVisibleTurnItemViews({
    threadId: input.threadId,
    turnId,
    items: input.turn.items,
    params: input.turn.params,
    hasVisibleTurnParamsUserMessage: paramsView !== null,
    preserveServerUserMessages: input.preserveServerUserMessages,
    observedAtMs: input.observedAtMs,
    turnStatus: input.turn.status,
    commandExecutionStartedAtMsById: input.turn.commandExecutionStartedAtMsById,
    lifecycleStatusByItemId: input.turn.lifecycleStatusByItemId,
    interruptedCommandExecutionItemIds: input.turn.interruptedCommandExecutionItemIds,
    isBackgroundSubagentsEnabled: input.isBackgroundSubagentsEnabled,
    lastNonUserWorkItemId: input.lastNonUserWorkItemId,
    openingUserMessageId: openingUserMessageId ?? null,
  });

  return paramsView ? [paramsView, ...rawViews] : rawViews;
}
