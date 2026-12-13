import {
  AGENT_RUNTIME_FORCE_KILL_AFTER_MS,
  AGENT_RUNTIME_SHUTDOWN_TIMEOUT_MS,
} from "@nodex/agent-runtime/process-lifecycle";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type { MainShutdownReason } from "../app/MainShutdown";
import type { HostLeaseHolder } from "../platform/node/HostServePlatform";
import { HostTakeoverError } from "./HostTakeoverError";

/**
 * How long a background Host may take to hand the Profile back: its Runtime's stop budget and
 * forced exit, Core's drain, the lease helper's exit, and a margin for a busy computer.
 */
export const HOST_TAKEOVER_BUDGET = Duration.millis(
  AGENT_RUNTIME_SHUTDOWN_TIMEOUT_MS + AGENT_RUNTIME_FORCE_KILL_AFTER_MS + 5_000 + 5_000 + 5_000,
);
/** A holder writes its status right after taking the lease; a silent one is not ours to stop. */
export const HOST_HOLDER_IDENTIFY_GRACE = Duration.seconds(5);
export const HOST_LEASE_POLL_INTERVAL = Duration.millis(250);
/**
 * A background Host that fails this often stops, as Nodex stops restarting itself: its Agents
 * continue when Nodex opens instead of a supervisor restarting a broken Host forever.
 */
export const BACKGROUND_HOST_FAILURES = { budget: 3, window: Duration.minutes(10) } as const;

export interface HostLeaseClaim<Lease, E, R> {
  /** One attempt: the lease, or null while another process holds it. */
  readonly acquire: Effect.Effect<Lease | null, E, R>;
  readonly holder: Effect.Effect<HostLeaseHolder>;
  /** Runs once, when a background Host is found and the takeover begins. */
  readonly beginTakeover: Effect.Effect<void>;
  /** Delivers a stop request; the Host releases the lease once its Agents have stopped. */
  readonly requestStop: (
    holder: Extract<HostLeaseHolder, { kind: "personal" }>,
  ) => Effect.Effect<void>;
}

export interface ClaimedHostLease<Lease> {
  readonly lease: Lease;
  /** A background Host had the Profile and handed it back. */
  readonly tookOver: boolean;
}

/**
 * Desktop owns a Profile's execution only through its Host lease. A background Host holding it is
 * asked to stop and waited for within a budget; any other holder is never stopped and never joined.
 */
export const claimHostLease = Effect.fnUntraced(function* <Lease, E, R>(
  claim: HostLeaseClaim<Lease, E, R>,
): Effect.fn.Return<ClaimedHostLease<Lease>, E | HostTakeoverError, R> {
  const first = yield* claim.acquire;
  if (first !== null) return { lease: first, tookOver: false };
  const identifyBy =
    (yield* Clock.currentTimeMillis) + Duration.toMillis(HOST_HOLDER_IDENTIFY_GRACE);
  let holder = yield* claim.holder;
  while (holder.kind === "unknown") {
    if ((yield* Clock.currentTimeMillis) >= identifyBy)
      return yield* new HostTakeoverError({ reason: "profile-owned-elsewhere" });
    yield* Effect.sleep(HOST_LEASE_POLL_INTERVAL);
    const lease = yield* claim.acquire;
    if (lease !== null) return { lease, tookOver: false };
    holder = yield* claim.holder;
  }
  if (holder.kind !== "personal")
    return yield* new HostTakeoverError({ reason: "profile-owned-elsewhere" });
  yield* claim.beginTakeover;
  yield* claim.requestStop(holder);
  const deadline = (yield* Clock.currentTimeMillis) + Duration.toMillis(HOST_TAKEOVER_BUDGET);
  while (true) {
    yield* Effect.sleep(HOST_LEASE_POLL_INTERVAL);
    const lease = yield* claim.acquire;
    if (lease !== null) return { lease, tookOver: true };
    if ((yield* Clock.currentTimeMillis) >= deadline)
      return yield* new HostTakeoverError({ reason: "background-agents-busy" });
  }
});

/**
 * Quitting hands the Profile to its background Host only when the person asked for that and quit
 * Nodex themselves. Updates and automatic restarts reopen Nodex at once, and a signal usually
 * means the computer is shutting down or logging out. An update that installs as Nodex quits
 * replaces the application the background Host would run from, so its Agents continue when Nodex
 * next opens instead.
 */
export const handsOverOnQuit = (input: {
  readonly keepWorkingAfterQuit: boolean;
  readonly supported: boolean;
  readonly reason: MainShutdownReason;
  readonly updateInstalling: boolean;
}): boolean =>
  input.keepWorkingAfterQuit &&
  input.supported &&
  input.reason._tag === "UserQuit" &&
  !input.updateInstalling;
