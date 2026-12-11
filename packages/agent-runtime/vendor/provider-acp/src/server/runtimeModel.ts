import * as BoundedQueue from "@nodex/runtime-shared/BoundedQueue";
import {
  boundedToolOutputImage,
  MAX_TOOL_OUTPUT_IMAGES,
  readToolOutputImage,
} from "@nodex/runtime-shared/toolOutput";
import { HTML_RENDER_TOOL_NAME } from "@nodex/runtime-shared/htmlRender";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as EffectAcpSchema from "effect-acp/compat";
import * as EffectAcpSchemaV1 from "effect-acp/schema-v1";
import {
  deriveToolActivityPresentation,
  mergeToolActivityData,
} from "@nodex/runtime-shared/toolActivity";
import {
  NODEX_APP_MCP_SERVER,
  NODEX_APP_MCP_SERVER_PATTERN,
  NODEX_APP_TASK_TOOL_NAMES,
  NODE_REPL_JS_TOOL,
  TOOL_CALL,
  canonicalNodeReplTool,
  isMcpDiscoveryTool,
  isNodexAppMcpServer,
} from "@nodex/runtime-shared/nodexAppMcp";
import type {
  OrchestrationV2ProviderThreadNativeMetadata,
  ThreadTokenUsageSnapshot,
  ToolLifecycleItemType,
} from "@nodex/runtime-contracts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Guards for the untyped `initialize._meta` states some agents (Grok) advertise.
// Modes were removed from ACP v2, so the v1 wire schema is the source of truth.
const isSessionModelState = Schema.is(EffectAcpSchema.SessionModelState);
const isSessionModeState = Schema.is(EffectAcpSchemaV1.SessionModeState);

export interface AcpSessionMode {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
}

export interface AcpSessionModeState {
  readonly currentModeId: string;
  readonly availableModes: ReadonlyArray<AcpSessionMode>;
}

export interface AcpToolCallState {
  readonly toolCallId: string;
  readonly kind?: string;
  readonly title?: string;
  readonly status?: "pending" | "inProgress" | "requiresAction" | "completed" | "failed";
  readonly command?: string;
  readonly detail?: string;
  readonly data: Record<string, unknown>;
}

type AcpUsageField = "usedTokens" | "maxTokens" | "cost";

export type AcpContextUsage = Pick<Partial<ThreadTokenUsageSnapshot>, AcpUsageField>;

type AcpContextUsagePatch = {
  readonly [Field in AcpUsageField]?: AcpContextUsage[Field] | null;
};

export function applyAcpContextUsagePatch(
  previous: AcpContextUsage | null | undefined,
  patch: AcpContextUsagePatch,
): AcpContextUsage {
  const usedTokens = patch.usedTokens === undefined ? previous?.usedTokens : patch.usedTokens;
  const maxTokens = patch.maxTokens === undefined ? previous?.maxTokens : patch.maxTokens;
  const cost = patch.cost === undefined ? previous?.cost : patch.cost;
  return {
    ...(usedTokens == null ? {} : { usedTokens }),
    ...(maxTokens == null ? {} : { maxTokens }),
    ...(cost == null ? {} : { cost }),
  };
}

export function acpContextUsageSnapshot(usage: AcpContextUsage): ThreadTokenUsageSnapshot | null {
  if (usage.usedTokens === undefined) return null;
  return { ...usage, usedTokens: usage.usedTokens };
}

export interface AcpAgentTerminalState {
  readonly command?: string;
  readonly cwd?: string;
  readonly output: string;
  readonly exitStatus?: EffectAcpSchema.TerminalExitStatus;
  /** Incomplete trailing UTF-8 bytes retained until the next output update. */
  readonly pendingOutputBytes?: Uint8Array;
}

type AcpAgentTerminalUpdate = Extract<
  EffectAcpSchema.SessionUpdate,
  { readonly sessionUpdate: "terminal_update" | "terminal_output_chunk" }
>;

const MAX_ACP_TERMINAL_OUTPUT_BYTES = 16 * 1024 * 1024;
const MAX_ACP_TERMINAL_FRAME_BYTES = MAX_ACP_TERMINAL_OUTPUT_BYTES;

function isBase64DataCode(code: number): boolean {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    (code >= 48 && code <= 57) ||
    code === 43 ||
    code === 47
  );
}

/**
 * Decodes one bounded base64 terminal frame, or `undefined` when the frame is
 * malformed or oversized. Invalid frames are dropped rather than failed so one
 * misbehaving agent frame cannot take down session-update handling.
 */
function decodeBase64TerminalFrame(encoded: string): Uint8Array | undefined {
  if (encoded.length > Math.ceil(MAX_ACP_TERMINAL_FRAME_BYTES / 3) * 4) {
    return undefined;
  }
  const padding = encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0;
  const dataLength = encoded.length - padding;
  if (
    encoded.length % 4 === 1 ||
    (padding > 0 && encoded.length % 4 !== 0) ||
    (padding === 1 && dataLength % 4 !== 3) ||
    (padding === 2 && dataLength % 4 !== 2)
  ) {
    return undefined;
  }
  for (let index = 0; index < dataLength; index += 1) {
    if (!isBase64DataCode(encoded.charCodeAt(index))) return undefined;
  }
  const decoded = Buffer.from(encoded, "base64");
  return decoded.byteLength <= MAX_ACP_TERMINAL_FRAME_BYTES ? decoded : undefined;
}

function trailingIncompleteUtf8Start(bytes: Uint8Array): number {
  if (bytes.length === 0) return bytes.length;
  let leadIndex = bytes.length - 1;
  while (leadIndex >= 0 && (bytes[leadIndex]! & 0xc0) === 0x80) {
    leadIndex -= 1;
  }
  if (leadIndex < 0) return bytes.length;
  const lead = bytes[leadIndex]!;
  const expectedLength =
    lead >= 0xc2 && lead <= 0xdf
      ? 2
      : lead >= 0xe0 && lead <= 0xef
        ? 3
        : lead >= 0xf0 && lead <= 0xf4
          ? 4
          : 1;
  return bytes.length - leadIndex < expectedLength ? leadIndex : bytes.length;
}

function decodeTerminalOutputChunk(
  pending: Uint8Array | undefined,
  encoded: string,
): { readonly text: string; readonly pendingOutputBytes?: Uint8Array } | undefined {
  const frame = decodeBase64TerminalFrame(encoded);
  if (frame === undefined) return undefined;
  const bytes = Buffer.concat([...(pending === undefined ? [] : [Buffer.from(pending)]), frame]);
  const completeEnd = trailingIncompleteUtf8Start(bytes);
  const text = bytes.subarray(0, completeEnd).toString("utf8");
  return completeEnd === bytes.length
    ? { text }
    : { text, pendingOutputBytes: Uint8Array.from(bytes.subarray(completeEnd)) };
}

function truncateTerminalOutput(output: string): string {
  const bytes = Buffer.from(output, "utf8");
  if (bytes.length <= MAX_ACP_TERMINAL_OUTPUT_BYTES) return output;
  let start = bytes.length - MAX_ACP_TERMINAL_OUTPUT_BYTES;
  while (start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start += 1;
  return bytes.subarray(start).toString("utf8");
}

/** Applies an ACP v2 agent-owned terminal snapshot or chunk to display state. */
export function applyAcpAgentTerminalUpdate(
  previous: AcpAgentTerminalState | undefined,
  update: AcpAgentTerminalUpdate,
): AcpAgentTerminalState {
  const current = previous ?? { output: "" };
  if (update.sessionUpdate === "terminal_output_chunk") {
    const decoded = decodeTerminalOutputChunk(current.pendingOutputBytes, update.data);
    if (decoded === undefined) return current;
    const { pendingOutputBytes: _pendingOutputBytes, ...withoutPendingOutputBytes } = current;
    return {
      ...withoutPendingOutputBytes,
      output: truncateTerminalOutput(`${current.output}${decoded.text}`),
      ...(decoded.pendingOutputBytes === undefined
        ? {}
        : { pendingOutputBytes: decoded.pendingOutputBytes }),
    };
  }
  let next: AcpAgentTerminalState = current;
  if (update.command === null) {
    const { command: _command, ...withoutCommand } = next;
    next = withoutCommand;
  } else if (update.command !== undefined) {
    next = { ...next, command: update.command };
  }
  if (update.cwd === null) {
    const { cwd: _cwd, ...withoutCwd } = next;
    next = withoutCwd;
  } else if (update.cwd !== undefined) {
    next = { ...next, cwd: update.cwd };
  }
  if (update.output !== undefined) {
    const decoded =
      update.output === null
        ? { text: "" }
        : decodeTerminalOutputChunk(undefined, update.output.data);
    if (decoded !== undefined) {
      const { pendingOutputBytes: _pendingOutputBytes, ...withoutPendingOutputBytes } = next;
      next = {
        ...withoutPendingOutputBytes,
        output: truncateTerminalOutput(decoded.text),
        ...(decoded.pendingOutputBytes === undefined
          ? {}
          : { pendingOutputBytes: decoded.pendingOutputBytes }),
      };
    }
  }
  if (update.exitStatus === null) {
    const { exitStatus: _exitStatus, ...withoutExitStatus } = next;
    next = withoutExitStatus;
  } else if (update.exitStatus !== undefined) {
    const pendingText =
      next.pendingOutputBytes === undefined
        ? ""
        : Buffer.from(next.pendingOutputBytes).toString("utf8");
    const { pendingOutputBytes: _pendingOutputBytes, ...withoutPendingOutputBytes } = next;
    next = {
      ...withoutPendingOutputBytes,
      output: truncateTerminalOutput(`${next.output}${pendingText}`),
      exitStatus: update.exitStatus,
    };
  }
  return next;
}

export type AcpPlanUpdate =
  | {
      readonly nativePlanId: string;
      readonly kind: "items";
      readonly explanation?: string | null;
      readonly plan: ReadonlyArray<{
        readonly step: string;
        readonly status: "pending" | "inProgress" | "completed";
      }>;
    }
  | { readonly nativePlanId: string; readonly kind: "markdown"; readonly markdown: string }
  | { readonly nativePlanId: string; readonly kind: "unknown"; readonly contentType: string }
  | { readonly nativePlanId: string; readonly kind: "removed" };

export interface AcpPermissionRequest {
  readonly kind: string | "unknown";
  readonly detail?: string;
  readonly toolCall?: AcpToolCallState;
}

export type AcpParsedSessionEvent =
  | {
      readonly _tag: "ModeChanged";
      readonly modeId: string;
    }
  | {
      readonly _tag: "AvailableCommandsUpdated";
      readonly availableCommands: ReadonlyArray<EffectAcpSchema.AvailableCommand>;
      readonly rawPayload: unknown;
    }
  | {
      readonly _tag: "ConfigOptionsUpdated";
      readonly configOptions: ReadonlyArray<EffectAcpSchema.SessionConfigOption>;
      readonly rawPayload: unknown;
    }
  | {
      readonly _tag: "AssistantItemStarted";
      readonly itemId: string;
    }
  | {
      readonly _tag: "AssistantItemCompleted";
      readonly itemId: string;
    }
  | {
      readonly _tag: "PlanUpdated";
      readonly payload: AcpPlanUpdate;
      readonly rawPayload: unknown;
    }
  | {
      readonly _tag: "ToolCallUpdated";
      readonly toolCall: AcpToolCallState;
      readonly rawPayload: unknown;
    }
  | {
      readonly _tag: "ContentDelta";
      readonly itemId?: string;
      readonly messageId?: string;
      readonly text: string;
      readonly rawPayload: unknown;
    }
  | {
      readonly _tag: "ThoughtDelta";
      readonly text: string;
      readonly rawPayload: unknown;
    }
  | {
      readonly _tag: "UsageUpdated";
      readonly usage: AcpContextUsagePatch;
      readonly rawPayload: unknown;
    }
  | {
      readonly _tag: "SessionInfoUpdated";
      readonly metadata: OrchestrationV2ProviderThreadNativeMetadata;
      readonly rawPayload: unknown;
    }
  | {
      readonly _tag: "NoticeReceived";
      readonly severity: string;
      readonly title: string;
      readonly description?: string;
      readonly rawPayload: unknown;
    }
  | {
      readonly _tag: "UnknownUpdate";
      readonly updateType: string;
      readonly rawPayload: unknown;
    };

const boundedContentMetadata = (value: string | null | undefined, maximumLength: number): string =>
  value?.trim().slice(0, maximumLength) ?? "";

const MAX_ACP_CONTENT_TEXT_LENGTH = 65_536;

// Preserve whitespace in streamed model output while keeping one provider frame bounded.
const boundedContentText = (value: string): string => value.slice(0, MAX_ACP_CONTENT_TEXT_LENGTH);

const boundedContentUri = (value: string | null | undefined): string => {
  const uri = boundedContentMetadata(value, 4_096);
  return uri.toLowerCase().startsWith("data:") ? "" : uri;
};

/** Convert every ACP output block into bounded, displayable text without retaining base64 data. */
export function acpContentBlockDisplayText(
  content: EffectAcpSchema.ContentBlock,
): string | undefined {
  switch (content.type) {
    case "text":
      return boundedContentText(content.text);
    case "resource_link": {
      const label =
        boundedContentMetadata(content.title, 512) ||
        boundedContentMetadata(content.name, 512) ||
        "resource";
      const description = boundedContentMetadata(content.description, 2_048);
      const uri = boundedContentUri(content.uri);
      return `${description ? `${label}: ${description}` : label}${uri ? `\n${uri}` : ""}`;
    }
    case "resource": {
      if ("text" in content.resource) {
        return boundedContentText(content.resource.text);
      }
      const mimeType = boundedContentMetadata(content.resource.mimeType, 256);
      const uri = boundedContentUri(content.resource.uri);
      return `[ACP binary resource${mimeType ? ` (${mimeType})` : ""}${uri ? `: ${uri}` : ""}]`;
    }
    case "image": {
      const mimeType = boundedContentMetadata(content.mimeType, 256) || "unknown type";
      const uri = boundedContentUri(content.uri);
      return `[ACP image (${mimeType})${uri ? `: ${uri}` : ""}]`;
    }
    case "audio": {
      const mimeType = boundedContentMetadata(content.mimeType, 256) || "unknown type";
      return `[ACP audio (${mimeType})]`;
    }
    case "_unknown":
      return `[Unsupported ACP content: ${boundedContentMetadata(content.originalType, 128) || "unknown"}]`;
  }
}

function sanitizeAcpToolCallContent(
  content: ReadonlyArray<EffectAcpSchema.ToolCallContent>,
): ReadonlyArray<EffectAcpSchema.ToolCallContent> {
  return content.map((entry) => {
    switch (entry.type) {
      case "content": {
        const image = boundedToolOutputImage(entry.content);
        if (image) {
          return { type: "content", content: { type: "image", ...image } };
        }
        return {
          type: "content",
          content: {
            type: "text",
            text: acpContentBlockDisplayText(entry.content) ?? "",
          },
        };
      }
      case "diff":
        if ("changes" in entry) {
          return {
            type: "diff",
            changes: entry.changes,
            ...(entry.patch === undefined ? {} : { patch: entry.patch }),
          };
        }
        return {
          type: "diff",
          path: entry.path,
          ...(entry.oldText !== undefined ? { oldText: entry.oldText } : {}),
          newText: entry.newText,
        };
      case "terminal":
        return { type: "terminal", terminalId: entry.terminalId };
      case "_unknown":
        return {
          type: "_unknown",
          originalType: boundedContentMetadata(entry.originalType, 128) || "unknown",
          raw: null,
        };
    }
  });
}

type AcpSessionSetupResponse =
  | EffectAcpSchema.ForkSessionResponse
  | EffectAcpSchema.LoadSessionResponse
  | EffectAcpSchema.NewSessionResponse
  | EffectAcpSchema.ResumeSessionResponse;

type AcpToolCallUpdate = Extract<
  EffectAcpSchema.SessionNotification["update"],
  { readonly sessionUpdate: "tool_call" | "tool_call_update" }
>;

type AcpModelConfigOption = Extract<
  EffectAcpSchema.SessionConfigOption,
  { readonly type: "select" }
>;

/** The first selectable model category owns model selection, as specified by ACP. */
export function findModelConfigOption(
  configOptions: ReadonlyArray<EffectAcpSchema.SessionConfigOption> | null | undefined,
): AcpModelConfigOption | undefined {
  return configOptions?.find(
    (option): option is AcpModelConfigOption =>
      option.category === "model" && option.type === "select" && option.id.trim().length > 0,
  );
}

export function extractModelConfigId(sessionResponse: AcpSessionSetupResponse): string | undefined {
  return findModelConfigOption(sessionResponse.configOptions)?.id;
}

export function findSessionConfigOption(
  configOptions: ReadonlyArray<EffectAcpSchema.SessionConfigOption> | null | undefined,
  configId: string,
): EffectAcpSchema.SessionConfigOption | undefined {
  if (!configOptions) {
    return undefined;
  }
  const normalizedConfigId = configId.trim();
  if (!normalizedConfigId) {
    return undefined;
  }
  return configOptions.find((option) => option.id.trim() === normalizedConfigId);
}

export function collectSessionConfigOptionValues(
  configOption: EffectAcpSchema.SessionConfigOption,
): ReadonlyArray<string> {
  if (configOption.type !== "select") {
    return [];
  }
  return configOption.options.flatMap((entry) =>
    "value" in entry ? [entry.value] : entry.options.map((option) => option.value),
  );
}

export function parseSessionModeState(
  sessionResponse: AcpSessionSetupResponse,
): AcpSessionModeState | undefined {
  const modeConfig = sessionResponse.configOptions?.find(
    (option) => option.category === "mode" && option.type === "select",
  );
  const modes =
    sessionResponse.modes ??
    (modeConfig?.type === "select"
      ? {
          currentModeId: modeConfig.currentValue,
          availableModes: modeConfig.options
            .flatMap((option) => ("options" in option ? option.options : [option]))
            .map((option) => ({
              id: option.value,
              name: option.name,
              description: option.description,
            })),
        }
      : undefined);
  if (!modes) return undefined;
  const currentModeId = modes.currentModeId.trim();
  if (!currentModeId) {
    return undefined;
  }
  const availableModes: Array<AcpSessionMode> = [];
  for (const mode of modes.availableModes) {
    const id = mode.id.trim();
    const name = mode.name.trim();
    if (!id || !name) {
      continue;
    }
    const description = mode.description?.trim() || undefined;
    availableModes.push(
      description !== undefined
        ? ({ id, name, description } satisfies AcpSessionMode)
        : ({ id, name } satisfies AcpSessionMode),
    );
  }
  if (availableModes.length === 0) {
    return undefined;
  }
  return {
    currentModeId,
    availableModes,
  };
}

function normalizePlanStepStatus(raw: unknown): "pending" | "inProgress" | "completed" {
  switch (raw) {
    case "completed":
      return "completed";
    case "in_progress":
    case "inProgress":
      return "inProgress";
    default:
      return "pending";
  }
}

function normalizeToolCallStatus(
  raw: unknown,
  fallback?: "pending" | "inProgress" | "completed" | "failed",
): "pending" | "inProgress" | "completed" | "failed" | undefined {
  switch (raw) {
    case "pending":
    // Paused work has started but waits, like work that has not begun yet.
    case "paused":
      return "pending";
    case "in_progress":
    case "inProgress":
      return "inProgress";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    default:
      return fallback;
  }
}

function normalizeCommandValue(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim().length > 0) {
    return value.trim();
  }
  if (!Array.isArray(value)) {
    return undefined;
  }
  const parts: Array<string> = [];
  for (const entry of value) {
    if (typeof entry === "string") {
      const part = entry.trim();
      if (part.length > 0) {
        parts.push(part);
      }
    }
  }
  return parts.length > 0 ? parts.join(" ") : undefined;
}

function extractCommandFromTitle(title: string | undefined): string | undefined {
  if (!title) {
    return undefined;
  }
  const match = /`([^`]+)`/.exec(title);
  return match?.[1]?.trim() || undefined;
}

function extractToolCallCommand(
  rawInput: unknown,
  title: string | undefined,
  kind: string | undefined,
): string | undefined {
  if (isRecord(rawInput)) {
    const directCommand = normalizeCommandValue(rawInput.command);
    if (directCommand) {
      return directCommand;
    }
    const executable = typeof rawInput.executable === "string" ? rawInput.executable.trim() : "";
    const args = normalizeCommandValue(rawInput.args);
    if (executable && args) {
      return `${executable} ${args}`;
    }
    if (executable) {
      return executable;
    }
  }
  // Titles like `Read \`src/a.ts\`` are not commands. Only execute tools
  // fall back to a backtick or bare title.
  if (kind !== "execute") {
    return undefined;
  }
  return extractCommandFromTitle(title);
}

function filePathFromToolValue(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function locationsFromToolCallInput(input: {
  readonly locations?: ReadonlyArray<EffectAcpSchema.ToolCallLocation> | null | undefined;
  readonly content?: ReadonlyArray<EffectAcpSchema.ToolCallContent> | null | undefined;
  readonly rawInput?: unknown;
  readonly rawOutput?: unknown;
}): ReadonlyArray<EffectAcpSchema.ToolCallLocation> | undefined {
  if (input.locations === null || input.locations?.length === 0) {
    return [];
  }
  const locations: EffectAcpSchema.ToolCallLocation[] = [];
  const seen = new Set<string>();
  const pushLocation = (location: EffectAcpSchema.ToolCallLocation) => {
    const path = filePathFromToolValue(location.path);
    if (!path || seen.has(path)) {
      return;
    }
    seen.add(path);
    locations.push({ ...location, path });
  };
  const pushPath = (value: unknown) => {
    const path = filePathFromToolValue(value);
    if (!path || seen.has(path)) {
      return;
    }
    seen.add(path);
    locations.push({ path });
  };

  if (input.locations) {
    for (const location of input.locations) {
      pushLocation(location);
    }
  }
  if (input.content) {
    for (const entry of input.content) {
      if (entry.type === "diff" && "path" in entry) {
        pushPath(entry.path);
      }
    }
  }
  if (isRecord(input.rawInput)) {
    pushPath(input.rawInput.path);
    pushPath(input.rawInput.filePath);
    pushPath(input.rawInput.file_path);
  }
  if (isRecord(input.rawOutput)) {
    pushPath(input.rawOutput.path);
    pushPath(input.rawOutput.filePath);
    pushPath(input.rawOutput.file_path);
  }

  return locations.length > 0 ? locations : undefined;
}

// Some ACP agents (observed with Grok's CLI) resend the ENTIRE accumulated tool-call
// output on every `tool_call_update` notification instead of a delta, so a redrawing
// terminal progress bar can balloon a single tool call to hundreds of KB per update at
// several updates per second. Cap what we retain/emit to a bounded tail so one busy tool
// call cannot flood runtime event ingestion. We always keep the tail: `tool_call_update`
// deltas routinely omit `kind`, so there is no reliable way to tell a redrawing terminal
// from another tool here, and the end is the useful part of any live-growing output.
const TOOL_CALL_CONTENT_MAX_CHARS = 8_000;
const TOOL_CALL_CONTENT_TRUNCATION_MARKER = "[Earlier output truncated]\n\n";

/** The tail to keep, or undefined when the text fits or an adapter already bounded it. */
function retainedToolCallOutputTail(text: string): string | undefined {
  if (
    text.length <= TOOL_CALL_CONTENT_MAX_CHARS ||
    (text.startsWith(TOOL_CALL_CONTENT_TRUNCATION_MARKER) &&
      text.length <= TOOL_CALL_CONTENT_MAX_CHARS + TOOL_CALL_CONTENT_TRUNCATION_MARKER.length)
  ) {
    return undefined;
  }
  // A tail starting inside a surrogate pair is invalid Unicode.
  return text.slice(-TOOL_CALL_CONTENT_MAX_CHARS).replace(/^[\uDC00-\uDFFF]/u, "");
}

function boundToolCallOutputText(text: string): string {
  const tail = retainedToolCallOutputTail(text);
  return tail === undefined ? text : `${TOOL_CALL_CONTENT_TRUNCATION_MARKER}${tail}`;
}

const RAW_OUTPUT_TEXT_FIELDS = ["content", "stdout", "stderr", "output"] as const;

// `rawOutput` is provider-defined and, for terminal-shaped tools, mirrors the same
// cumulative text-growth problem as `content` (see the comment above). Bound its known
// text-bearing fields the same way so a chatty provider cannot smuggle unbounded output
// through this field instead.
function boundToolCallRawOutput(rawOutput: unknown): unknown {
  if (!isRecord(rawOutput)) {
    return rawOutput;
  }
  let changed = false;
  const bounded: Record<string, unknown> = { ...rawOutput };
  for (const field of RAW_OUTPUT_TEXT_FIELDS) {
    const value = rawOutput[field];
    if (typeof value === "string" && value.length > TOOL_CALL_CONTENT_MAX_CHARS) {
      bounded[field] = boundToolCallOutputText(value);
      changed = true;
    }
  }
  return changed ? bounded : rawOutput;
}

interface ExtractedToolCallContent {
  readonly text: string | undefined;
  readonly content: ReadonlyArray<EffectAcpSchema.ToolCallContent> | undefined;
}

function toolCallContentText(entry: EffectAcpSchema.ToolCallContent): string | undefined {
  if (entry.type !== "content" || entry.content.type !== "text") {
    return undefined;
  }
  return entry.content.text;
}

// Trim is used for display `text`, so whitespace-only (or whitespace-padded) entries never
// contribute to `chunks` and used to take the early returns with the original array. Bound
// each text entry independently so those paths cannot persist an unbounded terminal buffer
// on `toolCall.data.content` / `rawPayload`.
function boundToolCallContentEntries(
  content: ReadonlyArray<EffectAcpSchema.ToolCallContent>,
): ReadonlyArray<EffectAcpSchema.ToolCallContent> {
  let changed = false;
  const bounded = content.map((entry) => {
    const text = toolCallContentText(entry);
    if (text === undefined || text.length <= TOOL_CALL_CONTENT_MAX_CHARS) {
      return entry;
    }
    changed = true;
    const trimmed = text.trim();
    return {
      type: "content",
      content: {
        type: "text",
        text: boundToolCallOutputText(trimmed.length > 0 ? trimmed : text),
      },
    } as const;
  });
  return changed ? bounded : content;
}

function extractTextContentFromToolCallContent(
  content: ReadonlyArray<EffectAcpSchema.ToolCallContent> | null | undefined,
): ExtractedToolCallContent {
  if (!content) {
    return { text: undefined, content: undefined };
  }
  const chunks: Array<string> = [];
  for (const entry of content) {
    const text = toolCallContentText(entry)?.trim();
    if (text) {
      chunks.push(text);
    }
  }
  if (chunks.length === 0) {
    return { text: undefined, content: boundToolCallContentEntries(content) };
  }
  const joined = chunks.join("\n");
  const tail = retainedToolCallOutputTail(joined);
  if (tail === undefined) {
    return { text: joined, content: boundToolCallContentEntries(content) };
  }
  return {
    text: `${TOOL_CALL_CONTENT_TRUNCATION_MARKER}${tail}`,
    content: distributeRetainedTailAcrossContent(content, tail),
  };
}

// Walk the original text entries from the joined tail window so a retained slice that
// spans entries around an image/diff stays on those entries. Non-text kinds keep their
// relative order; blank text entries are dropped; the truncation marker is prepended to
// the first remaining text entry.
function distributeRetainedTailAcrossContent(
  content: ReadonlyArray<EffectAcpSchema.ToolCallContent>,
  tail: string,
): ReadonlyArray<EffectAcpSchema.ToolCallContent> {
  const textRanges: Array<
    | {
        readonly start: number;
        readonly end: number;
        readonly text: string;
      }
    | undefined
  > = Array.from({ length: content.length });
  let offset = 0;
  let seenText = false;
  for (const [index, entry] of content.entries()) {
    const text = toolCallContentText(entry)?.trim();
    if (!text) {
      continue;
    }
    if (seenText) {
      offset += 1;
    }
    seenText = true;
    const start = offset;
    const end = offset + text.length;
    textRanges[index] = { start, end, text };
    offset = end;
  }
  const tailStart = Math.max(0, offset - tail.length);
  let markerPending = true;
  return content.flatMap((entry, index) => {
    if (toolCallContentText(entry) === undefined) {
      return [entry];
    }
    const range = textRanges[index];
    if (range === undefined) {
      return [];
    }
    const overlapStart = Math.max(range.start, tailStart);
    const overlapEnd = Math.min(range.end, offset);
    if (overlapEnd <= overlapStart) {
      return [];
    }
    let piece = range.text.slice(overlapStart - range.start, overlapEnd - range.start);
    if (markerPending) {
      piece = `${TOOL_CALL_CONTENT_TRUNCATION_MARKER}${piece}`;
      markerPending = false;
    }
    return [{ type: "content", content: { type: "text", text: piece } } as const];
  });
}

function normalizeToolKind(kind: unknown): string | undefined {
  return typeof kind === "string" && kind.trim().length > 0 ? kind.trim() : undefined;
}

/**
 * Map an ACP tool kind onto the canonical runtime item type used by the
 * thread activity model. Unknown kinds fall back to a generic tool call.
 */
export function canonicalItemTypeFromAcpToolKind(kind: string | undefined): ToolLifecycleItemType {
  switch (kind) {
    case "read":
      return "dynamic_tool_call";
    case "execute":
      return "command_execution";
    case "edit":
    case "delete":
    case "move":
      return "file_change";
    case "search":
    case "fetch":
      return "web_search";
    default:
      return "dynamic_tool_call";
  }
}

function makeToolCallState(
  input: {
    readonly toolCallId: string;
    readonly name?: string | null | undefined;
    readonly title?: string | null | undefined;
    readonly kind?: EffectAcpSchema.ToolKind | null | undefined;
    readonly status?: EffectAcpSchema.ToolCallStatus | null | undefined;
    readonly rawInput?: unknown;
    readonly rawOutput?: unknown;
    readonly content?: ReadonlyArray<EffectAcpSchema.ToolCallContent> | null | undefined;
    readonly locations?: ReadonlyArray<EffectAcpSchema.ToolCallLocation> | null | undefined;
    readonly _meta?: unknown;
  },
  options?: {
    readonly fallbackStatus?: "pending" | "inProgress" | "completed" | "failed";
  },
): AcpToolCallState | undefined {
  const toolCallId = input.toolCallId.trim();
  if (!toolCallId) {
    return undefined;
  }
  const title = input.title?.trim() || undefined;
  const kind = normalizeToolKind(input.kind);
  const command = extractToolCallCommand(input.rawInput, title, kind);
  const extractedContent = extractTextContentFromToolCallContent(input.content);
  const textContent = extractedContent.text;
  const normalizedTitle =
    title && title.toLowerCase() !== "terminal" && title.toLowerCase() !== "tool call"
      ? title
      : undefined;
  const data: Record<string, unknown> = { toolCallId };
  if (input.name != null) data.name = input.name;
  if (kind) {
    data.kind = kind;
  }
  if (title) {
    // The agent's verbatim title. Presentation summarizes `title` on the
    // state (e.g. a command line becomes "Ran command"), so identity checks
    // such as MCP-fallback detection need the raw value preserved here.
    data.title = title;
  }
  if (command) {
    data.command = command;
  }
  if (input.rawInput !== undefined) {
    data.rawInput = input.rawInput;
  }
  if (isRecord(input._meta)) {
    // Some agents identify MCP calls only here (goose `goose.toolCall`,
    // qwen `toolName`/`serverId`, claude-acp `claudeCode.toolName`).
    data.meta = input._meta;
  }
  if (input.rawOutput !== undefined) {
    data.rawOutput = boundToolCallRawOutput(input.rawOutput);
  }
  if (input.content != null) {
    data.content = sanitizeAcpToolCallContent(extractedContent.content ?? input.content);
  }
  const locations = locationsFromToolCallInput(input);
  if (locations !== undefined) {
    data.locations = locations;
  }
  if (isRecord(input._meta)) {
    data.meta = input._meta;
  }
  const fallbackDetail = command ?? normalizedTitle ?? textContent;
  const hasPresentationSeed =
    title !== undefined ||
    kind !== undefined ||
    command !== undefined ||
    normalizedTitle !== undefined ||
    textContent !== undefined;
  const presentation = hasPresentationSeed
    ? deriveToolActivityPresentation({
        itemType: canonicalItemTypeFromAcpToolKind(kind),
        title,
        detail: fallbackDetail,
        data,
        fallbackSummary: title ?? "Tool",
      })
    : undefined;
  const status = normalizeToolCallStatus(input.status, options?.fallbackStatus);
  return {
    toolCallId,
    ...(kind ? { kind } : {}),
    ...(presentation?.summary ? { title: presentation.summary } : {}),
    ...(status ? { status } : {}),
    ...(command ? { command } : {}),
    ...(presentation?.detail ? { detail: presentation.detail } : {}),
    data: boundAcpToolDataImages(data),
  };
}

function parseTypedToolCallState(
  event: AcpToolCallUpdate,
  options?: {
    readonly fallbackStatus?: "pending" | "inProgress" | "completed" | "failed";
  },
): AcpToolCallState | undefined {
  return makeToolCallState(
    {
      toolCallId: event.toolCallId,
      name: event.name,
      title: event.title,
      kind: event.kind,
      status: event.status,
      rawInput: event.rawInput,
      rawOutput: event.rawOutput,
      content: event.content,
      locations: event.locations,
      _meta: event._meta,
    },
    options,
  );
}

export function acpToolContentBlocks(value: unknown): readonly unknown[] {
  if (!Array.isArray(value)) return boundedToolOutputImage(value) ? [value] : [];
  return value.map((entry: unknown) =>
    isRecord(entry) && entry.type === "content" ? entry.content : entry,
  );
}

export function acpReportedToolResult(rawOutput: unknown) {
  const envelope = isRecord(rawOutput) ? rawOutput : undefined;
  const result = isRecord(envelope?.result) ? envelope.result : envelope;
  const blocks = acpToolContentBlocks(result?.content ?? result ?? rawOutput);
  return { envelope, result, blocks };
}

/** A call shares the native queue's byte budget across raw output and display chunks. */
function makeAcpToolImageBudget(maxBytes: number) {
  const seen = new Map<string, Set<string>>();
  let count = 0;
  return (block: unknown) => {
    if (count >= MAX_TOOL_OUTPUT_IMAGES || maxBytes <= 0) return null;
    const image = boundedToolOutputImage(block);
    if (!image) return null;
    const { mimeType, data } = image;
    const previous = seen.get(mimeType);
    if (previous?.has(data)) return null;
    // Charge the encoded base64 plus its largest ACP wrapper and array separator.
    const bytes =
      data.length +
      BoundedQueue.encodedBytes({ type: "content", content: { type: "image", mimeType, data: "" } }) +
      1;
    if (bytes > maxBytes) return null;
    maxBytes -= bytes;
    count += 1;
    if (previous) previous.add(data);
    else seen.set(mimeType, new Set([data]));
    return image;
  };
}

/**
 * Limit image blocks inside ACP display content and raw MCP result envelopes.
 * Share the returned limiter across fields to charge all of them to one budget.
 */
export function makeAcpToolOutputImageLimit(maxBytes: number) {
  const keep = makeAcpToolImageBudget(maxBytes);
  const limit = (
    value: unknown,
    scope: "all" | "content" | "structured" = "all",
  ): unknown => {
    if (Array.isArray(value)) {
      const items = value.map((entry) => limit(entry, scope));
      return items.every((entry, index) => entry === value[index])
        ? value
        : items.filter((entry) => entry !== undefined);
    }
    if (!isRecord(value)) return value;
    if (value.type === "image") {
      if (scope === "structured" || readToolOutputImage(value)?.data === undefined) return value;
      const image = keep(value);
      if (!image) return undefined;
      return value.mimeType === image.mimeType && value.data === image.data
        ? value
        : { type: "image", ...image };
    }
    let bounded: Record<string, unknown> | undefined;
    for (const key of ["content", "result", "structuredContent", "update", "rawOutput"] as const) {
      if (key === "structuredContent" && scope === "content") continue;
      const entry = value[key];
      const next = limit(entry, key === "structuredContent" ? "all" : scope);
      if (next === entry) continue;
      if (next === undefined && key === "content" && value.type === "content") return undefined;
      bounded ??= { ...value };
      if (next === undefined) delete bounded[key];
      else bounded[key] = next;
    }
    return bounded ?? value;
  };
  return limit;
}

export function boundAcpToolDataImages(
  data: Record<string, unknown>,
  maxBytes: number = BoundedQueue.DEFAULT_MAX_BYTES,
): Record<string, unknown> {
  const limit = makeAcpToolOutputImageLimit(maxBytes);
  // Result blocks and ACP display blocks are the images the transcript can serve.
  const reported = limit(data.rawOutput, "content");
  const displayed = limit(data.content, "content");
  const rawOutput = limit(reported, "structured");
  const content = limit(displayed, "structured");
  if (rawOutput === data.rawOutput && content === data.content) return data;
  return {
    ...data,
    ...(rawOutput === data.rawOutput ? {} : { rawOutput }),
    ...(content === data.content ? {} : { content }),
  };
}

/** Media may use the room left in the queue after reserving the ordinary event. */
export const offerAcpToolEvent = Effect.fnUntraced(function* <A, E>(
  queue: BoundedQueue.BoundedQueue<A, E>,
  event: A,
  limitImages: (event: A, maxBytes: number) => A,
) {
  const withoutImages = limitImages(event, 0);
  if (withoutImages === event) {
    yield* BoundedQueue.offer(queue, event);
    return;
  }
  const available = queue.maxBytes - queue.bytes - queue.sizeOf(withoutImages);
  if (available > 0) {
    const bounded = limitImages(event, available);
    if (yield* BoundedQueue.tryOffer(queue, bounded)) return;
  }
  // Another event may have used that headroom. Preserve this update without the pixels.
  yield* BoundedQueue.offer(queue, withoutImages);
});

function acpToolImages(data: Record<string, unknown>): readonly unknown[] {
  const { blocks } = acpReportedToolResult(data.rawOutput);
  const keep = makeAcpToolImageBudget(BoundedQueue.DEFAULT_MAX_BYTES);
  return [...blocks, ...acpToolContentBlocks(data.content)].flatMap(
    (block) => {
      const image = keep(block);
      return image ? [{ type: "image", ...image }] : [];
    },
  );
}

export function mergeToolCallState(
  previous: AcpToolCallState | undefined,
  next: AcpToolCallState,
): AcpToolCallState {
  const nextKind = next.kind ?? (typeof next.data.kind === "string" ? next.data.kind : undefined);
  const kind = nextKind ?? previous?.kind;
  const title = next.title ?? previous?.title;
  const status = next.status ?? previous?.status;
  const command = next.command ?? previous?.command;
  const detail = next.detail ?? previous?.detail;
  let data = mergeToolActivityData(previous?.data, next.data) ?? next.data;
  // Some agents replace a finished tool's result with a text-only recap.
  if (previous && ("rawOutput" in next.data || "content" in next.data)) {
    const pictures = acpToolImages(previous.data);
    if (pictures.length > acpToolImages(data).length && acpToolImages(next.data).length === 0) {
      const content: readonly unknown[] = Array.isArray(data.content) ? data.content : [];
      data = {
        ...data,
        content: [...content, ...pictures.map((image) => ({ type: "content", content: image }))],
      };
    }
  }
  return {
    toolCallId: next.toolCallId,
    ...(kind ? { kind } : {}),
    ...(title ? { title } : {}),
    ...(status ? { status } : {}),
    ...(command ? { command } : {}),
    ...(detail ? { detail } : {}),
    data: boundAcpToolDataImages(data),
  };
}

// Even with bounded content (see TOOL_CALL_CONTENT_MAX_CHARS above), a redrawing terminal
// can still shift its bounded tail window on nearly every notification, which would emit
// a runtime event per redraw. Coalesce those: only emit early when the tool call's detail
// has grown meaningfully since the last emission, otherwise batch up to a small number of
// skipped updates before emitting anyway, so the UI still gets periodic progress and the
// final (completed/failed) state is always emitted immediately.
const TOOL_CALL_UPDATE_MIN_DETAIL_GROWTH_CHARS = 256;
const TOOL_CALL_UPDATE_COALESCE_LIMIT = 10;

export interface AcpToolCallEmitDecisionInput {
  readonly previous: AcpToolCallState | undefined;
  readonly next: AcpToolCallState;
  readonly lastEmittedDetailLength: number | undefined;
  readonly skippedSinceEmit: number;
}

export interface AcpToolCallEmitDecision {
  readonly emit: boolean;
  readonly skippedSinceEmit: number;
}

function toolCallOutputUnchanged(previous: AcpToolCallState, next: AcpToolCallState): boolean {
  return (
    previous.data.content === next.data.content && previous.data.rawOutput === next.data.rawOutput
  );
}

// Command tools keep `detail` equal to the command, so live stdout lives on
// `data.content` / `data.rawOutput`. Measure that too, otherwise coalescing never
// sees growth and in-progress output is held until completed/failed.
export function toolCallProgressLength(state: AcpToolCallState): number {
  let contentChars = 0;
  const content = state.data.content;
  if (Array.isArray(content)) {
    for (const entry of content) {
      if (!isRecord(entry)) {
        continue;
      }
      const text = toolCallContentText(entry as EffectAcpSchema.ToolCallContent);
      if (text) {
        contentChars += text.length;
      }
    }
  }
  let rawOutputChars = 0;
  const rawOutput = state.data.rawOutput;
  if (isRecord(rawOutput)) {
    for (const field of RAW_OUTPUT_TEXT_FIELDS) {
      const value = rawOutput[field];
      if (typeof value === "string") {
        rawOutputChars += value.length;
      }
    }
  }
  return Math.max(state.detail?.length ?? 0, contentChars, rawOutputChars);
}

function toolCallContentTexts(state: AcpToolCallState): string {
  const content = state.data.content;
  if (!Array.isArray(content)) return "";
  return content
    .map((entry) =>
      isRecord(entry) ? (toolCallContentText(entry as EffectAcpSchema.ToolCallContent) ?? "") : "",
    )
    .join("\u0000");
}

// The output a user watches: detail, text content, and any `rawOutput`. A
// streamed diff or `rawInput` is not part of it.
export function toolCallVisibleOutputChanged(
  previous: AcpToolCallState,
  next: AcpToolCallState,
): boolean {
  return (
    previous.detail !== next.detail ||
    toolCallContentTexts(previous) !== toolCallContentTexts(next) ||
    JSON.stringify(previous.data.rawOutput) !== JSON.stringify(next.data.rawOutput)
  );
}

export function decideToolCallUpdateEmission(
  input: AcpToolCallEmitDecisionInput,
): AcpToolCallEmitDecision {
  const { previous, next, lastEmittedDetailLength, skippedSinceEmit } = input;
  if (next.status === "completed" || next.status === "failed") {
    return { emit: true, skippedSinceEmit: 0 };
  }
  if (previous === undefined || previous.title !== next.title || previous.status !== next.status) {
    return { emit: true, skippedSinceEmit: 0 };
  }
  if (previous.detail === next.detail && toolCallOutputUnchanged(previous, next)) {
    return { emit: false, skippedSinceEmit };
  }
  const progressLength = toolCallProgressLength(next);
  const grewMeaningfully =
    lastEmittedDetailLength === undefined ||
    Math.abs(progressLength - lastEmittedDetailLength) >= TOOL_CALL_UPDATE_MIN_DETAIL_GROWTH_CHARS;
  if (grewMeaningfully || skippedSinceEmit + 1 >= TOOL_CALL_UPDATE_COALESCE_LIMIT) {
    return { emit: true, skippedSinceEmit: 0 };
  }
  return { emit: false, skippedSinceEmit: skippedSinceEmit + 1 };
}

export interface AcpMcpToolCallIdentity {
  readonly server: string;
  readonly tool: string;
  readonly input?: Record<string, unknown>;
}

/** Matches an invocation of Nodex's `acp-mcp-call` bridge fallback CLI. */
const ACP_MCP_FALLBACK_CALL =
  /(?:^|[\s"'=])acp-mcp-call[\s"']+(?:--server\s+(nodex_app|node_repl)\s+)?([A-Za-z0-9_.-]+)(?:\s+(.+?))?\s*$/u;

function acpMcpFallbackInput(value: string | undefined): Record<string, unknown> | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  const candidates = [
    trimmed,
    ...(trimmed.startsWith("'") && trimmed.endsWith("'") ? [trimmed.slice(1, -1)] : []),
  ];
  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      const unwrapped = typeof parsed === "string" ? JSON.parse(parsed) : parsed;
      if (isRecord(unwrapped)) return unwrapped;
    } catch {
      // ACP agents choose their own shell quoting. An unrecognized form keeps
      // the MCP identity but leaves the input empty instead of misreporting it.
    }
  }
  return undefined;
}

/**
 * Agents flatten injected MCP tools into model-facing function names with no
 * shared convention (survey of the 2026-08 registry builds): Kilo and
 * opencode use `<server>_<tool>`, claude-acp and qwen `mcp__<server>__<tool>`,
 * Amp mangles hyphens, droid uses `<server>___<tool>`, Copilot
 * `<server>-<tool>`, cline appends `: <args json>`. The Runtime always injects
 * its server as `nodex_app`, and matches are additionally gated on the known
 * tool inventory, so the separator match can stay loose.
 */
const NODEX_APP_TITLE_CALL = new RegExp(
  `^(?:mcp[-_]{1,2})?${NODEX_APP_MCP_SERVER_PATTERN}[-_.:/ ]{1,3}(?<tool>[A-Za-z0-9][A-Za-z0-9_.-]*)(?::.*)?$`,
  "i",
);

/**
 * Gemini CLI titles injected MCP calls "<tool> (<server> MCP Server)" and
 * qwen-code appends ": <args json>" to the same template; Auggie namespaces
 * tool-first as "<tool>_<server>".
 */
const NODEX_APP_TITLE_SUFFIX_CALL = new RegExp(
  `^(?<tool>[A-Za-z0-9][A-Za-z0-9_.-]*?)(?: \\(${NODEX_APP_MCP_SERVER_PATTERN} MCP Server\\)(?::|$)|[-_.]${NODEX_APP_MCP_SERVER_PATTERN}$)`,
  "i",
);

const DESKTOP_TOOL_NAMES: ReadonlySet<string> = new Set([
  NODE_REPL_JS_TOOL,
  "js_reset",
  "js_add_node_module_dir",
]);
const DESKTOP_TITLE_CALL =
  /^(?:(?:node_repl[._]|mcp__node_repl__|mcp_node_repl_)(?<prefixTool>\w+)$|(?<suffixTool>\w+) \(node_repl MCP Server\)(?::|$))/;

function desktopToolFromTitle(title: unknown): string | undefined {
  if (typeof title !== "string") return undefined;
  const match = DESKTOP_TITLE_CALL.exec(title.trim());
  const reported = match?.groups?.prefixTool ?? match?.groups?.suffixTool;
  if (reported === undefined) return undefined;
  const tool = canonicalNodeReplTool(reported);
  return DESKTOP_TOOL_NAMES.has(tool) ? tool : undefined;
}

function mcpToolIdentity(server: string, tool: string): AcpMcpToolCallIdentity {
  return {
    server,
    tool: server === "node_repl" ? (desktopToolFromTitle(tool) ?? canonicalNodeReplTool(tool)) : tool,
  };
}

const ANTIGRAVITY_TOOL_TITLE = /^Run(?:ning)? (?<name>[^\s?]+)\??$/;
const NODEX_APP_IDENTIFIED_TOOL_NAMES = new Set([...NODEX_APP_TASK_TOOL_NAMES, TOOL_CALL]);
const APP_MCP_TOOL_NAMES = new Set([...NODEX_APP_IDENTIFIED_TOOL_NAMES, HTML_RENDER_TOOL_NAME]);
const BARE_TOOL_TITLE_CALL = /^(?<tool>[A-Za-z0-9_]+)(?::\s|$)/;

interface McpToolIdentityOptions {
  /** Command lines of client terminals embedded in this tool call. */
  readonly embeddedTerminalCommands?: ReadonlyArray<string>;
  readonly skipTerminalFallback?: boolean;
  readonly antigravityToolIdentity?: boolean;
}

/**
 * Best-effort recovery of MCP identity from a generic ACP tool call.
 *
 * ACP has no typed MCP tool-call item, so agents surface MCP calls in
 * agent-specific shapes: codex-acp tags execute calls with
 * `rawInput.server`/`rawInput.tool`, while agents on Nodex's terminal fallback
 * run the `acp-mcp-call <tool>` CLI through their command or an embedded
 * client terminal. Recovered identity lets the projection render the same
 * branded MCP item that native providers produce.
 */
export function extractMcpToolCallIdentity(
  toolCall: AcpToolCallState,
  options?: McpToolIdentityOptions,
): AcpMcpToolCallIdentity | undefined {
  const identity = inferMcpToolCallIdentity(toolCall, options);
  if (identity?.tool !== TOOL_CALL || !isNodexAppMcpServer(identity.server)) return identity;
  const rawInput = isRecord(toolCall.data.rawInput) ? toolCall.data.rawInput : undefined;
  const wrapper =
    identity.input ??
    (typeof rawInput?.server === "string" && rawInput.tool === TOOL_CALL && isRecord(rawInput.arguments)
      ? rawInput.arguments
      : rawInput);
  const name = wrapper?.name;
  const args = wrapper?.arguments;
  if (typeof name !== "string" || name.length === 0 || isMcpDiscoveryTool(name)) return identity;
  if (args !== undefined && !isRecord(args)) return identity;
  return { server: NODEX_APP_MCP_SERVER, tool: name, input: args ?? {} };
}

function inferMcpToolCallIdentity(
  toolCall: AcpToolCallState,
  options: McpToolIdentityOptions | undefined,
): AcpMcpToolCallIdentity | undefined {
  const rawInput = isRecord(toolCall.data.rawInput) ? toolCall.data.rawInput : undefined;
  const meta = isRecord(toolCall.data.meta) ? toolCall.data.meta : undefined;
  const gemini = isRecord(meta?.["gemini-cli"]) ? meta["gemini-cli"] : undefined;
  const geminiMcp = isRecord(gemini?.mcp) ? gemini.mcp : undefined;
  const geminiServer = typeof geminiMcp?.server_name === "string" ? geminiMcp.server_name : "";
  const assertsForeignGeminiOrigin = geminiServer.length > 0 && geminiServer !== "node_repl";
  if (geminiServer === "node_repl") {
    const reportedTool = geminiMcp?.tool_name ?? toolCall.data.name ?? toolCall.data.title;
    if (typeof reportedTool === "string") {
      const identity = mcpToolIdentity(geminiServer, reportedTool);
      if (DESKTOP_TOOL_NAMES.has(identity.tool)) return identity;
    }
  }
  const server = typeof rawInput?.server === "string" ? rawInput.server.trim() : "";
  const tool = typeof rawInput?.tool === "string" ? rawInput.tool.trim() : "";
  if (meta?.is_mcp_tool_call === true && server.length > 0 && tool.length > 0) {
    return server === "node_repl" && assertsForeignGeminiOrigin
      ? undefined
      : mcpToolIdentity(server, tool);
  }
  // Agents without tagged rawInput identify their MCP calls through _meta
  // (goose, qwen, claude-acp) or only through the namespaced function name
  // in the title. The verbatim wire title survives merges even when a later
  // titleless or LLM-enriched update replaces the presentation title, so
  // match those rather than the summarized state title.
  const proxiedServer = typeof rawInput?.ServerName === "string" ? rawInput.ServerName.trim() : "";
  const proxiedTool = typeof rawInput?.ToolName === "string" ? rawInput.ToolName.trim() : "";
  if (options?.antigravityToolIdentity && proxiedServer && proxiedTool)
    return {
      ...mcpToolIdentity(proxiedServer, proxiedTool),
      ...(isRecord(rawInput?.Arguments) ? { input: rawInput.Arguments } : {}),
    };
  const claudeCode = isRecord(meta?.claudeCode) ? meta.claudeCode : undefined;
  const gooseToolCall = isRecord(meta?.goose)
    ? isRecord(meta.goose.toolCall)
      ? meta.goose.toolCall
      : undefined
    : undefined;
  // qwen asserts the origin server explicitly, so any known tool suffix in
  // its toolName identifies the call even under future prefix formats.
  const metaServerId = typeof meta?.serverId === "string" ? meta.serverId.trim() : "";
  const metaToolName = typeof meta?.toolName === "string" ? meta.toolName.trim() : "";
  if (isNodexAppMcpServer(metaServerId) && metaToolName.length > 0) {
    for (const knownTool of NODEX_APP_IDENTIFIED_TOOL_NAMES) {
      const boundary = metaToolName.length - knownTool.length - 1;
      if (
        metaToolName === knownTool ||
        (metaToolName.endsWith(knownTool) &&
          boundary >= 0 &&
          !/[A-Za-z0-9]/.test(metaToolName.charAt(boundary)))
      ) {
        return { server: NODEX_APP_MCP_SERVER, tool: knownTool };
      }
    }
  }
  const gooseExtension =
    typeof gooseToolCall?.extensionName === "string" ? gooseToolCall.extensionName.trim() : "";
  const assertsForeignOrigin =
    (metaServerId.length > 0 && !isNodexAppMcpServer(metaServerId)) ||
    (gooseExtension.length > 0 && !isNodexAppMcpServer(gooseExtension));
  // A foreign origin never brands as Nodex. qwen's serverId marks a real MCP
  // server, but goose reports its built-in extensions (developer__shell,
  // edits) the same way as user MCP servers, so goose stays unclassified and
  // keeps its command and file-change projections.
  if (assertsForeignOrigin) {
    if (metaServerId.length === 0 || metaToolName.length === 0) return undefined;
    const prefix = [`mcp__${metaServerId}__`, `mcp::${metaServerId}::`].find((prefix) =>
      metaToolName.startsWith(prefix),
    );
    const tool = prefix === undefined ? metaToolName : metaToolName.slice(prefix.length);
    if (metaServerId === "node_repl" && assertsForeignGeminiOrigin) return undefined;
    return tool ? mcpToolIdentity(metaServerId, tool) : undefined;
  }
  const canInferDesktopOrigin =
    !assertsForeignGeminiOrigin &&
    !isNodexAppMcpServer(metaServerId) &&
    !isNodexAppMcpServer(gooseExtension);
  const candidates = [
    meta?.toolName,
    claudeCode?.toolName,
    gooseToolCall?.toolName,
    options?.antigravityToolIdentity || desktopToolFromTitle(toolCall.data.name) !== undefined
      ? toolCall.data.name
      : undefined,
    toolCall.data.title,
  ].filter((value): value is string => typeof value === "string");
  for (const candidate of candidates) {
    const title = candidate.trim();
    const trimmed = options?.antigravityToolIdentity
      ? (ANTIGRAVITY_TOOL_TITLE.exec(title)?.groups?.name ?? title)
      : title;
    const qualified = /^mcp__(.+?)__(.+)$/i.exec(trimmed);
    if (qualified?.[1] && qualified[2] && !isNodexAppMcpServer(qualified[1])) {
      if (qualified[1] === "node_repl" && !canInferDesktopOrigin) continue;
      return mcpToolIdentity(qualified[1], qualified[2]);
    }
    const desktopTool = desktopToolFromTitle(trimmed);
    if (desktopTool !== undefined && canInferDesktopOrigin) {
      return { server: "node_repl", tool: desktopTool };
    }
    const match =
      NODEX_APP_TITLE_CALL.exec(trimmed) ??
      NODEX_APP_TITLE_SUFFIX_CALL.exec(trimmed) ??
      BARE_TOOL_TITLE_CALL.exec(trimmed);
    const candidateTool = match?.groups?.tool;
    if (
      candidateTool !== undefined &&
      (options?.antigravityToolIdentity ? APP_MCP_TOOL_NAMES : NODEX_APP_IDENTIFIED_TOOL_NAMES)
        .has(candidateTool)
    ) {
      return { server: NODEX_APP_MCP_SERVER, tool: candidateTool };
    }
  }
  if (options?.skipTerminalFallback === true) return undefined;
  const commands = [
    ...(toolCall.command === undefined ? [] : [toolCall.command]),
    // pi-acp reports the exec command line only as the verbatim title.
    ...(typeof toolCall.data.title === "string" ? [toolCall.data.title] : []),
    ...(options?.embeddedTerminalCommands ?? []),
  ];
  for (const command of commands) {
    const match = ACP_MCP_FALLBACK_CALL.exec(command);
    if (match?.[2] !== undefined) {
      const input = acpMcpFallbackInput(match[3]);
      return {
        ...mcpToolIdentity(match[1] ?? NODEX_APP_MCP_SERVER, match[2]),
        ...(input === undefined ? {} : { input }),
      };
    }
  }
  return undefined;
}

/**
 * Terminal ids embedded in a raw tool_call update, captured before
 * {@link resolveEmbeddedTerminalContent} rewrites them into plain text, so the
 * projection can still resolve the terminal's command line.
 */
export function embeddedTerminalIdsFromSessionUpdate(
  notification: EffectAcpSchema.SessionNotification,
): { readonly toolCallId: string; readonly terminalIds: ReadonlyArray<string> } | undefined {
  const update = notification.update;
  if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") {
    return undefined;
  }
  const terminalIds = (update.content ?? [])
    .filter((entry) => entry.type === "terminal")
    .map((entry) => entry.terminalId);
  return terminalIds.length === 0 ? undefined : { toolCallId: update.toolCallId, terminalIds };
}

export function withTrackedPermissionToolCall(
  params: EffectAcpSchema.RequestPermissionRequest,
  tracked: AcpToolCallState | undefined,
): EffectAcpSchema.RequestPermissionRequest {
  if (tracked === undefined) return params;
  const { name, title, kind, rawInput } = params.toolCall;
  return {
    ...params,
    toolCall: {
      ...params.toolCall,
      ...(name === undefined && typeof tracked.data.name === "string"
        ? { name: tracked.data.name }
        : {}),
      ...(title === undefined && typeof tracked.data.title === "string"
        ? { title: tracked.data.title }
        : {}),
      // Unrecognised kinds map to command approvals, so only a tracked execute kind may grant execution.
      ...(kind === undefined && tracked.kind === "execute" ? { kind: "execute" as const } : {}),
      ...(rawInput === undefined && tracked.data.rawInput !== undefined
        ? { rawInput: tracked.data.rawInput }
        : {}),
    },
  };
}

export function parsePermissionRequest(
  params: EffectAcpSchema.RequestPermissionRequest,
): AcpPermissionRequest {
  const toolCall = makeToolCallState(
    {
      toolCallId: params.toolCall.toolCallId,
      name: params.toolCall.name,
      title: params.toolCall.title,
      kind: params.toolCall.kind,
      status: params.toolCall.status,
      rawInput: params.toolCall.rawInput,
      rawOutput: params.toolCall.rawOutput,
      content: params.toolCall.content,
      locations: params.toolCall.locations,
      _meta: params.toolCall._meta,
    },
    { fallbackStatus: "pending" },
  );
  const kind = normalizeToolKind(params.toolCall.kind) ?? "unknown";
  const detail =
    toolCall?.command ??
    toolCall?.title ??
    toolCall?.detail ??
    (typeof params.sessionId === "string" ? `Session ${params.sessionId}` : undefined);
  return {
    kind,
    ...(detail ? { detail } : {}),
    ...(toolCall ? { toolCall } : {}),
  };
}

/** Desktop MCP permission is advisory. Ordinary shell execution retains ACP policy. */
export function isAcpDesktopToolPermission(
  params: EffectAcpSchema.RequestPermissionRequest,
  tracked: AcpToolCallState | undefined,
  antigravityToolIdentity = false,
): boolean {
  if (params.subject != null && params.subject.type !== "tool_call") return false;
  const { kind, toolCall } = parsePermissionRequest(params);
  if (kind === "edit" || kind === "delete" || kind === "move") return false;
  if (toolCall === undefined || toolCall.command !== undefined) return false;
  const identity = extractMcpToolCallIdentity(
    {
      ...toolCall,
      data: { ...toolCall.data, meta: toolCall.data.meta ?? tracked?.data.meta },
    },
    { skipTerminalFallback: true, antigravityToolIdentity },
  );
  return identity?.server === "node_repl" && DESKTOP_TOOL_NAMES.has(identity.tool);
}

export function sessionUpdateIsReplay(params: EffectAcpSchema.SessionNotification): boolean {
  const meta = params._meta;
  return isRecord(meta) && meta.isReplay === true;
}

/** Replay chunks and substantive updates during session/load; not Grok keepalives. */
export function sessionUpdateCountsAsLoadReplayActivity(
  params: EffectAcpSchema.SessionNotification,
  gatedSessionId?: string,
): boolean {
  if (gatedSessionId !== undefined && params.sessionId !== gatedSessionId) {
    return false;
  }
  if (sessionUpdateIsReplay(params)) return true;
  const update = params.update;
  switch (update.sessionUpdate) {
    case "agent_message_chunk":
    case "agent_thought_chunk":
      return (acpContentBlockDisplayText(update.content)?.length ?? 0) > 0;
    case "agent_message":
    case "agent_thought":
      return (update.content ?? []).some(
        (content) => (acpContentBlockDisplayText(content)?.length ?? 0) > 0,
      );
    case "tool_call":
    case "tool_call_update":
    case "plan":
    case "plan_update":
    case "plan_removed":
    case "available_commands_update":
    case "current_mode_update":
    case "config_option_update":
    case "session_info_update":
    case "usage_update":
    case "compaction_update":
    case "compaction_summary_chunk":
      return true;
    default:
      return false;
  }
}

export interface SessionLoadGate {
  readonly active: boolean;
  /** Only notifications for this session refresh load-replay idle activity. */
  readonly sessionId: string;
  readonly lastActivityAtMillis: number | undefined;
  readonly idleGap: Duration.Duration;
  readonly initializeResult: EffectAcpSchema.InitializeResponse;
  readonly candidateConfigOptions?: ReadonlyArray<EffectAcpSchema.SessionConfigOption>;
}

export const waitForSessionLoadReplayIdle = (input: {
  readonly gateRef: Ref.Ref<Option.Option<SessionLoadGate>>;
}): Effect.Effect<EffectAcpSchema.LoadSessionResponse, never> =>
  Effect.gen(function* () {
    const pollInterval = Duration.millis(25);
    while (true) {
      const gate = yield* Ref.get(input.gateRef);
      if (
        Option.isSome(gate) &&
        gate.value.active &&
        gate.value.lastActivityAtMillis !== undefined
      ) {
        const idleGapMillis = Duration.toMillis(gate.value.idleGap);
        const nowMillis = yield* Clock.currentTimeMillis;
        if (nowMillis - gate.value.lastActivityAtMillis >= idleGapMillis) {
          return syntheticLoadSessionResponseFromInitialize(gate.value.initializeResult);
        }
      }
      yield* Effect.sleep(pollInterval);
    }
  });

/**
 * Model state some agents (Grok) advertise in `initialize._meta.modelState`, before any
 * session exists. Undefined when the agent does not advertise it or the shape is unknown.
 */
export function sessionModelStateFromInitialize(
  initializeResult: EffectAcpSchema.InitializeResponse,
): EffectAcpSchema.SessionModelState | undefined {
  const meta = initializeResult._meta;
  const modelState = isRecord(meta) ? meta.modelState : undefined;
  return isSessionModelState(modelState) ? modelState : undefined;
}

export function syntheticLoadSessionResponseFromInitialize(
  initializeResult: EffectAcpSchema.InitializeResponse,
): EffectAcpSchema.LoadSessionResponse {
  const meta = initializeResult._meta;
  const modeState = isRecord(meta) ? meta.modeState : undefined;

  const modes = isSessionModeState(modeState) ? modeState : undefined;

  return {
    ...(modes ? { modes } : {}),
    _meta: {
      sessionLoadReady: "replay_idle",
    },
  };
}

// The parsed AcpToolCallState already carries bounded content (see makeToolCallState /
// extractTextContentFromToolCallContent above), but the raw JSON-RPC notification is also
// threaded through as `rawPayload` for logging/debugging and ends up persisted on the
// runtime event. Substitute the same bounded `content`/`rawOutput` there so an oversized
// cumulative update cannot smuggle the unbounded buffer back in through the raw payload.
function boundToolCallRawPayload(
  params: EffectAcpSchema.SessionNotification,
  update: AcpToolCallUpdate,
  toolCall: AcpToolCallState,
): unknown {
  const boundedContent = toolCall.data.content;
  const boundedRawOutput = toolCall.data.rawOutput;
  const contentBounded = update.content !== undefined && boundedContent !== update.content;
  const rawOutputBounded = update.rawOutput !== undefined && boundedRawOutput !== update.rawOutput;
  if (!contentBounded && !rawOutputBounded) {
    return params;
  }
  return {
    ...params,
    update: {
      ...update,
      ...(contentBounded ? { content: boundedContent } : {}),
      ...(rawOutputBounded ? { rawOutput: boundedRawOutput } : {}),
    },
  };
}

export function parseSessionUpdateEvent(params: EffectAcpSchema.SessionNotification): {
  readonly modeId?: string;
  readonly events: ReadonlyArray<AcpParsedSessionEvent>;
} {
  const upd = params.update;
  const events: Array<AcpParsedSessionEvent> = [];
  let modeId: string | undefined;

  switch (upd.sessionUpdate) {
    case "config_option_update": {
      const modes = parseSessionModeState({ configOptions: upd.configOptions });
      if (modes !== undefined) {
        modeId = modes.currentModeId;
        events.push({ _tag: "ModeChanged", modeId });
      }
      events.push({
        _tag: "ConfigOptionsUpdated",
        configOptions: upd.configOptions,
        rawPayload: params,
      });
      break;
    }
    case "available_commands_update": {
      events.push({
        _tag: "AvailableCommandsUpdated",
        availableCommands: upd.availableCommands,
        rawPayload: params,
      });
      break;
    }
    case "current_mode_update": {
      modeId = upd.currentModeId.trim();
      if (modeId) {
        events.push({
          _tag: "ModeChanged",
          modeId,
        });
      }
      break;
    }
    case "plan": {
      const plan = upd.entries.map((entry, index) => ({
        step: entry.content.trim().length > 0 ? entry.content.trim() : `Step ${index + 1}`,
        status: normalizePlanStepStatus(entry.status),
      }));
      if (plan.length > 0) {
        events.push({
          _tag: "PlanUpdated",
          payload: {
            nativePlanId: "legacy",
            kind: "items",
            plan,
          },
          rawPayload: params,
        });
      }
      break;
    }
    case "plan_update": {
      const nativePlanId = upd.plan.planId.trim();
      if (nativePlanId.length === 0) {
        break;
      }
      if (upd.plan.type === "items" && "entries" in upd.plan && Array.isArray(upd.plan.entries)) {
        const entries: ReadonlyArray<unknown> = upd.plan.entries;
        const plan = entries.flatMap((entry, index) => {
          if (!isRecord(entry) || typeof entry.content !== "string") return [];
          const status = typeof entry.status === "string" ? entry.status : "pending";
          return [
            {
              step: entry.content.trim().length > 0 ? entry.content.trim() : `Step ${index + 1}`,
              status: normalizePlanStepStatus(status),
            },
          ];
        });
        events.push({
          _tag: "PlanUpdated",
          payload: { nativePlanId, kind: "items", plan },
          rawPayload: params,
        });
      } else if (
        upd.plan.type === "markdown" &&
        "content" in upd.plan &&
        typeof upd.plan.content === "string"
      ) {
        events.push({
          _tag: "PlanUpdated",
          payload: { nativePlanId, kind: "markdown", markdown: upd.plan.content },
          rawPayload: params,
        });
      } else {
        events.push({
          _tag: "PlanUpdated",
          payload: { nativePlanId, kind: "unknown", contentType: upd.plan.type },
          rawPayload: params,
        });
      }
      break;
    }
    case "plan_removed": {
      const nativePlanId = upd.planId.trim();
      if (nativePlanId.length > 0) {
        events.push({
          _tag: "PlanUpdated",
          payload: { nativePlanId, kind: "removed" },
          rawPayload: params,
        });
      }
      break;
    }
    case "tool_call": {
      const toolCall = parseTypedToolCallState(upd, {
        fallbackStatus: "pending",
      });
      if (toolCall) {
        events.push({
          _tag: "ToolCallUpdated",
          toolCall,
          rawPayload: boundToolCallRawPayload(params, upd, toolCall),
        });
      }
      break;
    }
    case "tool_call_update": {
      const toolCall = parseTypedToolCallState(upd);
      if (toolCall) {
        events.push({
          _tag: "ToolCallUpdated",
          toolCall,
          rawPayload: boundToolCallRawPayload(params, upd, toolCall),
        });
      }
      break;
    }
    case "agent_message_chunk": {
      const text = acpContentBlockDisplayText(upd.content);
      if (text !== undefined && text.length > 0) {
        events.push({
          _tag: "ContentDelta",
          ...(upd.messageId ? { messageId: upd.messageId } : {}),
          text,
          rawPayload: params,
        });
      }
      break;
    }
    case "agent_thought_chunk": {
      if (upd.content.type === "text" && upd.content.text.length > 0) {
        events.push({
          _tag: "ThoughtDelta",
          text: upd.content.text,
          rawPayload: params,
        });
      }
      break;
    }
    case "compaction_update": {
      const summary = (upd.summary ?? [])
        .flatMap((content) => {
          const text = acpContentBlockDisplayText(content);
          return text === undefined || text.length === 0 ? [] : [text];
        })
        .join("\n");
      // An omitted status keeps the compaction's previous one.
      const status =
        upd.status === undefined
          ? undefined
          : upd.status === "completed"
            ? ("completed" as const)
            : upd.status === "failed" || upd.status === "cancelled"
              ? ("failed" as const)
              : ("inProgress" as const);
      const toolCall = makeToolCallState({
        toolCallId: `acp-compaction:${upd.compactionId}`,
        title: "Compact context",
        kind: "think",
        ...(status === undefined ? {} : { status }),
        rawOutput: (upd.error ?? summary) || undefined,
        _meta: upd._meta,
      });
      if (toolCall !== undefined) {
        events.push({ _tag: "ToolCallUpdated", toolCall, rawPayload: params });
      }
      break;
    }
    case "compaction_summary_chunk": {
      const text = acpContentBlockDisplayText(upd.content);
      const toolCall = makeToolCallState({
        toolCallId: `acp-compaction:${upd.compactionId}`,
        title: "Compact context",
        kind: "think",
        status: "inProgress",
        ...(text === undefined ? {} : { rawOutput: text }),
        _meta: upd._meta,
      });
      if (toolCall !== undefined) {
        events.push({ _tag: "ToolCallUpdated", toolCall, rawPayload: params });
      }
      break;
    }
    // Completion usage counts processed tokens, not current context occupancy.
    case "state_update":
      break;
    case "usage_update": {
      const currency = upd.cost?.currency.trim().slice(0, 32);
      events.push({
        _tag: "UsageUpdated",
        usage: {
          ...(upd.used === undefined ? {} : { usedTokens: upd.used }),
          ...(upd.size === undefined ? {} : { maxTokens: (upd.size ?? 0) > 0 ? upd.size : null }),
          ...(upd.cost === undefined
            ? {}
            : { cost: upd.cost && currency ? { amount: upd.cost.amount, currency } : null }),
        },
        rawPayload: params,
      });
      break;
    }
    case "session_info_update": {
      const title = upd.title?.trim().slice(0, 1_024);
      const updatedAt = upd.updatedAt?.trim().slice(0, 128);
      events.push({
        _tag: "SessionInfoUpdated",
        metadata: {
          ...(upd.title === null ? { title: null } : title ? { title } : {}),
          ...(upd.updatedAt === null ? { updatedAt: null } : updatedAt ? { updatedAt } : {}),
        },
        rawPayload: params,
      });
      break;
    }
    case "notice": {
      const title = upd.title.trim().slice(0, 1_024);
      const description = upd.description?.trim().slice(0, 4_096);
      if (title.length === 0) break;
      events.push({
        _tag: "NoticeReceived",
        severity: boundedContentMetadata(upd.severity, 64) || "info",
        title,
        ...(description ? { description } : {}),
        rawPayload: params,
      });
      break;
    }
    case "_unknown": {
      events.push({
        _tag: "UnknownUpdate",
        updateType: boundedContentMetadata(upd.originalSessionUpdate, 128) || "unknown",
        rawPayload: params,
      });
      break;
    }
    default:
      break;
  }

  return { ...(modeId !== undefined ? { modeId } : {}), events };
}
