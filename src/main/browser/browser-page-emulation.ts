import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as LayerMap from "effect/LayerMap";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type {
  BrowserSidebarThemeVariant,
  BrowserSidebarViewport,
} from "../../shared/browser-sidebar";

interface BrowserDebuggerPort {
  attach(protocolVersion?: string): void;
  detach?(): void;
  isAttached(): boolean;
  sendCommand(
    method: string,
    commandParams?: Record<string, unknown>,
    sessionId?: string,
  ): Promise<unknown>;
}

export interface BrowserPageEmulationTarget {
  debugger?: BrowserDebuggerPort;
  isDestroyed(): boolean;
}

type BrowserPageEmulationFailure = {
  ok: false;
  reason: "debugger-unavailable" | "target-destroyed" | "cdp-failed";
};

export type BrowserPageEmulationResult = { ok: true } | BrowserPageEmulationFailure;

class BrowserPageEmulationCommandError extends Schema.TaggedError<BrowserPageEmulationCommandError>()(
  "BrowserPageEmulationCommandError",
  { cause: Schema.Defect() },
) {}

export interface BrowserPageEmulationRuntime {
  readonly retainDebugger: (
    target: BrowserPageEmulationTarget,
  ) => Effect.Effect<BrowserPageEmulationResult>;
  readonly isDebuggerRetained: (target: BrowserPageEmulationTarget) => boolean;
  readonly syncDeviceMetrics: (
    target: BrowserPageEmulationTarget,
    viewport: BrowserSidebarViewport,
  ) => Effect.Effect<BrowserPageEmulationResult>;
  readonly clearDeviceMetrics: (
    target: BrowserPageEmulationTarget,
  ) => Effect.Effect<BrowserPageEmulationResult>;
  readonly syncColorScheme: (
    target: BrowserPageEmulationTarget,
    themeVariant: BrowserSidebarThemeVariant,
  ) => Effect.Effect<BrowserPageEmulationResult>;
  readonly release: (target: BrowserPageEmulationTarget) => Effect.Effect<void>;
}

const MOBILE_PRESET_PATTERN = /(iphone|pixel|samsung|ipad|surface-duo|surface-pro)/i;
const COLOR_SCHEME_SYNC_TIMEOUT = Duration.seconds(1);

function isMobileViewport(viewport: BrowserSidebarViewport): boolean {
  return MOBILE_PRESET_PATTERN.test(viewport.presetId);
}

class BrowserPageEmulationSession extends Context.Service<
  BrowserPageEmulationSession,
  {
    readonly run: (
      operation: (
        debuggerPort: BrowserDebuggerPort,
      ) => Effect.Effect<void, BrowserPageEmulationCommandError>,
    ) => Effect.Effect<BrowserPageEmulationResult>;
    readonly awaitIdle: Effect.Effect<void>;
  }
>()("nodex/main/browser/BrowserPageEmulationSession") {}

interface EmulationSessionKey {
  readonly generation: symbol;
  readonly target: BrowserPageEmulationTarget;
}

interface RegisteredTarget {
  readonly key: EmulationSessionKey;
  accepting: boolean;
}

function acquireDebugger(
  target: BrowserPageEmulationTarget,
): { ok: true; port: BrowserDebuggerPort } | BrowserPageEmulationFailure {
  if (target.isDestroyed()) return { ok: false, reason: "target-destroyed" };
  try {
    const port = target.debugger;
    if (!port) return { ok: false, reason: "debugger-unavailable" };
    if (!port.isAttached()) port.attach("1.3");
    return { ok: true, port };
  } catch {
    return { ok: false, reason: "cdp-failed" };
  }
}

const sessionLayer = (
  key: EmulationSessionKey,
  onRetained: () => void,
  onReleased: () => void,
): Layer.Layer<BrowserPageEmulationSession> =>
  Layer.effect(
    BrowserPageEmulationSession,
    Effect.gen(function* () {
      const debuggerSession = yield* Effect.acquireRelease(
        Effect.sync(() => {
          const acquired = acquireDebugger(key.target);
          if (acquired.ok) onRetained();
          return acquired;
        }),
        (acquired) =>
          Effect.sync(() => {
            if (!acquired.ok) return;
            onReleased();
            if (key.target.isDestroyed()) return;
            try {
              if (acquired.port.isAttached()) acquired.port.detach?.();
            } catch {
              // WebContents destruction remains the physical lifecycle authority.
            }
          }),
      );
      const lane = yield* Semaphore.make(1);
      const run = (
        operation: (
          port: BrowserDebuggerPort,
        ) => Effect.Effect<void, BrowserPageEmulationCommandError>,
      ): Effect.Effect<BrowserPageEmulationResult> => {
        if (!debuggerSession.ok) return Effect.succeed(debuggerSession);
        return lane.withPermits(1)(
          Effect.gen(function* () {
            if (key.target.isDestroyed()) {
              return { ok: false, reason: "target-destroyed" } as const;
            }
            return yield* operation(debuggerSession.port).pipe(
              Effect.as({ ok: true } as const),
              Effect.catch(() => Effect.succeed({ ok: false, reason: "cdp-failed" } as const)),
            );
          }),
        );
      };
      return BrowserPageEmulationSession.of({ awaitIdle: lane.withPermits(1)(Effect.void), run });
    }),
  );

/**
 * Owns one serialized CDP emulation session per Browser guest.
 *
 * Entries stay alive until guest release or parent Scope close. Revocation closes
 * admission before invalidating the keyed resource, so late callbacks cannot
 * recreate or mutate a detached debugger session.
 */
export const makeBrowserPageEmulationRuntime: Effect.Effect<
  BrowserPageEmulationRuntime,
  never,
  import("effect/Scope").Scope
> = Effect.gen(function* () {
  let accepting = true;
  const registrations = new Map<BrowserPageEmulationTarget, RegisteredTarget>();
  const retained = new Set<BrowserPageEmulationTarget>();
  const sessions = yield* LayerMap.make(
    (key: EmulationSessionKey) =>
      sessionLayer(
        key,
        () => retained.add(key.target),
        () => retained.delete(key.target),
      ),
    { idleTimeToLive: Duration.infinity },
  );
  const registration = (target: BrowserPageEmulationTarget): RegisteredTarget | null => {
    if (!accepting) return null;
    const current = registrations.get(target);
    if (current?.accepting) return current;
    if (current) return null;
    const created: RegisteredTarget = {
      accepting: true,
      key: { generation: Symbol("browser-page-emulation"), target },
    };
    registrations.set(target, created);
    return created;
  };

  const withSession = (
    target: BrowserPageEmulationTarget,
    operation: (
      session: BrowserPageEmulationSession["Service"],
    ) => Effect.Effect<BrowserPageEmulationResult>,
  ): Effect.Effect<BrowserPageEmulationResult> =>
    Effect.suspend(() => {
      if (target.isDestroyed()) return Effect.succeed({ ok: false, reason: "target-destroyed" });
      const current = registration(target);
      if (!current) return Effect.succeed({ ok: false, reason: "target-destroyed" } as const);
      return Effect.gen(function* () {
        const context = yield* sessions.contextEffect(current.key);
        if (!current.accepting || registrations.get(target)?.key !== current.key) {
          return { ok: false, reason: "target-destroyed" } as const;
        }
        return yield* operation(Context.get(context, BrowserPageEmulationSession));
      }).pipe(Effect.scoped);
    });

  const runCommand = (
    target: BrowserPageEmulationTarget,
    operation: (
      debuggerPort: BrowserDebuggerPort,
    ) => Effect.Effect<void, BrowserPageEmulationCommandError>,
  ): Effect.Effect<BrowserPageEmulationResult> =>
    withSession(target, (session) => session.run(operation));

  const release = Effect.fn("BrowserPageEmulationRuntime.release")(function* (
    target: BrowserPageEmulationTarget,
  ) {
    const current = registrations.get(target);
    if (!current) return;
    current.accepting = false;
    yield* Effect.gen(function* () {
      const context = yield* sessions.contextEffect(current.key);
      yield* Context.get(context, BrowserPageEmulationSession).awaitIdle;
    }).pipe(Effect.scoped);
    yield* sessions.invalidate(current.key);
  });

  const sendCommand = (
    debuggerPort: BrowserDebuggerPort,
    method: string,
    params?: Record<string, unknown>,
  ): Effect.Effect<unknown, BrowserPageEmulationCommandError> =>
    Effect.tryPromise({
      try: () => debuggerPort.sendCommand(method, params),
      catch: (cause) => new BrowserPageEmulationCommandError({ cause }),
    });

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      accepting = false;
      for (const current of registrations.values()) current.accepting = false;
      registrations.clear();
      retained.clear();
    }),
  );

  return {
    retainDebugger: (target) => withSession(target, (session) => session.run(() => Effect.void)),
    isDebuggerRetained: (target) => retained.has(target),
    syncDeviceMetrics: (target, viewport) =>
      runCommand(target, (debuggerPort) => {
        const mobile = isMobileViewport(viewport);
        return sendCommand(debuggerPort, "Emulation.setDeviceMetricsOverride", {
          width: viewport.width,
          height: viewport.height,
          deviceScaleFactor: 1,
          mobile,
          screenWidth: viewport.width,
          screenHeight: viewport.height,
        }).pipe(
          Effect.andThen(
            sendCommand(debuggerPort, "Emulation.setTouchEmulationEnabled", {
              enabled: mobile,
              maxTouchPoints: mobile ? 5 : 1,
            }),
          ),
          Effect.asVoid,
        );
      }),
    clearDeviceMetrics: (target) =>
      runCommand(target, (debuggerPort) =>
        sendCommand(debuggerPort, "Emulation.clearDeviceMetricsOverride").pipe(
          Effect.andThen(
            sendCommand(debuggerPort, "Emulation.setTouchEmulationEnabled", {
              enabled: false,
            }),
          ),
          Effect.asVoid,
        ),
      ),
    syncColorScheme: (target, themeVariant) =>
      runCommand(target, (debuggerPort) =>
        sendCommand(debuggerPort, "Emulation.setEmulatedMedia", {
          features: [{ name: "prefers-color-scheme", value: themeVariant }],
        }).pipe(
          Effect.timeoutOrElse({
            duration: COLOR_SCHEME_SYNC_TIMEOUT,
            orElse: () =>
              Effect.fail(
                new BrowserPageEmulationCommandError({
                  cause: new Error("Timed out synchronizing Browser page emulation"),
                }),
              ),
          }),
          Effect.asVoid,
        ),
      ),
    release,
  };
});

/** Test-only runtime for synchronous Browser state fixtures. */
export const makeBrowserPageEmulationRuntimeUnsafe = (): BrowserPageEmulationRuntime => {
  const retained = new Set<BrowserPageEmulationTarget>();
  const withDebugger = (
    target: BrowserPageEmulationTarget,
    operation?: (debuggerPort: BrowserDebuggerPort) => Effect.Effect<unknown>,
  ): Effect.Effect<BrowserPageEmulationResult> =>
    Effect.gen(function* () {
      const acquired = acquireDebugger(target);
      if (!acquired.ok) return acquired;
      retained.add(target);
      const executed = yield* Effect.exit(operation?.(acquired.port) ?? Effect.void);
      return executed._tag === "Success"
        ? ({ ok: true } as const)
        : ({ ok: false, reason: "cdp-failed" } as const);
    });
  return {
    retainDebugger: (target) => withDebugger(target),
    isDebuggerRetained: (target) => retained.has(target),
    syncDeviceMetrics: (target, viewport) =>
      withDebugger(target, (debuggerPort) =>
        Effect.gen(function* () {
          const mobile = isMobileViewport(viewport);
          yield* Effect.promise(() =>
            debuggerPort.sendCommand("Emulation.setDeviceMetricsOverride", {
              width: viewport.width,
              height: viewport.height,
              deviceScaleFactor: 1,
              mobile,
              screenWidth: viewport.width,
              screenHeight: viewport.height,
            }),
          );
          yield* Effect.promise(() =>
            debuggerPort.sendCommand("Emulation.setTouchEmulationEnabled", {
              enabled: mobile,
              maxTouchPoints: mobile ? 5 : 1,
            }),
          );
        }),
      ),
    clearDeviceMetrics: (target) =>
      withDebugger(target, (debuggerPort) =>
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            debuggerPort.sendCommand("Emulation.clearDeviceMetricsOverride"),
          );
          yield* Effect.promise(() =>
            debuggerPort.sendCommand("Emulation.setTouchEmulationEnabled", { enabled: false }),
          );
        }),
      ),
    syncColorScheme: (target, themeVariant) =>
      withDebugger(target, (debuggerPort) =>
        Effect.promise(() =>
          debuggerPort.sendCommand("Emulation.setEmulatedMedia", {
            features: [{ name: "prefers-color-scheme", value: themeVariant }],
          }),
        ),
      ),
    release: (target) => Effect.sync(() => void retained.delete(target)),
  };
};
