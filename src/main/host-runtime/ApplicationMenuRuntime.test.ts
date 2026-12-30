import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { assert, it } from "@effect/vitest";
import type { BrowserWindow, Menu, MenuItemConstructorOptions } from "electron";
import { createCommandKeymapState } from "../../shared/command-keybindings";
import { layer as scopedCallbackRuntimeLive } from "../app/ScopedCallbackRuntime";
import type { WindowRuntimeService } from "../window-runtime/WindowRuntime";
import {
  ApplicationMenuRuntime,
  type ApplicationMenuNativePort,
  live,
} from "./ApplicationMenuRuntime";

type FocusedPage = NonNullable<ReturnType<ApplicationMenuNativePort["getFocusedWebContents"]>>;

const embeddedPage = (page: Partial<FocusedPage>): FocusedPage => ({
  id: 99,
  hostWebContents: { id: 1 },
  getURL: () => "nodex-visualization://card/",
  getZoomLevel: () => 0,
  isDestroyed: () => false,
  redo: () => {},
  reload: () => {},
  reloadIgnoringCache: () => {},
  setZoomLevel: () => {},
  toggleDevTools: () => {},
  undo: () => {},
  ...page,
});

it.effect("owns native menus and refreshes commands without replacing the runtime", () =>
  Effect.gen(function* () {
    const templates: MenuItemConstructorOptions[][] = [];
    const applicationMenus: Array<Menu | null> = [];
    const dockMenus: Array<Menu | null> = [];
    const sent: Array<{ channel: string; args: unknown[] }> = [];
    let newWindowCount = 0;
    let closeCount = 0;
    let zoomLevel = 0;
    const browserPageId = 98;
    const pageZooms: string[] = [];
    const reloaded: string[] = [];
    const inspected: number[] = [];
    let pagesRestored = 0;
    const nativeButtonPositions: Array<{ x: number; y: number }> = [];
    let focused: ReturnType<ApplicationMenuNativePort["getFocusedWebContents"]> = null;
    let listeners: Parameters<ApplicationMenuNativePort["subscribe"]>[0] | null = null;
    const notifyFocus = () => listeners?.focusChanged();
    const window = {
      close: () => {
        closeCount += 1;
      },
      isDestroyed: () => false,
      setWindowButtonPosition: (position: { x: number; y: number }) =>
        nativeButtonPositions.push(position),
      webContents: {
        id: 1,
        isDestroyed: () => false,
        getZoomFactor: () => 1.2 ** zoomLevel,
        getZoomLevel: () => zoomLevel,
        setZoomLevel: (level: number) => {
          zoomLevel = level;
        },
        reload: () => reloaded.push("window"),
        reloadIgnoringCache: () => reloaded.push("window, ignoring its cache"),
        toggleDevTools: () => inspected.push(1),
        send: (channel: string, ...args: unknown[]) => sent.push({ channel, args }),
      },
    } as unknown as BrowserWindow;
    const windows = {
      all: () => [window],
      getLastFocused: () => window,
      events: Stream.never,
    } as unknown as WindowRuntimeService;
    const native: ApplicationMenuNativePort = {
      shouldUseDarkColors: () => false,
      getFocusedWebContents: () => focused,
      findInspected: (tools) =>
        tools.id === 100
          ? embeddedPage({ id: 99, toggleDevTools: () => inspected.push(99) })
          : null,
      buildFromTemplate: (template) => {
        templates.push(template);
        const findItem = (
          items: MenuItemConstructorOptions[],
          id: string,
        ): MenuItemConstructorOptions | undefined => {
          for (const item of items) {
            if (item.id === id) return item;
            if (!Array.isArray(item.submenu)) continue;
            const found = findItem(item.submenu, id);
            if (found) return found;
          }
          return undefined;
        };
        return {
          template,
          getMenuItemById: (id: string) => findItem(template, id),
        } as unknown as Menu;
      },
      homePath: "/tmp/nodex-home",
      isInApplicationsFolder: true,
      setApplicationMenu: (menu) => applicationMenus.push(menu),
      setDockMenu: (menu) => dockMenus.push(menu),
      subscribe: (subscribed) => {
        listeners = subscribed;
        return () => {
          listeners = null;
        };
      },
    };
    const scope = yield* Scope.make();
    const context = yield* Layer.buildWithScope(
      live({
        browser: {
          reloadPage: (webContentsId, ignoreCache) => {
            if (webContentsId !== browserPageId) return false;
            reloaded.push(ignoreCache ? "Browser page, ignoring its cache" : "Browser page");
            return true;
          },
          zoomPage: (webContentsId, zoom) => {
            if (webContentsId !== browserPageId) return false;
            pageZooms.push(String(zoom));
            return true;
          },
          restorePageZooms: () => {
            pagesRestored += 1;
          },
        },
        checkForUpdates: Effect.void,
        initialCommandKeymap: createCommandKeymapState({}, "macOS"),
        isPackaged: true,
        native,
        platform: "darwin",
        requestNewWindow: () => {
          newWindowCount += 1;
        },
        resourcesPath: "/tmp/Nodex.app/Contents/Resources",
        showMessage: () => Effect.succeed({ response: 0, checkboxChecked: false }),
        windows,
      }).pipe(Layer.provide(scopedCallbackRuntimeLive)),
      scope,
    );
    const runtime = Context.get(context, ApplicationMenuRuntime);
    const initialApplicationTemplate = templates.at(-1)!;
    const fileMenu = initialApplicationTemplate.find((item) => item.label === "File");
    const fileItems = fileMenu?.submenu as MenuItemConstructorOptions[];
    const newWindow = fileItems.find((item) => item.id === "file.newWindow");
    const closeWindow = fileItems.find((item) => item.id === "file.closeWindow");
    if (typeof newWindow?.click !== "function" || typeof closeWindow?.click !== "function") {
      throw new Error("Expected native window menu commands");
    }
    newWindow.click({} as never, {} as never, {} as never);
    closeWindow.click({} as never, {} as never, {} as never);
    assert.strictEqual(newWindowCount, 1);
    assert.strictEqual(closeCount, 1);

    const viewMenu = initialApplicationTemplate.find((item) => item.label === "View");
    const viewItems = viewMenu?.submenu as MenuItemConstructorOptions[];
    const viewCommand = (id: string) => {
      const item = viewItems.find((candidate) => candidate.id === id);
      if (typeof item?.click !== "function") throw new Error(`Expected ${id} menu command`);
      item.click({} as never, {} as never, {} as never);
    };
    viewCommand("view.zoomIn");
    viewCommand("view.zoomIn");
    viewCommand("view.zoomOut");
    viewCommand("view.resetZoom");
    assert.strictEqual(zoomLevel, 0);
    assert.deepEqual(nativeButtonPositions, [
      { x: 16, y: 18 },
      { x: 16, y: 21 },
      { x: 16, y: 18 },
      { x: 16, y: 16 },
    ]);
    assert.strictEqual(pagesRestored, 4);
    let guestZoomLevel = 0;
    focused = embeddedPage({
      getZoomLevel: () => guestZoomLevel,
      setZoomLevel: (level) => {
        guestZoomLevel = level;
      },
    });
    viewCommand("view.zoomIn");
    assert.strictEqual(guestZoomLevel, 0.5);
    focused = { ...focused, id: browserPageId };
    viewCommand("view.zoomIn");
    assert.deepEqual(pageZooms, ["in"]);
    assert.strictEqual(guestZoomLevel, 0.5);
    assert.strictEqual(zoomLevel, 0);
    assert.strictEqual(nativeButtonPositions.length, 4);

    // A page with an address of its own loads again by itself. Everything else belongs to the
    // window, as does the content of a card, which a reload of the card alone would lose.
    viewCommand("view.reload");
    viewCommand("view.forceReload");
    assert.deepEqual(reloaded.splice(0), ["Browser page", "Browser page, ignoring its cache"]);
    focused = embeddedPage({
      getURL: () => "nodex-page-file://grant/report.html",
      reload: () => reloaded.push("HTML file"),
    });
    viewCommand("view.reload");
    focused = embeddedPage({ reload: () => reloaded.push("card") });
    viewCommand("view.reload");
    focused = null;
    viewCommand("view.reload");
    viewCommand("view.forceReload");
    assert.deepEqual(reloaded, ["HTML file", "window", "window", "window, ignoring its cache"]);
    viewCommand("view.toggleDevTools");
    focused = embeddedPage({ id: 100 });
    viewCommand("view.toggleDevTools");
    assert.deepEqual(inspected, [1, 99]);
    focused = null;

    const navigateMenu = initialApplicationTemplate.find((item) => item.label === "Navigate");
    const back = (navigateMenu?.submenu as MenuItemConstructorOptions[]).find(
      (item) => item.label === "Back",
    );
    if (typeof back?.click !== "function") throw new Error("Expected Back menu command");
    back.click({} as never, {} as never, {} as never);
    assert.deepEqual(sent, [{ channel: "navigate-back", args: [] }]);

    // What the window's own page leaves unused stays unused; an embedded page's comes to it.
    const palette = viewItems.find((item) => item.accelerator === "CommandOrControl+K");
    if (typeof palette?.click !== "function") throw new Error("Expected a held shortcut");
    assert.isFalse(palette.visible);
    for (const page of [
      { id: 1, hostWebContents: null },
      { id: 97, hostWebContents: { id: 2 } },
      { id: 99, hostWebContents: { id: 1 } },
    ]) {
      focused = embeddedPage(page);
      palette.click({} as never, {} as never, {} as never);
    }
    assert.deepEqual(sent.splice(1), [
      {
        channel: "guest-shortcut-unused",
        args: [{ webContentsId: 99, shortcut: "CmdOrCtrl+K" }],
      },
    ]);
    focused = null;

    // A menu acts again on every repeat of a key that is held.
    const keptFromMenu = (key: string, isAutoRepeat: boolean): boolean => {
      let kept = false;
      listeners?.keyPressed({ setIgnoreMenuShortcuts: (ignore) => (kept = ignore) }, {
        type: "keyDown",
        key,
        code: `Key${key.toUpperCase()}`,
        meta: true,
        isAutoRepeat,
      } as never);
      return kept;
    };
    assert.isFalse(keptFromMenu("j", false));
    assert.isTrue(keptFromMenu("j", true));
    assert.isFalse(keptFromMenu("z", true));

    const edit = initialApplicationTemplate.find((item) => item.role === "editMenu");
    const redo = (edit?.submenu as MenuItemConstructorOptions[]).find(
      (item) => item.id === "edit.redo",
    );
    if (!redo?.click) throw new Error("Expected application-owned native Redo");
    redo.click({} as never, {} as never, {} as never);
    assert.deepEqual(sent.at(-1), { channel: "execute-focused-history", args: ["redo"] });
    let guestRedoCount = 0;
    focused = embeddedPage({
      redo: () => {
        guestRedoCount += 1;
      },
    });
    redo.click({} as never, {} as never, {} as never);
    assert.strictEqual(guestRedoCount, 1);
    assert.strictEqual(sent.length, 2);

    focused = null;
    const generation = yield* runtime.bindHistory(1);
    const ready = {
      status: "ready",
      label: "Move Pages",
      acceptsIntent: true,
      reason: null,
      recoveryActions: [],
    } as const;
    const blocked = {
      status: "blocked",
      label: "Change Status",
      acceptsIntent: false,
      reason: "The Page changed.",
      recoveryActions: ["retry", "reset"],
    } as const;
    const snapshot = {
      ownerId: "view:one",
      generation: 1,
      revision: 3,
      undo: ready,
      redo: blocked,
    };
    yield* runtime.publishHistory(1, { generation, sequence: 2, snapshot });
    assert.strictEqual(redo.label, "Redo Change Status");
    assert.strictEqual(redo.enabled, false);
    yield* runtime.publishHistory(1, { generation, sequence: 1, snapshot: null });
    assert.strictEqual(redo.enabled, false);
    yield* runtime.publishHistory(1, {
      generation,
      sequence: 3,
      snapshot: { ...snapshot, revision: 2, redo: ready },
    });
    assert.strictEqual(redo.enabled, false);
    const nextGeneration = yield* runtime.bindHistory(1);
    yield* runtime.publishHistory(1, { generation, sequence: 4, snapshot });
    assert.strictEqual(redo.label, "Redo");
    assert.strictEqual(redo.enabled, true);
    yield* runtime.publishHistory(1, { generation: nextGeneration, sequence: 1, snapshot });
    focused = embeddedPage({});
    notifyFocus();
    assert.strictEqual(redo.label, "Redo");
    assert.strictEqual(redo.enabled, true);
    focused = null;
    notifyFocus();
    assert.strictEqual(redo.enabled, false);
    yield* runtime.publishHistory(1, { generation: nextGeneration, sequence: 2, snapshot: null });
    assert.strictEqual(redo.enabled, true);

    runtime.refresh(createCommandKeymapState({ newWindow: ["CmdOrCtrl+Alt+N"] }, "macOS"));
    assert.strictEqual(templates.at(-2)?.[0]?.accelerator, "CommandOrControl+Alt+N");
    assert.isNotNull(applicationMenus.at(-1));
    assert.isNotNull(dockMenus.at(-1));

    yield* Scope.close(scope, Exit.void);
    assert.isNull(applicationMenus.at(-1));
    assert.isNull(dockMenus.at(-1));
  }),
);

it.effect("routes renderer menu commands to their requesting window and focused child", () =>
  Effect.gen(function* () {
    const buildMenu = (items: MenuItemConstructorOptions[]): Menu => {
      const nativeItems = items.map((item) => ({
        ...item,
        label: item.label ?? (item.role === "editMenu" ? "Edit" : (item.role ?? "")),
        type: Array.isArray(item.submenu) ? "submenu" : (item.type ?? "normal"),
        visible: item.visible ?? true,
        enabled: item.enabled ?? true,
        submenu: Array.isArray(item.submenu) ? buildMenu(item.submenu) : undefined,
        click: (event: Electron.KeyboardEvent, window: BrowserWindow) =>
          item.click?.({} as never, window, event),
      }));
      const menu = {
        items: nativeItems,
        getMenuItemById: (id: string): unknown => {
          for (const item of nativeItems) {
            if (item.id === id) return item;
            const child = item.submenu?.getMenuItemById(id);
            if (child) return child;
          }
          return null;
        },
      };
      return menu as unknown as Menu;
    };
    const sent: Array<{ id: number; channel: string; payload?: unknown }> = [];
    const closed: number[] = [];
    const windowAt = (id: number) =>
      ({
        isDestroyed: () => false,
        close: () => closed.push(id),
        webContents: {
          id,
          isDestroyed: () => false,
          send: (channel: string, payload: unknown) => sent.push({ id, channel, payload }),
        },
      }) as unknown as BrowserWindow;
    const first = windowAt(1);
    const second = windowAt(2);
    let focused: ReturnType<ApplicationMenuNativePort["getFocusedWebContents"]> = null;
    const scope = yield* Scope.make();
    const context = yield* Layer.buildWithScope(
      live({
        browser: {
          reloadPage: () => false,
          restorePageZooms: () => {},
          zoomPage: () => false,
        },
        platform: "win32",
        initialCommandKeymap: createCommandKeymapState({}, "windows"),
        checkForUpdates: Effect.void,
        isPackaged: false,
        resourcesPath: "/resources",
        requestNewWindow: () => {},
        showMessage: () => Effect.succeed({ response: 0, checkboxChecked: false }),
        windows: {
          all: () => [first, second],
          get: (id: number) => (id === 1 ? first : second),
          getLastFocused: () => second,
          events: Stream.never,
        } as unknown as WindowRuntimeService,
        native: {
          shouldUseDarkColors: () => false,
          getFocusedWebContents: () => focused,
          findInspected: () => null,
          buildFromTemplate: buildMenu,
          homePath: "/tmp",
          isInApplicationsFolder: true,
          setApplicationMenu: () => {},
          setDockMenu: () => {},
          subscribe: () => () => {},
        },
      }).pipe(Layer.provide(scopedCallbackRuntimeLive)),
      scope,
    );
    const runtime = Context.get(context, ApplicationMenuRuntime);
    const snapshot = yield* runtime.snapshot(1);
    const help = snapshot.menus.find((menu) => menu.label === "Help")!;
    const update = help.items.find(
      (item) => item.type !== "separator" && item.label === "Check for Updates…",
    )!;
    assert.isTrue(yield* runtime.invoke(1, update.id));
    assert.deepEqual(
      snapshot.menus.map((menu) => menu.label),
      ["File", "Edit", "View", "Help"],
    );
    const close = snapshot.menus[0]!.items.find(
      (item) => item.type !== "separator" && item.label === "Close Window",
    )!;
    assert.isFalse(yield* runtime.invoke(2, close.id));
    assert.isTrue(yield* runtime.invoke(1, close.id));
    assert.deepEqual(closed, [1]);
    const generation = yield* runtime.bindHistory(1);
    yield* runtime.publishHistory(1, { generation, sequence: 1, snapshot: null });
    let undoCount = 0;
    focused = embeddedPage({
      undo: () => {
        undoCount++;
      },
    });
    const guestSnapshot = yield* runtime.snapshot(1);
    const undo = guestSnapshot.menus[1]!.items.find(
      (item) => item.type !== "separator" && item.label === "Undo",
    )!;
    assert.isTrue(yield* runtime.invoke(1, undo.id));
    assert.strictEqual(undoCount, 1);
    focused = { ...focused, hostWebContents: { id: 2 } };
    assert.isTrue(yield* runtime.invoke(1, undo.id));
    assert.strictEqual(undoCount, 1);
    assert.deepEqual(sent, [{ id: 1, channel: "execute-focused-history", payload: "undo" }]);
    yield* runtime.snapshot(1);
    assert.isFalse(yield* runtime.invoke(1, undo.id));
    yield* Scope.close(scope, Exit.void);
  }),
);
