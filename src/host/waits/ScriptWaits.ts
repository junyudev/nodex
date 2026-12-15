import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { components } from "@nodex/core-protocol";
import type { AgentRuntimeApplication } from "../../main/agent-runtime/AgentRuntimeApplication";
import { ScriptProbe } from "../scripts/ScriptProbe";
import type { WaitReading } from "./pull-request-wait";

type ScriptCondition = Extract<components["schemas"]["WaitCondition"], { kind: "script" }>;

/** Recheck the chat's own execution grant before every unattended command. */
export const scriptWaitFolder = (runtime: AgentRuntimeApplication["Service"], sessionId: string) =>
  runtime.inspect({ sessionId }).pipe(
    Effect.map(({ thread }) => {
      if (thread.runtimeMode !== "full-access") return null;
      const location = thread.executionLocation;
      if (location && location.hostId !== "local") return null;
      return location?.cwd ?? thread.worktreePath ?? null;
    }),
    Effect.orElseSucceed(() => null),
  );

const REPORT_CHARACTERS = 4000;
const clip = (text: string, max: number) => Array.from(text.trim()).slice(0, max).join("");

/**
 * A script Wait shares the script contract with script-triggered Automations: printing something
 * means the condition holds, printing nothing means not yet, and a failing exit is a failure.
 */
export class ScriptWaits extends Context.Service<
  ScriptWaits,
  { readonly observe: (condition: ScriptCondition) => Effect.Effect<WaitReading> }
>()("nodex/host/ScriptWaits") {}

export const make = Effect.gen(function* () {
  const probe = yield* ScriptProbe;
  const observe = Effect.fn("ScriptWaits.observe")(function* (condition: ScriptCondition) {
    const result = yield* probe.run({
      command: condition.command,
      cwd: condition.working_directory,
    });
    switch (result.kind) {
      case "nothing":
        return { probe: { kind: "pending" }, summary: "Nothing yet" } satisfies WaitReading;
      case "failed":
        return {
          probe: { kind: "failed", error: clip(result.error, 1000) },
          summary: clip(result.error, 200),
        } satisfies WaitReading;
      case "records": {
        const text = result.output;
        return {
          probe: {
            kind: "settled",
            key: bytesToHex(sha256(new TextEncoder().encode(text))).slice(0, 32),
            report: clip(`The script printed:\n${text}`, REPORT_CHARACTERS),
          },
          summary: clip(text.split("\n")[0] ?? "", 200),
        } satisfies WaitReading;
      }
    }
  });
  return { observe };
});

export const live = Layer.effect(ScriptWaits, make);
