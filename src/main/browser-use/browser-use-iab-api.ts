import { createHash, randomUUID } from "node:crypto";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import { z } from "zod";
import {
  type BrowserSidebarOpenNewTabRequest,
  type BrowserSidebarTabIdentity,
  type BrowserSidebarTabSnapshot,
  type BrowserSidebarCommand,
  type BrowserSidebarCommandResult,
} from "../../shared/browser-sidebar";
import {
  clampBrowserPageSize,
  type BrowserPageSize,
} from "../../shared/browser/browser-page-viewport";
import { BROWSER_NEW_TAB_TITLE } from "../../shared/browser-url";
import type { BrowserUsePolicyResource } from "../../shared/browser-use-policy";
import { isBrowserUseNavigationUrl } from "../../shared/browser-url-policy";
import type { BrowserAutomationHost } from "../browser-application/BrowserApplication";
import { readCommittedPageUrl } from "../browser/browser-committed-page";
import {
  BROWSER_PAGE_NOT_DRAWN,
  readBrowserPageView,
  type BrowserPagePictureRequest,
} from "../browser/browser-page-pictures";
import type { BrowserWebContentsLike } from "../platform/electron/BrowserElectronPlatform";
import type { NativeImage } from "../platform/electron/ElectronPictures";
import { alignFrameBox } from "./browser-use-frame-box";
import { BrowserUseFrameSessions } from "./browser-use-frame-sessions";
import { BrowserUseInput, readPageInput } from "./browser-use-input";
import { evaluatePageScript, returnPageClipboard } from "./browser-use-page-clipboard";
import { readBrowserPage, type BrowserPageReading } from "./browser-use-page-reading";
import { captureScreenshot, takeFirstFrame, type PicturedPage } from "./browser-use-pictures";
import type { BrowserUsePolicyReader } from "./browser-use-policy-store";

import {
  BROWSER_CONNECTIONS_COMMAND,
  type BrowserConnectionFacts,
} from "./chrome/browser-connection-facts";

const DEFAULT_CDP_COMMAND_TIMEOUT_MS = 20_000;
const DEFAULT_PAGE_READY_TIMEOUT_MS = 15_000;
const DEFAULT_CURSOR_ARRIVAL_TIMEOUT_MS = 1_500;
/** How long the browser client waits for a picture, by the command it asks for one with. */
const PICTURE_TIMEOUTS_MS = new Map([
  ["Page.captureScreenshot", 5_000],
  ["Page.startScreencast", 2_000],
]);
/**
 * The answer to a command for an open page the Agent is not attached to. The browser client knows it
 * by its first words: it attaches to the page, sets up its session there and repeats the command.
 */
const NOT_ATTACHED = "Debugger is not attached to this Browser tab";

/** The answer for a node that the scripts it was asked for in cannot reach. */
const UnreachableNodeSchema = z.object({ object: z.object({ subtype: z.literal("null") }) });

const BrowserUseSessionParamsSchema = z
  .object({
    session_id: z.string().trim().min(1).max(512),
    session_context: z.enum(["live", "cached"]).optional(),
  })
  .passthrough();

const BrowserUseTabIdSchema = z.number().int().positive();
/** The client names a frame by its session or its target, or by both where it answers an event of it. */
const BrowserUseTargetSchema = z
  .object({
    tabId: BrowserUseTabIdSchema,
    sessionId: z.string().trim().min(1).max(512).optional(),
    targetId: z.string().trim().min(1).max(512).optional(),
  })
  .strict();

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
  takePicture: (
    identity: BrowserSidebarTabIdentity,
    request: BrowserPagePictureRequest,
  ) => Promise<NativeImage>;
}

export interface BrowserUseIabAsyncRuntime {
  readonly deadline: <A>(
    task: (signal: AbortSignal) => Promise<A>,
    timeoutMs: number,
    timeoutMessage: string,
  ) => Promise<A>;
  readonly now: () => Promise<number>;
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
  /** What the Agent keeps a page of its own for, past the end of the Turn. */
  mark: "handoff" | "deliverable" | null;
  /** Whose page it is: the Agent's own closes with the Turn, its person's stays. */
  origin: "agent" | "user";
  /** The address it opens at, until its page is there to tell. */
  url: string;
}

interface CdpCommand {
  readonly method: string;
  readonly commandParams?: Record<string, unknown> | undefined;
}

type BrowserDebugger = NonNullable<BrowserWebContentsLike["debugger"]>;

interface DebuggedPage {
  readonly contents: BrowserWebContentsLike;
  readonly debugger: BrowserDebugger;
  readonly frames: BrowserUseFrameSessions;
  readonly input: BrowserUseInput;
  readonly stopListening: () => void;
  /** A screencast that the client has the first frame of, and Chromium has not started. */
  opening: { readonly id: number; readonly start: CdpCommand } | null;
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
  /**
   * Ends control of every page at once and closes the Agent's own, except for those it keeps. No page
   * can hold that up, however long a command still runs in it.
   */
  readonly turnEnded: () => Promise<void>;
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
  private readonly cursorArrivalTimeoutMs: number;
  /** The pages whose debugger session the Agent works in, by tab. */
  private readonly debuggedPages = new Map<number, DebuggedPage>();
  private readonly expressionCache = new Map<string, string>();
  private readonly grantDownload: NonNullable<BrowserUseIabApiOptions["grantDownload"]>;
  private readonly clientListeners = new Set<ClientListener>();
  private readonly cursorArrivalWaiters = new Map<number, () => void>();
  private readonly pageReadyTimeoutMs: number;
  private readonly policyStore: BrowserUsePolicyReader | null;
  private readonly route: BrowserUseRoute;
  private readonly subscribeWebviewAttached: BrowserUseIabApiOptions["subscribeWebviewAttached"];
  private readonly takePicture: BrowserUseIabApiOptions["takePicture"];
  /** The Agent's own pages it kept for a later Turn: one that works in them finishes them. */
  private readonly handedOffTabs = new Set<string>();
  private nextCursorMoveSequence = 1;
  /** Chromium numbers its screencasts upwards from 1, and the client knows each by its number. */
  private nextScreencastId = -1;
  private pendingVisibility = false;
  /** The size the Agent asked its browser for. Every page it works in is held at it. */
  private viewportSize: BrowserPageSize | null = null;
  private selectedTabId: number | null = null;
  private disposed = false;
  private readonly stopHearingPages: () => void;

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
    this.takePicture = options.takePicture;
    const stops = [
      this.browser.subscribeNavigationBlocked((event) => {
        const tab = this.controlledTabOf(event);
        if (tab) this.notifyNavigationBlocked(tab, event);
      }),
      this.browser.offerNewTabs((request) => this.takeNewTab(request)),
    ];
    this.stopHearingPages = () => {
      for (const stop of stops) stop();
    };
  }

  private controlledTabOf(page: BrowserSidebarTabIdentity): ControlledBrowserUseTab | null {
    if (
      page.browserConversationId !== this.route.browserConversationId ||
      page.browserViewScopeId !== this.route.browserViewScopeId
    )
      return null;
    return this.findControlledTab(tabIdOf(page.browserTabId));
  }

  private notifyNavigationBlocked(
    tab: ControlledBrowserUseTab,
    { errorText, resourceType, url }: { errorText: string; resourceType: string; url: string },
  ): void {
    this.notifyClient({
      method: "onCDPEvent",
      params: {
        method: "Page.navigationBlocked",
        params: { errorText, resourceType, url },
        source: { tabId: tab.id },
      },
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
    if (method === "turnEnded") {
      this.requireSession(rawParams);
      return await this.turnEnded();
    }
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
    this.resetCapabilities();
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
      this.stopHearingPages();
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
    this.requireSession(rawParams);
    const tab = this.openTab("agent", "about:blank");
    this.selectTab(tab);
    await this.waitForLiveTab(tab);
    return this.describeTab(tab.browserTabId);
  }

  /**
   * A page the Agent works in opens another one, which the Agent then works in too. It belongs to
   * whoever the first page belongs to, and the window shows it beside that one where it shows it.
   */
  private takeNewTab(request: BrowserSidebarOpenNewTabRequest): boolean {
    const opener = this.controlledTabOf(request);
    if (!opener) return false;
    const { background, url } = request;
    const errorText = this.policyRefusal("origin", url);
    if (errorText) {
      this.notifyNavigationBlocked(opener, { errorText, resourceType: "mainFrame", url });
      return true;
    }
    const tab = this.openTab(opener.origin, url);
    if (!background) this.selectTab(tab);
    this.browser.openNewTab({ ...request, openedTabId: tab.browserTabId });
    return true;
  }

  private openTab(origin: ControlledBrowserUseTab["origin"], url: string): ControlledBrowserUseTab {
    return this.takeTab(`browser-use:${randomUUID()}`, origin, {
      title: BROWSER_NEW_TAB_TITLE,
      url,
      webContentsId: null,
    });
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
    const tab = this.takeTab(browserTabId, origin, snapshot);
    this.handedOffTabs.delete(browserTabId);
    this.selectTab(tab);
    if (this.viewportSize) await this.applyViewportSize(tab);
    return tab;
  }

  /** From here to the end of the Turn the Agent controls a page, at the size it asked for. */
  private takeTab(
    browserTabId: string,
    origin: ControlledBrowserUseTab["origin"],
    snapshot: Pick<BrowserSidebarTabSnapshot, "title" | "url" | "webContentsId">,
  ): ControlledBrowserUseTab {
    const tab: ControlledBrowserUseTab = {
      browserTabId,
      id: tabIdOf(browserTabId),
      mark: null,
      origin,
      url: snapshot.url,
    };
    this.browser.upsertTab({
      ...toIdentity(this.route, browserTabId),
      codexSessionId: this.route.codexSessionId,
      projectId: this.route.projectId,
      title: snapshot.title,
      url: snapshot.url,
      webContentsId: snapshot.webContentsId,
      viewportSize: this.viewportSize,
      updatedAt: Date.now(),
    });
    this.controlledTabs.set(tab.id, tab);
    return tab;
  }

  private selectTab(tab: ControlledBrowserUseTab): void {
    this.selectedTabId = tab.id;
    this.browser.setActiveTab(this.route, tab.browserTabId);
    if (!this.pendingVisibility) return;
    this.pendingVisibility = false;
    this.browser.setVisible(this.route, tab.browserTabId, true);
  }

  focusControlledTab(tabId: number): boolean {
    const tab = this.requireControlledTab(tabId);
    this.pendingVisibility = true;
    this.selectTab(tab);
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
  }

  /** The Agent is about to work in a page, so from here to the end of the Turn it controls it. */
  private async attach(rawParams: unknown): Promise<void> {
    const params = BrowserUseTabParamsSchema.parse(rawParams);
    this.requireSession(params);
    const tab = this.findControlledTab(params.tabId)
      ? this.requireControlledTab(params.tabId)
      : await this.takeOpenTab(params.tabId);
    this.enterDebugger(tab, await this.waitForLiveTab(tab));
  }

  private detach(rawParams: unknown): void {
    const params = BrowserUseTabParamsSchema.parse(rawParams);
    this.requireSession(params);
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
    const { frames } = this.requireDebuggedPage(tab, await this.waitForLiveTab(tab));
    await frames.open(params.targetId);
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
    await this.debuggedPages.get(tab.id)?.frames.close(params.targetId);
  }

  private async executeCdp(rawParams: unknown): Promise<unknown> {
    const params = BrowserUseCdpParamsSchema.parse(rawParams);
    this.requireSession(params);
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
          ? this.debuggedPages.get(tab.id)?.frames.targetOf(params.target.sessionId)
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
    const pictureTimeoutMs = this.pictureTimeoutMs(params.method, params.timeoutMs);
    const pictureDeadline =
      pictureTimeoutMs === null ? null : (await this.asyncRuntime.now()) + pictureTimeoutMs;
    const contents = await this.waitForLiveTab(
      tab,
      pictureTimeoutMs === null
        ? undefined
        : {
            timeoutMs: Math.min(pictureTimeoutMs, this.pageReadyTimeoutMs),
            error:
              "The Browser tab is still attaching. Retry the screenshot when the tab is ready.",
          },
    );
    const { debugger: debuggerPort, frames, input } = this.requireDebuggedPage(tab, contents);
    if (params.method === "Page.reload") {
      // Chromium answers a guest's Page.reload, from the page or any of its frames, by
      // reloading the outermost page: the whole app window, with every chat and Browser tab
      // in it. The page's own reload is the same request scoped to this tab.
      const result = await this.applyCommand({
        type: "reload",
        ...toIdentity(this.route, tab.browserTabId),
        ignoreCache: params.commandParams?.ignoreCache === true,
      });
      if (!result.ok) throw new Error(result.message);
      return {};
    }
    const targetSessionId =
      params.target.sessionId ??
      (params.target.targetId && params.target.targetId !== this.topLevelTargetId(tab)
        ? frames.sessionOf(params.target.targetId)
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
        () => frames.send("Page.getNavigationHistory", undefined, targetSessionId),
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
    const notePress = () => this.browser.notePress(toIdentity(this.route, tab.browserTabId));
    const perform = (method: string, args: unknown) => {
      const wanted = readPageInput(method, args);
      if (wanted.kind === "press" || wanted.kind === "keydown") notePress();
      return this.asyncRuntime.deadline(
        (signal) => input.perform(wanted, targetSessionId, signal),
        this.cdpCommandTimeoutMs,
        `The page did not take ${method} in time`,
      );
    };
    if (params.method.startsWith("Input.")) {
      await perform(params.method, params.commandParams);
      return {};
    }
    if (pictureDeadline !== null && !targetSessionId) {
      const page = this.picturedPage(tab, debuggerPort, pictureDeadline);
      if (params.method === "Page.captureScreenshot") {
        return await captureScreenshot(page, params.commandParams);
      }
      await this.openScreencast(tab, page, params);
      return {};
    }
    const command = targetSessionId ? params : this.continueScreencast(tab, params);
    if (!command) return {};
    if (command.commandParams?.userGesture === true) notePress();
    const send = (
      method: string,
      commandParams: CdpCommand["commandParams"],
      sessionId = targetSessionId,
    ) =>
      this.asyncRuntime.deadline(
        () => frames.send(method, commandParams, sessionId),
        this.cdpCommandTimeoutMs,
        `Timed out executing Browser Use CDP command ${method}`,
      );
    if (command.method === "Runtime.evaluate" && command.commandParams && !targetSessionId) {
      return await evaluatePageScript(
        command.commandParams,
        (params) => send(command.method, params),
        (text) => perform("Input.insertText", { text }),
      );
    }
    const answer = await send(command.method, command.commandParams);
    if (command.method === "DOM.getBoxModel") {
      const sessionOf = (frameId: string) => frames.sessionOf(frameId);
      return await alignFrameBox(answer, command.commandParams, { send, sessionOf });
    }
    if (command.method !== "DOM.resolveNode" || !UnreachableNodeSchema.safeParse(answer).success) {
      return answer;
    }
    // The client follows the focus into a frame from the scripts of the page around it. They cannot
    // reach the document of another origin, but its own scripts can.
    const { executionContextId: _ofThePage, ...node } = command.commandParams ?? {};
    return await send(command.method, node);
  }

  /**
   * Answers the client's Page.startScreencast with a frame. The client takes most of its pictures
   * this way and ends the screencast with the first one, so Chromium starts when it asks for more.
   */
  private async openScreencast(
    tab: ControlledBrowserUseTab,
    page: PicturedPage,
    { method, commandParams }: CdpCommand,
  ): Promise<void> {
    const opened = await takeFirstFrame(page, commandParams);
    const id = this.nextScreencastId--;
    const debugged = this.debuggedPages.get(tab.id);
    if (debugged) {
      debugged.opening = { id, start: { method, commandParams: opened.commandParams } };
    }
    this.notifyClient({
      method: "onCDPEvent",
      params: {
        method: "Page.screencastFrame",
        params: { ...opened.frame, sessionId: id },
        source: { tabId: tab.id },
      },
    });
  }

  /** What Chromium has to do for a command, given that a screencast may only have its first frame. */
  private continueScreencast(tab: ControlledBrowserUseTab, command: CdpCommand): CdpCommand | null {
    const debugged = this.debuggedPages.get(tab.id);
    const opening = debugged?.opening;
    if (!opening) return command;
    if (command.method === "Page.stopScreencast") {
      debugged.opening = null;
      return null;
    }
    // The client asks for the next frame by saying that it has this one.
    if (
      command.method !== "Page.screencastFrameAck" ||
      command.commandParams?.sessionId !== opening.id
    ) {
      return command;
    }
    debugged.opening = null;
    return opening.start;
  }

  /** How long a command may take that asks for a picture. Null for any other. */
  private pictureTimeoutMs(method: string, requested: unknown): number | null {
    const usual = PICTURE_TIMEOUTS_MS.get(method);
    if (usual === undefined) return null;
    const wanted = typeof requested === "number" && requested > 0 ? requested : usual;
    return Math.min(this.cdpCommandTimeoutMs, wanted);
  }

  /** A page as its pictures are taken, all within one deadline. */
  private picturedPage(
    tab: ControlledBrowserUseTab,
    debuggerPort: BrowserDebugger,
    deadline: number,
  ): PicturedPage {
    const timeLeft = async () => Math.max(1, deadline - (await this.asyncRuntime.now()));
    return {
      readView: async () =>
        await this.asyncRuntime.deadline(
          () => readBrowserPageView(debuggerPort),
          await timeLeft(),
          BROWSER_PAGE_NOT_DRAWN,
        ),
      take: async (request) =>
        await this.takePicture(toIdentity(this.route, tab.browserTabId), {
          ...request,
          withinMs: await timeLeft(),
        }),
    };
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
      await this.setViewportSize(clampBrowserPageSize({ width, height }));
      return {};
    }
    if (type === "browser_viewport_reset") {
      await this.setViewportSize(null);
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
    const tab = this.requireControlledTab(params.tabId);
    this.assertPolicyAllows("download", params.url);
    const identity = toIdentity(this.route, tab.browserTabId);
    const contents = this.browser.getWebContents(identity);
    if (!contents || contents.isDestroyed()) throw new Error("Browser Use page is not available");
    this.grantDownload({ ...identity, webContentsId: contents.id }, params.url, 10_000);
  }

  /** What to answer when the person's Browser policy denies Agents something. Null when it does not. */
  private policyRefusal(resource: BrowserUsePolicyResource, url: string): string | null {
    return this.policyStore?.isExplicitlyDenied(resource, url)
      ? `Browser Use rejected this ${resource} action because the origin is denied by Browser policy`
      : null;
  }

  private assertPolicyAllows(resource: BrowserUsePolicyResource, url: string): void {
    const refusal = this.policyRefusal(resource, url);
    if (refusal) throw new Error(refusal);
  }

  private markTab(rawParams: unknown): void {
    const params = BrowserUseTabParamsSchema.extend({
      status: z.enum(["handoff", "deliverable"]),
    })
      .passthrough()
      .parse(rawParams);
    this.requireSession(params);
    const { browserTabId } = this.requireOpenTab(params.tabId);
    const tab = this.findControlledTab(params.tabId);
    // A page the Agent does not work in stays open anyway.
    if (tab) tab.mark = params.status;
    else if (params.status === "deliverable") this.handedOffTabs.delete(browserTabId);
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

  async turnEnded(): Promise<void> {
    const own = this.tabsInControl().filter((tab) => tab.origin === "agent");
    for (const tab of own) if (tab.mark === "handoff") this.handedOffTabs.add(tab.browserTabId);
    const closed = Promise.all(
      own.filter((tab) => tab.mark === null).map((tab) => this.closeControlledTab(tab)),
    );
    try {
      this.releaseSessionControl();
    } finally {
      await closed;
    }
  }

  private describeTab(browserTabId: string): BrowserUseIabTabInfo {
    const snapshot = this.browser.getTab(toIdentity(this.route, browserTabId));
    const front = this.selectedTab() ?? this.tabInFront();
    const id = tabIdOf(browserTabId);
    const controlled = this.controlledTabs.get(id);
    return {
      active: front?.browserTabId === browserTabId,
      id,
      providerTabId: browserTabId,
      sessionControlled: controlled !== undefined,
      title: snapshot?.title ?? BROWSER_NEW_TAB_TITLE,
      url: snapshot?.url ?? controlled?.url ?? "about:blank",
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
    const { debugger: debuggerPort } = contents;
    if (!debuggerPort) throw new Error("Browser debugger is unavailable");
    if (!debuggerPort.isAttached()) debuggerPort.attach("1.3");
    if (this.debuggedPages.get(tab.id)?.contents === contents) return;
    this.forgetDebugger(tab);
    const frames = new BrowserUseFrameSessions(debuggerPort);
    const listener = (_event: unknown, method: unknown, params: unknown, sessionId: unknown) => {
      if (typeof method !== "string") return;
      frames.heed(method, params);
      const normalizedSessionId =
        typeof sessionId === "string" && sessionId.length > 0 ? sessionId : undefined;
      const targetId = frames.targetOf(normalizedSessionId);
      const event: BrowserUseCdpEvent = {
        source: {
          tabId: tab.id,
          ...(normalizedSessionId ? { sessionId: normalizedSessionId } : {}),
          ...(targetId ? { targetId } : {}),
        },
        method,
        ...(isRecord(params) ? { params } : {}),
      };
      this.notifyClient({ method: "onCDPEvent", params: event });
    };
    debuggerPort.on?.("message", listener);
    this.debuggedPages.set(tab.id, {
      contents,
      debugger: debuggerPort,
      frames,
      input: new BrowserUseInput({
        send: async (method, params, sessionId) =>
          await this.requireDebuggedPage(tab, contents).frames.send(method, params, sessionId),
        openFrame: async (frameId) =>
          await this.requireDebuggedPage(tab, contents).frames.open(frameId),
      }),
      stopListening: () => debuggerPort.removeListener?.("message", listener),
      opening: null,
    });
  }

  /**
   * The debugger session the Agent works in. What its client set up when it attached lives there, so
   * a command never starts a session of its own: the client attaches first, and again after an end.
   */
  private requireDebuggedPage(
    tab: ControlledBrowserUseTab,
    contents: BrowserWebContentsLike,
  ): DebuggedPage {
    const debugged = this.debuggedPages.get(tab.id);
    if (debugged?.contents !== contents || !debugged.debugger.isAttached()) {
      throw new Error(NOT_ATTACHED);
    }
    return debugged;
  }

  private forgetDebugger(tab: ControlledBrowserUseTab): BrowserWebContentsLike | null {
    const debugged = this.debuggedPages.get(tab.id);
    if (!debugged) return null;
    this.debuggedPages.delete(tab.id);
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
    this.debuggedPages.get(tab.id)?.input.leave();
    const contents = this.endDebuggerSession(tab);
    if (!contents) return;
    this.browser.releaseDebugger(contents);
    returnPageClipboard(contents);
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

  private async setViewportSize(size: BrowserPageSize | null): Promise<void> {
    this.viewportSize = size;
    await Promise.all(this.tabsInControl().map((tab) => this.applyViewportSize(tab)));
  }

  /** Holds a page at the size the Agent asked for. One that is stuck takes it once it goes on. */
  private async applyViewportSize(tab: ControlledBrowserUseTab): Promise<void> {
    const result = await this.applyCommand({
      type: "browser-use-set-viewport",
      ...toIdentity(this.route, tab.browserTabId),
      viewportSize: this.viewportSize,
    });
    if (!result.ok) throw new Error(result.message);
  }

  private resetCapabilities(): void {
    this.pendingVisibility = false;
    this.viewportSize = null;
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
