import * as HostProcess from "@nodex/runtime-shared/HostProcess";
import { AgentScope } from "@nodex/runtime-shared/AgentScope";
import { resolveCommandPath } from "@nodex/runtime-shared/shell";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import {
  agentProcessLaunch,
  agentProcessPolicy,
  LINUX_NICE_LAUNCHERS,
} from "../../../../../src/shared/agent-process-priority.ts";

/**
 * Launches every Agent process this Runtime starts (provider CLIs and the commands it runs for
 * them) under the Agent process policy, so Agents and everything they start yield to Nodex under
 * contention. See `src/shared/agent-process-priority.ts`.
 *
 * The command is resolved first, with the environment it will run with. A command that does not
 * resolve launches unchanged, so a missing binary still fails at spawn and reports itself as not
 * installed rather than as a launcher failure.
 */
export const layer = Layer.effect(
  AgentScope,
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const platform = yield* HostProcess.Platform;
    const nice = yield* Effect.findFirst(LINUX_NICE_LAUNCHERS, (launcher) =>
      platform === "linux"
        ? fileSystem.exists(launcher).pipe(Effect.orElseSucceed(() => false))
        : Effect.succeed(false),
    );
    const policy = agentProcessPolicy(platform, Option.getOrUndefined(nice));
    return {
      wrap: ({ command, args, env }) =>
        policy.kind !== "unchanged"
          ? resolveCommandPath(command, env === undefined ? {} : { env }).pipe(
              Effect.map((resolved) => agentProcessLaunch(policy, resolved, args)),
              Effect.orElseSucceed(() => ({ command, args })),
              Effect.provideService(FileSystem.FileSystem, fileSystem),
              Effect.provideService(Path.Path, path),
              Effect.provideService(HostProcess.Platform, platform),
            )
          : Effect.succeed({ command, args }),
      oomKilled: () => Effect.succeed(false),
      clear: () => Effect.void,
    };
  }),
);
