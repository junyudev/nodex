import { join } from "node:path";
import { openCodeAgent } from "../../../shared/agents/opencode";
import type { AgentInstanceHome } from "../../agent-instance-home";
import { hostEnvironmentValue } from "../../platform/node/HostExecutableSearch";

/** The local profile supplies OpenCode's process home and its XDG configuration directory. */
export function openCodeInstanceHome(input: {
  readonly profileDirectory: string;
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly platform: string;
}) {
  const env = (name: string) => hostEnvironmentValue(input.environment, name, input.platform);
  const truthy = (value: string | undefined) => value === "1" || value?.toLowerCase() === "true";
  const claude = !truthy(env("OPENCODE_DISABLE_CLAUDE_CODE"));
  return {
    home: join(input.profileDirectory, "config", openCodeAgent.driver),
    userHome: input.profileDirectory,
    compatibility: {
      instructions: claude && !truthy(env("OPENCODE_DISABLE_CLAUDE_CODE_PROMPT")),
      skills: claude && !truthy(env("OPENCODE_DISABLE_CLAUDE_CODE_SKILLS")),
    },
    projectFiles:
      !truthy(env("OPENCODE_DISABLE_PROJECT_CONFIG")) &&
      !truthy(env("OPENCODE_CONFIG_PROJECT_DISABLE")),
  } satisfies Pick<AgentInstanceHome, "home" | "userHome" | "compatibility" | "projectFiles">;
}
