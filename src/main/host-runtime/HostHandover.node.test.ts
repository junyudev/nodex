import { it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import { TestClock } from "effect/testing";
import { describe, expect, test } from "vite-plus/test";
import type { MainShutdownReason } from "../app/MainShutdown";
import { backgroundHostEnvironment } from "../platform/node/BackgroundHostPlatform";
import type { HostLeaseHolder } from "../platform/node/HostServePlatform";
import {
  claimHostLease,
  handsOverOnQuit,
  HOST_HOLDER_IDENTIFY_GRACE,
  HOST_LEASE_POLL_INTERVAL,
  HOST_TAKEOVER_BUDGET,
} from "./HostHandover";

const background = { kind: "personal", instance: "a".repeat(32), pid: 4242 } as const;

/**
 * One Profile's lease as its holders see it: the background Host releases it some time after it
 * is asked to stop, or never; its own records may only describe it after a while.
 */
const profile = Effect.fnUntraced(function* (input: {
  readonly held: boolean;
  readonly holder: HostLeaseHolder;
  readonly describesItselfAfter?: Duration.Input;
  readonly releasesAfterStop: Duration.Input | null;
  readonly releasesOnItsOwnAfter?: Duration.Input;
}) {
  const held = yield* Ref.make(input.held);
  const described = yield* Ref.make(input.describesItselfAfter === undefined);
  const stops = yield* Ref.make(0);
  const takeovers = yield* Ref.make(0);
  if (input.describesItselfAfter !== undefined)
    yield* Ref.set(described, true).pipe(
      Effect.delay(input.describesItselfAfter),
      Effect.forkChild,
    );
  if (input.releasesOnItsOwnAfter !== undefined)
    yield* Ref.set(held, false).pipe(Effect.delay(input.releasesOnItsOwnAfter), Effect.forkChild);
  const claim = claimHostLease({
    acquire: Ref.get(held).pipe(Effect.map((busy) => (busy ? null : "lease"))),
    holder: Ref.get(described).pipe(
      Effect.map((known): HostLeaseHolder => (known ? input.holder : { kind: "unknown" })),
    ),
    beginTakeover: Ref.update(takeovers, (count) => count + 1),
    requestStop: () =>
      Ref.update(stops, (count) => count + 1).pipe(
        Effect.andThen(
          input.releasesAfterStop === null
            ? Effect.void
            : Ref.set(held, false).pipe(Effect.delay(input.releasesAfterStop), Effect.forkChild),
        ),
        Effect.asVoid,
      ),
  });
  return { claim, stops: Ref.get(stops), takeovers: Ref.get(takeovers) };
});

describe("Desktop's claim on its Profile's Host lease", () => {
  it.effect("takes a free lease without asking anyone to stop", () =>
    Effect.gen(function* () {
      const lease = yield* profile({ held: false, holder: background, releasesAfterStop: null });
      expect(yield* lease.claim).toEqual({ lease: "lease", tookOver: false });
      expect(yield* lease.stops).toBe(0);
      expect(yield* lease.takeovers).toBe(0);
    }),
  );

  it.effect("asks a background Host to stop once and takes over when it hands the lease back", () =>
    Effect.gen(function* () {
      const lease = yield* profile({
        held: true,
        holder: background,
        releasesAfterStop: "12 seconds",
      });
      const claiming = yield* lease.claim.pipe(Effect.forkChild);
      yield* TestClock.adjust("12 seconds");
      yield* TestClock.adjust(HOST_LEASE_POLL_INTERVAL);
      expect(yield* Fiber.join(claiming)).toEqual({ lease: "lease", tookOver: true });
      expect(yield* lease.stops).toBe(1);
      expect(yield* lease.takeovers).toBe(1);
    }),
  );

  it.effect(
    "fails after its budget, never running beside a background Host that keeps the lease",
    () =>
      Effect.gen(function* () {
        const lease = yield* profile({ held: true, holder: background, releasesAfterStop: null });
        const claiming = yield* Effect.flip(lease.claim).pipe(Effect.forkChild);
        yield* TestClock.adjust(Duration.subtract(HOST_TAKEOVER_BUDGET, HOST_LEASE_POLL_INTERVAL));
        expect(claiming.pollUnsafe()).toBeUndefined();
        yield* TestClock.adjust(Duration.sum(HOST_LEASE_POLL_INTERVAL, HOST_LEASE_POLL_INTERVAL));
        expect(yield* Fiber.join(claiming)).toMatchObject({
          _tag: "HostTakeoverError",
          reason: "background-agents-busy",
        });
        expect(yield* lease.stops).toBe(1);
      }),
  );

  it.effect("never stops a team Space's Host or an owner that does not describe itself", () =>
    Effect.gen(function* () {
      const team = yield* profile({
        held: true,
        holder: { kind: "space", instance: "b".repeat(32), pid: 7 },
        releasesAfterStop: "1 second",
      });
      expect(yield* Effect.flip(team.claim)).toMatchObject({ reason: "profile-owned-elsewhere" });
      expect(yield* team.stops).toBe(0);

      const silent = yield* profile({
        held: true,
        holder: { kind: "unknown" },
        releasesAfterStop: "1 second",
      });
      const claiming = yield* Effect.flip(silent.claim).pipe(Effect.forkChild);
      yield* TestClock.adjust(Duration.sum(HOST_HOLDER_IDENTIFY_GRACE, HOST_LEASE_POLL_INTERVAL));
      expect(yield* Fiber.join(claiming)).toMatchObject({ reason: "profile-owned-elsewhere" });
      expect(yield* silent.stops).toBe(0);
      expect(yield* silent.takeovers).toBe(0);
    }),
  );

  it.effect("waits for a starting background Host to describe itself before stopping it", () =>
    Effect.gen(function* () {
      const lease = yield* profile({
        held: true,
        holder: background,
        describesItselfAfter: "1 second",
        releasesAfterStop: "2 seconds",
      });
      const claiming = yield* lease.claim.pipe(Effect.forkChild);
      yield* TestClock.adjust("1 second");
      yield* TestClock.adjust(HOST_LEASE_POLL_INTERVAL);
      expect(yield* lease.stops).toBe(1);
      yield* TestClock.adjust("2 seconds");
      yield* TestClock.adjust(HOST_LEASE_POLL_INTERVAL);
      expect(yield* Fiber.join(claiming)).toEqual({ lease: "lease", tookOver: true });
    }),
  );

  it.effect("takes a lease released while its holder was still unknown without a takeover", () =>
    Effect.gen(function* () {
      const lease = yield* profile({
        held: true,
        holder: { kind: "unknown" },
        releasesAfterStop: null,
        releasesOnItsOwnAfter: "1 second",
      });
      const claiming = yield* lease.claim.pipe(Effect.forkChild);
      yield* TestClock.adjust("1 second");
      yield* TestClock.adjust(HOST_LEASE_POLL_INTERVAL);
      expect(yield* Fiber.join(claiming)).toEqual({ lease: "lease", tookOver: false });
      expect(yield* lease.stops).toBe(0);
    }),
  );
});

describe("quitting with Keep Agents working after Nodex quits", () => {
  const quit = (
    reason: MainShutdownReason,
    overrides: Partial<Parameters<typeof handsOverOnQuit>[0]> = {},
  ) =>
    handsOverOnQuit({
      keepWorkingAfterQuit: true,
      supported: true,
      updateInstalling: false,
      reason,
      ...overrides,
    });

  test("hands the Profile over only when the person quits with the setting on", () => {
    expect(quit({ _tag: "UserQuit" })).toBe(true);
    expect(quit({ _tag: "UserQuit" }, { keepWorkingAfterQuit: false })).toBe(false);
    expect(quit({ _tag: "UserQuit" }, { supported: false })).toBe(false);
  });

  test("leaves restarts, updates and system signals to the next start", () => {
    expect(quit({ _tag: "UserQuit" }, { updateInstalling: true })).toBe(false);
    expect(quit({ _tag: "UpdateInstall" })).toBe(false);
    expect(quit({ _tag: "Signal", signal: "SIGTERM" })).toBe(false);
    expect(quit({ _tag: "RuntimeFatal" })).toBe(false);
    expect(quit({ _tag: "AuthorityDriftRelaunch" })).toBe(false);
  });
});

test("the background Host's job keeps the Agents' identity and never carries secrets", () => {
  expect(
    backgroundHostEnvironment(
      {
        HOME: "/Users/person",
        PATH: "/usr/bin:/bin",
        LANG: "en_US.UTF-8",
        LC_ALL: "en_US.UTF-8",
        CODEX_HOME: "/profiles/dev/codex",
        CLAUDE_CONFIG_DIR: "/profiles/dev/claude",
        XDG_CONFIG_HOME: "/profiles/dev/config",
        NODEX_CORE_EXECUTABLE: "/builds/nodex-core",
        NODEX_DEV_AGENT_RUNTIME_PROJECT_ROOT: "/profiles/dev/scripted-agent-runtime",
        NODEX_INTERNAL_ISOLATED_RUN_ID: "run",
        NODEX_GATEWAY_API_KEY: "secret",
        NODEX_APP_TOOLS_TOKEN: "secret",
        OPENAI_API_KEY: "secret",
        GITHUB_TOKEN: "secret",
        DATABASE_URL: "postgres://person:secret@db",
        NODE_OPTIONS: "--require /tmp/inject.js",
        ELECTRON_RUN_AS_NODE: "0",
      },
      "/profiles/dev",
    ),
  ).toEqual({
    HOME: "/Users/person",
    PATH: "/usr/bin:/bin",
    LANG: "en_US.UTF-8",
    LC_ALL: "en_US.UTF-8",
    CODEX_HOME: "/profiles/dev/codex",
    CLAUDE_CONFIG_DIR: "/profiles/dev/claude",
    XDG_CONFIG_HOME: "/profiles/dev/config",
    NODEX_CORE_EXECUTABLE: "/builds/nodex-core",
    NODEX_DEV_AGENT_RUNTIME_PROJECT_ROOT: "/profiles/dev/scripted-agent-runtime",
    NODEX_HOME: "/profiles/dev",
    ELECTRON_RUN_AS_NODE: "1",
    NODE_USE_ENV_PROXY: "1",
  });
});
