import type {
  ResolvedSettings,
  SDKSessionInfo,
  SessionMessage,
  SessionStoreEntry,
  Settings,
} from "@anthropic-ai/claude-agent-sdk";
import type { AgentPromptImage } from "../../shared/agent-conversation";
import type { AgentToolOutput } from "../../shared/agent-tool-output";

/** Records of one chat, which Main has read, for the SDK to put in order. */
interface ClaudeNativeRecords {
  readonly sessionId: string;
  readonly records: readonly SessionStoreEntry[];
}

/** What Main asks about one Claude account. Main and the worker ship in one bundle. */
export type ClaudeNativeRequest =
  | { readonly operation: "home" }
  | { readonly operation: "catalog"; readonly offset: number; readonly limit: number }
  | { readonly operation: "session-info"; readonly sessionId: string }
  | {
      readonly operation: "configuration";
      readonly cwd: string;
      readonly userSettingsOnly: boolean;
    }
  | (ClaudeNativeRecords & {
      readonly operation: "history";
      readonly before: string | null;
      readonly hasMore: boolean;
    })
  | (ClaudeNativeRecords & {
      readonly operation: "image";
      readonly nativeMessageId: string;
      readonly index: number;
    })
  | (ClaudeNativeRecords & {
      readonly operation: "tool-output";
      readonly nativeMessageId: string;
      readonly toolUseId: string;
    });

export type ClaudeNativeOperation = ClaudeNativeRequest["operation"];
export type ClaudeNativeRequestFor<O extends ClaudeNativeOperation> = Extract<
  ClaudeNativeRequest,
  { readonly operation: O }
>;

export interface ClaudeNativeHistoryPage {
  readonly messages: readonly SessionMessage[];
  readonly before: string | null;
  readonly hasMore: boolean;
}

export interface ClaudeNativeConfiguration extends Pick<Settings, "skillOverrides"> {
  readonly skillOverrideSources: readonly {
    readonly source: ResolvedSettings["sources"][number]["source"];
    readonly path?: string;
    readonly skillOverrides?: Settings["skillOverrides"];
    readonly hasPolicyHelper: boolean;
  }[];
}

export interface ClaudeNativeAnswers {
  readonly home: string;
  readonly catalog: readonly SDKSessionInfo[];
  readonly "session-info": SDKSessionInfo | null;
  readonly configuration: ClaudeNativeConfiguration;
  readonly history: ClaudeNativeHistoryPage;
  readonly image: AgentPromptImage;
  readonly "tool-output": AgentToolOutput;
}

export interface ClaudeNativeWorkerData {
  /** Where this app keeps the Claude Agent SDK. */
  readonly moduleUrl: string;
  readonly request: ClaudeNativeRequest;
}

export type ClaudeNativeWorkerAnswer =
  | { readonly ok: true; readonly value: ClaudeNativeAnswers[ClaudeNativeOperation] }
  | { readonly ok: false; readonly message: string; readonly code?: string };
