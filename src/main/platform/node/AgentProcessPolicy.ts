import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";

import {
  agentProcessPolicy,
  LINUX_NICE_LAUNCHERS,
  type AgentProcessPolicy,
} from "../../../shared/agent-process-priority";

/** How this computer launches Agents. See `src/shared/agent-process-priority.ts`. */
export const resolveAgentProcessPolicy = (
  platform: string,
): Effect.Effect<AgentProcessPolicy, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const nice =
      platform === "linux"
        ? yield* Effect.findFirst(LINUX_NICE_LAUNCHERS, (launcher) =>
            fileSystem.exists(launcher).pipe(Effect.orElseSucceed(() => false)),
          )
        : Option.none<string>();
    return agentProcessPolicy(platform, Option.getOrUndefined(nice));
  });
