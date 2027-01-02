import type { McpRenderableResource } from "../mcp-app/mcp-app-resource-contract";
import type { PluginAppCatalogEntry } from "./app-entrypoints";
import type { PluginAppLaunchInput } from "./launch-input";
import type { PluginAppBinding, PluginAppDestination } from "./app-binding";
import type { ModLocalizations, ModTheme } from "../mods/manifest";
import type { MessageModEntry, MessagePreview, MessagePreviewInput } from "../mods/messages";
import type { ModNewChat } from "../mods/new-chat";
import type { ModStoredChange } from "../mods/storage";
import type { ModSystemPromptEntry } from "../system-prompts";

export interface ModCommandEntry {
  readonly pluginId: string;
  readonly pluginName: string;
  readonly localizations?: ModLocalizations;
  /** The Mod's authorized logo, shown beside its commands. */
  readonly logoUrl: string | null;
  readonly glyphUrl?: string | null;
  readonly id: string;
  readonly title: string;
}

export interface ModCommandInvocation {
  readonly pluginId: string;
  readonly commandId: string;
  readonly projectId: string | null;
  readonly pageId?: string;
  readonly sessionId?: string;
  readonly file?: Extract<PluginAppBinding, { kind: "file" }>["file"];
}

export interface ModCommandResult {
  readonly text: string;
  readonly view?: PluginAppDestination;
  readonly newChat?: ModNewChat;
}

export interface ModThemeEntry extends ModTheme {
  readonly pluginId: string;
  readonly pluginName: string;
  readonly localizations?: ModLocalizations;
}

export type AgentPluginFailure = {
  readonly code: string;
  readonly message: string;
  /** Package-relative file the failure is in, with a line when it is known. */
  readonly path?: string;
};

export type AgentPluginResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: AgentPluginFailure };

export interface PluginAppLaunch {
  readonly viewId: string;
  /** The resource sends elements for Nodex to draw and shows nothing itself. */
  readonly native?: true;
  readonly resource: McpRenderableResource;
  readonly toolInput: PluginAppLaunchInput;
  readonly toolResult: unknown;
}

export type PluginAppViewEvent =
  | { readonly kind: "catalog-changed" }
  | { readonly viewId: string; readonly kind: "revoked" }
  | { readonly viewId: string; readonly kind: "resource-updated"; readonly uri: string }
  | {
      readonly viewId: string;
      readonly kind: "input-updated";
      readonly toolInput: PluginAppLaunchInput;
    }
  /** Something else of the Mod wrote a value that its native views share. */
  | { readonly viewId: string; readonly kind: "stored-changed"; readonly change: ModStoredChange };

export interface PluginAppIpcApi {
  "agent-plugins:mod-commands": {
    args: [projectId: string | null];
    result: AgentPluginResult<readonly ModCommandEntry[]>;
  };
  "agent-plugins:mod-command-run": {
    args: [input: ModCommandInvocation];
    result: AgentPluginResult<ModCommandResult>;
  };
  /** The Mods that take part in what the person sends from this Project. */
  "agent-plugins:message-mods": {
    args: [projectId: string | null];
    result: AgentPluginResult<readonly MessageModEntry[]>;
  };
  "agent-plugins:message-preview": {
    args: [input: MessagePreviewInput];
    result: AgentPluginResult<MessagePreview>;
  };
  /** Sends a message that is being rewritten as it was checked. */
  "agent-plugins:message-skip-rewrite": {
    args: [messageId: string];
    result: AgentPluginResult<void>;
  };
  "agent-plugins:mod-themes": {
    args: [];
    result: AgentPluginResult<readonly ModThemeEntry[]>;
  };
  "agent-plugins:mod-system-prompts": {
    args: [projectId: string | null];
    result: AgentPluginResult<readonly ModSystemPromptEntry[]>;
  };
  "agent-plugins:app-entries": {
    args: [projectId: string | null];
    result: AgentPluginResult<readonly PluginAppCatalogEntry[]>;
  };
  "agent-plugins:app-open": {
    args: [binding: PluginAppBinding];
    result: AgentPluginResult<PluginAppLaunch>;
  };
  "agent-plugins:app-close": { args: [viewId: string]; result: AgentPluginResult<void> };
  "agent-plugins:app-request": {
    args: [
      input: {
        viewId: string;
        method: string;
        params?: unknown;
        /** Nodex saw the person do something in the view just before. */
        afterAction: boolean;
      },
    ];
    result: AgentPluginResult<unknown>;
  };
}
