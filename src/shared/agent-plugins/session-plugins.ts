/**
 * The plugins one Agent Session may use, resolved by the Host when the Session
 * opens. Codex loads installed plugins natively from its own home, so a Codex
 * Session only needs the plugins that are out of scope for its Project. Every
 * other backend receives in-scope plugin capabilities through Nodex, including
 * whole Claude-layout packages for Claude Code.
 *
 * Nodex installs Mods under `name@nodex-mods`. Codex-native plugins keep their
 * `name@marketplace` identity.
 */

export const SESSION_SKILLS_PLUGIN_NAME = "nodex-session-skills";

export type SessionPluginBackend = string;

export interface SessionPluginsRequest {
  /** The Nodex Session (thread) the plugins are opened for. */
  readonly threadId: string;
  /** The Session's Project, or null for a chat without a Project. */
  readonly projectId: string | null;
  readonly backend: SessionPluginBackend;
  /** When set, the Session gets no other plugins than these. */
  readonly onlyPluginIds?: readonly string[];
}

/**
 * The plugins a chat is limited to by the system prompt it started with. A prompt without Mods
 * keeps the Mod that brought it, whose skills and tools its words can rely on.
 */
export const systemPromptPluginIds = (
  prompt:
    | { readonly mods: boolean; readonly mod?: { readonly id: string } | undefined }
    | undefined,
): Pick<SessionPluginsRequest, "onlyPluginIds"> =>
  !prompt || prompt.mods ? {} : { onlyPluginIds: prompt.mod ? [prompt.mod.id] : [] };

export interface SessionPluginSkill {
  readonly pluginId: string;
  /** Invocation name inside `skillsRoot`, qualified by its plugin when names collide. */
  readonly alias: string;
  /**
   * The Skill's directory relative to `skillsRoot`. It stays at its place inside a copy of its
   * plugin's package, so the scripts, references and assets it names relative to the plugin
   * resolve.
   */
  readonly directory: string;
  readonly description: string;
  readonly userInvocable?: false;
}

export interface SessionPluginServer {
  readonly pluginId: string;
  /** The server key declared by the plugin. */
  readonly serverKey: string;
  /** MCP server name for this Session; unique and safe for every backend. */
  readonly name: string;
  readonly url: string;
  /** Revocable, Session-scoped credential. Never place it on a command line. */
  readonly bearerToken: string;
}

export interface SessionClaudePlugin {
  readonly pluginId: string;
  /** The plugin's native manifest name, used to suppress duplicate installations. */
  readonly name: string;
  /** The package's root in the shared immutable Session plugin copy. */
  readonly root: string;
}

export interface SessionPlugins {
  /** Changes whenever the resolved set changes. Backends refresh at their next safe point. */
  readonly revision: string;
  /**
   * Shared, immutable directory whose `.claude-plugin/plugin.json` lists the projected Skills.
   * Their packages are copied under `plugins/<name>/`. Null when there are no projected Skills.
   */
  readonly skillsRoot: string | null;
  readonly skills: readonly SessionPluginSkill[];
  /** Claude Code only: packages delivered in their native layout, including their Skills. */
  readonly claudePlugins: readonly SessionClaudePlugin[];
  readonly mcpServers: readonly SessionPluginServer[];
  /** In-scope delivered plugin IDs, used to suppress duplicates in Claude Code. */
  readonly pluginIds: readonly string[];
  /** ACP only: the scoped skill catalog transport. */
  readonly skillCatalog?: Pick<SessionPluginServer, "name" | "url" | "bearerToken">;
  /** Codex only: installed plugins to disable for this Session's threads. */
  readonly codexDisabledPluginIds: readonly string[];
}

/**
 * Components that have limited availability outside an installed plugin's native Agent.
 */
export type PluginOutsideCodexLimitation =
  | { readonly kind: "mcp-server-needs-sign-in"; readonly serverKey: string }
  | { readonly kind: "connected-app"; readonly name: string }
  | { readonly kind: "hooks" };

export interface PluginAgentSupport {
  /** Default support outside Codex. `full` when every component is available. */
  readonly outsideCodex: "full" | "partial" | "none";
  readonly limitations: readonly PluginOutsideCodexLimitation[];
  /** When present, Claude Code loads the package natively with only these limitations. */
  readonly claudeCode?: { readonly limitations: readonly PluginOutsideCodexLimitation[] };
}

/** Which Projects a plugin applies to. Installed plugins apply everywhere by default. */
export type PluginProjectScope =
  | { readonly kind: "all" }
  | { readonly kind: "projects"; readonly projectIds: readonly string[] };
