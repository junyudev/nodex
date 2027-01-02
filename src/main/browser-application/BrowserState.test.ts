import { EventEmitter } from "node:events";
import type { MenuItemConstructorOptions } from "electron";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberSet from "effect/FiberSet";
import * as FileSystem from "effect/FileSystem";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import { describe, expect, vi } from "vite-plus/test";
import {
  BROWSER_SIDEBAR_PARTITION,
  type BrowserSidebarDestroyWebviewRequest,
  type BrowserSidebarOpenNewTabRequest,
  type BrowserSidebarTabIdentity,
  type BrowserUsePresentationRequest,
} from "../../shared/browser-sidebar";
import {
  DEFAULT_BROWSER_DEVICE_TOOLBAR,
  type BrowserPageSize,
} from "../../shared/browser/browser-page-viewport";
import type { BrowserPageRuntime, BrowserSerializedPage } from "../browser/browser-page-store";
import type { BrowserSidebarEvent } from "../browser/BrowserSidebarEventHub";
import { makeBrowserRuntimeRegistry } from "../browser/browser-runtime-registry";
import { makeBrowserPageEmulationRuntime } from "../browser/browser-page-emulation";
import { makeBrowserWebContentsListenerRuntime } from "../browser/BrowserWebContentsListenerRuntime";
import type {
  BrowserPageFrame,
  BrowserWebContentsLike,
} from "../platform/electron/BrowserElectronPlatform";
import type { ElectronPrivacy } from "../platform/electron/ElectronPrivacy";
import { makeTestPrivacy } from "../platform/electron/ElectronPrivacy.test-support";
import { BrowserState } from "./BrowserState";
import { BROWSER_PAGE_DIALOG_MESSAGE_LIMIT } from "../browser/BrowserPageDialogs";
import { makeWebContentsDestructionSubscriptions } from "../platform/electron/WebContentsDestructionSubscriptions";
import type { BrowserPermissionStore } from "../browser/browser-permission-store";
import {
  makeBrowserSiteZoomStore,
  type BrowserSiteZooms,
} from "../browser/browser-site-zoom-store";

const identity = {
  browserConversationId: "conversation-1",
  browserViewScopeId: "scope-1",
  browserTabId: "tab-1",
} as const;

class FakeWebContents extends EventEmitter {
  constructor(readonly id = 101) {
    super();
  }

  readonly debugger = Object.assign(new EventEmitter(), {
    attach: () => undefined,
    detach: () => undefined,
    isAttached: () => true,
    sendCommand: async (_method: string): Promise<unknown> => undefined,
  });
  readonly loadUrls: string[] = [];
  readonly loadedMuted: boolean[] = [];
  readonly searches: string[] = [];
  /** The key of the page's entry in its history. */
  historyEntry = "entry-1";
  readonly mainFrame = {
    executeJavaScript: async (): Promise<unknown> => this.historyEntry,
    frames: [],
    framesInSubtree: [] as BrowserPageFrame[],
    frameTreeNodeId: 1,
    origin: "https://example.com",
  };
  audible = false;
  audioMuted = false;
  destroyed = false;
  loading = false;
  title = "New tab";
  url = "about:blank";
  loadPromise: Promise<void> | null = null;
  restorePromise: Promise<void> | null = null;
  restoredHistory: BrowserSerializedPage["navigation"] | null = null;
  historyEntries: BrowserSerializedPage["navigation"]["entries"] = [
    { title: "New tab", url: "about:blank" },
  ];
  historyActiveIndex = 0;
  readonly navigationHistory = {
    clear: () => undefined,
    getActiveIndex: () => this.historyActiveIndex,
    getAllEntries: () => this.historyEntries,
    restore: async (options: {
      entries: BrowserSerializedPage["navigation"]["entries"];
      index?: number;
    }) => {
      if (this.restorePromise) await this.restorePromise;
      const currentIndex = options.index ?? options.entries.length - 1;
      this.restoredHistory = { currentIndex, entries: options.entries };
      this.historyEntries = options.entries;
      this.historyActiveIndex = currentIndex;
      const active = options.entries[currentIndex];
      if (!active) return;
      this.url = active.url;
      this.title = active.title;
    },
  };
  readonly fetched: unknown[] = [];
  readonly session = {
    fetch: async (...request: readonly unknown[]) => {
      this.fetched.push(request);
      return new Response(new Uint8Array([1]), { headers: { "content-type": "image/png" } });
    },
  };

  canGoBack() {
    return false;
  }
  canGoForward() {
    return false;
  }
  async capturePage() {
    return { isEmpty: () => false };
  }
  getTitle() {
    return this.title;
  }
  getURL() {
    return this.url;
  }
  private asked = -1;
  /** As in Electron, `findNext` begins a search, and requests have numbers from 0 on. */
  findInPage(
    query: string,
    { findNext, forward = true }: { findNext: boolean; forward?: boolean },
  ) {
    this.searches.push(`${findNext ? "search " : ""}${forward ? "next" : "previous"} ${query}`);
    return (this.asked += 1);
  }
  stopFindInPage() {
    this.searches.push("stop");
  }
  goBack() {}
  goForward() {}
  inspectElement() {}
  readonly copiedAt: [number, number][] = [];
  copyImageAt(x: number, y: number) {
    this.copiedAt.push([x, y]);
  }
  readonly saved: [string, unknown][] = [];
  downloadURL(url: string, options?: unknown) {
    this.saved.push([url, options]);
  }
  isDestroyed() {
    return this.destroyed;
  }
  isLoading() {
    return this.loading;
  }
  isCurrentlyAudible() {
    return this.audible;
  }
  setAudioMuted(muted: boolean) {
    this.audioMuted = muted;
  }
  /** As Chromium reports it: also for a page whose output is muted, and for every short gap. */
  sound(audible: boolean) {
    this.audible = audible;
    this.emit("audio-state-changed");
  }
  loadURL(url: string) {
    this.loadUrls.push(url);
    this.loadedMuted.push(this.audioMuted);
    this.url = url;
    return this.loadPromise ?? Promise.resolve();
  }
  reload() {}
  reloadIgnoringCache() {}
  send() {}
  windowOpenHandler:
    | ((details: { url: string; disposition: string }) => { action: "deny" | "allow" })
    | null = null;
  setWindowOpenHandler(
    handler: (details: { url: string; disposition: string }) => { action: "deny" | "allow" },
  ) {
    this.windowOpenHandler = handler;
  }
  backgroundThrottling = true;
  setBackgroundThrottling(enabled: boolean) {
    this.backgroundThrottling = enabled;
  }
  zoomFactor = 1;
  getZoomFactor() {
    return this.zoomFactor;
  }
  setZoomFactor(factor: number) {
    this.zoomFactor = factor;
  }
  stop() {}
}

function makeMemoryPages(initial: readonly BrowserSerializedPage[] = []): {
  readonly pages: Map<string, BrowserSerializedPage>;
  readonly runtime: BrowserPageRuntime;
} {
  const pages = new Map(initial.map((page) => [page.browserStorageId, page]));
  return {
    pages,
    runtime: {
      clear: Effect.sync(() => pages.clear()),
      delete: (browserStorageId) => Effect.sync(() => void pages.delete(browserStorageId)),
      get: (browserStorageId) => Effect.sync(() => pages.get(browserStorageId) ?? null),
      reassociate: (sourceStorageId, targetStorageId) =>
        Effect.sync(() => {
          const page = pages.get(sourceStorageId);
          if (!page) return;
          pages.delete(sourceStorageId);
          pages.set(targetStorageId, { ...page, browserStorageId: targetStorageId });
        }),
      set: (page) => Effect.sync(() => void pages.set(page.browserStorageId, page)),
      setAudioMuted: (browserStorageId, audioMuted) =>
        Effect.sync(() => {
          const page = pages.get(browserStorageId);
          if (page) pages.set(browserStorageId, { ...page, audioMuted });
        }),
    },
  };
}

const makeFixture = (
  options: {
    readonly contents?: FakeWebContents;
    readonly replacement?: FakeWebContents;
    readonly page?: BrowserSerializedPage;
    readonly permissionStore?: BrowserPermissionStore;
    readonly siteZooms?: BrowserSiteZooms;
    readonly privacy?: ElectronPrivacy["Service"];
    readonly saveBrowserImage?: ConstructorParameters<typeof BrowserState>[0]["saveBrowserImage"];
    readonly siteStatus?: ConstructorParameters<typeof BrowserState>[0]["siteStatus"];
  } = {},
) =>
  Effect.gen(function* () {
    const contents = options.contents ?? new FakeWebContents();
    const owner = Object.assign(new EventEmitter(), {
      id: 7,
      isDestroyed: () => false,
      setBackgroundThrottling: () => undefined,
    });
    const events: BrowserSidebarEvent[] = [];
    const menus: MenuItemConstructorOptions[][] = [];
    /** What the clipboard has been given. */
    const copied: unknown[] = [];
    const externalUrls: string[] = [];
    const clearedStorage: { partition: string; origin: string | undefined }[] = [];
    const leavePage = { accept: false, requests: [] as number[] };
    const pages = makeMemoryPages(options.page ? [options.page] : []);
    const runBackground = yield* FiberSet.makeRuntime<never, void, never>();
    const runtimeRegistry = makeBrowserRuntimeRegistry();
    const state = new BrowserState({
      rendererDestruction: yield* makeWebContentsDestructionSubscriptions,
      permissionStore: options.permissionStore,
      electron: {
        confirmLeavePage: (ownerId) => {
          leavePage.requests.push(ownerId);
          return leavePage.accept;
        },
        sessionFromPartition: ((partition: string) => ({
          clearCache: async () => undefined,
          clearData: async () => undefined,
          clearStorageData: async (options?: { origin?: string }) => {
            clearedStorage.push({ partition, origin: options?.origin });
          },
        })) as never,
        openExternal: async (url) => {
          externalUrls.push(url);
        },
        pictures: {
          fromScreen: (captured) => captured,
          compose: () => assert.fail("Nothing is taken in parts"),
          toStill: () => assert.fail("Nothing is covered"),
        },
        decodeImage: () => Effect.succeed(decodedImage as never),
        presentContextMenu: (template) => void menus.push(template),
        webContentsFromId: (webContentsId) => {
          if (webContentsId === 7) return owner as unknown as BrowserWebContentsLike;
          const guest = webContentsId === contents.id ? contents : options.replacement;
          return guest?.id === webContentsId ? (guest as unknown as BrowserWebContentsLike) : null;
        },
      },
      clipboard: {
        writeImage: (image) => Effect.sync(() => void copied.push(image)),
        writeText: (text) => Effect.sync(() => void copied.push(text)),
      },
      events: { publish: (event) => events.push(event) },
      fork: (effect) => void runBackground(effect),
      logger: { debug: () => undefined, info: () => undefined, warn: () => undefined },
      pageEmulation: yield* makeBrowserPageEmulationRuntime,
      pageStore: pages.runtime,
      siteZooms: options.siteZooms ?? { get: () => 100, set: () => Effect.void },
      privacy: options.privacy ?? makeTestPrivacy().privacy,
      runtimeRegistry,
      saveBrowserImage:
        options.saveBrowserImage ??
        (() => {
          throw new Error("Unexpected browser image save");
        }),
      siteStatus: options.siteStatus ?? {
        cachedCommentModeBlocked: () => false,
        isCommentModeBlocked: () => Effect.succeed(false),
      },
      webContentsListeners: yield* makeBrowserWebContentsListenerRuntime,
    });
    return {
      contents,
      owner,
      events,
      menus,
      copied,
      externalUrls,
      clearedStorage,
      leavePage,
      pages: pages.pages,
      runtimeRegistry,
      state,
    };
  });

const registerTab = (
  state: BrowserState,
  browserStorageId = "browser:durable",
  initialUrl = "about:blank",
) =>
  state.handleCommand({
    type: "register-tab",
    ...identity,
    browserStorageId,
    projectId: "project-1",
    initialUrl,
    title: "Browser",
  });

/** Has a page searched, and waits until it is asked. */
const searchFor = (state: BrowserState, query: string) =>
  state
    .handleCommand({ type: "set-find-query", ...identity, query })
    .pipe(Effect.andThen(TestClock.adjust(0)));

function readTab(state: BrowserState, tabIdentity: BrowserSidebarTabIdentity = identity) {
  const tab = state
    .getStateSnapshot()
    .tabs.find(
      (candidate) =>
        candidate.browserConversationId === tabIdentity.browserConversationId &&
        candidate.browserViewScopeId === tabIdentity.browserViewScopeId &&
        candidate.browserTabId === tabIdentity.browserTabId,
    );
  if (!tab) throw new Error("Missing Browser tab");
  return tab;
}

/** Its person clicks somewhere in the page. */
const click = (contents: FakeWebContents) =>
  contents.emit("before-mouse-event", {}, { type: "mouseDown" });

const decodedImage = { isEmpty: () => false };

const pageMenuParams = {
  x: 30,
  y: 60,
  linkURL: "",
  srcURL: "",
  mediaType: "none",
  hasImageContents: false,
  isEditable: false,
  selectionText: "",
  formControlType: "none",
  frame: null as object | null,
  frameURL: "https://example.com/",
  referrerPolicy: "default",
  mediaFlags: { canSave: false },
  editFlags: { canCopy: true, canCut: false, canPaste: false },
};

/** Opens the page menu, and answers with its items by their ids. A line between them is "|". */
function openPageMenu(
  { contents, menus }: { contents: FakeWebContents; menus: MenuItemConstructorOptions[][] },
  params: Partial<typeof pageMenuParams>,
) {
  contents.emit("context-menu", {}, { ...pageMenuParams, ...params });
  const template = menus.at(-1) ?? [];
  return {
    ids: template.map(({ id, type }) => (type === "separator" ? "|" : id)).join(" "),
    pick: (id: string) => {
      const item = template.find((candidate) => candidate.id === id);
      if (!item?.click) throw new Error(`The page menu has no ${id}`);
      (item.click as () => void)();
      return TestClock.adjust(0);
    },
  };
}

/** An Agent starts to work in the tab. */
const takeTab = (state: BrowserState) =>
  state.upsertBrowserUseTab({
    ...readTab(state),
    codexSessionId: "session-1",
    viewportSize: null,
  });

const hostRoute = {
  ...identity,
  browserStorageId: "browser:durable",
  rendererInstanceId: "renderer-1",
  hostGeneration: 1,
  mountGeneration: 2,
} as const;

type HostRoute = {
  -readonly [Key in keyof typeof hostRoute]: (typeof hostRoute)[Key] extends number
    ? number
    : string;
};

const claimHost = (
  state: BrowserState,
  route: HostRoute = hostRoute,
  hostKind: "panel" | "retained" | "background" = "panel",
) =>
  Effect.gen(function* () {
    const context = { ownerWebContentsId: 7 };
    yield* state.handleCommand(
      {
        type: "register-renderer-session",
        browserViewScopeId: route.browserViewScopeId,
        rendererInstanceId: route.rendererInstanceId,
      },
      context,
    );
    const registered = yield* state.handleCommand(
      {
        ...route,
        type: "register-host",
        hostKind,
        themeVariant: "light",
      },
      context,
    );
    assert.isTrue(registered.ok);
  });

const syncHost = (
  state: BrowserState,
  { browserStorageId: _storage, ...route }: HostRoute = hostRoute,
  presented = true,
) =>
  state.handleCommand(
    {
      ...route,
      type: "sync-host",
      hostKind: "panel",
      shownScale: presented ? 1 : null,
      visible: presented,
      themeVariant: "light",
    },
    { ownerWebContentsId: 7 },
  );

const admitGuest = (state: BrowserState, route: HostRoute = hostRoute) => {
  const admission = state.authorizeWebviewAttachment(7, route);
  if (!admission.ok) throw new Error(`Browser guest was refused: ${admission.reason}`);
  return admission.authorization.attachToken;
};

/** The renderer claims a panel, Electron attaches its guest, and the panel shows it. */
const attachGuest = (state: BrowserState, guestId = 101, route: HostRoute = hostRoute) =>
  Effect.gen(function* () {
    yield* claimHost(state, route);
    assert.isTrue(state.attachGuest(admitGuest(state, route), 7, guestId));
    yield* syncHost(state, route);
    yield* Effect.yieldNow;
  });

describe("BrowserState semantic capability", () => {
  it.effect("binds durable history to one storage identity and admits direct navigation", () =>
    Effect.gen(function* () {
      const page: BrowserSerializedPage = {
        schemaVersion: 1,
        runtime: "electron-webview",
        browserStorageId: "browser:durable",
        identity,
        title: "Restored",
        url: "https://example.com/restored",
        updatedAt: 1,
        navigation: {
          currentIndex: 0,
          entries: [{ title: "Restored", url: "https://example.com/restored" }],
        },
      };
      const { contents, state } = yield* makeFixture({ page });
      const registered = yield* registerTab(state);
      expect(registered).toMatchObject({
        ok: true,
        snapshot: { browserStorageId: "browser:durable", url: page.url },
      });

      expect(yield* registerTab(state, "browser:forged")).toEqual({
        ok: false,
        message: "Browser storage identity does not match the registered tab",
      });
      expect(
        yield* state.handleCommand({
          type: "navigate",
          ...identity,
          url: "javascript:alert(document.cookie)",
        }),
      ).toMatchObject({ ok: true, snapshot: { url: "javascript:alert(document.cookie)" } });
      assert.deepEqual(contents.loadUrls, []);
    }),
  );

  it.effect("lets an open page name itself when its window registers the tab again", () =>
    Effect.gen(function* () {
      const { contents, state } = yield* attachedBrowserFixture();
      const page = { title: "News (3)", faviconUrl: "https://example.com/new.png" };
      contents.title = page.title;
      contents.emit("page-favicon-updated", {}, [page.faviconUrl]);
      const kept = { title: "News", faviconUrl: "https://example.com/old.png" };
      const register = (tabIdentity: BrowserSidebarTabIdentity, initialUrl: string) =>
        state.handleCommand({
          type: "register-tab",
          ...tabIdentity,
          projectId: "project-1",
          initialUrl,
          ...kept,
        });
      expect(yield* register(identity, "https://example.com/page")).toMatchObject({
        ok: true,
        snapshot: page,
      });

      // Without a page, the tab goes by what its window kept.
      const blank = { ...identity, browserTabId: "browser-tab-blank" };
      yield* state.handleCommand({
        type: "register-tab",
        ...blank,
        projectId: "project-1",
        initialUrl: "about:blank",
      });
      expect(yield* register(blank, "about:blank")).toMatchObject({ ok: true, snapshot: kept });
    }),
  );

  const savedPage: BrowserSerializedPage = {
    schemaVersion: 1,
    runtime: "electron-webview",
    browserStorageId: "browser:durable",
    identity,
    title: "Saved",
    url: "file:///saved.html",
    updatedAt: 1,
    navigation: {
      currentIndex: 1,
      entries: [
        { title: "First", url: "file:///first.html" },
        { title: "Saved", url: "file:///saved.html" },
      ],
    },
  };

  it.effect("honors an address entered before attachment even when history exists", () =>
    Effect.gen(function* () {
      const { state, contents } = yield* makeFixture({ page: savedPage });
      yield* registerTab(state);
      const url = "https://new.example/";
      yield* state.handleCommand({ ...identity, type: "navigate", url });
      yield* attachGuest(state);
      expect(contents.loadUrls).toEqual([url]);
      expect(contents.restoredHistory).toBeNull();
    }),
  );

  it.effect("falls back once and keeps the last history until a replacement commits", () =>
    Effect.gen(function* () {
      const { state, contents, pages } = yield* makeFixture({ page: savedPage });
      contents.navigationHistory.restore = async () => {
        throw new Error("Invalid history");
      };
      yield* registerTab(state);
      yield* attachGuest(state);
      expect(contents.loadUrls).toEqual([savedPage.url]);
      contents.emit("did-start-navigation", { url: savedPage.url, isMainFrame: true });
      contents.emit("did-fail-load", {}, -6, "ERR_FILE_NOT_FOUND", savedPage.url, true);
      contents.emit("did-stop-loading");
      expect(readTab(state).failure?.kind).toBe("file-missing");
      expect(pages.get(savedPage.browserStorageId)).toEqual(savedPage);
      contents.historyEntries = [{ url: savedPage.url, title: "Recovered" }];
      contents.emit("did-start-navigation", { url: savedPage.url, isMainFrame: true });
      contents.emit("did-navigate", {}, savedPage.url);
      expect(readTab(state).failure).toBeUndefined();
      expect(pages.get(savedPage.browserStorageId)?.navigation.entries).toEqual(
        contents.historyEntries,
      );
    }),
  );

  it.effect("gives a returning page its looks at once, and has it back once it commits", () =>
    Effect.gen(function* () {
      const contents = new FakeWebContents();
      const sent: string[] = [];
      contents.debugger.sendCommand = async (method) => void sent.push(method);
      // One of its pictures never arrives.
      contents.restorePromise = new Promise<void>(() => undefined);
      const { state, events } = yield* makeFixture({ contents, page: savedPage });
      const attached = () => events.filter(({ kind }) => kind === "webviewAttached").length;
      yield* registerTab(state);
      yield* attachGuest(state);
      expect(sent).toEqual([
        "Emulation.setEmulatedMedia",
        "Emulation.clearDeviceMetricsOverride",
        "Emulation.setTouchEmulationEnabled",
      ]);
      expect([readTab(state).lifecycleState, attached()]).toEqual(["restoring", 0]);

      contents.emit("did-start-navigation", { url: savedPage.url, isMainFrame: true });
      contents.emit("did-navigate", {}, savedPage.url);
      yield* Effect.yieldNow;
      expect([readTab(state).lifecycleState, attached()]).toEqual(["live-attached", 1]);
    }),
  );

  for (const action of ["release", "stop", "navigate"] as const) {
    it.effect("ignores a late history failure after " + action, () =>
      Effect.gen(function* () {
        const { state, contents, pages } = yield* makeFixture({ page: savedPage });
        let rejectRestore!: (error: Error) => void;
        contents.restorePromise = new Promise<void>((_, reject) => {
          rejectRestore = reject;
        });
        yield* registerTab(state);
        yield* attachGuest(state);
        if (action === "release") {
          contents.destroyed = true;
          contents.emit("destroyed");
        }
        if (action === "stop") yield* state.handleCommand({ ...identity, type: "stop" });
        if (action === "navigate")
          yield* state.handleCommand({
            ...identity,
            type: "navigate",
            url: "https://new.example/",
          });
        rejectRestore(new Error("Late history error"));
        yield* Effect.yieldNow;
        expect(readTab(state).webContentsId).toBe(action === "release" ? null : contents.id);
        expect(contents.loadUrls).toEqual(action === "navigate" ? ["https://new.example/"] : []);
        expect(readTab(state).failure).toBeUndefined();
        expect(pages.get(savedPage.browserStorageId)).toEqual(savedPage);
      }),
    );
  }

  it.effect("retries the address of a stopped first load until a page takes its place", () =>
    Effect.gen(function* () {
      const { state, contents } = yield* makeFixture();
      const url = "https://first.example/";
      yield* registerTab(state, "browser:durable", url);
      yield* attachGuest(state);
      contents.url = "about:blank";
      contents.emit("did-start-navigation", { url, isMainFrame: true });
      yield* state.handleCommand({ ...identity, type: "reload" });
      yield* Effect.yieldNow;
      expect(contents.loadUrls).toEqual([url, url]);

      contents.url = "";
      contents.emit("did-start-navigation", { url, isMainFrame: true });
      yield* state.handleCommand({ ...identity, type: "stop" });
      contents.emit("did-fail-load", {}, -3, "ERR_ABORTED", url, true);
      contents.emit("did-stop-loading");
      expect(readTab(state)).toMatchObject({ url, stoppedBeforeFirstPage: true, isLoading: false });
      assert.isUndefined(readTab(state).pendingUrl);
      yield* state.handleCommand({ ...identity, type: "reload" });
      yield* Effect.yieldNow;
      expect(contents.loadUrls).toEqual([url, url, url]);

      contents.emit("did-start-navigation", { url, isMainFrame: true });
      contents.emit("did-navigate", {}, url);
      contents.emit("did-start-navigation", { url: "https://second.example/", isMainFrame: true });
      yield* state.handleCommand({ ...identity, type: "stop" });
      contents.emit("did-stop-loading");
      expect(readTab(state)).toMatchObject({ url, stoppedBeforeFirstPage: false });
      const reloaded: string[] = [];
      contents.reloadIgnoringCache = () => void reloaded.push(contents.url);
      yield* state.handleCommand({ ...identity, type: "reload", ignoreCache: true });
      expect(reloaded).toEqual([url]);
    }),
  );

  it.effect("keeps the current main frame through cancellation, redirects and late failures", () =>
    Effect.gen(function* () {
      const { state, contents } = yield* makeFixture();
      yield* registerTab(state);
      yield* attachGuest(state);
      const a = "https://first.example/";
      const b = "https://second.example/";
      const c = "https://redirect.example/";
      contents.emit("did-start-navigation", { url: a, isMainFrame: true });
      contents.emit("did-start-navigation", { url: b, isMainFrame: true });
      contents.emit("did-navigate", {}, a);
      contents.emit("did-fail-provisional-load", {}, -3, "ERR_ABORTED", a, true);
      contents.emit("did-fail-load", {}, -105, "ERR_NAME_NOT_RESOLVED", a, true);
      contents.emit("did-fail-load", {}, -105, "ERR_NAME_NOT_RESOLVED", b, false);
      expect(readTab(state)).toMatchObject({ pendingUrl: b, isWaitingForResponse: true });
      expect(readTab(state).failure).toBeUndefined();
      contents.emit("did-redirect-navigation", { url: c, isMainFrame: true });
      contents.emit("did-fail-load", {}, -105, "ERR_NAME_NOT_RESOLVED", c, true);
      expect(readTab(state).failure).toMatchObject({ kind: "dns", failedUrl: c });
      yield* state.handleCommand({ ...identity, type: "reload" });
      yield* Effect.yieldNow;
      expect(contents.loadUrls.at(-1)).toBe(c);
      contents.emit("did-start-navigation", { url: c, isMainFrame: true });
      contents.emit("did-navigate", {}, c);
      contents.emit("did-fail-load", {}, -105, "ERR_NAME_NOT_RESOLVED", c, true);
      expect(readTab(state).failure).toBeUndefined();
    }),
  );

  it.effect("adopts a guest only for its exact Electron owner", () =>
    Effect.gen(function* () {
      const { state } = yield* makeFixture();
      yield* registerTab(state);
      yield* claimHost(state);
      assert.isFalse(state.attachGuest(admitGuest(state), 8, 101));
      assert.isNull(readTab(state).webContentsId);
      assert.isTrue(state.attachGuest(admitGuest(state), 7, 101));
      assert.strictEqual(readTab(state).webContentsId, 101);
    }),
  );

  it.effect("makes a blank background tab live as soon as Electron attaches its guest", () =>
    Effect.gen(function* () {
      const { contents, events, state } = yield* makeFixture();
      yield* registerTab(state);
      yield* claimHost(state, hostRoute, "retained");
      assert.isTrue(state.attachGuest(admitGuest(state), 7, contents.id));
      yield* Effect.yieldNow;
      expect(readTab(state)).toMatchObject({
        webContentsId: contents.id,
        lifecycleState: "live-detached",
        presented: false,
      });
      expect(contents.loadUrls).toEqual(["about:blank"]);
      expect(events).toContainEqual({ kind: "webviewAttached", value: identity });
    }),
  );

  it.effect("refuses a guest whose tab closed while Electron was attaching it", () =>
    Effect.gen(function* () {
      const { runtimeRegistry, state } = yield* makeFixture();
      yield* registerTab(state);
      yield* claimHost(state);
      const attachToken = admitGuest(state);
      yield* state.closeBrowserTab(identity);
      assert.isFalse(state.attachGuest(attachToken, 7, 101));
      expect(runtimeRegistry.getDiagnosticSnapshot()).toMatchObject({ guests: 0, hosts: 0 });
    }),
  );

  it.effect("rejects a presentation sync that no longer owns the physical host generation", () =>
    Effect.gen(function* () {
      const { state } = yield* makeFixture();
      yield* registerTab(state);
      const context = { ownerWebContentsId: 7 };
      yield* state.handleCommand(
        {
          type: "register-renderer-session",
          browserViewScopeId: identity.browserViewScopeId,
          rendererInstanceId: "renderer-1",
        },
        context,
      );
      yield* state.handleCommand(
        {
          type: "register-host",
          ...identity,
          browserStorageId: "browser:durable",
          rendererInstanceId: "renderer-1",
          hostGeneration: 1,
          mountGeneration: 3,
          hostKind: "retained",
          themeVariant: "dark",
        },
        context,
      );

      const result = yield* state.handleCommand(
        {
          type: "sync-host",
          ...identity,
          rendererInstanceId: "renderer-1",
          hostGeneration: 2,
          mountGeneration: 3,
          hostKind: "retained",
          shownScale: null,
          themeVariant: "dark",
          visible: false,
        },
        context,
      );

      expect(result).toMatchObject({ ok: false });
    }),
  );

  it.effect("broadcasts nothing when a host reports the presentation it already has", () =>
    Effect.gen(function* () {
      const { state, events } = yield* makeFixture();
      yield* registerTab(state);
      const context = { ownerWebContentsId: 7 };
      const host = {
        ...identity,
        rendererInstanceId: "renderer-1",
        hostGeneration: 1,
        mountGeneration: 3,
        themeVariant: "dark" as const,
      };
      yield* state.handleCommand(
        {
          type: "register-renderer-session",
          browserViewScopeId: identity.browserViewScopeId,
          rendererInstanceId: "renderer-1",
        },
        context,
      );
      for (const hostKind of ["background", "panel"] as const) {
        yield* state.handleCommand(
          {
            type: "register-host",
            ...host,
            browserStorageId: "browser:durable",
            hostKind,
          },
          context,
        );
        const sync = () =>
          state.handleCommand(
            {
              type: "sync-host",
              ...host,
              hostKind,
              shownScale: hostKind === "panel" ? 1 : null,
              visible: hostKind === "panel",
            },
            context,
          );
        assert.isTrue((yield* sync()).ok);
        const settled = readTab(state);
        events.length = 0;
        // The renderer reconciles its hosts after every broadcast, so this must not answer
        // with another one.
        assert.isTrue((yield* sync()).ok);
        expect(events.filter((event) => event.kind === "state")).toEqual([]);
        expect(readTab(state)).toEqual(settled);
      }
    }),
  );

  it.effect("gives the guest to the presentation that is current when it attaches", () =>
    Effect.gen(function* () {
      const { state } = yield* makeFixture();
      yield* registerTab(state);
      yield* claimHost(state, hostRoute, "retained");
      const attachToken = admitGuest(state);
      yield* claimHost(state, { ...hostRoute, mountGeneration: 3 });
      assert.isTrue(state.attachGuest(attachToken, 7, 101));
      assert.strictEqual(readTab(state).mountGeneration, 3);
    }),
  );

  it.effect("keeps a page that a new presentation claims while it is being put away", () =>
    Effect.gen(function* () {
      const { contents, events, state } = yield* makeFixture();
      yield* registerTab(state);
      yield* attachGuest(state);
      yield* state.handleCommand({ type: "navigate", ...identity, url: "about:blank" });
      const request = events.findLast((event) => event.kind === "destroyWebview");
      if (request?.kind !== "destroyWebview") throw new Error("Missing teardown request");

      yield* claimHost(state, { ...hostRoute, mountGeneration: 3 });
      expect(readTab(state)).toMatchObject({ mountGeneration: 3, webContentsId: contents.id });
      yield* state.handleWebviewDestroyed({ ...request.value, disposition: "rejected" });
      assert.strictEqual(readTab(state).webContentsId, contents.id);
    }),
  );

  it.effect("lets a page the renderer declined to destroy be put away again", () =>
    Effect.gen(function* () {
      const { events, runtimeRegistry, state } = yield* makeFixture();
      yield* registerTab(state);
      yield* attachGuest(state);
      yield* state.handleCommand({ type: "navigate", ...identity, url: "about:blank" });
      const request = events.findLast((event) => event.kind === "destroyWebview");
      if (request?.kind !== "destroyWebview") throw new Error("Missing teardown request");
      assert.isFalse(runtimeRegistry.authorizeAttachment(7, hostRoute).ok);
      yield* state.handleWebviewDestroyed({ ...request.value, disposition: "rejected" });
      assert.isTrue(runtimeRegistry.authorizeAttachment(7, hostRoute).ok);
    }),
  );

  it.effect("ignores stale destroy acknowledgements and releases the exact mount generation", () =>
    Effect.gen(function* () {
      const { contents, events, state } = yield* makeFixture();
      contents.url = "https://example.com";
      yield* registerTab(state);
      yield* attachGuest(state);
      yield* state.handleCommand({ type: "navigate", ...identity, url: "about:blank" });
      const request = events.findLast(
        (event): event is Extract<BrowserSidebarEvent, { kind: "destroyWebview" }> =>
          event.kind === "destroyWebview",
      )?.value;
      if (!request) return yield* Effect.die("Missing destroy request");

      yield* state.handleWebviewDestroyed({
        ...identity,
        mountGeneration: 1,
        reason: "reset",
        teardownId: "stale",
        disposition: "destroyed",
      });
      assert.strictEqual(readTab(state).webContentsId, contents.id);

      yield* state.handleWebviewDestroyed({
        ...(request satisfies BrowserSidebarDestroyWebviewRequest),
        disposition: "destroyed",
      });
      assert.isNull(readTab(state).webContentsId);
      assert.strictEqual(contents.listenerCount("did-start-navigation"), 0);
      assert.strictEqual(contents.listenerCount("destroyed"), 0);
    }),
  );

  it.effect("projects waiting, loading, committed, and settled navigation in causal order", () =>
    Effect.gen(function* () {
      const contents = new FakeWebContents();
      let finishLoad!: () => void;
      contents.loadPromise = new Promise<void>((resolve) => {
        finishLoad = resolve;
      });
      const { state } = yield* makeFixture({ contents });
      yield* registerTab(state);
      yield* attachGuest(state);

      yield* state.handleCommand({ type: "navigate", ...identity, url: "https://example.com" });
      expect(readTab(state)).toMatchObject({ isLoading: true, isWaitingForResponse: true });
      contents.loading = true;
      contents.emit("did-start-navigation", { url: "https://example.com/", isMainFrame: true });
      expect(readTab(state)).toMatchObject({ isLoading: true, isWaitingForResponse: true });
      contents.url = "https://example.com/";
      contents.emit("did-navigate", {}, contents.url);
      expect(readTab(state)).toMatchObject({ isLoading: true, isWaitingForResponse: false });
      contents.loading = false;
      contents.emit("did-stop-loading");
      expect(readTab(state)).toMatchObject({ isLoading: false, isWaitingForResponse: false });
      finishLoad();
    }),
  );

  it.effect("reads what a page found, and searches the page that comes next for the same", () =>
    Effect.gen(function* () {
      const { contents, state } = yield* makeFixture();
      yield* registerTab(state, "browser:durable", "https://example.com/");
      yield* attachGuest(state);
      const find = (type: "find-next" | "find-previous" | "close-find") =>
        state
          .handleCommand({ type, ...identity, atMatch: true })
          .pipe(Effect.andThen(TestClock.adjust(0)));
      const answer = (requestId: number, matches: number, activeMatchOrdinal = 1) => {
        contents.emit("found-in-page", {}, { requestId, matches, activeMatchOrdinal });
        const { findState } = readTab(state);
        return [findState.query, findState.activeMatchOrdinal, findState.matchCount];
      };

      yield* searchFor(state, "words");
      expect(answer(0, 3)).toEqual(["words", 1, 3]);
      yield* find("find-next");
      expect(answer(1, 3, 2)).toEqual(["words", 2, 3]);
      yield* find("find-previous");
      expect(contents.searches).toEqual([
        "stop",
        "search next words",
        "next words",
        "previous words",
      ]);

      // The page can still answer the search before this one.
      yield* searchFor(state, "wo");
      expect(answer(2, 3)).toEqual(["wo", null, null]);
      expect(answer(3, 5)).toEqual(["wo", 1, 5]);

      // Until the next page has its words, there is nothing to find in it.
      contents.url = "https://example.com/next";
      contents.emit("did-navigate", {}, contents.url);
      expect(answer(3, 0, 0)).toEqual(["wo", null, null]);
      contents.emit("dom-ready");
      yield* TestClock.adjust(0);
      expect(contents.searches.at(-1)).toBe("search next wo");
      expect(answer(4, 7)).toEqual(["wo", 1, 7]);

      yield* find("close-find");
      expect(contents.searches.at(-1)).toBe("stop");
      expect(answer(4, 7)).toEqual(["", null, null]);
      contents.emit("dom-ready");
      expect(contents.searches.at(-1)).toBe("stop");
    }),
  );

  it.effect("tells a new document from a page that changes its own address", () =>
    Effect.gen(function* () {
      const { state, contents } = yield* attachedBrowserFixture();
      const shown = () => {
        const { url, documentVersion = 0, pendingUrl } = readTab(state);
        return [new URL(url).pathname + new URL(url).hash, documentVersion, Boolean(pendingUrl)];
      };
      const start = (url: string) =>
        contents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false }, url);
      const go = (event: "did-navigate" | "did-navigate-in-page", url: string) => {
        contents.url = url;
        contents.emit(event, {}, url, true);
      };
      go("did-navigate", "https://example.com/one");
      const first = Number(shown()[1]);
      go("did-navigate-in-page", "https://example.com/one#end");
      expect(shown()).toEqual(["/one#end", first, false]);
      start("https://example.com/two");
      expect(shown()).toEqual(["/two", first, true]);
      go("did-navigate", "https://example.com/two");
      expect(shown()).toEqual(["/two", first + 1, false]);
      start("https://example.com/three");
      contents.emit("did-fail-load", {}, -106, "Offline", "https://example.com/three", true);
      expect(shown()).toEqual(["/three", first + 2, false]);
    }),
  );

  it.effect("searches a page again once it may show something else, while Find is there", () =>
    Effect.gen(function* () {
      const { state, contents, owner } = yield* attachedBrowserFixture();
      const step = (type: "find-next" | "find-previous") =>
        state.handleCommand({ type, ...identity }).pipe(Effect.andThen(TestClock.adjust(0)));
      const answer = (requestId: number, matches: number) => {
        contents.emit("found-in-page", {}, { requestId, matches, activeMatchOrdinal: 1 });
        return TestClock.adjust(0);
      };
      const goTo = (url: string, historyEntry = contents.historyEntry) => {
        Object.assign(contents, { historyEntry, url });
        contents.emit("did-navigate-in-page", {}, url, true);
      };
      const searchesSince = () => contents.searches.splice(0);
      yield* searchFor(state, "words");
      yield* step("find-next");
      // Every search starts at an end of the page: one that went on from the last match could show
      // the first one's number without going there.
      expect(searchesSince()).toEqual(["stop", "search next words"]);
      yield* answer(0, 0);
      yield* step("find-next");
      expect(searchesSince()).toEqual(["stop", "search next words"]);
      yield* answer(1, 3);
      goTo("https://example.com/page#end", "entry-2");
      yield* step("find-next");
      yield* answer(2, 3);
      // Some pages name the part one has scrolled to in their address, and are still the same.
      goTo("https://example.com/page/2");
      yield* step("find-next");
      yield* answer(3, 3);
      expect(searchesSince()).toEqual(["next words", "next words"]);
      goTo("https://example.com/other", "entry-3");
      yield* step("find-previous");
      expect(searchesSince()).toEqual(["stop", "search previous words"]);

      owner.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
      expect(readTab(state).findState.query).toBe("");
      contents.emit("dom-ready");
      expect(contents.searches.at(-1)).toBe("stop");
    }),
  );

  it.effect("searches a page again that stops answering, having lost what was found in it", () =>
    Effect.gen(function* () {
      const { state, contents } = yield* attachedBrowserFixture();
      const next = () => state.handleCommand({ type: "find-next", ...identity });
      const answer = (requestId: number, matches: number) =>
        contents.emit("found-in-page", {}, { requestId, matches, activeMatchOrdinal: 1 });
      const searchesSince = () => contents.searches.splice(0);
      yield* searchFor(state, "words");
      yield* TestClock.adjust("500 millis");
      answer(0, 3);
      searchesSince();

      // It takes its time with each of two steps, and the second begins where the first arrives.
      yield* next();
      yield* next();
      yield* TestClock.adjust("900 millis");
      expect(searchesSince()).toEqual(["next words"]);
      answer(1, 3);
      yield* TestClock.adjust("900 millis");
      expect(searchesSince()).toEqual(["next words"]);
      answer(2, 3);
      yield* TestClock.adjust("5 seconds");
      expect(searchesSince()).toEqual([]);

      // It is busy with one step, and answers nothing else until that is done.
      let finishStep = () => {};
      contents.mainFrame.executeJavaScript = () =>
        new Promise((resolve) => {
          finishStep = () => resolve(contents.historyEntry);
        });
      yield* next();
      yield* TestClock.adjust("5 seconds");
      answer(3, 3);
      finishStep();
      yield* TestClock.adjust("5 seconds");
      expect(searchesSince()).toEqual(["next words"]);

      // It answers everything but the step, which may take longer the longer counting took.
      contents.mainFrame.executeJavaScript = async () => contents.historyEntry;
      yield* next();
      yield* TestClock.adjust(0);
      expect(searchesSince()).toEqual(["next words"]);
      yield* TestClock.adjust("1900 millis");
      yield* TestClock.adjust(0);
      expect(searchesSince()).toEqual([]);
      yield* TestClock.adjust("100 millis");
      yield* TestClock.adjust(0);
      expect(searchesSince()).toEqual(["stop", "search next words"]);
      answer(5, 0);
      yield* TestClock.adjust("5 seconds");
      expect(searchesSince()).toEqual([]);
      expect(readTab(state).findState).toMatchObject({ matchCount: 0, query: "words" });
    }),
  );

  it.effect("retains annotation intent during Agent control and resumes it after release", () =>
    Effect.gen(function* () {
      const { state } = yield* makeFixture();
      yield* registerTab(state);
      yield* state.handleCommand({ type: "set-interaction-mode", ...identity, mode: "comment" });
      yield* state.handleCommand({
        type: "set-annotation-presentation",
        ...identity,
        suspended: true,
        pinsVisible: false,
      });
      expect(readTab(state)).toMatchObject({
        interactionMode: "comment",
        annotationSuspended: true,
        annotationPinsVisible: false,
      });
      yield* state.handleCommand({
        type: "set-annotation-presentation",
        ...identity,
        suspended: false,
      });
      yield* state.handleCommand({
        type: "browser-use-upsert-tab",
        tab: {
          ...identity,
          codexSessionId: "thread-1",
          projectId: "project-1",
          title: "Browser",
          url: "https://example.com",
          webContentsId: null,
          viewportSize: null,
          updatedAt: 1,
        },
      });
      expect(readTab(state)).toMatchObject({
        interactionMode: "comment",
        annotationAgentControlled: true,
      });
      expect(
        yield* state.handleCommand({ type: "set-interaction-mode", ...identity, mode: "comment" }),
      ).toMatchObject({ ok: false, message: expect.stringContaining("Agent controls") });
      yield* state.handleCommand({ type: "browser-use-release-tab", ...identity });
      expect(readTab(state)).toMatchObject({
        interactionMode: "comment",
        annotationAgentControlled: false,
        annotationPinsVisible: false,
      });
    }),
  );

  it.effect("lets a page be used while Space is held, from one document into the next", () =>
    Effect.gen(function* () {
      const { contents, state } = yield* attachedBrowserFixture();
      /** Whether the page is kept from hearing of the key. */
      const keyIsKept = (type: "keyDown" | "keyUp", code = "Space") => {
        const preventDefault = vi.fn();
        contents.emit("before-input-event", { preventDefault }, { type, code, key: code });
        return preventDefault.mock.calls.length > 0;
      };
      yield* state.handleCommand({ type: "set-interaction-mode", ...identity, mode: "comment" });
      expect(keyIsKept("keyUp")).toBe(false);
      yield* state.handleCommand({
        type: "set-annotation-presentation",
        ...identity,
        suspended: true,
      });
      // Kept from the page here, its coming up would never be heard of.
      expect(keyIsKept("keyDown")).toBe(false);
      const told = vi.spyOn(contents, "send");
      contents.emit("did-navigate", {}, "https://example.com/next");
      expect(told).toHaveBeenCalledWith(
        "browser-annotation-presentation",
        expect.objectContaining({ suspended: true }),
      );
      expect(readTab(state)).toMatchObject({
        interactionMode: "comment",
        annotationSuspended: true,
      });
      expect(keyIsKept("keyUp", "KeyA")).toBe(false);
      expect(keyIsKept("keyUp")).toBe(true);
      expect(readTab(state).annotationSuspended).toBe(false);
    }),
  );

  it.effect("annotates at once, and stops on a site that turns out to refuse it", () =>
    Effect.gen(function* () {
      const answers = new Map<string, boolean>();
      const asked = new Map<string, Deferred.Deferred<void>>();
      const { contents, events, state } = yield* attachedBrowserFixture({
        siteStatus: {
          cachedCommentModeBlocked: (url) => answers.get(new URL(url).host) ?? null,
          isCommentModeBlocked: (url) =>
            Effect.gen(function* () {
              const { host } = new URL(url);
              const answered = yield* Deferred.make<void>();
              asked.set(host, answered);
              yield* Deferred.await(answered);
              return answers.get(host) === true;
            }),
        },
      });
      const answer = (host: string, refuses: boolean) => {
        answers.set(host, refuses);
        return Deferred.succeed(asked.get(host)!, undefined).pipe(
          Effect.andThen(TestClock.adjust(0)),
        );
      };
      const annotate = () =>
        state.handleCommand({ type: "set-interaction-mode", ...identity, mode: "comment" });
      const mode = () => readTab(state).interactionMode;
      const refusals = () =>
        events.filter(
          (event) =>
            event.kind === "contextMenuAction" && event.value.action === "annotating-refused",
        ).length;
      const goTo = (url: string) => {
        contents.url = url;
        contents.emit("did-navigate", {}, url);
        return TestClock.adjust(0);
      };

      yield* annotate();
      yield* TestClock.adjust(0);
      expect(mode()).toBe("comment");
      yield* goTo("https://news.example/today");
      // This one comes too late, and says nothing about the page that shows by now.
      yield* answer("example.com", true);
      expect([mode(), refusals()]).toEqual(["comment", 0]);
      yield* goTo("https://shop.example/basket");
      yield* answer("shop.example", false);
      yield* goTo("https://news.example/tomorrow");
      yield* answer("news.example", true);
      expect([mode(), refusals()]).toEqual(["browse", 1]);

      // Once it is known, annotating does not even flash up.
      const before = events.length;
      yield* annotate();
      yield* state.handleCommand({
        type: "annotate-at",
        ...identity,
        sessionId: "editor",
        point: { x: 0.5, y: 0.5 },
      });
      expect([mode(), refusals()]).toEqual(["browse", 3]);
      expect(events.slice(before).filter(({ kind }) => kind === "state")).toEqual([]);
    }),
  );

  it.effect("ends annotating with its one note only where nothing else was being annotated", () =>
    Effect.gen(function* () {
      const { state } = yield* attachedBrowserFixture();
      const annotateAt = () =>
        state.handleCommand({
          type: "annotate-at",
          ...identity,
          sessionId: "editor",
          point: { x: 0.5, y: 0.5 },
        });
      const setMode = (mode: "browse" | "comment", once?: boolean) =>
        state.handleCommand({ type: "set-interaction-mode", ...identity, mode, once });
      const once = () => readTab(state).annotatingOnce;

      yield* annotateAt();
      expect(once()).toBe(true);
      // Another one, before the first is done.
      yield* annotateAt();
      expect(once()).toBe(true);
      yield* setMode("browse");
      yield* setMode("comment");
      expect(once()).toBe(false);
      yield* annotateAt();
      yield* setMode("comment", true);
      expect(once()).toBe(false);
      yield* setMode("browse");
      yield* setMode("comment", true);
      expect(once()).toBe(true);
    }),
  );

  it.effect("offers in the page menu what can be done with what is under the pointer", () =>
    Effect.gen(function* () {
      const browser = yield* attachedBrowserFixture();
      const items = (params: Partial<typeof pageMenuParams>) => openPageMenu(browser, params).ids;
      const image = {
        mediaType: "image",
        hasImageContents: true,
        srcURL: "https://example.com/photo.png",
      };
      const otherSite = { processId: 2, parent: { processId: 1, parent: null } };
      expect(items({})).toBe("reload | annotate | inspect");
      expect(items({ selectionText: "a".repeat(20_000) })).toBe("copy | annotate | inspect");
      expect(items(image)).toBe(
        "copy-image copy-media-link save-media | attach-image annotate | inspect",
      );
      expect(items({ ...image, linkURL: "https://example.com/more" })).toBe(
        "open-in-tab open-in-window open-external | copy-link copy-image copy-media-link " +
          "save-media | attach-image annotate | inspect",
      );
      // An image of the page's own making has no address for anyone else, and no session reads it.
      expect(items({ ...image, srcURL: "blob:https://example.com/1" })).toBe(
        "copy-image save-media | annotate | inspect",
      );
      expect(items({ ...image, hasImageContents: false })).toBe(
        "copy-media-link | annotate | inspect",
      );
      expect(items({ mediaType: "canvas" })).toBe("copy-image | annotate | inspect");
      expect(items({ mediaType: "canvas", frame: otherSite })).toBe("annotate | inspect");
      const stream = { mediaType: "video", srcURL: "blob:https://example.com/2" };
      expect(items(stream)).toBe("annotate | inspect");
      const film = { mediaType: "video", srcURL: "https://example.com/film.mp4" };
      expect(items({ ...film, mediaFlags: { canSave: true } })).toBe(
        "copy-media-link save-media | annotate | inspect",
      );
      takeTab(browser.state);
      expect(items(image)).toBe("copy-image copy-media-link save-media | attach-image | inspect");
    }),
  );

  it.effect("copies an image out of another site's frame, which Chromium leaves undone", () =>
    Effect.gen(function* () {
      const browser = yield* attachedBrowserFixture();
      const { contents, copied, events } = browser;
      const image = {
        mediaType: "image",
        hasImageContents: true,
        srcURL: "https://other.example/photo.webp",
        frameURL: "https://other.example/",
      };
      const page = { processId: 1, parent: null };
      const copy = (frame: object) => openPageMenu(browser, { ...image, frame }).pick("copy-image");

      yield* copy({ processId: 1, parent: page });
      expect([contents.copiedAt, copied]).toEqual([[[30, 60]], []]);

      // One of the page's own site, but inside the other.
      const inside = { processId: 1, parent: { processId: 2, parent: page } };
      yield* copy(inside);
      yield* Effect.promise(() => vi.waitFor(() => expect(copied).toEqual([decodedImage])));
      expect(contents.copiedAt).toHaveLength(1);
      // A site can refuse its images to whoever does not say which page they are for.
      expect(contents.fetched).toEqual([[image.srcURL, { headers: { Referer: image.frameURL } }]]);

      contents.session.fetch = async () => new Response("", { status: 404 });
      yield* copy(inside);
      yield* Effect.promise(() =>
        vi.waitFor(() =>
          expect(events.at(-1)).toMatchObject({
            kind: "contextMenuAction",
            value: { action: "error" },
          }),
        ),
      );
      expect(copied).toHaveLength(1);
    }),
  );

  it.effect("saves a file as its page would have asked for it, once for each request", () =>
    Effect.gen(function* () {
      const browser = yield* attachedBrowserFixture();
      const { contents, events, state } = browser;
      const save = (srcURL: string, frameURL: string, referrerPolicy = "default") =>
        Effect.gen(function* () {
          const media = { mediaType: "image", hasImageContents: true };
          const params = { ...media, srcURL, frameURL, referrerPolicy };
          yield* openPageMenu(browser, params).pick("save-media");
          const [url, options] = contents.saved.at(-1)!;
          expect(url).toBe(srcURL);
          return (options as { headers: { Referer?: string } }).headers.Referer;
        });
      const page = "https://example.com/album?id=1#top";
      expect(yield* save("https://example.com/a.png", page)).toBe("https://example.com/album?id=1");
      expect(yield* save("https://cdn.example/a.png", page)).toBe("https://example.com/");
      expect(yield* save("https://cdn.example/a.png", page, "no-referrer")).toBeUndefined();
      expect(yield* save("http://cdn.example/a.png", page)).toBeUndefined();
      expect(yield* save("file:///tmp/a.png", "file:///tmp/a.html")).toBeUndefined();

      const claim = () => state.claimSave(contents.id, "https://example.com/a.png");
      expect([claim(), claim()]).toEqual([true, false]);

      const outcomes = () =>
        events.flatMap((event) => (event.kind === "contextMenuAction" ? [event.value.action] : []));
      const file = { id: "download-1", fileName: "a.png" };
      for (const status of ["completed", "cancelled", "interrupted"] as const)
        state.handleSaveFinished(contents.id, file, status);
      expect(outcomes()).toEqual(["media-saved", "error"]);
    }),
  );

  it.effect("keeps Browser presentation admission separate from active control", () =>
    Effect.gen(function* () {
      const { events, state } = yield* makeFixture();
      const route = {
        browserConversationId: identity.browserConversationId,
        browserViewScopeId: identity.browserViewScopeId,
        codexSessionId: "thread-1",
        ownerWebContentsId: 7,
        projectId: "project-1",
      };
      yield* state.handleCommand({
        type: "browser-use-upsert-tab",
        tab: {
          ...identity,
          codexSessionId: route.codexSessionId,
          projectId: route.projectId,
          title: "Browser",
          url: "https://example.com",
          webContentsId: null,
          viewportSize: null,
          updatedAt: 1,
        },
      });

      yield* registerTab(state);
      expect(readTab(state).annotationAgentControlled).toBe(true);

      state.setBrowserVisibleForBrowserUse(route, identity.browserTabId, true);
      const visible = events.findLast(
        (event): event is Extract<BrowserSidebarEvent, { kind: "browserUsePresentationRequest" }> =>
          event.kind === "browserUsePresentationRequest",
      )?.value;
      state.setBrowserVisibleForBrowserUse(route, identity.browserTabId, false);
      const hidden = events.findLast(
        (event): event is Extract<BrowserSidebarEvent, { kind: "browserUsePresentationRequest" }> =>
          event.kind === "browserUsePresentationRequest",
      )?.value;
      assert.isFalse(state.isBrowserVisibleForBrowserUse(route, identity.browserTabId));
      assert.strictEqual(
        state.getBrowserUseStateSnapshot().activeBrowserTabIdsByConversationScope[
          `conversation-1\0scope-1`
        ],
        identity.browserTabId,
      );

      state.setBrowserVisibleForBrowserUse(route, identity.browserTabId, true);
      const current = state.listPendingBrowserUsePresentationRequests(identity.browserViewScopeId);
      state.resolveBrowserUsePresentation({
        ...identity,
        requestId: visible?.requestId ?? "missing",
        outcome: "unavailable",
      });
      expect(state.listPendingBrowserUsePresentationRequests(identity.browserViewScopeId)).toEqual(
        current,
      );
      expect(hidden).toMatchObject({
        visible: false,
      } satisfies Partial<BrowserUsePresentationRequest>);
    }),
  );

  it.effect("scopes presented Browser Use surfaces to their exact Electron owner", () =>
    Effect.gen(function* () {
      const { state } = yield* makeFixture();
      yield* registerTab(state);
      yield* attachGuest(state);
      yield* state.handleCommand({
        type: "browser-use-upsert-tab",
        tab: {
          ...identity,
          codexSessionId: "thread-1",
          projectId: "project-1",
          title: "Browser",
          url: "https://example.com",
          webContentsId: 101,
          viewportSize: null,
          updatedAt: 1,
        },
      });

      assert.isTrue(state.hasPresentedBrowserUseSurfaceForThread("thread-1", 7));
      assert.isFalse(state.hasPresentedBrowserUseSurfaceForThread("thread-1", 8));
      assert.isTrue(state.hasPresentedBrowserUseSurfaceForThread("thread-1"));
    }),
  );

  it.effect("releases physical guest listeners with the owning Scope", () =>
    Effect.gen(function* () {
      const parent = yield* Scope.Scope;
      const scope = yield* Scope.fork(parent);
      const fixture = yield* makeFixture().pipe(Scope.provide(scope));
      yield* registerTab(fixture.state);
      yield* attachGuest(fixture.state);
      assert.isAbove(fixture.contents.listenerCount("destroyed"), 0);

      yield* Scope.close(scope, Exit.void);

      assert.strictEqual(fixture.contents.listenerCount("destroyed"), 0);
      assert.strictEqual(fixture.contents.listenerCount("did-start-navigation"), 0);
    }),
  );
});

describe("Browser tabs whose address is a file", () => {
  const file = "https://example.com/download";
  const attach = (initialUrl = file) =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      const { state, contents } = fixture;
      // Nothing commits, and the load ends the way Electron ends one that finds a file.
      contents.loadURL = async (url) => {
        contents.loadUrls.push(url);
        throw Object.assign(new Error("ERR_FAILED (-2)"), { code: "ERR_FAILED", errno: -2 });
      };
      contents.url = "";
      yield* registerTab(state, "browser:durable", initialUrl);
      yield* attachGuest(state);
      return fixture;
    });
  const newTab = { url: "about:blank", title: "New tab", hasBrowserPage: false };

  for (const controlled of [false, true]) {
    it.effect(`closes ${controlled ? "an Agent's" : "a"} tab once it has the file`, () =>
      Effect.gen(function* () {
        const { contents, events, state } = yield* attach();
        if (controlled) {
          state.upsertBrowserUseTab({
            ...identity,
            codexSessionId: "thread-1",
            projectId: "project-1",
            title: "Browser",
            url: file,
            webContentsId: contents.id,
            viewportSize: null,
            updatedAt: 1,
          });
        }
        state.handleDownloadStarted(contents.id, "download-1");
        // Coming back to the tab must not fetch the file again.
        expect(readTab(state)).toMatchObject(newTab);
        assert.isUndefined(readTab(state).failure);
        // An Agent follows its download through the guest, which nobody else needs any more.
        assert.lengthOf(
          events.filter((event) => event.kind === "destroyWebview"),
          controlled ? 0 : 1,
        );

        state.handleDownloadFinished("download-2", "completed");
        assert.isNotNull(state.getTabSnapshot(identity));
        state.handleDownloadFinished("download-1", "completed");
        yield* Effect.yieldNow;
        assert.isNull(state.getTabSnapshot(identity));
        assert.isEmpty(state.getBrowserUseStateSnapshot().tabs);
        expect(events).toContainEqual({
          kind: "pageClosed",
          value: { ...identity, reason: "agent" },
        });
      }),
    );
  }

  for (const status of ["cancelled", "interrupted"] as const) {
    it.effect(`leaves a New tab after a download is ${status}`, () =>
      Effect.gen(function* () {
        const { contents, events, state } = yield* attach();
        state.handleDownloadStarted(contents.id, "download-1");
        state.handleDownloadFinished("download-1", status);
        yield* Effect.yieldNow;
        expect(readTab(state)).toMatchObject(newTab);
        assert.isEmpty(events.filter((event) => event.kind === "pageClosed"));
      }),
    );
  }

  it.effect("keeps a tab somebody went elsewhere with, and saves its next page", () =>
    Effect.gen(function* () {
      const { contents, pages, state } = yield* attach();
      state.handleDownloadStarted(contents.id, "download-1");
      const url = "https://example.com/page";
      yield* state.handleCommand({ type: "navigate", ...identity, url });
      contents.url = url;
      contents.historyEntries = [{ title: "Page", url }];
      contents.emit("did-start-navigation", { url, isMainFrame: true });
      contents.emit("did-navigate", {}, url);
      state.handleDownloadFinished("download-1", "completed");
      yield* Effect.yieldNow;
      expect(readTab(state)).toMatchObject({ url, hasBrowserPage: true });
      expect(pages.get("browser:durable")?.navigation.entries).toEqual(contents.historyEntries);
    }),
  );

  it.effect("keeps a tab opened without an address", () =>
    Effect.gen(function* () {
      const { contents, state } = yield* attach("about:blank");
      state.handleDownloadStarted(contents.id, "download-1");
      state.handleDownloadFinished("download-1", "completed");
      yield* Effect.yieldNow;
      assert.isNotNull(state.getTabSnapshot(identity));
    }),
  );

  it.effect("stays on the page it has when another address is a file", () =>
    Effect.gen(function* () {
      const { contents, events, state } = yield* attach();
      const page = "https://example.com/page";
      contents.url = page;
      contents.emit("did-navigate", {}, page);
      yield* state.handleCommand({ type: "navigate", ...identity, url: file });
      contents.emit("did-start-navigation", { url: file, isMainFrame: true });
      yield* Effect.yieldNow;
      expect(readTab(state)).toMatchObject({ url: page, isWaitingForResponse: false });
      assert.isUndefined(readTab(state).pendingUrl);
      assert.isUndefined(readTab(state).failure);

      state.handleDownloadStarted(contents.id, "download-1");
      state.handleDownloadFinished("download-1", "completed");
      yield* Effect.yieldNow;
      expect(readTab(state)).toMatchObject({ url: page, hasBrowserPage: true });
      assert.isEmpty(events.filter((event) => event.kind === "destroyWebview"));
    }),
  );
});

describe("Browser entry-point navigation policies", () => {
  it.effect("loads direct manual file, data and credentialed URLs without address searches", () =>
    Effect.gen(function* () {
      const { state, contents } = yield* makeFixture();
      yield* registerTab(state);
      yield* attachGuest(state);
      for (const url of [
        "file:///tmp/index.html",
        "data:text/html,Hello",
        "https://user:secret@example.com/private",
        `data:text/html,${"x".repeat(80_000)}`,
      ]) {
        const result = yield* state.handleCommand({ type: "navigate", ...identity, url });
        assert.isTrue(result.ok);
        yield* Effect.yieldNow;
        expect(contents.loadUrls.at(-1)).toBe(url);
        for (const name of ["will-navigate", "will-redirect", "will-frame-navigate"]) {
          let prevented = false;
          contents.emit(name, {
            url,
            isMainFrame: true,
            preventDefault: () => {
              prevented = true;
            },
          });
          assert.isFalse(prevented);
        }
      }
    }),
  );

  it.effect("knows which tab its person has in front of them, or had last", () =>
    Effect.gen(function* () {
      const { state } = yield* makeFixture();
      const second: HostRoute = {
        ...hostRoute,
        browserStorageId: "browser:second",
        browserTabId: "browser-tab-2",
        mountGeneration: 3,
      };
      const inFront = () =>
        state.tabInFront(identity.browserConversationId, identity.browserViewScopeId)
          ?.browserTabId ?? null;
      for (const route of [hostRoute, second]) {
        yield* state.handleCommand({
          type: "register-tab",
          browserConversationId: route.browserConversationId,
          browserViewScopeId: route.browserViewScopeId,
          browserTabId: route.browserTabId,
          browserStorageId: route.browserStorageId,
          projectId: "project-1",
        });
        yield* claimHost(state, route);
      }
      assert.isNull(inFront());

      yield* syncHost(state, hostRoute);
      assert.strictEqual(inFront(), hostRoute.browserTabId);
      // While tabs change places, both can be on screen.
      yield* syncHost(state, second);
      yield* syncHost(state, hostRoute, false);
      assert.strictEqual(inFront(), second.browserTabId);
      // The Browser is put away, and with it the tab that was in front.
      yield* syncHost(state, second, false);
      assert.strictEqual(inFront(), second.browserTabId);
      assert.isNull(state.tabInFront("conversation-2", identity.browserViewScopeId));

      yield* state.closeBrowserTab(second);
      assert.strictEqual(inFront(), hostRoute.browserTabId);
    }),
  );

  it.effect("says a page was released only when an Agent controlled it", () =>
    Effect.gen(function* () {
      const { events, state } = yield* makeFixture();
      yield* registerTab(state);
      const released = () => events.filter((event) => event.kind === "pageReleased").length;
      const take = () => takeTab(state);
      state.releaseBrowserUseTab(identity);
      assert.strictEqual(released(), 0);
      take();
      state.releaseBrowserUseTab(identity);
      state.releaseBrowserUseTab(identity);
      assert.strictEqual(released(), 1);
      take();
      yield* state.closeBrowserTab(identity);
      state.releaseBrowserUseTab(identity);
      assert.strictEqual(released(), 1);
    }),
  );

  it.effect("restricts Agent page hooks and subframes only for the control lifetime", () =>
    Effect.gen(function* () {
      const { state, contents } = yield* makeFixture();
      yield* registerTab(state);
      yield* attachGuest(state);
      const blocked: Array<{ url: string; resourceType: string }> = [];
      const unsubscribe = state.subscribeNavigationBlocked((event) => blocked.push(event));
      takeTab(state);
      for (const name of ["will-navigate", "will-redirect", "will-frame-navigate"]) {
        let prevented = false;
        contents.emit(name, {
          url: "file:///tmp/private",
          isMainFrame: true,
          preventDefault: () => {
            prevented = true;
          },
        });
        assert.isTrue(prevented);
      }
      assert.isTrue(
        state.isRestrictedBrowserNavigation(contents.id, "file:///tmp/private", "subFrame"),
      );
      for (const url of ["data:text/html,Frame", "about:blank", "about:srcdoc"]) {
        assert.isFalse(state.isRestrictedBrowserNavigation(contents.id, url, "subFrame"));
        let prevented = false;
        contents.emit("will-redirect", {
          url,
          isMainFrame: false,
          preventDefault: () => {
            prevented = true;
          },
        });
        assert.isFalse(prevented);
      }
      assert.isTrue(
        state.isRestrictedBrowserNavigation(contents.id, "data:text/html,Main", "mainFrame"),
      );
      expect(blocked).toContainEqual(
        expect.objectContaining({ url: "file:///tmp/private", resourceType: "subFrame" }),
      );
      // Another Agent of the chat is done with its pages, and this one still has its own.
      state.setActiveBrowserUseTab(identity, null);
      assert.isTrue(state.isRestrictedBrowserNavigation(contents.id, "file:///tmp/private"));
      state.releaseBrowserUseTab(identity);
      assert.isFalse(
        state.isRestrictedBrowserNavigation(contents.id, "file:///tmp/private", "subFrame"),
      );
      let prevented = false;
      contents.emit("will-redirect", {
        url: "file:///tmp/private",
        isMainFrame: true,
        preventDefault: () => {
          prevented = true;
        },
      });
      assert.isFalse(prevented);
      unsubscribe();
    }),
  );

  it.effect("ends what an Agent set in a page's debugger session and keeps its emulation", () =>
    Effect.gen(function* () {
      const contents = new FakeWebContents();
      let session: string[] | null = null;
      Object.assign(contents.debugger, {
        attach: () => {
          assert.isNull(session, "A page takes one debugger session at a time");
          session = [];
        },
        detach: () => {
          session = null;
        },
        isAttached: () => session !== null,
        sendCommand: async (method: string) => void session?.push(method),
      });
      const { state } = yield* makeFixture({ contents });
      yield* registerTab(state);
      yield* state.handleCommand({
        type: "set-device-toolbar",
        ...identity,
        deviceToolbar: { ...DEFAULT_BROWSER_DEVICE_TOOLBAR, visible: true },
      });
      yield* attachGuest(state);
      const emulation = [
        "Emulation.setEmulatedMedia",
        "Emulation.setDeviceMetricsOverride",
        "Emulation.setTouchEmulationEnabled",
      ];
      expect(session).toEqual(emulation);

      // Left enabled, it holds every page the person goes to next for an Agent to let through.
      yield* Effect.promise(() => contents.debugger.sendCommand("Fetch.enable"));
      state.releaseBrowserUseDebugger(contents as unknown as BrowserWebContentsLike);
      yield* Effect.yieldNow;
      expect(session).toEqual(emulation);
    }),
  );

  it.effect("holds a page at its Agent's size until the Agent or the page's person ends that", () =>
    Effect.gen(function* () {
      const contents = new FakeWebContents();
      let held: string | null = null;
      Object.assign(contents.debugger, {
        sendCommand: async (method: string, size?: BrowserPageSize) => {
          await Promise.resolve();
          if (method === "Emulation.setDeviceMetricsOverride")
            held = `${size?.width}×${size?.height}`;
          if (method === "Emulation.clearDeviceMetricsOverride") held = null;
        },
      });
      const { state } = yield* makeFixture({ contents });
      const setOwn = (visible: boolean) =>
        state.handleCommand({
          type: "set-device-toolbar",
          ...identity,
          deviceToolbar: { visible, presetId: "responsive", size: { width: 500, height: 600 } },
        });
      const ask = (viewportSize: BrowserPageSize | null) =>
        state.handleCommand({ type: "browser-use-set-viewport", ...identity, viewportSize });
      const settled = (size: string | null) =>
        Effect.promise(() => vi.waitFor(() => assert.strictEqual(held, size)));

      yield* registerTab(state);
      yield* setOwn(true);
      takeTab(state);
      yield* ask({ width: 1024, height: 700 });
      yield* attachGuest(state);
      yield* settled("1024×700");

      // An Agent goes on at once, so the page has its size by the time the command is done.
      yield* ask({ width: 800, height: 650 });
      assert.strictEqual(held, "800×650");
      yield* ask(null);
      assert.strictEqual(held, "500×600");

      yield* ask({ width: 800, height: 650 });
      state.releaseBrowserUseTab(identity);
      yield* settled("500×600");

      takeTab(state);
      yield* ask({ width: 800, height: 650 });
      yield* setOwn(false);
      yield* settled(null);
    }),
  );

  it.effect("enforces Agent policy from the moment the guest attaches", () =>
    Effect.gen(function* () {
      const { state, contents } = yield* makeFixture();
      yield* registerTab(state);
      takeTab(state);
      yield* claimHost(state);
      assert.isTrue(state.attachGuest(admitGuest(state), 7, contents.id));
      assert.isTrue(
        state.isRestrictedBrowserNavigation(contents.id, "file:///tmp/private", "subFrame"),
      );
      let prevented = false;
      contents.emit("will-frame-navigate", {
        url: "file:///tmp/private",
        isMainFrame: false,
        preventDefault: () => {
          prevented = true;
        },
      });
      assert.isTrue(prevented);
      state.releaseBrowserUseTab(identity);
      assert.isFalse(
        state.isRestrictedBrowserNavigation(contents.id, "file:///tmp/private", "subFrame"),
      );
    }),
  );

  it.effect("restores manual navigation history without quarantining its schemes", () =>
    Effect.gen(function* () {
      const entries = [
        "file:///tmp/index.html",
        "data:text/html,Hello",
        "https://user:secret@example.com/private",
      ].map((url) => ({ url, title: url }));
      const page: BrowserSerializedPage = {
        schemaVersion: 1,
        runtime: "electron-webview",
        browserStorageId: "browser:durable",
        identity,
        title: "Local",
        url: entries[0]!.url,
        updatedAt: 1,
        navigation: { currentIndex: 0, entries },
      };
      const { state, contents, pages } = yield* makeFixture({ page });
      yield* registerTab(state);
      yield* attachGuest(state);
      expect(contents.restoredHistory).toEqual(page.navigation);
      expect(pages.get("browser:durable")?.navigation.entries).toEqual(entries);
    }),
  );

  it.effect("restores a returning tab's history when its replacement guest attaches", () =>
    Effect.gen(function* () {
      const replacement = new FakeWebContents(102);
      const { state, contents } = yield* makeFixture({ replacement });
      yield* registerTab(state);
      yield* attachGuest(state);
      const history = [
        { url: "https://example.com/first", title: "First" },
        { url: "https://example.com/second", title: "Second" },
      ];
      contents.historyEntries = history;
      contents.url = history[0]!.url;
      contents.title = history[0]!.title;
      contents.emit("did-navigate", { url: contents.url });
      yield* Effect.yieldNow;
      contents.destroyed = true;
      contents.emit("destroyed");

      yield* attachGuest(state, replacement.id, {
        ...hostRoute,
        hostGeneration: 2,
        mountGeneration: 3,
      });
      expect(replacement.restoredHistory).toEqual({ currentIndex: 0, entries: history });
    }),
  );

  it.effect("rejects Agent control of a currently loaded file page", () =>
    Effect.gen(function* () {
      const { state, contents } = yield* makeFixture();
      yield* registerTab(state);
      yield* attachGuest(state);
      contents.url = "file:///tmp/index.html";
      expect(() => takeTab(state)).toThrow("Browser Use URL policy");
      assert.isFalse(state.isRestrictedBrowserNavigation(contents.id, "file:///tmp/index.html"));
    }),
  );

  it.effect("opens popup dispositions through the opener's Browser tab request", () =>
    Effect.gen(function* () {
      const { state, contents, events, externalUrls } = yield* makeFixture();
      yield* registerTab(state);
      yield* attachGuest(state);
      for (const disposition of [
        "other",
        "background-tab",
        "foreground-tab",
        "new-window",
        "default",
      ]) {
        events.length = 0;
        click(contents);
        expect(
          contents.windowOpenHandler?.({ url: "file:///tmp/popup.html", disposition }),
        ).toEqual({ action: "deny" });
        const requests = events.filter((event) => event.kind === "openNewTab");
        if (disposition === "other") {
          expect(requests).toEqual([]);
          continue;
        }
        expect(requests).toEqual([
          {
            kind: "openNewTab",
            value: {
              ...identity,
              url: "file:///tmp/popup.html",
              background: disposition === "background-tab",
            },
          },
        ]);
      }
      events.length = 0;
      for (const url of ["", "about:blank"])
        contents.windowOpenHandler?.({ url, disposition: "foreground-tab" });
      contents.windowOpenHandler?.({ url: "chrome://history", disposition: "foreground-tab" });
      expect(events.filter((event) => event.kind !== "state")).toEqual([
        { kind: "openSurface", value: { ...identity, surface: "history" } },
      ]);
      expect(externalUrls).toEqual([]);
      contents.url = "https://example.com/";
      takeTab(state);
      events.length = 0;
      click(contents);
      contents.windowOpenHandler?.({
        url: "file:///tmp/popup.html",
        disposition: "foreground-tab",
      });
      expect(events.filter((event) => event.kind === "openNewTab")).toEqual([]);
    }),
  );

  it.effect("routes Browser chrome surfaces and throttles local pages by visibility", () =>
    Effect.gen(function* () {
      const { state, contents, events } = yield* makeFixture();
      yield* registerTab(state);
      yield* attachGuest(state);
      for (const surface of ["downloads", "history"] as const) {
        const result = yield* state.handleCommand({
          type: "navigate",
          ...identity,
          url: `chrome://${surface}`,
        });
        assert.isTrue(result.ok);
        expect(events.at(-1)).toEqual({ kind: "openSurface", value: { ...identity, surface } });
      }
      yield* state.handleCommand({ type: "navigate", ...identity, url: "file:///tmp/index.html" });
      assert.isFalse(contents.backgroundThrottling);
      yield* state.handleCommand({ type: "navigate", ...identity, url: "https://example.com/" });
      assert.isTrue(contents.backgroundThrottling);
    }),
  );

  it.effect("keeps a page from the web awake only while a picture is taken of it", () =>
    Effect.gen(function* () {
      const { state, contents } = yield* makeFixture();
      yield* registerTab(state);
      yield* attachGuest(state);
      yield* state.handleCommand({ type: "navigate", ...identity, url: "https://example.com/" });
      assert.isTrue(contents.backgroundThrottling);
      contents.debugger.sendCommand = async () => ({ data: "redrawn" });
      let throttled: boolean | null = null;
      contents.capturePage = async () => {
        throttled = contents.backgroundThrottling;
        return { isEmpty: () => false };
      };
      const taken = yield* state.handleCommand({ type: "capture-screenshot", ...identity });
      assert.isTrue(taken.ok);
      assert.isFalse(throttled);
      assert.isTrue(contents.backgroundThrottling);
    }),
  );

  it.effect(
    "scopes error-page external opening to the current failure and narrower URL policy",
    () =>
      Effect.gen(function* () {
        const { state, contents, externalUrls } = yield* makeFixture();
        yield* registerTab(state);
        yield* attachGuest(state);
        for (const [url, allowed] of [
          ["https://example.com/failure", true],
          ["http://localhost:3000/failure", true],
          ["http://example.com/failure", false],
          ["file:///tmp/failure", false],
        ] as const) {
          contents.emit("did-start-navigation", { url, isMainFrame: true });
          contents.emit("did-fail-load", {}, -105, "ERR_NAME_NOT_RESOLVED", url, true);
          const result = yield* state.handleCommand({
            type: "open-external",
            ...identity,
            fromErrorPage: true,
          });
          expect(result.ok).toBe(allowed);
        }
        expect(externalUrls).toEqual([
          "https://example.com/failure",
          "http://localhost:3000/failure",
        ]);
        expect(
          yield* state.handleCommand({
            type: "open-external",
            ...identity,
            fromErrorPage: true,
            url: "https://stale.example/",
          }),
        ).toMatchObject({ ok: false });
      }),
  );
});

const attachedBrowserFixture = (options?: Parameters<typeof makeFixture>[0]) =>
  Effect.gen(function* () {
    const fixture = yield* makeFixture(options);
    const { state, contents } = fixture;
    yield* registerTab(state, "browser:durable", "https://example.com/page");
    yield* attachGuest(state);
    contents.url = "https://example.com/page";
    contents.emit("did-navigate", {}, contents.url);
    return { ...fixture, route: hostRoute };
  });

const permissionFixture = Effect.gen(function* () {
  const fixture = yield* attachedBrowserFixture();
  const { state, contents } = fixture;
  const results: boolean[] = [];
  const request = () =>
    state.permissions.request(
      contents as never,
      "notifications",
      (allowed) => results.push(allowed),
      { requestingUrl: contents.url, isMainFrame: true },
    );
  return { ...fixture, results, request };
});

const RADIO = "https://radio.example/";

/** The page is alive behind the one on screen, as an Agent's or a Command-clicked link's is. */
const pageBehindFixture = (options?: Parameters<typeof makeFixture>[0]) =>
  Effect.gen(function* () {
    const fixture = yield* makeFixture(options);
    const { contents, events, state } = fixture;
    yield* registerTab(state, "browser:durable", RADIO);
    yield* claimHost(state);
    assert.isTrue(state.attachGuest(admitGuest(state), 7, contents.id));
    yield* Effect.yieldNow;
    contents.historyEntries = [{ title: "Radio", url: RADIO }];
    return {
      ...fixture,
      putAway: () => events.some((event) => event.kind === "destroyWebview"),
      show: (presented: boolean) => syncHost(state, hostRoute, presented),
      setMuted: (muted: boolean) =>
        state.handleCommand({ type: "set-audio-muted", ...identity, muted }),
    };
  });

describe("Browser page sound", () => {
  it.effect("keeps a page silent until it has been on screen, each time it loads", () =>
    Effect.gen(function* () {
      const { contents, show, state } = yield* pageBehindFixture();
      assert.deepEqual(contents.loadedMuted, [true]);
      contents.sound(true);
      assert.isFalse(readTab(state).audible);

      yield* show(true);
      assert.isFalse(contents.audioMuted);
      assert.isTrue(readTab(state).audible);
      // Someone who has seen the page may go on listening to it from elsewhere.
      yield* show(false);
      assert.isFalse(contents.audioMuted);
      assert.isTrue(readTab(state).audible);

      // A page that was put away loads again behind the tab its chat opens with.
      contents.emit("destroyed");
      assert.isTrue(state.attachGuest(admitGuest(state), 7, contents.id));
      yield* Effect.yieldNow;
      assert.deepEqual(contents.loadedMuted, [true, true]);
      contents.sound(true);
      assert.isFalse(readTab(state).audible);
      yield* show(true);
      assert.isTrue(readTab(state).audible);
    }),
  );

  it.effect("hears one sound across short gaps and ends it once the quiet lasts", () =>
    Effect.gen(function* () {
      const { contents, show, state } = yield* pageBehindFixture();
      yield* show(true);
      contents.sound(true);
      contents.sound(false);
      yield* TestClock.adjust("1 second");
      contents.sound(true);
      yield* TestClock.adjust("1500 millis");
      contents.sound(false);
      yield* TestClock.adjust("1500 millis");
      assert.isTrue(readTab(state).audible);
      yield* TestClock.adjust("500 millis");
      assert.isFalse(readTab(state).audible);

      contents.sound(true);
      contents.emit("render-process-gone", {}, { reason: "crashed" });
      assert.isFalse(readTab(state).audible);
    }),
  );

  it.effect("keeps a tab muted for its next page and the next run", () =>
    Effect.gen(function* () {
      const { contents, pages, setMuted, show, state } = yield* pageBehindFixture();
      yield* show(true);
      contents.sound(true);
      yield* setMuted(true);
      assert.isTrue(contents.audioMuted);
      assert.deepInclude(readTab(state), { audible: false, audioMuted: true });
      contents.emit("did-navigate", {}, RADIO);
      assert.isTrue(contents.audioMuted);
      const saved = pages.get("browser:durable");
      assert.isTrue(saved?.audioMuted);

      const next = yield* pageBehindFixture({ page: saved });
      yield* next.show(true);
      assert.isTrue(readTab(next.state).audioMuted);
      assert.isTrue(next.contents.audioMuted);
      next.contents.sound(true);
      yield* next.setMuted(false);
      assert.isFalse(next.contents.audioMuted);
      assert.isTrue(readTab(next.state).audible);
      assert.isFalse(next.pages.get("browser:durable")?.audioMuted);
    }),
  );

  it.effect("silences an archived chat's pages at once and puts them away past its Undo", () =>
    Effect.gen(function* () {
      const { contents, events, putAway, show, state } = yield* pageBehindFixture();
      const archive = (archived: boolean) =>
        state.setConversationArchived(identity.browserConversationId, archived);
      yield* show(true);
      yield* show(false);
      contents.sound(true);
      archive(true);
      assert.isTrue(contents.audioMuted);
      assert.isFalse(readTab(state).audible);
      yield* TestClock.adjust("9 seconds");
      archive(false);
      assert.isFalse(contents.audioMuted);
      assert.isTrue(readTab(state).audible);
      yield* TestClock.adjust("1 minute");
      assert.isFalse(putAway());

      // A page still at work for someone is put away when that ends.
      state.setDownloadActive(identity, true);
      archive(true);
      yield* TestClock.adjust("10 seconds");
      assert.isFalse(putAway());
      yield* show(true);
      state.setDownloadActive(identity, false);
      assert.isFalse(contents.audioMuted);
      assert.isFalse(putAway());
      yield* show(false);
      yield* Effect.yieldNow;
      assert.isTrue(contents.audioMuted);
      assert.isTrue(putAway());

      // Its guest goes before the renderer answers for it. The page counts as put away after both.
      const teardown = events.findLast((event) => event.kind === "destroyWebview");
      if (teardown?.kind !== "destroyWebview") throw new Error("Missing teardown request");
      contents.emit("destroyed");
      yield* state.handleWebviewDestroyed({ ...teardown.value, disposition: "destroyed" });
      assert.strictEqual(readTab(state).lifecycleState, "suspended");

      // Nothing follows a chat without tabs, so one opened in it later is not taken for archived.
      yield* state.closeBrowserTab(identity);
      const route = { ...hostRoute, browserStorageId: "browser:later" };
      yield* registerTab(state, route.browserStorageId, RADIO);
      yield* attachGuest(state, contents.id, route);
      yield* syncHost(state, route, false);
      assert.isFalse(contents.audioMuted);
    }),
  );
});

it.effect("shows the devices a page uses from the moment it is handed one", () =>
  Effect.gen(function* () {
    const contents = new FakeWebContents();
    let inUse: readonly string[] | undefined;
    contents.mainFrame.framesInSubtree.push({
      frames: [],
      frameTreeNodeId: 2,
      origin: "https://call.example",
      executeJavaScript: async (script) => {
        if (script.startsWith("window.")) return inUse;
        inUse ??= [];
        return undefined;
      },
    });
    const { state } = yield* pageBehindFixture({
      contents,
      permissionStore: { get: () => "allow" } as unknown as BrowserPermissionStore,
    });
    const answers: unknown[] = [];
    state.permissions.request(
      contents as never,
      "media",
      (allowed) => answers.push({ allowed, inUse }),
      { isMainFrame: true, mediaTypes: ["audio"], requestingUrl: "https://call.example/" },
    );
    yield* TestClock.adjust("1 second");
    // The page is watched before it gets the device, so no use of it can be missed.
    assert.deepEqual(answers, [{ allowed: true, inUse: [] }]);
    const devicesAfter = (duration: "1 second" | "5 seconds") =>
      TestClock.adjust(duration).pipe(Effect.map(() => readTab(state).devicesInUse));

    inUse = ["microphone"];
    assert.deepEqual(yield* devicesAfter("1 second"), ["microphone"]);
    inUse = ["microphone", "camera"];
    assert.deepEqual(yield* devicesAfter("1 second"), ["camera", "microphone"]);
    // Even a page that listens for an instant is noticed.
    inUse = [];
    assert.deepEqual(yield* devicesAfter("1 second"), ["camera", "microphone"]);
    assert.deepEqual(yield* devicesAfter("5 seconds"), []);

    inUse = ["camera"];
    assert.deepEqual(yield* devicesAfter("1 second"), ["camera"]);
    // Another document took the page over, and the device went with the one that had it.
    inUse = undefined;
    assert.deepEqual(yield* devicesAfter("5 seconds"), []);

    contents.emit("render-process-gone", {}, { reason: "crashed" });
    assert.deepEqual(readTab(state).devicesInUse, []);
  }),
);

it.effect("gives a page a device or the location only once the system allows it as well", () =>
  Effect.gen(function* () {
    const pageOn = Effect.fn(function* (system: ReturnType<typeof makeTestPrivacy>) {
      const { contents, state } = yield* pageBehindFixture({
        permissionStore: { get: () => "allow" } as unknown as BrowserPermissionStore,
        privacy: system.privacy,
      });
      const request = (
        permission: "geolocation" | "media",
        mediaTypes?: readonly ("audio" | "video")[],
      ) =>
        Effect.callback<boolean>((resume) =>
          state.permissions.request(
            contents as never,
            permission,
            (allowed) => resume(Effect.succeed(allowed)),
            {
              isMainFrame: true,
              requestingUrl: "https://call.example/",
              ...(mediaTypes ? { mediaTypes: [...mediaTypes] } : {}),
            },
          ),
        );
      return {
        state,
        locate: request("geolocation"),
        use: (...mediaTypes: ("audio" | "video")[]) => request("media", mediaTypes),
      };
    });

    const mac = makeTestPrivacy({
      access: { camera: "not-determined", microphone: "not-determined" },
      answers: { camera: "granted", microphone: "denied" },
    });
    const page = yield* pageOn(mac);
    assert.isTrue(yield* page.use("video"));
    assert.isTrue(yield* page.use("video"));
    // The system remembers its person's answer, so it asks about each device once.
    assert.deepEqual(mac.asked, ["camera"]);
    assert.isFalse(yield* page.use("audio", "video"));
    assert.deepEqual(mac.asked, ["camera", "microphone"]);
    // From then on only the system's settings can change it.
    yield* Effect.forkChild(page.use("audio"));
    yield* Effect.yieldNow;
    assert.deepEqual(
      readTab(page.state).permissionPrompts?.map(({ variant }) => variant),
      ["os-system-settings"],
    );

    for (const [answer, given] of [
      ["granted", true],
      ["denied", false],
      // The system could not ask, and the page is told so rather than kept waiting.
      ["not-determined", false],
    ] as const) {
      const locating = makeTestPrivacy({
        access: { geolocation: "not-determined" },
        answers: { geolocation: answer },
      });
      assert.strictEqual(yield* (yield* pageOn(locating)).locate, given);
      assert.deepEqual(locating.asked, ["geolocation"]);
    }

    const refusing = makeTestPrivacy({
      access: { camera: "not-determined", microphone: "not-determined" },
      answers: { camera: "denied", microphone: "granted" },
    });
    assert.isFalse(yield* (yield* pageOn(refusing)).use("audio", "video"));
    assert.deepEqual(refusing.asked, ["camera"]);

    // Other systems keep no such record, and the device answers for itself.
    const elsewhere = makeTestPrivacy({ access: { camera: "denied" }, platform: "win32" });
    assert.isTrue(yield* (yield* pageOn(elsewhere)).use("video"));
    assert.deepEqual(elsewhere.asked, []);
  }),
);

describe("Browser image drag lifetime", () => {
  const imageUrl = "https://example.com/image.png";
  const currentToken = "1".repeat(32);
  const oldToken = "2".repeat(32);
  const attach = (state: BrowserState, dragToken: string, ownerWebContentsId = 7) =>
    state.handleCommand(
      { ...identity, type: "attach-dragged-image", dragToken },
      { ownerWebContentsId },
    );

  it.effect("consumes only the matching drag token for its owner", () =>
    Effect.gen(function* () {
      const { state, contents } = yield* attachedBrowserFixture({
        saveBrowserImage: async () => ({
          fileName: "saved.png",
          source: "nodex://assets/saved.png",
        }),
      });
      assert.isTrue(state.startBrowserImageDrag(contents.id, imageUrl, oldToken));
      assert.isTrue(state.startBrowserImageDrag(contents.id, imageUrl, currentToken));
      state.endBrowserImageDrag(contents.id, oldToken);
      assert.isFalse((yield* attach(state, oldToken)).ok);
      assert.isFalse((yield* attach(state, currentToken, 8)).ok);
      contents.emit("did-navigate-in-page", {}, contents.url + "#hash", true);
      expect(yield* attach(state, currentToken)).toEqual({
        ok: true,
        imageAttachment: {
          id: "saved.png",
          fileName: "image.png",
          source: "nodex://assets/saved.png",
        },
      });
      assert.isFalse((yield* attach(state, currentToken)).ok);
    }),
  );

  for (const end of ["navigation", "crash", "destroy"] as const) {
    it.effect(`retires the source drag when the guest ends by ${end}`, () =>
      Effect.gen(function* () {
        const { state, contents, events } = yield* attachedBrowserFixture();
        assert.isTrue(state.startBrowserImageDrag(contents.id, imageUrl, currentToken));
        if (end === "navigation") contents.emit("did-navigate", {}, contents.url);
        if (end === "crash") contents.emit("render-process-gone", {}, { reason: "crashed" });
        if (end === "destroy") {
          contents.destroyed = true;
          contents.emit("destroyed");
        }
        expect(events).toContainEqual({
          kind: "imageDragState",
          value: { ...identity, dragToken: currentToken, isActive: false },
        });
        assert.isFalse((yield* attach(state, currentToken)).ok);
      }),
    );
  }
});

describe("Browser permission presentation lifetime", () => {
  it.effect("publishes prompts through the tab snapshot and accepts only its presented owner", () =>
    Effect.gen(function* () {
      const { state, request, results, events } = yield* permissionFixture;
      request();
      const prompt = readTab(state).permissionPrompts?.[0];
      if (!prompt) throw new Error("Missing Browser prompt snapshot");
      assert.isTrue(
        events.some(
          (event) =>
            event.kind === "state" &&
            event.value.tabs.some((tab) =>
              tab.permissionPrompts?.some((value) => value.id === prompt.id),
            ),
        ),
      );
      const command = {
        ...identity,
        type: "respond-permission" as const,
        promptId: prompt.id,
        mountGeneration: prompt.mountGeneration,
        action: "allow-this-time" as const,
      };
      assert.isFalse((yield* state.handleCommand(command, { ownerWebContentsId: 8 })).ok);
      assert.isEmpty(results);
      assert.isTrue((yield* state.handleCommand(command, { ownerWebContentsId: 7 })).ok);
      assert.deepEqual(results, [true]);
      assert.isEmpty(readTab(state).permissionPrompts);
    }),
  );

  it.effect("asks the page's origin before a new-window link opens another app", () =>
    Effect.gen(function* () {
      const { state, contents, events, externalUrls } = yield* permissionFixture;
      events.length = 0;
      expect(
        contents.windowOpenHandler?.({
          url: "mailto:hello@example.com",
          disposition: "foreground-tab",
        }),
      ).toEqual({ action: "deny" });
      const prompt = readTab(state).permissionPrompts?.[0];
      if (!prompt) throw new Error("Missing external link prompt");
      expect(prompt.permissions).toEqual([
        { name: "open-external", externalUrl: "mailto:hello@example.com" },
      ]);
      expect(externalUrls).toEqual([]);
      yield* state.handleCommand(
        {
          ...identity,
          type: "respond-permission",
          promptId: prompt.id,
          mountGeneration: prompt.mountGeneration,
          action: "allow-this-time",
        },
        { ownerWebContentsId: 7 },
      );
      yield* Effect.yieldNow;
      expect(externalUrls).toEqual(["mailto:hello@example.com"]);
      expect(events.filter((event) => event.kind === "openNewTab")).toEqual([]);
    }),
  );

  for (const end of [
    "navigation",
    "same-url-reload",
    "close",
    "renderer-loss",
    "guest-loss",
    "renderer-replaced",
    "owner-destroyed",
    "owner-reload",
  ] as const) {
    it.effect(`dismisses the Electron callback on ${end}`, () =>
      Effect.gen(function* () {
        const { state, request, results, contents, owner } = yield* permissionFixture;
        request();
        const prompt = readTab(state).permissionPrompts?.[0];
        if (!prompt) throw new Error("Missing Browser prompt snapshot");
        if (end === "navigation")
          contents.emit("did-start-navigation", {}, "https://other.example/", false, true);
        if (end === "same-url-reload")
          contents.emit("did-start-navigation", {}, contents.url, false, true);
        if (end === "close") yield* state.handleCommand({ ...identity, type: "close-tab" });
        if (end === "renderer-loss") owner.emit("render-process-gone");
        if (end === "owner-destroyed") owner.emit("destroyed");
        if (end === "owner-reload")
          owner.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
        if (end === "guest-loss") contents.emit("render-process-gone", {}, { reason: "crashed" });
        if (end === "renderer-replaced")
          yield* state.handleCommand(
            {
              type: "register-renderer-session",
              browserViewScopeId: identity.browserViewScopeId,
              rendererInstanceId: "replacement",
            },
            { ownerWebContentsId: 7 },
          );
        assert.deepEqual(results, [false]);
        const result = yield* state.handleCommand(
          {
            ...identity,
            type: "respond-permission",
            promptId: prompt.id,
            mountGeneration: prompt.mountGeneration,
            action: "allow-this-time",
          },
          { ownerWebContentsId: 7 },
        );
        assert.isFalse(result.ok);
      }),
    );
  }
});

describe("Tabs that a page opens", () => {
  const popup = "https://popup.example/";

  const openingFixture = Effect.gen(function* () {
    const fixture = yield* permissionFixture;
    const { contents, events, state } = fixture;
    events.length = 0;
    const present = { ownerWebContentsId: 7 };
    const opened = () =>
      events.splice(0).flatMap((event) => (event.kind === "openNewTab" ? [event.value.url] : []));
    return {
      ...fixture,
      opened,
      /** The page opens a tab by script or link. Tells which addresses its window was asked for. */
      open: (url: string) => {
        contents.windowOpenHandler?.({ url, disposition: "foreground-tab" });
        return opened();
      },
      asked: () =>
        (readTab(state).permissionPrompts ?? []).flatMap(({ permissions }) =>
          permissions.map(({ name }) => name),
        ),
      answer: (action: "allow" | "allow-this-time" | "deny" | "dismiss") =>
        Effect.gen(function* () {
          const prompt = readTab(state).permissionPrompts?.[0];
          if (!prompt) throw new Error("The page has asked for nothing");
          const { id: promptId, mountGeneration } = prompt;
          const command = { ...identity, type: "respond-permission" as const, action };
          yield* state.handleCommand({ ...command, promptId, mountGeneration }, present);
        }),
    };
  });

  for (const [press, happens, opens] of [
    ["nobody presses", () => undefined, false],
    [
      "the pointer passes",
      ({ contents }) => contents.emit("before-mouse-event", {}, { type: "mouseMove" }),
      false,
    ],
    ["a mouse presses", ({ contents }) => click(contents), true],
    [
      "a finger taps",
      ({ contents }) => contents.emit("input-event", {}, { type: "gestureTap" }),
      true,
    ],
    [
      "a key goes down",
      ({ contents }) => contents.emit("before-input-event", {}, { type: "keyDown", key: "Enter" }),
      true,
    ],
    [
      "Escape goes down",
      ({ contents }) => contents.emit("before-input-event", {}, { type: "keyDown", key: "Escape" }),
      false,
    ],
    [
      "assistive technology presses",
      ({ contents, state }) => state.notePersonPress(contents.id),
      true,
    ],
    ["an Agent presses", ({ state }) => state.noteAgentPress(identity), true],
    [
      "a mouse pressed long ago",
      ({ contents }) => {
        click(contents);
        vi.advanceTimersByTime(5_001);
      },
      false,
    ],
    [
      "a mouse pressed in the document before",
      ({ contents }) => {
        click(contents);
        contents.emit("did-start-navigation", {}, contents.url, false, true);
      },
      false,
    ],
    [
      "a mouse presses and the page changes its own address",
      ({ contents }) => {
        click(contents);
        contents.url += "#results";
        contents.emit("did-start-navigation", {}, contents.url, true, true);
        contents.emit("did-navigate-in-page", {}, contents.url, true);
      },
      true,
    ],
  ] as const satisfies readonly (readonly [
    string,
    (page: { contents: FakeWebContents; state: BrowserState }) => unknown,
    boolean,
  ])[]) {
    it.effect(`${opens ? "open once" : "need its person's consent"} when ${press}`, () =>
      Effect.gen(function* () {
        vi.useFakeTimers({ toFake: ["performance"] });
        yield* Effect.addFinalizer(() => Effect.sync(() => vi.useRealTimers()));
        const page = yield* openingFixture;
        happens(page);
        expect(page.open(popup)).toEqual(opens ? [popup] : []);
        expect(page.asked()).toEqual(opens ? [] : ["automatic-tabs"]);
        if (opens) expect(page.open(popup)).toEqual([]);
      }),
    );
  }

  it.effect("are asked for once in each document, and open when its person allows them", () =>
    Effect.gen(function* () {
      const { answer, asked, contents, open, opened } = yield* openingFixture;
      const load = (url: string) => {
        contents.url = url;
        contents.emit("did-start-navigation", {}, url, false, true);
        contents.emit("did-navigate", {}, url);
      };
      expect(["https://one.example/", "https://two.example/"].flatMap(open)).toEqual([]);
      expect(asked()).toEqual(["automatic-tabs"]);
      yield* answer("dismiss");
      expect(open(popup)).toEqual([]);
      expect(asked()).toEqual([]);

      load("https://example.com/next");
      expect(open("https://one.example/")).toEqual([]);
      yield* answer("allow-this-time");
      expect(opened()).toEqual(["https://one.example/"]);
      expect(["https://two.example/", "https://three.example/"].flatMap(open)).toEqual([
        "https://two.example/",
        "https://three.example/",
      ]);

      load("https://other.example/");
      expect(open(popup)).toEqual([]);
      expect(asked()).toEqual(["automatic-tabs"]);
    }),
  );

  it.effect("go to the Agent that pressed for them, never those its person pressed for", () =>
    Effect.gen(function* () {
      const { contents, open, state } = yield* openingFixture;
      const offered: BrowserSidebarOpenNewTabRequest[] = [];
      const stop = state.offerNewTabs((request) => {
        offered.push(request);
        return true;
      });
      takeTab(state);
      state.noteAgentPress(identity);
      expect(open(popup)).toEqual([]);
      expect(offered).toEqual([{ ...identity, url: popup, background: false }]);

      click(contents);
      expect(open(popup)).toEqual([popup]);
      expect(offered).toHaveLength(1);

      stop();
      state.noteAgentPress(identity);
      expect(open(popup)).toEqual([popup]);
      expect(offered).toHaveLength(1);
    }),
  );
});

it.effect("keeps what a page asked for while the page only changes its own address", () =>
  Effect.gen(function* () {
    const { contents, request, results, state } = yield* permissionFixture;
    request();
    const [prompt] = readTab(state).permissionPrompts ?? [];
    if (!prompt) throw new Error("Missing Browser prompt snapshot");
    contents.url = "https://example.com/page?step=2";
    contents.emit("did-start-navigation", {}, contents.url, true, true);
    contents.emit("did-navigate-in-page", {}, contents.url, true);
    expect(readTab(state)).toMatchObject({ url: contents.url, permissionPrompts: [prompt] });
    yield* state.handleCommand(
      {
        ...identity,
        type: "respond-permission",
        promptId: prompt.id,
        mountGeneration: prompt.mountGeneration,
        action: "allow-this-time",
      },
      { ownerWebContentsId: 7 },
    );
    expect(results).toEqual([true]);
  }),
);

it.effect("resets only the current presented origin under its renderer owner", () =>
  Effect.gen(function* () {
    const fixture = yield* permissionFixture;
    const command = {
      ...identity,
      type: "reset-site-permissions" as const,
      origin: "https://example.com",
    };
    assert.isFalse((yield* fixture.state.handleCommand(command, { ownerWebContentsId: 8 })).ok);
    assert.isFalse(
      (yield* fixture.state.handleCommand(
        { ...command, origin: "https://foreign.example" },
        { ownerWebContentsId: 7 },
      )).ok,
    );
    fixture.request();
    assert.isTrue((yield* fixture.state.handleCommand(command, { ownerWebContentsId: 7 })).ok);
    assert.deepEqual(fixture.results, [false]);
    assert.isEmpty(readTab(fixture.state).permissionPrompts);
  }),
);

it.effect("clears storage only for the current HTTP site under its renderer owner", () =>
  Effect.gen(function* () {
    const { state, contents, clearedStorage } = yield* attachedBrowserFixture();
    const origin = "https://example.com";
    const command = { ...identity, type: "clear-site-data" as const, origin };
    assert.isFalse((yield* state.handleCommand(command, { ownerWebContentsId: 8 })).ok);
    assert.isFalse(
      (yield* state.handleCommand({ ...command, origin: contents.url }, { ownerWebContentsId: 7 }))
        .ok,
    );
    assert.isFalse(
      (yield* state.handleCommand(
        { ...command, origin: "https://other.example" },
        { ownerWebContentsId: 7 },
      )).ok,
    );
    assert.isTrue((yield* state.handleCommand(command, { ownerWebContentsId: 7 })).ok);

    contents.url = "https://other.example/page";
    contents.emit("did-navigate", {}, contents.url);
    assert.isFalse((yield* state.handleCommand(command, { ownerWebContentsId: 7 })).ok);

    contents.url = "blob:https://other.example/id";
    contents.emit("did-navigate", {}, contents.url);
    assert.isFalse(
      (yield* state.handleCommand(
        { ...command, origin: "https://other.example" },
        { ownerWebContentsId: 7 },
      )).ok,
    );
    assert.deepEqual(clearedStorage, [{ partition: BROWSER_SIDEBAR_PARTITION, origin }]);
  }),
);

it.effect("uses native input activation for clipboard writes and clears it on navigation", () =>
  Effect.gen(function* () {
    const { contents, state } = yield* permissionFixture;
    const results: boolean[] = [];
    const request = () =>
      state.permissions.request(
        contents as never,
        "clipboard-sanitized-write",
        (allowed) => results.push(allowed),
        { isMainFrame: true, requestingUrl: contents.url },
      );
    // Neither a passing pointer nor a finger that scrolls has pressed anything.
    contents.emit("before-mouse-event", {}, { type: "mouseMove" });
    contents.emit("input-event", {}, { type: "gestureScrollBegin" });
    request();
    assert.isEmpty(results);
    state.permissions.release(contents.id);
    results.length = 0;
    for (const [eventName, type] of [
      ["before-mouse-event", "mouseDown"],
      ["before-input-event", "keyDown"],
      ["input-event", "gestureTap"],
    ] as const) {
      contents.emit(eventName, {}, { type });
      request();
      assert.deepEqual(results.splice(0), [true], type);
      contents.emit("did-start-navigation", {}, contents.url, false, true);
      request();
      assert.isEmpty(results, type);
      state.permissions.release(contents.id);
      results.length = 0;
    }
    state.permissions.dispose();
  }),
);

it.effect("uses native page liveness after a crashed page reloads", () =>
  Effect.gen(function* () {
    const { state, contents, request, results } = yield* permissionFixture;
    let crashed = true;
    Object.assign(contents, { isCrashed: () => crashed });
    contents.emit("render-process-gone", {}, { reason: "crashed" });
    request();
    assert.deepEqual(results, [false]);
    crashed = false;
    contents.emit("did-navigate", {}, contents.url);
    request();
    assert.lengthOf(results, 1);
    assert.lengthOf(readTab(state).permissionPrompts ?? [], 1);
    state.permissions.dispose();
  }),
);

const pageDialogFixture = Effect.gen(function* () {
  const fixture = yield* permissionFixture;
  const open = (
    dialogType = "confirm",
    frameUrl = fixture.contents.url,
    messageText = "Continue?",
  ) => {
    const answers: Array<[boolean, string]> = [];
    fixture.contents.emit(
      "-run-dialog",
      { frame: { url: frameUrl }, dialogType, messageText },
      (accept: boolean, input: string) => answers.push([accept, input]),
    );
    return answers;
  };
  const respond = (
    accept: boolean,
    suppress = false,
    ownerWebContentsId = 7,
    dialogId = readTab(fixture.state).pageDialog?.id ?? "stale",
  ) =>
    fixture.state.handleCommand(
      { ...identity, type: "respond-page-dialog", dialogId, accept, suppress },
      { ownerWebContentsId },
    );
  return { ...fixture, open, respond };
});

describe("Browser page dialog lifetime", () => {
  it.effect("publishes bounded text with the requesting and embedding origins", () =>
    Effect.gen(function* () {
      const { state, events, open } = yield* pageDialogFixture;
      open(
        "alert",
        "https://frame.example:443/path",
        "a".repeat(BROWSER_PAGE_DIALOG_MESSAGE_LIMIT + 20),
      );
      const dialog = readTab(state).pageDialog;
      expect(dialog).toMatchObject({
        kind: "alert",
        origin: "https://frame.example",
        embeddingOrigin: "https://example.com",
        canSuppress: false,
      });
      assert.lengthOf(dialog!.message, BROWSER_PAGE_DIALOG_MESSAGE_LIMIT);
      assert.isTrue(dialog!.message.endsWith("…"));
      assert.isTrue(
        events.some(
          (event) =>
            event.kind === "state" &&
            event.value.tabs.some((tab) => tab.pageDialog?.id === dialog!.id),
        ),
      );
    }),
  );

  for (const frameUrl of [
    "https://example.com/other",
    "about:srcdoc",
    "about:blank",
    "data:text/html,hello",
  ]) {
    it.effect(`uses the page origin without an embedding label for ${frameUrl}`, () =>
      Effect.gen(function* () {
        const { state, open } = yield* pageDialogFixture;
        open("confirm", frameUrl);
        expect(readTab(state).pageDialog).toMatchObject({ origin: "https://example.com" });
        assert.isUndefined(readTab(state).pageDialog?.embeddingOrigin);
      }),
    );
  }

  for (const accept of [true, false]) {
    it.effect(`answers ${accept} once and refuses wrong owners and stale identities`, () =>
      Effect.gen(function* () {
        const { state, open, respond } = yield* pageDialogFixture;
        const answers = open();
        const pending = readTab(state).pageDialog;
        assert.isFalse((yield* respond(accept, false, 8)).ok);
        assert.isFalse((yield* respond(accept, false, 7, "stale")).ok);
        assert.strictEqual(readTab(state).pageDialog, pending);
        assert.deepEqual(answers, []);
        assert.isTrue((yield* respond(accept)).ok);
        assert.deepEqual(answers, [[accept, ""]]);
        assert.isUndefined(readTab(state).pageDialog);
        assert.isFalse((yield* respond(accept, false, 7, pending!.id)).ok);
        assert.deepEqual(answers, [[accept, ""]]);
      }),
    );
  }

  it.effect("keeps a pending answer across a presentation remount", () =>
    Effect.gen(function* () {
      const { state, open, respond, route } = yield* pageDialogFixture;
      const answers = open();
      yield* state.handleCommand(
        {
          ...route,
          type: "sync-host",
          hostKind: "panel",
          shownScale: null,
          visible: false,
          themeVariant: "light",
        },
        { ownerWebContentsId: 7 },
      );
      // A replacement host generation must not revoke the existing guest's dialog.
      yield* state.handleCommand(
        {
          ...route,
          type: "register-host",
          hostGeneration: 2,
          mountGeneration: 3,
          hostKind: "panel",
          themeVariant: "light",
        },
        { ownerWebContentsId: 7 },
      );
      assert.isTrue((yield* respond(true)).ok);
      assert.deepEqual(answers, [[true, ""]]);
    }),
  );

  for (const end of ["cdp", "cancel", "destroy", "crash"] as const) {
    it.effect(`settles on ${end} without retaining a stale answer`, () =>
      Effect.gen(function* () {
        const { state, contents, open, respond } = yield* pageDialogFixture;
        const answers = open();
        if (end === "cdp")
          contents.debugger.emit("message", {}, "Page.javascriptDialogClosed", { result: true });
        if (end === "cancel") contents.emit("-cancel-dialogs");
        if (end === "destroy") {
          contents.destroyed = true;
          contents.emit("destroyed");
        }
        if (end === "crash") contents.emit("render-process-gone", {}, { reason: "crashed" });
        assert.isUndefined(readTab(state).pageDialog);
        assert.isFalse((yield* respond(true)).ok);
        assert.deepEqual(answers, []);
      }),
    );
  }

  for (const type of [
    "navigate",
    "reload",
    "go-back",
    "go-forward",
    "stop",
    "close-tab",
  ] as const) {
    it.effect(`dismisses before a person's ${type}`, () =>
      Effect.gen(function* () {
        const { state, contents, open } = yield* pageDialogFixture;
        const answers = open();
        const checkDismissed = () => {
          assert.deepEqual(answers, [[false, ""]]);
          assert.isUndefined(readTab(state).pageDialog);
        };
        contents.loadURL = (url: string) => {
          checkDismissed();
          contents.loadUrls.push(url);
          return Promise.resolve();
        };
        contents.reload = checkDismissed;
        contents.canGoBack = () => true;
        contents.goBack = checkDismissed;
        contents.canGoForward = () => true;
        contents.goForward = checkDismissed;
        contents.stop = checkDismissed;
        assert.isTrue(
          (yield* state.handleCommand(
            type === "navigate"
              ? { ...identity, type, url: "https://other.example/" }
              : { ...identity, type },
          )).ok,
        );
        assert.deepEqual(answers, [[false, ""]]);
        if (type !== "close-tab") assert.isUndefined(readTab(state).pageDialog);
      }),
    );
  }

  it.effect(
    "offers suppression on repetition and resets only at a main-frame document commit",
    () =>
      Effect.gen(function* () {
        const { state, contents, open, respond } = yield* pageDialogFixture;
        open();
        assert.isFalse(readTab(state).pageDialog!.canSuppress);
        yield* respond(false);
        open();
        assert.isTrue(readTab(state).pageDialog!.canSuppress);
        yield* respond(false, true);
        const suppressed = open();
        assert.deepEqual(suppressed, [[false, ""]]);
        assert.isUndefined(readTab(state).pageDialog);
        open("confirm", "https://other.example/");
        assert.isFalse(readTab(state).pageDialog!.canSuppress);
        yield* respond(false);
        contents.emit("did-navigate-in-page", {}, contents.url + "#hash", true);
        assert.deepEqual(open(), [[false, ""]]);
        contents.emit("did-frame-navigate", {}, "https://example.com/frame", 200, "OK", false);
        assert.deepEqual(open(), [[false, ""]]);
        contents.emit("did-navigate", {}, contents.url);
        assert.deepEqual(open(), []);
        assert.isFalse(readTab(state).pageDialog!.canSuppress);
      }),
  );

  it.effect("rejects unsupported prompts immediately without publishing", () =>
    Effect.gen(function* () {
      const { state, open } = yield* pageDialogFixture;
      assert.deepEqual(open("prompt"), [[false, ""]]);
      assert.isUndefined(readTab(state).pageDialog);
    }),
  );

  it.effect("dismisses on Scope release and leaves a dismiss-only guest listener", () =>
    Effect.gen(function* () {
      const scope = yield* Scope.fork(yield* Scope.Scope);
      const { state, contents, open } = yield* pageDialogFixture.pipe(Scope.provide(scope));
      const answers = open();
      yield* Scope.close(scope, Exit.void);
      assert.deepEqual(answers, [[false, ""]]);
      assert.isUndefined(readTab(state).pageDialog);
      assert.deepEqual(open(), [[false, ""]]);
      assert.strictEqual(contents.debugger.listenerCount("message"), 0);
    }),
  );
});

describe("Browser beforeunload policy", () => {
  for (const mode of ["agent", "leave", "stay", "hidden", "unpresented"] as const) {
    it.effect(`decides synchronously for ${mode} tabs`, () =>
      Effect.gen(function* () {
        const { state, contents, route, leavePage } = yield* pageDialogFixture;
        leavePage.accept = mode === "leave";
        yield* state.handleCommand(
          {
            ...route,
            type: "sync-host",
            hostKind: "panel",
            shownScale: mode === "unpresented" || mode === "agent" ? null : 1,
            visible: mode !== "hidden" && mode !== "agent",
            themeVariant: "light",
          },
          { ownerWebContentsId: 7 },
        );
        if (mode === "agent") takeTab(state);
        let leave = false;
        contents.emit("will-prevent-unload", {
          preventDefault: () => {
            leave = true;
          },
        });
        assert.strictEqual(leave, mode === "agent" || mode === "leave");
        assert.deepEqual(leavePage.requests, mode === "leave" || mode === "stay" ? [7] : []);
      }),
    );
  }
});

it.effect("dismisses a pending dialog when its exact webview detaches", () =>
  Effect.gen(function* () {
    const { state, events, open } = yield* pageDialogFixture;
    yield* state.handleCommand({ ...identity, type: "navigate", url: "about:blank" });
    const request = events.findLast((event) => event.kind === "destroyWebview");
    if (request?.kind !== "destroyWebview") throw new Error("Missing teardown request");
    const answers = open();
    yield* state.handleWebviewDestroyed({
      ...request.value,
      disposition: "destroyed",
    });
    assert.deepEqual(answers, [[false, ""]]);
    assert.isUndefined(readTab(state).pageDialog);
    assert.deepEqual(open(), [[false, ""]]);
  }),
);

describe("Browser site zoom", () => {
  it.effect("shows every page of a site as its person zoomed it, whatever the app's zoom", () =>
    Effect.gen(function* () {
      const files = yield* FileSystem.FileSystem;
      const filePath = `${yield* files.makeTempDirectoryScoped()}/browser-site-zoom.json`;
      const besideIdentity = { ...identity, browserTabId: "tab-2" };
      const docs = "https://docs.example/start";
      const news = "https://news.example/";
      const commit = (contents: FakeWebContents, url: string) => {
        contents.url = url;
        contents.historyEntries = [{ title: "Page", url }];
        contents.emit("did-navigate", {}, url);
      };

      yield* Effect.scoped(
        Effect.gen(function* () {
          const beside = new FakeWebContents(102);
          const { contents, state } = yield* makeFixture({
            replacement: beside,
            siteZooms: yield* makeBrowserSiteZoomStore(filePath),
          });
          const zooms = () => [
            [readTab(state).zoomPercent, contents.zoomFactor],
            [readTab(state, besideIdentity).zoomPercent, beside.zoomFactor],
          ];
          yield* registerTab(state, "browser:durable", docs);
          yield* attachGuest(state);
          commit(contents, docs);
          yield* state.handleCommand({
            type: "register-tab",
            ...besideIdentity,
            browserStorageId: "browser:beside",
            projectId: "project-1",
            initialUrl: docs,
          });
          yield* attachGuest(state, beside.id, {
            ...hostRoute,
            ...besideIdentity,
            browserStorageId: "browser:beside",
          });
          commit(beside, "http://docs.example.:8080/");

          yield* state.handleCommand({ type: "set-zoom", ...identity, zoom: 150 });
          assert.deepEqual(zooms(), [
            [150, 1.5],
            [150, 1.5],
          ]);

          // Electron takes the pages along when the app is zoomed.
          contents.zoomFactor = 1.25;
          beside.zoomFactor = 1.25;
          state.syncPageZooms();
          assert.deepEqual(zooms(), [
            [150, 1.5],
            [150, 1.5],
          ]);

          // It also opens the next site at the app's zoom.
          contents.zoomFactor = 1.25;
          commit(contents, news);
          assert.deepEqual(zooms()[0], [100, 1]);

          // A page on its way changes neither what is shown nor which site is zoomed.
          contents.emit("did-start-navigation", { isMainFrame: true }, docs);
          assert.isTrue(state.zoomGuest(contents.id, "in"));
          yield* Effect.yieldNow;
          assert.deepEqual(zooms(), [
            [110, 1.1],
            [150, 1.5],
          ]);
          commit(contents, docs);
          assert.deepEqual(zooms()[0], [150, 1.5]);
          assert.isFalse(state.zoomGuest(999, "in"));
        }),
      );

      const { contents, state } = yield* makeFixture({
        siteZooms: yield* makeBrowserSiteZoomStore(filePath),
      });
      yield* registerTab(state, "browser:durable", docs);
      assert.strictEqual(readTab(state).zoomPercent, 150);
      yield* attachGuest(state);
      commit(contents, news);
      assert.strictEqual(contents.zoomFactor, 1.1);
      commit(contents, docs);
      assert.strictEqual(contents.zoomFactor, 1.5);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
