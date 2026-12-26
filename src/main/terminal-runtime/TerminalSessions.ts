import type { WindowsTerminalShell } from "../../shared/terminal-shell-settings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type {
  TerminalAttachRequest,
  TerminalAttachedEvent,
  TerminalCreateRequest,
  TerminalDataEvent,
  TerminalExitEvent,
  TerminalInitLogEvent,
  TerminalRunActionRequest,
  TerminalSessionSnapshot,
  TerminalSize,
  TerminalTakeOverViewRequest,
  TerminalViewLeaseResult,
  TerminalViewLeaseRevokedEvent,
} from "../../shared/types";
import { formatTerminalAction } from "../platform/node/TerminalAction";
import { TerminalEnvironment } from "../platform/node/TerminalEnvironment";
import { ProcessTelemetry, readTerminalProcessMetrics } from "../platform/node/ProcessTelemetry";
import {
  TerminalRuntimeMap,
  type TerminalRuntime,
  type TerminalRuntimeConfig,
} from "./TerminalRuntimeMap";
import { terminalReplayData } from "./TerminalReplay";
import { advanceTerminalScreenMode } from "../../shared/terminal-screen-mode";
import { MAIN_OBSERVATION_EVENT_CAPACITY } from "../runtime-limits";

export interface TerminalOwner {
  readonly webContentsId: number;
  readonly windowSessionId: string;
}

interface TerminalLease extends TerminalOwner {
  readonly generation: number;
  readonly size: TerminalSize;
  readonly replayThrough: number;
}

interface TerminalSessionRecord {
  readonly access: Semaphore.Semaphore;
  readonly generation: number;
  readonly config: TerminalRuntimeConfig;
  readonly runtime: TerminalRuntime["Service"] | null;
  readonly terminalSnapshot: TerminalSessionSnapshot | null;
  readonly lease: TerminalLease | null;
}

export type TerminalSessionEvent =
  | {
      readonly channel: "terminal-data";
      readonly target: { readonly kind: "web-contents"; readonly webContentsId: number };
      readonly payload: TerminalDataEvent;
    }
  | {
      readonly channel: "terminal-init-log";
      readonly target: { readonly kind: "web-contents"; readonly webContentsId: number };
      readonly payload: TerminalInitLogEvent;
    }
  | {
      readonly channel: "terminal-attached";
      readonly target: { readonly kind: "web-contents"; readonly webContentsId: number };
      readonly payload: TerminalAttachedEvent;
    }
  | {
      readonly channel: "terminal-view-lease-revoked";
      readonly target: { readonly kind: "web-contents"; readonly webContentsId: number };
      readonly payload: TerminalViewLeaseRevokedEvent;
    }
  | {
      readonly channel: "terminal-exit";
      readonly target: { readonly kind: "broadcast" };
      readonly payload: TerminalExitEvent;
    };

export class TerminalSessionError extends Schema.TaggedError<TerminalSessionError>()(
  "TerminalSessionError",
  {
    operation: Schema.String,
    sessionId: Schema.String,
    cause: Schema.Defect(),
  },
) {}

export class TerminalSessions extends Context.Service<
  TerminalSessions,
  {
    readonly availableShells: Effect.Effect<readonly WindowsTerminalShell[]>;
    readonly subscribe: Effect.Effect<Stream.Stream<TerminalSessionEvent>, never, Scope.Scope>;
    readonly create: (
      owner: TerminalOwner,
      request: TerminalCreateRequest,
    ) => Effect.Effect<TerminalViewLeaseResult, TerminalSessionError>;
    readonly acquireViewLease: (
      owner: TerminalOwner,
      request: TerminalAttachRequest,
    ) => Effect.Effect<TerminalViewLeaseResult, TerminalSessionError>;
    readonly takeOverViewLease: (
      owner: TerminalOwner,
      request: TerminalTakeOverViewRequest,
    ) => Effect.Effect<TerminalViewLeaseResult, TerminalSessionError>;
    readonly releaseViewLease: (owner: TerminalOwner, sessionId: string) => Effect.Effect<void>;
    readonly releaseLeasesForWebContents: (webContentsId: number) => Effect.Effect<void>;
    readonly write: (
      owner: TerminalOwner,
      sessionId: string,
      data: string,
    ) => Effect.Effect<void, TerminalSessionError>;
    readonly resize: (
      owner: TerminalOwner,
      sessionId: string,
      size: TerminalSize,
      repaint?: boolean,
    ) => Effect.Effect<void, TerminalSessionError>;
    readonly runAction: (
      owner: TerminalOwner,
      request: TerminalRunActionRequest,
    ) => Effect.Effect<void, TerminalSessionError>;
    readonly getSessionSnapshot: (
      sessionId: string,
    ) => Effect.Effect<TerminalSessionSnapshot | null>;
    readonly getThreadSnapshot: (threadId: string) => Effect.Effect<TerminalSessionSnapshot | null>;
    readonly listSnapshotsForOwners: (input: {
      readonly conversationIds: ReadonlySet<string>;
      readonly projectSessionIds: ReadonlySet<string>;
    }) => Effect.Effect<readonly TerminalSessionSnapshot[]>;
    /** Whether any Terminal's shell still runs, shown or not. */
    readonly hasLiveSessions: Effect.Effect<boolean>;
    readonly listLiveSessionsForOwners: (input: {
      readonly conversationIds: ReadonlySet<string>;
      readonly projectSessionIds: ReadonlySet<string>;
    }) => Effect.Effect<readonly TerminalSessionSnapshot[]>;
    readonly discardExitedSessionsForOwners: (input: {
      readonly conversationIds: ReadonlySet<string>;
      readonly projectSessionIds: ReadonlySet<string>;
    }) => Effect.Effect<readonly string[]>;
    readonly refreshSessionProcessMetrics: (sessionIds: readonly string[]) => Effect.Effect<void>;
    readonly killSession: (sessionId: string) => Effect.Effect<void>;
  }
>()("nodex/main/terminal-runtime/TerminalSessions") {}

const sessionError = (operation: string, sessionId: string, cause: unknown) =>
  new TerminalSessionError({ operation, sessionId, cause });

const normalizeSize = (size: TerminalSize | null | undefined): TerminalSize => ({
  cols: Math.max(1, Math.floor(size?.cols ?? 80)),
  rows: Math.max(1, Math.floor(size?.rows ?? 24)),
});

const sameSize = (a: TerminalSize, b: TerminalSize): boolean =>
  a.cols === b.cols && a.rows === b.rows;

const isOwner = (lease: TerminalLease | null, owner: TerminalOwner): boolean =>
  lease?.webContentsId === owner.webContentsId && lease.windowSessionId === owner.windowSessionId;

const overlayLease = (
  snapshot: TerminalSessionSnapshot,
  lease: TerminalLease | null,
): TerminalSessionSnapshot => ({
  ...snapshot,
  viewLease:
    lease === null
      ? null
      : {
          windowSessionId: lease.windowSessionId,
          generation: lease.generation,
          size: lease.size,
        },
});

export const live: Layer.Layer<
  TerminalSessions,
  never,
  TerminalEnvironment | ProcessTelemetry | TerminalRuntimeMap
> = Layer.effect(
  TerminalSessions,
  Effect.gen(function* () {
    const environment = yield* TerminalEnvironment;
    const telemetry = yield* ProcessTelemetry;
    const runtimes = yield* TerminalRuntimeMap;
    const records = yield* Ref.make<ReadonlyMap<string, TerminalSessionRecord>>(new Map());
    const events = yield* PubSub.bounded<TerminalSessionEvent>(MAIN_OBSERVATION_EVENT_CAPACITY);
    const watchers = yield* FiberSet.make<void, never>();
    const ownerScope = yield* Effect.scope;
    let nextRuntimeGeneration = 0;
    let nextLeaseGeneration = 0;
    yield* Effect.addFinalizer(() => PubSub.shutdown(events));

    const publish = (event: TerminalSessionEvent) =>
      PubSub.publish(events, event).pipe(Effect.asVoid);

    const readSnapshot = Effect.fn("TerminalSessions.readSnapshot")(function* (
      record: TerminalSessionRecord,
    ) {
      const snapshot =
        record.runtime === null
          ? record.terminalSnapshot
          : yield* SubscriptionRef.get(record.runtime.snapshot);
      return snapshot === null ? null : overlayLease(snapshot, record.lease);
    });

    const getRecord = (sessionId: string) =>
      Ref.get(records).pipe(Effect.map((current) => current.get(sessionId) ?? null));

    const replaceRecord = (
      sessionId: string,
      expected: TerminalSessionRecord,
      update: (record: TerminalSessionRecord) => TerminalSessionRecord,
    ) =>
      Ref.update(records, (current) => {
        if (current.get(sessionId) !== expected) return current;
        const next = new Map(current);
        next.set(sessionId, update(expected));
        return next;
      });

    const handleRuntimeEvent = Effect.fn("TerminalSessions.handleRuntimeEvent")(function* (
      sessionId: string,
      generation: number,
      event: import("./TerminalRuntimeMap").TerminalRuntimeEvent,
    ) {
      const current = yield* getRecord(sessionId);
      if (current === null || current.generation !== generation || current.runtime === null) return;
      if (event.kind === "data") {
        if (current.lease === null || event.through <= current.lease.replayThrough) return;
        yield* publish({
          channel: "terminal-data",
          target: { kind: "web-contents", webContentsId: current.lease.webContentsId },
          payload: { sessionId, data: event.data, generation: current.lease.generation },
        });
        return;
      }

      const runtimeSnapshot =
        current.runtime === null ? null : yield* SubscriptionRef.get(current.runtime.snapshot);
      if (runtimeSnapshot === null) return;
      const exitedRecord: TerminalSessionRecord = {
        ...current,
        runtime: null,
        terminalSnapshot: { ...runtimeSnapshot, viewLease: null },
        lease: null,
      };
      yield* replaceRecord(sessionId, current, () => exitedRecord);
      yield* runtimes.close(sessionId);
      yield* publish({
        channel: "terminal-exit",
        target: { kind: "broadcast" },
        payload: {
          sessionId,
          runtimeGeneration: generation,
          exitCode: event.exit.exitCode,
          reason: "exited",
        },
      });
    });

    const watchRuntime = Effect.fn("TerminalSessions.watchRuntime")(
      function* (record: TerminalSessionRecord, runtime: TerminalRuntime["Service"]) {
        const {
          generation,
          access,
          config: { sessionId },
        } = record;
        const observationScope = yield* Scope.fork(ownerScope);
        const events = yield* runtime.subscribe.pipe(Scope.provide(observationScope));
        // The process can exit during acquisition, before a subscriber exists.
        // Subscribe first so an exit after this read remains queued for the watcher.
        const snapshot = yield* SubscriptionRef.get(runtime.snapshot);
        if (snapshot.exited) {
          yield* handleRuntimeEvent(sessionId, generation, {
            kind: "exit",
            sessionId,
            exit: yield* runtime.exit,
          });
          yield* Scope.close(observationScope, Exit.void);
          return;
        }
        yield* FiberSet.run(
          watchers,
          events.pipe(
            Stream.runForEach((event) =>
              access.withPermits(1)(handleRuntimeEvent(sessionId, generation, event)),
            ),
            Effect.ensuring(Scope.close(observationScope, Exit.void)),
          ),
        );
      },
      // Registration is a synchronous handoff; interruption must not leave an ownerless child scope.
      Effect.uninterruptible,
    );

    const makeRecord = Effect.fn("TerminalSessions.makeRecord")(function* (
      config: TerminalRuntimeConfig,
      runtime: TerminalRuntime["Service"],
    ) {
      const access = yield* Semaphore.make(1);
      return {
        access,
        generation: ++nextRuntimeGeneration,
        config,
        runtime,
        terminalSnapshot: null,
        lease: null,
      } satisfies TerminalSessionRecord;
    });

    const ensureRecord = Effect.fn("TerminalSessions.ensureRecord")(function* (
      request: TerminalCreateRequest | TerminalAttachRequest,
    ) {
      const existing = yield* getRecord(request.sessionId);
      if (existing !== null) return existing;
      const config = yield* environment.resolve({
        ...request,
        size: request.size,
        title: "title" in request ? request.title : null,
      });
      const runtime = yield* runtimes
        .open(config)
        .pipe(Effect.mapError((cause) => sessionError("spawn", request.sessionId, cause)));
      const candidate = yield* makeRecord(config, runtime);
      const selected = yield* Ref.modify(records, (current) => {
        const raced = current.get(request.sessionId);
        if (raced !== undefined) return [raced, current] as const;
        const next = new Map(current);
        next.set(request.sessionId, candidate);
        return [candidate, next] as const;
      });
      if (selected !== candidate) return selected;
      yield* watchRuntime(candidate, runtime);
      return candidate;
    });

    const grantLease = Effect.fn("TerminalSessions.grantLease")(function* (
      current: TerminalSessionRecord,
      next: TerminalSessionRecord,
      runtime: TerminalRuntime["Service"],
      owner: TerminalOwner,
      size: TerminalSize,
      viewRequestId: string | undefined,
    ) {
      const replay = yield* runtime.replay;
      const generation = ++nextLeaseGeneration;
      const lease = { ...owner, size, generation, replayThrough: replay.through };
      const snapshot = overlayLease(replay.snapshot, lease);
      const sessionId = snapshot.sessionId;
      const target = { kind: "web-contents", webContentsId: owner.webContentsId } as const;
      const data = terminalReplayData((replay.startMode.partial ?? "") + snapshot.buffer);
      const requestIdentity = viewRequestId === undefined ? {} : { viewRequestId };
      yield* replaceRecord(sessionId, current, () => ({ ...next, lease }));
      const previousLease = current.lease;
      if (previousLease !== null && !isOwner(previousLease, owner)) {
        yield* publish({
          channel: "terminal-view-lease-revoked",
          target: { kind: "web-contents", webContentsId: previousLease.webContentsId },
          payload: {
            sessionId,
            generation,
            previousGeneration: previousLease.generation,
            ownerWindowSessionId: owner.windowSessionId,
          },
        });
      }

      yield* publish({
        channel: "terminal-init-log",
        target,
        payload: {
          sessionId,
          data,
          snapshot,
          initialAlternateMode: replay.startMode.alternate,
          screenMode: advanceTerminalScreenMode({ alternate: replay.startMode.alternate }, data),
          runtimeGeneration: next.generation,
          ...requestIdentity,
        },
      });
      yield* publish({
        channel: "terminal-attached",
        target,
        payload: { sessionId, snapshot, ...requestIdentity },
      });
      return { generation, snapshot };
    });

    const acquireLocked = Effect.fn("TerminalSessions.acquireLocked")(function* (
      owner: TerminalOwner,
      request: TerminalAttachRequest,
    ) {
      const current = yield* getRecord(request.sessionId);
      if (current === null) return { status: "not_found" } as const;
      const snapshotBefore = yield* readSnapshot(current);
      const runtime = current.runtime;
      if (runtime === null || snapshotBefore === null || snapshotBefore.exited)
        return { status: "not_found" } as const;
      if (current.lease !== null && !isOwner(current.lease, owner)) {
        return {
          status: "conflict",
          generation: current.lease.generation,
          runtimeGeneration: current.generation,
          ownerWindowSessionId: current.lease.windowSessionId,
          snapshot: snapshotBefore,
        } as const;
      }
      const size = normalizeSize(request.size);
      yield* runtime.updateSnapshot((snapshot) => ({
        ...snapshot,
        conversationId: request.conversationId ?? snapshot.conversationId,
        projectSessionId: request.projectSessionId ?? snapshot.projectSessionId,
      }));
      yield* runtime
        .resize(size)
        .pipe(Effect.mapError((cause) => sessionError("resize", request.sessionId, cause)));
      const nextRecord: TerminalSessionRecord = {
        ...current,
        config: {
          ...current.config,
          conversationId: request.conversationId ?? current.config.conversationId,
          projectSessionId: request.projectSessionId ?? current.config.projectSessionId,
        },
      };
      const grant = yield* grantLease(
        current,
        nextRecord,
        runtime,
        owner,
        size,
        request.viewRequestId,
      );
      return {
        status: current.lease === null ? "acquired" : "already_owned",
        ...grant,
      } as const;
    });

    const acquireViewLease = Effect.fn("TerminalSessions.acquireViewLease")(function* (
      owner: TerminalOwner,
      request: TerminalAttachRequest,
    ) {
      const record = yield* ensureRecord(request);
      return yield* record.access.withPermits(1)(acquireLocked(owner, request));
    });

    const requireOwnedRecord = Effect.fn("TerminalSessions.requireOwnedRecord")(function* (
      owner: TerminalOwner,
      sessionId: string,
    ) {
      const record = yield* getRecord(sessionId);
      if (record === null) return yield* sessionError("lookup", sessionId, new Error("not found"));
      if (!isOwner(record.lease, owner)) {
        return yield* sessionError(
          "lease",
          sessionId,
          new Error("Terminal is active in another window"),
        );
      }
      if (record.runtime === null) {
        return yield* sessionError("closed", sessionId, new Error("Terminal is not running"));
      }
      return record;
    });

    const killSession = Effect.fn("TerminalSessions.killSession")(function* (sessionId: string) {
      const record = yield* getRecord(sessionId);
      if (record === null) return;
      yield* record.access.withPermits(1)(
        Effect.gen(function* () {
          const current = yield* getRecord(sessionId);
          if (current?.access !== record.access) return;
          yield* runtimes.close(sessionId);
          yield* Ref.update(records, (records) => {
            const next = new Map(records);
            next.delete(sessionId);
            return next;
          });
          yield* publish({
            channel: "terminal-exit",
            target: { kind: "broadcast" },
            payload: {
              sessionId,
              runtimeGeneration: current.generation,
              exitCode: null,
              reason: "killed",
            },
          });
        }),
      );
    });

    const listSnapshotsForOwners = (
      input: {
        readonly conversationIds: ReadonlySet<string>;
        readonly projectSessionIds: ReadonlySet<string>;
      },
      liveOnly = false,
    ) =>
      Ref.get(records).pipe(
        Effect.andThen((current) =>
          Effect.all(
            [...current.values()]
              .filter(
                (record) =>
                  (!liveOnly || record.runtime !== null) &&
                  ((record.config.conversationId !== null &&
                    input.conversationIds.has(record.config.conversationId)) ||
                    (record.config.projectSessionId !== null &&
                      input.projectSessionIds.has(record.config.projectSessionId))),
              )
              .map(readSnapshot),
          ),
        ),
        Effect.map((snapshots) => snapshots.filter((snapshot) => snapshot !== null)),
      );
    return TerminalSessions.of({
      availableShells: environment.availableShells,
      listSnapshotsForOwners,
      subscribe: PubSub.subscribe(events).pipe(Effect.map(Stream.fromSubscription)),
      create: (owner, request) => {
        if (request.backendKind === "remote") {
          return Effect.succeed({ status: "not_found" } as const);
        }
        return acquireViewLease(owner, request);
      },
      acquireViewLease,
      takeOverViewLease: (owner, request) =>
        Effect.gen(function* () {
          const record = yield* getRecord(request.sessionId);
          if (record === null) return { status: "not_found" } as const;
          return yield* record.access.withPermits(1)(
            Effect.gen(function* () {
              const current = yield* getRecord(request.sessionId);
              if (current === null) return { status: "not_found" } as const;
              if (current.lease === null || isOwner(current.lease, owner)) {
                return yield* acquireLocked(owner, request);
              }
              const snapshot = yield* readSnapshot(current);
              const runtime = current.runtime;
              if (runtime === null || snapshot === null || snapshot.exited)
                return { status: "not_found" } as const;
              if (current.lease.generation !== request.expectedGeneration) {
                return {
                  status: "stale",
                  generation: current.lease.generation,
                  runtimeGeneration: current.generation,
                  ownerWindowSessionId: current.lease.windowSessionId,
                  snapshot,
                } as const;
              }
              const size = normalizeSize(request.size);
              yield* runtime
                .resize(size)
                .pipe(Effect.mapError((cause) => sessionError("resize", request.sessionId, cause)));
              const grant = yield* grantLease(
                current,
                current,
                runtime,
                owner,
                size,
                request.viewRequestId,
              );
              return { status: "acquired", ...grant } as const;
            }),
          );
        }),
      releaseViewLease: (owner, sessionId) =>
        Effect.gen(function* () {
          const record = yield* getRecord(sessionId);
          if (record === null) return;
          yield* record.access.withPermits(1)(
            Effect.gen(function* () {
              const current = yield* getRecord(sessionId);
              if (current?.access !== record.access || !isOwner(current.lease, owner)) return;
              yield* replaceRecord(sessionId, current, () => ({ ...current, lease: null }));
            }),
          );
        }),
      releaseLeasesForWebContents: (webContentsId) =>
        Ref.get(records).pipe(
          Effect.andThen((records) =>
            Effect.forEach(
              records.entries(),
              ([sessionId, record]) =>
                record.access.withPermits(1)(
                  Effect.gen(function* () {
                    const current = yield* getRecord(sessionId);
                    if (
                      current?.access !== record.access ||
                      current.lease?.webContentsId !== webContentsId
                    )
                      return;
                    yield* replaceRecord(sessionId, current, () => ({ ...current, lease: null }));
                  }),
                ),
              { discard: true },
            ),
          ),
        ),
      write: (owner, sessionId, data) =>
        Effect.gen(function* () {
          const record = yield* getRecord(sessionId);
          if (record === null)
            return yield* sessionError("lookup", sessionId, new Error("not found"));
          yield* record.access.withPermits(1)(
            requireOwnedRecord(owner, sessionId).pipe(
              Effect.andThen((owned) => owned.runtime!.write(data)),
              Effect.mapError((cause) =>
                cause instanceof TerminalSessionError
                  ? cause
                  : sessionError("write", sessionId, cause),
              ),
            ),
          );
        }),
      resize: (owner, sessionId, size, repaint = false) =>
        Effect.gen(function* () {
          const record = yield* getRecord(sessionId);
          if (record === null) return;
          const target = normalizeSize(size);
          const restore = yield* record.access.withPermits(1)(
            Effect.gen(function* () {
              const owned = yield* requireOwnedRecord(owner, sessionId);
              const runtime = owned.runtime!;
              const resize = (dimensions: TerminalSize) =>
                runtime
                  .resize(dimensions)
                  .pipe(Effect.mapError((cause) => sessionError("resize", sessionId, cause)));
              if (!owned.lease || !sameSize(owned.lease.size, target)) {
                yield* resize(target);
                yield* replaceRecord(sessionId, owned, (current) => ({
                  ...current,
                  lease: current.lease === null ? null : { ...current.lease, size: target },
                }));
                return;
              }
              if (!repaint) return;

              yield* resize({ ...target, cols: target.cols === 1 ? 2 : target.cols - 1 });
              // The terminal owns the restore once the native size has changed.
              return yield* Effect.sleep("100 millis").pipe(
                Effect.andThen(
                  owned.access.withPermits(1)(
                    getRecord(sessionId).pipe(
                      Effect.andThen((current) =>
                        current === owned ? resize(target) : Effect.void,
                      ),
                    ),
                  ),
                ),
                Effect.forkIn(ownerScope, { uninterruptible: false }),
              );
            }).pipe(Effect.uninterruptible),
          );
          if (restore) yield* Fiber.join(restore);
        }),
      runAction: (owner, request) =>
        Effect.gen(function* () {
          let record = yield* getRecord(request.sessionId);
          if (record === null) {
            yield* acquireViewLease(owner, {
              ...request,
              size: normalizeSize(request.size),
            });
            record = yield* getRecord(request.sessionId);
          }
          if (record === null) {
            return yield* sessionError("lookup", request.sessionId, new Error("not found"));
          }
          yield* record.access.withPermits(1)(
            Effect.gen(function* () {
              const current = yield* requireOwnedRecord(owner, request.sessionId);
              const size = normalizeSize(request.size ?? current.lease?.size);
              const config = yield* environment.resolve({ ...request, size });
              if ((yield* getRecord(request.sessionId)) !== current) return;
              const previousSnapshot = yield* readSnapshot(current);
              yield* current.runtime!.prepareForRestart.pipe(
                Effect.andThen(runtimes.close(request.sessionId)),
                Effect.uninterruptible,
              );
              const runtime = yield* runtimes.open(config).pipe(
                Effect.mapError((cause) => sessionError("spawn", request.sessionId, cause)),
                Effect.onError(() =>
                  previousSnapshot === null
                    ? Effect.void
                    : replaceRecord(request.sessionId, current, (record) => ({
                        ...record,
                        runtime: null,
                        terminalSnapshot: {
                          ...previousSnapshot,
                          osPid: null,
                          exited: true,
                          exitCode: null,
                          viewLease: null,
                        },
                        lease: null,
                      })),
                ),
              );
              const nextRecord = {
                ...current,
                generation: ++nextRuntimeGeneration,
                config,
                runtime,
                terminalSnapshot: null,
              } satisfies TerminalSessionRecord;
              yield* replaceRecord(request.sessionId, current, () => nextRecord);
              yield* watchRuntime(nextRecord, runtime);
              if ((yield* getRecord(request.sessionId)) !== nextRecord) return;
              yield* grantLease(
                nextRecord,
                nextRecord,
                runtime,
                owner,
                size,
                request.viewRequestId,
              );
              yield* runtime
                .write(formatTerminalAction(config.command, config.cwd, request.command))
                .pipe(Effect.mapError((cause) => sessionError("write", request.sessionId, cause)));
            }),
          );
        }),
      getSessionSnapshot: (sessionId) =>
        getRecord(sessionId).pipe(
          Effect.andThen((record) =>
            record === null ? Effect.succeed(null) : readSnapshot(record),
          ),
        ),
      getThreadSnapshot: (threadId) =>
        Ref.get(records).pipe(
          Effect.andThen((current) => {
            const record = [...current.values()].find(
              (entry) =>
                entry.config.conversationId === threadId ||
                entry.config.projectSessionId === threadId,
            );
            return record === undefined ? Effect.succeed(null) : readSnapshot(record);
          }),
        ),
      hasLiveSessions: Ref.get(records).pipe(
        Effect.map((current) => [...current.values()].some((record) => record.runtime !== null)),
      ),
      listLiveSessionsForOwners: (input) => listSnapshotsForOwners(input, true),
      discardExitedSessionsForOwners: (input) =>
        Ref.modify(records, (current) => {
          const next = new Map(current);
          const discarded: string[] = [];
          for (const [sessionId, record] of current) {
            if (record.runtime !== null) continue;
            const owned =
              (record.config.conversationId !== null &&
                input.conversationIds.has(record.config.conversationId)) ||
              (record.config.projectSessionId !== null &&
                input.projectSessionIds.has(record.config.projectSessionId));
            if (!owned) continue;
            next.delete(sessionId);
            discarded.push(sessionId);
          }
          return [discarded, next] as const;
        }),
      refreshSessionProcessMetrics: (sessionIds) =>
        Effect.gen(function* () {
          const current = yield* Ref.get(records);
          const selected = [...new Set(sessionIds)]
            .map((sessionId) => current.get(sessionId))
            .filter(
              (record): record is TerminalSessionRecord =>
                record?.runtime !== null && record?.runtime !== undefined,
            );
          const snapshots = yield* Effect.all(
            selected.map((record) =>
              SubscriptionRef.get(record.runtime!.snapshot).pipe(
                Effect.map((snapshot) => [record, snapshot] as const),
              ),
            ),
          );
          const byPid = new Map(
            snapshots.flatMap(([record, snapshot]) =>
              snapshot.osPid === null ? [] : ([[snapshot.osPid, record]] as const),
            ),
          );
          if (byPid.size === 0) return;
          const result = yield* Effect.result(
            readTerminalProcessMetrics(telemetry, [...byPid.keys()]),
          );
          if (result._tag === "Failure") {
            for (const record of byPid.values()) {
              yield* record.runtime!.updateSnapshot((snapshot) => ({
                ...snapshot,
                cpuPercent: null,
                rssKb: null,
                childProcessCount: null,
                processMetricsSampledAtMs: null,
              }));
            }
            return;
          }
          for (const [pid, record] of byPid) {
            const sample = result.success.get(pid);
            yield* record.runtime!.updateSnapshot((snapshot) => ({
              ...snapshot,
              cpuPercent: sample?.cpuPercent ?? null,
              rssKb: sample?.rssKb ?? null,
              childProcessCount: sample?.childProcessCount ?? null,
              processMetricsSampledAtMs: sample?.sampledAtMs ?? null,
            }));
          }
        }),
      killSession,
    });
  }),
);
