import { fail } from "../../host/automation-application/AutomationExecutionError";
import { assert, it } from "@effect/vitest";
import { subscribeToBackendLogs, type BackendLogEntry } from "../logging/logger";
import * as Context from "effect/Context";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import type { Automation } from "../../shared/types";
import {
  AutomationApplication,
  type Automations,
  type AutomationReminders,
  type AutomationRuns,
} from "../../host/automation-application/AutomationApplication";
import {
  AutomationExecution,
  AutomationExecutionError,
} from "../../host/automation-application/AutomationExecution";
import {
  InboxApplication,
  InboxApplicationError,
} from "../../host/inbox-application/InboxApplication";
import {
  CodexApplicationEventHub,
  type CodexApplicationEvent,
} from "../codex-application/CodexApplicationEventHub";
import { CoreModuleResponseError } from "../core-client/core-client";
import { CoreAuthority, type CoreAuthorityState } from "../core-runtime/CoreAuthority";
import { coreRuntimeError } from "../core-runtime/CoreRuntimeError";
import {
  StoreAdministration,
  StoreAdministrationError,
  type StoreMaintenanceInput,
} from "../core-runtime/StoreAdministration";
import {
  ElectronDesktop,
  type ElectronNotificationInput,
} from "../platform/electron/ElectronDesktop";
import {
  ApplicationSettings,
  type ApplicationSettingsSnapshot,
} from "../settings/ApplicationSettings";
import { AutomationRetryError, type AutomationRunContext } from "./ClockAutomationPolicy";
import {
  ReminderSchedulerRuntime,
  live as reminderSchedulerLive,
} from "./ReminderSchedulerRuntime";
import { ClockAutomationRuntime, live as scheduledAutomationLive } from "./ClockAutomationRuntime";
import {
  StoreAdministrationSchedulerRuntime,
  live as storeAdministrationSchedulerLive,
  type StoreAdministrationSchedulerTiming,
} from "./StoreAdministrationSchedulerRuntime";

const reminderClaim = {
  leaseId: "reminder-lease:1",
  projectId: "project:one",
  pageId: "page:one",
  occurrenceStart: Date.parse("2026-07-20T01:00:00.000Z"),
  reminderOffsetMinutes: 30,
  dueAt: Date.parse("2026-07-20T00:30:00.000Z"),
  title: "Planning session",
  attempt: 1,
  expiresAt: Date.parse("2026-07-20T00:32:00.000Z"),
};

const automationDefinition = (id: string, kind: "cron" | "heartbeat" = "cron"): Automation => ({
  id,
  automationRevision: 1,
  scope: { kind: "space" },
  ownerMemberId: "member:owner",
  conditionText: "On the clock",
  projectId: null,
  targetSessionId: kind === "heartbeat" ? "session-follow-up" : null,
  notificationPolicy: "when_reported",
  readiness: null,
  mode: "run",
  runbookPageId: null,
  runbookTitle: null,
  maintainedPageId: null,
  maintainedPageTitle: null,
  heldDecision: null,
  kind,
  status: "ACTIVE",
  name: id,
  prompt: "Run.",
  trigger: { kind: "clock", rrule: "FREQ=MINUTELY;INTERVAL=5", timezone: "UTC", nextRunAt: 100 },
  model: null,
  reasoningEffort: null,
  serviceTier: null,
  backendBinding: { driver: "codex", instanceId: "codex" },
  cwds: kind === "heartbeat" ? [] : ["/repo/project"],
  executionEnvironment: kind === "heartbeat" ? "local" : "worktree",
  localEnvironmentConfigPath: null,
  lastRunAt: null,
  createdAt: 1,
  updatedAt: 1,
});

const automationClaim = (id: string) => ({
  leaseId: `lease:${id}`,
  dispatchId: `dispatch:${id}`,
  purpose: "run" as const,
  trigger: "schedule" as const,
  scriptRecords: [],
  admission: null,
  automationRevision: 1,
  scheduledFor: 100,
  attempt: 1,
  expiresAt: 200,
  definition: automationDefinition(id),
});

const defaultAutomation = (input?: {
  readonly automations?: Partial<Automations>;
  readonly reminders?: Partial<AutomationReminders>;
  readonly runs?: Partial<AutomationRuns>;
}): AutomationApplication["Service"] =>
  AutomationApplication.of({
    automations: {
      scriptTriggers: Effect.succeed([]),
      recordScriptCheck: () => Effect.die("unused"),
      history: () => Effect.die("unused"),
      attention: Effect.die("unused"),
      setArchived: () => Effect.die("unused"),
      listWindow: () => Effect.die("unused"),
      list: () => Effect.die("unused"),
      get: () => Effect.die("unused"),
      getForExecution: () => Effect.die("unused"),
      create: () => Effect.die("unused"),
      importDefinition: () => Effect.die("unused"),
      update: () => Effect.die("unused"),
      delete: () => Effect.die("unused"),
      dispatchNow: () => Effect.die("unused"),
      reschedule: () => Effect.die("unused"),
      planDue: Effect.succeed({
        dueNow: true,
        nextWakeAt: 100,
        workToken: "automations:due",
      }),
      claimDue: () => Effect.succeed([]),
      completeLease: () => Effect.void,
      failLease: () => Effect.succeed(null),
      ...input?.automations,
    },
    runs: {
      settleInterrupted: Effect.succeed(0),
      get: () => Effect.die("unused"),
      begin: () => Effect.die("unused"),
      recordHistorical: () => Effect.die("unused"),
      bindSession: () => Effect.die("unused"),
      setSessionTitle: () => Effect.die("unused"),
      settle: () => Effect.die("unused"),
      setReadState: () => Effect.die("unused"),
      delete: () => Effect.die("unused"),
      ...input?.runs,
    },

    occurrences: {} as AutomationApplication["Service"]["occurrences"],
    reminders: {
      snooze: () => Effect.void,
      planDue: Effect.succeed({ dueNow: true, nextWakeAt: 100, workToken: "reminders:due" }),
      claimDue: () => Effect.succeed([]),
      completeLease: () => Effect.void,
      failLease: () => Effect.void,
      ...input?.reminders,
    },
  });

const defaultAdministration = (): StoreAdministration["Service"] =>
  StoreAdministration.of({
    listBackups: Effect.succeed([]),
    backupCapacity: Effect.succeed({
      availableBytes: 1_000_000,
      estimatedNextBackupBytes: 120,
      safetyMarginBytes: 512,
      totalReadyBytes: 0,
      manualReadyBytes: 0,
      automaticReadyBytes: 0,
      canCreate: true,
    }),
    snapshotStorageOptimization: Effect.succeed({
      optimizing: false,
      commitHead: 0,
      replayFloor: 0,
      pendingCommitMetadata: 0,
      pendingReceiptMetadata: 0,
      retainedCommitCount: 0,
      retainedDeliveryBytes: 0,
      retainedReceiptCount: 0,
      retainedReceiptBytes: 0,
      receiptFloorAt: null,
      lastPrunedCommit: 0,
      freelistPages: 0,
      reclaimableBytes: 0,
    }),
    createBackup: () =>
      Effect.succeed({
        version: 2,
        id: "backup:auto",
        createdAt: "2026-07-19T20:00:00.000Z",
        trigger: "auto",
        label: null,
        includesAssets: true,
        dbBytes: 100,
        assetsBytes: 20,
        totalBytes: 120,
      }),
    startBackup: () => Effect.die("unused"),
    backupJob: () => Effect.succeed(null),
    cancelBackup: () => Effect.die("unused"),
    deleteBackup: () => Effect.die("unused"),
    restoreBackup: () => Effect.die("unused"),
    pruneBackups: () => Effect.void,
    planMaintenance: (input) =>
      Effect.succeed({
        dueTasks: input.tasks,
        nextWakeAt: null,
        workToken: `maintenance:${input.tasks.join(",")}`,
      }),
    runMaintenance: () => Effect.void,
    requestErasure: Effect.void,
    erasureRequests: Stream.empty,
  });

const waitUntil = (label: string, predicate: () => boolean): Effect.Effect<void> =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (predicate()) return;
      yield* Effect.promise(() => new Promise<void>((resolve) => setImmediate(resolve)));
    }
    return yield* Effect.die(new Error(`Timed out waiting for ${label}`));
  });

const buildHarness = (input: {
  readonly automationEvents?: Stream.Stream<CodexApplicationEvent>;
  readonly automation?: AutomationApplication["Service"];
  readonly holdAutomationDecision?: InboxApplication["Service"]["holdAutomationDecision"];
  readonly administration?: StoreAdministration["Service"];
  readonly executeScheduled?: (
    automation: Automation,
    context: AutomationRunContext,
  ) => Effect.Effect<void, AutomationExecutionError>;
  readonly settled?: () => void;
  readonly readBlockRetentionCount?: () => number;
  readonly reminder?: {
    readonly intervalMs?: number;
    readonly maxPerTick?: number;
    readonly leaseDurationMs?: number;
    readonly retryDelayMs?: number;
  };
  readonly scheduled?: { readonly intervalMs?: number; readonly maxPerTick?: number };
  readonly storeTiming?: StoreAdministrationSchedulerTiming;
  readonly initialBackup?: {
    readonly autoEnabled: boolean;
    readonly intervalHours: number;
    readonly retentionCount: number;
    readonly retentionGiB: number;
  };
  readonly showNotification?: (notification: ElectronNotificationInput) => Effect.Effect<boolean>;
}) =>
  Effect.gen(function* () {
    const authorityState = yield* SubscriptionRef.make<CoreAuthorityState>({
      kind: "ready",
      generation: "generation-1",
    });
    const authority = CoreAuthority.of({
      identity: { profileId: "profile", libraryId: "library", storeEpoch: "epoch" },
      initialLaunch: {} as CoreAuthority["Service"]["initialLaunch"],
      state: authorityState,
      retry: Effect.void,
      requestRelaunch: Effect.void,
      failApplication: () => Effect.succeed(true),
    });
    const notifications: ElectronNotificationInput[] = [];
    let powerResume: Effect.Effect<void> | null = null;
    const desktop = ElectronDesktop.of({
      showNotification: (notification) => {
        notifications.push(notification);
        return input.showNotification?.(notification) ?? Effect.succeed(true);
      },
      onPowerEvent: (_event, handler) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            powerResume = handler;
          }),
          () =>
            Effect.sync(() => {
              powerResume = null;
            }),
        ),
    } as ElectronDesktop["Service"]);
    const scope = yield* Scope.make();
    const automation = input.automation ?? defaultAutomation();
    const automationLayer = Layer.succeed(AutomationApplication, automation);
    const executionLayer = Layer.succeed(
      AutomationExecution,
      AutomationExecution.of({
        prepareDefinition: () => Effect.die("unused"),
        runNow: () => Effect.die("unused"),
        executeClaimed: input.executeScheduled ?? (() => Effect.void),
        automationReadiness: () => Effect.die("unused"),
        withReadiness: () => Effect.die("unused"),
      }),
    );
    const openedProblems: string[] = [];
    const automationEventsLayer = Layer.succeed(
      CodexApplicationEventHub,
      CodexApplicationEventHub.of({
        events: input.automationEvents ?? Stream.empty,
        publish: (event) => {
          if (event.kind === "automationProblemOpened")
            openedProblems.push(event.value.automationId);
          if (
            event.kind === "codex" &&
            event.value.type === "automationRunsUpdated" &&
            event.value.event.reason === "settle"
          ) {
            input.settled?.();
          }
        },
      }),
    );
    const platformLayer = Layer.mergeAll(
      automationLayer,
      Layer.succeed(CoreAuthority, authority),
      Layer.succeed(ElectronDesktop, desktop),
    );
    const reminderContext = yield* Layer.buildWithScope(
      reminderSchedulerLive(input.reminder ?? {}).pipe(Layer.provide(platformLayer)),
      scope,
    );
    const scheduledContext = yield* Layer.buildWithScope(
      scheduledAutomationLive(input.scheduled ?? {}).pipe(
        Layer.provide(
          Layer.mergeAll(
            automationLayer,
            executionLayer,
            Layer.succeed(InboxApplication, {
              holdAutomationDecision: input.holdAutomationDecision ?? (() => Effect.void),
            } as unknown as InboxApplication["Service"]),
            automationEventsLayer,
            Layer.succeed(CoreAuthority, authority),
          ),
        ),
      ),
      scope,
    );
    const storeContext = yield* Layer.buildWithScope(
      storeAdministrationSchedulerLive({
        timing: input.storeTiming,
      }).pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(CoreAuthority, authority),
            Layer.succeed(StoreAdministration, input.administration ?? defaultAdministration()),
            Layer.succeed(
              ApplicationSettings,
              ApplicationSettings.of({
                miniSettingsChanges: Stream.empty,
                miniVisibilityChanges: Stream.empty,
                terminalShellSettingsChanges: Stream.empty,
                modelPolicyChanges: Stream.never,
                usageMeterSettingsChanges: Stream.empty,
                composerPredictionSettingsChanges: Stream.empty,
                inboxSettingsChanges: Stream.empty,
                snoozeOptionsChanges: Stream.empty,
                threadNotificationSettingsChanges: Stream.never,
                telemetrySettingsChanges: Stream.empty,
                linkOpeningSettingsChanges: Stream.empty,
                fetchLinkFavicons: Effect.succeed(true),
                linkFaviconSettingsChanges: Stream.empty,
                acpLaunchConfiguration: () => Effect.die("Unused ACP launch configuration"),
                providerKeySettingsChanges: Stream.empty,
                providerKeySecret: () => Effect.die("Unused API key"),
                agentProfileLaunchConfiguration: () => Effect.die("Unused Agent profile"),
                snapshot: () =>
                  Effect.succeed({
                    backup: input.initialBackup ?? {
                      autoEnabled: false,
                      intervalHours: 24,
                      retentionCount: 5,
                      retentionGiB: 32,
                    },
                    history: {
                      retentionCount: (input.readBlockRetentionCount ?? (() => 100))(),
                      envOverrides: { retentionCount: false },
                    },
                  } as ApplicationSettingsSnapshot),
                update: () => Effect.die("unused"),
              }),
            ),
          ),
        ),
      ),
      scope,
    );
    return {
      authorityState,
      openedProblems,
      notifications,
      powerResume: () => powerResume,
      reminders: Context.get(reminderContext, ReminderSchedulerRuntime),
      scheduled: Context.get(scheduledContext, ClockAutomationRuntime),
      store: Context.get(storeContext, StoreAdministrationSchedulerRuntime),
      scope,
    };
  });

it.effect("delivers reminder leases and routes notification actions through scoped callbacks", () =>
  Effect.gen(function* () {
    const completed: string[] = [];
    const snoozes: number[] = [];
    let claims = 0;
    let opened = 0;
    const automation = defaultAutomation({
      reminders: {
        claimDue: () =>
          Effect.sync(() => {
            claims += 1;
            return claims <= 2 ? [reminderClaim] : [];
          }),
        completeLease: (leaseId) => Effect.sync(() => completed.push(leaseId)).pipe(Effect.asVoid),
        snooze: ({ snoozeMinutes }) =>
          Effect.sync(() => snoozes.push(snoozeMinutes)).pipe(Effect.asVoid),
      },
    });
    const harness = yield* buildHarness({ automation });

    yield* harness.reminders.activate({
      openReminder: () => {
        opened += 1;
      },
    });
    yield* waitUntil("initial reminder", () => harness.notifications.length === 1);
    assert.deepEqual(completed, ["reminder-lease:1"]);
    assert.deepEqual(harness.notifications[0]?.actions, ["Snooze 10m", "Snooze 1h"]);

    yield* harness.notifications[0]?.onClick ?? Effect.void;
    yield* harness.notifications[0]?.onAction?.(0) ?? Effect.void;
    yield* waitUntil("reminder snooze", () => snoozes.length === 1);
    assert.strictEqual(opened, 1);
    assert.deepEqual(snoozes, [10]);

    const powerResume = harness.powerResume();
    assert.isNotNull(powerResume);
    yield* powerResume ?? Effect.void;
    yield* waitUntil("resume reminder", () => harness.notifications.length === 2);
    yield* Scope.close(harness.scope, Exit.void);
    assert.isNull(harness.powerResume());
  }),
);

it.effect("retains a reminder for retry when system authorization prevents presentation", () =>
  Effect.gen(function* () {
    const failures: string[] = [];
    const completed: string[] = [];
    let claims = 0;
    const automation = defaultAutomation({
      reminders: {
        claimDue: () => Effect.sync(() => (claims++ === 0 ? [reminderClaim] : [])),
        failLease: (leaseId, _delay, reason) =>
          Effect.sync(() => {
            failures.push(`${leaseId}:${reason}`);
          }),
        completeLease: (leaseId) =>
          Effect.sync(() => {
            completed.push(leaseId);
          }),
      },
    });
    const harness = yield* buildHarness({
      automation,
      showNotification: () => Effect.succeed(false),
    });
    yield* harness.reminders.activate({ openReminder: () => undefined });
    yield* waitUntil("unavailable notification deferral", () => failures.length === 1);
    assert.deepEqual(failures, ["reminder-lease:1:notification_failed"]);
    assert.deepEqual(completed, []);
    yield* Scope.close(harness.scope, Exit.void);
  }),
);

it.effect("keeps idle scheduler probes read-only", () =>
  Effect.gen(function* () {
    let definitionPlans = 0;
    let reminderPlans = 0;
    let claims = 0;
    const automation = defaultAutomation({
      automations: {
        planDue: Effect.sync(() => {
          definitionPlans += 1;
          return { dueNow: false, nextWakeAt: null, workToken: null };
        }),
        claimDue: () => Effect.sync(() => void (claims += 1)).pipe(Effect.as([])),
      },
      reminders: {
        planDue: Effect.sync(() => {
          reminderPlans += 1;
          return { dueNow: false, nextWakeAt: null, workToken: null };
        }),
        claimDue: () => Effect.sync(() => void (claims += 1)).pipe(Effect.as([])),
      },
    });
    const harness = yield* buildHarness({
      automation,
      reminder: { intervalMs: 1 },
      scheduled: { intervalMs: 1 },
    });
    yield* harness.reminders.activate({ openReminder: () => undefined });
    yield* harness.scheduled.activate;
    yield* waitUntil("idle due-work probes", () => definitionPlans >= 1 && reminderPlans >= 1);
    assert.strictEqual(claims, 0);
    yield* Scope.close(harness.scope, Exit.void);
  }),
);

it.effect("defers reminder claims when Core authority is lost during the claim", () =>
  Effect.gen(function* () {
    const failed: Array<{ leaseId: string; delay: number; reason: string }> = [];
    let resolveClaims: ((claims: (typeof reminderClaim)[]) => void) | null = null;
    const automation = defaultAutomation({
      reminders: {
        claimDue: () =>
          Effect.promise(
            () =>
              new Promise<(typeof reminderClaim)[]>((resolve) => {
                resolveClaims = resolve;
              }),
          ),
        failLease: (leaseId, delay, reason) =>
          Effect.sync(() => failed.push({ leaseId, delay: delay ?? 0, reason })).pipe(
            Effect.asVoid,
          ),
      },
    });
    const harness = yield* buildHarness({
      automation,
      reminder: { retryDelayMs: 9_000 },
    });
    yield* harness.reminders.activate({ openReminder: () => undefined });
    yield* waitUntil("reminder claim admission", () => resolveClaims !== null);

    yield* SubscriptionRef.set(harness.authorityState, {
      kind: "recovering",
      attempt: 1,
      previousGeneration: "generation-1",
    });
    const releaseClaims = resolveClaims as ((claims: (typeof reminderClaim)[]) => void) | null;
    releaseClaims?.([reminderClaim]);
    yield* waitUntil("reminder deferral", () => failed.length === 1);
    assert.deepEqual(failed, [
      { leaseId: "reminder-lease:1", delay: 9_000, reason: "core_authority_unavailable" },
    ]);
    assert.deepEqual(harness.notifications, []);
    yield* Scope.close(harness.scope, Exit.void);
  }),
);

it.effect("settles scheduled claims once and preserves explicit retry intent", () =>
  Effect.gen(function* () {
    const completed: string[] = [];
    const failed: Array<{ leaseId: string; delay: number | null; reason: string }> = [];
    let claimCalls = 0;
    let settlementRuns = 0;
    const automation = defaultAutomation({
      runs: {
        settleInterrupted: Effect.succeed(1),
      },
      automations: {
        claimDue: () =>
          Effect.sync(() => {
            claimCalls += 1;
            return claimCalls > 1 ? [] : ["complete", "retry", "deferred"].map(automationClaim);
          }),
        completeLease: (leaseId) => Effect.sync(() => completed.push(leaseId)).pipe(Effect.asVoid),
        failLease: (leaseId, delay, reason) =>
          Effect.sync(() => failed.push({ leaseId, delay, reason: reason.code })).pipe(
            Effect.as(null),
          ),
      },
    });
    const harness = yield* buildHarness({
      automation,
      settled: () => {
        settlementRuns += 1;
      },
      executeScheduled: (item) => {
        if (item.id === "retry") {
          return Effect.fail(
            new AutomationExecutionError({
              message: "deferred",
              failure: fail("interrupted").failure,
              cause: new AutomationRetryError(
                "Renderer owner is unavailable",
                60_000,
                "renderer_owner_unavailable",
              ),
            }),
          );
        }
        if (item.id === "deferred") {
          return Effect.fail(
            new AutomationExecutionError({
              message: "deferred",
              failure: fail("interrupted").failure,
              cause: new AutomationRetryError(
                "Heartbeat automations are disabled",
                null,
                "heartbeat_disabled",
              ),
            }),
          );
        }
        return Effect.void;
      },
    });
    yield* harness.scheduled.activate;
    yield* waitUntil("scheduled claim settlement", () => completed.length + failed.length === 3);

    assert.deepEqual(completed, ["lease:complete"]);
    assert.deepEqual(failed, [
      { leaseId: "lease:retry", delay: 60_000, reason: "interrupted" },
      { leaseId: "lease:deferred", delay: null, reason: "interrupted" },
    ]);
    assert.strictEqual(settlementRuns, 1);

    yield* SubscriptionRef.set(harness.authorityState, {
      kind: "recovering",
      attempt: 1,
      previousGeneration: "generation-1",
    });
    yield* SubscriptionRef.set(harness.authorityState, {
      kind: "ready",
      generation: "generation-2",
    });
    yield* waitUntil("recovery tick", () => claimCalls === 2);
    assert.strictEqual(settlementRuns, 1);
    yield* Scope.close(harness.scope, Exit.void);
  }),
);

it.effect("hold leases retry only captures Core can still accept, without starting execution", () =>
  Effect.gen(function* () {
    const held: string[] = [];
    const failed: Array<{ leaseId: string; delay: number | null; code: string }> = [];
    let claimed = false;
    const refusal = (code: "overloaded" | "legacy_idempotency_unavailable", retryable: boolean) =>
      new InboxApplicationError({
        operation: "hold-automation-decision",
        message: code,
        cause: coreRuntimeError({
          operation: "workspace.apply",
          reason: "operation",
          retryable: false,
          cause: new CoreModuleResponseError({
            code,
            message: code,
            retryable,
            recovery: { kind: "none" },
          }),
        }),
      });
    const harness = yield* buildHarness({
      automation: defaultAutomation({
        automations: {
          claimDue: () =>
            Effect.sync(() => {
              if (claimed) return [];
              claimed = true;
              return ["hold", "busy", "refused"].map((id) => ({
                ...automationClaim(id),
                purpose: "hold" as const,
              }));
            }),
          completeLease: () =>
            Effect.die("Core settles successful hold leases with their messages"),
          failLease: (leaseId, delay, failure) =>
            Effect.sync(() => {
              failed.push({ leaseId, delay, code: failure.code });
              return null;
            }),
        },
      }),
      executeScheduled: () => Effect.die("A hold lease must not execute"),
      holdAutomationDecision: (claim) => {
        if (claim.dispatchId === "dispatch:busy") return Effect.fail(refusal("overloaded", true));
        // A refusal Core will repeat forever settles the occurrence, which opens its Problem.
        if (claim.dispatchId === "dispatch:refused")
          return Effect.fail(refusal("legacy_idempotency_unavailable", false));
        return Effect.sync(() => {
          held.push(claim.dispatchId);
        });
      },
    });
    yield* harness.scheduled.activate;
    yield* waitUntil("hold settlement", () => held.length + failed.length === 3);
    assert.deepEqual(held, ["dispatch:hold"]);
    assert.sameDeepMembers(failed, [
      { leaseId: "lease:busy", delay: 30_000, code: "unknown" },
      { leaseId: "lease:refused", delay: null, code: "unknown" },
    ]);
    yield* Scope.close(harness.scope, Exit.void);
  }),
);

it.effect("logs the actionable reason when a scheduled Inbox hold fails validation", () =>
  Effect.gen(function* () {
    const logs: BackendLogEntry[] = [];
    const unsubscribe = subscribeToBackendLogs(
      (entry) => {
        if (entry.component === "clock-automation-runtime") logs.push(entry);
      },
      { level: "warn" },
    );
    yield* Effect.addFinalizer(() => Effect.sync(unsubscribe));
    let claimed = false;
    const failures: string[] = [];
    const harness = yield* buildHarness({
      automation: defaultAutomation({
        automations: {
          claimDue: () =>
            Effect.sync(() => {
              if (claimed) return [];
              claimed = true;
              return [{ ...automationClaim("validation"), purpose: "hold" as const }];
            }),
          failLease: (_leaseId, _delay, reason) =>
            Effect.sync(() => {
              failures.push(reason.detail ?? reason.code);
              return null;
            }),
        },
      }),
      holdAutomationDecision: () =>
        Effect.fail(
          new InboxApplicationError({
            operation: "hold",
            message: "Inbox title must be at most 200 characters",
            cause: null,
          }),
        ),
    });
    yield* harness.scheduled.activate;
    yield* waitUntil("hold failure logged", () => logs.length > 0);
    assert.equal(logs[0]?.reason, "Inbox title must be at most 200 characters");
    assert.deepEqual(failures, ["Inbox title must be at most 200 characters"]);
    yield* Scope.close(harness.scope, Exit.void);
  }),
);

it.effect("two failed leases publish one Problem for the reviewed Automation", () =>
  Effect.gen(function* () {
    let claimed = false;
    const failures: string[] = [];
    const admission = {
      pageId: "reviewed",
      prompt: "Reviewed instructions",
      admittedAt: 100,
      agent: null,
    };
    const harness = yield* buildHarness({
      automation: defaultAutomation({
        automations: {
          claimDue: () =>
            Effect.sync(() => {
              if (claimed) return [];
              claimed = true;
              return [
                { ...automationClaim("admitted"), admission },
                { ...automationClaim("admitted"), leaseId: "second" },
              ];
            }),
          failLease: (_leaseId, _delay, failure) =>
            Effect.sync(() => {
              failures.push(failure.code);
              return failures.length === 1 ? { automation_id: "admitted", problem_id: "p" } : null;
            }),
        },
      }),
      executeScheduled: (_definition, context) => {
        if (context.leaseId !== "second") assert.deepEqual(context.admission, admission);
        return Effect.fail(fail("model_off", { agent: "Codex", model: "Test" }));
      },
    });
    yield* harness.scheduled.activate;
    yield* waitUntil(
      "admitted failure",
      () => failures.length === 2 && harness.openedProblems.length > 0,
    );
    assert.deepEqual(failures, ["model_off", "model_off"]);
    assert.deepEqual(harness.openedProblems, ["admitted"]);
    yield* Scope.close(harness.scope, Exit.void);
  }),
);

it.effect("skips overlapping scheduled ticks while a claimed run is active", () =>
  Effect.gen(function* () {
    let claimCalls = 0;
    let completions = 0;
    let releaseRun: (() => void) | null = null;
    let shouldBlock = true;
    const automation = defaultAutomation({
      automations: {
        claimDue: () =>
          Effect.sync(() => {
            claimCalls += 1;
            return [{ ...automationClaim("slow"), leaseId: `lease:${claimCalls}` }];
          }),
        completeLease: () => Effect.sync(() => void (completions += 1)),
      },
    });
    const harness = yield* buildHarness({
      automation,
      executeScheduled: () => {
        if (!shouldBlock) return Effect.void;
        return Effect.callback<void>((resume) => {
          releaseRun = () => {
            shouldBlock = false;
            resume(Effect.void);
          };
        });
      },
    });
    yield* harness.scheduled.activate;
    yield* waitUntil("active scheduled run", () => releaseRun !== null);

    yield* harness.scheduled.setHeartbeatAutomationsEnabled(true);
    assert.strictEqual(claimCalls, 1);
    const completeRun = releaseRun as (() => void) | null;
    completeRun?.();
    yield* waitUntil("first scheduled completion", () => completions === 1);
    yield* harness.scheduled.setHeartbeatAutomationsEnabled(true);
    yield* waitUntil("second scheduled tick", () => claimCalls === 2);
    yield* Scope.close(harness.scope, Exit.void);
  }),
);

it.effect("returns an admitted automation lease when its Main Scope closes", () =>
  Effect.gen(function* () {
    const failures: Array<{ leaseId: string; reason: string }> = [];
    let runStarted = false;
    let runInterrupted = false;
    const automation = defaultAutomation({
      automations: {
        claimDue: () =>
          Effect.succeed([{ ...automationClaim("shutdown"), leaseId: "lease:shutdown" }]),
        failLease: (leaseId, _delay, reason) =>
          Effect.sync(() => failures.push({ leaseId, reason: reason.code })).pipe(Effect.as(null)),
      },
    });
    const harness = yield* buildHarness({
      automation,
      executeScheduled: () =>
        Effect.sync(() => {
          runStarted = true;
        }).pipe(
          Effect.andThen(Effect.never),
          Effect.onInterrupt(() =>
            Effect.sync(() => {
              runInterrupted = true;
            }),
          ),
        ),
    });
    yield* harness.scheduled.activate;
    yield* waitUntil("scheduled shutdown run", () => runStarted);

    yield* Scope.close(harness.scope, Exit.void);
    assert.isTrue(runInterrupted);
    assert.deepEqual(failures, [{ leaseId: "lease:shutdown", reason: "interrupted" }]);
  }),
);

it.effect("projects heartbeat state with a TestClock-owned freshness deadline", () =>
  Effect.gen(function* () {
    const contexts: AutomationRunContext[] = [];
    const automation = defaultAutomation({
      automations: {
        claimDue: () =>
          Effect.succeed([
            {
              ...automationClaim("heartbeat"),
              leaseId: "lease:heartbeat",
              definition: automationDefinition("heartbeat", "heartbeat"),
            },
          ]),
      },
    });
    const harness = yield* buildHarness({
      automation,
      executeScheduled: (_item, context) =>
        Effect.sync(() => {
          contexts.push(context);
        }),
    });
    yield* harness.scheduled.activate;
    yield* waitUntil("initial heartbeat context", () => contexts.length === 1);
    assert.isFalse(contexts[0]?.heartbeat?.automationsEnabled ?? true);

    yield* harness.scheduled.setHeartbeatThreadRendererState({
      sessionId: "session-follow-up",
      rendererClientId: "renderer-owner",
      streamRole: "owner",
      isEligible: true,
      reason: null,
      collaborationMode: "plan",
    });
    yield* harness.scheduled.setHeartbeatAutomationsEnabled(true);
    yield* waitUntil("enabled heartbeat context", () => contexts.length >= 2);
    const enabled = contexts.at(-1)?.heartbeat;
    assert.isTrue(enabled?.automationsEnabled ?? false);
    assert.isTrue(enabled?.rendererState?.isEligible ?? false);
    assert.strictEqual(enabled?.collaborationMode, "plan");

    const beforeExpiryTick = contexts.length;
    yield* TestClock.adjust("121 seconds");
    yield* harness.scheduled.setHeartbeatAutomationsEnabled(true);
    yield* waitUntil("expired heartbeat context", () => contexts.length > beforeExpiryTick);
    const stale = contexts.at(-1)?.heartbeat;
    assert.isNull(stale?.rendererState ?? null);
    assert.strictEqual(stale?.collaborationMode, "plan");
    yield* Scope.close(harness.scope, Exit.void);
  }),
);

it.effect("replaces backup schedules and runs semantic maintenance lanes", () =>
  Effect.gen(function* () {
    const backups: string[] = [];
    const prunes: Array<readonly [number, number]> = [];
    const maintenance: unknown[] = [];
    let retentionCount = 17;
    const administration = {
      ...defaultAdministration(),
      createBackup: (input?: Parameters<StoreAdministration["Service"]["createBackup"]>[0]) =>
        Effect.sync(() => backups.push("auto")).pipe(
          Effect.andThen(defaultAdministration().createBackup(input)),
        ),
      pruneBackups: (count: number, bytes: number) =>
        Effect.sync(() => prunes.push([count, bytes])),
      runMaintenance: (input: StoreMaintenanceInput) => Effect.sync(() => maintenance.push(input)),
    } satisfies StoreAdministration["Service"];
    const harness = yield* buildHarness({
      administration,
      readBlockRetentionCount: () => retentionCount,
      storeTiming: {
        maintenance: {
          operational: { initial: 40, interval: 10 * 60_000 },
          revision: { initial: 10, interval: 10 * 60_000 },
          document: { initial: 20, interval: 10 * 60_000 },
          block: { initial: 30, interval: 10 * 60_000 },
        },
      },
    });
    yield* harness.store.activate;
    yield* harness.store.configureBackup({
      autoEnabled: true,
      intervalHours: 1,
      retentionCount: 4,
      retentionGiB: 12,
    });

    yield* TestClock.adjust(10);
    yield* Effect.yieldNow;
    yield* TestClock.adjust(10);
    yield* Effect.yieldNow;
    retentionCount = 3;
    yield* TestClock.adjust(10);
    yield* Effect.yieldNow;
    assert.deepEqual(maintenance.slice(0, 3), [
      {
        tasks: ["document_revision_finalize"],
        workToken: "maintenance:document_revision_finalize",
      },
      {
        tasks: ["document_compaction", "history_retention"],
        workToken: "maintenance:document_compaction,history_retention",
      },
      {
        tasks: ["block_retention"],
        blockRetentionCount: 3,
        workToken: "maintenance:block_retention",
      },
    ]);

    yield* TestClock.adjust("1 hour");
    yield* Effect.yieldNow;
    assert.deepEqual(backups, ["auto"]);
    assert.deepEqual(prunes, [[4, 12 * 1024 * 1024 * 1024]]);

    yield* harness.store.configureBackup({
      autoEnabled: false,
      intervalHours: 1,
      retentionCount: 4,
      retentionGiB: 12,
    });
    yield* TestClock.adjust("2 hours");
    assert.deepEqual(backups, ["auto"]);
    yield* Scope.close(harness.scope, Exit.void);
  }),
);

it.effect("serializes maintenance lanes and interrupts every schedule on Scope close", () =>
  Effect.gen(function* () {
    let runs = 0;
    const release = yield* Deferred.make<void>();
    const administration = {
      ...defaultAdministration(),
      runMaintenance: () =>
        Effect.sync(() => {
          runs += 1;
        }).pipe(Effect.andThen(Deferred.await(release))),
    } satisfies StoreAdministration["Service"];
    const harness = yield* buildHarness({
      administration,
      storeTiming: {
        maintenance: {
          revision: { initial: 1, interval: 10 },
          document: { initial: 1, interval: 10 },
          block: { initial: 1, interval: 10 },
        },
      },
    });
    yield* harness.store.activate;
    yield* TestClock.adjust(1);
    yield* waitUntil("one maintenance lane", () => runs === 1);
    yield* TestClock.adjust(100);
    assert.strictEqual(runs, 1);

    yield* Scope.close(harness.scope, Exit.void);
    yield* TestClock.adjust("1 day");
    assert.strictEqual(runs, 1);
  }),
);

it.effect("queues contending maintenance lanes fairly without dropping a due pass", () =>
  Effect.gen(function* () {
    const releaseDocument = yield* Deferred.make<void>();
    let documentRuns = 0;
    let operationalRuns = 0;
    const administration = {
      ...defaultAdministration(),
      runMaintenance: (input: StoreMaintenanceInput) => {
        if (input.tasks.includes("document_compaction")) {
          return Effect.sync(() => {
            documentRuns += 1;
          }).pipe(Effect.andThen(Deferred.await(releaseDocument)));
        }
        if (input.tasks.includes("operational_journal")) {
          return Effect.sync(() => {
            operationalRuns += 1;
          });
        }
        return Effect.void;
      },
    } satisfies StoreAdministration["Service"];
    const harness = yield* buildHarness({
      administration,
      storeTiming: {
        maintenance: {
          document: { initial: 1, interval: 10_000 },
          operational: { initial: 2, interval: 250, idleInterval: 1_000 },
          revision: { initial: 10_000, interval: 10_000 },
          block: { initial: 10_000, interval: 10_000 },
        },
      },
    });
    yield* harness.store.activate;
    yield* TestClock.adjust(1);
    yield* waitUntil("document maintenance lock", () => documentRuns === 1);
    yield* TestClock.adjust(1);
    yield* Effect.yieldNow;
    assert.strictEqual(operationalRuns, 0);

    yield* Deferred.succeed(releaseDocument, undefined);
    yield* waitUntil("queued operational maintenance", () => operationalRuns === 1);

    yield* Scope.close(harness.scope, Exit.void);
  }),
);

it.effect("replans maintenance at its active cadence after stale Core evidence", () =>
  Effect.gen(function* () {
    let operationalRuns = 0;
    const administration = {
      ...defaultAdministration(),
      runMaintenance: (input: StoreMaintenanceInput) => {
        if (!input.tasks.includes("operational_journal")) return Effect.void;
        operationalRuns += 1;
        if (operationalRuns > 2) return Effect.void;
        const responseError = new CoreModuleResponseError({
          code: operationalRuns === 1 ? "conflict" : "revision_conflict",
          message: "Store maintenance evidence is stale; plan maintenance again",
          retryable: true,
          recovery: { kind: "none" },
        });
        return Effect.fail(
          new StoreAdministrationError({
            operation: "run-maintenance",
            cause:
              operationalRuns === 1
                ? coreRuntimeError({
                    operation: "administration.apply",
                    reason: "operation",
                    retryable: false,
                    cause: responseError,
                  })
                : responseError,
          }),
        );
      },
    } satisfies StoreAdministration["Service"];
    const harness = yield* buildHarness({
      administration,
      storeTiming: {
        maintenance: {
          operational: { initial: 1, interval: 250, idleInterval: 1_000 },
          revision: { initial: 10_000, interval: 10_000 },
          document: { initial: 10_000, interval: 10_000 },
          block: { initial: 10_000, interval: 10_000 },
        },
      },
    });
    yield* harness.store.activate;
    yield* TestClock.adjust(1);
    yield* waitUntil("stale maintenance attempt", () => operationalRuns === 1);
    yield* TestClock.adjust(249);
    yield* Effect.yieldNow;
    assert.strictEqual(operationalRuns, 1);
    yield* TestClock.adjust(1);
    yield* waitUntil("maintenance replan", () => operationalRuns === 2);
    yield* TestClock.adjust(250);
    yield* waitUntil("maintenance evidence replan", () => operationalRuns === 3);

    yield* Scope.close(harness.scope, Exit.void);
  }),
);

it.effect("an erasure request wakes Block retention instead of waiting for its idle clock", () =>
  Effect.gen(function* () {
    const erasures = yield* PubSub.unbounded<void>();
    let blockPlans = 0;
    const administration = {
      ...defaultAdministration(),
      planMaintenance: (input: StoreMaintenanceInput) =>
        Effect.sync(() => {
          if (input.tasks.includes("block_retention")) blockPlans += 1;
          return { dueTasks: [], nextWakeAt: null, workToken: null };
        }),
      erasureRequests: Stream.fromPubSub(erasures),
    } satisfies StoreAdministration["Service"];
    const harness = yield* buildHarness({
      administration,
      storeTiming: {
        maintenance: {
          revision: { initial: 60_000, interval: 60_000 },
          operational: { initial: 60_000, interval: 60_000 },
          document: { initial: 60_000, interval: 60_000 },
          block: { initial: 1, interval: 250, idleInterval: 15 * 60_000 },
        },
      },
    });
    yield* harness.store.activate;
    yield* TestClock.adjust(1);
    yield* waitUntil("first Block retention plan", () => blockPlans === 1);
    yield* TestClock.adjust(1_000);
    yield* Effect.yieldNow;
    assert.strictEqual(blockPlans, 1);

    yield* PubSub.publish(erasures, undefined);
    yield* waitUntil("Block retention woken by erasure", () => blockPlans === 2);

    yield* Scope.close(harness.scope, Exit.void);
  }),
);

const automaticBackupSettings = {
  autoEnabled: true,
  intervalHours: 1,
  retentionCount: 5,
  retentionGiB: 32,
};
const backupOnlyTiming: StoreAdministrationSchedulerTiming = {
  maintenance: Object.fromEntries(
    ["revision", "operational", "document", "block"].map((lane) => [
      lane,
      { initial: 30 * 24 * 60 * 60_000, interval: 30 * 24 * 60 * 60_000 },
    ]),
  ),
};
const backupAt = (createdAt: number, trigger: "auto" | "manual" = "manual") => ({
  version: 2,
  id: `backup:${createdAt}`,
  createdAt: new Date(createdAt).toISOString(),
  trigger,
  label: null,
  includesAssets: true,
  dbBytes: 100,
  assetsBytes: 20,
  totalBytes: 120,
});

it.effect("schedules from the newest completed backup across restarts and manual captures", () =>
  Effect.gen(function* () {
    yield* TestClock.adjust("2 hours");
    const history = [backupAt(60 * 60_000), backupAt(90 * 60_000)];
    let attempts = 0;
    const administration = {
      ...defaultAdministration(),
      listBackups: Effect.sync(() => history),
      createBackup: () =>
        Effect.gen(function* () {
          attempts += 1;
          const backup = backupAt(yield* Clock.currentTimeMillis, "auto");
          history.push(backup);
          return backup;
        }),
    } satisfies StoreAdministration["Service"];
    const first = yield* buildHarness({
      administration,
      initialBackup: automaticBackupSettings,
      storeTiming: backupOnlyTiming,
    });
    yield* first.store.activate;
    yield* TestClock.adjust("10 minutes");
    assert.equal(attempts, 0);
    yield* Scope.close(first.scope, Exit.void);
    const second = yield* buildHarness({
      administration,
      initialBackup: automaticBackupSettings,
      storeTiming: backupOnlyTiming,
    });
    yield* second.store.activate;
    yield* TestClock.adjust(20 * 60_000 - 1);
    assert.equal(attempts, 0);
    yield* TestClock.adjust(1);
    assert.equal(attempts, 1);
    yield* TestClock.adjust("30 minutes");
    history.push(backupAt(yield* Clock.currentTimeMillis));
    yield* TestClock.adjust("30 minutes");
    assert.equal(attempts, 1);
    yield* TestClock.adjust("30 minutes");
    assert.equal(attempts, 2);
    yield* Scope.close(second.scope, Exit.void);
  }),
);

it.effect("catches up overdue backups one minute after Core becomes ready", () =>
  Effect.gen(function* () {
    yield* TestClock.adjust("2 hours");
    let attempts = 0;
    const administration = {
      ...defaultAdministration(),
      listBackups: Effect.succeed([backupAt(0)]),
      createBackup: () =>
        Effect.gen(function* () {
          attempts += 1;
          return backupAt(yield* Clock.currentTimeMillis, "auto");
        }),
    } satisfies StoreAdministration["Service"];
    const h = yield* buildHarness({
      administration,
      initialBackup: automaticBackupSettings,
      storeTiming: backupOnlyTiming,
    });
    yield* SubscriptionRef.set(h.authorityState, {
      kind: "recovering",
      attempt: 1,
      previousGeneration: "old",
    });
    yield* h.store.activate;
    yield* TestClock.adjust("1 minute");
    assert.equal(attempts, 0);
    yield* SubscriptionRef.set(h.authorityState, { kind: "ready", generation: "ready" });
    yield* TestClock.adjust(59_999);
    assert.equal(attempts, 0);
    yield* TestClock.adjust(1);
    assert.equal(attempts, 1);
    yield* Scope.close(h.scope, Exit.void);
  }),
);

it.effect("retries failed backups with exponential backoff capped at the configured interval", () =>
  Effect.gen(function* () {
    const times: number[] = [];
    let fail = true;
    const administration = {
      ...defaultAdministration(),
      createBackup: () =>
        Effect.gen(function* () {
          times.push(yield* Clock.currentTimeMillis);
          if (fail)
            return yield* new StoreAdministrationError({
              operation: "create-backup",
              cause: new Error("Disk unavailable"),
            });
          return backupAt(yield* Clock.currentTimeMillis, "auto");
        }),
    } satisfies StoreAdministration["Service"];
    const h = yield* buildHarness({
      administration,
      initialBackup: automaticBackupSettings,
      storeTiming: backupOnlyTiming,
    });
    yield* h.store.activate;
    yield* TestClock.adjust(60_000);
    assert.deepEqual(times, [60_000]);
    for (let retry = 0; retry < 12; retry += 1) {
      const delay = Math.min(60 * 60_000, 5_000 * 2 ** retry);
      yield* TestClock.adjust(delay - 1);
      assert.equal(times.length, retry + 1);
      yield* TestClock.adjust(1);
      assert.equal(times.length, retry + 2);
      assert.equal(times.at(-1)! - times.at(-2)!, delay);
    }
    fail = false;
    yield* TestClock.adjust("1 hour");
    const completed = times.length;
    yield* TestClock.adjust(60 * 60_000 - 1);
    assert.equal(times.length, completed);
    yield* TestClock.adjust(1);
    assert.equal(times.length, completed + 1);
    yield* Scope.close(h.scope, Exit.void);
  }),
);

it.effect(
  "committed Automation changes wake manual dispatch without waiting for the polling interval",
  () =>
    Effect.gen(function* () {
      const events =
        yield* PubSub.unbounded<
          import("../codex-application/CodexApplicationEventHub").CodexApplicationEvent
        >();
      let due = false;
      let probes = 0;
      let completed = 0;
      const harness = yield* buildHarness({
        automationEvents: Stream.fromPubSub(events),
        scheduled: { intervalMs: 3_600_000 },
        automation: defaultAutomation({
          automations: {
            planDue: Effect.sync(() => {
              probes += 1;
              return {
                dueNow: due,
                nextWakeAt: due ? 0 : null,
                workToken: due ? "manual:due" : null,
              };
            }),
            claimDue: () =>
              Effect.sync(() => {
                due = false;
                return [automationClaim("manual")];
              }),
            completeLease: () =>
              Effect.sync(() => {
                completed += 1;
              }),
          },
        }),
      });
      yield* harness.scheduled.activate;
      yield* waitUntil("initial idle probe", () => probes === 1);
      due = true;
      yield* PubSub.publish(events, {
        kind: "codex",
        value: {
          type: "automationChanged",
          event: { automationId: "manual", sessionId: null, reason: "upsert" },
        },
      });
      yield* waitUntil("manual dispatch wake", () => completed === 1);
      yield* Scope.close(harness.scope, Exit.void);
    }),
);
