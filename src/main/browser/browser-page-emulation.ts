import type { WebContents } from "electron";
import type * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as RcMap from "effect/RcMap";
import type * as Scope from "effect/Scope";
import type { BrowserSidebarThemeVariant } from "../../shared/browser-sidebar";
import type { BrowserPageViewport } from "../../shared/browser/browser-page-viewport";
import { onAnotherDocument, type BrowserDocumentHost } from "./browser-committed-page";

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

export interface BrowserPageEmulationTarget
  extends Pick<WebContents, "isDestroyed" | "setImageAnimationPolicy">, BrowserDocumentHost {
  debugger?: BrowserDebuggerPort;
}

interface BrowserPageEmulationFailure {
  readonly ok: false;
  readonly reason: "debugger-unavailable" | "target-destroyed" | "cdp-failed" | "unanswered";
}

export type BrowserPageEmulationResult = { readonly ok: true } | BrowserPageEmulationFailure;

export interface BrowserPageEmulationRuntime {
  /**
   * Ends the page's debugger session and starts the next one. A page has a single session, so an Agent
   * works in the one that carries this emulation, and what it sets there lasts as long as the session.
   * The emulation goes with it: sync again what the page should keep.
   */
  readonly restartDebugger: (target: BrowserPageEmulationTarget) => void;
  /** Holds the page at a size, or with null lets it take the size of its element. */
  readonly syncViewport: (
    target: BrowserPageEmulationTarget,
    viewport: BrowserPageViewport | null,
  ) => Effect.Effect<BrowserPageEmulationResult>;
  readonly syncColorScheme: (
    target: BrowserPageEmulationTarget,
    themeVariant: BrowserSidebarThemeVariant,
  ) => Effect.Effect<BrowserPageEmulationResult>;
  /**
   * The debugger's own picture of the page, which it has the page draw first. Null when the page went
   * somewhere else or got another size before the picture was done.
   */
  readonly capture: (
    target: BrowserPageEmulationTarget,
    params: Record<string, unknown>,
  ) => Effect.Effect<string | null, Cause.UnknownError>;
  readonly release: (target: BrowserPageEmulationTarget) => Effect.Effect<void>;
}

/** How long anyone waits for a page to say that it took its emulation. */
const PAGE_ANSWER_TIMEOUT = Duration.seconds(1);

type DebuggerCommand = readonly [method: string, params?: Record<string, unknown>];

function viewportCommands(viewport: BrowserPageViewport | null): readonly DebuggerCommand[] {
  if (!viewport) {
    return [
      ["Emulation.clearDeviceMetricsOverride"],
      ["Emulation.setTouchEmulationEnabled", { enabled: false }],
    ];
  }
  const { width, height, mobile } = viewport;
  return [
    [
      "Emulation.setDeviceMetricsOverride",
      {
        width,
        height,
        // Zero keeps the density of the screen, so text stays as sharp as on any other page.
        deviceScaleFactor: 0,
        mobile,
        screenWidth: width,
        screenHeight: height,
      },
    ],
    [
      "Emulation.setTouchEmulationEnabled",
      { enabled: mobile, ...(mobile ? { maxTouchPoints: 5 } : {}) },
    ],
  ];
}

function colorSchemeCommand(themeVariant: BrowserSidebarThemeVariant): DebuggerCommand {
  return [
    "Emulation.setEmulatedMedia",
    { features: [{ name: "prefers-color-scheme", value: themeVariant }] },
  ];
}

const failed = (reason: BrowserPageEmulationFailure["reason"]): BrowserPageEmulationFailure => ({
  ok: false,
  reason,
});

/** A page's debugger session, with the size that the app holds the page at. */
class PageSession {
  readonly ok = true;
  private viewport: BrowserPageViewport | null = null;
  /** The last capture. The next one waits for it. */
  private captured: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly target: BrowserPageEmulationTarget,
    readonly port: BrowserDebuggerPort,
  ) {}

  async send(commands: readonly DebuggerCommand[]): Promise<void> {
    await Promise.all(commands.map(([method, params]) => this.port.sendCommand(method, params)));
  }

  async hold(viewport: BrowserPageViewport | null): Promise<void> {
    this.viewport = viewport;
    await this.send(viewportCommands(viewport));
  }

  /** Captures the page once nothing else does. A page that is stuck answers when it goes on. */
  async capture(params: Record<string, unknown>, signal: AbortSignal): Promise<string | null> {
    const capture = this.captured.then(() => {
      signal.throwIfAborted();
      return this.captureNow(params);
    });
    this.captured = capture.catch(() => undefined);
    return await capture;
  }

  /**
   * To capture a page, Chromium may show another part of it, at another size and without scrollbars,
   * and it puts back what it found. That undoes a size the page got meanwhile. If the page goes
   * somewhere else or its session ends, nothing is put back, and in the first case there is no answer.
   */
  private async captureNow(params: Record<string, unknown>): Promise<string | null> {
    const { viewport } = this;
    let picture: string | null = null;
    let stopHearing = () => {};
    const left = new Promise<null>((resolve) => {
      stopHearing = onAnotherDocument(this.target, () => resolve(null));
    });
    try {
      const taken = await Promise.race([
        this.port.sendCommand("Page.captureScreenshot", params) as Promise<{ data?: string }>,
        left,
      ]);
      if (this.viewport === viewport) picture = taken?.data ?? null;
    } finally {
      stopHearing();
      if (picture === null) this.restore();
    }
    return picture;
  }

  /** Gives the page back what a capture took from it. */
  private restore(): void {
    if (this.target.isDestroyed()) return;
    // Setting any of a page's preferences makes Chromium work out all of them, the scrollbars too.
    this.target.setImageAnimationPolicy("animate");
    this.hold(this.viewport).catch(() => undefined);
  }
}

/** A page's debugger session, attached until the Scope closes. */
const attachDebugger = (target: BrowserPageEmulationTarget) =>
  Effect.acquireRelease(
    Effect.sync((): PageSession | BrowserPageEmulationFailure => {
      try {
        const port = target.debugger;
        if (!port) return failed("debugger-unavailable");
        if (!port.isAttached()) port.attach("1.3");
        return new PageSession(target, port);
      } catch {
        return failed("cdp-failed");
      }
    }),
    (session) =>
      Effect.sync(() => {
        if (!session.ok || target.isDestroyed()) return;
        try {
          if (session.port.isAttached()) session.port.detach?.();
        } catch {
          // WebContents destruction remains the physical lifecycle authority.
        }
      }),
  );

function restartDebugger(target: BrowserPageEmulationTarget): void {
  if (target.isDestroyed()) return;
  try {
    const port = target.debugger;
    if (!port?.isAttached()) return;
    port.detach?.();
    port.attach("1.3");
  } catch {
    // WebContents destruction remains the physical lifecycle authority.
  }
}

/**
 * Owns the debugger session of every Browser guest, which carries what the app sets in its page.
 *
 * It begins with the first command and lives until the guest is released or the parent Scope closes,
 * once every command under way in it has its answer. A guest that was released gets no other one.
 */
export const makeBrowserPageEmulationRuntime: Effect.Effect<
  BrowserPageEmulationRuntime,
  never,
  Scope.Scope
> = Effect.gen(function* () {
  let accepting = true;
  const released = new WeakSet<BrowserPageEmulationTarget>();
  const sessions = yield* RcMap.make({
    lookup: attachDebugger,
    idleTimeToLive: Duration.infinity,
  });
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      accepting = false;
    }),
  );
  const isOpen = (target: BrowserPageEmulationTarget) =>
    accepting && !released.has(target) && !target.isDestroyed();
  const enter = (target: BrowserPageEmulationTarget) => {
    if (!isOpen(target)) return Effect.succeed(failed("target-destroyed"));
    // A key is compared by content unless told otherwise. This one is a native page, whose content is
    // large, never the same twice, and throws at every read once it has closed.
    const page = Equal.byReferenceUnsafe(target);
    return RcMap.get(sessions, page).pipe(
      // Whoever comes next tries again.
      Effect.tap((session) => (session.ok ? Effect.void : RcMap.invalidate(sessions, page))),
    );
  };

  /**
   * Commands reach a page in the order they are sent, so none waits for the answer to another. A page
   * that is stuck in a script or a dialog takes them once it goes on, and nobody waits that long.
   */
  const emulate = (
    target: BrowserPageEmulationTarget,
    send: (session: PageSession) => Promise<void>,
  ): Effect.Effect<BrowserPageEmulationResult> =>
    Effect.gen(function* () {
      const session = yield* enter(target);
      if (!session.ok) return session;
      return yield* Effect.tryPromise(() => send(session)).pipe(
        Effect.as({ ok: true } as const),
        // A page that closes takes its running commands with it.
        Effect.catch(() =>
          Effect.sync(() => failed(isOpen(target) ? "cdp-failed" : "target-destroyed")),
        ),
        Effect.timeoutOrElse({
          duration: PAGE_ANSWER_TIMEOUT,
          orElse: () => Effect.succeed(failed("unanswered")),
        }),
      );
    }).pipe(Effect.scoped);

  return {
    restartDebugger,
    syncViewport: (target, viewport) => emulate(target, (session) => session.hold(viewport)),
    syncColorScheme: (target, themeVariant) =>
      emulate(target, (session) => session.send([colorSchemeCommand(themeVariant)])),
    capture: (target, params) =>
      Effect.gen(function* () {
        const session = yield* enter(target);
        if (!session.ok) return null;
        return yield* Effect.tryPromise((signal) => session.capture(params, signal));
      }).pipe(Effect.scoped),
    release: (target) =>
      Effect.suspend(() => {
        released.add(target);
        return RcMap.invalidate(sessions, Equal.byReferenceUnsafe(target));
      }),
  };
});
