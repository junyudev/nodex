/**
 * Nodex's own programs run on its verified Node, so the person's `NODE_OPTIONS` configures the
 * commands their Agents run, never Nodex itself: an option this Node rejects, or a preload it cannot
 * load, would otherwise stop the program before its first line. A program whose children are the
 * person's commands, like Agent execution, gets the value set aside at launch and restores it before
 * anything spawns; Node reads it only at startup, so the program and its Workers keep their own
 * options while every child sees the value. A program whose children are Nodex's too never sees it.
 * Codex starts its MCP servers without it, and the ACP bridge clears it in its server definition.
 */
const NODE_OPTIONS = "NODE_OPTIONS";
const DEFERRED_NODE_OPTIONS = "NODEX_AGENT_CHILD_NODE_OPTIONS";

type Environment = Readonly<Record<string, string | undefined>>;

/** Windows variable names are case-insensitive, so any spelling configures Node there. */
const isNodeOptions = (name: string, platform: NodeJS.Platform) =>
  platform === "win32" ? name.toUpperCase() === NODE_OPTIONS : name === NODE_OPTIONS;

/** The launch environment for a Nodex program whose children are Nodex's too. */
export const withoutNodeOptions = (
  environment: Environment,
  platform: NodeJS.Platform,
): Record<string, string | undefined> =>
  Object.fromEntries(
    Object.entries(environment).filter(
      ([name]) => name !== DEFERRED_NODE_OPTIONS && !isNodeOptions(name, platform),
    ),
  );

/** The launch environment for Agent execution, with the person's Node options set aside. */
export const deferChildNodeOptions = (
  environment: Environment,
  platform: NodeJS.Platform,
): Record<string, string | undefined> => {
  const value = Object.entries(environment).find(([name]) => isNodeOptions(name, platform))?.[1];
  return {
    ...withoutNodeOptions(environment, platform),
    ...(value === undefined ? {} : { [DEFERRED_NODE_OPTIONS]: value }),
  };
};

/** Runs first in the execution process, before any module can start a child. */
export const restoreChildNodeOptions = (environment: NodeJS.ProcessEnv) => {
  const value = environment[DEFERRED_NODE_OPTIONS];
  delete environment[DEFERRED_NODE_OPTIONS];
  if (value !== undefined) environment[NODE_OPTIONS] = value;
};
