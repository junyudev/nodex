import { createHash, randomUUID } from "node:crypto";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import { z } from "zod";
import {
  type BrowserSidebarTabIdentity,
  type BrowserSidebarTabSnapshot,
  type BrowserSidebarCommand,
  type BrowserSidebarCommandResult,
  type BrowserSidebarViewport,
} from "../../shared/browser-sidebar";
import { BROWSER_NEW_TAB_TITLE } from "../../shared/browser-url";
import { isBrowserUseNavigationUrl } from "../../shared/browser-url-policy";
import type { BrowserAutomationHost } from "../browser-application/BrowserApplication";
import type { BrowserWebContentsLike } from "../platform/electron/BrowserElectronPlatform";
import {
  buildBrowserUseInputTranslationScript,
  isSupportedBrowserUseInputMethod,
  type BrowserUseInputTranslationResult,
} from "./browser-use-input-translation";
import {
  readBrowserPage,
  readCommittedPageUrl,
  type BrowserPageReading,
} from "./browser-use-page-reading";
import type { BrowserUsePolicyReader } from "./browser-use-policy-store";

import {
  BROWSER_CONNECTIONS_COMMAND,
  type BrowserConnectionFacts,
} from "./chrome/browser-connection-facts";

const DEFAULT_CDP_COMMAND_TIMEOUT_MS = 20_000;
const DEFAULT_PAGE_READY_TIMEOUT_MS = 15_000;
const DEFAULT_CURSOR_ARRIVAL_TIMEOUT_MS = 1_500;
const DEFAULT_SCREENSHOT_TIMEOUT_MS = 5_000;
const CAPTURE_SURFACE_READY_TIMEOUT_MS = 1_000;
const CAPTURE_SURFACE_POLL_INTERVAL_MS = 16;
const MIN_BROWSER_USE_VIEWPORT_WIDTH = 240;
const MIN_BROWSER_USE_VIEWPORT_HEIGHT = 160;
const MAX_BROWSER_USE_VIEWPORT_DIMENSION = 4_096;
/**
 * The answer to a command for an open page the Agent is not attached to. The browser client knows it
 * by its first words: it attaches to the page, sets up its session there and repeats the command.
 */
const NOT_ATTACHED = "Debugger is not attached to this Browser tab";

const BrowserUseSessionParamsSchema = z
  .object({
    session_id: z.string().trim().min(1).max(512),
    turn_id: z.string().trim().min(1).max(512).optional(),
    session_context: z.enum(["live", "cached"]).optional(),
  })
  .passthrough();

const BrowserUseTabIdSchema = z.number().int().positive();
const BrowserUseTargetSchema = z
  .object({
    tabId: BrowserUseTabIdSchema,
    sessionId: z.string().trim().min(1).max(512).optional(),
    targetId: z.string().trim().min(1).max(512).optional(),
  })
  .strict()
  .refine(
    (target) => !(target.sessionId && target.targetId),
    "CDP target must use either sessionId or targetId",
  );

const BrowserUseCdpParamsSchema = BrowserUseSessionParamsSchema.extend({
  target: BrowserUseTargetSchema,
  method: z.string().trim().min(1).max(256),
  commandParams: z.record(z.string(), z.unknown()).optional(),
}).passthrough();

const BrowserUseTabParamsSchema = BrowserUseSessionParamsSchema.extend({
  tabId: BrowserUseTabIdSchema,
}).passthrough();

export interface BrowserUseRoute {
  browserConversationId: string;
  browserViewScopeId: string;
  codexSessionId: string;
  ownerWebContentsId: number;
  projectId: string | null;
}

export interface BrowserUseIabApiOptions {
  appSessionId: string;
  appVersion: string;
  asyncRuntime: BrowserUseIabAsyncRuntime;
  applyCommand: (command: BrowserSidebarCommand) => Promise<BrowserSidebarCommandResult>;
  browser: BrowserAutomationHost;
  buildFlavor: string;
  cdpCommandTimeoutMs?: number;
  route: BrowserUseRoute;
  cursorArrivalTimeoutMs?: number;
  grantDownload?: (
    identity: BrowserSidebarTabIdentity & { readonly webContentsId: number },
    sourceUrl: string,
    ttlMs?: number,
  ) => void;
  pageReadyTimeoutMs?: number;
  readBrowserConnections?: () => Promise<BrowserConnectionFacts>;
  policyStore?: BrowserUsePolicyReader;
  subscribeWebviewAttached: (listener: (event: BrowserSidebarTabIdentity) => void) => () => void;
}

export interface BrowserUseIabAsyncRuntime {
  readonly deadline: <A>(
    task: () => Promise<A>,
    timeoutMs: number,
    timeoutMessage: string,
  ) => Promise<A>;
  readonly now: () => Promise<number>;
  readonly sleep: (delayMs: number) => Promise<void>;
  readonly waitFor: <A>(
    register: (succeed: (value: A) => void) => () => void,
    timeoutMs: number,
    onTimeout: () => A,
  ) => Promise<A>;
}

export interface BrowserUseIabTabInfo {
  active: boolean;
  id: number;
  /** The tab as Nodex names it, wherever a message mentions it. */
  providerTabId: string;
  /** The Agent works in the page now; the others are open beside the chat. */
  sessionControlled: boolean;
  title: string;
  url: string;
}

interface ControlledBrowserUseTab {
  browserTabId: string;
  id: number;
  mark: {
    status: "handoff" | "deliverable";
    turnId: string;
  } | null;
  /** Whose page it is: the Agent's own closes with the Turn, its person's stays. */
  origin: "agent" | "user";
}

export interface BrowserUseCdpEvent {
  method: string;
  params?: Record<string, unknown>;
  source: {
    sessionId?: string;
    tabId: number;
    targetId?: string;
  };
}

/** What the pages an Agent works in tell its browser client. */
export type BrowserUseClientNotification =
  | { readonly method: "onCDPEvent"; readonly params: BrowserUseCdpEvent }
  /** The Agent's session in the page's debugger is over. The client attaches again before it goes on. */
  | { readonly method: "onCDPDetach"; readonly params: { readonly tabId: number } };

type ClientListener = (notification: BrowserUseClientNotification) => void;

export interface BrowserUseIabApi {
  readonly addClientListener: (listener: ClientListener) => () => void;
  readonly dispatch: (method: string, rawParams: unknown) => Promise<unknown>;
  readonly focusControlledTab: (tabId: number) => boolean;
  readonly getInfo: (rawParams: unknown) => Record<string, unknown>;
  readonly hasActiveControl: () => boolean;
  readonly notifyCursorArrived: (moveSequence: number) => void;
  readonly ping: () => string;
  /** Ends control of every page at once and leaves the pages open. */
  readonly releaseSessionControl: () => void;
  readonly turnEnded: (rawParams: unknown) => Promise<void>;
}

function clampDimension(value: number, minimum: number): number {
  return Math.min(MAX_BROWSER_USE_VIEWPORT_DIMENSION, Math.max(minimum, Math.round(value)));
}

function makeBrowserUseViewport(width = 1_280, height = 720): BrowserSidebarViewport {
  return {
    width: clampDimension(width, MIN_BROWSER_USE_VIEWPORT_WIDTH),
    height: clampDimension(height, MIN_BROWSER_USE_VIEWPORT_HEIGHT),
    presetId: "browser-use",
    zoomPercent: 100,
  };
}

function toIdentity(route: BrowserUseRoute, browserTabId: string): BrowserSidebarTabIdentity {
  return {
    browserConversationId: route.browserConversationId,
    browserViewScopeId: route.browserViewScopeId,
    browserTabId,
  };
}

/**
 * The number an Agent addresses a tab by. It comes from the tab itself, so it names the same page
 * in every Turn and never another one, even once the app or its window has started anew.
 */
function tabIdOf(browserTabId: string): number {
  return createHash("sha256").update(browserTabId).digest().readUInt32BE();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readCaptureSurfaceSize(
  commandParams: Record<string, unknown> | undefined,
): { height: number; width: number } | null {
  if (commandParams?.captureBeyondViewport !== true || !isRecord(commandParams.clip)) return null;
  const { height, width } = commandParams.clip;
  if (
    typeof height !== "number" ||
    typeof width !== "number" ||
    !Number.isFinite(height) ||
    !Number.isFinite(width) ||
    height <= 0 ||
    width <= 0
  ) {
    return null;
  }
  return { height: Math.ceil(height), width: Math.ceil(width) };
}

function readCaptureViewport(metrics: unknown) {
  if (!isRecord(metrics)) return null;
  const viewport = metrics.cssVisualViewport ?? metrics.visualViewport;
  if (!isRecord(viewport)) return null;
  const width = viewport.clientWidth ?? viewport.width;
  const height = viewport.clientHeight ?? viewport.height;
  const { pageX: x, pageY: y } = viewport;
  // The renderer shelves guests without paint bounds at one pixel.
  if (
    typeof width !== "number" ||
    !Number.isFinite(width) ||
    width <= 1 ||
    typeof height !== "number" ||
    !Number.isFinite(height) ||
    height <= 1
  ) {
    return null;
  }
  return { width, height, x: typeof x === "number" ? x : 0, y: typeof y === "number" ? y : 0 };
}

function assertAllowedBrowserUseNavigationUrl(value: unknown): string {
  if (typeof value !== "string" || !isBrowserUseNavigationUrl(value)) {
    throw new Error("Browser Use navigation URL is not allowed");
  }
  return value;
}

function assertWebPage(url: string): void {
  if (isBrowserUseNavigationUrl(url)) return;
  throw new Error(
    url.startsWith("file:")
      ? `This tab shows a local file. Read the file itself instead: ${url}`
      : `This tab does not show a web page, so Agents cannot use it: ${url.slice(0, 200)}`,
  );
}

class BrowserUseIabApiState implements BrowserUseIabApi {
  private readonly appSessionId: string;
  private readonly appVersion: string;
  private readonly readBrowserConnections: BrowserUseIabApiOptions["readBrowserConnections"];
  private readonly applyCommand: BrowserUseIabApiOptions["applyCommand"];
  private readonly asyncRuntime: BrowserUseIabAsyncRuntime;
  private readonly browser: BrowserAutomationHost;
  private readonly buildFlavor: string;
  private readonly cdpCommandTimeoutMs: number;
  private readonly controlledTabs = new Map<number, ControlledBrowserUseTab>();
  private readonly capturingTabs = new Set<number>();
  private readonly cursorArrivalTimeoutMs: number;
  /** The pages whose debugger session the Agent works in, by tab. */
  private readonly debuggedPages = new Map<
    number,
    { readonly contents: BrowserWebContentsLike; readonly stopListening: () => void }
  >();
  private readonly debuggerTargetIdsBySessionId = new Map<string, string>();
  private readonly debuggerTargetSessionsByTabId = new Map<number, Map<string, string>>();
  private readonly expressionCache = new Map<string, string>();
  private readonly grantDownload: NonNullable<BrowserUseIabApiOptions["grantDownload"]>;
  private readonly clientListeners = new Set<ClientListener>();
  private readonly cursorArrivalWaiters = new Map<number, () => void>();
  private readonly pageReadyTimeoutMs: number;
  private readonly policyStore: BrowserUsePolicyReader | null;
  private readonly route: BrowserUseRoute;
  private readonly subscribeWebviewAttached: BrowserUseIabApiOptions["subscribeWebviewAttached"];
  /** The Agent's own pages it kept for a later Turn: one that works in them finishes them. */
  private readonly handedOffTabs = new Set<string>();
  private nextCursorMoveSequence = 1;
  private pendingVisibility = false;
  private pendingViewport: BrowserSidebarViewport | null = null;
  private selectedTabId: number | null = null;
  private recordedTurnId: string | null = null;
  private disposed = false;
  private readonly unsubscribeNavigationBlocked: () => void;

  constructor(options: BrowserUseIabApiOptions) {
    this.readBrowserConnections = options.readBrowserConnections;
    this.appSessionId = options.appSessionId;
    this.appVersion = options.appVersion;
    this.applyCommand = options.applyCommand;
    this.asyncRuntime = options.asyncRuntime;
    this.browser = options.browser;
    this.buildFlavor = options.buildFlavor;
    this.cdpCommandTimeoutMs = Math.max(
      1,
      Math.floor(options.cdpCommandTimeoutMs ?? DEFAULT_CDP_COMMAND_TIMEOUT_MS),
    );
    this.cursorArrivalTimeoutMs =
      options.cursorArrivalTimeoutMs ?? DEFAULT_CURSOR_ARRIVAL_TIMEOUT_MS;
    this.grantDownload = options.grantDownload ?? (() => undefined);
    this.pageReadyTimeoutMs = options.pageReadyTimeoutMs ?? DEFAULT_PAGE_READY_TIMEOUT_MS;
    this.policyStore = options.policyStore ?? null;
    this.route = options.route;
    this.subscribeWebviewAttached = options.subscribeWebviewAttached;
    this.unsubscribeNavigationBlocked = this.browser.subscribeNavigationBlocked((event) => {
      if (
        event.browserConversationId !== this.route.browserConversationId ||
        event.browserViewScopeId !== this.route.browserViewScopeId
      )
        return;
      const tab = [...this.controlledTabs.values()].find(
        (candidate) => candidate.browserTabId === event.browserTabId,
      );
      if (!tab) return;
      this.notifyClient({
        method: "onCDPEvent",
        params: {
          method: "Page.navigationBlocked",
          params: { errorText: event.errorText, resourceType: event.resourceType, url: event.url },
          source: { tabId: tab.id },
        },
      });
    });
  }

  ping(): string {
    return "pong";
  }

  getInfo(rawParams: unknown): Record<string, unknown> {
    this.requireSession(rawParams);
    const fullCdpAccessEnabled = this.policyStore?.snapshot().fullCdpAccessEnabled === true;
    return {
      apiSupportOverrides: {
        "Tab.cdpCall": fullCdpAccessEnabled,
        "Tab.markDeliverable": true,
        "Tab.markHandoff": true,
      },
      name: "Nodex In-app Browser",
      version: this.appVersion,
      type: "iab",
      capabilities: {
        browser: [
          {
            id: "visibility",
            description: "Show or hide the in-app browser.",
          },
          {
            id: "viewport",
            description: "Control the in-app browser viewport.",
          },
        ],
        tab: [
          {
            id: "webmcp",
            description:
              "Fetch page-defined WebMCP tools bound to the current document, then call them through the returned object.",
          },
          {
            id: "pageAssets",
            description: "Inspect assets observed in the current page.",
          },
          ...(fullCdpAccessEnabled
            ? [
                {
                  id: "cdp",
                  description: "Call the Chrome DevTools Protocol directly.",
                },
              ]
            : []),
        ],
      },
      metadata: {
        codexAppBuildFlavor: this.buildFlavor,
        codexAppSessionId: this.appSessionId,
        codexSessionId: this.route.codexSessionId,
      },
    };
  }

  async dispatch(method: string, rawParams: unknown): Promise<unknown> {
    if (this.disposed) throw new Error("Browser Use backend is disposed");
    if (method === "ping") return this.ping();
    if (method === "getInfo") return this.getInfo(rawParams);
    if (method === "getTabs") return this.getTabs(rawParams);
    if (method === "getCommittedTabUrl") return this.getCommittedTabUrl(rawParams);
    if (method === "getTabContext") return await this.getTabContext(rawParams);
    if (method === "createTab") return await this.createTab(rawParams);
    if (method === "focusTab") return this.focusTabRequest(rawParams);
    if (method === "nameSession") return this.nameSession(rawParams);
    if (method === "attach") return await this.attach(rawParams);
    if (method === "detach") return this.detach(rawParams);
    if (method === "attachTarget") return await this.attachTarget(rawParams);
    if (method === "detachTarget") return await this.detachTarget(rawParams);
    if (method === "executeCdp") return await this.executeCdp(rawParams);
    if (method === "executeCdpWithCachedExpression") {
      return await this.executeCdpWithCachedExpression(rawParams);
    }
    if (method === "executeUnhandledCommand") {
      return this.executeUnhandledCommand(rawParams);
    }
    if (method === "allowDownload") return this.allowDownload(rawParams);
    if (method === "markTab") return this.markTab(rawParams);
    if (method === "moveMouse") return await this.moveMouse(rawParams);
    if (method === "turnEnded") return await this.turnEnded(rawParams);
    throw new Error(`No handler registered for method: ${method}`);
  }

  addClientListener(listener: ClientListener): () => void {
    this.clientListeners.add(listener);
    return () => this.clientListeners.delete(listener);
  }

  private notifyClient(notification: BrowserUseClientNotification): void {
    for (const listener of this.clientListeners) listener(notification);
  }

  hasActiveControl(): boolean {
    return this.tabsInControl().length > 0;
  }

  releaseSessionControl(): void {
    const failures: unknown[] = [];
    for (const tab of this.tabsInControl()) {
      try {
        this.releaseControlledTab(tab);
      } catch (error) {
        failures.push(error);
      }
    }
    this.clearPendingCapabilityIntents();
    try {
      this.browser.setActiveTab(this.route, null);
    } catch (error) {
      failures.push(error);
    }
    if (failures.length > 0) {
      throw new AggregateError(failures, "Browser Use session control release failed");
    }
  }

  release(): void {
    if (this.disposed) return;
    this.disposed = true;
    const failures: unknown[] = [];
    for (const resolve of this.cursorArrivalWaiters.values()) {
      try {
        resolve();
      } catch (error) {
        failures.push(error);
      }
    }
    this.cursorArrivalWaiters.clear();
    try {
      this.releaseSessionControl();
    } catch (error) {
      failures.push(error);
    } finally {
      this.unsubscribeNavigationBlocked();
      this.clientListeners.clear();
    }
    if (failures.length > 0) {
      throw new AggregateError(failures, "Browser Use IAB release failed");
    }
  }

  private requireSession(rawParams: unknown): Record<string, unknown> {
    const params = BrowserUseSessionParamsSchema.parse(rawParams ?? {});
    if (params.session_id !== this.route.codexSessionId) {
      throw new Error("Browser Use request session does not own this backend");
    }
    return params;
  }

  private recordTurn(params: Record<string, unknown>): void {
    if (typeof params.turn_id === "string") this.recordedTurnId = params.turn_id;
  }

  /** Every tab open beside the chat in its window. One the Agent just opened joins them later. */
  private openBrowserTabIds(): ReadonlySet<string> {
    const { browserConversationId, browserViewScopeId } = this.route;
    return new Set(
      [
        ...this.browser.listTabs(browserConversationId, browserViewScopeId),
        ...this.tabsInControl(),
      ].map((tab) => tab.browserTabId),
    );
  }

  private requireOpenTab(tabId: number): BrowserSidebarTabIdentity {
    for (const browserTabId of this.openBrowserTabIds()) {
      if (tabIdOf(browserTabId) === tabId) return toIdentity(this.route, browserTabId);
    }
    throw new Error(`Unknown tab: ${tabId}. browser.tabs.list() shows the open ones.`);
  }

  /** The tab its person has in front of them beside the chat, or had last. */
  private tabInFront(): BrowserSidebarTabSnapshot | null {
    const { browserConversationId, browserViewScopeId } = this.route;
    return this.browser.tabInFront(browserConversationId, browserViewScopeId);
  }

  private getTabs(rawParams: unknown): BrowserUseIabTabInfo[] {
    this.requireSession(rawParams);
    return [...this.openBrowserTabIds()].map((browserTabId) => this.describeTab(browserTabId));
  }

  private getCommittedTabUrl(rawParams: unknown): string {
    const params = BrowserUseTabParamsSchema.parse(rawParams);
    this.requireSession(params);
    const identity = this.requireOpenTab(params.tabId);
    return readCommittedPageUrl(
      this.browser.getTab(identity),
      this.browser.getWebContents(identity),
    );
  }

  /** Reads an open page, by default the one in front, without taking it. */
  private async getTabContext(
    rawParams: unknown,
  ): Promise<BrowserPageReading & { readonly tabId: number }> {
    const params = BrowserUseSessionParamsSchema.extend({
      tabId: BrowserUseTabIdSchema.optional(),
    })
      .passthrough()
      .parse(rawParams);
    this.requireSession(params);
    const front = this.tabInFront() ?? this.selectedTab();
    const tabId = params.tabId ?? (front && tabIdOf(front.browserTabId));
    if (tabId === null) {
      throw new Error("No page is in front beside this chat. Pick one of browser.tabs.list().");
    }
    const identity = this.requireOpenTab(tabId);
    const tab = this.browser.getTab(identity);
    if (!tab) throw new Error("This tab is still opening. Try again.");
    const contents = this.browser.getWebContents(identity);
    this.assertPageOpenToAgents(readCommittedPageUrl(tab, contents));
    const reading = await readBrowserPage(tab, contents, this.asyncRuntime.deadline);
    // The page may have moved on while it was read.
    this.assertPageOpenToAgents(reading.url);
    return { tabId, ...reading };
  }

  private async createTab(rawParams: unknown): Promise<BrowserUseIabTabInfo> {
    const params = this.requireSession(rawParams);
    this.recordTurn(params);
    const browserTabId = `browser-use:${randomUUID()}`;
    const tab = await this.takeTab(browserTabId, "agent", {
      title: BROWSER_NEW_TAB_TITLE,
      url: "about:blank",
      webContentsId: null,
      viewport: makeBrowserUseViewport(),
    });
    await this.waitForLiveTab(tab);
    return this.describeTab(browserTabId);
  }

  /** Gives the Agent an open page to work in: its person's, or one it kept in an earlier Turn. */
  private async takeOpenTab(tabId: number): Promise<ControlledBrowserUseTab> {
    const identity = this.requireOpenTab(tabId);
    const snapshot = this.browser.getTab(identity);
    if (!snapshot) throw new Error("This tab is still opening. Try again.");
    this.assertPageOpenToAgents(
      readCommittedPageUrl(snapshot, this.browser.getWebContents(identity)),
    );
    const { browserTabId } = identity;
    const origin = this.handedOffTabs.has(browserTabId) ? "agent" : "user";
    const tab = await this.takeTab(browserTabId, origin, snapshot);
    this.handedOffTabs.delete(browserTabId);
    return tab;
  }

  private async takeTab(
    browserTabId: string,
    origin: ControlledBrowserUseTab["origin"],
    snapshot: Pick<BrowserSidebarTabSnapshot, "title" | "url" | "webContentsId" | "viewport">,
  ): Promise<ControlledBrowserUseTab> {
    const tab: ControlledBrowserUseTab = {
      browserTabId,
      id: tabIdOf(browserTabId),
      mark: null,
      origin,
    };
    this.browser.upsertTab({
      ...toIdentity(this.route, browserTabId),
      codexSessionId: this.route.codexSessionId,
      projectId: this.route.projectId,
      title: snapshot.title,
      url: snapshot.url,
      webContentsId: snapshot.webContentsId,
      viewport: snapshot.viewport,
      captureActive: false,
      released: false,
      updatedAt: Date.now(),
    });
    this.controlledTabs.set(tab.id, tab);
    this.selectedTabId = tab.id;
    this.browser.setActiveTab(this.route, browserTabId);
    await this.applyPendingCapabilityIntents(tab);
    return tab;
  }

  focusControlledTab(tabId: number): boolean {
    const tab = this.requireControlledTab(tabId);
    this.selectedTabId = tab.id;
    this.browser.setActiveTab(this.route, tab.browserTabId);
    this.browser.setVisible(this.route, tab.browserTabId, true);
    return true;
  }

  private focusTabRequest(rawParams: unknown): boolean {
    const params = z
      .object({
        tabId: BrowserUseTabIdSchema,
      })
      .strict()
      .parse(rawParams);
    return this.focusControlledTab(params.tabId);
  }

  private nameSession(rawParams: unknown): void {
    const params = BrowserUseSessionParamsSchema.extend({
      name: z.string().trim().min(1).max(512),
    })
      .passthrough()
      .parse(rawParams);
    this.requireSession(params);
    this.recordTurn(params);
  }

  /** The Agent is about to work in a page, so from here to the end of the Turn it controls it. */
  private async attach(rawParams: unknown): Promise<void> {
    const params = BrowserUseTabParamsSchema.parse(rawParams);
    this.requireSession(params);
    this.recordTurn(params);
    const tab = this.findControlledTab(params.tabId)
      ? this.requireControlledTab(params.tabId)
      : await this.takeOpenTab(params.tabId);
    this.enterDebugger(tab, await this.waitForLiveTab(tab));
  }

  private detach(rawParams: unknown): void {
    const params = BrowserUseTabParamsSchema.parse(rawParams);
    this.requireSession(params);
    this.recordTurn(params);
    const tab = this.findControlledTab(params.tabId);
    if (tab) this.leaveDebugger(tab);
  }

  private async attachTarget(rawParams: unknown): Promise<void> {
    const params = BrowserUseTabParamsSchema.extend({
      targetId: z.string().trim().min(1).max(512),
    })
      .passthrough()
      .parse(rawParams);
    await this.attach(params);
    const tab = this.requireControlledTab(params.tabId);
    if (params.targetId === this.topLevelTargetId(tab)) return;
    if (this.debuggerSessionIdForTarget(tab, params.targetId)) return;
    const contents = await this.waitForLiveTab(tab);
    const result = await contents.debugger?.sendCommand("Target.attachToTarget", {
      flatten: true,
      targetId: params.targetId,
    });
    if (!isRecord(result) || typeof result.sessionId !== "string") {
      throw new Error("Target.attachToTarget did not return a sessionId");
    }
    this.rememberDebuggerTargetSession(tab, params.targetId, result.sessionId);
  }

  private async detachTarget(rawParams: unknown): Promise<void> {
    const params = BrowserUseTabParamsSchema.extend({
      targetId: z.string().trim().min(1).max(512),
    })
      .passthrough()
      .parse(rawParams);
    this.requireSession(params);
    const tab = this.requireControlledTab(params.tabId);
    if (params.targetId === this.topLevelTargetId(tab)) {
      this.detach(params);
      return;
    }
    const sessionId = this.debuggerSessionIdForTarget(tab, params.targetId);
    if (!sessionId) return;
    const contents = await this.waitForLiveTab(tab);
    try {
      await contents.debugger?.sendCommand("Target.detachFromTarget", {
        sessionId,
      });
    } finally {
      this.forgetDebuggerTargetSession(sessionId);
    }
  }

  private async executeCdp(rawParams: unknown): Promise<unknown> {
    const params = BrowserUseCdpParamsSchema.parse(rawParams);
    this.requireSession(params);
    this.recordTurn(params);
    const tab = this.requireControlledTab(params.target.tabId);
    if (params.method === "Target.getTargets") {
      return await this.getTargetInfos(tab);
    }
    if (params.method === "Target.getTargetInfo") {
      const command = z
        .object({ targetId: z.string().min(1).optional() })
        .parse(params.commandParams ?? {});
      const targetId =
        command.targetId ??
        params.target.targetId ??
        (params.target.sessionId
          ? this.debuggerTargetIdsBySessionId.get(params.target.sessionId)
          : this.topLevelTargetId(tab));
      const { targetInfos } = await this.getTargetInfos(tab);
      const targetInfo = targetInfos.find(
        (info) => info.targetId === targetId && info.tabId === tab.id,
      );
      if (!targetInfo) throw new Error("Target is not part of the current in-app browser tab");
      return { targetInfo };
    }
    if (params.method === "Target.closeTarget") {
      const targetId =
        isRecord(params.commandParams) && typeof params.commandParams.targetId === "string"
          ? params.commandParams.targetId
          : null;
      if (targetId !== this.topLevelTargetId(tab)) {
        throw new Error("Target.closeTarget can only close the current in-app browser tab");
      }
      await this.closeControlledTab(tab);
      return { success: true };
    }
    if (params.method === "Page.close") {
      await this.closeControlledTab(tab);
      return {};
    }
    if (
      params.method.startsWith("Target.") &&
      ![
        "Target.getTargets",
        "Target.setAutoAttach",
        "Target.attachToTarget",
        "Target.detachFromTarget",
      ].includes(params.method)
    ) {
      throw new Error(`Unsupported Browser Use target command: ${params.method}`);
    }
    const screenshot = params.method === "Page.captureScreenshot";
    const requestedTimeout = params.timeoutMs;
    const screenshotTimeout = Math.min(
      this.cdpCommandTimeoutMs,
      typeof requestedTimeout === "number" &&
        Number.isFinite(requestedTimeout) &&
        requestedTimeout > 0
        ? requestedTimeout
        : DEFAULT_SCREENSHOT_TIMEOUT_MS,
    );
    const screenshotDeadline = screenshot
      ? (await this.asyncRuntime.now()) + screenshotTimeout
      : null;
    const contents = await this.waitForLiveTab(
      tab,
      screenshot
        ? {
            timeoutMs: Math.min(screenshotTimeout, this.pageReadyTimeoutMs),
            error:
              "The Browser tab is still attaching. Retry the screenshot when the tab is ready.",
          }
        : undefined,
    );
    const debuggerPort = this.requireDebugger(tab, contents);
    if (params.method === "Page.reload") {
      // Chromium answers a guest's Page.reload, from the page or any of its frames, by
      // reloading the outermost page: the whole app window, with every chat and Browser tab
      // in it. The page's own reload is the same request scoped to this tab.
      if (params.commandParams?.ignoreCache === true) contents.reloadIgnoringCache();
      else contents.reload();
      return {};
    }
    const targetSessionId =
      params.target.sessionId ??
      (params.target.targetId && params.target.targetId !== this.topLevelTargetId(tab)
        ? this.debuggerSessionIdForTarget(tab, params.target.targetId)
        : undefined);
    if (
      params.target.targetId &&
      params.target.targetId !== this.topLevelTargetId(tab) &&
      !targetSessionId
    ) {
      throw new Error(
        `No in-app browser debugger session is attached for target ${params.target.targetId}`,
      );
    }
    if (params.method === "Page.navigate") {
      const url = this.assertNavigationAllowed(
        toIdentity(this.route, tab.browserTabId),
        params.commandParams?.url,
      );
      this.assertPolicyAllows("origin", url);
    }
    if (params.method === "Page.navigateToHistoryEntry") {
      const entryId = params.commandParams?.entryId;
      if (!Number.isInteger(entryId)) {
        throw new Error("Page.navigateToHistoryEntry requires an integer entryId");
      }
      const history = await this.asyncRuntime.deadline(
        () => debuggerPort.sendCommand("Page.getNavigationHistory", undefined, targetSessionId),
        this.cdpCommandTimeoutMs,
        "Timed out validating Browser Use navigation history",
      );
      const entries = isRecord(history) && Array.isArray(history.entries) ? history.entries : [];
      const selectedEntry = entries.find((entry) => isRecord(entry) && entry.id === entryId);
      this.assertNavigationAllowed(
        toIdentity(this.route, tab.browserTabId),
        isRecord(selectedEntry) ? selectedEntry.url : undefined,
      );
      this.assertPolicyAllows(
        "origin",
        isRecord(selectedEntry) && typeof selectedEntry.url === "string" ? selectedEntry.url : "",
      );
    }
    if (params.method === "DOM.setFileInputFiles") {
      this.assertPolicyAllows("upload", contents.getURL());
    }
    const shouldTranslateInput =
      params.method.startsWith("Input.") &&
      !targetSessionId &&
      (!params.target.targetId || params.target.targetId === this.topLevelTargetId(tab));
    if (shouldTranslateInput) {
      if (!isSupportedBrowserUseInputMethod(params.method)) {
        throw new Error(
          `${params.method} is not supported in the in-app browser because top-level input commands preserve guest focus`,
        );
      }
      const translated = await this.asyncRuntime.deadline(
        () =>
          contents.executeJavaScript(
            buildBrowserUseInputTranslationScript(params.method, params.commandParams ?? {}),
            params.method === "Input.dispatchMouseEvent" &&
              params.commandParams?.type === "mouseReleased",
          ) as Promise<BrowserUseInputTranslationResult>,
        this.cdpCommandTimeoutMs,
        `Timed out translating Browser Use input command ${params.method}`,
      );
      if (translated.ok) return {};
      if (translated.error?.includes("Input targets inside cross-origin or inaccessible iframes")) {
        // Cross-origin frames cannot be reached from the top-level main world.
        // Let Chromium target the frame through CDP instead.
      } else {
        throw new Error(
          `Unable to translate ${params.method} in the in-app browser: ${
            translated.error ?? "unknown translation failure"
          }`,
        );
      }
    }
    if (screenshotDeadline !== null) {
      return await this.captureScreenshot(
        tab,
        contents,
        debuggerPort,
        params.commandParams,
        targetSessionId,
        screenshotDeadline,
      );
    }
    return await this.asyncRuntime.deadline(
      () => debuggerPort.sendCommand(params.method, params.commandParams, targetSessionId),
      this.cdpCommandTimeoutMs,
      `Timed out executing Browser Use CDP command ${params.method}`,
    );
  }

  private async captureScreenshot(
    tab: ControlledBrowserUseTab,
    contents: BrowserWebContentsLike,
    debuggerPort: NonNullable<BrowserWebContentsLike["debugger"]>,
    commandParams: Record<string, unknown> | undefined,
    targetSessionId: string | undefined,
    deadline: number,
  ): Promise<{ data: string }> {
    if (this.capturingTabs.has(tab.id)) {
      throw new Error(
        "A screenshot is already in progress for this Browser tab. Retry when it finishes.",
      );
    }
    const identity = toIdentity(this.route, tab.browserTabId);
    const captureSize = readCaptureSurfaceSize(commandParams);
    const viewportSize = this.browser.getTab(identity)?.viewport ?? makeBrowserUseViewport();
    this.capturingTabs.add(tab.id);
    try {
      this.browser.setCaptureSurface({
        ...identity,
        surfaceSize: captureSize ?? { width: viewportSize.width, height: viewportSize.height },
        ...(captureSize === null ? { preferExistingBounds: true } : {}),
      });
      const viewport = await this.waitForCaptureSurface(debuggerPort, captureSize, deadline);
      if (
        this.disposed ||
        contents.isDestroyed() ||
        this.browser.getWebContents(identity) !== contents
      ) {
        throw new Error(
          "The Browser tab changed before it could be captured. Retry the screenshot.",
        );
      }
      if (!viewport) {
        throw new Error(
          "The Browser tab has no paintable viewport yet. Retry the screenshot when the tab is ready.",
        );
      }

      // The Browser service supplies a viewport clip from an earlier layout read. Explicit
      // clips and full-page captures set captureBeyondViewport and keep their original coordinates.
      const clip = commandParams?.clip;
      const screenshotParams =
        !targetSessionId && commandParams?.captureBeyondViewport === undefined && isRecord(clip)
          ? { ...commandParams, clip: { ...clip, ...viewport } }
          : commandParams;
      const noFrame =
        "The Browser tab did not produce a screenshot frame. It may still be painting or its window may be hidden. Retry the screenshot.";
      const timeLeft = deadline - (await this.asyncRuntime.now());
      if (timeLeft <= 0) throw new Error(noFrame);
      const result = await this.asyncRuntime.deadline(
        () => debuggerPort.sendCommand("Page.captureScreenshot", screenshotParams, targetSessionId),
        timeLeft,
        noFrame,
      );
      if (!isRecord(result) || typeof result.data !== "string" || !result.data) {
        throw new Error(noFrame);
      }
      return { data: result.data };
    } finally {
      this.capturingTabs.delete(tab.id);
      this.browser.setCaptureSurface({ ...identity, surfaceSize: null });
    }
  }

  private async executeCdpWithCachedExpression(
    rawParams: unknown,
  ): Promise<{ kind: "cache-miss" } | { kind: "executed"; result: unknown }> {
    const params = BrowserUseCdpParamsSchema.extend({
      expressionCacheKey: z.string().trim().min(1).max(512),
    })
      .passthrough()
      .parse(rawParams);
    this.requireSession(params);
    this.recordTurn(params);
    const commandParams = params.commandParams ?? {};
    const suppliedExpression =
      typeof commandParams.expression === "string" ? commandParams.expression : null;
    if (suppliedExpression) {
      this.expressionCache.set(params.expressionCacheKey, suppliedExpression);
    }
    const expression = suppliedExpression ?? this.expressionCache.get(params.expressionCacheKey);
    if (!expression) return { kind: "cache-miss" };
    return {
      kind: "executed",
      result: await this.executeCdp({
        ...params,
        commandParams: {
          ...commandParams,
          expression,
        },
      }),
    };
  }

  private async executeUnhandledCommand(rawParams: unknown): Promise<Record<string, unknown>> {
    const params = this.requireSession(rawParams);
    const type = typeof params.type === "string" ? params.type : "";
    if (type === BROWSER_CONNECTIONS_COMMAND && this.readBrowserConnections) {
      return { ...(await this.readBrowserConnections()) };
    }
    this.recordTurn(params);
    const selected = this.selectedTab();
    if (type === "browser_visibility_get") {
      return {
        visible: selected
          ? this.browser.isVisible(this.route, selected.browserTabId)
          : this.tabInFront()?.presented === true,
      };
    }
    if (type === "browser_visibility_set") {
      const visible = params.visible === true;
      if (!selected) {
        this.pendingVisibility = visible;
        return {};
      }
      this.browser.setVisible(this.route, selected.browserTabId, visible);
      return {};
    }
    if (type === "browser_viewport_set") {
      const width = z.number().finite().parse(params.width);
      const height = z.number().finite().parse(params.height);
      const viewport = makeBrowserUseViewport(width, height);
      if (!selected) {
        this.pendingViewport = viewport;
        return {};
      }
      await this.applyViewport(selected, viewport);
      return {};
    }
    if (type === "browser_viewport_reset") {
      if (!selected) {
        this.pendingViewport = null;
        return {};
      }
      this.browser.setViewport({
        ...toIdentity(this.route, selected.browserTabId),
        viewportSize: null,
      });
      return {};
    }
    throw new Error(`Unsupported Browser Use command: ${type}`);
  }

  private allowDownload(rawParams: unknown): void {
    const params = BrowserUseTabParamsSchema.extend({
      url: z.string().min(1),
    })
      .passthrough()
      .parse(rawParams);
    this.requireSession(params);
    this.recordTurn(params);
    const tab = this.requireControlledTab(params.tabId);
    this.assertPolicyAllows("download", params.url);
    const identity = toIdentity(this.route, tab.browserTabId);
    const contents = this.browser.getWebContents(identity);
    if (!contents || contents.isDestroyed()) throw new Error("Browser Use page is not available");
    this.grantDownload({ ...identity, webContentsId: contents.id }, params.url, 10_000);
  }

  private assertPolicyAllows(
    resource: "origin" | "download" | "upload" | "fullCdp",
    url: string,
  ): void {
    if (!this.policyStore?.isExplicitlyDenied(resource, url)) return;
    throw new Error(
      `Browser Use rejected this ${resource} action because the origin is denied by Browser policy`,
    );
  }

  private markTab(rawParams: unknown): void {
    const params = BrowserUseTabParamsSchema.extend({
      status: z.enum(["handoff", "deliverable"]),
      turn_id: z.string().trim().min(1).max(512),
    })
      .passthrough()
      .parse(rawParams);
    this.requireSession(params);
    const { browserTabId } = this.requireOpenTab(params.tabId);
    const tab = this.findControlledTab(params.tabId);
    // A page the Agent does not work in stays open anyway.
    if (tab) tab.mark = { status: params.status, turnId: params.turn_id };
    else if (params.status === "deliverable") this.handedOffTabs.delete(browserTabId);
    this.recordTurn(params);
  }

  private async moveMouse(rawParams: unknown): Promise<void> {
    const params = BrowserUseTabParamsSchema.extend({
      x: z.number().finite(),
      y: z.number().finite(),
      waitForArrival: z.boolean().optional(),
    })
      .passthrough()
      .parse(rawParams);
    this.requireSession(params);
    this.recordTurn(params);
    const tab = this.requireControlledTab(params.tabId);
    const moveSequence = this.nextCursorMoveSequence++;
    const shouldWaitForArrival = this.browser.setCursor({
      ...toIdentity(this.route, tab.browserTabId),
      moveSequence,
      x: params.x,
      y: params.y,
      visible: true,
      updatedAt: Date.now(),
    });
    if (params.waitForArrival === false || !shouldWaitForArrival) return;
    await this.asyncRuntime.waitFor<void>(
      (succeed) => {
        this.cursorArrivalWaiters.set(moveSequence, () => succeed());
        return () => this.cursorArrivalWaiters.delete(moveSequence);
      },
      this.cursorArrivalTimeoutMs,
      () => undefined,
    );
  }

  notifyCursorArrived(moveSequence: number): void {
    if (!Number.isInteger(moveSequence) || moveSequence <= 0) return;
    this.cursorArrivalWaiters.get(moveSequence)?.();
  }

  async turnEnded(rawParams: unknown): Promise<void> {
    const params = BrowserUseSessionParamsSchema.extend({
      turn_id: z.string().trim().min(1).max(512),
    })
      .passthrough()
      .parse(rawParams);
    this.requireSession(params);
    if (this.recordedTurnId !== params.turn_id) return;
    for (const tab of this.tabsInControl()) {
      const kept = tab.mark?.turnId === params.turn_id ? tab.mark.status : null;
      if (tab.origin === "agent" && kept === null) {
        await this.closeControlledTab(tab);
        continue;
      }
      if (tab.origin === "agent" && kept === "handoff") this.handedOffTabs.add(tab.browserTabId);
      this.releaseControlledTab(tab);
    }
    this.browser.setActiveTab(this.route, null);
    this.clearPendingCapabilityIntents();
    this.recordedTurnId = null;
  }

  private describeTab(browserTabId: string): BrowserUseIabTabInfo {
    const snapshot = this.browser.getTab(toIdentity(this.route, browserTabId));
    const front = this.selectedTab() ?? this.tabInFront();
    const id = tabIdOf(browserTabId);
    return {
      active: front?.browserTabId === browserTabId,
      id,
      providerTabId: browserTabId,
      sessionControlled: this.controlledTabs.has(id),
      title: snapshot?.title ?? BROWSER_NEW_TAB_TITLE,
      url: snapshot?.url ?? "about:blank",
    };
  }

  private assertNavigationAllowed(identity: BrowserSidebarTabIdentity, value: unknown): string {
    if (typeof value === "string") this.browser.assertNavigationAllowed(identity, value);
    return assertAllowedBrowserUseNavigationUrl(value);
  }

  /** A page Agents may read or work in: one on the web, from a site its person did not deny. */
  private assertPageOpenToAgents(url: string): void {
    assertWebPage(url);
    this.assertPolicyAllows("origin", url);
  }

  /** The pages the Agent works in. One its person closed meanwhile is none of them any more. */
  private tabsInControl(): ControlledBrowserUseTab[] {
    const tabs = [...this.controlledTabs.values()];
    return tabs.filter((tab) => {
      if (this.browser.isControlled(toIdentity(this.route, tab.browserTabId))) return true;
      this.forgetControlledTab(tab);
      this.endDebuggerSession(tab);
      return false;
    });
  }

  private findControlledTab(tabId: number): ControlledBrowserUseTab | null {
    return this.tabsInControl().find((tab) => tab.id === tabId) ?? null;
  }

  /** The page the Agent took last, as long as it works in it. */
  private selectedTab(): ControlledBrowserUseTab | null {
    return this.selectedTabId === null ? null : this.findControlledTab(this.selectedTabId);
  }

  private requireControlledTab(tabId: number): ControlledBrowserUseTab {
    const tab = this.findControlledTab(tabId);
    if (!tab) {
      this.requireOpenTab(tabId);
      throw new Error(`${NOT_ATTACHED}: the Agent no longer controls it`);
    }
    const identity = toIdentity(this.route, tab.browserTabId);
    const snapshot = this.browser.getTab(identity);
    const contents = this.browser.getWebContents(identity);
    this.assertNavigationAllowed(identity, contents?.getURL() || snapshot?.url || "about:blank");
    return tab;
  }

  private async waitForLiveTab(
    tab: ControlledBrowserUseTab,
    wait?: { error: string; timeoutMs: number },
  ): Promise<BrowserWebContentsLike> {
    const contents = await this.awaitLiveContents(tab, wait);
    // Control can end while a command waits, and the command must not take the page back.
    if (this.findControlledTab(tab.id) !== tab) {
      throw new Error("The Agent no longer controls this Browser tab");
    }
    return contents;
  }

  private async awaitLiveContents(
    tab: ControlledBrowserUseTab,
    wait?: { error: string; timeoutMs: number },
  ): Promise<BrowserWebContentsLike> {
    const identity = toIdentity(this.route, tab.browserTabId);
    const readReadyContents = (): BrowserWebContentsLike | null => {
      const snapshot = this.browser.getTab(identity);
      const contents = this.browser.getWebContents(identity);
      if (!snapshot || !contents || contents.isDestroyed()) return null;
      if (snapshot.webContentsId !== contents.id) return null;
      if (
        snapshot.lifecycleState !== "live-attached" &&
        snapshot.lifecycleState !== "live-detached"
      ) {
        return null;
      }
      return contents;
    };
    const existing = readReadyContents();
    if (existing) return existing;

    return await this.asyncRuntime.waitFor<BrowserWebContentsLike>(
      (succeed) => {
        const onAttached = (event: BrowserSidebarTabIdentity) => {
          if (
            event.browserConversationId !== identity.browserConversationId ||
            event.browserViewScopeId !== identity.browserViewScopeId ||
            event.browserTabId !== identity.browserTabId
          ) {
            return;
          }
          const contents = readReadyContents();
          if (!contents) return;
          succeed(contents);
        };
        const unsubscribe = this.subscribeWebviewAttached(onAttached);
        const attachedDuringSubscription = readReadyContents();
        if (attachedDuringSubscription) succeed(attachedDuringSubscription);
        return unsubscribe;
      },
      wait?.timeoutMs ?? this.pageReadyTimeoutMs,
      () => {
        throw new Error(wait?.error ?? `Timed out waiting for Browser Use tab ${tab.id}`);
      },
    );
  }

  /** Lets the Agent work in a page's debugger session, and hands it what the page reports there. */
  private enterDebugger(tab: ControlledBrowserUseTab, contents: BrowserWebContentsLike): void {
    const debuggerPort = contents.debugger;
    if (!debuggerPort) throw new Error("Browser debugger is unavailable");
    if (!debuggerPort.isAttached()) debuggerPort.attach("1.3");
    if (this.debuggedPages.get(tab.id)?.contents === contents) return;
    this.forgetDebugger(tab);
    const listener = (_event: unknown, method: unknown, params: unknown, sessionId: unknown) => {
      if (typeof method !== "string") return;
      const normalizedSessionId =
        typeof sessionId === "string" && sessionId.length > 0 ? sessionId : undefined;
      if (
        method === "Target.attachedToTarget" &&
        isRecord(params) &&
        typeof params.sessionId === "string" &&
        isRecord(params.targetInfo) &&
        typeof params.targetInfo.targetId === "string"
      ) {
        this.rememberDebuggerTargetSession(tab, params.targetInfo.targetId, params.sessionId);
      } else if (
        method === "Target.detachedFromTarget" &&
        isRecord(params) &&
        typeof params.sessionId === "string"
      ) {
        this.forgetDebuggerTargetSession(params.sessionId);
      }
      const event: BrowserUseCdpEvent = {
        source: {
          tabId: tab.id,
          ...(normalizedSessionId ? { sessionId: normalizedSessionId } : {}),
          ...(normalizedSessionId && this.debuggerTargetIdsBySessionId.has(normalizedSessionId)
            ? {
                targetId: this.debuggerTargetIdsBySessionId.get(normalizedSessionId),
              }
            : {}),
        },
        method,
        ...(isRecord(params) ? { params } : {}),
      };
      this.notifyClient({ method: "onCDPEvent", params: event });
    };
    debuggerPort.on?.("message", listener);
    this.debuggedPages.set(tab.id, {
      contents,
      stopListening: () => debuggerPort.removeListener?.("message", listener),
    });
  }

  /**
   * The debugger session the Agent works in. What its client set up when it attached lives there, so
   * a command never starts a session of its own: the client attaches first, and again after an end.
   */
  private requireDebugger(
    tab: ControlledBrowserUseTab,
    contents: BrowserWebContentsLike,
  ): NonNullable<BrowserWebContentsLike["debugger"]> {
    const debuggerPort = contents.debugger;
    if (this.debuggedPages.get(tab.id)?.contents !== contents || !debuggerPort?.isAttached()) {
      throw new Error(NOT_ATTACHED);
    }
    return debuggerPort;
  }

  private forgetDebugger(tab: ControlledBrowserUseTab): BrowserWebContentsLike | null {
    const debugged = this.debuggedPages.get(tab.id);
    if (!debugged) return null;
    this.debuggedPages.delete(tab.id);
    this.forgetDebuggerTargetSessionsForTab(tab.id);
    debugged.stopListening();
    return debugged.contents;
  }

  /** The Agent works in a page's debugger session no more, whoever ended that, and its client learns so. */
  private endDebuggerSession(tab: ControlledBrowserUseTab): BrowserWebContentsLike | null {
    const contents = this.forgetDebugger(tab);
    if (contents) this.notifyClient({ method: "onCDPDetach", params: { tabId: tab.id } });
    return contents;
  }

  /** Ends the Agent's work in a page's debugger session, and all that it set there. */
  private leaveDebugger(tab: ControlledBrowserUseTab): void {
    const contents = this.endDebuggerSession(tab);
    if (contents) this.browser.releaseDebugger(contents);
  }

  private forgetControlledTab(tab: ControlledBrowserUseTab): void {
    this.controlledTabs.delete(tab.id);
    if (this.selectedTabId === tab.id) this.selectedTabId = null;
  }

  /** Ends control of a page and leaves the page open. */
  private releaseControlledTab(tab: ControlledBrowserUseTab): void {
    this.forgetControlledTab(tab);
    try {
      this.leaveDebugger(tab);
    } finally {
      this.browser.releaseTab(toIdentity(this.route, tab.browserTabId));
    }
  }

  private async applyPendingCapabilityIntents(tab: ControlledBrowserUseTab): Promise<void> {
    const viewport = this.pendingViewport;
    this.pendingViewport = null;
    if (viewport) await this.applyViewport(tab, viewport);
    if (!this.pendingVisibility) return;
    this.pendingVisibility = false;
    this.browser.setVisible(this.route, tab.browserTabId, true);
  }

  private async applyViewport(
    tab: ControlledBrowserUseTab,
    viewport: BrowserSidebarViewport,
  ): Promise<void> {
    const identity = toIdentity(this.route, tab.browserTabId);
    this.browser.setViewport({
      ...identity,
      viewportSize: {
        width: viewport.width,
        height: viewport.height,
      },
    });
    await this.applyCommand({
      type: "set-viewport",
      ...identity,
      viewport,
    });
  }

  private clearPendingCapabilityIntents(): void {
    this.pendingVisibility = false;
    this.pendingViewport = null;
  }

  private async closeControlledTab(tab: ControlledBrowserUseTab): Promise<void> {
    const identity = toIdentity(this.route, tab.browserTabId);
    const result = await this.applyCommand({ type: "close-tab", ...identity });
    if (!result.ok) throw new Error(result.message);
    this.forgetControlledTab(tab);
    this.endDebuggerSession(tab);
  }

  private topLevelTargetId(tab: ControlledBrowserUseTab): string {
    return `browser-use-iab-tab:${tab.id}`;
  }

  private debuggerSessionIdForTarget(
    tab: ControlledBrowserUseTab,
    targetId: string,
  ): string | undefined {
    return this.debuggerTargetSessionsByTabId.get(tab.id)?.get(targetId);
  }

  private rememberDebuggerTargetSession(
    tab: ControlledBrowserUseTab,
    targetId: string,
    sessionId: string,
  ): void {
    const sessions = this.debuggerTargetSessionsByTabId.get(tab.id) ?? new Map();
    sessions.set(targetId, sessionId);
    this.debuggerTargetSessionsByTabId.set(tab.id, sessions);
    this.debuggerTargetIdsBySessionId.set(sessionId, targetId);
  }

  private forgetDebuggerTargetSession(sessionId: string): void {
    this.debuggerTargetIdsBySessionId.delete(sessionId);
    for (const sessions of this.debuggerTargetSessionsByTabId.values()) {
      for (const [targetId, candidateSessionId] of sessions) {
        if (candidateSessionId === sessionId) sessions.delete(targetId);
      }
    }
  }

  private forgetDebuggerTargetSessionsForTab(tabId: number): void {
    const sessions = this.debuggerTargetSessionsByTabId.get(tabId);
    if (!sessions) return;
    for (const sessionId of sessions.values()) {
      this.debuggerTargetIdsBySessionId.delete(sessionId);
    }
    this.debuggerTargetSessionsByTabId.delete(tabId);
  }

  private async getTargetInfos(
    tab: ControlledBrowserUseTab,
  ): Promise<{ targetInfos: Array<Record<string, unknown>> }> {
    const topLevelTargets = this.tabsInControl().map((candidate) => {
      const { title, url } = this.describeTab(candidate.browserTabId);
      return {
        attached: this.debuggedPages.has(candidate.id),
        browserContextId: this.route.codexSessionId,
        canAccessOpener: false,
        targetId: this.topLevelTargetId(candidate),
        title,
        type: "page",
        url,
        tabId: candidate.id,
      };
    });
    const contents = await this.waitForLiveTab(tab);
    const raw = await contents.debugger?.sendCommand("Target.getTargets", {});
    const frameTargets =
      isRecord(raw) && Array.isArray(raw.targetInfos)
        ? raw.targetInfos.flatMap((entry): Array<Record<string, unknown>> =>
            isRecord(entry) && entry.type === "iframe" ? [{ ...entry, tabId: tab.id }] : [],
          )
        : [];
    return { targetInfos: [...topLevelTargets, ...frameTargets] };
  }

  private async waitForCaptureSurface(
    debuggerPort: NonNullable<BrowserWebContentsLike["debugger"]>,
    target: { height: number; width: number } | null,
    screenshotDeadline: number,
  ): Promise<ReturnType<typeof readCaptureViewport>> {
    const deadline = Math.min(
      screenshotDeadline,
      (await this.asyncRuntime.now()) + CAPTURE_SURFACE_READY_TIMEOUT_MS,
    );
    let viewport: ReturnType<typeof readCaptureViewport> = null;
    for (
      let remaining = deadline - (await this.asyncRuntime.now());
      remaining > 0;
      remaining = deadline - (await this.asyncRuntime.now())
    ) {
      try {
        const metrics = await this.asyncRuntime.deadline(
          () => debuggerPort.sendCommand("Page.getLayoutMetrics", {}),
          remaining,
          "The Browser tab did not report its viewport",
        );
        viewport = readCaptureViewport(metrics);
        if (
          viewport &&
          (!target || (viewport.width >= target.width && viewport.height >= target.height))
        ) {
          return viewport;
        }
      } catch {
        return viewport;
      }
      await this.asyncRuntime.sleep(Math.min(remaining, CAPTURE_SURFACE_POLL_INTERVAL_MS));
    }
    // Chromium can capture beyond the viewport without an exact-size surface.
    return viewport;
  }
}

export const makeBrowserUseIabApi = (
  options: BrowserUseIabApiOptions,
): Effect.Effect<BrowserUseIabApi, never, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.sync(() => new BrowserUseIabApiState(options)),
    (api) =>
      Effect.sync(() => api.release()).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Browser Use IAB release failed").pipe(Effect.annotateLogs({ cause })),
        ),
      ),
  );
