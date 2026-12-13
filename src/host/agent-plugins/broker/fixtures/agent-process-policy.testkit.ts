import { existsSync } from "node:fs";

import { agentProcessPolicy, LINUX_NICE_LAUNCHERS } from "../../../../shared/agent-process-priority";

/** The policy this computer applies, so tests launch plugin servers the way Nodex does. */
export const hostAgentProcessPolicy = agentProcessPolicy(
  process.platform,
  LINUX_NICE_LAUNCHERS.find((launcher) => existsSync(launcher)),
);
