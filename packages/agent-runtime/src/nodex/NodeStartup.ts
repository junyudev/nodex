/**
 * Agent execution runs on Nodex's own verified Node, so the person's `NODE_OPTIONS` configures the
 * commands their Agents run, never the execution process itself: an option this Node rejects, or a
 * preload it cannot load, would otherwise stop every Agent before it starts. The Host moves the
 * value aside at launch and the process restores it before anything spawns. Node reads it only at
 * startup, so the process and its Workers keep their own options while every child sees the value.
 */
const NODE_OPTIONS = "NODE_OPTIONS";
const DEFERRED_NODE_OPTIONS = "NODEX_AGENT_CHILD_NODE_OPTIONS";

type Environment = Readonly<Record<string, string | undefined>>;

/** Windows variable names are case-insensitive, so any spelling configures Node there. */
const isNodeOptions = (name: string, platform: NodeJS.Platform) =>
  platform === "win32" ? name.toUpperCase() === NODE_OPTIONS : name === NODE_OPTIONS;

/** The launch environment for the execution process, with the person's Node options set aside. */
export const deferChildNodeOptions = (
  environment: Environment,
  platform: NodeJS.Platform,
): Record<string, string | undefined> => {
  const launch: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(environment)) {
    if (name === DEFERRED_NODE_OPTIONS) continue;
    if (!isNodeOptions(name, platform)) launch[name] = value;
    else if (value !== undefined) launch[DEFERRED_NODE_OPTIONS] = value;
  }
  return launch;
};

/** Runs first in the execution process, before any module can start a child. */
export const restoreChildNodeOptions = (environment: NodeJS.ProcessEnv = process.env) => {
  const value = environment[DEFERRED_NODE_OPTIONS];
  delete environment[DEFERRED_NODE_OPTIONS];
  if (value !== undefined) environment[NODE_OPTIONS] = value;
};
