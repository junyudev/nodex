import { EventEmitter } from "node:events";
import { createContext, runInContext } from "node:vm";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import { describe, expect, vi } from "vite-plus/test";
import type {
  BrowserSidebarCommand,
  BrowserSidebarOpenNewTabRequest,
  BrowserSidebarTabIdentity,
  BrowserSidebarTabSnapshot,
  BrowserUseTabState,
} from "../../shared/browser-sidebar";
import type { BrowserNavigationBlockedEvent } from "../browser-application/BrowserState";
import type { BrowserPagePictureRequest } from "../browser/browser-page-pictures";
import type { BrowserWebContentsLike } from "../platform/electron/BrowserElectronPlatform";
import type { NativeImage } from "../platform/electron/ElectronPictures";
import {
  makeBrowserUseIabApi,
  type BrowserUseCdpEvent,
  type BrowserUseClientNotification,
  type BrowserUseIabApi,
  type BrowserUseIabAsyncRuntime,
  type BrowserUseIabTabInfo,
} from "./browser-use-iab-api";
import {
  BROWSER_CONNECTIONS_COMMAND,
  type BrowserConnectionFacts,
} from "./chrome/browser-connection-facts";
import type { BrowserUsePolicyReader } from "./browser-use-policy-store";

const testAsyncRuntime: BrowserUseIabAsyncRuntime = {
  deadline: <A>(
    task: (signal: AbortSignal) => Promise<A>,
    timeoutMs: number,
    timeoutMessage: string,
  ) =>
    new Promise<A>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
      void task(AbortSignal.timeout(timeoutMs))
        .then(resolve, reject)
        .finally(() => clearTimeout(timer));
    }),
  now: async () => Date.now(),
  waitFor: <A>(
    register: (succeed: (value: A) => void) => () => void,
    timeoutMs: number,
    onTimeout: () => A,
  ) =>
    new Promise<A>((resolve, reject) => {
      let release: () => void = () => undefined;
      const settle = (task: () => A) => {
        clearTimeout(timer);
        release();
        try {
          resolve(task());
        } catch (error) {
          reject(error);
        }
      };
      const timer = setTimeout(() => settle(onTimeout), timeoutMs);
      release = register((value) => settle(() => value));
    }),
};

class FakeDebugger extends EventEmitter {
  attached = false;
  /** How much larger than laid out the page shows. */
  magnification = 1;
  readonly delays = new Map<string, number>();
  /** What the page answers, where the usual answer does not do. */
  readonly answers = new Map<
    string,
    (params: Record<string, unknown> | undefined, sessionId: string | undefined) => unknown
  >();
  readonly commands: Array<{
    method: string;
    params: Record<string, unknown> | undefined;
    sessionId: string | undefined;
  }> = [];

  attach(): void {
    this.attached = true;
  }

  detach(): void {
    this.attached = false;
  }

  isAttached(): boolean {
    return this.attached;
  }

  async sendCommand(
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string,
  ): Promise<unknown> {
    this.commands.push({ method, params, sessionId });
    const delayMs = this.delays.get(method);
    if (delayMs) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
    const answer = this.answers.get(method);
    if (answer) return answer(params, sessionId);
    if (method === "Target.attachToTarget") return { sessionId: "frame-session-1" };
    if (method === "Target.getTargets") {
      return {
        targetInfos: [
          {
            attached: false,
            targetId: "frame-target-1",
            title: "Frame",
            type: "iframe",
            url: "https://example.com/frame",
          },
        ],
      };
    }
    if (method === "Page.getLayoutMetrics") {
      return {
        cssContentSize: { height: 6_000, width: 900 },
        cssLayoutViewport: { clientWidth: 900 },
        cssVisualViewport: {
          clientHeight: 1_200,
          clientWidth: 900,
          pageX: 0,
          pageY: 200,
          scale: this.magnification,
        },
        visualViewport: { clientWidth: 1_800 },
      };
    }
    if (method === "Page.getNavigationHistory") {
      return {
        currentIndex: 1,
        entries: [
          { id: 1, title: "Safe", url: "https://example.com/safe" },
          { id: 2, title: "Unsafe", url: "file:///tmp/private" },
        ],
      };
    }
    return { ok: true };
  }
}

class FakeWebContents extends EventEmitter {
  readonly id = 11;
  readonly debugger = new FakeDebugger();
  readonly mainFrame = {
    executeJavaScript: vi.fn(async (_code: string, _userGesture?: boolean): Promise<unknown> => ({
      text: "What the page says",
      title: "Example",
      truncated: false,
      url: this.url,
    })),
    framesInSubtree: [] as { executeJavaScript(code: string): Promise<unknown> }[],
  };
  canGoBack() {
    return false;
  }
  canGoForward() {
    return false;
  }
  async capturePage() {
    return {} as never;
  }
  getTitle() {
    return "Example";
  }
  url = "https://example.com";
  getURL() {
    return this.url;
  }
  goBack() {}
  goForward() {}
  isDestroyed() {
    return false;
  }
  isLoading() {
    return false;
  }
  async loadURL() {}
  reload() {}
  reloadIgnoringCache() {}
  setWindowOpenHandler() {}
  setZoomFactor() {}
  stop() {}
}

/** Encodes to what it shows, padded to as many bytes as it is said to take. */
const makePicture = (
  size: { readonly width: number; readonly height: number },
  bytes: (quality: number) => number,
): NativeImage => {
  const encode = (quality: number) =>
    Buffer.from(JSON.stringify({ ...size, quality }).padEnd(bytes(quality)));
  return {
    getSize: () => size,
    crop: ({ width, height }: typeof size) => makePicture({ width, height }, bytes),
    toJPEG: encode,
    toPNG: () => encode(100),
  } as unknown as NativeImage;
};

class FakeBrowserService extends EventEmitter {
  automaticallyReady = true;
  readonly activeTabs: Array<string | null> = [];
  readonly pictures: BrowserPagePictureRequest[] = [];
  /** How large a picture gets in a quality. */
  pictureBytes: (quality: number) => number = () => 0;
  /** What a tab waits for before it is closed. */
  closing: Promise<void> | null = null;
  /** The tabs that the window was asked to show beside a page. */
  readonly newTabs: BrowserSidebarOpenNewTabRequest[] = [];
  readonly presses: string[] = [];
  private takeNewTab: ((request: BrowserSidebarOpenNewTabRequest) => boolean) | null = null;
  readonly closed: BrowserSidebarTabIdentity[] = [];
  readonly commands: BrowserSidebarCommand[] = [];
  readonly cursors: unknown[] = [];
  readonly released: BrowserSidebarTabIdentity[] = [];
  debuggerReleases = 0;
  readonly snapshots = new Map<string, BrowserSidebarTabSnapshot>();
  readonly tabs = new Map<string, BrowserUseTabState>();
  readonly visibilityChanges: Array<{
    browserTabId: string;
    visible: boolean;
  }> = [];
  visible = false;
  /** The tab its person has in front of them. */
  front: string | null = null;
  readonly contents = new FakeWebContents();

  private key(identity: BrowserSidebarTabIdentity): string {
    return `${identity.browserConversationId}:${identity.browserViewScopeId}:${identity.browserTabId}`;
  }

  /** Someone opens a page beside a chat. */
  open(browserTabId: string, url: string, tab: Partial<BrowserSidebarTabSnapshot> = {}): void {
    const snapshot = {
      browserConversationId: "conversation-1",
      browserViewScopeId: "scope-1",
      browserTabId,
      title: `Title of ${browserTabId}`,
      url,
      lifecycleState: "live-attached",
      webContentsId: 11,
      ...tab,
    } as unknown as BrowserSidebarTabSnapshot;
    this.snapshots.set(this.key(snapshot), snapshot);
  }

  offerNewTabs(take: (request: BrowserSidebarOpenNewTabRequest) => boolean): () => void {
    this.takeNewTab = take;
    return () => {
      this.takeNewTab = null;
    };
  }

  /** A page opens another one. Tells whether the Agent takes it. */
  openFrom(browserTabId: string, url: string, background = false): boolean {
    const page = {
      browserConversationId: "conversation-1",
      browserViewScopeId: "scope-1",
      browserTabId,
    };
    return this.takeNewTab?.({ ...page, url, background }) ?? false;
  }

  openNewTab(request: BrowserSidebarOpenNewTabRequest): void {
    this.newTabs.push(request);
  }

  notePress({ browserTabId }: BrowserSidebarTabIdentity): void {
    this.presses.push(browserTabId);
  }

  /** A tab closes, whoever closed it: nothing of it is left. */
  close(identity: BrowserSidebarTabIdentity): void {
    this.snapshots.delete(this.key(identity));
    this.tabs.delete(this.key(identity));
  }

  tabInFront(
    browserConversationId: string,
    browserViewScopeId: string,
  ): BrowserSidebarTabSnapshot | null {
    return (
      this.listTabs(browserConversationId, browserViewScopeId).find(
        (tab) => tab.browserTabId === this.front,
      ) ?? null
    );
  }

  listTabs(browserConversationId: string, browserViewScopeId: string): BrowserSidebarTabSnapshot[] {
    return [...this.snapshots.values()].filter(
      (snapshot) =>
        snapshot.browserConversationId === browserConversationId &&
        snapshot.browserViewScopeId === browserViewScopeId,
    );
  }

  getTab(identity: BrowserSidebarTabIdentity): BrowserSidebarTabSnapshot | null {
    return this.snapshots.get(this.key(identity)) ?? null;
  }

  isControlled(identity: BrowserSidebarTabIdentity): boolean {
    return this.tabs.has(this.key(identity));
  }

  getWebContents(): BrowserWebContentsLike {
    return this.contents as unknown as BrowserWebContentsLike;
  }

  assertNavigationAllowed(_identity: BrowserSidebarTabIdentity, url: string): void {
    if (url === "about:blank" || ["http:", "https:"].includes(new URL(url).protocol)) return;
    this.emit("navigationBlocked", {
      ..._identity,
      url,
      resourceType: "mainFrame",
      errorText: "Browser Use navigation URL is not allowed",
    });
    throw new Error("Browser Use navigation URL is not allowed");
  }

  subscribeNavigationBlocked(listener: (event: BrowserNavigationBlockedEvent) => void): () => void {
    this.on("navigationBlocked", listener);
    return () => {
      this.off("navigationBlocked", listener);
    };
  }

  upsertTab(tab: BrowserUseTabState): void {
    this.tabs.set(this.key(tab), tab);
    this.snapshots.set(this.key(tab), {
      ...tab,
      browserStorageId: `storage:${tab.browserTabId}`,
      codexSessionId: "thread-1",
      failure: undefined,
      faviconUrl: undefined,
      findState: { query: "", activeMatchOrdinal: null, matchCount: null },
      hasBrowserPage: true,
      isLoading: false,
      lifecycleState: this.automaticallyReady ? "live-detached" : "restoring",
      projectId: null,
      webContentsId: 11,
    } as unknown as BrowserSidebarTabSnapshot);
  }

  setActiveTab(
    _route: Omit<BrowserSidebarTabIdentity, "browserTabId">,
    browserTabId: string | null,
  ): void {
    this.activeTabs.push(browserTabId);
  }

  setVisible(
    _route: Omit<BrowserSidebarTabIdentity, "browserTabId">,
    browserTabId: string,
    visible: boolean,
  ): void {
    this.visibilityChanges.push({ browserTabId, visible });
    this.visible = visible;
  }

  isVisible(): boolean {
    return this.visible;
  }

  /** The page shows 900 × 1200 CSS pixels beside a scrollbar of 15, at two of the screen each. */
  async takePicture(request: BrowserPagePictureRequest): Promise<NativeImage> {
    this.pictures.push(request);
    const { width, height } = request.area ?? { width: 915, height: 1_200 };
    const pixels = (length: number) => Math.round(length * 2 * request.scale);
    return makePicture({ width: pixels(width), height: pixels(height) }, this.pictureBytes);
  }

  setCursor(cursor: unknown): boolean {
    this.cursors.push(cursor);
    return this.visible;
  }

  applyCommand(command: BrowserSidebarCommand): void {
    this.commands.push(command);
    if (command.type !== "browser-use-set-viewport") return;
    const tab = this.tabs.get(this.key(command));
    if (tab) this.tabs.set(this.key(tab), { ...tab, viewportSize: command.viewportSize });
  }

  releaseTab(identity: BrowserSidebarTabIdentity): void {
    this.released.push(identity);
    this.tabs.delete(this.key(identity));
  }

  releaseDebugger(): void {
    this.debuggerReleases += 1;
  }
}

const makeApi = (
  policyStore?: BrowserUsePolicyReader,
  readBrowserConnections?: () => Promise<BrowserConnectionFacts>,
) => {
  const service = new FakeBrowserService();
  const grantDownload = vi.fn();
  return makeBrowserUseIabApi({
    appSessionId: "app-session-1",
    appVersion: "1.0.0",
    applyCommand: async (command) => {
      service.applyCommand(command);
      if (command.type === "close-tab") {
        service.closed.push(command);
        service.close(command);
        await service.closing;
      }
      return { ok: true };
    },
    asyncRuntime: testAsyncRuntime,
    browser: service as never,
    buildFlavor: "production",
    grantDownload,
    policyStore,
    readBrowserConnections,
    route: {
      browserConversationId: "conversation-1",
      browserViewScopeId: "scope-1",
      codexSessionId: "thread-1",
      ownerWebContentsId: 7,
      projectId: null,
    },
    subscribeWebviewAttached: (listener) => {
      service.on("webviewAttached", listener);
      return () => service.off("webviewAttached", listener);
    },
    takePicture: (_identity, request) => service.takePicture(request),
  }).pipe(Effect.map((api) => ({ api, grantDownload, service })));
};

const withApi = <A>(
  run: (context: {
    readonly api: BrowserUseIabApi;
    readonly grantDownload: ReturnType<typeof vi.fn>;
    readonly service: FakeBrowserService;
  }) => Promise<A>,
  policyStore?: BrowserUsePolicyReader,
) => makeApi(policyStore).pipe(Effect.flatMap((context) => Effect.promise(() => run(context))));

const listTabs = async (api: BrowserUseIabApi) =>
  (await api.dispatch("getTabs", { session_id: "thread-1" })) as BrowserUseIabTabInfo[];

const denying = (...origins: string[]): BrowserUsePolicyReader => ({
  snapshot: () => ({
    approvalMode: "alwaysAsk",
    historyApprovalMode: "alwaysAsk",
    downloadApprovalMode: "alwaysAsk",
    uploadApprovalMode: "alwaysAsk",
    fullCdpAccessEnabled: true,
    allowedOrigins: [],
    deniedOrigins: origins,
    allowedDownloadOrigins: [],
    deniedDownloadOrigins: [],
    allowedUploadOrigins: [],
    deniedUploadOrigins: [],
    allowedFullCdpOrigins: [],
    deniedFullCdpOrigins: [],
  }),
  isExplicitlyDenied: (_resource, urlOrOrigin) => origins.includes(new URL(urlOrOrigin).origin),
});

/** The Agent opens a page and attaches to it, as its client does before the first command. */
const openPage = async (api: BrowserUseIabApi): Promise<BrowserUseIabTabInfo> => {
  const params = { session_id: "thread-1", turn_id: "turn-1" };
  const tab = (await api.dispatch("createTab", params)) as BrowserUseIabTabInfo;
  await api.dispatch("attach", { ...params, tabId: tab.id });
  return tab;
};

/** Everything the browser client hears from its pages from now on. */
const listenToPages = (api: BrowserUseIabApi): BrowserUseClientNotification[] => {
  const heard: BrowserUseClientNotification[] = [];
  api.addClientListener((notification) => heard.push(notification));
  return heard;
};

describe("BrowserUseIabApi", () => {
  it.effect("reads live connection facts only through the owning Browser session", () =>
    Effect.gen(function* () {
      let name = "Dia";
      const { api } = yield* makeApi(undefined, async () => ({
        defaultBrowser: {
          name,
          family: name.toLowerCase(),
          supported: true,
          running: null,
          connection: "disconnected",
        },
        connectedBrowsers: [],
        supportedBrowsers: [],
        extensionControl: "extension-disconnected",
      }));
      const params = { type: BROWSER_CONNECTIONS_COMMAND, session_id: "thread-1" };
      yield* Effect.promise(async () => {
        expect(await api.dispatch("executeUnhandledCommand", params)).toMatchObject({
          defaultBrowser: { name: "Dia" },
        });
        name = "Arc";
        expect(await api.dispatch("executeUnhandledCommand", params)).toMatchObject({
          defaultBrowser: { name: "Arc" },
        });
        await expect(
          api.dispatch("executeUnhandledCommand", {
            ...params,
            session_id: "another-chat",
          }),
        ).rejects.toThrow();
      });
    }),
  );

  it.effect("focuses the exact controlled tab and makes its embedded page visible", () =>
    withApi(async ({ api, service }) => {
      const tab = (await api.dispatch("createTab", {
        session_id: "thread-1",
        turn_id: "turn-1",
      })) as { id: number };
      const browserTabId = service.activeTabs.at(-1);
      expect(browserTabId).toEqual(expect.any(String));

      expect(api.focusControlledTab(tab.id)).toBe(true);
      expect(service.activeTabs.at(-1)).toBe(browserTabId);
      expect(service.visibilityChanges).toEqual([{ browserTabId, visible: true }]);
      expect(() => api.focusControlledTab(tab.id + 1)).toThrow("Unknown tab");
    }),
  );

  it.effect("filters backend discovery by exact Codex session", () =>
    withApi(async ({ api }) => {
      expect(api.getInfo({ session_id: "thread-1" })).toMatchObject({
        type: "iab",
        metadata: { codexSessionId: "thread-1" },
      });
      expect(() => api.getInfo({ session_id: "other" })).toThrow("does not own");
    }),
  );

  it.effect("shows an Agent the pages open beside its chat without taking any of them", () =>
    withApi(async ({ api, service }) => {
      service.open("browser:guide", "https://docs.example/guide");
      service.open("browser:inbox", "https://mail.example/inbox");
      service.open("browser:other-chat", "https://other.example/", {
        browserConversationId: "conversation-2",
      });
      service.front = "browser:inbox";
      service.contents.url = "https://mail.example/inbox";

      const tabs = await listTabs(api);
      expect(tabs).toEqual([
        {
          active: false,
          id: expect.any(Number),
          providerTabId: "browser:guide",
          sessionControlled: false,
          title: "Title of browser:guide",
          url: "https://docs.example/guide",
        },
        {
          active: true,
          id: expect.any(Number),
          providerTabId: "browser:inbox",
          sessionControlled: false,
          title: "Title of browser:inbox",
          url: "https://mail.example/inbox",
        },
      ]);
      const inbox = tabs[1]!;
      await expect(
        api.dispatch("getCommittedTabUrl", { session_id: "thread-1", tabId: inbox.id }),
      ).resolves.toBe("https://mail.example/inbox");
      const reading = {
        tabId: inbox.id,
        text: "What the page says",
        title: "Example",
        truncated: false,
        url: "https://mail.example/inbox",
      };
      await expect(api.dispatch("getTabContext", { session_id: "thread-1" })).resolves.toEqual(
        reading,
      );
      await expect(
        api.dispatch("getTabContext", { session_id: "thread-1", tabId: inbox.id }),
      ).resolves.toEqual(reading);

      expect(api.hasActiveControl()).toBe(false);
      expect(service.tabs.size).toBe(0);
      expect(service.contents.debugger.isAttached()).toBe(false);
    }),
  );

  it.effect("names a tab by the same number in every session, whatever else is open", () =>
    Effect.gen(function* () {
      const read = (...browserTabIds: string[]) =>
        withApi(async ({ api, service }) => {
          for (const browserTabId of browserTabIds)
            service.open(browserTabId, "https://example.com/");
          return new Map((await listTabs(api)).map((tab) => [tab.providerTabId, tab.id]));
        });
      const first = yield* read("browser:a", "browser:b");
      const second = yield* read("browser:c", "browser:b", "browser:a");

      expect(second.get("browser:a")).toBe(first.get("browser:a"));
      expect(second.get("browser:b")).toBe(first.get("browser:b"));
      expect(new Set(second.values()).size).toBe(3);
    }),
  );

  it.effect("works in a page its person opened and gives it back when the Turn ends", () =>
    withApi(async ({ api, service }) => {
      service.open("browser:guide", "https://docs.example/guide");
      const [page] = await listTabs(api);
      if (!page) throw new Error("Expected the open page");
      for (const turn_id of ["turn-1", "turn-2"]) {
        await api.dispatch("attach", { session_id: "thread-1", turn_id, tabId: page.id });
        expect(await listTabs(api)).toEqual([
          expect.objectContaining({ active: true, id: page.id, sessionControlled: true }),
        ]);

        await api.turnEnded();
        expect(api.hasActiveControl()).toBe(false);
        expect(await listTabs(api)).toEqual([
          expect.objectContaining({ active: false, id: page.id, sessionControlled: false }),
        ]);
      }
      expect(service.closed).toEqual([]);
      expect(service.released).toHaveLength(2);
    }),
  );

  it.effect("works in what opens from its pages, which belongs to whoever has the first one", () =>
    withApi(async ({ api, service }) => {
      const turn = { session_id: "thread-1", turn_id: "turn-1" };
      service.open("browser:guide", "https://docs.example/guide");
      const [guide] = await listTabs(api);
      expect(service.openFrom("browser:guide", "https://docs.example/next")).toBe(false);

      const own = await openPage(api);
      expect(service.openFrom(own.providerTabId!, "https://shop.example/cart")).toBe(true);
      const cart = service.newTabs[0]!;
      expect(cart).toMatchObject({ browserTabId: own.providerTabId, background: false });
      expect(await listTabs(api)).toMatchObject([
        { id: guide?.id, sessionControlled: false },
        { id: own.id, active: false },
        { active: true, providerTabId: cart.openedTabId, url: "https://shop.example/cart" },
      ]);

      await api.dispatch("attach", { ...turn, tabId: guide?.id });
      const next = "https://docs.example/next";
      expect(service.openFrom("browser:guide", next, true)).toBe(true);
      const opened = service.newTabs[1]!;
      expect(opened).toMatchObject({ browserTabId: "browser:guide", background: true });
      expect((await listTabs(api)).filter(({ active }) => active)).toMatchObject([
        { id: guide?.id },
      ]);

      await api.turnEnded();
      expect(service.closed.map((tab) => tab.browserTabId)).toEqual([
        own.providerTabId,
        cart.openedTabId,
      ]);
      expect(await listTabs(api)).toMatchObject([
        { id: guide?.id, sessionControlled: false },
        { providerTabId: opened.openedTabId, sessionControlled: false, url: next },
      ]);
      expect(service.openFrom("browser:guide", next)).toBe(false);
    }),
  );

  it.effect("opens nothing its person's policy denies it, and tells its client so", () =>
    withApi(async ({ api, service }) => {
      const heard = listenToPages(api);
      const page = await openPage(api);
      const url = "https://denied.example/account";
      expect(service.openFrom(page.providerTabId!, url)).toBe(true);
      expect(service.newTabs).toEqual([]);
      expect(await listTabs(api)).toHaveLength(1);
      expect(heard).toEqual([
        {
          method: "onCDPEvent",
          params: {
            method: "Page.navigationBlocked",
            params: {
              errorText: expect.stringContaining("denied by Browser policy"),
              resourceType: "mainFrame",
              url,
            },
            source: { tabId: page.id },
          },
        },
      ]);
    }, denying("https://denied.example")),
  );

  it.effect("gives its person's pages back at once, however long its own take to close", () =>
    withApi(async ({ api, service }) => {
      service.open("browser:guide", "https://docs.example/guide");
      const [guide] = await listTabs(api);
      await openPage(api);
      await api.dispatch("attach", { session_id: "thread-1", tabId: guide?.id });
      let close = () => undefined as void;
      service.closing = new Promise((resolve) => {
        close = resolve;
      });
      const ended = api.turnEnded();
      expect(api.hasActiveControl()).toBe(false);
      expect(service.released).toMatchObject([{ browserTabId: "browser:guide" }]);
      close();
      await ended;
      expect(await listTabs(api)).toMatchObject([{ id: guide?.id, sessionControlled: false }]);
    }),
  );

  it.effect("gives a page back the clipboard that its client took the place of", () =>
    withApi(async ({ api, service }) => {
      // The debugger puts the client's into every new document until it is let go of.
      const returned: { readonly frame: string; readonly debuggerReleases: number }[] = [];
      for (const frame of ["page", "frame"]) {
        const cleanup = () => {
          returned.push({ frame, debuggerReleases: service.debuggerReleases });
        };
        const globals = createContext({ __browserUseClipboardBridge: { cleanup } });
        service.contents.mainFrame.framesInSubtree.push({
          executeJavaScript: async (code) => runInContext(code, globals),
        });
      }
      const untouched = createContext({});
      service.contents.mainFrame.framesInSubtree.push(
        { executeJavaScript: async (code) => runInContext(code, untouched) },
        {
          executeJavaScript: () => {
            throw new Error("Render frame was disposed");
          },
        },
      );
      service.open("browser:guide", "https://docs.example/guide");
      const [guide] = await listTabs(api);
      await api.dispatch("attach", { session_id: "thread-1", tabId: guide?.id });
      expect(returned).toEqual([]);
      await api.turnEnded();
      expect(returned).toEqual([
        { frame: "page", debuggerReleases: 1 },
        { frame: "frame", debuggerReleases: 1 },
      ]);
    }),
  );

  it.effect("tells its client when a page's debugger session ends, and has it attach again", () =>
    withApi(async ({ api, service }) => {
      const heard = listenToPages(api);
      service.open("browser:guide", "https://docs.example/guide");
      const [page] = await listTabs(api);
      if (!page) throw new Error("Expected the open page");
      const attach = (turn_id: string) =>
        api.dispatch("attach", { session_id: "thread-1", turn_id, tabId: page.id });
      const evaluate = (turn_id: string) =>
        api.dispatch("executeCdp", {
          session_id: "thread-1",
          turn_id,
          target: { tabId: page.id },
          method: "Runtime.evaluate",
          commandParams: { expression: "document.title" },
        });
      const ended = { method: "onCDPDetach", params: { tabId: page.id } };
      await attach("turn-1");
      await expect(evaluate("turn-1")).resolves.toEqual({ ok: true });
      expect(heard).toEqual([]);

      await api.turnEnded();
      expect(heard).toEqual([ended]);
      // What the client keeps from the Turn before, such as a tab it holds, still works after that.
      await expect(evaluate("turn-2")).rejects.toThrow("Debugger is not attached");
      await attach("turn-2");
      await expect(evaluate("turn-2")).resolves.toEqual({ ok: true });

      // The page lives on in new contents, where nothing is left of what the client had set up.
      const renewed = new FakeWebContents();
      vi.spyOn(service, "getWebContents").mockReturnValue(renewed as never);
      await expect(evaluate("turn-2")).rejects.toThrow("Debugger is not attached");
      expect(renewed.debugger.commands).toEqual([]);
      await attach("turn-2");
      await expect(evaluate("turn-2")).resolves.toEqual({ ok: true });
      // The client gives up on an attachment that ends while it is under way.
      expect(heard).toEqual([ended]);
    }),
  );

  it.effect("neither reads nor takes a page Agents may not open", () =>
    withApi(async ({ api, service }) => {
      service.open("browser:page", "https://example.com/");
      const [page] = await listTabs(api);
      const params = { session_id: "thread-1", tabId: page?.id };
      for (const [url, reason] of [
        ["https://denied.example/account", "denied by Browser policy"],
        ["file:///Users/someone/notes.html", "Read the file itself instead"],
        ["devtools://devtools/bundled/inspector.html", "does not show a web page"],
      ] as const) {
        service.contents.url = url;
        await expect(api.dispatch("getTabContext", params)).rejects.toThrow(reason);
        await expect(api.dispatch("attach", params)).rejects.toThrow(reason);
      }
      expect(service.contents.mainFrame.executeJavaScript).not.toHaveBeenCalled();
      expect(service.tabs.size).toBe(0);

      // The page moved on to a denied site while it was being read.
      service.contents.url = "https://example.com/";
      service.contents.mainFrame.executeJavaScript.mockResolvedValueOnce({
        text: "Balance",
        title: "Account",
        truncated: false,
        url: "https://denied.example/account",
      });
      await expect(api.dispatch("getTabContext", params)).rejects.toThrow(
        "denied by Browser policy",
      );
    }, denying("https://denied.example")),
  );

  it.effect("says what a tab shows when it has no page to read", () =>
    withApi(async ({ api, service }) => {
      const read = async (tab: Partial<BrowserSidebarTabSnapshot> & { url: string }) => {
        service.open("browser:page", tab.url, tab);
        service.contents.url = tab.url;
        const [page] = await listTabs(api);
        return api.dispatch("getTabContext", { session_id: "thread-1", tabId: page?.id });
      };
      await expect(
        read({
          url: "https://down.example/",
          errorMessage: "ERR_CONNECTION_REFUSED",
          failure: { kind: "refused", failedUrl: "https://down.example/", code: -102 },
        }),
      ).resolves.toMatchObject({
        text: "This page could not be loaded: ERR_CONNECTION_REFUSED",
        url: "https://down.example/",
      });
      await expect(
        read({
          url: "https://asks.example/",
          pageDialog: {
            id: "dialog-1",
            kind: "confirm",
            origin: "https://asks.example",
            message: "Leave?",
            canSuppress: false,
          },
        }),
      ).rejects.toThrow("waiting for an answer to its dialog");

      vi.spyOn(service, "getWebContents").mockReturnValue(null as never);
      await expect(read({ url: "about:blank" })).resolves.toMatchObject({
        text: "",
        title: "New tab",
        url: "about:blank",
      });
      await expect(read({ url: "https://asleep.example/" })).rejects.toThrow("not loaded");
    }),
  );

  it.effect("forgets a page its person closes while the Agent works in it", () =>
    withApi(async ({ api, service }) => {
      const params = { session_id: "thread-1", turn_id: "turn-1" };
      const tab = (await api.dispatch("createTab", params)) as BrowserUseIabTabInfo;
      await api.dispatch("attach", { ...params, tabId: tab.id });

      service.close({
        browserConversationId: "conversation-1",
        browserViewScopeId: "scope-1",
        browserTabId: tab.providerTabId,
      });

      expect(api.hasActiveControl()).toBe(false);
      expect(await listTabs(api)).toEqual([]);
      await expect(api.dispatch("attach", { ...params, tabId: tab.id })).rejects.toThrow(
        "Unknown tab",
      );
      await expect(api.dispatch("detach", { ...params, tabId: tab.id })).resolves.toBeUndefined();
      await api.turnEnded();
      expect(service.released).toEqual([]);
      expect(service.debuggerReleases).toBe(0);
    }),
  );

  it.effect("publishes the exact Codex owner on every runtime tab", () =>
    withApi(async ({ api, service }) => {
      await api.dispatch("createTab", {
        session_id: "thread-1",
        turn_id: "turn-1",
      });

      expect([...service.tabs.values()]).toEqual([
        expect.objectContaining({ codexSessionId: "thread-1" }),
      ]);
    }),
  );

  it.effect("does not expose attached WebContents until page restoration is ready", () =>
    withApi(async ({ api, service }) => {
      service.automaticallyReady = false;
      let settled = false;
      const creating = api
        .dispatch("createTab", {
          session_id: "thread-1",
          turn_id: "turn-1",
        })
        .then((result) => {
          settled = true;
          return result;
        });

      await Promise.resolve();
      await Promise.resolve();
      expect(settled).toBe(false);
      const snapshot = [...service.snapshots.values()][0];
      if (!snapshot) throw new Error("Expected Browser Use snapshot");
      service.snapshots.set(
        `${snapshot.browserConversationId}:${snapshot.browserViewScopeId}:${snapshot.browserTabId}`,
        { ...snapshot, lifecycleState: "live-detached" },
      );
      service.emit("webviewAttached", snapshot);

      await expect(creating).resolves.toMatchObject({ providerTabId: snapshot.browserTabId });
    }),
  );

  it.effect("a command waiting for its page gives up once control ends", () =>
    withApi(async ({ api, service }) => {
      const tab = (await api.dispatch("createTab", {
        session_id: "thread-1",
        turn_id: "turn-1",
      })) as { id: number };
      const [[key, snapshot] = []] = [...service.snapshots];
      if (!key || !snapshot) throw new Error("Expected Browser Use snapshot");
      service.snapshots.set(key, { ...snapshot, lifecycleState: "restoring" });
      const attaching = api.dispatch("attach", { session_id: "thread-1", tabId: tab.id });

      api.releaseSessionControl();
      service.snapshots.set(key, snapshot);
      service.emit("webviewAttached", snapshot);

      await expect(attaching).rejects.toThrow("no longer controls");
      expect(service.contents.debugger.isAttached()).toBe(false);
      expect(api.hasActiveControl()).toBe(false);
    }),
  );

  it.effect("checks session ownership before reporting cached-expression state", () =>
    withApi(async ({ api }) => {
      await expect(
        api.dispatch("executeCdpWithCachedExpression", {
          expressionCacheKey: "missing-expression",
          method: "Runtime.evaluate",
          session_id: "other",
          target: { tabId: 1 },
        }),
      ).rejects.toThrow("does not own");

      await expect(
        api.dispatch("executeCdpWithCachedExpression", {
          expressionCacheKey: "missing-expression",
          method: "Runtime.evaluate",
          session_id: "thread-1",
          target: { tabId: 1 },
        }),
      ).resolves.toEqual({ kind: "cache-miss" });
    }),
  );

  it.effect("projects full CDP capability and enforces explicit origin denials", () =>
    withApi(async ({ api, service }) => {
      expect(api.getInfo({ session_id: "thread-1" })).toMatchObject({
        apiSupportOverrides: { "Tab.cdpCall": true },
        capabilities: {
          tab: expect.arrayContaining([expect.objectContaining({ id: "cdp" })]),
        },
      });

      const tab = await openPage(api);
      await expect(
        api.dispatch("executeCdp", {
          session_id: "thread-1",
          turn_id: "turn-1",
          target: { tabId: tab.id },
          method: "Page.navigate",
          commandParams: { url: "https://denied.example/path" },
        }),
      ).rejects.toThrow("denied by Browser policy");
      expect(service.contents.debugger.commands).not.toContainEqual(
        expect.objectContaining({ method: "Page.navigate" }),
      );

      service.contents.getURL = () => "https://denied.example/current";
      await expect(
        api.dispatch("executeCdp", {
          session_id: "thread-1",
          turn_id: "turn-1",
          target: { tabId: tab.id },
          method: "DOM.setFileInputFiles",
          commandParams: { files: ["/tmp/file.txt"] },
        }),
      ).rejects.toThrow("denied by Browser policy");
      await expect(
        api.dispatch("allowDownload", {
          session_id: "thread-1",
          turn_id: "turn-1",
          tabId: tab.id,
          url: "https://denied.example/file.zip",
        }),
      ).rejects.toThrow("denied by Browser policy");
    }, denying("https://denied.example")),
  );

  it.effect("advertises document WebMCP independently of unrestricted CDP access", () =>
    withApi(async ({ api }) => {
      expect(api.getInfo({ session_id: "thread-1" })).toMatchObject({
        apiSupportOverrides: { "Tab.cdpCall": false },
        capabilities: { tab: expect.arrayContaining([expect.objectContaining({ id: "webmcp" })]) },
      });
      await expect(api.dispatch("getInfo", { session_id: "other-thread" })).rejects.toThrow();
    }),
  );

  it.effect("resolves screenshot target information within the current controlled tab", () =>
    withApi(async ({ api }) => {
      const tab = (await api.dispatch("createTab", {
        session_id: "thread-1",
        turn_id: "turn-1",
      })) as { id: number };
      const call = (targetId?: string) =>
        api.dispatch("executeCdp", {
          session_id: "thread-1",
          target: { tabId: tab.id },
          method: "Target.getTargetInfo",
          commandParams: targetId ? { targetId } : {},
        });
      expect(await call()).toMatchObject({
        targetInfo: { targetId: `browser-use-iab-tab:${tab.id}`, type: "page", tabId: tab.id },
      });
      expect(await call("frame-target-1")).toMatchObject({
        targetInfo: { targetId: "frame-target-1", type: "iframe", tabId: tab.id },
      });
      const other = (await api.dispatch("createTab", {
        session_id: "thread-1",
        turn_id: "turn-1",
      })) as { id: number };
      await expect(call(`browser-use-iab-tab:${other.id}`)).rejects.toThrow(
        "not part of the current",
      );
      await expect(call("foreign-target")).rejects.toThrow("not part of the current");
    }),
  );

  describe("pictures of a page", () => {
    /** The view of the fake page, 900 × 1200 CSS pixels at two pixels of the screen each. */
    const view = { x: 0, y: 200, width: 900, height: 1_200 };
    const ask = async (api: BrowserUseIabApi, method: string, commandParams = {}) => {
      const [tab] = await listTabs(api);
      return (await api.dispatch("executeCdp", {
        session_id: "thread-1",
        target: { tabId: tab!.id },
        method,
        commandParams,
      })) as { data: string };
    };
    const read = ({ data }: { data: unknown }) =>
      JSON.parse(Buffer.from(String(data), "base64").toString().trim()) as unknown;

    it.effect("answers the client's screenshots without asking Chromium for them", () =>
      withApi(async ({ api, service }) => {
        await openPage(api);
        const jpeg = { format: "jpeg", quality: 80 };
        const screenshot = async (commandParams: Record<string, unknown>) =>
          read(await ask(api, "Page.captureScreenshot", { ...jpeg, ...commandParams }));
        // The page may have scrolled since the client read where it is. Its scrollbar stays out.
        expect(await screenshot({ clip: { ...view, y: 0, scale: 0.5 } })).toEqual({
          width: 900,
          height: 1_200,
          quality: 80,
        });
        const area = { x: 30, y: 4_000, width: 400, height: 300 };
        await screenshot({ captureBeyondViewport: true, clip: { ...area, scale: 0.5 } });
        await screenshot({ clip: { ...area, scale: 0.5 } });
        await screenshot({ optimizeForSpeed: true });
        await screenshot({ captureBeyondViewport: true });
        expect(service.pictures).toMatchObject([
          { area: null, scale: 0.5 },
          { area, scale: 0.5 },
          { area, scale: 0.5 },
          { area: null, scale: 1, asDrawn: true },
          { area: { x: 0, y: 0, width: 900, height: 6_000 }, scale: 1 },
        ]);
        expect(service.contents.debugger.commands.map(({ method }) => method)).not.toContain(
          "Page.captureScreenshot",
        );
      }),
    );

    it.effect("takes a page that its phone shows smaller in the page's own size", () =>
      withApi(async ({ api, service }) => {
        await openPage(api);
        service.contents.debugger.magnification = 0.5;
        const jpeg = { format: "jpeg" };
        await ask(api, "Page.captureScreenshot", jpeg);
        await ask(api, "Page.captureScreenshot", { ...jpeg, clip: { ...view, scale: 0.5 } });
        await ask(api, "Page.startScreencast", { ...jpeg, maxWidth: 900, maxHeight: 1_200 });
        expect(service.pictures).toMatchObject([
          { area: view, scale: 1 },
          { area: view, scale: 0.5 },
          { area: view, scale: 0.5 },
        ]);
      }),
    );

    it.effect("opens the client's screencasts, and has Chromium go on when it wants more", () =>
      withApi(async ({ api, service }) => {
        const tab = await openPage(api);
        const heard = listenToPages(api);
        const params = { everyNthFrame: 1, format: "jpeg", quality: 80 };
        const start = () =>
          ask(api, "Page.startScreencast", { ...params, maxWidth: 900, maxHeight: 1_200 });
        const { commands } = service.contents.debugger;
        const screencasts = () => commands.filter(({ method }) => /screencast/iu.test(method));
        // Most screencasts are over once the client has a picture, which it takes note of last.
        await start();
        await ask(api, "Page.stopScreencast");
        expect(screencasts()).toEqual([]);
        await start();
        const frames = heard.map(({ params }) => params as BrowserUseCdpEvent);
        // The client takes no notice of a frame from a screencast it knows.
        expect(frames.map((frame) => frame.params?.sessionId)).toEqual([-1, -2]);
        expect(frames[0]).toMatchObject({
          method: "Page.screencastFrame",
          source: { tabId: tab.id },
          params: { metadata: { deviceWidth: 915, deviceHeight: 1_200, scrollOffsetY: 200 } },
        });
        expect(read({ data: frames[0]?.params?.data })).toMatchObject({
          width: 915,
          height: 1_200,
        });
        await ask(api, "Page.screencastFrameAck", { sessionId: -2 });
        await ask(api, "Page.stopScreencast");
        expect(screencasts()).toMatchObject([
          {
            method: "Page.startScreencast",
            params: { ...params, maxWidth: 915, maxHeight: 1_200 },
          },
          { method: "Page.stopScreencast" },
        ]);
      }),
    );

    it.effect("sends a picture too large for its answer with less detail, or says so", () =>
      withApi(async ({ api, service }) => {
        await openPage(api);
        const mebibytes = (count: number) => count * 1024 * 1024;
        service.pictureBytes = (quality) => mebibytes(quality / 10);
        const picture = await ask(api, "Page.captureScreenshot", { format: "jpeg", quality: 90 });
        expect(read(picture)).toMatchObject({ quality: 40 });
        service.pictureBytes = () => mebibytes(7);
        await expect(ask(api, "Page.captureScreenshot", { format: "jpeg" })).rejects.toThrow(
          "Take a smaller part of the page.",
        );
        await expect(ask(api, "Page.captureScreenshot")).rejects.toThrow('or a "jpeg"');
      }),
    );

    it.effect("gives up on a page that does not answer", () =>
      withApi(async ({ api, service }) => {
        await openPage(api);
        service.contents.debugger.delays.set("Page.getLayoutMetrics", 60_000);
        vi.useFakeTimers();
        try {
          const answer = expect(
            ask(api, "Page.captureScreenshot", { clip: { ...view, scale: 0.5 } }),
          ).rejects.toThrow("did not draw itself in time");
          await vi.advanceTimersByTimeAsync(5_000);
          await answer;
        } finally {
          vi.useRealTimers();
        }
      }),
    );
  });

  it.effect("maps top-level and frame CDP targets", () =>
    withApi(async ({ api, service }) => {
      const tab = (await api.dispatch("createTab", {
        session_id: "thread-1",
        turn_id: "turn-1",
      })) as { id: number };
      await api.dispatch("attachTarget", {
        session_id: "thread-1",
        turn_id: "turn-1",
        tabId: tab.id,
        targetId: "frame-target-1",
      });
      await api.dispatch("executeCdp", {
        session_id: "thread-1",
        turn_id: "turn-1",
        target: { tabId: tab.id, targetId: "frame-target-1" },
        method: "Runtime.evaluate",
        commandParams: { expression: "1 + 1" },
      });
      expect(service.contents.debugger.commands.at(-1)).toMatchObject({
        method: "Runtime.evaluate",
        sessionId: "frame-session-1",
      });

      const targets = (await api.dispatch("executeCdp", {
        session_id: "thread-1",
        target: { tabId: tab.id },
        method: "Target.getTargets",
      })) as { targetInfos: Array<{ targetId: string }> };
      expect(targets.targetInfos.map((target) => target.targetId)).toEqual([
        `browser-use-iab-tab:${tab.id}`,
        "frame-target-1",
      ]);
    }),
  );

  it.effect(
    "delegates Browser visibility to host presentation without releasing active control",
    () =>
      withApi(async ({ api, service }) => {
        await api.dispatch("createTab", {
          session_id: "thread-1",
          turn_id: "turn-1",
        });

        expect(
          await api.dispatch("executeUnhandledCommand", {
            session_id: "thread-1",
            type: "browser_visibility_get",
          }),
        ).toEqual({ visible: false });

        await api.dispatch("executeUnhandledCommand", {
          session_id: "thread-1",
          type: "browser_visibility_set",
          visible: true,
        });
        const browserTabId = service.visibilityChanges.at(-1)?.browserTabId;
        expect(browserTabId).toMatch(/^browser-use:/u);
        expect(service.visibilityChanges.at(-1)).toEqual({
          browserTabId,
          visible: true,
        });
        expect(
          await api.dispatch("executeUnhandledCommand", {
            session_id: "thread-1",
            type: "browser_visibility_get",
          }),
        ).toEqual({ visible: true });

        await api.dispatch("executeUnhandledCommand", {
          session_id: "thread-1",
          type: "browser_visibility_set",
          visible: false,
        });
        expect(service.visibilityChanges.at(-1)).toEqual({
          browserTabId,
          visible: false,
        });
        expect(service.activeTabs.at(-1)).not.toBe(null);
      }),
  );

  it.effect("gives every page the size its Agent asked for, until that ends", () =>
    withApi(async ({ api, service }) => {
      const turn = { session_id: "thread-1", turn_id: "turn-1" };
      const ask = (type: string, size = {}) =>
        api.dispatch("executeUnhandledCommand", { session_id: "thread-1", type, ...size });
      const openTab = async () => {
        const tab = (await api.dispatch("createTab", turn)) as BrowserUseIabTabInfo;
        return tab.providerTabId;
      };
      const sizes = () =>
        [...service.tabs.values()].map((tab) => [tab.browserTabId, tab.viewportSize]);

      await ask("browser_viewport_set", { width: 100, height: 5_000 });
      const first = await openTab();
      const second = await openTab();
      const clamped = { width: 240, height: 4_096 };
      expect(sizes()).toEqual([
        [first, clamped],
        [second, clamped],
      ]);

      const next = { width: 1_024, height: 700 };
      await ask("browser_viewport_set", next);
      expect(sizes()).toEqual([
        [first, next],
        [second, next],
      ]);

      await ask("browser_viewport_reset");
      expect(sizes()).toEqual([
        [first, null],
        [second, null],
      ]);

      await ask("browser_viewport_set", next);
      await api.turnEnded();
      const later = await openTab();
      expect(sizes()).toEqual([[later, null]]);
    }),
  );

  it.effect("shows the first page it opens when it asked for that before", () =>
    withApi(async ({ api, service }) => {
      await api.dispatch("executeUnhandledCommand", {
        session_id: "thread-1",
        type: "browser_visibility_set",
        visible: true,
      });
      expect(service.visibilityChanges).toEqual([]);

      await api.dispatch("createTab", {
        session_id: "thread-1",
        turn_id: "turn-1",
      });

      const browserTabId = service.visibilityChanges.at(-1)?.browserTabId;
      expect(browserTabId).toMatch(/^browser-use:/u);
      expect(service.visibilityChanges).toEqual([
        {
          browserTabId,
          visible: true,
        },
      ]);
    }),
  );

  it.effect("keeps its own pages only as long as it marked them for", () =>
    withApi(async ({ api, service }) => {
      const open = async (turn_id: string, status?: "deliverable" | "handoff") => {
        const { id, providerTabId } = (await api.dispatch("createTab", {
          session_id: "thread-1",
          turn_id,
        })) as BrowserUseIabTabInfo;
        if (status)
          await api.dispatch("markTab", { session_id: "thread-1", turn_id, tabId: id, status });
        return { id, providerTabId };
      };
      const work = (turn_id: string, tabId: number) =>
        api.dispatch("attach", { session_id: "thread-1", turn_id, tabId });
      const endTurn = async () => {
        await api.turnEnded();
        expect(api.hasActiveControl()).toBe(false);
        return (await listTabs(api)).map((tab) => tab.providerTabId);
      };

      await open("turn-1");
      const delivered = await open("turn-1", "deliverable");
      const handedOff = await open("turn-1", "handoff");
      const kept = [delivered.providerTabId, handedOff.providerTabId];
      expect(await endTurn()).toEqual(kept);

      // A Turn that works elsewhere leaves the handed-off page for a later one.
      await open("turn-2");
      expect(await endTurn()).toEqual(kept);

      await work("turn-3", delivered.id);
      await work("turn-3", handedOff.id);
      expect(await endTurn()).toEqual([delivered.providerTabId]);
      expect(service.closed).toHaveLength(3);
    }),
  );

  it.effect("uses the host CDP deadline instead of caller timing hints", () =>
    withApi(async ({ api, service }) => {
      const tab = await openPage(api);
      service.contents.debugger.delays.set("Runtime.evaluate", 10);

      await expect(
        api.dispatch("executeCdp", {
          session_id: "thread-1",
          turn_id: "turn-1",
          target: { tabId: tab.id },
          method: "Runtime.evaluate",
          commandParams: { expression: "document.title" },
          preserveDebuggerOnTimeout: true,
          timeoutMs: 1,
        }),
      ).resolves.toEqual({ ok: true });
    }),
  );

  it.effect("releases Browser Use control without detaching the page emulation baseline", () =>
    withApi(async ({ api, service }) => {
      const tab = (await api.dispatch("createTab", {
        session_id: "thread-1",
        turn_id: "turn-1",
      })) as { id: number };
      await api.dispatch("attach", {
        session_id: "thread-1",
        turn_id: "turn-1",
        tabId: tab.id,
      });

      await api.dispatch("detach", {
        session_id: "thread-1",
        turn_id: "turn-1",
        tabId: tab.id,
      });

      expect(service.debuggerReleases).toBe(1);
      expect(service.contents.debugger.isAttached()).toBe(true);
    }),
  );

  it.effect("does an Agent's input in the frame it belongs to, never as a person's", () =>
    withApi(async ({ api, service }) => {
      const tab = await openPage(api);
      const port = service.contents.debugger;
      const { commands, answers } = port;
      answers.set("Page.getFrameTree", () => ({ frameTree: { frame: { id: "page" } } }));
      answers.set("Page.createIsolatedWorld", (_params, sessionId) => ({
        executionContextId: sessionId ? 2 : 1,
      }));
      // The focus is in a frame of another site.
      const goesOn = { result: { type: "object", objectId: "goes-on" } };
      answers.set("Runtime.callFunctionOn", (_params, sessionId) =>
        sessionId ? { result: { type: "undefined" } } : goesOn,
      );
      answers.set("Runtime.getProperties", () => ({
        result: [
          { name: "frame", value: { type: "object", objectId: "frame-element" } },
          { name: "x", value: { type: "number", value: 0 } },
          { name: "y", value: { type: "number", value: 0 } },
        ],
      }));
      answers.set("DOM.describeNode", () => ({
        node: { backendNodeId: 1, frameId: "frame-target-1" },
      }));

      const type = (method: string, commandParams: Record<string, unknown>, targetId?: string) =>
        api.dispatch("executeCdp", {
          session_id: "thread-1",
          turn_id: "turn-1",
          target: { tabId: tab.id, ...(targetId ? { targetId } : {}) },
          method,
          commandParams,
        });
      await type("Input.insertText", { text: "hello" });
      await type("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", text: "\r" });

      const done = commands.filter(({ method }) => method === "Runtime.callFunctionOn");
      expect(done.map(({ params, sessionId }) => [params?.executionContextId, sessionId])).toEqual([
        [1, undefined],
        [2, "frame-session-1"],
        [1, undefined],
        [2, "frame-session-1"],
      ]);
      expect(commands.filter(({ method }) => method.startsWith("Input."))).toEqual([]);
      await expect(type("Input.dispatchTouchEvent", {})).rejects.toThrow("is not available");
      // The page may do what a page may only do after a press, for the key and not for the text.
      expect(service.presses).toEqual([tab.providerTabId]);

      // The key closes the frame it goes to, and Chromium answers nothing more from there.
      answers.set("Runtime.callFunctionOn", async (_params, sessionId) => {
        if (!sessionId) return goesOn;
        await Promise.resolve();
        port.emit("message", {}, "Target.detachedFromTarget", { sessionId }, "");
        return await new Promise(() => undefined);
      });
      await type("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", text: "\r" });
      await expect(type("Runtime.callFunctionOn", {}, "frame-target-1")).rejects.toThrow(
        "No in-app browser debugger session is attached",
      );
    }),
  );

  it.effect("says where a frame of another site is in whole pixels", () =>
    withApi(async ({ api, service }) => {
      const tab = await openPage(api);
      const { answers } = service.contents.debugger;
      const target = { tabId: tab.id };
      const turn = { session_id: "thread-1", turn_id: "turn-1" };
      await api.dispatch("attachTarget", { ...turn, ...target, targetId: "frame-target-1" });
      const boxOf = (left: number, top: number, width: number, height: number) => {
        const [right, bottom] = [left + width, top + height];
        return [left, top, right, top, right, bottom, left, bottom];
      };
      const read = async (content: number[], node: Record<string, unknown>) => {
        answers.set("DOM.getBoxModel", () => ({ model: { content, border: [], width: 300 } }));
        answers.set("DOM.describeNode", () => ({ node }));
        answers.set("Runtime.evaluate", (_params, sessionId) => ({
          result: { value: sessionId ? { width: 300, height: 150 } : { width: 900, height: 700 } },
        }));
        return await api.dispatch("executeCdp", {
          ...turn,
          target,
          method: "DOM.getBoxModel",
          commandParams: { backendNodeId: 7 },
        });
      };
      const box = (content: number[]) => ({ model: { content, border: [], width: 300 } });
      const frame = { frameId: "frame-target-1" };

      const between = boxOf(12.5, 40.2, 300.4, 150.4);
      expect(await read(between, frame)).toEqual(box(boxOf(13, 40, 300, 150)));
      // An element, a frame of the page's own site and one that is drawn at half its size.
      for (const [content, node] of [
        [between, {}],
        [between, { ...frame, contentDocument: {} }],
        [boxOf(12.5, 40.2, 150, 75), frame],
      ] as const)
        expect(await read(content, node)).toEqual(box(content));
    }),
  );

  it.effect("reloads only the controlled page, never through the debugger", () =>
    withApi(async ({ api, service }) => {
      const tab = await openPage(api);
      const reloads: string[] = [];
      service.contents.reload = () => void reloads.push("reload");
      service.contents.reloadIgnoringCache = () => void reloads.push("ignoring-cache");

      // A frame's debugger session reaches the same outermost page as the tab's own.
      for (const [target, commandParams] of [
        [{ tabId: tab.id }, undefined],
        [{ tabId: tab.id }, { ignoreCache: true }],
        [{ tabId: tab.id, sessionId: "frame-session-1" }, {}],
      ] as const) {
        await expect(
          api.dispatch("executeCdp", {
            session_id: "thread-1",
            turn_id: "turn-1",
            target,
            method: "Page.reload",
            ...(commandParams ? { commandParams } : {}),
          }),
        ).resolves.toEqual({});
      }
      expect(reloads).toEqual(["reload", "ignoring-cache", "reload"]);
      // Sent as a debugger command, it would reload the app window that embeds the page.
      expect(service.contents.debugger.commands).not.toContainEqual(
        expect.objectContaining({ method: "Page.reload" }),
      );
    }),
  );

  it.effect("fails closed for unsafe direct and history CDP navigation", () =>
    withApi(async ({ api, service }) => {
      const tab = await openPage(api);

      for (const url of ["file:///tmp/private", "javascript:alert(1)", "chrome://settings"]) {
        await expect(
          api.dispatch("executeCdp", {
            session_id: "thread-1",
            turn_id: "turn-1",
            target: { tabId: tab.id },
            method: "Page.navigate",
            commandParams: { url },
          }),
        ).rejects.toThrow("not allowed");
      }
      expect(service.contents.debugger.commands).not.toContainEqual(
        expect.objectContaining({ method: "Page.navigate" }),
      );

      for (const url of [
        "https://user:password@example.com/private",
        "about:blank",
        `https://example.com/${"x".repeat(20_000)}`,
      ]) {
        await api.dispatch("executeCdp", {
          session_id: "thread-1",
          target: { tabId: tab.id },
          method: "Page.navigate",
          commandParams: { url },
        });
        expect(service.contents.debugger.commands.at(-1)).toMatchObject({
          method: "Page.navigate",
          params: { url },
        });
      }
      await api.dispatch("executeCdp", {
        session_id: "thread-1",
        turn_id: "turn-1",
        target: { tabId: tab.id },
        method: "Page.navigate",
        commandParams: { url: "https://example.com/safe" },
      });
      expect(service.contents.debugger.commands.at(-1)).toMatchObject({
        method: "Page.navigate",
        params: { url: "https://example.com/safe" },
      });

      await api.dispatch("executeCdp", {
        session_id: "thread-1",
        turn_id: "turn-1",
        target: { tabId: tab.id },
        method: "Page.navigateToHistoryEntry",
        commandParams: { entryId: 1 },
      });
      expect(service.contents.debugger.commands.at(-1)).toMatchObject({
        method: "Page.navigateToHistoryEntry",
        params: { entryId: 1 },
      });

      await expect(
        api.dispatch("executeCdp", {
          session_id: "thread-1",
          turn_id: "turn-1",
          target: { tabId: tab.id },
          method: "Page.navigateToHistoryEntry",
          commandParams: { entryId: 2 },
        }),
      ).rejects.toThrow("not allowed");
    }),
  );

  it.effect(
    "checks the live current page before attaching and forwards blocked navigation events",
    () =>
      withApi(async ({ api, service }) => {
        const tab = (await api.dispatch("createTab", { session_id: "thread-1" })) as { id: number };
        const heard = listenToPages(api);
        service.contents.url = "file:///tmp/private";
        await expect(
          api.dispatch("attach", { session_id: "thread-1", tabId: tab.id }),
        ).rejects.toThrow("not allowed");
        expect(heard.at(-1)).toMatchObject({
          method: "onCDPEvent",
          params: {
            method: "Page.navigationBlocked",
            source: { tabId: tab.id },
            params: {
              url: "file:///tmp/private",
              resourceType: "mainFrame",
              errorText: expect.any(String),
            },
          },
        });
        service.contents.url = "https://example.com";
        api.releaseSessionControl();
        const count = heard.length;
        service.emit("navigationBlocked", {
          browserConversationId: "conversation-1",
          browserViewScopeId: "scope-1",
          browserTabId: "released-tab",
          url: "file:///tmp/private",
          errorText: "blocked",
          resourceType: "subFrame",
        });
        expect(heard).toHaveLength(count);
      }),
  );

  it.effect("forwards one-route download grants and deterministic turn finalization", () =>
    withApi(async ({ api, grantDownload, service }) => {
      const tab = (await api.dispatch("createTab", {
        session_id: "thread-1",
        turn_id: "turn-1",
      })) as { id: number };
      await api.dispatch("allowDownload", {
        session_id: "thread-1",
        turn_id: "turn-1",
        tabId: tab.id,
        url: "https://example.com/report.pdf",
      });
      expect(grantDownload).toHaveBeenCalledWith(
        expect.objectContaining({ browserTabId: expect.stringContaining("browser-use:") }),
        "https://example.com/report.pdf",
        10_000,
      );

      await api.dispatch("markTab", {
        session_id: "thread-1",
        turn_id: "turn-1",
        tabId: tab.id,
        status: "deliverable",
      });
      await api.turnEnded();
      expect(service.released).toHaveLength(1);
      expect(service.closed).toHaveLength(0);
    }),
  );

  it.effect("waits for the renderer cursor arrival acknowledgement", () =>
    withApi(async ({ api, service }) => {
      const tab = (await api.dispatch("createTab", {
        session_id: "thread-1",
        turn_id: "turn-1",
      })) as { id: number };
      service.visible = true;
      let settled = false;
      const moving = api
        .dispatch("moveMouse", {
          session_id: "thread-1",
          turn_id: "turn-1",
          tabId: tab.id,
          waitForArrival: true,
          x: 10,
          y: 20,
        })
        .then(() => {
          settled = true;
        });
      await Promise.resolve();
      expect(settled).toBe(false);
      const cursor = service.cursors[0] as { moveSequence: number };
      api.notifyCursorArrived(cursor.moveSequence);
      await moving;
      expect(settled).toBe(true);
    }),
  );

  it.effect("does not wait for cursor animation while the Browser page is not presented", () =>
    withApi(async ({ api, service }) => {
      const tab = (await api.dispatch("createTab", {
        session_id: "thread-1",
        turn_id: "turn-1",
      })) as { id: number };

      await expect(
        api.dispatch("moveMouse", {
          session_id: "thread-1",
          turn_id: "turn-1",
          tabId: tab.id,
          waitForArrival: true,
          x: 10,
          y: 20,
        }),
      ).resolves.toBeUndefined();
      expect(service.cursors).toHaveLength(1);
    }),
  );

  it.effect("maps debugger event sessions back to target ids", () =>
    withApi(async ({ api, service }) => {
      const heard = listenToPages(api);
      const tab = (await api.dispatch("createTab", {
        session_id: "thread-1",
        turn_id: "turn-1",
      })) as { id: number };
      await api.dispatch("attachTarget", {
        session_id: "thread-1",
        turn_id: "turn-1",
        tabId: tab.id,
        targetId: "frame-target-1",
      });
      service.contents.debugger.emit(
        "message",
        {},
        "Runtime.consoleAPICalled",
        { type: "log" },
        "frame-session-1",
      );
      expect(heard[0]).toMatchObject({
        method: "onCDPEvent",
        params: {
          source: {
            sessionId: "frame-session-1",
            tabId: tab.id,
            targetId: "frame-target-1",
          },
        },
      });

      // It answers an event where that came from, as it does when a frame asks for the clipboard.
      const { source } = heard[0]!.params as { source: Record<string, unknown> };
      await api.dispatch("executeCdp", {
        session_id: "thread-1",
        turn_id: "turn-1",
        target: source,
        method: "Runtime.evaluate",
        commandParams: { expression: "answer" },
      });
      expect(service.contents.debugger.commands.at(-1)).toMatchObject({
        method: "Runtime.evaluate",
        sessionId: "frame-session-1",
      });
    }),
  );

  it.effect("normalizes Electron's empty top-level debugger session id", () =>
    withApi(async ({ api, service }) => {
      const heard = listenToPages(api);
      const tab = (await api.dispatch("createTab", {
        session_id: "thread-1",
        turn_id: "turn-1",
      })) as { id: number };
      await api.dispatch("attach", {
        session_id: "thread-1",
        turn_id: "turn-1",
        tabId: tab.id,
      });

      service.contents.debugger.emit("message", {}, "Page.loadEventFired", { timestamp: 1 }, "");

      expect(heard).toEqual([
        {
          method: "onCDPEvent",
          params: {
            method: "Page.loadEventFired",
            params: { timestamp: 1 },
            source: { tabId: tab.id },
          },
        },
      ]);
    }),
  );

  it.effect("fences callbacks and releases CDP, cursor, and tab ownership with its Scope", () =>
    Effect.gen(function* () {
      const parentScope = yield* Scope.Scope;
      const apiScope = yield* Scope.fork(parentScope);
      const { api, service } = yield* makeApi().pipe(Scope.provide(apiScope));
      const tab = (yield* Effect.promise(() =>
        api.dispatch("createTab", {
          session_id: "thread-1",
          turn_id: "turn-1",
        }),
      )) as { id: number };
      yield* Effect.promise(() =>
        api.dispatch("attach", {
          session_id: "thread-1",
          turn_id: "turn-1",
          tabId: tab.id,
        }),
      );
      const heard = listenToPages(api);
      service.visible = true;
      const cursorArrival = api.dispatch("moveMouse", {
        session_id: "thread-1",
        turn_id: "turn-1",
        tabId: tab.id,
        waitForArrival: true,
        x: 10,
        y: 20,
      });
      yield* Effect.promise(() => Promise.resolve());

      yield* Scope.close(apiScope, Exit.void);
      yield* Effect.promise(() => cursorArrival);

      expect(service.debuggerReleases).toBe(1);
      expect(service.released).toHaveLength(1);
      expect(service.activeTabs.at(-1)).toBe(null);
      service.contents.debugger.emit("message", {}, "Page.loadEventFired", { timestamp: 1 }, "");
      expect(heard).toEqual([{ method: "onCDPDetach", params: { tabId: tab.id } }]);
      yield* Effect.promise(() =>
        expect(api.dispatch("ping", { session_id: "thread-1" })).rejects.toThrow("disposed"),
      );
    }),
  );
});
