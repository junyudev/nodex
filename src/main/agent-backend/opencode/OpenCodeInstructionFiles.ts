import { join } from "node:path";
import { hostEnvironmentValue } from "../../platform/node/HostExecutableSearch";

/**
 * Where an OpenCode profile reads instruction files. Its profile directory stands in for the home
 * OpenCode would use, and its launch environment can turn off Claude's files and Project files.
 */
export function openCodeInstructionHome(input: {
  readonly profileDirectory: string;
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly platform: string;
}) {
  const flag = (name: string) => {
    const value = hostEnvironmentValue(input.environment, name, input.platform)?.toLowerCase();
    return value === "1" || value === "true";
  };
  return {
    home: join(input.profileDirectory, "config", "opencode"),
    fallbackHome: join(input.profileDirectory, ".claude"),
    fallback: !flag("OPENCODE_DISABLE_CLAUDE_CODE") && !flag("OPENCODE_DISABLE_CLAUDE_CODE_PROMPT"),
    projectFiles:
      !flag("OPENCODE_DISABLE_PROJECT_CONFIG") && !flag("OPENCODE_CONFIG_PROJECT_DISABLE"),
  };
}
