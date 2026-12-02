// Kept apart from the Claude Agent definition, which Main loads before its first window.

/** The package layout Claude Code reads from `.claude-plugin/plugin.json`. */
export const CLAUDE_PLUGIN_LAYOUT = "claude" as const;

/**
 * The package layout a Session plugin backend loads whole, with its commands, agents and hooks.
 * Other packages reach it as projected skills.
 */
export const nativePluginLayoutForBackend = (backend: string) =>
  backend === "claude" ? CLAUDE_PLUGIN_LAYOUT : null;
