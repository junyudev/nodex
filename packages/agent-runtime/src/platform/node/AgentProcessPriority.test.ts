// @effect-diagnostics nodeBuiltinImport:off
import * as NodeOS from "node:os";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AgentScope } from "@nodex/runtime-shared/AgentScope";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { AGENT_NICE_INCREMENT } from "../../../../../src/shared/agent-process-priority.ts";
import * as AgentProcessPriority from "./AgentProcessPriority.ts";

const layer = AgentProcessPriority.layer.pipe(Layer.provideMerge(NodeServices.layer));

/** The highest scheduling priority a macOS thread clamped to utility QoS can run at. */
const MACOS_UTILITY_PRIORITY = 20;

it.live.skipIf(process.platform !== "darwin" && process.platform !== "linux")(
  "runs an Agent and everything it starts below Nodex, in the process that was spawned",
  () =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      // An Agent that starts a command of its own, the way a provider starts a build.
      const launch = yield* (yield* AgentScope).wrap({
        command: "sh",
        args: ["-c", 'sleep 30 & echo "$$ $!"; wait'],
        name: "agent",
      });
      const agent = yield* spawner.spawn(ChildProcess.make(launch.command, launch.args));
      const line = yield* agent.stdout.pipe(Stream.decodeText(), Stream.splitLines, Stream.runHead);
      const [agentPid, commandPid] = Option.getOrThrow(line).split(" ").map(Number);
      yield* Effect.addFinalizer(() => Effect.sync(() => process.kill(commandPid!, "SIGKILL")));
      // The launcher hands its PID to the Agent, so stdio and signals still reach the Agent.
      expect(agentPid).toBe(Number(agent.pid));

      const rows = yield* spawner.lines(
        ChildProcess.make("ps", ["-o", "pid=,pri=,nice=", "-p", `${agentPid},${commandPid}`]),
      );
      const priorities = rows.map((row) => row.trim().split(/\s+/).map(Number));
      expect(new Set(priorities.map(([pid]) => pid))).toEqual(new Set([agentPid, commandPid]));
      for (const [, priority, nice] of priorities) {
        if (process.platform === "darwin") {
          expect(priority).toBeLessThanOrEqual(MACOS_UTILITY_PRIORITY);
        } else {
          expect(nice).toBe(Math.min(19, NodeOS.getPriority() + AGENT_NICE_INCREMENT));
        }
      }
    }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("launches a command that does not resolve unchanged, so it still fails at spawn", () =>
  Effect.gen(function* () {
    const launch = yield* (yield* AgentScope).wrap({
      command: "nodex-missing-agent",
      args: ["serve"],
      name: "agent",
    });
    expect(launch).toEqual({ command: "nodex-missing-agent", args: ["serve"] });
  }).pipe(Effect.provide(layer)),
);
