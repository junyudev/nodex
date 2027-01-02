import type { HostPathFlavor } from "../host-paths";
import { posix, win32 } from "node:path";
import type { AgentSnapshot, AgentTurnItem } from "@nodex/agent-runtime/contracts";
import {
  localMarkdownImagePaths,
  rebindMarkdownImages,
} from "@nodex/agent-runtime/markdown-images";
import { replyPictureAttachmentId } from "../../shared/agent-runtime-attachments";
import { replyHtmlTitle } from "../../shared/reply-html";
import { replaceReplyHtmlViews, type ReplyHtmlView } from "../../shared/response-visualizations";
import { nativeSessionMediaResources } from "@nodex/agent-runtime/native-attachment-resource";
import {
  resolveAgentApprovalOptions,
  splitAgentApprovalOptions,
} from "../../shared/agent-approval-options";
import { projectAgentRuntimeFileChanges } from "../../shared/agent-runtime-file-changes";
import { projectAgentRuntimeSubagentDisplay } from "../../shared/agent-runtime-subagent-display";
import {
  isAgentRuntimeToolHidden,
  parseAgentRuntimeToolName,
} from "../../shared/agent-runtime-tool";
import { getDisplayCommand } from "../../shared/codex-command-execution";
import { projectCodexMcpToolCall } from "../../shared/codex-mcp-tool-call";
import { writtenWords } from "../../shared/mods/messages";
import type { CodexDynamicToolCallView, ProtocolMcpToolCallItem } from "../../shared/types";
import type { ThreadItem } from "@nodex/codex-app-server-protocol/v2";
import type {
  ChatActivity,
  ChatItem,
  ChatPatchOp,
  ChatRequest,
  ChatSnapshot,
  ChatStatus,
  FileRef,
  UnavailablePicture,
} from "@nodex/mobile-protocol";
import type { AgentRuntimeSessionActivity } from "../../shared/agent-runtime-api";
import { mobileAgentModel, type MobileProviders } from "./agent-model";
import { attachmentRef } from "./files";
import {
  phaseStatus,
  presentAgentCall,
  presentCommand,
  presentEdit,
  presentMcpTool,
  presentTurnSteps,
  presentSubagentActivity,
  presentTool,
  presentWebSearch,
  terminalText,
  type StepPhase,
  type StepPresentation,
} from "./step-presentation";
import { noStepNames, type StepNames } from "./step-names";
import {
  codexAnswerModerationNotice,
  codexAnswerModerationText,
  codexAnswerModerationWithholdsText,
  type CodexAnswerModerationNotice,
} from "../../shared/codex-answer-moderation";

const TEXT_BYTES = 64 * 1024;
const OUTPUT_BYTES = 4 * 1024;
/** What a step was given, in a window; its title already says it on a line. */
const DETAIL_BYTES = 1024;
/** The files an edit names in a window. An edit of more is a bulk change its counts sum up. */
const WINDOW_EDITED_FILES = 100;
const WINDOW_BYTES = 256 * 1024;
export const WINDOW_ITEMS = 80;
/** A tool returns one screenshot or a few frames; the Runtime keeps no more than this. */
const STEP_IMAGES = 8;
/** A step's pictures a transcript window names; the opened step names the rest. */
const WINDOW_STEP_IMAGES = 4;

type Activity = Extract<ChatItem, { kind: "activity" }>;
type DynamicTool = Extract<AgentTurnItem, { type: "dynamic_tool" }>;
const GENERATED_IMAGE = "Generated image";
const TOOL_OUTPUT_IMAGE = "Tool output";

const isInlineImage = (source: string): boolean => /^data:image\//iu.test(source);

const imageBasename = (path: string | undefined): string | null => {
  if (!path || isInlineImage(path)) return null;
  return (path.startsWith("/") ? posix : win32).basename(path) || null;
};

const viewedImageTitle = (name: string | null): string => `Viewed ${name || "an image"}`;
const json = (data: unknown): string | null =>
  data === undefined || data === null
    ? null
    : typeof data === "string"
      ? data
      : JSON.stringify(data);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isImageBlock = (block: unknown) =>
  isRecord(block) &&
  (block.type === "image" || block.type === "inputImage" || block.type === "input_image");
const textOf = (block: unknown): string | null =>
  isRecord(block) &&
  (block.type === "text" || block.type === "inputText" || block.type === "input_text") &&
  typeof block.text === "string"
    ? block.text
    : null;
/**
 * What a tool said, as text. Pictures never travel as text: a list of text and pictures reads as
 * its text, and anything else keeps its shape with each picture's bytes left out.
 */
const toolOutput = (value: unknown): string | null => {
  const blocks = Array.isArray(value)
    ? value
    : isRecord(value) && Array.isArray(value.content) && value.structuredContent == null
      ? value.content
      : null;
  if (blocks?.every((block) => textOf(block) !== null || isImageBlock(block)))
    return blocks.flatMap((block) => textOf(block) ?? []).join("\n\n") || null;
  const withoutBytes = (entry: unknown) =>
    isRecord(entry) && isImageBlock(entry) ? { type: entry.type } : entry;
  if (Array.isArray(value)) return json(value.map(withoutBytes));
  if (isRecord(value) && Array.isArray(value.content))
    return json({ ...value, content: value.content.map(withoutBytes) });
  return json(withoutBytes(value));
};
/** Why a picture the transcript shows has no bytes the phone can read. */
const PROVIDER_KEEPS = "Codex keeps this picture with its provider; the desktop has no copy.";
const NOT_SAVED = "This picture isn't saved where the desktop can read it.";
const SOURCE_MISSING = "Its original file is missing.";

/** Pictures an imported conversation named whose files were already gone. */
const missingCopies = (item: AgentTurnItem): UnavailablePicture[] =>
  (item.unavailableImages ?? [])
    .map(({ name }) => ({ name, reason: SOURCE_MISSING }))
    .slice(0, STEP_IMAGES);

const isAbsolutePath = (source: string) =>
  source.startsWith("file:") || posix.isAbsolute(source) || win32.isAbsolute(source);

/**
 * The pictures of a connected conversation's item. Its desktop reads one saved as a file or held
 * in the conversation itself, with the Member's authority, as it reads any chat picture; one on the
 * web loads from there. A picture the provider keeps, or one saved anywhere else, is named with the
 * reason instead.
 */
const nativePictures = (
  sessionId: string,
  threadId: string,
  runId: string | null,
  item: ThreadItem,
): { readonly images: FileRef[]; readonly unavailableImages: UnavailablePicture[] } => {
  const images: FileRef[] = [];
  const unavailableImages: UnavailablePicture[] = [];
  if (item.type === "imageGeneration" && (item.failure || item.status !== "completed"))
    return { images, unavailableImages };
  const stepImageName =
    item.type === "userMessage"
      ? null
      : item.type === "imageView"
        ? (imageBasename(item.path) ?? "Image")
        : item.type === "imageGeneration"
          ? GENERATED_IMAGE
          : TOOL_OUTPUT_IMAGE;
  for (const { id, media, resource } of nativeSessionMediaResources(item)) {
    if (media !== "image") continue;
    const source = resource?.source ?? "";
    const picture = {
      name: stepImageName ?? resource?.name ?? "Picture",
      mimeType: resource?.mimeType ?? null,
    };
    if (resource && /^https:\/\//iu.test(source))
      images.push({ ...picture, ref: source, size: null });
    else if (resource && runId && (isInlineImage(source) || isAbsolutePath(source)))
      images.push({
        ...picture,
        ref: attachmentRef([sessionId, threadId, item.id, id, runId]),
        size: null,
      });
    else
      unavailableImages.push({ name: picture.name, reason: resource ? NOT_SAVED : PROVIDER_KEEPS });
  }
  return {
    images: images.slice(0, STEP_IMAGES),
    unavailableImages: unavailableImages.slice(0, STEP_IMAGES),
  };
};

/** A withheld answer reads as its notice, in the tone of what withheld it. */
const moderatedAnswerNotice = (moderation: CodexAnswerModerationNotice) =>
  ({
    kind: "notice",
    tone: moderation.kind === "blocked" ? "warning" : "info",
    text: codexAnswerModerationText(moderation),
  }) as const;

/** A helpline follows the answer it annotates. */
const withAnswerModerationNote = (
  text: string,
  moderation: CodexAnswerModerationNotice | null,
): string =>
  moderation?.kind === "helpline" ? `${text}\n\n_${codexAnswerModerationText(moderation)}_` : text;

const stepPhase = (status: string): StepPhase => {
  if (["running", "waiting", "pending", "inProgress", "in_progress"].includes(status))
    return "running";
  if (status === "cancelled" || status === "interrupted") return "stopped";
  if (status === "declined" || status === "failed") return status;
  return "done";
};
const activityStatus = (status: string): Activity["status"] => phaseStatus(stepPhase(status));

/** The state a tool's presentation reads, where a step a person ended reads as one that failed. */
const toolStatus = (phase: StepPhase) =>
  phase === "running" ? "inProgress" : phase === "done" ? "completed" : "failed";

const toolCall = (
  call: Pick<CodexDynamicToolCallView, "callId" | "namespace" | "tool"> & {
    readonly input: unknown;
    /** The result's blocks, or the digest a transcript keeps in its place. */
    readonly result: unknown;
    readonly title?: string | null;
    readonly outputOmitted?: boolean;
  },
  phase: StepPhase,
  cwd: string | null,
): CodexDynamicToolCallView => ({
  callId: call.callId,
  namespace: call.namespace,
  tool: call.tool,
  arguments: (call.input ?? null) as CodexDynamicToolCallView["arguments"],
  displayTitle: call.title ?? null,
  ...(cwd ? { cwd } : {}),
  ...(call.outputOmitted ? { outputOmitted: true } : {}),
  status: toolStatus(phase),
  success: phase === "running" ? null : phase === "done",
  completed: phase !== "running",
  contentItems:
    call.result == null
      ? null
      : (Array.isArray(call.result) ? call.result : [call.result]).map((block: unknown) => ({
          type: "inputText",
          text: textOf(block) ?? json(block) ?? "",
        })),
});

/** An integration's call, under way for as long as its own status says so. */
const mcpCall = (item: ProtocolMcpToolCallItem) => projectCodexMcpToolCall(item, "inProgress");

const elapsed = (startedAt: string | null, completedAt: string | null): number | null =>
  startedAt === null || completedAt === null
    ? null
    : Math.max(0, Date.parse(completedAt) - Date.parse(startedAt));

const generationTitle = (status: Activity["status"]): string => {
  if (status === "running") return "Generating image";
  if (status === "done") return GENERATED_IMAGE;
  return "Couldn't generate image";
};

const utf8Head = (text: string, limit: number): string => {
  const bytes = Buffer.from(text);
  if (bytes.length <= limit) return text;
  let end = limit;
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
  return `${bytes.toString("utf8", 0, end)}…`;
};

export const utf8Tail = (text: string, limit: number): { text: string; truncated: boolean } => {
  const bytes = Buffer.from(text);
  if (bytes.length <= limit) return { text, truncated: false };
  let offset = bytes.length - limit;
  while (offset < bytes.length && (bytes[offset]! & 0xc0) === 0x80) offset++;
  return { text: bytes.toString("utf8", offset), truncated: true };
};

export const chatItemId = (threadId: string, itemId: string, runId: string | null = null) =>
  Buffer.from(JSON.stringify([threadId, itemId, runId])).toString("base64url");

export const parseChatItemId = (id: string): [string, string, string | null] | null => {
  if (!/^[A-Za-z0-9_-]{1,12000}$/u.test(id)) return null;
  try {
    const value: unknown = JSON.parse(Buffer.from(id, "base64url").toString());
    if (!Array.isArray(value) || value.length !== 3) return null;
    const [thread, item, run] = value;
    if (
      typeof thread !== "string" ||
      !thread ||
      typeof item !== "string" ||
      !item ||
      (run !== null && (typeof run !== "string" || !run))
    )
      return null;
    return chatItemId(thread, item, run) === id ? [thread, item, run] : null;
  } catch {
    return null;
  }
};

/** Cards carry a single line, limited by code points so clipping preserves Unicode. */
export const chatProgress = (text: string | null | undefined): string | null => {
  const line = text?.trim().replace(/\s+/gu, " ");
  if (!line) return null;
  const chars = Array.from(line);
  return chars.length > 160 ? `${chars.slice(0, 159).join("")}…` : line;
};

const runtimeProgress = ({ readback, backgroundTasks }: AgentRuntimeSessionActivity) => {
  const task = backgroundTasks.find(({ description, threadTitle }) => description || threadTitle);
  return (
    chatProgress(readback?.text) ??
    chatProgress(task?.description) ??
    chatProgress(task?.threadTitle)
  );
};

export const runtimeActivity = (activity: AgentRuntimeSessionActivity): ChatActivity => ({
  sessionId: activity.sessionId,
  status:
    activity.pendingRequestCount > 0
      ? "waiting"
      : activity.status === "queued"
        ? "idle"
        : activity.status,
  pendingRequestCount: activity.pendingRequestCount,
  attention: activity.approvalPrompt ?? null,
  progress: runtimeProgress(activity),
});

export const idleActivity = (sessionId: string, reply?: string): ChatActivity => ({
  sessionId,
  status: "idle",
  pendingRequestCount: 0,
  attention: null,
  progress: chatProgress(reply),
});

export const nativeActivity = (
  sessionId: string,
  status: string,
  flags: readonly string[],
): ChatActivity => {
  const pending = flags.filter(
    (flag) => flag === "waitingOnApproval" || flag === "waitingOnUserInput",
  );
  const mapped: ChatStatus = pending.length
    ? "waiting"
    : status === "systemError"
      ? "failed"
      : status === "active"
        ? "running"
        : "idle";
  return {
    sessionId,
    status: mapped,
    pendingRequestCount: pending.length,
    attention: null,
    progress: null,
  };
};

/** A phone shows a view as a picture, or names it where no picture can be made. */
function replyViewPicture(
  view: ReplyHtmlView,
  attachmentId: string | null,
  ref: (attachmentId: string) => string,
): string {
  const title = replyHtmlTitle(view).replace(/[\\[\]*_]/gu, "\\$&");
  return attachmentId === null ? `*${title}*` : `![${title}](<${ref(attachmentId)}>)`;
}

/**
 * Projects Runtime items for a host that writes paths as `hostPaths`, as its replies do.
 * `drawsViews` says it can make a picture of an HTML view a reply shows.
 */
export const runtimeItemProjector =
  (hostPaths: HostPathFlavor, drawsViews: boolean) =>
  (
    sessionId: string,
    item: AgentTurnItem,
    sourceThreadId = item.threadId,
    sourceItemId = item.id,
    {
      queued = false,
      activeRunId = null,
      providers = [],
      cwd = null,
      names = noStepNames,
    }: {
      queued?: boolean;
      activeRunId?: string | null;
      providers?: MobileProviders;
      /** The folder the chat works in, which its steps' paths are read from. */
      cwd?: string | null;
      names?: StepNames;
    } = {},
  ): ChatItem | null => {
    // The record can keep this flag on a message its interrupted run never finished.
    const arriving = (flag: boolean) => flag && item.runId === activeRunId;
    const base = {
      id: chatItemId(sourceThreadId, sourceItemId),
      at: item.startedAt ?? item.updatedAt,
    };
    const phase = stepPhase(item.status);
    const step = (
      category: Activity["category"],
      presentation: StepPresentation,
      extra: Partial<Pick<Activity, "images" | "imageAction" | "outputTruncated">> = {},
    ): Activity => ({
      ...base,
      kind: "activity",
      category,
      status: phaseStatus(phase),
      durationMs: elapsed(item.startedAt, item.completedAt),
      images: [],
      outputTruncated: false,
      ...presentation,
      ...extra,
      unavailableImages: missingCopies(item),
    });
    const notice = (text: string, tone: "info" | "warning" | "danger" = "info"): ChatItem => ({
      ...base,
      kind: "notice",
      tone,
      text,
    });
    // Every picture is named by the identities its transcript carries; the host's one attachment
    // owner reads it for the Member asking.
    const ref = (attachmentId: string) =>
      attachmentRef([sessionId, sourceThreadId, sourceItemId, attachmentId]);
    const files = (attachments: Extract<AgentTurnItem, { type: "user_message" }>["attachments"]) =>
      attachments.map((file) => ({
        ref: ref(file.id),
        name: file.name,
        mimeType: file.mimeType,
        size: file.sizeBytes,
      }));
    // Every Runtime read names a tool's returned pictures; a tool that kept pictures as its own
    // attachments shows those.
    const stepImages = (tool: DynamicTool, kept: Activity["images"]): Activity["images"] =>
      tool.resultImages?.length
        ? tool.resultImages.slice(0, STEP_IMAGES).map(({ attachmentId, mimeType }) => ({
            ref: ref(attachmentId),
            name: TOOL_OUTPUT_IMAGE,
            mimeType,
            size: null,
          }))
        : kept;
    switch (item.type) {
      case "user_message":
        return {
          ...base,
          kind: "user",
          messageId: item.messageId,
          text: writtenWords(item),
          files: files(item.attachments),
          unavailableImages: missingCopies(item),
          queued: queued || item.status === "pending",
        };
      case "assistant_message": {
        // An imported reply names the files it was written with: each shows the copy the Runtime
        // kept at import, read like any chat picture, or is named as missing below the reply.
        const links = item.importedImageLinks ?? [];
        const linked = new Set(links.flatMap(({ attachmentId }) => attachmentId ?? []));
        const destinations = new Map(
          links.map(({ sourcePath, attachmentId }) => [
            sourcePath,
            attachmentId === null ? null : ref(attachmentId),
          ]),
        );
        // Any other picture it shows from a file on this host is read from here, as the Member.
        const authored = replaceReplyHtmlViews(item.text, (view) =>
          replyViewPicture(
            view,
            drawsViews && (view.threadId === null || view.threadId === item.threadId)
              ? replyPictureAttachmentId(view.file)
              : null,
            ref,
          ),
        );
        for (const address of localMarkdownImagePaths(authored, hostPaths)) {
          if (destinations.has(address)) continue;
          const picture = replyPictureAttachmentId(address);
          destinations.set(address, picture === null ? null : ref(picture));
        }
        const moderation = codexAnswerModerationNotice(item.moderation);
        if (moderation && codexAnswerModerationWithholdsText(moderation))
          return { ...base, ...moderatedAnswerNotice(moderation) };
        const reply = withAnswerModerationNote(
          rebindMarkdownImages(authored, destinations),
          moderation,
        );
        const images = files((item.attachments ?? []).filter(({ id }) => !linked.has(id))).filter(
          (file) => file.mimeType.startsWith("image/"),
        );
        const text = [reply, ...images.map((image) => `![](${image.ref})`)]
          .filter(Boolean)
          .join("\n\n");
        return {
          ...base,
          kind: "assistant",
          text,
          streaming: arriving(item.streaming),
          truncated: false,
          unavailableImages: missingCopies(item),
        };
      }
      case "reasoning":
        return {
          ...base,
          kind: "thinking",
          text: item.text,
          streaming: arriving(item.streaming),
          truncated: false,
        };
      case "command_execution":
        if (item.noticeCode)
          return notice(item.title ?? item.input, item.noticeCode === "failed" ? "danger" : "info");
        return step(
          "command",
          presentCommand({
            command: item.input,
            actions: item.commandActions?.map((action) => ({ ...action })),
            cwd,
            phase,
            exitCode: item.exitCode ?? null,
            output: item.output ?? null,
          }),
          { outputTruncated: item.outputOmitted ?? false },
        );
      case "file_change":
        return step(
          "file",
          presentEdit({
            changes: projectAgentRuntimeFileChanges(item),
            cwd,
            phase,
            failure: phase === "failed" ? (item.diffStr ?? null) : null,
          }),
          { outputTruncated: item.outputOmitted ?? false },
        );
      case "file_search": {
        const results = item.results?.map(({ fileName, line, preview }) =>
          [line === undefined ? fileName : `${fileName}:${line}`, preview?.trim()]
            .filter(Boolean)
            .join("  "),
        );
        return step(
          "search",
          presentTool(
            toolCall(
              {
                callId: item.id,
                namespace: null,
                tool: "search",
                input: { pattern: item.pattern, path: item.directory },
                result: null,
              },
              phase,
              cwd,
            ),
            { cwd, phase, output: results?.join("\n") || null, names },
          ),
        );
      }
      case "web_search":
        return step(
          "web",
          presentWebSearch({
            query: item.patterns?.join(" ") ?? "",
            action: item.action ?? null,
            results: item.results ?? null,
            phase,
          }),
        );
      case "dynamic_tool": {
        if (isAgentRuntimeToolHidden(item)) return null;
        const mcp = item.mcpToolCall;
        const result = (item.outputOmitted ? null : mcp?.result?.content) ?? item.output;
        const output = item.outputOmitted ? null : toolOutput(item.output ?? mcp?.result);
        const outputTruncated = item.outputOmitted ?? false;
        const kept = files(
          (item.attachments ?? []).filter((file) => file.type === "image").slice(0, STEP_IMAGES),
        );
        if (item.toolName === "imageGeneration") {
          const status = phaseStatus(phase);
          const prompt = isRecord(item.input) ? item.input.prompt : null;
          return step(
            "image",
            {
              title: generationTitle(status),
              detail: typeof prompt === "string" ? prompt : null,
              output,
            },
            {
              outputTruncated,
              images:
                status === "done" ? kept.map((image) => ({ ...image, name: GENERATED_IMAGE })) : [],
              imageAction: "generate",
            },
          );
        }
        const inspected =
          item.status === "completed" &&
          (item.toolName === "imageView" || item.viewedImagePath !== undefined) &&
          (kept.length > 0 || Boolean(item.unavailableImages?.length));
        if (inspected) {
          return step(
            "image",
            {
              title: viewedImageTitle(
                kept[0]?.name ||
                  imageBasename(item.viewedImagePath) ||
                  item.unavailableImages?.[0]?.name ||
                  null,
              ),
              detail: item.viewedImagePath ?? null,
              output,
            },
            { outputTruncated, images: kept, imageAction: "view" },
          );
        }
        const { namespace, tool } = parseAgentRuntimeToolName(item.toolName);
        const extra = { outputTruncated, images: stepImages(item, kept) };
        // An Automation edit is a Nodex tool the desktop shows as the integration call it is.
        if (mcp && (namespace !== "nodex_app" || tool === "automations_update"))
          return step(
            "tool",
            presentMcpTool(
              mcpCall({ ...(mcp as ProtocolMcpToolCallItem), status: toolStatus(phase) }),
              {
                appName: mcp.appContext?.appName ?? null,
                output: output ?? mcp.error?.message ?? null,
              },
            ),
            extra,
          );
        return step(
          "tool",
          presentTool(
            toolCall(
              {
                callId: item.id,
                namespace,
                tool,
                input: item.input,
                result,
                title: item.title,
                outputOmitted: item.outputOmitted,
              },
              phase,
              cwd,
            ),
            { cwd, phase, output, names },
          ),
          extra,
        );
      }
      case "subagent": {
        const prompt = item.prompt.trim();
        const { displayName } = projectAgentRuntimeSubagentDisplay(item);
        const [progress, result] = [item.progress?.trim(), item.result?.trim()];
        return step("agent", {
          title: displayName ?? chatProgress(prompt.split("\n", 1)[0]) ?? "Delegated task",
          detail: prompt || null,
          output: (phase === "running" ? progress || result : result || progress) || null,
          outputFormat: "markdown",
        });
      }
      case "thread_created": {
        const model = mobileAgentModel(providers, item.targetProviderInstanceId, item.targetModel);
        return step("agent", {
          title: item.title ?? `Started a chat on ${model?.name ?? item.targetModel}`,
          detail: null,
          output: null,
        });
      }
      case "proposed_plan":
        // A plan is written to be read, as a reply is.
        return {
          ...base,
          kind: "assistant",
          text: item.markdown,
          streaming: arriving(item.streaming),
          truncated: false,
          unavailableImages: [],
        };
      case "todo_list":
        return step("plan", presentTurnSteps(item.steps, item.goal ?? item.explanation ?? null));
      case "error":
        return notice(item.failure.message, "danger");
      case "system_notice":
      case "run_interrupt_result":
        return notice(item.message);
      case "notification":
        return notice(item.summary);
      case "context_cleared":
        return notice("Context cleared");
      case "handoff": {
        const model = mobileAgentModel(providers, item.toProviderInstanceId, item.toModel);
        const agent = model?.name ?? item.toModel ?? item.toProviderInstanceId;
        if (item.status === "failed")
          return notice(
            `Context handoff to ${agent} failed. It may not have the earlier conversation.`,
            "danger",
          );
        return notice(
          item.strategy === "fork_delta_summary"
            ? "Fork merged back"
            : `Context handoff to ${agent}`,
        );
      }
      case "compaction":
        return notice(item.summary ?? "Context compacted");
      case "user_input_request":
        // A question still waiting is pinned above the Composer, not in the transcript.
        return item.status === "waiting"
          ? null
          : notice(item.questions.map((question) => question.question).join("\n"));
      case "secret_request":
        return notice("A secret was requested.");
      default:
        // Approvals are pinned while they wait and show as their command's outcome afterwards;
        // checkpoints, hooks and anything newer are not part of what a phone reads.
        return null;
    }
  };

export const projectNativeItem = (
  sessionId: string,
  threadId: string,
  runId: string | null,
  item: ThreadItem,
  { folder = null, names = noStepNames }: { folder?: string | null; names?: StepNames } = {},
): ChatItem => {
  const base = {
    id: chatItemId(threadId, item.id, runId),
    at: new Date(item.startedAtMs ?? item.completedAtMs ?? 0).toISOString(),
  };
  const pictures = nativePictures(sessionId, threadId, runId, item);
  const phase = stepPhase("status" in item ? item.status : "completed");
  const durationMs =
    ("durationMs" in item ? item.durationMs : null) ??
    (item.startedAtMs != null && item.completedAtMs != null
      ? Math.max(0, item.completedAtMs - item.startedAtMs)
      : null);
  const step = (
    category: Activity["category"],
    presentation: StepPresentation,
    imageAction?: Activity["imageAction"],
  ): Activity => ({
    ...base,
    kind: "activity",
    category,
    status: phaseStatus(phase),
    durationMs,
    outputTruncated: false,
    ...presentation,
    ...(imageAction ? { imageAction } : {}),
    ...pictures,
  });
  const tool = (
    call: { readonly namespace: string | null; readonly tool: string; readonly input: unknown },
    result: unknown,
    said = phase,
  ) => {
    const { namespace, tool: name } = parseAgentRuntimeToolName(
      call.namespace ? `${call.namespace}.${call.tool}` : call.tool,
    );
    return step(
      "tool",
      presentTool(
        toolCall(
          { callId: item.id, namespace, tool: name, input: call.input, result },
          said,
          folder,
        ),
        { cwd: folder, phase: said, output: toolOutput(result), names },
      ),
    );
  };
  switch (item.type) {
    case "userMessage":
      return {
        ...base,
        kind: "user",
        messageId: null,
        text: item.content
          .flatMap((input) => (input.type === "text" ? [input.text] : []))
          .join("\n"),
        queued: false,
        files: pictures.images,
        unavailableImages: pictures.unavailableImages,
      };
    case "agentMessage": {
      const moderation = codexAnswerModerationNotice(item.moderation);
      if (moderation && codexAnswerModerationWithholdsText(moderation))
        return { ...base, ...moderatedAnswerNotice(moderation) };
      return {
        ...base,
        kind: "assistant",
        text: withAnswerModerationNote(item.text, moderation),
        streaming: false,
        truncated: false,
        unavailableImages: [],
      };
    }
    case "reasoning":
      return {
        ...base,
        kind: "thinking",
        text: [...item.summary, ...item.content].join("\n"),
        streaming: false,
        truncated: false,
      };
    case "commandExecution":
      return step(
        "command",
        presentCommand({
          command: item.command,
          actions: item.commandActions,
          cwd: folder ?? item.cwd,
          phase,
          exitCode: item.exitCode,
          output: item.aggregatedOutput,
        }),
      );
    case "fileChange":
      return step("file", presentEdit({ changes: item.changes, cwd: folder, phase }));
    case "webSearch":
      return step(
        "web",
        presentWebSearch({ query: item.query, action: item.action, results: item.results, phase }),
      );
    case "mcpToolCall":
      return step(
        "tool",
        presentMcpTool(mcpCall(item), {
          appName: item.appContext?.appName ?? null,
          output: toolOutput(item.result) ?? item.error?.message ?? null,
        }),
      );
    case "dynamicToolCall":
      return tool(
        { namespace: item.namespace, tool: item.tool, input: item.arguments },
        item.contentItems,
      );
    case "functionCallOutput":
      return tool({ namespace: item.namespace, tool: item.name, input: null }, item.output);
    case "imageView":
      return step(
        "image",
        {
          title: viewedImageTitle(imageBasename(item.path)),
          detail: isInlineImage(item.path) ? null : item.path,
          output: null,
        },
        "view",
      );
    case "imageGeneration": {
      const status = item.failure ? "failed" : activityStatus(item.status);
      return step(
        "image",
        { title: generationTitle(status), detail: item.revisedPrompt, output: null, status },
        "generate",
      );
    }
    case "plan":
      return {
        ...base,
        kind: "assistant",
        text: item.text,
        streaming: false,
        truncated: false,
        unavailableImages: [],
      };
    case "subAgentActivity":
      return step("agent", presentSubagentActivity(item));
    case "collabAgentToolCall":
      return step("agent", presentAgentCall(item, phase));
    default:
      return step("other", { title: "Activity", detail: null, output: null });
  }
};

/**
 * A running command's output enters its record only when it ends. Until then the Agent keeps what
 * it has written as live work named by the command's own id, where the desktop reads it too.
 */
export const liveOutputTask = (item: AgentTurnItem): string | null =>
  item.type === "command_execution" && activityStatus(item.status) === "running"
    ? (item.nativeItemRef?.nativeId ?? null)
    : null;

/** A step that is still running shows the end of what it has written so far. */
export const withLiveOutput = (
  item: ChatItem,
  live: { readonly text: string; readonly truncated: boolean } | null,
): ChatItem => {
  if (item.kind !== "activity" || item.status !== "running" || live === null) return item;
  const { text, truncated } = utf8Tail(terminalText(live.text), TEXT_BYTES);
  return { ...item, output: text, outputTruncated: live.truncated || truncated };
};

export const boundChatItem = (item: ChatItem): ChatItem => {
  if (item.kind === "assistant" || item.kind === "thinking") {
    const { text, truncated } = utf8Tail(item.text, TEXT_BYTES);
    return { ...item, text, truncated: item.truncated || truncated };
  }
  if (item.kind === "user" || item.kind === "notice") {
    const { text, truncated } = utf8Tail(item.text, TEXT_BYTES);
    return { ...item, text, ...(truncated ? { truncated } : {}) };
  }
  const { text, truncated } = utf8Tail(item.output ?? "", OUTPUT_BYTES);
  return {
    ...item,
    ...(item.action?.type === "edit"
      ? {
          action: {
            ...item.action,
            files: item.action.files
              .slice(0, WINDOW_EDITED_FILES)
              .map((file) => ({ ...file, diff: null })),
          },
        }
      : {}),
    images: item.images.slice(0, WINDOW_STEP_IMAGES),
    title: utf8Head(item.title, 1024),
    detail: item.detail === null ? null : utf8Head(item.detail, DETAIL_BYTES),
    output: item.output === null ? null : text,
    outputTruncated: item.outputTruncated || truncated,
  };
};

/**
 * The source yields newest first. The last row read is the exclusive anchor for older items, whether
 * the phone shows that row or, with no item, leaves it out.
 */
export const transcriptWindow = (
  newest: readonly { item: ChatItem | null; cursor: string }[],
  more: boolean,
) => {
  const items: ChatItem[] = [];
  let bytes = 0;
  let anchor: string | null = null;
  let full = false;
  for (const row of newest) {
    if (row.item) {
      const item = boundChatItem(row.item);
      const size = Buffer.byteLength(JSON.stringify(item));
      full = items.length > 0 && (items.length >= WINDOW_ITEMS || bytes + size > WINDOW_BYTES);
      if (full) break;
      bytes += size;
      items.push(item);
    }
    anchor = row.cursor;
  }
  return {
    items: items.reverse(),
    historyCursor: more || full ? anchor : null,
  };
};

const serialized = (value: unknown) => JSON.stringify(value);

/** New-window eviction does not remove older items the phone can still display. */
export const chatPatch = (before: ChatSnapshot, after: ChatSnapshot): ChatPatchOp[] => {
  const prior = new Map(before.items.map((item) => [item.id, item]));
  const ops: ChatPatchOp[] = [];
  if (before.title !== after.title) ops.push({ op: "title", title: after.title });
  if (serialized(before.state) !== serialized(after.state))
    ops.push({ op: "state", state: after.state });
  for (const item of after.items) {
    const old = prior.get(item.id);
    if (serialized(old) === serialized(item)) continue;
    if (
      (item.kind === "assistant" || item.kind === "thinking") &&
      old?.kind === item.kind &&
      old.at === item.at &&
      old.streaming === item.streaming &&
      old.truncated === item.truncated &&
      item.text.startsWith(old.text) &&
      item.text.length > old.text.length
    ) {
      ops.push({
        op: "append",
        itemId: item.id,
        offset: old.text.length,
        text: item.text.slice(old.text.length),
      });
    } else {
      ops.push({ op: "upsert", item });
    }
  }
  return ops;
};

type Approval = Extract<AgentTurnItem, { type: "approval_request" }>;
export const approvalOptions = (item: Approval) => {
  const { primary, more } = splitAgentApprovalOptions(resolveAgentApprovalOptions(item.options));
  return [...primary, ...more].map((option) => ({
    id: Buffer.from(JSON.stringify([option.decision, option.optionId ?? null])).toString(
      "base64url",
    ),
    label: option.label,
    tone:
      option.decision === "accept"
        ? ("primary" as const)
        : option.decision === "decline" || option.decision === "cancel"
          ? ("danger" as const)
          : ("default" as const),
    decision: option.decision,
    optionId: option.optionId,
  }));
};

const approvalLabels: Record<Approval["requestKind"], string> = {
  command: "Command approval",
  "file-read": "File read approval",
  "file-change": "File change approval",
  permission: "Permission approval",
  "mcp-elicitation": "App access approval",
};

/** A snapshot carries its items as display rows; a control read carries none. */
export const snapshotTurnItems = (projection: AgentSnapshot["projection"]): AgentTurnItem[] => [
  ...projection.turnItems,
  ...projection.visibleTurnItems.map((row) => row.item),
];

export const projectRequests = (projection: AgentSnapshot["projection"]): ChatRequest[] => {
  const pending = new Map(
    projection.runtimeRequests
      .filter(
        (request) => request.status === "pending" && request.responseCapability.type === "live",
      )
      .map((request) => [request.id, request]),
  );
  return snapshotTurnItems(projection).flatMap((item): ChatRequest[] => {
    if (item.type === "approval_request" && pending.has(item.requestId))
      return [
        {
          kind: "approval",
          requestId: item.requestId,
          runId: item.runId,
          title: approvalLabels[item.requestKind],
          detail:
            item.requestKind === "command" && item.prompt
              ? getDisplayCommand(item.prompt)
              : (item.prompt ?? item.title ?? null),
          options: approvalOptions(item).map(({ id, label, tone }) => ({ id, label, tone })),
        },
      ];
    if (
      item.type !== "user_input_request" ||
      !pending.has(item.requestId) ||
      item.questions.some((question) => question.isSecret)
    )
      return [];
    return [
      {
        kind: "question",
        requestId: item.requestId,
        runId: item.runId,
        questions: item.questions.map((question) => ({
          id: question.id,
          prompt: question.question,
          header: question.header || null,
          multiSelect: question.multiSelect ?? false,
          options: question.options.map((option) => ({
            id: option.value ?? option.label,
            label: option.label,
            description: option.description || null,
          })),
          allowsText: question.allowCustomAnswer !== false,
        })),
      },
    ];
  });
};
