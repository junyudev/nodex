import { resolveAgentApprovalOptions, type AgentPendingApproval } from "./agent-approval";
import {
  readRuntimePageReferences,
  pageReferencesAdditionalContext,
} from "../../../shared/page-reference";
import {
  readRuntimeThreadTextSelections,
  threadTextSelectionAdditionalContext,
} from "../../../shared/thread-text-selection";
import type { AgentSnapshot, AgentTurnItem } from "@nodex/agent-runtime/contracts";
import type {
  AgentMessageModeration,
  CommandAction,
  UserInput,
} from "@nodex/codex-app-server-protocol/v2";
import type {
  CodexCanonicalFileUpdateChange,
  CodexCanonicalHookRun,
} from "../../../shared/codex-conversation-state/codex-conversation-state";
import type { CodexQuestionResponder } from "../../../shared/codex-question-response";
import type {
  CodexCanonicalItem,
  CodexConversationServerRequest,
  CodexDelegatedTaskStatus,
  CodexDynamicToolOutputContent,
  CodexImportedMarkdownImage,
  CodexItemStatus,
  CodexConversationTurn,
  CodexRuntimeNotice,
  CodexUnavailableImage,
  CodexUserMessageInputIntent,
  CodexUserMessageOrigin,
} from "../../../shared/types";
import { projectCodexCanonicalTurnViews } from "../../../shared/codex-canonical-item-projector";
import { projectCodexItemViewToTranscriptEntry } from "../../../shared/codex-transcript-entry-projection";
import {
  agentRuntimeImageOriginalVariant,
  buildAgentRuntimeAttachmentSource,
  type AgentRuntimeAttachmentVariant,
  buildAgentRuntimeToolResultSource,
  replyPictureAttachmentId,
} from "../../../shared/agent-runtime-attachments";
import { projectAgentRuntimeSubagentDisplay } from "../../../shared/agent-runtime-subagent-display";
import { readAgentRuntimeEffort } from "../../../shared/agent-runtime-provider";
import { getDisplayCommand } from "../../../shared/codex-command-execution";
import type { CodexTranscriptTurnDetails } from "../../../shared/codex-transcript-projection";
import {
  isToolResultAudioBase64,
  parseToolResultAudioDataUrl,
  toolResultAudioMimeType,
} from "@nodex/agent-runtime/tool-result-audio";
import { providerFailureCause } from "@nodex/agent-runtime/failure-cause";
import { localMarkdownImagePaths } from "@nodex/agent-runtime/markdown-images";
import { isHostedChat } from "@/lib/hosted-chat";
import {
  isWaitingForNetworkMessage,
  type ConversationRecovery,
} from "../../../shared/conversation-recovery";

export type AgentRuntimeThread = AgentSnapshot["projection"]["thread"];
export type AgentRuntimeRun = AgentSnapshot["projection"]["runs"][number];
export type AgentRuntimeProjectedItem = AgentSnapshot["projection"]["visibleTurnItems"][number];
type JsonValue = Extract<CodexCanonicalItem, { type: "dynamicToolCall" }>["arguments"];
const emptyCommandActions: CommandAction[] = [];
const emptyTextElements: Extract<UserInput, { type: "text" }>["text_elements"] = [];

export function agentRuntimeTime(value: string | null | undefined): number | null {
  if (value == null) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

export function agentRuntimeItemStatus(status: AgentTurnItem["status"]): CodexItemStatus {
  if (status === "failed") return "failed";
  if (status === "cancelled" || status === "interrupted") return "interrupted";
  if (status === "completed" || status === "idle") return "completed";
  return "inProgress";
}

export function agentRuntimeTurnStatus(
  status: AgentRuntimeRun["status"] | undefined,
): CodexTranscriptTurnDetails["status"] {
  if (status === "failed") return "failed";
  if (status === "cancelled" || status === "interrupted" || status === "rolled_back")
    return "interrupted";
  if (status === undefined || status === "completed") return "completed";
  return "inProgress";
}

/** Explicit export uses the same item projection without installing another transcript owner. */
export function projectAgentRuntimeExportTurns(
  thread: AgentRuntimeThread,
  rows: readonly AgentRuntimeProjectedItem[],
  runs: readonly AgentRuntimeRun[],
): CodexConversationTurn[] {
  const groups = new Map<string, AgentRuntimeProjectedItem[]>();
  let runlessKey = "";
  for (const row of rows) {
    const item = row.item;
    if (isAgentRuntimeItemHidden(item)) continue;
    if (item.runId === null && (item.type === "user_message" || !runlessKey))
      runlessKey = JSON.stringify([row.sourceThreadId, "native-history", item.id]);
    const key = item.runId === null ? runlessKey : JSON.stringify([row.sourceThreadId, item.runId]);
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  return [...groups].map(([entityKey, group]) => {
    const first = group[0]!;
    const openingItem = group.find((row) => row.item.type === "user_message")?.item;
    const run = runs.find((entry) => entry.id === first.item.runId);
    const details = projectAgentRuntimeTurnDetails({
      thread,
      entityKey,
      run,
      ...(openingItem?.type === "user_message" ? { openingItem } : {}),
    });
    const canonical = {
      ...details,
      turnId: first.item.runId ?? entityKey,
      items: group.flatMap(
        (row) => projectAgentRuntimeItem(row.item, thread.worktreePath ?? "") ?? [],
      ),
    };
    const items = projectCodexCanonicalTurnViews({
      threadId: first.sourceThreadId,
      turn: canonical,
      turnKey: entityKey,
      observedAtMs: details.turnStartedAtMs ?? 0,
    }).map((view, sequence) => projectCodexItemViewToTranscriptEntry(view, "replay", sequence));
    return {
      threadId: first.sourceThreadId,
      entityKey,
      turnId: canonical.turnId,
      status: details.status,
      clientUserMessageId: details.params.clientUserMessageId,
      items,
      itemIds: items.map((item) => item.itemId),
    };
  });
}

type AgentRuntimeFileChangeItem = Extract<AgentTurnItem, { type: "file_change" }>;

/**
 * Runtime file changes in Codex's shape, with the lines the Runtime measured. A move names its
 * source and destination; a withheld diff never reads as an empty change, and a failed edit's
 * error stands in for a diff it never produced.
 */
export function projectAgentRuntimeFileChanges(
  item: AgentRuntimeFileChangeItem,
): CodexCanonicalFileUpdateChange[] {
  const failure = item.status === "failed" ? item.diffStr : undefined;
  const unrecorded = (path: string): CodexCanonicalFileUpdateChange => ({
    path,
    kind: { type: "update", move_path: null },
    ...(failure === undefined ? { diff: "", diffWithheld: true } : { diff: failure }),
  });
  if (!item.changes?.length) return [unrecorded(item.fileName)];
  return item.changes.map((change) => {
    const movedFrom = change.operation === "move" ? change.oldPath : undefined;
    const kind: CodexCanonicalFileUpdateChange["kind"] =
      change.operation === "add" || change.operation === "delete"
        ? { type: change.operation }
        : { type: "update", move_path: movedFrom === undefined ? null : change.path };
    const path = movedFrom ?? change.path;
    const lineCounts =
      change.additions === undefined
        ? {}
        : { lineCounts: { additions: change.additions, deletions: change.deletions ?? 0 } };
    if (change.diff !== undefined) return { path, kind, diff: change.diff, ...lineCounts };
    if (failure !== undefined) return unrecorded(path);
    return { path, kind, diff: "", diffWithheld: true, ...lineCounts };
  });
}

function jsonValue(value: unknown): JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (Array.isArray(value)) return value.map(jsonValue);
  if (typeof value !== "object" || value === null) return null;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, jsonValue(entry)]));
}

export const agentRuntimeItemVersion = (item: AgentTurnItem): string =>
  JSON.stringify([item.type, item.status, item.updatedAt]);

function isDynamicAudioBlock(value: unknown): boolean {
  return (
    value !== null &&
    typeof value === "object" &&
    "type" in value &&
    (value.type === "audio" || value.type === "inputAudio")
  );
}

/** Preserve typed media and the complete MCP result used by application-tool renderers. */
function dynamicToolOutputContent(
  item: Extract<AgentTurnItem, { type: "dynamic_tool" }>,
): CodexDynamicToolOutputContent[] | null {
  const result = item.outputOmitted ? null : item.mcpToolCall?.result;
  const output = result?.content ?? item.output;
  if (output === undefined) return null;
  const envelope =
    output !== null &&
    typeof output === "object" &&
    "content" in output &&
    Array.isArray(output.content) &&
    output.content.some(isDynamicAudioBlock)
      ? {
          content: output.content as unknown[],
          structuredContent: "structuredContent" in output ? output.structuredContent : undefined,
        }
      : null;
  const values = envelope?.content ?? (Array.isArray(output) ? output : [output]);
  const content = values.map((value, contentIndex): CodexDynamicToolOutputContent => {
    const source = () =>
      buildAgentRuntimeToolResultSource({
        sourceThreadId: item.threadId,
        itemId: item.id,
        contentIndex,
      });
    if (value === null || typeof value !== "object" || Array.isArray(value))
      return {
        type: "inputText",
        text: typeof value === "string" ? value : JSON.stringify(jsonValue(value)),
      };
    const block = value as Record<string, unknown>;
    if ((block.type === "inputText" || block.type === "text") && typeof block.text === "string")
      return { type: "inputText", text: block.text };
    if (block.type === "image") return { type: "inputImage", imageUrl: source() };
    if (block.type === "inputImage")
      return {
        type: "inputImage",
        imageUrl: typeof block.imageUrl === "string" ? block.imageUrl : source(),
      };
    if (block.type === "inputAudio") {
      const audioUrl = typeof block.audioUrl === "string" ? block.audioUrl : "";
      if (audioUrl && !/^data:/iu.test(audioUrl)) return { type: "inputAudio", audioUrl };
      const available = block.attachmentAvailable === true || parseToolResultAudioDataUrl(audioUrl);
      return { type: "inputAudio", audioUrl: "", ...(available ? { source: source() } : {}) };
    }
    if (block.type === "audio") {
      const available =
        block.attachmentAvailable === true ||
        (toolResultAudioMimeType(block.mimeType) && isToolResultAudioBase64(block.data));
      return { type: "inputAudio", audioUrl: "", ...(available ? { source: source() } : {}) };
    }
    return { type: "inputText", text: JSON.stringify(jsonValue(value)) };
  });
  const structuredContent = result?.structuredContent ?? envelope?.structuredContent;
  if (structuredContent == null) return content;
  const text = JSON.stringify(structuredContent);
  return [
    { type: "inputText", text },
    ...content.filter((block) => block.type !== "inputText" || block.text !== text),
  ];
}

type RuntimeAnswerModeration = NonNullable<
  Extract<AgentTurnItem, { type: "assistant_message" }>["moderation"]
>;

/** The Runtime keeps Codex's open verdict; the transcript keeps its exact protocol shape. */
function protocolAnswerModeration(moderation: RuntimeAnswerModeration): AgentMessageModeration {
  const display = moderation.display;
  const verdict = { moderated: moderation.moderated, promptWellbeingResults: null };
  if (!display) return { ...verdict, display: null };
  switch (display.mode) {
    case "show":
      return {
        ...verdict,
        display: {
          mode: "show",
          version: display.version,
          trustedContacts: display.trustedContacts,
          ...(display.annotation
            ? { annotation: { kind: display.annotation.kind, subject: display.annotation.subject } }
            : {}),
        },
      };
    case "hide":
      return {
        ...verdict,
        display: {
          mode: "hide",
          version: display.version,
          replacement: { kind: display.replacement.kind },
        },
      };
    case "block":
      return {
        ...verdict,
        display: {
          mode: "block",
          version: display.version,
          reason:
            display.reason.kind === "cyber"
              ? {
                  kind: "cyber",
                  ...(display.reason.trustedAccess == null
                    ? {}
                    : { trustedAccess: display.reason.trustedAccess }),
                }
              : { kind: "protection", protectionType: display.reason.protectionType },
        },
      };
  }
}

/** Runtime keeps native MCP identity and content; row identity belongs to the runtime item. */
function projectRuntimeMcpToolCall(
  item: Extract<AgentTurnItem, { type: "dynamic_tool" }>,
  status: "inProgress" | "completed" | "failed",
  durationMs: number | null,
): Extract<CodexCanonicalItem, { type: "mcpToolCall" }> {
  const call = item.mcpToolCall!;
  const app = call.appContext;
  const images = resultImageSources(item);
  return {
    type: "mcpToolCall",
    id: item.id,
    nativeCallId: call.id,
    outputVersion: agentRuntimeItemVersion(item),
    server: call.server,
    environmentId: call.environmentId ?? null,
    tool: call.tool,
    status,
    arguments: jsonValue(call.arguments),
    appContext: app
      ? {
          connectorId: app.connectorId,
          linkId: app.linkId ?? null,
          resourceUri: app.resourceUri ?? null,
          appName: app.appName ?? null,
          actionName: app.actionName ?? null,
        }
      : null,
    mcpAppUi: call.mcpAppUi ? { ...call.mcpAppUi } : null,
    ...(call.mcpAppResourceUri ? { mcpAppResourceUri: call.mcpAppResourceUri } : {}),
    pluginId: call.pluginId ?? null,
    readOnlyHint: call.readOnlyHint ?? null,
    result: call.result
      ? {
          content: call.result.content.map((content, contentIndex) => {
            const value = jsonValue(content);
            if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
            const source = () =>
              buildAgentRuntimeToolResultSource({
                sourceThreadId: item.threadId,
                itemId: item.id,
                contentIndex,
              });
            if (value.type === "image") return { ...value, data: "", source: source() };
            if (value.type !== "audio") return value;
            const mimeType = toolResultAudioMimeType(value.mimeType);
            const available =
              value.attachmentAvailable === true ||
              (mimeType && isToolResultAudioBase64(value.data));
            return {
              type: "audio",
              data: "",
              mimeType: mimeType ?? "",
              ...(available ? { source: source() } : {}),
              ...(value.annotations === undefined ? {} : { annotations: value.annotations }),
            };
          }),
          structuredContent: jsonValue(call.result.structuredContent),
          _meta: jsonValue(call.result._meta),
        }
      : null,
    error: call.error ? { message: call.error.message } : null,
    durationMs: call.durationMs ?? durationMs,
    ...(item.outputOmitted ? { outputOmitted: true } : {}),
    ...(images ? { resultImageSources: images } : {}),
  };
}

type RuntimeNoticePresentation =
  | {
      readonly kind: "runtime";
      readonly code: NonNullable<
        Extract<AgentTurnItem, { type: "command_execution" | "notification" }>["noticeCode"]
      >;
      readonly detail?: string;
    }
  | {
      readonly kind: "declined";
      readonly action: string;
      readonly autoDeclined: boolean;
      readonly feedback: string | null;
    };

export type RuntimeNoticeWithPresentation = CodexRuntimeNotice & {
  readonly presentation?: RuntimeNoticePresentation;
};

const notice = (
  item: AgentTurnItem,
  message: string,
  detail: RuntimeNoticeWithPresentation = { kind: "info" },
): CodexCanonicalItem => ({
  type: "runtimeNotice",
  id: item.id,
  message,
  notice: detail,
});

const HANDOFF_CARRIED = {
  full_thread_summary: "conversation",
  delta_since_target_last_seen: "missed",
  fork_delta_summary: "fork",
  checkpoint_summary: "checkpoint",
  manual_context: "imported",
} as const satisfies Record<
  Extract<AgentTurnItem, { type: "handoff" }>["strategy"],
  Extract<CodexRuntimeNotice, { kind: "agentHandoff" }>["carried"]
>;

const NODEX_APP_SERVER = /^nodex[-_ ]?app$/iu;
/**
 * Runtime execution plumbing: model listing and task polling explain nothing a delegated
 * task row does not already show, so these calls never reach the transcript.
 */
const HIDDEN_TASK_TOOLS = new Set(["list_agent_models", "task_status", "task_wait"]);
/** Task lifecycle calls are represented by the task's own row unless the call failed. */
const TASK_ROW_TOOLS = new Set(["delegate_task", "task_cancel"]);

/**
 * Providers spell application tools differently (Claude `mcp__server__tool`, Codex
 * `server.tool`); presentation keys on one namespace and the bare tool name.
 */
export function parseAgentRuntimeToolName(toolName: string | null): {
  readonly namespace: string | null;
  readonly tool: string;
} {
  const name = toolName?.trim() || "Tool";
  const qualified = /^mcp__(.+?)__(.+)$/u.exec(name);
  const dot = name.indexOf(".");
  const [namespace, tool] = qualified
    ? [qualified[1]!, qualified[2]!]
    : dot > 0 && dot < name.length - 1
      ? [name.slice(0, dot), name.slice(dot + 1)]
      : [null, name];
  return {
    namespace:
      namespace === null ? null : NODEX_APP_SERVER.test(namespace) ? "nodex_app" : namespace,
    tool,
  };
}

const isLive = (status: AgentTurnItem["status"]) =>
  status === "pending" || status === "running" || status === "waiting";

export type AgentRuntimeQuestionRequest = Extract<AgentTurnItem, { type: "user_input_request" }> & {
  readonly responseMode: "message";
};

/**
 * Optional questions the Agent asks while it keeps working. They are answered from the
 * question panel above the ordinary Composer, never from a blocking request card.
 */
export const isAgentRuntimeAsyncQuestion = (
  item: AgentTurnItem,
): item is AgentRuntimeQuestionRequest =>
  item.type === "user_input_request" && item.responseMode === "message";

/** An asynchronous question reads as the assistant message that asked it. */
export function projectAgentRuntimeAsyncQuestionMessage(
  item: AgentRuntimeQuestionRequest,
): Extract<CodexCanonicalItem, { type: "agentMessage" }> {
  return {
    type: "agentMessage",
    moderation: null,
    id: item.id,
    text: item.questions.map((question) => question.question).join("\n"),
    phase: null,
    memoryCitation: null,
    delivery: "async",
    questions: item.questions.map((question) => ({
      title: question.question,
      options: question.options.length ? question.options.map((option) => option.label) : null,
    })),
  };
}

/** Execution bookkeeping with no conversation meaning stays out of the transcript. */
export function isAgentRuntimeItemHidden(item: AgentTurnItem): boolean {
  switch (item.type) {
    case "dynamic_tool": {
      const { namespace, tool } = parseAgentRuntimeToolName(item.toolName);
      if (namespace !== "nodex_app") return false;
      return HIDDEN_TASK_TOOLS.has(tool) || (TASK_ROW_TOOLS.has(tool) && item.status !== "failed");
    }
    // Pending approvals wait at the end of their turn; only a person's refusal stays in place.
    case "approval_request":
      return !isDeclinedApproval(item);
    case "run_interrupt_request":
    case "checkpoint":
    // A Turn's hooks are its metadata, presented with its reply rather than as rows.
    case "hook_run":
      return true;
    case "user_input_request":
      return isLive(item.status) && !isAgentRuntimeAsyncQuestion(item);
    default:
      return false;
  }
}

export function agentRuntimeDelegatedTaskStatus(
  status: AgentTurnItem["status"],
): CodexDelegatedTaskStatus {
  switch (status) {
    case "pending":
    case "running":
      return "running";
    case "waiting":
      return "waiting";
    case "failed":
      return "failed";
    case "interrupted":
      return "stopped";
    case "cancelled":
      return "cancelled";
    case "idle":
    case "completed":
      return "completed";
  }
}

const firstLine = (text: string) => text.trim().split("\n", 1)[0]!.trim();

function userMessageOrigin(
  item: Extract<AgentTurnItem, { type: "user_message" }>,
): CodexUserMessageOrigin | undefined {
  if (item.scheduledTaskId !== undefined) {
    return { kind: "automation", automationId: item.scheduledTaskId ?? null };
  }
  if (item.createdBy === "user") return undefined;
  return item.createdBy === "agent" && item.creationSource !== "server"
    ? { kind: "agent", senderThreadId: item.senderThreadId ?? null }
    : { kind: "nodex" };
}

const INPUT_INTENT = {
  turn_start: undefined,
  queued_turn: "queued",
  pending_steer: "pendingSteer",
  steer: "steer",
  promoted_queued_to_steer: "promotedToSteer",
} as const satisfies Record<
  Extract<AgentTurnItem, { type: "user_message" }>["inputIntent"],
  CodexUserMessageInputIntent | undefined
>;

function notificationNotice(
  item: Extract<AgentTurnItem, { type: "notification" }>,
): CodexRuntimeNotice {
  const { source, outcome } = item;
  const report =
    source.kind === "background_task" && "work" in source && source.work === "subagent"
      ? { ...source, kind: "subagent" as const }
      : source;
  const detail = item.detail?.trim() ? { detail: item.detail } : {};
  const reported = (kind: Extract<CodexRuntimeNotice, { kind: "report" }>["source"]) =>
    ({
      kind: "report",
      source: kind,
      outcome,
      childThreadId: null,
      taskIds: [],
      ...detail,
    }) as const;
  switch (report.kind) {
    case "delegated_task":
    case "subagent":
      return {
        kind: "report",
        source: "subagent",
        outcome,
        childThreadId: report.childThreadId ?? null,
        taskIds: report.kind === "delegated_task" ? report.taskIds : [],
        ...(report.kind === "subagent" && report.workflow ? { workflow: report.workflow } : {}),
      };
    case "command":
    case "monitor":
    case "system":
    case "wait":
      return reported(report.kind);
    case "followed_thread":
      return reported("thread");
    default:
      return reported("background");
  }
}

function runtimeRecoveryState(
  item: Extract<AgentTurnItem, { type: "error" }>,
): ConversationRecovery["state"] {
  if (item.status === "cancelled" || item.status === "interrupted") return "stopped";
  if (!item.retry) return "failed";
  if (isLive(item.status)) return "retrying";
  if (item.status === "completed" || item.status === "idle") return "recovered";
  return "failed";
}

/** Retry metadata survives resolution; the item's current status owns recovery. */
function projectRuntimeRecovery(
  item: Extract<AgentTurnItem, { type: "error" }>,
): ConversationRecovery {
  const state = runtimeRecoveryState(item);
  const updatedAt = agentRuntimeTime(item.updatedAt);
  const delay = item.retry?.retryDelayMs;
  return {
    state,
    reason: providerFailureCause(item.failure),
    attempt: item.retry?.attempt ?? null,
    maxAttempts: item.retry?.maxAttempts ?? null,
    retryAt: state === "retrying" && updatedAt !== null && delay != null ? updatedAt + delay : null,
    updatedAt,
    ...(state === "retrying" && isWaitingForNetworkMessage(item.failure.message)
      ? { waitingForNetwork: true }
      : {}),
  };
}

function runtimeFailureDetails(
  failure: Extract<AgentTurnItem, { type: "error" }>["failure"],
): string | null {
  const resetAt = agentRuntimeTime(failure.resetAt);
  const details = [
    // "unknown" names no cause; the recovery reason already records that.
    failure.code === null || failure.code === "unknown" ? null : `Code: ${failure.code}`,
    failure.httpStatusCode == null ? null : `HTTP status: ${failure.httpStatusCode}`,
    resetAt === null ? null : `Usage resets: ${new Date(resetAt).toUTCString()}`,
    failure.diagnostic?.trim() || null,
  ]
    .filter((line) => line !== null)
    .join("\n");
  return details || null;
}

/**
 * A presentation conversion only. Provider requests and execution remain engine-owned.
 * Hidden execution bookkeeping projects to null and never occupies a transcript slot.
 */
const unavailableImages = (item: AgentTurnItem): readonly CodexUnavailableImage[] =>
  (item.unavailableImages ?? []).map(({ name, sourcePath }) => ({ name, sourcePath }));

/** Pictures display from the item's owned attachment bytes, never from a recorded locator. */
function attachmentSource(
  item: AgentTurnItem,
  attachmentId: string,
  variant?: AgentRuntimeAttachmentVariant,
): string {
  return buildAgentRuntimeAttachmentSource({
    sourceThreadId: item.threadId,
    itemId: item.id,
    attachmentId,
    variant,
  });
}

/**
 * The pictures a reply shows from files, each from a copy its chat owns: the copies an import
 * kept and, in a chat on its Space's host, each picture the host reads from its own files for
 * the Member. This desktop never reads a path on the host as one of its own.
 */
function replyMarkdownImages(
  item: Extract<AgentTurnItem, { type: "assistant_message" }>,
): readonly CodexImportedMarkdownImage[] {
  const imported = importedMarkdownImages(item);
  if (!isHostedChat()) return imported;
  const linked = new Set(imported.map(({ sourcePath }) => sourcePath));
  // The host's own path style is unknown here; a Windows host's UNC paths still read as files.
  const hosted = localMarkdownImagePaths(item.text, "posix").flatMap((address) => {
    const picture = replyPictureAttachmentId(address);
    if (linked.has(address) || picture === null) return [];
    return [
      {
        sourcePath: address,
        name: address.split(/[\\/]/u).at(-1) || "Image",
        source: attachmentSource(item, picture),
      },
    ];
  });
  return [...imported, ...hosted];
}

function importedMarkdownImages(
  item: Extract<AgentTurnItem, { type: "assistant_message" }>,
): readonly CodexImportedMarkdownImage[] {
  return (item.importedImageLinks ?? []).map(({ sourcePath, attachmentId }) => {
    const copy =
      attachmentId === null
        ? undefined
        : item.attachments?.find((attachment) => attachment.id === attachmentId);
    const missing = item.unavailableImages?.find((image) => image.sourcePath === sourcePath);
    return {
      sourcePath,
      name: copy?.name ?? missing?.name ?? (sourcePath.split(/[\\/]/u).at(-1) || "Image"),
      source: copy ? attachmentSource(item, copy.id) : null,
    };
  });
}

type RuntimeDynamicTool = Extract<AgentTurnItem, { type: "dynamic_tool" }>;

/**
 * A step that inspected a picture file: a file read the Runtime recognized as a picture, or a
 * native picture view. It shows as one only once its picture is kept or known to be gone; until
 * then it stays the file read it was.
 */
function projectInspectedPicture(
  item: RuntimeDynamicTool,
): Extract<CodexCanonicalItem, { type: "imageView" }> | null {
  // A generation is never an inspection, whatever path its record names.
  if (item.status !== "completed" || item.toolName === "imageGeneration") return null;
  if (item.viewedImagePath === undefined && item.toolName !== "imageView") return null;
  const copy = item.attachments?.find((attachment) => attachment.type === "image");
  if (copy)
    return {
      type: "imageView",
      id: item.id,
      path: attachmentSource(item, copy.id),
      name: copy.name,
    };
  const missing = unavailableImages(item);
  return missing[0]
    ? { type: "imageView", id: item.id, path: missing[0].sourcePath, unavailableImages: missing }
    : null;
}

/**
 * A generated picture joins the turn's image gallery: pending while it is made, then from the copy
 * the Runtime kept. A failed generation, or one whose picture was not kept, stays a tool step that
 * says what happened.
 */
function projectGeneratedPicture(
  item: RuntimeDynamicTool,
  status: CodexItemStatus,
): Extract<CodexCanonicalItem, { type: "imageGeneration" }> | null {
  if (item.toolName !== "imageGeneration") return null;
  const copy = item.attachments?.find((attachment) => attachment.type === "image");
  if (status !== "inProgress" && !(status === "completed" && copy)) return null;
  const input = item.input;
  const prompt =
    input !== null && typeof input === "object" && !Array.isArray(input) && "prompt" in input
      ? input.prompt
      : null;
  return {
    type: "imageGeneration",
    id: item.id,
    status,
    revisedPrompt: typeof prompt === "string" && prompt.trim() ? prompt : null,
    failure: null,
    generationId: null,
    result: "",
    src: copy ? attachmentSource(item, copy.id) : null,
  };
}

/**
 * The pictures a tool returned, as the Runtime names them on every read of the step, or else the
 * pictures the step kept as its own attachments.
 */
function resultImageSources(item: RuntimeDynamicTool): readonly string[] | undefined {
  if (item.resultImages?.length)
    return item.resultImages.map(({ attachmentId }) => attachmentSource(item, attachmentId));
  const kept = item.attachments?.filter((attachment) => attachment.type === "image") ?? [];
  return kept.length ? kept.map((attachment) => attachmentSource(item, attachment.id)) : undefined;
}

interface QuestionProjectionContext {
  readonly sessionId: string;
  readonly rootThreadId: string;
  readonly parentThreadId?: string | null | undefined;
}

function projectQuestionResponder(
  responder: CodexQuestionResponder | undefined,
  context: QuestionProjectionContext | undefined,
): CodexQuestionResponder | undefined {
  if (!responder || responder.senderSessionId !== undefined || !context) return responder;
  if (
    responder.senderThreadId !== context.rootThreadId &&
    responder.senderThreadId !== context.parentThreadId
  )
    return responder;
  return { ...responder, senderSessionId: context.sessionId };
}

function projectWebSearchAction(
  item: Extract<AgentTurnItem, { type: "web_search" }>,
): Extract<CodexCanonicalItem, { type: "webSearch" }>["action"] {
  const action = item.action;
  switch (action?.type) {
    case "search":
      return {
        type: "search",
        query: action.query ?? null,
        queries: action.queries ? [...action.queries] : null,
      };
    case "openPage":
      return { type: "openPage", url: action.url ?? null };
    case "findInPage":
      return { type: "findInPage", url: action.url ?? null, pattern: action.pattern ?? null };
    case "other":
      return { type: "other" };
    case undefined:
      return {
        type: "search",
        query: item.patterns?.[0] ?? null,
        queries: item.patterns ? [...item.patterns] : null,
      };
  }
}

export function projectAgentRuntimeItem(
  item: AgentTurnItem,
  cwd = "",
  context?: QuestionProjectionContext,
): CodexCanonicalItem | null {
  if (isAgentRuntimeItemHidden(item)) return null;
  const id = item.id;
  const status = agentRuntimeItemStatus(item.status);
  const durationMs =
    item.startedAt && item.completedAt
      ? Math.max(
          0,
          (agentRuntimeTime(item.completedAt) ?? 0) - (agentRuntimeTime(item.startedAt) ?? 0),
        )
      : null;
  switch (item.type) {
    case "user_message": {
      const isQuestionAnswer = item.messageId.startsWith("async-answer:");
      const responder =
        item.respondedBy ??
        (isQuestionAnswer && item.createdBy === "agent" && item.senderThreadId
          ? { kind: "agent" as const, senderThreadId: item.senderThreadId }
          : undefined);
      const respondedBy = projectQuestionResponder(responder, context);
      const origin = isQuestionAnswer ? undefined : userMessageOrigin(item);
      const sentAt = origin?.kind === "automation" ? agentRuntimeTime(item.startedAt) : null;
      const inputIntent = INPUT_INTENT[item.inputIntent];
      const missing = unavailableImages(item);
      const originals = item.attachments.flatMap((attachment) => {
        const variant = agentRuntimeImageOriginalVariant(attachment);
        if (!variant) return [];
        return [
          [attachmentSource(item, attachment.id), attachmentSource(item, attachment.id, variant)],
        ];
      });
      return {
        type: "userMessage",
        id,
        clientId: item.messageId,
        ...(item.delivery ? { runtimeDelivery: item.delivery } : {}),
        textSelections: readRuntimeThreadTextSelections(item.context),
        pageReferences: readRuntimePageReferences(item.context),
        ...(origin ? { origin } : {}),
        ...(sentAt === null ? {} : { startedAtMs: sentAt }),
        ...(respondedBy ? { respondedBy } : {}),
        ...(inputIntent ? { inputIntent } : {}),
        ...(missing.length ? { unavailableImages: missing } : {}),
        ...(originals.length ? { imageOriginals: Object.fromEntries(originals) } : {}),
        content: [
          {
            type: "text",
            text: item.text,
            text_elements: emptyTextElements,
          },
          ...item.attachments
            .filter((attachment) => attachment.type === "image")
            .map((attachment): UserInput => ({
              type: "image",
              url: attachmentSource(item, attachment.id),
            })),
        ],
      };
    }
    case "assistant_message": {
      const importedImages = replyMarkdownImages(item);
      return {
        type: "agentMessage",
        moderation: item.moderation ? protocolAnswerModeration(item.moderation) : null,
        id,
        text: item.text,
        startedAtMs: agentRuntimeTime(item.startedAt),
        completedAtMs: agentRuntimeTime(item.completedAt),
        ...(importedImages.length ? { importedImages } : {}),
        phase: null,
        memoryCitation: item.memoryCitation
          ? {
              entries: item.memoryCitation.entries.map((entry) => ({ ...entry })),
              threadIds: [...item.memoryCitation.threadIds],
            }
          : null,
        delivery: null,
        questions: null,
      };
    }
    case "reasoning":
      // Each Thought keeps its own lifecycle and timing; a settled Thought is never still live.
      return {
        type: "reasoning",
        id,
        summary: [item.text],
        content: [],
        status: status === "inProgress" ? "inProgress" : "completed",
        startedAtMs: agentRuntimeTime(item.startedAt),
        durationMs,
      };
    case "proposed_plan":
      return { type: "plan", id, text: item.markdown };
    case "command_execution":
      if (item.noticeCode)
        return notice(item, item.title ?? item.input, {
          kind: "info",
          presentation: {
            kind: "runtime",
            code: item.noticeCode,
            ...(item.noticeCode === "failed" && item.output ? { detail: item.output } : {}),
          },
        });
      return {
        type: "commandExecution",
        outputVersion: agentRuntimeItemVersion(item),
        id,
        pluginId: null,
        scriptPath: null,
        command: item.input,
        cwd,
        processId: null,
        source: "agent",
        status: status === "interrupted" ? "declined" : status,
        commandActions: item.commandActions
          ? item.commandActions.map((action) => ({ ...action }))
          : emptyCommandActions,
        aggregatedOutput: item.output ?? null,
        exitCode: item.exitCode ?? null,
        durationMs,
      };
    case "file_change":
      return {
        type: "fileChange",
        outputVersion: agentRuntimeItemVersion(item),
        id,
        status: status === "interrupted" ? "declined" : status,
        changes: projectAgentRuntimeFileChanges(item),
        ...(item.outputOmitted ? { outputOmitted: true } : {}),
      };
    case "web_search":
      return {
        type: "webSearch",
        id,
        query:
          (item.action?.type === "search" ? item.action.query : null) ??
          item.patterns?.join(" ") ??
          "",
        action: projectWebSearchAction(item),
        results: item.results ? item.results.map(jsonValue) : null,
      };
    case "file_search":
      return {
        type: "dynamicToolCall",
        id,
        namespace: null,
        tool: "search",
        cwd,
        outputVersion: agentRuntimeItemVersion(item),
        arguments: jsonValue({ pattern: item.pattern, path: item.directory }),
        status: status === "completed" || status === "inProgress" ? status : "failed",
        success: status === "inProgress" ? null : status === "completed",
        durationMs,
        contentItems:
          item.results?.map((result) => ({
            type: "inputText" as const,
            text: JSON.stringify(result),
          })) ?? null,
      };
    case "dynamic_tool": {
      const picture = projectInspectedPicture(item) ?? projectGeneratedPicture(item, status);
      if (picture) return picture;
      const { namespace, tool } = parseAgentRuntimeToolName(item.toolName);
      const toolStatus = status === "inProgress" || status === "completed" ? status : "failed";
      if (item.mcpToolCall && (namespace !== "nodex_app" || tool === "automations_update"))
        return projectRuntimeMcpToolCall(item, toolStatus, durationMs);
      const images = resultImageSources(item);
      return {
        type: "dynamicToolCall",
        outputVersion: agentRuntimeItemVersion(item),
        id,
        namespace,
        tool,
        displayTitle: item.title,
        ...(cwd ? { cwd } : {}),
        ...(item.outputOmitted ? { outputOmitted: true } : {}),
        arguments: jsonValue(item.input),
        status: toolStatus,
        contentItems: dynamicToolOutputContent(item),
        ...(images ? { resultImageSources: images } : {}),
        success: status === "inProgress" ? null : status === "completed",
        durationMs,
      };
    }
    case "subagent": {
      const display = projectAgentRuntimeSubagentDisplay(item);
      return {
        type: "delegatedTask",
        id,
        taskId: item.subagentId,
        ownerRunId: item.runId,
        origin: item.origin,
        childThreadId: item.childThreadId,
        title: display.displayName || firstLine(item.prompt) || "Subagent",
        ...(display.agentPath ? { agentPath: display.agentPath } : {}),
        providerInstanceId: item.providerInstanceId,
        agentKind: item.driver ?? null,
        status:
          item.driver === "antigravity" &&
          item.origin === "provider_native" &&
          item.status === "idle"
            ? "idle"
            : agentRuntimeDelegatedTaskStatus(item.status),
        prompt: item.prompt,
        startedAtMs: agentRuntimeTime(item.startedAt),
        ...(item.workflow ? { workflow: item.workflow } : {}),
        summary:
          (isLive(item.status)
            ? (item.progress ?? item.result)
            : (item.result ?? item.progress)
          )?.trim() || null,
        ...(isLive(item.status) && item.recovery
          ? {
              recovery: {
                state: "retrying",
                // Recovery kinds are the transcript's own recovery reasons.
                reason: item.recovery.kind,
                attempt: item.recovery.attempt,
                maxAttempts: item.recovery.maxAttempts,
                retryAt: agentRuntimeTime(item.recovery.nextAttemptAt),
                updatedAt: agentRuntimeTime(item.updatedAt),
              },
            }
          : {}),
      };
    }
    case "thread_created":
      return {
        type: "subAgentActivity",
        model: item.targetModel,
        reasoningEffort: null,
        id,
        kind: "started",
        agentThreadId: item.targetThreadId,
        agentPath: item.targetThreadId,
      };
    case "fork":
      return {
        type: "forkedFromConversation",
        id,
        sourceConversationId: item.source.type === "run" ? item.source.threadId : item.threadId,
        sourceConversationTitle: null,
      };
    case "compaction":
      return {
        type: "contextCompaction",
        id,
        completed: status === "completed",
        source: item.trigger === "manual" ? "manual" : "automatic",
        startedAtMs: agentRuntimeTime(item.startedAt),
      };
    case "todo_list":
      return {
        type: "todo-list",
        id,
        explanation: item.explanation ?? null,
        plan: item.steps.map((step) => ({
          step: step.text,
          status: step.status === "running" ? "inProgress" : step.status,
        })),
      };
    case "error":
      return {
        type: "error",
        id,
        message: item.failure.message,
        recovery: projectRuntimeRecovery(item),
        errorInfo: null,
        additionalDetails: runtimeFailureDetails(item.failure),
      };
    case "notification":
      return notice(item, item.summary, {
        ...notificationNotice(item),
        ...(item.noticeCode
          ? { presentation: { kind: "runtime" as const, code: item.noticeCode } }
          : {}),
      });
    case "run_interrupt_result":
      return notice(item, "Stopped", { kind: "stopped" });
    case "system_notice":
      return notice(item, item.message, item.modelChange ? { kind: "modelChange" } : undefined);
    case "context_cleared":
      return notice(item, "Context cleared", { kind: "contextCleared" });
    case "handoff": {
      // The carried history itself stays with the Runtime; the notice names who continued.
      const to = { providerInstanceId: item.toProviderInstanceId, model: item.toModel ?? null };
      const from = item.fromModelSelections?.length
        ? item.fromModelSelections.map((selection) => ({
            providerInstanceId: selection.instanceId,
            model: selection.model,
          }))
        : item.fromProviderInstanceIds.map((providerInstanceId) => ({
            providerInstanceId,
            model: null,
          }));
      return notice(item, `Context handoff to ${to.model ?? to.providerInstanceId}`, {
        kind: "agentHandoff",
        carried: HANDOFF_CARRIED[item.strategy],
        failed: item.status === "failed",
        from,
        to,
      });
    }
    case "user_input_request": {
      if (isAgentRuntimeAsyncQuestion(item)) return projectAgentRuntimeAsyncQuestionMessage(item);
      if (isLive(item.status))
        return notice(item, item.questions.map((question) => question.question).join("\n"));
      return {
        type: "userInputResponse",
        id,
        requestId: item.requestId,
        turnId: item.runId ?? item.providerTurnId ?? "",
        completed: true,
        questions: item.questions.map((question) => ({
          id: question.id,
          header: question.header,
          question: question.question,
          isOther: question.allowCustomAnswer !== false,
          isSecret: question.isSecret,
          multiSelect: question.multiSelect,
          options: question.options.map((option) => ({
            label: option.label,
            description: option.description,
          })),
        })),
        answers: Object.fromEntries(
          Object.entries(item.questionAnswer?.answers ?? {}).map(([questionId, value]) => [
            questionId,
            value == null
              ? []
              : Array.isArray(value)
                ? value.map(String)
                : [typeof value === "object" ? JSON.stringify(value) : String(value)],
          ]),
        ),
        ...(item.questionAnswer ? { questionAnswer: item.questionAnswer } : {}),
        ...(item.questionAnswer?.respondedBy
          ? { respondedBy: projectQuestionResponder(item.questionAnswer.respondedBy, context) }
          : {}),
      };
    }
    case "secret_request":
      return notice(item, item.reason);
    case "approval_review":
      return {
        type: "automaticApprovalReview",
        id,
        targetItemId: item.targetItemId,
        // Each review reads as the action it judged; the reviewer's own wording stays intact.
        action: { type: "command", source: "shell", command: item.actionSummary, cwd },
        startedAtMs: agentRuntimeTime(item.startedAt) ?? agentRuntimeTime(item.updatedAt) ?? 0,
        completedAtMs: agentRuntimeTime(item.completedAt),
        event: null,
        status: item.decision,
        riskLevel: item.riskLevel,
        userAuthorization: item.userAuthorization,
        rationale: item.rationale,
      };
    case "approval_request":
      return isDeclinedApproval(item)
        ? notice(
            item,
            [
              `Declined ${approvalDetail(item) || "request"}`,
              item.autoDeclined ? "no one answered" : item.feedback,
            ]
              .filter(Boolean)
              .join(" — "),
            {
              kind: "declined",
              presentation: {
                kind: "declined",
                action: approvalDetail(item),
                autoDeclined: item.autoDeclined === true,
                feedback: item.feedback || null,
              },
            },
          )
        : null;
    case "run_interrupt_request":
    case "checkpoint":
    case "hook_run":
      return null;
  }
}

function isDeclinedApproval(item: Extract<AgentTurnItem, { type: "approval_request" }>): boolean {
  return item.decision === "decline" || item.decision === "cancel";
}

/** The action as the person would type it: shell wrappers around a command are dropped. */
function approvalDetail(item: Extract<AgentTurnItem, { type: "approval_request" }>): string {
  const detail = item.prompt ?? item.title ?? "";
  return item.requestKind === "command" ? getDisplayCommand(detail) : detail;
}

/** A Turn's hook, in the shape its reply's hook presentation reads. */
export function projectAgentRuntimeHookRun(
  item: Extract<AgentTurnItem, { type: "hook_run" }>,
): CodexCanonicalHookRun {
  const startedAt = agentRuntimeTime(item.startedAt) ?? agentRuntimeTime(item.updatedAt) ?? 0;
  const completedAt = agentRuntimeTime(item.completedAt);
  return {
    id: item.id,
    run: {
      id: item.id,
      eventName: item.eventName as CodexCanonicalHookRun["run"]["eventName"],
      handlerType: "command",
      executionMode: "sync",
      scope: "turn",
      sourcePath: item.sourcePath ?? "",
      source: item.source as CodexCanonicalHookRun["run"]["source"],
      displayOrder: 0n,
      status: item.hookStatus,
      statusMessage: item.statusMessage,
      startedAt: BigInt(startedAt),
      completedAt: completedAt === null ? null : BigInt(completedAt),
      durationMs: completedAt === null ? null : BigInt(Math.max(0, completedAt - startedAt)),
      entries: item.entries.map((entry) => ({ ...entry })),
    },
  };
}

export function projectAgentRuntimeTurnDetails(input: {
  readonly thread: AgentRuntimeThread;
  readonly entityKey: string;
  readonly run?: AgentRuntimeRun | undefined;
  /** The thread's own Run, which identifies its Turn even when the Run record is not resident. */
  readonly runId?: string | null | undefined;
  readonly openingItem?: Extract<AgentTurnItem, { type: "user_message" }> | undefined;
  readonly previous?: CodexTranscriptTurnDetails | undefined;
  readonly hookRuns?: readonly CodexCanonicalHookRun[] | undefined;
}): CodexTranscriptTurnDetails {
  const { thread, run, previous, openingItem } = input;
  const hookRuns = input.hookRuns ?? previous?.hookRuns;
  const runtimeModelSelection = run
    ? {
        model: run.modelSelection.model,
        effort: readAgentRuntimeEffort(run.modelSelection.options),
      }
    : previous?.runtimeModelSelection;
  const startedAt = agentRuntimeTime(
    run?.workStartedAt ?? run?.startedAt ?? run?.requestedAt ?? openingItem?.startedAt,
  );
  const completedAt = agentRuntimeTime(run?.completedAt);
  return {
    entityKey: input.entityKey,
    turnId: input.runId ?? run?.id ?? previous?.turnId ?? null,
    rootTurnId: null,
    itemsView: "full",
    status: run ? agentRuntimeTurnStatus(run.status) : (previous?.status ?? "completed"),
    error: previous?.error ?? null,
    durationMs:
      startedAt !== null && completedAt !== null ? Math.max(0, completedAt - startedAt) : null,
    diff: null,
    turnStartedAtMs: startedAt ?? previous?.turnStartedAtMs ?? null,
    completedAtMs: completedAt,
    finalAssistantStartedAtMs: previous?.finalAssistantStartedAtMs ?? null,
    lifecycleStatusByItemId: previous?.lifecycleStatusByItemId,
    ...(runtimeModelSelection ? { runtimeModelSelection } : {}),
    ...(hookRuns?.length ? { hookRuns } : {}),
    params: openingItem
      ? {
          threadId: thread.id,
          input: [
            {
              type: "text",
              text: openingItem.text,
              text_elements: emptyTextElements,
            },
            ...openingItem.attachments
              .filter((attachment) => attachment.type === "image")
              .map((attachment): UserInput => ({
                type: "image",
                url: attachmentSource(openingItem, attachment.id),
              })),
          ],
          clientUserMessageId: openingItem.messageId,
          additionalContext: {
            ...threadTextSelectionAdditionalContext(
              readRuntimeThreadTextSelections(openingItem.context),
            ),
            ...pageReferencesAdditionalContext(readRuntimePageReferences(openingItem.context)),
          },
          cwd: thread.worktreePath ?? null,
          approvalPolicy: null,
          approvalsReviewer: null,
          sandboxPolicy: { type: "dangerFullAccess" },
          model: run?.modelSelection.model ?? thread.modelSelection.model,
          effort: null,
          summary: "none",
          personality: null,
          outputSchema: null,
          collaborationMode: null,
          attachments: [],
        }
      : (previous?.params ?? {
          threadId: thread.id,
          input: [],
          cwd: thread.worktreePath ?? null,
          approvalPolicy: null,
          approvalsReviewer: null,
          sandboxPolicy: { type: "dangerFullAccess" },
          model: run?.modelSelection.model ?? thread.modelSelection.model,
          effort: null,
          summary: "none",
          personality: null,
          outputSchema: null,
          collaborationMode: null,
          attachments: [],
        }),
  };
}

/** Live request views use engine IDs; they do not manufacture raw provider request authority. */
export function projectAgentRuntimeRequest(
  item: AgentTurnItem,
  projectId: string | null,
  turnId: string | null,
): CodexConversationServerRequest | null {
  if (
    item.status === "completed" ||
    item.status === "cancelled" ||
    item.status === "failed" ||
    item.status === "interrupted"
  )
    return null;
  const base = {
    projectId,
    threadId: item.threadId,
    turnId,
    itemId: item.id,
    createdAt: agentRuntimeTime(item.startedAt ?? item.updatedAt) ?? 0,
  };
  if (item.type !== "user_input_request" || isAgentRuntimeAsyncQuestion(item)) return null;
  return {
    ...base,
    type: "userInput",
    executionOwner: "agent-runtime",
    requestId: item.requestId,
    isBlocking: item.isBlocking ?? true,
    autoResolutionMs: item.autoResolutionMs,
    questions: item.questions.map((question) => ({
      id: question.id,
      header: question.header,
      question: question.question,
      multiSelect: question.multiSelect,
      isSecret: question.isSecret,
      initialAnswer: question.initialAnswer,
      required: question.required,
      isOther: question.allowCustomAnswer !== false,
      options: question.options.map((option) => ({
        label: option.label,
        description: option.description,
      })),
    })),
  };
}

/** Approval items supply presentation; the matching request supplies live callback authority. */
export function projectAgentPendingApproval(
  item: AgentTurnItem,
  request:
    | import("@nodex/agent-runtime/contracts").AgentSnapshot["projection"]["runtimeRequests"][number]
    | undefined,
): AgentPendingApproval | null {
  if (
    item.type !== "approval_request" ||
    !isLive(item.status) ||
    (request && request.status !== "pending")
  )
    return null;
  return {
    requestId: item.requestId,
    runId: item.runId,
    kind: item.requestKind,
    detail: approvalDetail(item),
    reason: item.reason ?? null,
    appName: item.appName ?? null,
    options: resolveAgentApprovalOptions(item.options),
    fullAccessOverride: item.fullAccessOverride ?? null,
    live:
      request?.responseCapability.type === "live" || request?.responseCapability.type === "runtime",
    supportsFeedback:
      request?.responseCapability.type === "live" &&
      request.responseCapability.supportsFeedback === true,
    createdAt: agentRuntimeTime(request?.createdAt ?? item.startedAt ?? item.updatedAt) ?? 0,
    autoDeclineAt: agentRuntimeTime(item.autoDeclineAt) ?? null,
  };
}

/**
 * The approval row speaks for its exact native action: a still-running occurrence while the
 * approval waits, and any occurrence once the person declined it, since it never ran as shown.
 */
export function agentApprovalSuppressesItem(
  approval: Extract<AgentTurnItem, { type: "approval_request" }>,
  item: Pick<AgentTurnItem, "id" | "runId" | "type" | "status" | "nodeId"> &
    Partial<Pick<AgentTurnItem, "nativeItemRef" | "providerThreadId" | "providerTurnId">>,
): boolean {
  if (
    !(isLive(item.status) || isDeclinedApproval(approval)) ||
    approval.runId !== item.runId ||
    item.type === "approval_request"
  )
    return false;
  if (
    approval.parentItemId === item.id ||
    (approval.nodeId !== null && approval.nodeId === item.nodeId)
  )
    return true;
  if (!approval.nativeItemRef || !item.nativeItemRef) return false;
  return (
    approval.providerThreadId === item.providerThreadId &&
    approval.providerTurnId === item.providerTurnId &&
    approval.nativeItemRef.driver === item.nativeItemRef.driver &&
    approval.nativeItemRef.nativeId === item.nativeItemRef.nativeId
  );
}
