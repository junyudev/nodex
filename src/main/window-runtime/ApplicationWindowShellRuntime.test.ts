import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import { TestClock } from "effect/testing";
import { EventEmitter } from "node:events";
import type {
  BrowserWindow,
  BrowserWindowConstructorOptions,
  Display,
  WebContents,
} from "electron";
import { it } from "@effect/vitest";
import { describe, expect, test, vi } from "vite-plus/test";
import type { WindowSessionRecord } from "../../shared/window-session";
import { resolveElectronWindowBackdrop } from "../electron-window-backdrop";
import type { WindowRuntimeService } from "./WindowRuntime";
import {
  ApplicationWindowShellRuntime,
  live,
  resolveApplicationWindowShellAppearance,
} from "./ApplicationWindowShellRuntime";

let nextWindowId = 1;

vi.mock("../platform/electron/WindowBackdrop", () => ({ isWindowBackdropSupported: () => true }));

class FakeBrowserWindow extends EventEmitter {
  readonly id = nextWindowId++;
  private destroyed = false;
  readonly #webContents = Object.assign(new EventEmitter(), {
    id: this.id + 100,
    setWindowOpenHandler: () => undefined,
    isDestroyed: () => this.destroyed,
    getZoomFactor: () => this.zoomFactor,
    setBackgroundThrottling: (allowed: boolean) => {
      this.backgroundThrottling = allowed;
    },
  }) as unknown as WebContents;
  backgroundThrottling = false;
  showCount = 0;
  zoomFactor = 1;
  windowButtonPosition: { x: number; y: number } | null = null;
  constructor(private readonly loadFailure: Error | null = null) {
    super();
  }

  get webContents(): WebContents {
    if (this.destroyed) throw new TypeError("Object has been destroyed");
    return this.#webContents;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit("closed");
  }

  focus(): void {}
  isDestroyed(): boolean {
    return this.destroyed;
  }
  loadURL(): Promise<void> {
    return this.loadFailure ? Promise.reject(this.loadFailure) : Promise.resolve();
  }
  maximize(): void {}
  setFullScreen(): void {}
  setWindowButtonPosition(position: { x: number; y: number }): void {
    this.windowButtonPosition = position;
  }
  setTitleBarOverlay(): void {}
  show(): void {
    this.showCount += 1;
  }
  showInactive(): void {
    this.showCount += 1;
  }
}

const session = (id: string, lastFocusedAt: number): WindowSessionRecord =>
  ({
    bounds: { height: 800, mode: "normal", width: 1_200, x: 40, y: 40 },
    id,
    lastFocusedAt,
  }) as unknown as WindowSessionRecord;

describe("ApplicationWindowShellRuntime", () => {
  test("constructs focused macOS shells as first-click native material windows", () => {
    const backdrop = resolveElectronWindowBackdrop({
      bounds: { width: 1_400, height: 900 },
      isFocused: true,
      platform: "darwin",
      prefersDarkColors: false,
      prefersReducedTransparency: false,
      scaleFactor: 2,
    });

    const appearance = resolveApplicationWindowShellAppearance("darwin", backdrop);
    expect(appearance).toMatchObject({
      acceptFirstMouse: true,
      backgroundColor: "#00000000",
      vibrancy: "menu",
    });
    expect(appearance).not.toHaveProperty("transparent");
  });

  // Electron fixes a macOS window's compositor transparency at creation. A shell created opaque
  // that turns its material on later keeps stale translucent pixels, so it is still created with
  // vibrancy and paints its opaque color until attaching applies the opaque surface.
  test.each([
    { reason: "Reduce transparency", bounds: { width: 1_400, height: 900 }, reduced: true },
    { reason: "a large window", bounds: { width: 1_976, height: 1_291 }, reduced: false },
  ])(
    "creates a shell that starts opaque for $reason able to show native material later",
    ({ bounds, reduced }) => {
      const backdrop = resolveElectronWindowBackdrop({
        bounds,
        isFocused: true,
        platform: "darwin",
        prefersDarkColors: true,
        prefersReducedTransparency: reduced,
        scaleFactor: 2,
      });

      expect(backdrop.opaqueWindowSurfaceEnabled).toBe(true);
      const appearance = resolveApplicationWindowShellAppearance("darwin", backdrop);
      expect(appearance).toMatchObject({
        acceptFirstMouse: true,
        backgroundColor: "#000000",
        vibrancy: "menu",
      });
      expect(appearance).not.toHaveProperty("transparent");
    },
  );

  it.effect.each(["last-focused", "personal"] as const)(
    "restores windows on demand once and activates the %s window first",
    (target) => {
      const sessions = [
        { ...session("team", 3), activeSpaceId: "team-space" },
        session("personal", 2),
        session("tertiary", 1),
      ];
      const windows = {
        attach: (_window: BrowserWindow, sessionId: string) =>
          sessions.find((candidate) => candidate.id === sessionId)!,
        markFocused: () => undefined,
        selectStartupSessions: () => sessions,
      } as unknown as WindowRuntimeService;

      return Effect.scoped(
        Effect.gen(function* () {
          const context = yield* Layer.build(
            live({
              createWindow: (_options: BrowserWindowConstructorOptions) =>
                new FakeBrowserWindow() as unknown as BrowserWindow,
              displays: {
                getAllDisplays: () => [
                  {
                    bounds: { height: 1_080, width: 1_920, x: 0, y: 0 },
                    scaleFactor: 2,
                  } as Display,
                ],
                getDisplayMatching: () => ({ scaleFactor: 2 }) as Display,
                getPrimaryDisplay: () => ({ scaleFactor: 2 }) as Display,
              },
              iconPath: "",
              initialRestorePolicy: "all",
              installContextMenu: () => () => undefined,
              platform: "darwin",
              preloadPath: "/tmp/nodex-preload.js",
              rendererUrl: "app://-/index.html",
              theme: { prefersReducedTransparency: false, shouldUseDarkColors: false },
              windows,
            }),
          );
          const shell = Context.get(context, ApplicationWindowShellRuntime);
          expect(shell.claimPendingActivation()).toEqual([]);
          const opened = shell.openInitial(target === "personal" ? target : undefined);
          expect(opened).toHaveLength(3);
          const primary = opened[0] as unknown as FakeBrowserWindow;
          primary.zoomFactor = 1.5;
          primary.webContents.emit("did-finish-load");
          expect(primary.windowButtonPosition).toEqual({ x: 16, y: 28 });
          primary.zoomFactor = 1;
          primary.webContents.emit("did-finish-load");
          expect(primary.windowButtonPosition).toEqual({ x: 16, y: 16 });

          const leases = shell.claimPendingActivation();
          expect(leases.map((lease) => lease.session.id)).toEqual(
            target === "personal"
              ? ["personal", "team", "tertiary"]
              : ["team", "personal", "tertiary"],
          );
          for (const lease of leases) {
            shell.completeActivation(lease.window.webContents.id);
          }
          yield* shell.awaitActivation(opened[0]!.webContents.id);

          const secondary = yield* shell
            .awaitActivation(opened[1]!.webContents.id)
            .pipe(Effect.forkScoped);
          expect(secondary.pollUnsafe()).toBeUndefined();

          shell.reportRenderer(opened[0]!.webContents.id);
          yield* Fiber.join(secondary);
          const tertiary = yield* shell
            .awaitActivation(opened[2]!.webContents.id)
            .pipe(Effect.forkScoped);
          expect(tertiary.pollUnsafe()).toBeUndefined();

          shell.reportRenderer(opened[1]!.webContents.id);
          yield* Fiber.join(tertiary);
          shell.reportRenderer(opened[2]!.webContents.id);

          const dynamicSession = session("dynamic", 4);
          sessions.push(dynamicSession);
          const dynamic = shell.create(dynamicSession);
          const [dynamicLease] = shell.claimPendingActivation();
          expect(dynamicLease?.window).toBe(dynamic);
          shell.completeActivation(dynamic.webContents.id);
          yield* shell.awaitActivation(dynamic.webContents.id);

          for (const window of [...opened, dynamic]) window.destroy();
          expect(shell.openInitial()).toEqual([]);
          expect(shell.claimPendingActivation()).toEqual([]);
        }),
      );
    },
  );

  it.effect("does not reveal a window after it has been closed to the tray", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const initial = session("primary", 1);
        const window = new FakeBrowserWindow();
        const windows = {
          attach: () => initial,
          markFocused: () => undefined,
          selectStartupSessions: () => [initial],
        } as unknown as WindowRuntimeService;
        const display = {
          bounds: { height: 1_080, width: 1_920, x: 0, y: 0 },
          scaleFactor: 2,
        } as Display;
        const context = yield* Layer.build(
          live({
            createIcon: () => ({ isEmpty: () => false }) as Electron.NativeImage,
            createWindow: () => window as unknown as BrowserWindow,
            displays: {
              getAllDisplays: () => [display],
              getDisplayMatching: () => display,
              getPrimaryDisplay: () => display,
            },
            iconPath: "",
            initialRestorePolicy: "all",
            installContextMenu: () => () => undefined,
            platform: "win32",
            preloadPath: "/tmp/nodex-preload.js",
            rendererUrl: "app://-/index.html",
            theme: { prefersReducedTransparency: false, shouldUseDarkColors: false },
            windows,
          }),
        );
        const shell = Context.get(context, ApplicationWindowShellRuntime);
        shell.openInitial();
        // WindowRuntime keeps a tray-hidden window alive, so paint can still finish later.
        window.emit("close");
        window.emit("ready-to-show");
        const [lease] = shell.claimPendingActivation();
        expect(lease?.window).toBe(window);
        shell.completeActivation(window.webContents.id);
        yield* shell.awaitActivation(window.webContents.id);
        yield* TestClock.adjust("2 seconds");
        expect(window.showCount).toBe(0);
        window.destroy();
      }),
    ),
  );

  it.effect("releases each window's menu and watchdogs after Electron destroys it", () => {
    const sessions = [session("primary", 2), session("secondary", 1)];
    const installContextMenu = vi.fn((_window: BrowserWindow) => vi.fn());
    const windows = {
      attach: (_window: BrowserWindow, sessionId: string) =>
        sessions.find((candidate) => candidate.id === sessionId)!,
      markFocused: () => undefined,
      selectStartupSessions: () => sessions,
    } as unknown as WindowRuntimeService;

    return Effect.scoped(
      Effect.gen(function* () {
        const context = yield* Layer.build(
          live({
            createWindow: (_options: BrowserWindowConstructorOptions) =>
              new FakeBrowserWindow() as unknown as BrowserWindow,
            displays: {
              getAllDisplays: () => [
                {
                  bounds: { height: 1_080, width: 1_920, x: 0, y: 0 },
                  scaleFactor: 2,
                } as Display,
              ],
              getDisplayMatching: () => ({ scaleFactor: 2 }) as Display,
              getPrimaryDisplay: () => ({ scaleFactor: 2 }) as Display,
            },
            iconPath: "",
            initialRestorePolicy: "all",
            installContextMenu,
            platform: "darwin",
            preloadPath: "/tmp/nodex-preload.js",
            rendererUrl: "app://-/index.html",
            theme: { prefersReducedTransparency: false, shouldUseDarkColors: false },
            windows,
          }),
        );
        const shell = Context.get(context, ApplicationWindowShellRuntime);
        const [opened, secondary] = shell.openInitial();
        if (!opened || !secondary) throw new Error("Expected both initial windows");

        expect(installContextMenu).toHaveBeenCalledTimes(2);
        expect(installContextMenu).toHaveBeenNthCalledWith(1, opened);
        expect(installContextMenu).toHaveBeenNthCalledWith(2, secondary);
        expect(() => opened.destroy()).not.toThrow();
        expect(installContextMenu.mock.results[0]?.value).toHaveBeenCalledOnce();
        expect(installContextMenu.mock.results[1]?.value).not.toHaveBeenCalled();
        expect(() => secondary.destroy()).not.toThrow();
        expect(installContextMenu.mock.results[1]?.value).toHaveBeenCalledOnce();
        yield* TestClock.adjust("2 seconds");
        expect(shell.claimPendingActivation()).toEqual([]);
      }),
    );
  });

  it.effect(
    "fails activation and requests native recovery when the renderer document fails",
    () => {
      const sessions = [session("primary", 1)];
      const loadFailure = new Error("renderer unavailable");
      const onRendererDocumentLoadFailure = vi.fn();
      const windows = {
        attach: (_window: BrowserWindow, sessionId: string) =>
          sessions.find((candidate) => candidate.id === sessionId)!,
        markFocused: () => undefined,
        selectStartupSessions: () => sessions,
      } as unknown as WindowRuntimeService;

      return Effect.scoped(
        Effect.gen(function* () {
          const context = yield* Layer.build(
            live({
              createWindow: (_options: BrowserWindowConstructorOptions) =>
                new FakeBrowserWindow(loadFailure) as unknown as BrowserWindow,
              displays: {
                getAllDisplays: () => [
                  {
                    bounds: { height: 1_080, width: 1_920, x: 0, y: 0 },
                    scaleFactor: 2,
                  } as Display,
                ],
                getDisplayMatching: () => ({ scaleFactor: 2 }) as Display,
                getPrimaryDisplay: () => ({ scaleFactor: 2 }) as Display,
              },
              iconPath: "",
              initialRestorePolicy: "all",
              installContextMenu: () => () => undefined,
              onRendererDocumentLoadFailure,
              platform: "darwin",
              preloadPath: "/tmp/nodex-preload.js",
              rendererUrl: "app://-/index.html",
              theme: { prefersReducedTransparency: false, shouldUseDarkColors: false },
              windows,
            }),
          );
          const shell = Context.get(context, ApplicationWindowShellRuntime);
          const [opened] = shell.openInitial();
          if (!opened) throw new Error("Expected the initial window");

          yield* Effect.yieldNow;
          const activation = yield* Effect.exit(shell.awaitActivation(opened.webContents.id));
          yield* TestClock.adjust("2 seconds");

          expect(Exit.isFailure(activation)).toBe(true);
          expect((opened as unknown as FakeBrowserWindow).showCount).toBe(0);
          expect(shell.claimPendingActivation()).toEqual([]);
          expect(onRendererDocumentLoadFailure).toHaveBeenCalledOnce();
          expect(onRendererDocumentLoadFailure).toHaveBeenCalledWith({
            cause: loadFailure,
          });
        }),
      );
    },
  );
});
