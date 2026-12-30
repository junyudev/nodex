import { lstat, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { SDKSessionInfo, SessionMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AgentPromptImage } from "../../shared/agent-conversation";
import { boundAgentToolOutput, type AgentToolOutput } from "../../shared/agent-tool-output";
import { isClaudeHistoryPrompt } from "../../shared/claude-history";
import type {
  ClaudeNativeAnswers,
  ClaudeNativeConfiguration,
  ClaudeNativeOperation,
  ClaudeNativeRequest,
  ClaudeNativeRequestFor,
} from "./claude-native-worker-protocol";

type ClaudeSdkModule = typeof import("@anthropic-ai/claude-agent-sdk");

const MAX_ANSWER_BYTES = 8 * 1024 * 1024;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

const nativeHome = async (): Promise<string> => {
  const root = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  if (!isAbsolute(root))
    throw new Error("Claude Code configuration directories must be absolute paths.");
  const exists = (path: string) =>
    lstat(path).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return false;
      },
    );
  const missing: string[] = [];
  let ancestor = resolve(root);
  // Bind the physical ancestor before Claude creates its missing configuration directory.
  while (!(await exists(ancestor))) {
    missing.unshift(basename(ancestor));
    const parent = dirname(ancestor);
    if (parent === ancestor)
      throw new Error("Claude Code configuration directory has no existing ancestor.");
    ancestor = parent;
  }
  if (!(await stat(ancestor)).isDirectory())
    throw new Error("Claude Code configuration home must be a directory.");
  return join(await realpath(ancestor), ...missing);
};

const metadata = (info: SDKSessionInfo): SDKSessionInfo => ({
  sessionId: info.sessionId,
  summary: String(info.summary ?? "").slice(0, 2000),
  lastModified: info.lastModified,
  ...(info.customTitle ? { customTitle: info.customTitle.slice(0, 2000) } : {}),
  ...(info.firstPrompt ? { firstPrompt: info.firstPrompt.slice(0, 1024) } : {}),
  ...(info.cwd ? { cwd: info.cwd } : {}),
  ...(info.createdAt === undefined ? {} : { createdAt: info.createdAt }),
});

const configuration = async (
  sdk: ClaudeSdkModule,
  request: ClaudeNativeRequestFor<"configuration">,
): Promise<ClaudeNativeConfiguration> => {
  const { effective, sources } = await sdk.resolveSettings({
    cwd: request.cwd,
    settingSources: request.userSettingsOnly ? ["user"] : ["user", "project", "local"],
  });
  return {
    skillOverrides: effective.skillOverrides ?? {},
    skillOverrideSources: sources.map(({ source, path, settings }) => ({
      source,
      path,
      skillOverrides: settings.skillOverrides,
      hasPolicyHelper: Boolean(settings.policyHelper),
    })),
  };
};

/** The SDK puts a chat's records in order, without looking for the chat where it runs now. */
const messagesOf = (
  sdk: ClaudeSdkModule,
  { sessionId, records }: ClaudeNativeRequestFor<"history" | "image" | "tool-output">,
): Promise<SessionMessage[]> =>
  sdk.getSessionMessages(sessionId, {
    includeSystemMessages: true,
    limit: records.length,
    offset: 0,
    sessionStore: {
      append: () => Promise.reject(new Error("History cannot write native records")),
      load: (key) => Promise.resolve(key.sessionId === sessionId ? [...records] : null),
    },
  });

/** A page of history says that there is an image; whoever shows it asks for its data. */
const withoutInlineImages = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(withoutInlineImages);
  if (typeof value !== "object" || value === null) return value;
  const { type, source } = value as {
    readonly type?: unknown;
    readonly source?: { readonly type?: unknown; readonly data?: unknown };
  };
  if (type === "image" && source?.type === "base64") {
    const { data: _data, ...description } = source;
    return { ...value, source: description };
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, withoutInlineImages(entry)]),
  );
};

/** Lazy image reads stay at the native history boundary; snapshots only contain descriptors. */
export const claudeHistoryImage = (
  messages: readonly SessionMessage[],
  nativeMessageId: string,
  index: number,
): AgentPromptImage => {
  if (!Number.isInteger(index) || index < 0) throw new Error("Invalid native image index.");
  const message = messages.find(({ uuid }) => uuid === nativeMessageId);
  if (!message || !isClaudeHistoryPrompt(message))
    throw new Error("This image no longer belongs to native prompt history.");
  const content = (message.message as { content?: unknown }).content;
  const block = Array.isArray(content)
    ? (content[index] as
        | { type?: unknown; source?: { type?: unknown; media_type?: unknown; data?: unknown } }
        | undefined)
    : undefined;
  const source = block?.source;
  if (
    block?.type !== "image" ||
    source?.type !== "base64" ||
    typeof source.media_type !== "string" ||
    !["image/png", "image/jpeg", "image/gif", "image/webp"].includes(source.media_type) ||
    typeof source.data !== "string" ||
    source.data.length === 0 ||
    source.data.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 ||
    source.data.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/u.test(source.data) ||
    Buffer.byteLength(source.data, "base64") > MAX_IMAGE_BYTES
  )
    throw new Error("Native image data is invalid or exceeds the image limit.");
  return { mediaType: source.media_type as AgentPromptImage["mediaType"], data: source.data };
};

const withoutBinary = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(withoutBinary).filter((entry) => entry !== undefined);
  if (value === null || typeof value !== "object") return value;
  const object = value as Record<string, unknown>;
  if (object.type === "image" || object.type === "document" || object.type === "base64")
    return undefined;
  return Object.fromEntries(
    Object.entries(object)
      .filter(([key]) => key !== "data" && key !== "base64")
      .flatMap(([key, entry]) => {
        const safe = withoutBinary(entry);
        return safe === undefined ? [] : [[key, safe]];
      }),
  );
};

const outputText = (value: unknown): string => {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(outputText).filter(Boolean).join("\n");
  if (value === null || typeof value !== "object") return value == null ? "" : String(value);
  const object = value as Record<string, unknown>;
  if (object.type === "text" && typeof object.text === "string") return object.text;
  const safe = withoutBinary(value);
  return safe === undefined ? "" : JSON.stringify(safe);
};

/** The caller selects an exact native result, and binary payloads never enter the text response. */
export const claudeHistoryToolOutput = (
  messages: readonly SessionMessage[],
  nativeMessageId: string,
  toolUseId: string,
): AgentToolOutput => {
  const message = messages.find(({ uuid }) => uuid === nativeMessageId);
  if (message?.type !== "user")
    throw new Error("This tool output no longer belongs to the selected native result.");
  const content = (message.message as { content?: unknown } | undefined)?.content;
  const result = Array.isArray(content)
    ? (content.find(
        (block: unknown) =>
          block !== null &&
          typeof block === "object" &&
          "type" in block &&
          block.type === "tool_result" &&
          "tool_use_id" in block &&
          block.tool_use_id === toolUseId,
      ) as { content?: unknown } | undefined)
    : undefined;
  if (!result) throw new Error("This tool output no longer belongs to the selected native result.");
  return boundAgentToolOutput(outputText(result.content));
};

const answer = async (
  request: ClaudeNativeRequest,
  loadSdk: () => Promise<ClaudeSdkModule>,
): Promise<ClaudeNativeAnswers[ClaudeNativeOperation]> => {
  if (request.operation === "home") return nativeHome();
  const sdk = await loadSdk();
  switch (request.operation) {
    case "catalog": {
      const { limit, offset } = request;
      return (await sdk.listSessions({ limit, offset, includeProgrammatic: true })).map(metadata);
    }
    case "session-info": {
      const info = await sdk.getSessionInfo(request.sessionId);
      return info ? metadata(info) : null;
    }
    case "configuration":
      return configuration(sdk, request);
    case "history":
      return {
        messages: withoutInlineImages(await messagesOf(sdk, request)) as SessionMessage[],
        before: request.before,
        hasMore: request.hasMore,
      };
    case "image":
      return claudeHistoryImage(
        await messagesOf(sdk, request),
        request.nativeMessageId,
        request.index,
      );
    case "tool-output":
      return claudeHistoryToolOutput(
        await messagesOf(sdk, request),
        request.nativeMessageId,
        request.toolUseId,
      );
  }
};

/** Reads what Claude Code keeps for the account that this process's environment names. */
export const answerClaudeNativeRequest: typeof answer = async (request, loadSdk) => {
  const value = await answer(request, loadSdk);
  if (Buffer.byteLength(JSON.stringify(value), "utf8") > MAX_ANSWER_BYTES)
    throw new Error("Native history exceeds the page size limit. Load a smaller history page.");
  return value;
};
