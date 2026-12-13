import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as OpenCodeServerLedger from "@nodex/provider-opencode/server/OpenCodeServerLedger";

export const AGENT_RUNTIME_STARTUP_FAILURE_REASONS = [
  "bootstrap-rejected",
  "initialization-failed",
] as const;

/** Only fixed categories cross the process boundary before readiness. */
export interface AgentRuntimeStartupFailureFrame {
  readonly type: "startup-failed";
  readonly reason: (typeof AGENT_RUNTIME_STARTUP_FAILURE_REASONS)[number];
}

/**
 * Why the Host stops the Runtime. A stop forced by a failure, like a crash, counts against the
 * restart allowance of a reply it cuts; quitting, updating or an idle stop does not.
 */
export const AGENT_RUNTIME_STOP_REASONS = ["requested", "failure"] as const;
export type AgentRuntimeStopReason = (typeof AGENT_RUNTIME_STOP_REASONS)[number];

// Shutdown records restart intent, then releases provider sessions concurrently within
// AGENT_RUNTIME_PROVIDER_RELEASE_TIMEOUT_MS (escalation and ledger cleanup included), then
// settles the work it cut. The host's graceful deadline encloses all of it, before the process
// spawner's separate force-kill budget.
export const AGENT_RUNTIME_SHUTDOWN_TIMEOUT_MS = 10_000;
export const AGENT_RUNTIME_PROVIDER_RELEASE_TIMEOUT_MS = 3_000;
export const AGENT_RUNTIME_FORCE_KILL_AFTER_MS = 5_000;

/** Reuse the execution ledger after physical exit, before admitting a replacement. */
export const reapAgentRuntimeServers = Effect.fn("AgentRuntimeProcess.reapServers")(function* (
  home: string,
  ownerPid: number,
) {
  const ledger = yield* OpenCodeServerLedger.make({ stateDir: join(home, "userdata") });
  yield* ledger.reapOrphans({ ownerPid });
});
