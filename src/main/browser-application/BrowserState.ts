import {
  guestShortcutUsesNativeIngress,
  isBrowserEditingChord,
} from "../../shared/browser/browser-workbench-shortcuts";
import type { CommandKeymapState } from "../../shared/command-keybindings";
import {
  EXECUTE_WORKBENCH_COMMAND_HOST_CHANNEL,
  type WorkbenchCommandInvocation,
} from "../../shared/workbench-commands";
import { safeSendToWebContents } from "../ipc-safe-send";
import {
  browserShortcutEvent,
  makeBrowserGuestShortcuts,
  matchBrowserGuestShortcut,
  mayRouteNativeShortcut,
  type BrowserGuestShortcutCommand,
  type BrowserGuestShortcuts,
} from "./browser-guest-shortcuts";
import { BrowserAnnotations } from "../browser/BrowserAnnotations";
import { randomUUID } from "node:crypto";
import { BrowserPageDialogs } from "../browser/BrowserPageDialogs";
import { getMainIntl } from "../i18n/main-intl";
import { noteKeyboardIn } from "../guests/guest-keyboard";
import { onGuestPress } from "../guests/guest-press";
import { installBrowserPageDialogAdapter } from "../platform/electron/BrowserPageDialogAdapter";
import type { WebContentsDestructionSubscriptions } from "../platform/electron/WebContentsDestructionSubscriptions";
import {
  BrowserSessionPermissions,
  type BrowserPermissionPage,
} from "../browser/browser-session-permissions";
import type { DurableFileError } from "../durable-file";
import { permissionOrigin, type BrowserPermissionStore } from "../browser/browser-permission-store";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import {
  BROWSER_SIDEBAR_PARTITION,
  DEFAULT_BROWSER_SIDEBAR_FIND_STATE,
  type BrowserSidebarFindState,
  isBrowserPageOnAir,
  makeBrowserSidebarConversationScopeKey,
  makeBrowserSidebarTabKey,
  type BrowserBrowsingDataClearResult,
  type BrowserBrowsingDataKind,
  type BrowserSidebarBrowserUseStateSnapshot,
  type BrowserSidebarCommand,
  type BrowserSidebarCommandResult,
  type BrowserImageAttachment,
  type BrowserSidebarDestroyWebviewRequest,
  type BrowserSidebarPhysicalHostIdentity,
  type BrowserSidebarLocalServerThumbnailRequest,
  type BrowserSidebarLocalServerThumbnailResult,
  type BrowserSidebarOpenNewTabRequest,
  type BrowserSidebarStateSnapshot,
  type BrowserSidebarTabSnapshot,
  type BrowserSidebarTabIdentity,
  type BrowserSidebarThemeVariant,
  type BrowserSidebarWebviewDestroyed,
  type BrowserUsePageClosedEvent,
  type BrowserUsePresentationRequest,
  type BrowserUsePresentationResult,
  type BrowserUseCursorState,
  type BrowserUseTabState,
} from "../../shared/browser-sidebar";
import {
  DEFAULT_BROWSER_DEVICE_TOOLBAR,
  effectiveBrowserDeviceToolbar,
  resolveBrowserPageViewport,
  type BrowserPageViewport,
} from "../../shared/browser/browser-page-viewport";
import {
  DEFAULT_BROWSER_PAGE_ZOOM,
  resolveBrowserPageZoom,
  type BrowserPageZoom,
} from "../../shared/browser/browser-page-zoom";
import { isBlankBrowserUrl } from "../../shared/browser-url";
import type { BrowserDownloadRecord } from "../../shared/browser-download";
import type { BrowserDownloadDoneStatus } from "../browser/browser-download-service";
import {
  isExternalAppUrl,
  isExternallyOpenableUrl,
  isErrorPageExternalUrl,
  isHttpUrl,
  isLocalUrl,
  isBrowserUseNavigationUrl,
} from "../../shared/browser-url-policy";
import { readCommittedPageUrl } from "../browser/browser-committed-page";
import { type BrowserPageRuntime, type BrowserSerializedPage } from "../browser/browser-page-store";
import { type BrowserRuntimeRegistry } from "../browser/browser-runtime-registry";
import type { BrowserWebContentsListenerRuntime } from "../browser/BrowserWebContentsListenerRuntime";
import { selectBrowserTabsToSuspend } from "../browser/browser-tab-budget";
import { BrowserPageDevices } from "../browser/browser-page-devices";
import { BrowserPagePictures } from "../browser/browser-page-pictures";
import { BrowserPagePresses } from "../browser/browser-page-presses";
import {
  BrowserPageSearches,
  type BrowserPageSearchOptions,
} from "../browser/browser-page-searches";
import { BrowserPageSounds } from "../browser/browser-page-sounds";
import type { BrowserSiteZooms } from "../browser/browser-site-zoom-store";
import { type BrowserPageEmulationRuntime } from "../browser/browser-page-emulation";
import type { BrowserHistoryRuntime } from "../browser/browser-history-store";
import { getLogger, type BackendLogger } from "../logging/logger";
import {
  buildBrowserContextMenuTemplate,
  type BrowserContextMenuParams,
} from "../browser/browser-context-menu";
import { BrowserPageMedia } from "../browser/browser-page-media";
import type { TemporaryAssetsService } from "../local-store/assets";
import type { BrowserSidebarEventPublisher } from "../browser/BrowserSidebarEventHub";
import type { SiteStatusPolicyRuntime } from "../browser-use/site-status-policy-service";
import type {
  BrowserElectronPlatform,
  BrowserWebContentsLike,
} from "../platform/electron/BrowserElectronPlatform";
import type { ElectronPrivacy, ElectronPrivacyError } from "../platform/electron/ElectronPrivacy";

type BrowserUseCommand = Extract<
  BrowserSidebarCommand,
  {
    type:
      | "browser-use-upsert-tab"
      | "browser-use-release-tab"
      | "browser-use-resolve-presentation"
      | "browser-use-set-active-tab"
      | "browser-use-set-cursor";
  }
>;

interface BrowserStateDeps {
  rendererDestruction?: Pick<WebContentsDestructionSubscriptions["Service"], "subscribe">;
  permissionStore?: BrowserPermissionStore;
  clipboard: Pick<
    import("../platform/electron/ElectronClipboard").ElectronClipboardPort,
    "writeImage" | "writeText"
  >;
  events: BrowserSidebarEventPublisher;
  runtimeRegistry: BrowserRuntimeRegistry;
  webContentsListeners: BrowserWebContentsListenerRuntime;
  electron: BrowserElectronPlatform;
  privacy: ElectronPrivacy["Service"];
  logger?: Pick<BackendLogger, "debug" | "info" | "warn">;
  pageStore?: BrowserPageRuntime;
  historyStore?: Pick<BrowserHistoryRuntime, "clear" | "record">;
  siteZooms: BrowserSiteZooms;
  pageEmulation: BrowserPageEmulationRuntime;
  fork: (effect: Effect.Effect<void>) => void;
  siteStatus: SiteStatusPolicyRuntime;
  saveBrowserImage: TemporaryAssetsService["saveUploadedImage"];
}

export type BrowserLocalServerThumbnailAdmission =
  | {
      readonly _tag: "Allowed";
      readonly url: string;
    }
  | {
      readonly _tag: "Denied";
      readonly result: BrowserSidebarLocalServerThumbnailResult;
    };

interface BrowserStateCommandContext {
  browserViewScopeId?: string;
  ownerWebContentsId?: number;
}

class BrowserStateOperationError extends Schema.TaggedError<BrowserStateOperationError>()(
  "BrowserStateOperationError",
  { operation: Schema.String, cause: Schema.Defect() },
) {}

const tryPlatformPromise = <A>(
  operation: string,
  evaluate: () => PromiseLike<A>,
): Effect.Effect<A, BrowserStateOperationError> =>
  Effect.tryPromise({
    try: async () => await evaluate(),
    catch: (cause) => new BrowserStateOperationError({ operation, cause }),
  });

interface BrowserUseCapturedRoute {
  browserConversationId: string;
  browserViewScopeId: string;
  codexSessionId: string;
  ownerWebContentsId: number;
  projectId: string | null;
}

interface PendingBrowserUsePresentation {
  request: BrowserUsePresentationRequest;
  expiresAt: number;
}

export interface BrowserNavigationBlockedEvent extends BrowserSidebarTabIdentity {
  readonly errorText: string;
  readonly resourceType: string;
  readonly url: string;
}

interface BrowserNavigation {
  url: string;
  phase: "requested" | "started" | "committed" | "failed" | "stopped";
}

const sameDestination = (a: string, b: string) =>
  a === b || (URL.canParse(a) && URL.canParse(b) && new URL(a).href === new URL(b).href);

/** The address left for Reload after a navigation settles, even if no page arrived. */
const settledAddress = (tab: BrowserSidebarTabSnapshot, shown: string) =>
  tab.failure?.failedUrl ?? (isBlankBrowserUrl(shown) ? tab.url : shown);

const directBrowserUrl = (value: string | null | undefined): string => value || "about:blank";
/** Done once a page has arrived. All that belongs to it can take much longer. */
const arrivalOf = (contents: BrowserWebContentsLike): Effect.Effect<void> =>
  Effect.callback((resume) => {
    const arrived = () => resume(Effect.void);
    contents.once("did-navigate", arrived);
    return Effect.sync(() => contents.removeListener("did-navigate", arrived));
  });

/** A search whose page has not answered yet, or none without words to search for. */
const awaitedFindState = (query: string): BrowserSidebarFindState =>
  query ? { ...DEFAULT_BROWSER_SIDEBAR_FIND_STATE, query } : DEFAULT_BROWSER_SIDEBAR_FIND_STATE;
const browserUseNavigationError = (url: string): string =>
  `Blocked browser navigation by Browser Use URL policy: ${url}`;

function isBrowserUseSubframeExemption(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "data:" ||
      (url.protocol === "about:" && ["blank", "srcdoc"].includes(url.pathname))
    );
  } catch {
    return false;
  }
}

function browserChromeSurface(value: string): "downloads" | "history" | null {
  try {
    const url = new URL(value.replace(/^chrome:\/{0,3}/i, "chrome://"));
    if (url.protocol !== "chrome:" || url.username || url.password || url.port) return null;
    const host = decodeURIComponent(url.hostname).toLowerCase();
    return host === "downloads" || host === "history" ? host : null;
  } catch {
    return null;
  }
}

const BROWSER_USE_PRESENTATION_TIMEOUT_MS = 15_000;

/** Outlasts the Undo a person is offered when they archive a chat. */
const ARCHIVE_UNDO_WINDOW = "10 seconds";

/** What a page does once nothing of it runs. */
const PAGE_AT_REST = {
  stoppedBeforeFirstPage: false,
  audible: false,
  devicesInUse: [],
  mediaActive: false,
} satisfies Partial<BrowserSidebarTabSnapshot>;

function browserIdentity(input: BrowserSidebarTabIdentity): BrowserSidebarTabIdentity {
  return {
    browserConversationId: input.browserConversationId,
    browserViewScopeId: input.browserViewScopeId,
    browserTabId: input.browserTabId,
  };
}

function browserConversationScopeKey(
  input: Pick<BrowserSidebarTabIdentity, "browserConversationId" | "browserViewScopeId">,
): string {
  return makeBrowserSidebarConversationScopeKey(input);
}

function browserTabKey(input: BrowserSidebarTabIdentity): string {
  return makeBrowserSidebarTabKey(browserIdentity(input));
}

interface PendingWebviewTeardown extends BrowserSidebarTabIdentity {
  mountGeneration: number;
  reason: BrowserSidebarDestroyWebviewRequest["reason"];
  teardownId: string;
  webContentsId: number;
}

interface ActiveBrowserImageDrag extends BrowserSidebarTabIdentity {
  dragToken: string;
  guestWebContentsId: number;
  ownerWebContentsId: number;
  sourceUrl: string;
}

export class BrowserState {
  private guestShortcutKeymap: CommandKeymapState | undefined;
  private guestShortcuts: BrowserGuestShortcuts | undefined;
  private requestNewWindow: (() => void) | undefined;

  private readonly rendererDestruction: BrowserStateDeps["rendererDestruction"];
  readonly permissions: BrowserSessionPermissions;
  private readonly annotations = new Map<string, BrowserAnnotations>();
  private readonly pageDialogs = new Map<number, BrowserPageDialogs>();
  /** How many documents each page has begun, to tell what one of them asked for. */
  private readonly documentVersions = new Map<number, number>();
  private readonly presses = new BrowserPagePresses();
  private readonly tabs = new Map<string, BrowserSidebarTabSnapshot>();
  private readonly webContentsTabIds = new Map<number, string>();
  // Identity fences asynchronous completions, even when the next request has the same URL.
  private readonly navigations = new WeakMap<BrowserWebContentsLike, BrowserNavigation>();
  private readonly searches: BrowserPageSearches;
  /** Guests that were given an address and have not shown a page yet. */
  private readonly initialLoads = new Set<number>();
  /** Tabs whose address turned out to be a file, with the download that fetches it. */
  private readonly fileTabs = new Map<string, string>();
  private readonly activeImageDragsByOwnerWebContentsId = new Map<number, ActiveBrowserImageDrag>();
  private readonly pendingTeardowns = new Map<string, PendingWebviewTeardown>();
  private readonly browserUseTabs = new Map<string, BrowserUseTabState>();
  private readonly themeVariantsByViewScope = new Map<string, BrowserSidebarThemeVariant>();
  private readonly electron: BrowserElectronPlatform;
  private readonly clipboard: BrowserStateDeps["clipboard"];
  private readonly events: BrowserSidebarEventPublisher;
  private readonly contextMenuPresenter: BrowserElectronPlatform["presentContextMenu"];
  private readonly logger: Pick<BackendLogger, "debug" | "info" | "warn">;
  private readonly browserUseActiveTabIdsByConversationScope = new Map<string, string>();
  private readonly pendingBrowserUsePresentations = new Map<
    string,
    PendingBrowserUsePresentation
  >();
  private readonly browserUseCursors = new Map<string, BrowserUseCursorState>();
  private readonly invalidatedPageStorageIds = new Set<string>();
  /** Tabs whose live page has been on screen. */
  private readonly seenTabs = new Set<string>();
  /** Tabs that have been on screen. The one that came on or went off it last is at the end. */
  private readonly shownTabs = new Set<string>();
  /** How large each page shows that is on screen, 1 being its own size. */
  private readonly shownScales = new Map<string, number>();
  /** Archived chats with tabs here. One is retired once its archive can no longer be undone. */
  private readonly archivedConversations = new Map<string, { retired: boolean }>();
  private readonly sounds: BrowserPageSounds;
  private readonly devices: BrowserPageDevices;
  readonly pictures: BrowserPagePictures;
  private readonly media: BrowserPageMedia;
  private readonly pageEmulation: BrowserPageEmulationRuntime;
  private readonly runtimeRegistry: BrowserRuntimeRegistry;
  private readonly webContentsListeners: BrowserWebContentsListenerRuntime;
  private readonly saveBrowserImage: TemporaryAssetsService["saveUploadedImage"];
  private readonly siteStatus: SiteStatusPolicyRuntime;
  private pageStore: BrowserPageRuntime | null;
  private historyStore: Pick<BrowserHistoryRuntime, "clear" | "record"> | null;
  private readonly siteZooms: BrowserSiteZooms;
  private readonly fork: (effect: Effect.Effect<void>) => void;
  private teardownSequence = 0;

  constructor(deps: BrowserStateDeps) {
    this.rendererDestruction = deps.rendererDestruction;
    this.clipboard = deps.clipboard;
    this.events = deps.events;
    this.electron = deps.electron;
    this.contextMenuPresenter = deps.electron.presentContextMenu;
    this.logger = deps.logger ?? getLogger({ subsystem: "browser-sidebar" });
    this.pageStore = deps.pageStore ?? null;
    this.pageEmulation = deps.pageEmulation;
    this.fork = deps.fork;
    this.historyStore = deps.historyStore ?? null;
    this.siteZooms = deps.siteZooms;
    this.runtimeRegistry = deps.runtimeRegistry;
    this.webContentsListeners = deps.webContentsListeners;
    this.saveBrowserImage = deps.saveBrowserImage;
    this.siteStatus = deps.siteStatus;
    this.sounds = new BrowserPageSounds(deps.fork, (key) => void this.syncSound(key));
    this.searches = new BrowserPageSearches(deps.fork, (contents, forward) => {
      const key = this.webContentsTabIds.get(contents.id);
      const query = key && this.tabs.get(key)?.findState.query;
      if (key && query) this.searchPage(key, query, { forward });
    });
    this.devices = new BrowserPageDevices(deps.fork, (webContentsId, devicesInUse) => {
      const key = this.webContentsTabIds.get(webContentsId);
      if (key && this.tabs.has(key)) this.updateTab(key, { devicesInUse });
    });
    this.media = new BrowserPageMedia({
      decodeImage: deps.electron.decodeImage,
      writeImage: deps.clipboard.writeImage,
    });
    this.pictures = new BrowserPagePictures({
      pictures: deps.electron.pictures,
      capture: deps.pageEmulation.capture,
      findPage: (identity) => {
        const key = browserTabKey(identity);
        const tab = this.tabs.get(key);
        const contents = tab && this.getAttachedWebContents(tab);
        const window = contents && this.windowOf(contents);
        if (!window) return null;
        return {
          contents,
          heldSize: this.heldPageSize(tab),
          identity: browserIdentity(tab),
          shownScale: this.shownScales.get(key) ?? null,
          window,
        };
      },
      changed: ({ identity }) => {
        const tab = this.tabs.get(browserTabKey(identity));
        if (!tab) return;
        this.syncBackgroundThrottling(tab);
        this.putAwayRetiredPages(tab);
      },
    });
    this.permissions = new BrowserSessionPermissions(
      {
        findPage: (id) => this.getPermissionPage(id),
        publish: (identity, permissionPrompts) => {
          const key = browserTabKey(identity);
          if (this.tabs.has(key)) this.updateTab(key, { permissionPrompts });
        },
        followDevices: (id, origin) => {
          const contents = this.electron.webContentsFromId(id);
          return contents ? this.devices.follow(contents, origin) : Effect.succeed(false);
        },
        fork: deps.fork,
      },
      deps.privacy,
      deps.permissionStore,
    );
  }

  configureGuestShortcuts(keymap: CommandKeymapState, requestNewWindow: () => void): void {
    this.requestNewWindow = requestNewWindow;
    if (this.guestShortcutKeymap === keymap) return;
    this.guestShortcutKeymap = keymap;
    this.guestShortcuts = makeBrowserGuestShortcuts(keymap);
    for (const guestId of this.webContentsTabIds.keys()) {
      const contents = this.electron.webContentsFromId(guestId);
      if (contents) this.sendGuestShortcuts(contents);
    }
  }

  private sendGuestShortcuts(contents: BrowserWebContentsLike): void {
    if (!this.guestShortcuts) return;
    safeSendToWebContents(contents, "browser-workbench-shortcuts", [this.guestShortcuts]);
  }

  private dispatchGuestShortcut(
    contents: BrowserWebContentsLike,
    commandId: BrowserGuestShortcutCommand,
  ): boolean {
    const page = this.getPermissionPage(contents.id);
    // The native input target, or the owned preload's trusted key event, identifies the guest.
    if (!page?.presented) return false;
    if (commandId === "newWindow") {
      this.requestNewWindow?.();
      return true;
    }
    if (commandId === "navigateBack" || commandId === "navigateForward") {
      const back = commandId === "navigateBack";
      if (back && contents.canGoBack()) contents.goBack();
      if (!back && contents.canGoForward()) contents.goForward();
      return true;
    }
    const owner = this.electron.webContentsFromId(page.ownerWebContentsId);
    const invocation: WorkbenchCommandInvocation = {
      commandId,
      source: "keyboard_shortcut",
      browserTab: browserIdentity(page),
    };
    return safeSendToWebContents(owner, EXECUTE_WORKBENCH_COMMAND_HOST_CHANNEL, [invocation]);
  }

  forwardGuestPageShortcut(guestId: number, commandId: unknown, accelerator: unknown): void {
    if (typeof accelerator !== "string") return;
    const reserved = this.guestShortcuts?.reserved.find(
      (one) => one.commandId === commandId && one.bindings.includes(accelerator),
    );
    if (!reserved) return;
    const contents = this.electron.webContentsFromId(guestId);
    if (contents) this.dispatchGuestShortcut(contents, reserved.commandId);
  }

  private routeGuestInput(
    contents: BrowserWebContentsLike,
    event: Electron.Event,
    input: Electron.Input,
  ): void {
    if (this.letsGoOfSpace(contents, input)) {
      event.preventDefault();
      return;
    }
    const keyboardEvent = browserShortcutEvent(input);
    if (
      !this.guestShortcuts ||
      !mayRouteNativeShortcut(input) ||
      isBrowserEditingChord(keyboardEvent) ||
      !guestShortcutUsesNativeIngress(keyboardEvent)
    )
      return;
    const commandId = matchBrowserGuestShortcut(keyboardEvent, this.guestShortcuts);
    if (!commandId) return;
    if (input.isAutoRepeat || this.dispatchGuestShortcut(contents, commandId))
      event.preventDefault();
  }

  /**
   * Someone who annotates a page holds Space to use it in between, and may have the keyboard in a
   * frame of another site or in the page's next document when they let go. Main hears that in any
   * case. It must not keep the held key itself from the page, which does so on its own: Chromium
   * does not tell when a key comes up that the app has kept from a page.
   */
  private letsGoOfSpace(contents: BrowserWebContentsLike, input: Electron.Input): boolean {
    if (input.type !== "keyUp" || input.code !== "Space") return false;
    const key = this.webContentsTabIds.get(contents.id);
    if (!key || !this.tabs.get(key)?.annotationSuspended) return false;
    this.updateTab(key, { annotationSuspended: false });
    return true;
  }

  private getPermissionPage(webContentsId: number): BrowserPermissionPage | null {
    const ownership = this.runtimeRegistry.getGuestOwnership(webContentsId);
    if (!ownership) return null;
    const key = browserTabKey(ownership);
    const tab = this.tabs.get(key);
    const contents = this.electron.webContentsFromId(webContentsId);
    const owner = this.electron.webContentsFromId(ownership.ownerWebContentsId);
    if (
      !tab ||
      tab.webContentsId !== webContentsId ||
      !contents ||
      contents.isDestroyed() ||
      (contents.isCrashed?.() ?? tab.lifecycleState === "crashed") ||
      !owner ||
      owner.isDestroyed() ||
      this.pendingTeardowns.has(key) ||
      tab.lifecycleState === "closing" ||
      tab.lifecycleState === "closed"
    )
      return null;
    // A guest outlives the presentation it attached under; the tab holds the current one.
    const route = { ...ownership, mountGeneration: tab.mountGeneration };
    if (!this.runtimeRegistry.matchHost(ownership.ownerWebContentsId, route).ok) return null;
    return {
      ...route,
      webContentsId,
      url: contents.getURL() || tab.url,
      navigationVersion: this.documentVersions.get(webContentsId) ?? 0,
      presented: tab.presented === true,
      hasUserGesture: this.presses.isPersonActive(webContentsId),
    };
  }

  /**
   * A page's document gives way to another, and what it asked for and was pressed goes with it. A
   * page that only changes its own address keeps both.
   */
  private leaveDocument(webContentsId: number, nextUrl: string): void {
    this.documentVersions.set(webContentsId, (this.documentVersions.get(webContentsId) ?? 0) + 1);
    this.presses.forget(webContentsId);
    this.permissions.navigation(webContentsId, nextUrl);
  }

  authorizeWebviewAttachment(
    ownerWebContentsId: number,
    route: BrowserSidebarPhysicalHostIdentity,
  ) {
    return this.runtimeRegistry.authorizeAttachment(ownerWebContentsId, route);
  }

  /**
   * Takes over the guest Electron has just attached and starts its first page. Main has already
   * admitted the attachment, so nothing here waits for the renderer: its webview element cannot
   * name its guest until a page loads, and no page loads before this. Returns false when the tab
   * or its host is gone, and the caller must close the guest.
   */
  attachGuest(
    attachToken: string,
    ownerWebContentsId: number,
    guestWebContentsId: number,
  ): boolean {
    const ownership = this.runtimeRegistry.consumeAuthorizedAttachment(
      attachToken,
      ownerWebContentsId,
      guestWebContentsId,
    );
    if (!ownership) return false;
    const key = browserTabKey(ownership);
    const contents = this.electron.webContentsFromId(guestWebContentsId);
    const current = this.tabs.get(key);
    if (
      !contents ||
      contents.isDestroyed() ||
      current?.browserStorageId !== ownership.browserStorageId
    ) {
      this.runtimeRegistry.releaseGuest(guestWebContentsId);
      return false;
    }

    this.observeRendererOwner(ownerWebContentsId);
    if (current.webContentsId !== null) this.detachWebview(key, current.webContentsId);
    this.pendingTeardowns.delete(key);
    this.runtimeRegistry.markPendingTeardown(ownership, false);
    this.webContentsTabIds.set(guestWebContentsId, key);
    this.ensureWebContentsListeners(key, guestWebContentsId, contents);
    if (!isBlankBrowserUrl(current.pendingUrl ?? current.url))
      this.initialLoads.add(guestWebContentsId);
    const attached = this.updateTab(key, {
      webContentsId: guestWebContentsId,
      mountGeneration: ownership.mountGeneration,
      errorMessage: undefined,
      // The page budget is least recently used, and this page has only just come alive.
      lastSelectedAt: Date.now(),
      lifecycleState: current.presented ? "live-attached" : "live-detached",
    });
    this.syncSound(key);
    this.sendGuestShortcuts(contents);
    contents.send("browser-annotation-saved", attached.annotations ?? []);
    this.logger.info("Browser webview attached", {
      ...browserIdentity(ownership),
      mountGeneration: ownership.mountGeneration,
      webContentsId: guestWebContentsId,
    });
    this.fork(this.startGuest(key, contents, attached));
    return true;
  }

  private startGuest(
    key: string,
    contents: BrowserWebContentsLike,
    attached: BrowserSidebarTabSnapshot,
  ): Effect.Effect<void> {
    return Effect.gen(
      function* (this: BrowserState) {
        // A page has its colors and its size from the first thing it shows.
        yield* Effect.all(
          [this.syncPageEmulation(key, contents), this.startPage(key, contents, attached)],
          { concurrency: "unbounded", discard: true },
        );
        if (!this.isCurrentBrowserGuest(contents)) return;
        this.events.publish({ kind: "webviewAttached", value: browserIdentity(attached) });
        this.enforceBrowserTabBudget(attached.browserViewScopeId);
      }.bind(this),
    );
  }

  revokeAuthorizedWebviewAttachment(attachToken: string): void {
    this.runtimeRegistry.revokeAuthorizedAttachment(attachToken);
  }

  isAuthorizedGuestWebContents(guestWebContentsId: number): boolean {
    return this.runtimeRegistry.getGuestOwnership(guestWebContentsId) !== null;
  }

  releaseRendererOwner(ownerWebContentsId: number): void {
    this.clearBrowserImageDrag(ownerWebContentsId);
    for (const { guestWebContentsId } of this.runtimeRegistry.guestsOwnedBy(ownerWebContentsId)) {
      this.permissions.release(guestWebContentsId);
    }
    // The window's Find bar goes with its renderer, and nobody looks for its words any more.
    const viewScopeId = this.runtimeRegistry.viewScopeOf(ownerWebContentsId);
    for (const [key, tab] of this.tabs)
      if (tab.browserViewScopeId === viewScopeId && tab.findState.query)
        this.endSearch(key, tab, false);
    this.runtimeRegistry.releaseOwner(ownerWebContentsId);
    this.webContentsListeners.release(ownerWebContentsId);
    this.events.publish({ kind: "browserUseOwnerReleased", value: { ownerWebContentsId } });
  }

  getStateSnapshot(): BrowserSidebarStateSnapshot {
    return { tabs: [...this.tabs.values()] };
  }

  getTabSnapshot(identity: BrowserSidebarTabIdentity): BrowserSidebarTabSnapshot | null {
    return this.tabs.get(browserTabKey(identity)) ?? null;
  }

  listPendingBrowserUsePresentationRequests(
    browserViewScopeId: string,
  ): BrowserUsePresentationRequest[] {
    const now = Date.now();
    const requests: BrowserUsePresentationRequest[] = [];
    for (const [key, pending] of this.pendingBrowserUsePresentations) {
      if (pending.expiresAt <= now) {
        this.pendingBrowserUsePresentations.delete(key);
        continue;
      }
      if (pending.request.browserViewScopeId === browserViewScopeId) {
        requests.push(pending.request);
      }
    }
    return requests;
  }

  listTabSnapshots(
    browserConversationId: string,
    browserViewScopeId: string,
  ): BrowserSidebarTabSnapshot[] {
    return [...this.tabs.values()].filter(
      (tab) =>
        tab.browserConversationId === browserConversationId &&
        tab.browserViewScopeId === browserViewScopeId,
    );
  }

  /** The tab of a chat that its person has in front of them in a window, or had last. */
  tabInFront(
    browserConversationId: string,
    browserViewScopeId: string,
  ): BrowserSidebarTabSnapshot | null {
    let front: BrowserSidebarTabSnapshot | null = null;
    for (const key of this.shownTabs) {
      const tab = this.tabs.get(key);
      if (
        tab?.browserConversationId === browserConversationId &&
        tab.browserViewScopeId === browserViewScopeId &&
        (tab.presented === true || front?.presented !== true)
      )
        front = tab;
    }
    return front;
  }

  getWebContentsForTab(identity: BrowserSidebarTabIdentity): BrowserWebContentsLike | null {
    const snapshot = this.tabs.get(browserTabKey(identity));
    return snapshot ? this.getAttachedWebContents(snapshot) : null;
  }

  upsertBrowserUseTab(tab: BrowserUseTabState): void {
    this.handleBrowserUseCommand({
      type: "browser-use-upsert-tab",
      tab,
    });
  }

  setActiveBrowserUseTab(
    identity: Omit<BrowserSidebarTabIdentity, "browserTabId">,
    browserTabId: string | null,
  ): void {
    this.handleBrowserUseCommand({
      type: "browser-use-set-active-tab",
      ...identity,
      browserTabId,
    });
  }

  setBrowserVisibleForBrowserUse(
    route: BrowserUseCapturedRoute,
    browserTabId: string,
    visible: boolean,
  ): void {
    const identity = {
      browserConversationId: route.browserConversationId,
      browserViewScopeId: route.browserViewScopeId,
      browserTabId,
    };
    const key = browserTabKey(identity);
    if (!this.browserUseTabs.has(key)) {
      throw new Error("Browser Use page is not available");
    }

    if (!visible) {
      this.pendingBrowserUsePresentations.delete(key);
      const request: BrowserUsePresentationRequest = {
        ...identity,
        requestId: randomUUID(),
        codexSessionId: route.codexSessionId,
        projectId: route.projectId,
        visible: false,
        transition: "default",
        source: "browser-use",
      };
      this.logger.debug("Browser Use presentation requested", {
        ...browserIdentity(request),
        requestId: request.requestId,
        transition: request.transition,
        visible: request.visible,
      });
      this.events.publish({ kind: "browserUsePresentationRequest", value: request });
      return;
    }

    this.setActiveBrowserUseTab(identity, browserTabId);
    if (this.isBrowserVisibleForBrowserUse(route, browserTabId)) return;

    const request: BrowserUsePresentationRequest = {
      ...identity,
      requestId: randomUUID(),
      codexSessionId: route.codexSessionId,
      projectId: route.projectId,
      visible: true,
      transition: "default",
      source: "browser-use",
    };
    this.pendingBrowserUsePresentations.set(key, {
      request,
      expiresAt: Date.now() + BROWSER_USE_PRESENTATION_TIMEOUT_MS,
    });
    this.logger.debug("Browser Use presentation requested", {
      ...browserIdentity(request),
      requestId: request.requestId,
      transition: request.transition,
      visible: request.visible,
    });
    this.events.publish({ kind: "browserUsePresentationRequest", value: request });
  }

  isBrowserVisibleForBrowserUse(route: BrowserUseCapturedRoute, browserTabId: string): boolean {
    const identity = {
      browserConversationId: route.browserConversationId,
      browserViewScopeId: route.browserViewScopeId,
      browserTabId,
    };
    if (
      this.browserUseActiveTabIdsByConversationScope.get(browserConversationScopeKey(identity)) !==
      browserTabId
    ) {
      return false;
    }

    const key = browserTabKey(identity);
    const pending = this.pendingBrowserUsePresentations.get(key);
    if (pending && pending.expiresAt <= Date.now()) {
      this.pendingBrowserUsePresentations.delete(key);
      this.logger.warn("Browser Use presentation timed out", {
        ...browserIdentity(identity),
        requestId: pending.request.requestId,
      });
    }
    if (pending && pending.expiresAt > Date.now()) return true;

    const snapshot = this.tabs.get(key);
    return snapshot?.presented === true && snapshot.visible === true;
  }

  resolveBrowserUsePresentation(result: BrowserUsePresentationResult): void {
    const key = browserTabKey(result);
    const pending = this.pendingBrowserUsePresentations.get(key);
    if (!pending || pending.request.requestId !== result.requestId) return;
    if (result.outcome === "accepted") {
      this.logger.debug("Browser Use presentation accepted", {
        ...browserIdentity(result),
        requestId: result.requestId,
      });
      return;
    }
    this.pendingBrowserUsePresentations.delete(key);
    this.logger.warn("Browser Use presentation was not accepted", {
      ...browserIdentity(result),
      outcome: result.outcome,
      message: result.message?.slice(0, 1_024),
    });
  }

  setBrowserUseCursor(cursor: BrowserUseCursorState): boolean {
    const tab = this.tabs.get(browserTabKey(cursor));
    const isPresented = tab?.presented === true && tab.visible === true;
    this.handleBrowserUseCommand({
      type: "browser-use-set-cursor",
      cursor: {
        ...cursor,
        animateMovement: isPresented && cursor.animateMovement !== false,
      },
    });
    return isPresented && cursor.visible;
  }

  releaseBrowserUseTab(identity: BrowserSidebarTabIdentity): void {
    this.handleBrowserUseCommand({
      type: "browser-use-release-tab",
      ...identity,
    });
  }

  /**
   * Ends everything an Agent set in a page's debugger session: requests held for it to answer, a
   * focus the page doesn't have, scripts for each new document. The page keeps its own emulation.
   */
  releaseBrowserUseDebugger(contents: BrowserWebContentsLike): void {
    if (contents.isDestroyed()) return;
    this.pageEmulation.restartDebugger(contents);
    const key = this.webContentsTabIds.get(contents.id);
    if (key) this.fork(this.syncPageEmulation(key, contents));
  }

  getIdentityForWebContents(webContentsId: number): BrowserSidebarTabIdentity | null {
    const tabKey = this.webContentsTabIds.get(webContentsId);
    const tab = tabKey ? this.tabs.get(tabKey) : null;
    if (tab) return browserIdentity(tab);
    const ownership = this.runtimeRegistry.getGuestOwnership(webContentsId);
    return ownership ? browserIdentity(ownership) : null;
  }

  getOwnerWebContentsIdForGuest(webContentsId: number): number | null {
    return this.runtimeRegistry.getGuestOwnership(webContentsId)?.ownerWebContentsId ?? null;
  }

  startBrowserImageDrag(guestWebContentsId: number, sourceUrl: string, dragToken: string): boolean {
    const ownership = this.runtimeRegistry.getGuestOwnership(guestWebContentsId);
    if (!ownership || sourceUrl.length === 0) {
      return false;
    }
    try {
      const parsed = new URL(sourceUrl);
      if (parsed.username || parsed.password) return false;
    } catch {
      return false;
    }
    const active: ActiveBrowserImageDrag = {
      ...browserIdentity(ownership),
      dragToken,
      guestWebContentsId,
      ownerWebContentsId: ownership.ownerWebContentsId,
      sourceUrl,
    };
    this.clearBrowserImageDrag(ownership.ownerWebContentsId);
    this.activeImageDragsByOwnerWebContentsId.set(ownership.ownerWebContentsId, active);
    this.events.publish({
      kind: "imageDragState",
      value: { ...browserIdentity(active), dragToken, isActive: true },
    });
    return true;
  }

  endBrowserImageDrag(guestWebContentsId: number, dragToken: string): void {
    const active = this.getBrowserImageDragForGuest(guestWebContentsId);
    if (!active || active.dragToken !== dragToken) return;
    this.clearBrowserImageDrag(active.ownerWebContentsId);
  }

  private getBrowserImageDragForGuest(
    guestWebContentsId: number,
  ): ActiveBrowserImageDrag | undefined {
    const ownership = this.runtimeRegistry.getGuestOwnership(guestWebContentsId);
    if (!ownership) return undefined;
    const active = this.activeImageDragsByOwnerWebContentsId.get(ownership.ownerWebContentsId);
    return active?.guestWebContentsId === guestWebContentsId ? active : undefined;
  }

  private clearBrowserImageDragForGuest(guestWebContentsId: number): void {
    const active = this.getBrowserImageDragForGuest(guestWebContentsId);
    if (active) this.clearBrowserImageDrag(active.ownerWebContentsId);
  }

  isBrowserUseIdentity(identity: BrowserSidebarTabIdentity): boolean {
    return this.browserUseTabs.has(browserTabKey(identity));
  }

  private readonly navigationBlockedListeners = new Set<
    (event: BrowserNavigationBlockedEvent) => void
  >();

  subscribeNavigationBlocked(listener: (event: BrowserNavigationBlockedEvent) => void): () => void {
    this.navigationBlockedListeners.add(listener);
    return () => this.navigationBlockedListeners.delete(listener);
  }

  private readonly newTabTakers = new Set<(request: BrowserSidebarOpenNewTabRequest) => boolean>();

  /** Offers an Agent each tab that a page opens and its person did not ask for. */
  offerNewTabs(take: (request: BrowserSidebarOpenNewTabRequest) => boolean): () => void {
    this.newTabTakers.add(take);
    return () => this.newTabTakers.delete(take);
  }

  /** Has the window of a page show a tab beside it. */
  openNewTab(request: BrowserSidebarOpenNewTabRequest): void {
    this.events.publish({ kind: "openNewTab", value: request });
  }

  /** The person has pressed or typed something in a page. */
  notePersonPress(guestWebContentsId: number): void {
    this.presses.note(guestWebContentsId, "person");
  }

  /** An Agent is about to press or type something in a page. */
  noteAgentPress(identity: BrowserSidebarTabIdentity): void {
    const webContentsId = this.tabs.get(browserTabKey(identity))?.webContentsId;
    if (webContentsId != null) this.presses.note(webContentsId, "agent");
  }

  assertBrowserUseNavigationAllowed(identity: BrowserSidebarTabIdentity, url: string): void {
    if (isBrowserUseNavigationUrl(url)) return;
    this.reportNavigationBlocked(identity, url, "mainFrame");
    throw new Error(browserUseNavigationError(url));
  }

  isRestrictedBrowserNavigation(
    webContentsId: number | null | undefined,
    url: string,
    resourceType = "mainFrame",
  ): boolean {
    if (webContentsId == null) return false;
    const tab = this.currentTabForGuest(webContentsId);
    if (!tab || !this.isBrowserUseIdentity(tab)) return false;
    if (resourceType === "subFrame" && isBrowserUseSubframeExemption(url)) return false;
    if (isBrowserUseNavigationUrl(url)) return false;
    this.reportNavigationBlocked(tab, url, resourceType);
    return true;
  }

  routeBrowserNavigation(webContentsId: number | undefined, url: string): boolean {
    const tab = webContentsId === undefined ? null : this.currentTabForGuest(webContentsId);
    return tab !== null && this.routeBrowserSurface(tab, url);
  }

  private currentTabForGuest(webContentsId: number): BrowserSidebarTabSnapshot | null {
    const key = this.webContentsTabIds.get(webContentsId);
    const current = key ? this.tabs.get(key) : null;
    if (current?.webContentsId === webContentsId) return current;
    const ownership = this.runtimeRegistry.getGuestOwnership(webContentsId);
    if (!ownership) return null;
    const tab = this.tabs.get(browserTabKey(ownership));
    return tab?.browserStorageId === ownership.browserStorageId ? tab : null;
  }

  private reportNavigationBlocked(
    identity: BrowserSidebarTabIdentity,
    url: string,
    resourceType: string,
  ): void {
    const event = {
      ...browserIdentity(identity),
      errorText: browserUseNavigationError(url),
      resourceType,
      url,
    };
    this.logger.warn("Blocked Browser Use navigation", event);
    for (const listener of this.navigationBlockedListeners) listener(event);
  }

  /** Asks first whether the page is gone: a destroyed page throws at anything else, even its id. */
  private isCurrentBrowserGuest(contents: BrowserWebContentsLike): boolean {
    if (contents.isDestroyed()) return false;
    const key = this.webContentsTabIds.get(contents.id);
    return key !== undefined && this.tabs.get(key)?.webContentsId === contents.id;
  }

  private routeBrowserSurface(identity: BrowserSidebarTabIdentity, url: string): boolean {
    const surface = browserChromeSurface(url);
    if (!surface) return false;
    this.events.publish({ kind: "openSurface", value: { ...browserIdentity(identity), surface } });
    return true;
  }

  /**
   * A page asked for another window. Browser pages live in tabs, so the caller always denies
   * the native window and this routes the destination instead: a tab beside the opener for a
   * page, the system for a link that belongs to another app, nothing for an empty window the
   * page meant to script. A page opens one tab for each press in it, and asks its person before
   * it opens any other.
   */
  private routeWindowOpen(
    webContentsId: number,
    contents: BrowserWebContentsLike,
    targetUrl: string,
    disposition: string,
  ): void {
    if (this.isRestrictedBrowserNavigation(webContentsId, targetUrl) || disposition === "other")
      return;
    const ownership = this.runtimeRegistry.getGuestOwnership(webContentsId);
    if (!ownership || !this.isCurrentBrowserGuest(contents)) return;
    if (isBlankBrowserUrl(targetUrl) || this.routeBrowserSurface(ownership, targetUrl)) return;
    const destination = URL.parse(targetUrl);
    if (destination && isExternalAppUrl(destination)) {
      this.permissions.requestExternalOpen(
        webContentsId,
        contents.getURL(),
        targetUrl,
        (allowed) => {
          if (!allowed) return;
          this.fork(
            Effect.promise(() => this.electron.openExternal(targetUrl)).pipe(Effect.asVoid),
          );
        },
      );
      return;
    }
    const request = {
      ...browserIdentity(ownership),
      url: targetUrl,
      background: disposition === "background-tab",
    };
    const presser = this.presses.openTab(webContentsId);
    const open = () => {
      if (presser !== "person" && [...this.newTabTakers].some((take) => take(request))) return;
      this.openNewTab(request);
    };
    if (presser) return open();
    this.permissions.requestNewTab(webContentsId, contents.getURL(), (allowed) => {
      if (allowed) open();
    });
  }

  private syncBackgroundThrottling(tab: BrowserSidebarTabSnapshot): void {
    const contents = this.getAttachedWebContents(tab);
    if (!contents) return;
    const localActive =
      isLocalUrl(tab.pendingUrl ?? tab.url) && (tab.visible || this.isBrowserUseIdentity(tab));
    contents.setBackgroundThrottling(!(this.pictures.isTaking(contents) || localActive));
  }

  /**
   * A page is heard only where someone would expect it: not from a tab they muted, not before it
   * has been on screen since it loaded, and not off screen once its chat is archived.
   */
  private isSilenced(key: string, tab: BrowserSidebarTabSnapshot): boolean {
    if (tab.audioMuted) return true;
    if (tab.presented) return false;
    return !this.seenTabs.has(key) || this.archivedConversations.has(tab.browserConversationId);
  }

  /** Applies what may be heard now to the tab's guest and to its `audible`. */
  private syncSound(key: string): BrowserSidebarTabSnapshot {
    const tab = this.tabs.get(key);
    if (!tab) throw new Error("Browser tab is not registered");
    if (tab.presented) this.seenTabs.add(key);
    const silenced = this.isSilenced(key, tab);
    this.getAttachedWebContents(tab)?.setAudioMuted?.(silenced);
    return this.updateTab(key, { audible: !silenced && this.sounds.has(key) });
  }

  /**
   * Follows a chat in and out of the archive. Its pages fall silent at once, and are put away once
   * the archive can no longer be undone, so Undo finds them as they were left. Unarchiving gives a
   * page that is still here its sound back; one that was put away loads again with its chat.
   */
  setConversationArchived(browserConversationId: string, archived: boolean): void {
    if (this.archivedConversations.has(browserConversationId) === archived) return;
    if (this.tabsOfConversation(browserConversationId).length === 0) return;
    if (archived) {
      const archive = { retired: false };
      this.archivedConversations.set(browserConversationId, archive);
      this.fork(
        Effect.sleep(ARCHIVE_UNDO_WINDOW).pipe(
          Effect.andThen(
            Effect.sync(() => {
              if (this.archivedConversations.get(browserConversationId) !== archive) return;
              archive.retired = true;
              for (const [, tab] of this.tabsOfConversation(browserConversationId))
                this.putAwayRetiredPages(tab);
            }),
          ),
        ),
      );
    } else {
      this.archivedConversations.delete(browserConversationId);
    }
    for (const [key] of this.tabsOfConversation(browserConversationId)) this.syncSound(key);
  }

  private tabsOfConversation(browserConversationId: string) {
    return [...this.tabs].filter(([, tab]) => tab.browserConversationId === browserConversationId);
  }

  /** Puts a retired chat's pages away, sparing one still on screen or at work until that ends. */
  private putAwayRetiredPages(tab: BrowserSidebarTabSnapshot): void {
    if (this.archivedConversations.get(tab.browserConversationId)?.retired)
      this.enforceBrowserTabBudget(tab.browserViewScopeId);
  }

  /**
   * An address that turns out to be a file is no page. A tab that has shown none is a New tab again,
   * so that coming back to it, after a restart too, does not fetch the file once more.
   */
  handleDownloadStarted(webContentsId: number, downloadId: string): void {
    const key = this.webContentsTabIds.get(webContentsId);
    const tab = key ? this.tabs.get(key) : null;
    if (!key || tab?.webContentsId !== webContentsId || !this.initialLoads.has(webContentsId))
      return;
    this.fileTabs.set(key, downloadId);
    this.emptyTab(tab);
    // An Agent follows its download through the guest.
    if (!this.isBrowserUseIdentity(tab)) this.requestDestroyWebview(key, "reset");
  }

  /** A tab opened for nothing but a file has served its purpose once the file is there. */
  handleDownloadFinished(downloadId: string, status: BrowserDownloadDoneStatus): void {
    const key = [...this.fileTabs].find(([, fetching]) => fetching === downloadId)?.[0];
    const tab = key ? this.tabs.get(key) : null;
    if (!key || !tab) return;
    this.fileTabs.delete(key);
    if (status === "completed") this.fork(this.closeBrowserTab(tab));
  }

  /** Whether a download is one that its page's person asked for in the page menu. */
  claimSave(webContentsId: number, requestedUrl: string): boolean {
    return this.media.claimSave(webContentsId, requestedUrl);
  }

  /** Tells whoever saved a file how that went. Someone who cancelled it knows. */
  handleSaveFinished(
    webContentsId: number,
    { id, fileName }: Pick<BrowserDownloadRecord, "id" | "fileName">,
    status: BrowserDownloadDoneStatus,
  ): void {
    const key = this.webContentsTabIds.get(webContentsId);
    const tab = key ? this.tabs.get(key) : null;
    if (!tab || status === "cancelled") return;
    this.events.publish({
      kind: "contextMenuAction",
      value:
        status === "completed"
          ? { ...browserIdentity(tab), action: "media-saved", downloadId: id, fileName }
          : {
              ...browserIdentity(tab),
              action: "error",
              message: getMainIntl().formatMessage(
                { id: "main.browserPage.saveFailed", defaultMessage: "Could not save {fileName}" },
                { fileName },
              ),
            },
    });
  }

  setDownloadActive(identity: BrowserSidebarTabIdentity, activeDownload: boolean): void {
    const key = browserTabKey(identity);
    if (this.tabs.get(key)?.activeDownload === activeDownload) return;
    if (!this.tabs.has(key)) return;
    this.putAwayRetiredPages(this.updateTab(key, { activeDownload }));
  }

  closeBrowserTab(
    identity: BrowserSidebarTabIdentity,
    reason: BrowserUsePageClosedEvent["reason"] = "agent",
  ): Effect.Effect<void> {
    return Effect.gen(
      function* (this: BrowserState) {
        const key = browserTabKey(identity);
        const browserStorageId = this.tabs.get(key)?.browserStorageId;
        let deletePage = Effect.void;
        if (browserStorageId) {
          this.invalidatedPageStorageIds.add(browserStorageId);
          deletePage = this.pageStore?.delete(browserStorageId) ?? Effect.void;
        }
        const hadOrdinaryTab = this.tabs.has(key);
        const hadBrowserUseTab = this.browserUseTabs.has(key);
        if (hadOrdinaryTab) this.unregisterTab(key);

        this.browserUseTabs.delete(key);
        if (this.tabs.has(key)) this.updateTab(key, { annotationAgentControlled: false });
        this.browserUseCursors.delete(key);
        this.pendingBrowserUsePresentations.delete(key);
        if (
          this.browserUseActiveTabIdsByConversationScope.get(
            browserConversationScopeKey(identity),
          ) === identity.browserTabId
        ) {
          this.browserUseActiveTabIdsByConversationScope.delete(
            browserConversationScopeKey(identity),
          );
        }

        this.emitBrowserUseState();
        if (hadOrdinaryTab || hadBrowserUseTab) {
          this.events.publish({
            kind: "pageClosed",
            value: { ...browserIdentity(identity), reason },
          });
        }
        yield* deletePage;
      }.bind(this),
    );
  }

  closeBrowserTabAcrossScopes(
    browserConversationId: string,
    browserTabId: string,
  ): Effect.Effect<void> {
    const identities = new Map<string, BrowserSidebarTabIdentity>();
    const collect = (identity: BrowserSidebarTabIdentity): void => {
      if (
        identity.browserConversationId !== browserConversationId ||
        identity.browserTabId !== browserTabId
      ) {
        return;
      }
      identities.set(browserTabKey(identity), browserIdentity(identity));
    };
    for (const tab of this.tabs.values()) collect(tab);
    for (const tab of this.browserUseTabs.values()) collect(tab);
    return Effect.forEach(identities.values(), (identity) => this.closeBrowserTab(identity), {
      discard: true,
    });
  }

  closeBrowserConversation(browserConversationId: string): Effect.Effect<void> {
    return Effect.gen(
      function* (this: BrowserState) {
        const identities = new Map<string, BrowserSidebarTabIdentity>();
        const appendIdentity = (identity: BrowserSidebarTabIdentity) => {
          if (identity.browserConversationId !== browserConversationId) return;
          identities.set(browserTabKey(identity), browserIdentity(identity));
        };
        for (const tab of this.tabs.values()) appendIdentity(tab);
        for (const tab of this.browserUseTabs.values()) appendIdentity(tab);
        for (const cursor of this.browserUseCursors.values()) appendIdentity(cursor);
        for (const teardown of this.pendingTeardowns.values()) appendIdentity(teardown);
        const keyPrefix = `${browserConversationId}\0`;
        for (const key of this.tabs.keys()) {
          if (!key.startsWith(keyPrefix)) continue;
          const tab = this.tabs.get(key);
          if (tab) appendIdentity(tab);
        }

        for (const identity of identities.values()) {
          yield* this.closeBrowserTab(identity);
        }
        for (const key of this.browserUseActiveTabIdsByConversationScope.keys()) {
          if (key.startsWith(keyPrefix)) {
            this.browserUseActiveTabIdsByConversationScope.delete(key);
          }
        }
        this.emitBrowserUseState();
      }.bind(this),
    );
  }

  getBrowserUseStateSnapshot(): BrowserSidebarBrowserUseStateSnapshot {
    return {
      tabs: [...this.browserUseTabs.values()],
      activeBrowserTabIdsByConversationScope: Object.fromEntries(
        this.browserUseActiveTabIdsByConversationScope,
      ),
      cursors: [...this.browserUseCursors.values()],
    };
  }

  hasPresentedBrowserUseSurfaceForThread(threadId: string, ownerWebContentsId?: number): boolean {
    for (const browserUseTab of this.browserUseTabs.values()) {
      if (browserUseTab.codexSessionId !== threadId) continue;
      if (
        ownerWebContentsId !== undefined &&
        (browserUseTab.webContentsId === null ||
          this.getOwnerWebContentsIdForGuest(browserUseTab.webContentsId) !== ownerWebContentsId)
      ) {
        continue;
      }
      const snapshot = this.tabs.get(browserTabKey(browserUseTab));
      if (snapshot?.presented === true && snapshot.visible === true) return true;
    }
    return false;
  }

  admitLocalServerThumbnail(
    input: BrowserSidebarLocalServerThumbnailRequest,
  ): BrowserLocalServerThumbnailAdmission {
    const tab = this.tabs.get(browserTabKey(input));
    if (!tab || tab.projectId !== input.projectId) {
      return {
        _tag: "Denied",
        result: {
          status: "unavailable",
          message: "Local server preview does not belong to this Browser tab",
        },
      };
    }
    if (!URL.canParse(input.url)) {
      return {
        _tag: "Denied",
        result: {
          status: "unavailable",
          message: "Local server preview URL is invalid",
        },
      };
    }
    return { _tag: "Allowed", url: input.url };
  }

  private observeRendererOwner(ownerWebContentsId: number): void {
    const owner = this.electron.webContentsFromId(ownerWebContentsId);
    if (owner && !owner.isDestroyed())
      this.webContentsListeners.acquire(ownerWebContentsId, () => {
        const release = () => this.releaseRendererOwner(ownerWebContentsId);
        const releaseDestruction = this.rendererDestruction?.subscribe(owner, release);
        const navigation = (...args: unknown[]) => {
          const details = args[0] as
            | { isMainFrame?: boolean; isSameDocument?: boolean }
            | undefined;
          const mainFrame = details?.isMainFrame ?? args[3];
          const sameDocument = details?.isSameDocument ?? args[2];
          if (mainFrame === true && sameDocument !== true) release();
        };
        owner.on("render-process-gone", release);
        owner.on("did-start-navigation", navigation);
        return () => {
          releaseDestruction?.();
          owner.removeListener("render-process-gone", release);
          owner.removeListener("did-start-navigation", navigation);
        };
      });
  }

  isRegisteredBrowserStorage(
    identity: BrowserSidebarTabIdentity,
    browserStorageId: string | undefined,
  ): boolean {
    const snapshot = this.tabs.get(browserTabKey(identity));
    return (
      snapshot !== undefined &&
      snapshot.browserStorageId !== undefined &&
      snapshot.browserStorageId === browserStorageId
    );
  }

  clearBrowsingData(
    kind: Exclude<BrowserBrowsingDataKind, "downloads">,
  ): Effect.Effect<BrowserBrowsingDataClearResult> {
    return Effect.gen(
      function* (this: BrowserState) {
        if (kind === "history") {
          yield* Effect.all([
            this.pageStore?.clear ?? Effect.void,
            this.historyStore?.clear ?? Effect.void,
          ]);
          for (const tab of this.tabs.values()) {
            const contents = this.getAttachedWebContents(tab);
            if (!contents) continue;
            contents.navigationHistory?.clear?.();
            this.fork(this.persistPageSnapshotForWebContents(tab.webContentsId ?? -1, contents));
          }
          return { ok: true as const };
        }
        const browserSession = this.electron.sessionFromPartition(BROWSER_SIDEBAR_PARTITION);
        if (kind === "cookies") {
          yield* Effect.promise(() => browserSession.clearData({ dataTypes: ["cookies"] }));
          return { ok: true as const };
        }
        if (kind === "site-data") {
          yield* Effect.promise(() =>
            browserSession.clearData({
              dataTypes: [
                "backgroundFetch",
                "cookies",
                "fileSystems",
                "indexedDB",
                "localStorage",
                "serviceWorkers",
                "webSQL",
              ],
            }),
          );
          return { ok: true as const };
        }
        yield* Effect.promise(() => browserSession.clearCache());
        return { ok: true as const };
      }.bind(this),
    ).pipe(
      Effect.catchCause((cause) =>
        Effect.succeed({
          ok: false as const,
          message: Cause.pretty(cause) || `Failed to clear ${kind}`,
        }),
      ),
    );
  }

  handleWebviewDestroyed(
    event: BrowserSidebarWebviewDestroyed,
  ): Effect.Effect<BrowserSidebarCommandResult> {
    return Effect.sync(() => {
      const key = browserTabKey(event);
      const current = this.tabs.get(key);
      const pending = this.pendingTeardowns.get(key);
      if (
        !pending ||
        pending.teardownId !== event.teardownId ||
        pending.mountGeneration !== event.mountGeneration ||
        pending.reason !== event.reason
      ) {
        this.logger.debug("Ignored stale browser webview destroyed ack", {
          ...browserIdentity(event),
          receivedTeardownId: event.teardownId,
          pendingTeardownId: pending?.teardownId ?? null,
        });
        return { ok: true, snapshot: current };
      }

      if (event.disposition !== "destroyed") {
        // The renderer kept the page, so it is live again and can attach, ask or be put away.
        this.pendingTeardowns.delete(key);
        this.runtimeRegistry.markPendingTeardown(event, false);
        if (current?.lifecycleState === "suspending") {
          this.updateTab(key, {
            lifecycleState: current.presented ? "live-attached" : "live-detached",
          });
        }
        this.logger.warn("Browser webview teardown was not completed", {
          ...browserIdentity(event),
          disposition: event.disposition,
          mountGeneration: event.mountGeneration,
          reason: event.reason,
        });
        return {
          ok: false,
          message: `Browser webview teardown ${event.disposition}`,
        };
      }

      if (current && current.mountGeneration !== event.mountGeneration) {
        this.logger.debug("Ignored stale browser webview generation ack", {
          ...browserIdentity(event),
          currentMountGeneration: current.mountGeneration,
          receivedMountGeneration: event.mountGeneration,
        });
        return { ok: true, snapshot: current };
      }

      this.pendingTeardowns.delete(key);
      this.runtimeRegistry.markPendingTeardown(event, false);
      if (event.reason === "closed" || event.reason === "reset" || event.reason === "suspend") {
        this.runtimeRegistry.releaseHost(event);
      }
      this.detachWebview(key, pending.webContentsId);
      this.runtimeRegistry.releaseGuest(pending.webContentsId);
      this.logger.info("Browser webview destroyed", {
        ...browserIdentity(event),
        mountGeneration: event.mountGeneration,
        reason: event.reason,
      });
      return { ok: true, snapshot: this.tabs.get(key) };
    });
  }

  handleCommand(
    command: BrowserSidebarCommand,
    context: BrowserStateCommandContext = {},
  ): Effect.Effect<BrowserSidebarCommandResult, BrowserStateOperationError> {
    return Effect.gen(
      function* (this: BrowserState) {
        if (command.type === "sync-theme") {
          if (!context.browserViewScopeId) {
            return { ok: false, message: "Browser view scope is unavailable" };
          }
          this.setThemeVariantForViewScope(context.browserViewScopeId, command.themeVariant);
          return { ok: true };
        }

        if (command.type === "register-renderer-session") {
          if (context.ownerWebContentsId === undefined) {
            return { ok: false, message: "Browser renderer owner is unavailable" };
          }
          try {
            this.runtimeRegistry.registerRendererSession({
              browserViewScopeId: command.browserViewScopeId,
              ownerWebContentsId: context.ownerWebContentsId,
              rendererInstanceId: command.rendererInstanceId,
            });
            for (const webContentsId of this.webContentsTabIds.keys()) {
              if (!this.getPermissionPage(webContentsId)) this.permissions.release(webContentsId);
            }
            return { ok: true };
          } catch (error) {
            return { ok: false, message: readBoundedErrorMessage(error) };
          }
        }

        if (command.type === "register-host") {
          if (context.ownerWebContentsId === undefined) {
            return { ok: false, message: "Browser host owner is unavailable" };
          }
          const key = browserTabKey(command);
          const current = this.tabs.get(key);
          if (!current || current.browserStorageId !== command.browserStorageId) {
            return {
              ok: false,
              message: "Browser host registration failed: storage-identity-mismatch",
            };
          }
          const result = this.runtimeRegistry.registerHost(context.ownerWebContentsId, command);
          if (!result.ok)
            return {
              ok: false,
              message: `Browser host registration failed: ${result.reason}`,
            };
          this.setThemeVariantForViewScope(command.browserViewScopeId, command.themeVariant);
          this.remountGuest(key, command);
          return { ok: true };
        }

        if (command.type === "sync-host") {
          const key = browserTabKey(command);
          const current = this.tabs.get(key);
          if (!current) {
            return { ok: false, message: "Browser tab is not registered" };
          }
          if (context.ownerWebContentsId === undefined) {
            return { ok: false, message: "Browser host owner is unavailable" };
          }
          const hostMatch = this.runtimeRegistry.matchHost(context.ownerWebContentsId, command);
          if (!hostMatch.ok) {
            return {
              ok: false,
              message: `Browser host sync failed: ${hostMatch.reason}`,
            };
          }
          if (hostMatch.registration.hostKind !== command.hostKind) {
            return {
              ok: false,
              message: "Browser host sync failed: host-kind-mismatch",
            };
          }
          const hasLiveGuest = current.webContentsId !== null;
          const presented = command.shownScale !== null;
          if (command.shownScale !== null) this.shownScales.set(key, command.shownScale);
          else this.shownScales.delete(key);
          if (presented !== (current.presented === true)) {
            this.shownTabs.delete(key);
            this.shownTabs.add(key);
          }
          this.updateTab(key, {
            presented,
            visible: command.visible,
            // Stamped when the page is shown or put away, so a host that reports the
            // presentation it already has changes nothing and broadcasts nothing.
            lastSelectedAt: presented === current.presented ? current.lastSelectedAt : Date.now(),
            lifecycleState:
              hasLiveGuest && current.lifecycleState !== "restoring"
                ? presented
                  ? "live-attached"
                  : "live-detached"
                : current.lifecycleState,
          });
          const snapshot = this.syncSound(key);
          this.setThemeVariantForViewScope(command.browserViewScopeId, command.themeVariant);
          if (presented && command.visible) this.pendingBrowserUsePresentations.delete(key);
          if (current.presented && !presented) this.putAwayRetiredPages(snapshot);
          return { ok: true, snapshot };
        }

        if (command.type === "register-tab") {
          const key = browserTabKey(command);
          const existing = this.tabs.get(key);
          if (existing) {
            // An open page names itself; only a tab without one goes by what its window kept.
            const readAs = (tab: BrowserSidebarTabSnapshot) =>
              tab.hasBrowserPage
                ? {}
                : {
                    title: command.title?.trim() || tab.title,
                    faviconUrl: command.faviconUrl ?? tab.faviconUrl,
                  };
            const requestedBrowserStorageId = command.browserStorageId?.trim();
            if (
              requestedBrowserStorageId &&
              existing.browserStorageId &&
              requestedBrowserStorageId !== existing.browserStorageId
            ) {
              if (!this.canAdoptProvisionalBrowserStorage(existing)) {
                return {
                  ok: false,
                  message: "Browser storage identity does not match the registered tab",
                };
              }
              const migrated = yield* this.adoptProvisionalBrowserStorage(
                existing,
                requestedBrowserStorageId,
              );
              const snapshot = this.updateTab(key, {
                projectId: command.projectId,
                ...readAs(migrated),
              });
              return { ok: true, snapshot };
            }
            const snapshot = this.updateTab(key, {
              projectId: command.projectId,
              ...readAs(existing),
            });
            return { ok: true, snapshot };
          }
          const browserStorageId =
            command.browserStorageId ?? `browser:legacy:${command.browserTabId}`;
          this.invalidatedPageStorageIds.delete(browserStorageId);
          const savedPage = yield* this.readSavedPage(browserStorageId, browserIdentity(command));
          const fallbackInitialUrl = directBrowserUrl(command.initialUrl);
          const initialUrl = savedPage?.url ?? fallbackInitialUrl;
          const snapshot = this.upsertTab({
            ...browserIdentity(command),
            browserStorageId,
            projectId: command.projectId,
            webContentsId: null,
            mountGeneration: 0,
            url: initialUrl,
            title: savedPage?.title ?? (command.title?.trim() || "New tab"),
            faviconUrl: savedPage?.faviconUrl ?? command.faviconUrl,
            isLoading: false,
            isWaitingForResponse: false,
            canGoBack: false,
            canGoForward: false,
            zoomPercent: this.siteZooms.get(initialUrl),
            deviceToolbar: command.deviceToolbar ?? DEFAULT_BROWSER_DEVICE_TOOLBAR,
            interactionMode: "browse",
            findState: DEFAULT_BROWSER_SIDEBAR_FIND_STATE,
            hasBrowserPage: !isBlankBrowserUrl(initialUrl),
            pageActionsDisabled: isBlankBrowserUrl(initialUrl),
            presented: false,
            visible: false,
            lastSelectedAt: 0,
            ...PAGE_AT_REST,
            audioMuted: savedPage?.audioMuted === true,
            activeDownload: false,
            lifecycleState: "cold",
            errorMessage: undefined,
            updatedAt: Date.now(),
          });
          this.emitState();
          this.routeBrowserSurface(snapshot, initialUrl);
          return { ok: true, snapshot };
        }

        if (command.type === "open-external") {
          let url = command.url;
          const current =
            "browserConversationId" in command ? this.tabs.get(browserTabKey(command)) : null;
          const fromErrorPage =
            command.fromErrorPage || (url === undefined && current?.failure !== undefined);
          if (fromErrorPage) {
            const failedUrl = current?.failure?.failedUrl;
            if (!failedUrl || (url !== undefined && url !== failedUrl))
              return { ok: false, message: "Browser error page is no longer current" };
            url = failedUrl;
          }
          if (
            url === undefined &&
            "browserConversationId" in command &&
            "browserTabId" in command
          ) {
            url = this.tabs.get(browserTabKey(command))?.url;
          }
          if (isBlankBrowserUrl(url)) return { ok: false, message: "Browser tab has no page URL" };
          const externalUrl = directBrowserUrl(url);
          if (
            !(fromErrorPage
              ? isErrorPageExternalUrl(externalUrl)
              : isExternallyOpenableUrl(externalUrl))
          ) {
            return { ok: false, message: "This URL cannot be opened externally" };
          }
          yield* tryPlatformPromise("open-external", () => this.electron.openExternal(externalUrl));
          return { ok: true };
        }

        if (command.type === "browser-use-set-viewport") {
          this.setBrowserUseViewportSize(command, command.viewportSize);
          yield* this.syncPageViewport(browserTabKey(command));
          return { ok: true };
        }

        if (isBrowserUseCommand(command)) {
          this.handleBrowserUseCommand(command);
          return { ok: true };
        }

        if (command.type === "browser-use-cursor-arrived") {
          this.events.publish({
            kind: "browserUseCursorArrived",
            value: {
              ...browserIdentity(command),
              moveSequence: command.moveSequence,
              ownerWebContentsId: context.ownerWebContentsId ?? null,
            },
          });
          return { ok: true };
        }

        if (command.type === "page-picture-ready") {
          this.pictures.held(command.pictureId, command);
          return { ok: true };
        }

        if (command.type === "close-tab") {
          const guestId = this.tabs.get(browserTabKey(command))?.webContentsId;
          if (guestId != null) this.pageDialogs.get(guestId)?.dismiss();
          yield* this.closeBrowserTab(command, "user");
          return { ok: true };
        }

        if (
          command.type === "local-servers-refresh" ||
          command.type === "hide-local-server" ||
          command.type === "unhide-local-server" ||
          command.type === "remove-local-server-route"
        ) {
          return { ok: false, message: "Local server command is unavailable at this boundary" };
        }

        if (command.type === "consume-annotations") {
          for (const [key, tab] of this.tabs) {
            const ids = (tab.annotations ?? [])
              .filter(
                (annotation) =>
                  annotation.destination === command.destination &&
                  command.ids.includes(annotation.id),
              )
              .map((annotation) => annotation.id);
            this.annotations.get(key)?.remove(ids);
          }
          return { ok: true };
        }
        const key = browserTabKey(command);
        const tab = this.tabs.get(key);
        if (!tab) return { ok: false, message: "Browser tab is not registered" };
        if (command.type === "configure-annotations") {
          const owner = this.annotationOwner(key);
          owner.destination = command.destination;
          owner.sessionId = command.sessionId;
          return {
            ok: true,
            snapshot: this.updateTab(key, {
              annotationDestination: command.destination,
              annotationSessionId: command.sessionId,
            }),
          };
        }
        if (command.type === "save-annotation") {
          if (this.isBrowserUseIdentity(command))
            return {
              ok: false,
              message: "The Agent controls this page. Annotating resumes when control ends",
            };
          const guestId = tab.webContentsId;
          if (guestId === null || !this.runtimeRegistry.getGuestOwnership(guestId))
            return {
              ok: false,
              message: "The Browser page is unavailable. Your draft has not been saved",
            };
          const pageUrl = readCommittedPageUrl(tab, this.getAttachedWebContents(tab));
          return this.annotationOwner(key).save(command.input, pageUrl, tab.title);
        }
        if (command.type === "set-annotation-presentation") {
          return {
            ok: true,
            snapshot: this.updateTab(key, {
              ...(command.suspended === undefined
                ? {}
                : { annotationSuspended: command.suspended }),
              ...(command.pinsVisible === undefined
                ? {}
                : { annotationPinsVisible: command.pinsVisible }),
            }),
          };
        }
        if (command.type === "retain-annotations") {
          this.annotationOwner(key).retain(command.ids);
          return { ok: true };
        }
        if (command.type === "remove-annotations") {
          this.annotationOwner(key).remove(command.ids);
          return { ok: true };
        }

        if (command.type === "respond-page-dialog") {
          const guestId = tab.webContentsId;
          const owner = guestId === null ? null : this.runtimeRegistry.getGuestOwnership(guestId);
          if (
            guestId === null ||
            !owner ||
            owner.ownerWebContentsId !== context.ownerWebContentsId
          ) {
            return { ok: false, message: "Browser page dialog is no longer current" };
          }
          const answered = this.pageDialogs
            .get(guestId)
            ?.respond(command.dialogId, command.accept, command.suppress);
          return answered
            ? { ok: true }
            : { ok: false, message: "Browser page dialog is no longer current" };
        }

        if (
          command.type === "navigate" ||
          command.type === "reload" ||
          command.type === "go-back" ||
          command.type === "go-forward" ||
          command.type === "stop"
        ) {
          if (tab.webContentsId !== null) this.pageDialogs.get(tab.webContentsId)?.dismiss();
        }

        if (
          command.type === "respond-permission" ||
          command.type === "open-permission-system-settings"
        ) {
          const operation: Effect.Effect<
            BrowserSidebarCommandResult,
            DurableFileError | ElectronPrivacyError
          > =
            command.type === "respond-permission"
              ? this.permissions.respond(command, context.ownerWebContentsId)
              : this.permissions.openSystemSettings(command, context.ownerWebContentsId);
          return yield* operation.pipe(
            Effect.mapError(
              (cause) => new BrowserStateOperationError({ operation: command.type, cause }),
            ),
          );
        }

        if (command.type === "clear-site-data" || command.type === "reset-site-permissions") {
          const page =
            tab.webContentsId === null ? null : this.getPermissionPage(tab.webContentsId);
          if (
            !page ||
            !page.presented ||
            page.ownerWebContentsId !== context.ownerWebContentsId ||
            permissionOrigin(page.url) !== command.origin
          )
            return { ok: false, message: "Browser site is no longer current" };
          if (command.type === "clear-site-data") {
            if (
              !isHttpUrl(page.url) ||
              !isHttpUrl(tab.url) ||
              permissionOrigin(tab.url) !== command.origin
            )
              return { ok: false, message: "Browser site is no longer current" };
            const browserSession = this.electron.sessionFromPartition(BROWSER_SIDEBAR_PARTITION);
            yield* tryPlatformPromise(command.type, () =>
              browserSession.clearStorageData({ origin: command.origin }),
            );
            return { ok: true };
          }
          yield* this.permissions
            .reset(command.origin, command.permission)
            .pipe(
              Effect.mapError(
                (cause) =>
                  new BrowserStateOperationError({ operation: "reset-site-permissions", cause }),
              ),
            );
          return { ok: true };
        }

        if (command.type === "set-audio-muted") {
          this.updateTab(key, { audioMuted: command.muted });
          const snapshot = this.syncSound(key);
          // Kept with the saved page, so the tab is still muted after a restart.
          if (this.pageStore && tab.browserStorageId)
            yield* this.pageStore.setAudioMuted(tab.browserStorageId, command.muted);
          return { ok: true, snapshot };
        }

        if (command.type === "set-title") {
          const snapshot = this.updateTab(key, { title: command.title.trim() || "New tab" });
          return { ok: true, snapshot };
        }

        if (command.type === "set-favicon") {
          const snapshot = this.updateTab(key, { faviconUrl: command.faviconUrl });
          return { ok: true, snapshot };
        }

        if (command.type === "set-zoom") {
          yield* this.zoomSite(key, command.zoom);
          return { ok: true, snapshot: this.tabs.get(key) };
        }

        if (command.type === "set-device-toolbar") {
          const snapshot = this.updateTab(key, { deviceToolbar: command.deviceToolbar });
          // Whoever sized the page last decides, and now that is its person.
          this.setBrowserUseViewportSize(command, null);
          this.fork(this.syncPageViewport(key));
          return { ok: true, snapshot };
        }

        if (command.type === "set-interaction-mode") {
          if (command.mode === "comment" && this.isBrowserUseIdentity(command))
            return {
              ok: false,
              message: "The Agent controls this page. Annotating resumes when control ends",
            };
          if (command.mode === "comment" && this.refusesAnnotating(tab))
            return { ok: true, snapshot: tab };
          if (command.mode === "comment")
            return { ok: true, snapshot: this.beginAnnotating(key, tab, command.once ?? false) };
          const snapshot = this.updateTab(key, {
            interactionMode: "browse",
            annotationSuspended: false,
          });
          return { ok: true, snapshot };
        }

        if (command.type === "annotate-at") {
          if (this.isBrowserUseIdentity(command))
            return { ok: false, message: "The Agent controls this page" };
          const contents = this.getAttachedWebContents(tab);
          if (!contents) return { ok: false, message: "Browser webview is not attached" };
          if (this.refusesAnnotating(tab)) return { ok: true, snapshot: tab };
          const snapshot = this.beginAnnotating(key, tab, true);
          contents.send("browser-annotation-mode", {
            enabled: true,
            selectionMode: "inspect",
            sessionId: command.sessionId,
          });
          contents.send("browser-annotation-select-at", {
            sessionId: command.sessionId,
            point: command.point,
          });
          return { ok: true, snapshot };
        }

        if (command.type === "close-find") {
          return { ok: true, snapshot: this.endSearch(key, tab, command.atMatch) };
        }

        if (command.type === "set-find-query") {
          return { ok: true, snapshot: this.searchPage(key, command.query) };
        }

        if (command.type === "find-next" || command.type === "find-previous") {
          return { ok: true, snapshot: this.stepSearch(key, tab, command.type === "find-next") };
        }

        if (command.type === "navigate") {
          return yield* this.navigate(tab, command.url);
        }

        const contents = this.getAttachedWebContents(tab);
        if (!contents) return { ok: false, message: "Browser webview is not attached" };

        if (command.type === "attach-dragged-image") {
          const ownerWebContentsId = context.ownerWebContentsId;
          if (ownerWebContentsId === undefined) {
            return { ok: false, message: "Browser renderer owner is unavailable" };
          }
          const active = this.activeImageDragsByOwnerWebContentsId.get(ownerWebContentsId);
          if (
            !active ||
            active.dragToken !== command.dragToken ||
            browserTabKey(active) !== key ||
            active.guestWebContentsId !== tab.webContentsId
          ) {
            return {
              ok: false,
              message: "No matching Browser image drag is active",
            };
          }
          this.clearBrowserImageDrag(ownerWebContentsId);
          return yield* this.prepareBrowserImageAttachment(
            active.guestWebContentsId,
            contents,
            tab,
            { srcURL: active.sourceUrl, frameURL: tab.url },
          );
        }

        if (command.type === "go-back") {
          if (contents.canGoBack()) contents.goBack();
          return { ok: true };
        }

        if (command.type === "go-forward") {
          if (contents.canGoForward()) contents.goForward();
          return { ok: true };
        }

        if (command.type === "reload") {
          const shown = contents.getURL();
          const destination = settledAddress(tab, shown);
          if (!isBlankBrowserUrl(destination) && !sameDestination(shown, destination))
            return yield* this.navigate(tab, destination);
          if (command.ignoreCache) contents.reloadIgnoringCache();
          else contents.reload();
          return { ok: true };
        }

        if (command.type === "stop") {
          const current = this.navigations.get(contents);
          if (current && this.isPending(key, contents, current)) current.phase = "stopped";
          contents.stop();
          this.refreshSnapshotFromWebContents(key, contents, {
            pendingUrl: undefined,
            isLoading: false,
            isWaitingForResponse: false,
          });
          return { ok: true };
        }

        if (command.type === "capture-screenshot") {
          return yield* this.pictures.take(tab, { area: null, scale: 1 }).pipe(
            Effect.flatMap((image) => this.clipboard.writeImage(image)),
            Effect.as<BrowserSidebarCommandResult>({ ok: true }),
            Effect.catchTag("BrowserPagePictureError", ({ message }) =>
              Effect.succeed({ ok: false as const, message }),
            ),
            Effect.mapError(
              (cause) => new BrowserStateOperationError({ operation: "copy-screenshot", cause }),
            ),
          );
        }

        if (command.type === "print") {
          if (!contents.print) {
            return { ok: false, message: "Printing is unavailable" };
          }
          return yield* Effect.callback<BrowserSidebarCommandResult>((resume) => {
            contents.print?.({ printBackground: true }, (success, failureReason) => {
              resume(
                Effect.succeed(
                  success
                    ? { ok: true }
                    : {
                        ok: false,
                        message: failureReason || "Printing failed",
                      },
                ),
              );
            });
          });
        }

        return { ok: false, message: "Unsupported browser command" };
      }.bind(this),
    ).pipe(Effect.map((result) => result as BrowserSidebarCommandResult));
  }

  private showBrowserContextMenu(
    webContentsId: number,
    contents: BrowserWebContentsLike,
    params: BrowserContextMenuParams,
  ): void {
    const ownership = this.runtimeRegistry.getGuestOwnership(webContentsId);
    const tabId = this.webContentsTabIds.get(webContentsId);
    const tab = tabId ? this.tabs.get(tabId) : null;
    if (!ownership || !tab || contents.isDestroyed()) return;

    const identity = browserIdentity(ownership);
    const reportError = (message: string) =>
      this.events.publish({
        kind: "contextMenuAction",
        value: { ...identity, action: "error", message },
      });
    const template = buildBrowserContextMenuTemplate({
      canAnnotate:
        !this.isBrowserUseIdentity(tab) &&
        this.siteStatus.cachedCommentModeBlocked(tab.url) !== true,
      canGoBack: contents.canGoBack(),
      canGoForward: contents.canGoForward(),
      canReload: tab.hasBrowserPage || tab.failure !== undefined,
      params,
      actions: {
        annotate: () => {
          this.events.publish({
            kind: "contextMenuAction",
            value: {
              ...identity,
              action: "annotate",
              windowPoint: { x: params.x, y: params.y },
            },
          });
        },
        attachImage: () => {
          this.fork(
            this.prepareBrowserImageAttachment(webContentsId, contents, tab, params).pipe(
              Effect.map((result) => {
                if (!result.ok) return reportError(result.message);
                this.events.publish({
                  kind: "contextMenuAction",
                  value: {
                    ...identity,
                    action: "image-attached",
                    attachment: result.imageAttachment,
                  },
                });
              }),
            ),
          );
        },
        back: () => {
          if (!contents.isDestroyed() && contents.canGoBack()) contents.goBack();
        },
        copyImage: () => {
          if (contents.isDestroyed()) return;
          this.fork(
            this.media.copyImage(contents, params).pipe(
              Effect.catch((error) => {
                reportError(
                  getMainIntl().formatMessage({
                    id: "main.browserPage.copyImageFailed",
                    defaultMessage: "Could not copy the image",
                  }),
                );
                return Effect.logWarning("Browser image could not be copied", error);
              }),
            ),
          );
        },
        copyUrl: (url) => {
          this.fork(
            this.clipboard
              .writeText(url)
              .pipe(Effect.catch(() => Effect.logWarning("Browser link could not be copied"))),
          );
        },
        forward: () => {
          if (!contents.isDestroyed() && contents.canGoForward()) contents.goForward();
        },
        inspect: () => {
          if (!contents.isDestroyed()) contents.inspectElement(params.x, params.y);
        },
        openExternal: (url) => {
          if (isExternallyOpenableUrl(url)) {
            this.fork(Effect.promise(() => this.electron.openExternal(url)).pipe(Effect.asVoid));
          }
        },
        openLink: (url) => {
          if (!isHttpUrl(url)) return;
          this.openNewTab({ ...identity, url, background: false });
        },
        openWindow: (url) => {
          if (!isHttpUrl(url)) return;
          this.openNewTab({ ...identity, url, background: false, openInNewWindow: true });
        },
        reload: () => this.reloadGuest(webContentsId, false),
        saveMedia: () => {
          if (!contents.isDestroyed()) this.media.save(contents, params);
        },
      },
    });

    try {
      this.contextMenuPresenter(template, ownership.ownerWebContentsId);
    } catch (error) {
      this.logger.warn("Failed to present Browser context menu", {
        ...identity,
        error: readBoundedErrorMessage(error),
      });
    }
  }

  private clearBrowserImageDrag(ownerWebContentsId: number): void {
    const active = this.activeImageDragsByOwnerWebContentsId.get(ownerWebContentsId);
    if (!active) return;
    this.activeImageDragsByOwnerWebContentsId.delete(ownerWebContentsId);
    this.events.publish({
      kind: "imageDragState",
      value: { ...browserIdentity(active), dragToken: active.dragToken, isActive: false },
    });
  }

  private prepareBrowserImageAttachment(
    webContentsId: number,
    contents: BrowserWebContentsLike,
    tab: BrowserSidebarTabSnapshot,
    image: Parameters<BrowserPageMedia["fetchImage"]>[1],
  ): Effect.Effect<
    { ok: true; imageAttachment: BrowserImageAttachment } | { ok: false; message: string }
  > {
    const identity = browserIdentity(tab);
    return Effect.gen(
      function* (this: BrowserState) {
        const fetched = yield* Effect.result(this.media.fetchImage(contents, image));
        if (Result.isFailure(fetched)) {
          const message = readBoundedErrorMessage(fetched.failure.cause);
          this.logger.warn("Failed to attach Browser image", { ...identity, error: message });
          return { ok: false as const, message };
        }
        if (
          contents.isDestroyed() ||
          this.webContentsTabIds.get(webContentsId) !== browserTabKey(tab)
        ) {
          return {
            ok: false as const,
            message: "Browser page changed before the image was attached",
          };
        }
        const saved = yield* Effect.promise(() =>
          this.saveBrowserImage({
            name: fetched.success.name,
            mimeType: fetched.success.mimeType,
            bytes: fetched.success.bytes,
          }),
        );
        if (
          contents.isDestroyed() ||
          this.webContentsTabIds.get(webContentsId) !== browserTabKey(tab)
        ) {
          return {
            ok: false as const,
            message: "Browser page changed before the image was attached",
          };
        }
        return {
          ok: true,
          imageAttachment: {
            id: saved.fileName,
            fileName: fetched.success.name,
            source: saved.source,
          },
        } as const;
      }.bind(this),
    );
  }

  private navigate(
    tab: BrowserSidebarTabSnapshot,
    rawUrl: string,
  ): Effect.Effect<BrowserSidebarCommandResult> {
    const key = browserTabKey(tab);
    const url = directBrowserUrl(rawUrl);
    // Whoever goes somewhere with a tab keeps it.
    this.fileTabs.delete(key);
    if (this.browserUseTabs.has(key) && !isBrowserUseNavigationUrl(url)) {
      this.reportNavigationBlocked(tab, url, "mainFrame");
      return Effect.succeed({ ok: false, message: browserUseNavigationError(url) });
    }
    if (this.routeBrowserSurface(tab, url)) return Effect.succeed({ ok: true });
    if (isBlankBrowserUrl(url)) {
      const snapshot = this.emptyTab(tab);
      this.releaseBrowserUseTab(tab);
      this.requestDestroyWebview(key, "reset");
      return Effect.succeed({ ok: true, snapshot });
    }

    const contents = this.getAttachedWebContents(tab);
    const snapshot = this.updateTab(key, {
      url,
      pendingUrl: url,
      stoppedBeforeFirstPage: false,
      isLoading: contents !== null,
      isWaitingForResponse: contents !== null,
      errorMessage: undefined,
      failure: undefined,
    });

    if (!contents) {
      this.logger.info("Browser navigate queued until webview host attaches", {
        ...browserIdentity(tab),
        hasUrl: url.length > 0,
      });
      return Effect.succeed({ ok: true, snapshot });
    }

    this.loadPage(key, contents, url);
    return Effect.succeed({ ok: true, snapshot });
  }

  /** Takes the page out of a tab, which is a New tab again. */
  private emptyTab(tab: BrowserSidebarTabSnapshot): BrowserSidebarTabSnapshot {
    const { browserStorageId } = tab;
    if (browserStorageId) {
      this.invalidatedPageStorageIds.add(browserStorageId);
      if (this.pageStore) this.fork(this.pageStore.delete(browserStorageId));
    }
    return this.updateTab(browserTabKey(tab), {
      url: "about:blank",
      pendingUrl: undefined,
      title: "New tab",
      stoppedBeforeFirstPage: false,
      isLoading: false,
      isWaitingForResponse: false,
      canGoBack: false,
      canGoForward: false,
      zoomPercent: DEFAULT_BROWSER_PAGE_ZOOM,
      errorMessage: undefined,
      failure: undefined,
    });
  }

  private upsertTab(snapshot: BrowserSidebarTabSnapshot): BrowserSidebarTabSnapshot {
    const next = deriveBrowserSnapshot({
      ...snapshot,
      annotationAgentControlled: this.isBrowserUseIdentity(snapshot),
    });
    this.tabs.set(browserTabKey(next), next);
    this.syncBackgroundThrottling(next);
    return next;
  }

  private annotationOwner(key: string): BrowserAnnotations {
    const existing = this.annotations.get(key);
    if (existing) return existing;
    const owner = new BrowserAnnotations((annotations) => {
      const tab = this.tabs.get(key);
      if (!tab) return;
      const snapshot = this.updateTab(key, { annotations });
      this.getAttachedWebContents(snapshot)?.send("browser-annotation-saved", annotations);
    }, this.tabs.get(key)!.browserTabId);
    this.annotations.set(key, owner);
    return owner;
  }

  completeAnnotationEvidence(
    identity: BrowserSidebarTabIdentity,
    annotation: import("../../shared/browser-annotation").BrowserSavedAnnotation,
    result: import("../../shared/browser-annotation").BrowserAnnotationAttachmentEvidence | string,
  ): void {
    this.annotations.get(browserTabKey(identity))?.evidence(annotation.id, annotation, result);
  }

  /** Whether the site that a tab shows is known to take no notes. Its person hears of it then. */
  private refusesAnnotating(tab: BrowserSidebarTabSnapshot): boolean {
    const url = readCommittedPageUrl(tab, this.getAttachedWebContents(tab));
    if (this.siteStatus.cachedCommentModeBlocked(url) !== true) return false;
    this.events.publish({
      kind: "contextMenuAction",
      value: { ...browserIdentity(tab), action: "annotating-refused" },
    });
    return true;
  }

  /**
   * Annotating for one note ends with it. A note that is asked for while its page is being annotated
   * anyway ends nothing.
   */
  private beginAnnotating(
    key: string,
    tab: BrowserSidebarTabSnapshot,
    once: boolean,
  ): BrowserSidebarTabSnapshot {
    const isAnnotatingAnyway = tab.interactionMode === "comment" && !tab.annotatingOnce;
    const snapshot = this.updateTab(key, {
      interactionMode: "comment",
      annotatingOnce: once && !isAnnotatingAnyway,
      annotationSuspended: false,
    });
    this.askAboutAnnotating(key);
    return snapshot;
  }

  /**
   * Few sites take no notes, and it can be a while before that is known. So annotating starts at
   * once, and ends where the site turns out to refuse it. The next one it goes on to is asked too.
   */
  private askAboutAnnotating(key: string): void {
    const annotated = () => {
      const tab = this.tabs.get(key);
      return tab?.interactionMode === "comment" ? tab : null;
    };
    const asked = annotated();
    if (!asked) return;
    this.fork(
      this.siteStatus.isCommentModeBlocked(asked.url).pipe(
        Effect.map(() => {
          const tab = annotated();
          if (tab && this.refusesAnnotating(tab))
            this.updateTab(key, { interactionMode: "browse" });
        }),
      ),
    );
  }

  private syncAnnotationPresentation(tab: BrowserSidebarTabSnapshot): void {
    this.getAttachedWebContents(tab)?.send("browser-annotation-presentation", {
      suspended: tab.annotationSuspended ?? false,
      pinsVisible: tab.annotationPinsVisible ?? true,
      agentControlled: tab.annotationAgentControlled ?? this.isBrowserUseIdentity(tab),
    });
  }

  /** Searches the page a tab has now. The page answers with `found-in-page`. */
  private searchPage(
    key: string,
    query: string,
    options?: BrowserPageSearchOptions,
  ): BrowserSidebarTabSnapshot {
    const tab = this.updateTab(key, { findState: awaitedFindState(query) });
    const contents = this.getAttachedWebContents(tab);
    if (contents) this.searches.begin(contents, query, options);
    return tab;
  }

  /** Goes to another match, or searches a page again that had none. */
  private stepSearch(
    key: string,
    tab: BrowserSidebarTabSnapshot,
    forward: boolean,
  ): BrowserSidebarTabSnapshot {
    const contents = this.getAttachedWebContents(tab);
    const { matchCount, query } = tab.findState;
    // The search itself goes to the first match.
    if (!contents || !query || matchCount === null) return tab;
    if (matchCount > 0 && this.searches.step(contents, query, forward)) return tab;
    return this.searchPage(key, query, { forward });
  }

  private endSearch(
    key: string,
    tab: BrowserSidebarTabSnapshot,
    atMatch: boolean,
  ): BrowserSidebarTabSnapshot {
    const contents = this.getAttachedWebContents(tab);
    if (contents) this.searches.end(contents, atMatch);
    return this.updateTab(key, { findState: DEFAULT_BROWSER_SIDEBAR_FIND_STATE });
  }

  private updateTab(
    key: string,
    patch: Partial<
      Omit<BrowserSidebarTabSnapshot, "browserConversationId" | "browserTabId" | "updatedAt">
    >,
  ): BrowserSidebarTabSnapshot {
    const current = this.tabs.get(key);
    if (!current) throw new Error("Browser tab is not registered");
    // A patch that changes nothing is not a change. Every broadcast makes the renderer
    // reconcile its hosts, which report back here, so an unconditional one never settles.
    if (
      (Object.keys(patch) as Array<keyof typeof patch>).every((field) =>
        Object.is(patch[field], current[field]),
      )
    )
      return current;
    const pageChanged =
      current.webContentsId !== null &&
      ((patch.webContentsId !== undefined && patch.webContentsId !== current.webContentsId) ||
        (patch.mountGeneration !== undefined && patch.mountGeneration !== current.mountGeneration));
    if (pageChanged && current.webContentsId !== null)
      this.permissions.release(current.webContentsId);
    const next = {
      ...current,
      ...patch,
      ...(pageChanged ? { permissionPrompts: [] } : {}),
      updatedAt: Date.now(),
    } satisfies BrowserSidebarTabSnapshot;
    const derived = deriveBrowserSnapshot(next);
    this.tabs.set(key, derived);
    if (
      current.annotationSuspended !== derived.annotationSuspended ||
      current.annotationPinsVisible !== derived.annotationPinsVisible ||
      current.annotationAgentControlled !== derived.annotationAgentControlled
    )
      this.syncAnnotationPresentation(derived);
    this.syncBackgroundThrottling(derived);
    this.emitState();
    const browserUseTab = this.browserUseTabs.get(key);
    if (browserUseTab) {
      this.browserUseTabs.set(key, {
        ...browserUseTab,
        title: derived.title,
        url: derived.url,
        webContentsId: derived.webContentsId,
        updatedAt: derived.updatedAt,
      });
      this.emitBrowserUseState();
    }
    return derived;
  }

  private unregisterTab(tabId: string): void {
    this.requestDestroyWebview(tabId, "closed");
    const tab = this.tabs.get(tabId);
    if (tab && tab.webContentsId !== null) {
      this.releaseGuestResources(tab.webContentsId);
    } else if (tab) {
      // No guest will acknowledge a teardown; one still on its way is refused when it attaches.
      this.runtimeRegistry.releaseHost(tab);
    }
    this.annotations.delete(tabId);
    this.sounds.forget(tabId);
    this.seenTabs.delete(tabId);
    this.shownTabs.delete(tabId);
    this.shownScales.delete(tabId);
    this.fileTabs.delete(tabId);
    this.tabs.delete(tabId);
    // A chat without tabs is no longer followed, so nothing would tell that it left the archive.
    if (tab && this.tabsOfConversation(tab.browserConversationId).length === 0)
      this.archivedConversations.delete(tab.browserConversationId);
    this.emitState();
  }

  /** A new presentation claimed the host whose guest is already alive: the page moves to it. */
  private remountGuest(
    key: string,
    host: BrowserSidebarPhysicalHostIdentity & { mountGeneration: number },
  ): void {
    const tab = this.tabs.get(key);
    if (!tab || tab.webContentsId === null || tab.mountGeneration === host.mountGeneration) return;
    const ownership = this.runtimeRegistry.getGuestOwnership(tab.webContentsId);
    if (
      ownership?.rendererInstanceId !== host.rendererInstanceId ||
      ownership.hostGeneration !== host.hostGeneration
    )
      return;
    this.pendingTeardowns.delete(key);
    this.updateTab(key, {
      mountGeneration: host.mountGeneration,
      lifecycleState: tab.lifecycleState === "suspending" ? "live-detached" : tab.lifecycleState,
    });
    this.events.publish({ kind: "webviewAttached", value: browserIdentity(tab) });
  }

  /** Everything Main holds for one guest, except the ownership its teardown still answers to. */
  private releaseGuestResources(webContentsId: number): void {
    this.clearBrowserImageDragForGuest(webContentsId);
    this.permissions.release(webContentsId);
    this.devices.forget(webContentsId);
    this.documentVersions.delete(webContentsId);
    this.presses.forget(webContentsId);
    const contents = this.electron.webContentsFromId(webContentsId);
    if (contents) this.forgetPage(contents);
    this.webContentsTabIds.delete(webContentsId);
    this.webContentsListeners.release(webContentsId);
  }

  /** What is kept for the page itself, to which its id no longer leads once it is destroyed. */
  private forgetPage(contents: BrowserWebContentsLike): void {
    this.navigations.delete(contents);
    this.searches.forget(contents);
    this.fork(this.pageEmulation.release(contents));
  }

  private detachWebview(tabId: string, webContentsId: number): void {
    const current = this.tabs.get(tabId);
    if (!current) return;
    this.releaseGuestResources(webContentsId);
    // A teardown is told twice, by the guest as it goes and by the renderer that ended it.
    if (current.webContentsId !== webContentsId) return;
    this.sounds.forget(tabId);
    this.seenTabs.delete(tabId);
    this.updateTab(tabId, {
      ...PAGE_AT_REST,
      webContentsId: null,
      isLoading: false,
      isWaitingForResponse: false,
      pendingUrl: undefined,
      lifecycleState:
        current.lifecycleState === "closing"
          ? "closed"
          : current.lifecycleState === "suspending"
            ? "suspended"
            : "live-detached",
    });
  }

  private ensureWebContentsListeners(
    tabId: string,
    webContentsId: number,
    contents: BrowserWebContentsLike,
  ): void {
    if (this.webContentsListeners.has(webContentsId)) return;

    this.webContentsListeners.acquire(webContentsId, () => {
      contents.setWindowOpenHandler(({ url, disposition }) => {
        this.routeWindowOpen(webContentsId, contents, url, disposition);
        return { action: "deny" };
      });

      const initialTab = this.tabs.get(tabId);
      if (initialTab && isLocalUrl(initialTab.pendingUrl ?? initialTab.url)) {
        contents.setBackgroundThrottling(false);
      }

      const dialogs = new BrowserPageDialogs((pageDialog) => {
        const key = this.webContentsTabIds.get(webContentsId) ?? tabId;
        if (this.tabs.has(key)) this.updateTab(key, { pageDialog });
      });
      this.pageDialogs.set(webContentsId, dialogs);
      const releaseDialogs = installBrowserPageDialogAdapter(
        contents,
        (info, callback) => {
          noteKeyboardIn(contents);
          dialogs.open(info, contents.getURL(), callback);
        },
        () => dialogs.settle(),
      );
      const disposers: Array<() => void> = [
        () => this.initialLoads.delete(webContentsId),
        () => this.media.forget(webContentsId),
        () => {
          releaseDialogs();
          if (contents.isDestroyed()) dialogs.settle();
          else dialogs.dismiss();
          this.pageDialogs.delete(webContentsId);
        },
      ];
      const add = (eventName: string, listener: (...args: unknown[]) => void) => {
        contents.on(eventName, listener);
        disposers.push(() => contents.removeListener(eventName, listener));
      };

      add("will-prevent-unload", (event) => {
        const key = this.webContentsTabIds.get(webContentsId);
        if (!key) return;
        const tab = this.tabs.get(key);
        const owner = this.runtimeRegistry.getGuestOwnership(webContentsId);
        const leave =
          this.browserUseTabs.has(key) ||
          (tab?.presented === true &&
            tab.visible === true &&
            owner !== null &&
            this.electron.confirmLeavePage(owner.ownerWebContentsId));
        if (leave) (event as { preventDefault(): void }).preventDefault();
      });
      add("destroyed", () => {
        dialogs.settle();
        const activeTabId = this.webContentsTabIds.get(webContentsId) ?? tabId;
        this.logger.info("Browser webContents destroyed", { tabId: activeTabId, webContentsId });
        this.forgetPage(contents);
        this.detachWebview(activeTabId, webContentsId);
        this.runtimeRegistry.releaseGuest(webContentsId);
      });
      add("context-menu", (...args) => {
        this.showBrowserContextMenu(webContentsId, contents, args[1] as BrowserContextMenuParams);
      });
      add("before-input-event", (event, input) => {
        if (input && event)
          this.routeGuestInput(contents, event as Electron.Event, input as Electron.Input);
      });
      disposers.push(onGuestPress(contents, () => this.notePersonPress(webContentsId)));
      add("before-input-event", (_event, input) => {
        const { type, key } = (input as Electron.Input | undefined) ?? {};
        // Escape puts an end to things, and permits a page nothing.
        if (type === "keyDown" && key !== "Escape") this.notePersonPress(webContentsId);
      });
      add("did-start-navigation", (...args) => {
        const event = args[0] as { isMainFrame?: boolean; isSameDocument?: boolean } | undefined;
        if ((event?.isMainFrame ?? args[3]) === false) return;
        if (event?.isSameDocument ?? args[2]) return;
        const url = readUrlFromEventArgs(args, contents.getURL());
        this.leaveDocument(webContentsId, url);

        this.fileTabs.delete(this.webContentsTabIds.get(webContentsId) ?? tabId);
        const current = this.navigations.get(contents);
        if (current?.phase === "requested" && sameDestination(current.url, url))
          current.phase = "started";
        else this.navigations.set(contents, { url, phase: "started" });
        this.updateTabForWebContents(webContentsId, contents, {
          pendingUrl: url,
          isLoading: true,
          isWaitingForResponse: true,
          errorMessage: undefined,
          failure: undefined,
        });
      });
      add("did-redirect-navigation", (...args) => {
        const event = args[0] as { isMainFrame?: boolean };
        if ((event.isMainFrame ?? args[3]) === false) return;
        const current = this.navigations.get(contents);
        if (current?.phase !== "started") return;
        current.url = readUrlFromEventArgs(args, current.url);
        this.updateTabForWebContents(webContentsId, contents, { pendingUrl: current.url });
      });

      const preventRestrictedNavigation = (args: unknown[]) => {
        const event = args[0] as { preventDefault?: () => void; isMainFrame?: boolean } | undefined;
        const isMainFrame = event?.isMainFrame ?? (typeof args[3] === "boolean" ? args[3] : true);
        const url = readUrlFromEventArgs(args, "");
        if (
          this.isRestrictedBrowserNavigation(
            webContentsId,
            url,
            isMainFrame ? "mainFrame" : "subFrame",
          )
        ) {
          event?.preventDefault?.();
          return;
        }
        if (!isMainFrame) return;
        const current = this.tabs.get(this.webContentsTabIds.get(webContentsId) ?? "");
        if (current && this.routeBrowserSurface(current, url)) event?.preventDefault?.();
      };
      for (const eventName of ["will-frame-navigate", "will-navigate", "will-redirect"]) {
        add(eventName, (...args) => preventRestrictedNavigation(args));
      }
      add("did-stop-loading", () => {
        if (contents.isLoading()) return;
        const snapshot = this.updateTabForWebContents(webContentsId, contents, {
          isLoading: false,
          isWaitingForResponse: false,
          pendingUrl: undefined,
        });
        this.recordVisit(contents, snapshot);
      });
      add("dom-ready", () => {
        this.sendGuestShortcuts(contents);
        contents.send("browser-annotation-saved", this.tabs.get(tabId)?.annotations ?? []);
        const tab = this.tabs.get(tabId);
        if (tab) this.syncAnnotationPresentation(tab);
        if (tab?.findState.query) this.searchPage(tabId, tab.findState.query, { byItself: true });
      });
      add("did-navigate", (...args) => {
        const url = readUrlFromEventArgs(args, contents.getURL());
        const current = this.navigations.get(contents);
        // Chromium can commit a different final address. Its current document
        // confirms that commit even if no matching redirect was observed.
        if (
          current &&
          this.isPending(tabId, contents, current) &&
          !sameDestination(current.url, url) &&
          !sameDestination(contents.getURL(), url)
        )
          return;
        this.clearBrowserImageDragForGuest(webContentsId);
        // The document before could still ask for something after the navigation had begun.
        this.leaveDocument(webContentsId, url);
        dialogs.committed();
        this.navigations.set(contents, { url, phase: "committed" });
        this.initialLoads.delete(webContentsId);
        // What Find asks for is searched again once the new page has its words.
        this.searches.forget(contents);
        // A tab that was emptied has a page to keep again.
        const { browserStorageId, documentVersion = 0, findState } = this.tabs.get(tabId) ?? {};
        if (browserStorageId) this.invalidatedPageStorageIds.delete(browserStorageId);
        this.updateTabForWebContents(webContentsId, contents, {
          url,
          documentVersion: documentVersion + 1,
          failure: undefined,
          errorMessage: undefined,
          isWaitingForResponse: false,
          pendingUrl: undefined,
          findState: awaitedFindState(findState?.query ?? ""),
        });
        // Chromium picks a zoom from records of its own, which the app's zoom gets into as well.
        this.syncPageZoom(tabId);
        this.askAboutAnnotating(tabId);
        // Space may be held since the document before, and would scroll this one as it loads.
        const tab = this.tabs.get(tabId);
        if (tab?.annotationSuspended) this.syncAnnotationPresentation(tab);
        this.fork(this.persistPageSnapshotForWebContents(webContentsId, contents));
      });
      add("did-navigate-in-page", (...args) => {
        if (args[2] === false) return;
        const url = readUrlFromEventArgs(args, contents.getURL());
        this.navigations.set(contents, { url, phase: "committed" });
        const snapshot = this.updateTabForWebContents(webContentsId, contents, {
          url,
          isWaitingForResponse: false,
          pendingUrl: undefined,
        });
        this.recordVisit(contents, snapshot);
      });
      add("page-title-updated", (...args) => {
        this.updateTabForWebContents(webContentsId, contents, {
          title: readTitleFromEventArgs(args, contents.getTitle()),
        });
        this.fork(this.persistPageSnapshotForWebContents(webContentsId, contents));
      });
      add("page-favicon-updated", (...args) => {
        const faviconUrl = readFaviconFromEventArgs(args);
        this.updateTabForWebContents(webContentsId, contents, { faviconUrl });
        this.fork(this.persistPageSnapshotForWebContents(webContentsId, contents));
      });
      add("found-in-page", (_event, result) => {
        const found = this.searches.read(contents, result as Electron.FoundInPageResult);
        const tab = this.tabs.get(this.webContentsTabIds.get(webContentsId) ?? tabId);
        if (!tab || !found) return;
        this.updateTabForWebContents(webContentsId, contents, {
          findState: { query: tab.findState.query, ...found },
        });
      });
      add("did-fail-load", (...args) => this.handleLoadFailure(webContentsId, contents, args));
      add("did-fail-provisional-load", (...args) =>
        this.handleLoadFailure(webContentsId, contents, args),
      );
      add("render-process-gone", (...args) => {
        this.clearBrowserImageDragForGuest(webContentsId);
        dialogs.settle();
        this.permissions.release(webContentsId);
        this.presses.forget(webContentsId);
        const tabKey = this.webContentsTabIds.get(webContentsId);
        const tab = tabKey ? this.tabs.get(tabKey) : null;
        if (!tabKey || !tab) return;
        this.navigations.delete(contents);
        const reason = readRenderProcessGoneReason(args);
        this.sounds.forget(tabKey);
        this.devices.forget(webContentsId);
        this.updateTab(tabKey, {
          ...PAGE_AT_REST,
          lifecycleState: "crashed",
          isLoading: false,
          isWaitingForResponse: false,
          failure: {
            kind: "crashed",
            failedUrl: tab.url,
            reason,
          },
          errorMessage: "The Browser page process stopped working",
        });
      });
      add("unresponsive", () => {
        const tabKey = this.webContentsTabIds.get(webContentsId);
        const tab = tabKey ? this.tabs.get(tabKey) : null;
        if (!tabKey || !tab) return;
        this.updateTab(tabKey, {
          failure: {
            kind: "crashed",
            failedUrl: tab.url,
            reason: "unresponsive",
          },
          errorMessage: "The Browser page is not responding",
        });
      });
      add("media-started-playing", () =>
        this.updateTabForWebContents(webContentsId, contents, { mediaActive: true }),
      );
      add("media-paused", () =>
        this.updateTabForWebContents(webContentsId, contents, { mediaActive: false }),
      );
      add("audio-state-changed", () => {
        const key = this.webContentsTabIds.get(webContentsId);
        if (!key || !this.isCurrentBrowserGuest(contents)) return;
        this.sounds.observe(key, contents.isCurrentlyAudible?.() === true);
        this.syncSound(key);
      });

      return () => {
        if (!contents.isDestroyed()) {
          contents.setWindowOpenHandler(() => ({ action: "deny" }));
        }
        for (const dispose of disposers) dispose();
      };
    });
  }

  private updateTabForWebContents(
    webContentsId: number,
    contents: BrowserWebContentsLike,
    patch: Partial<
      Omit<BrowserSidebarTabSnapshot, "browserConversationId" | "browserTabId" | "updatedAt">
    >,
  ): BrowserSidebarTabSnapshot | null {
    const tabId = this.webContentsTabIds.get(webContentsId);
    if (!tabId || !this.isCurrentBrowserGuest(contents)) return null;
    return this.refreshSnapshotFromWebContents(tabId, contents, patch);
  }

  private refreshSnapshotFromWebContents(
    tabId: string,
    contents: BrowserWebContentsLike,
    patch: Partial<
      Omit<BrowserSidebarTabSnapshot, "browserConversationId" | "browserTabId" | "updatedAt">
    > = {},
  ): BrowserSidebarTabSnapshot | null {
    const current = this.tabs.get(tabId);
    if (!current) return null;
    if (contents.isDestroyed()) return current;

    const pending = "pendingUrl" in patch ? patch.pendingUrl : current.pendingUrl;
    const shown = contents.getURL();
    const url = patch.url ?? pending ?? settledAddress(current, shown);
    const title =
      typeof patch.title === "string"
        ? patch.title
        : contents.getTitle() || current.title || "New tab";

    return this.updateTab(tabId, {
      url: directBrowserUrl(url),
      title,
      stoppedBeforeFirstPage:
        this.navigations.get(contents)?.phase === "stopped" &&
        (this.initialLoads.has(contents.id) || isBlankBrowserUrl(shown)),
      isLoading: contents.isLoading(),
      canGoBack: contents.canGoBack(),
      canGoForward: contents.canGoForward(),
      ...patch,
    });
  }

  private handleLoadFailure(
    webContentsId: number,
    contents: BrowserWebContentsLike,
    args: unknown[],
  ): void {
    const key = this.webContentsTabIds.get(webContentsId);
    if (!key || args[4] === false) return;
    const code = readErrorCodeFromEventArgs(args) ?? 0;
    if (code === -3) return;
    const url = readUrlFromEventArgs(args, contents.getURL());
    const current = this.navigations.get(contents);
    if (!current || !this.isPending(key, contents, current) || !sameDestination(current.url, url))
      return;
    this.failNavigation(key, contents, url, code, readErrorDescriptionFromEventArgs(args));
  }

  private failNavigation(
    key: string,
    contents: BrowserWebContentsLike,
    url: string,
    code: number,
    description?: string,
  ): void {
    this.navigations.set(contents, { url, phase: "failed" });
    const { documentVersion = 0 } = this.tabs.get(key) ?? {};
    this.refreshSnapshotFromWebContents(key, contents, {
      url,
      documentVersion: documentVersion + 1,
      isLoading: false,
      isWaitingForResponse: false,
      pendingUrl: undefined,
      failure: classifyBrowserPageFailure(code, url, description),
      errorMessage: description ?? "Failed to load page",
    });
  }

  /** Gives a page's debugger session what its tab asks for: the color scheme and the size. */
  private syncPageEmulation(key: string, contents: BrowserWebContentsLike): Effect.Effect<void> {
    return Effect.suspend(() => {
      const tab = this.tabs.get(key);
      if (!tab) return Effect.void;
      const themeVariant = this.themeVariantsByViewScope.get(tab.browserViewScopeId) ?? "light";
      return Effect.all(
        [this.syncPageColorScheme(tab, contents, themeVariant), this.syncPageViewport(key)],
        { concurrency: "unbounded", discard: true },
      );
    });
  }

  /** The size a tab's page was given, by its person or an Agent. Null while it takes that of its place. */
  private heldPageSize(tab: BrowserSidebarTabSnapshot): BrowserPageViewport | null {
    const agentSize = this.browserUseTabs.get(browserTabKey(tab))?.viewportSize;
    return resolveBrowserPageViewport(effectiveBrowserDeviceToolbar(tab.deviceToolbar, agentSize));
  }

  /** Holds a tab's page at the size it was given, or lets it take the size it is shown at. */
  private syncPageViewport(key: string): Effect.Effect<void> {
    return Effect.suspend(() => {
      const tab = this.tabs.get(key);
      const contents = tab && this.getAttachedWebContents(tab);
      if (!contents) return Effect.void;
      return this.pageEmulation.syncViewport(contents, this.heldPageSize(tab)).pipe(
        Effect.tap((result) =>
          result.ok ||
          result.reason === "debugger-unavailable" ||
          result.reason === "target-destroyed"
            ? Effect.void
            : Effect.sync(() =>
                this.logger.warn("Browser page size could not be synchronized", {
                  ...browserIdentity(tab),
                  reason: result.reason,
                }),
              ),
        ),
        Effect.asVoid,
      );
    });
  }

  /** Zooms the site of the page a tab is on, in every tab that shows it. */
  private zoomSite(key: string, zoom: BrowserPageZoom): Effect.Effect<void> {
    return Effect.suspend(() => {
      const tab = this.tabs.get(key);
      if (!tab) return Effect.void;
      return this.siteZooms
        .set(
          readCommittedPageUrl(tab, this.getAttachedWebContents(tab)),
          resolveBrowserPageZoom(tab.zoomPercent, zoom),
        )
        .pipe(Effect.andThen(Effect.sync(() => this.syncPageZooms())));
    });
  }

  /** Loads a guest's page again. Returns false when the guest shows no tab. */
  reloadGuest(guestWebContentsId: number, ignoreCache: boolean): boolean {
    const tab = this.tabs.get(this.webContentsTabIds.get(guestWebContentsId) ?? "");
    if (!tab) return false;
    this.fork(
      this.handleCommand({ type: "reload", ...browserIdentity(tab), ignoreCache }).pipe(
        Effect.ignore,
      ),
    );
    return true;
  }

  /** Zooms the site of a guest's page. Returns false when the guest shows no tab. */
  zoomGuest(guestWebContentsId: number, zoom: BrowserPageZoom): boolean {
    const key = this.webContentsTabIds.get(guestWebContentsId);
    if (!key) return false;
    this.fork(this.zoomSite(key, zoom));
    return true;
  }

  /** Shows every page at the zoom of its site. */
  syncPageZooms(): void {
    for (const key of this.tabs.keys()) this.syncPageZoom(key);
  }

  private syncPageZoom(key: string): void {
    const tab = this.tabs.get(key);
    if (!tab) return;
    const contents = this.getAttachedWebContents(tab);
    const zoomPercent = this.siteZooms.get(readCommittedPageUrl(tab, contents));
    if (contents && Math.round(contents.getZoomFactor() * 100) !== zoomPercent)
      contents.setZoomFactor(zoomPercent / 100);
    this.updateTab(key, { zoomPercent });
  }

  private syncPageColorScheme(
    identity: BrowserSidebarTabIdentity,
    contents: BrowserWebContentsLike,
    themeVariant: BrowserSidebarThemeVariant,
  ): Effect.Effect<void> {
    return this.pageEmulation.syncColorScheme(contents, themeVariant).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          if (contents.isDestroyed()) return;
          const context = {
            ...browserIdentity(identity),
            themeVariant,
            webContentsId: contents.id,
          };
          if (result.ok) {
            this.logger.debug("Browser page color scheme synchronized", context);
            return;
          }
          this.logger.warn("Browser page color scheme could not be synchronized", {
            ...context,
            reason: result.reason,
          });
        }),
      ),
      Effect.asVoid,
    );
  }

  private setThemeVariantForViewScope(
    browserViewScopeId: string,
    themeVariant: BrowserSidebarThemeVariant,
  ): void {
    const previousThemeVariant = this.themeVariantsByViewScope.get(browserViewScopeId);
    this.themeVariantsByViewScope.set(browserViewScopeId, themeVariant);
    if (previousThemeVariant === themeVariant) return;

    for (const tab of this.tabs.values()) {
      if (tab.browserViewScopeId !== browserViewScopeId) continue;
      const contents = this.getAttachedWebContents(tab);
      if (contents) this.fork(this.syncPageColorScheme(tab, contents, themeVariant));
    }
  }

  private readSavedPage(
    browserStorageId: string,
    identity: BrowserSidebarTabIdentity,
  ): Effect.Effect<BrowserSerializedPage | null> {
    const pageStore = this.pageStore;
    if (!pageStore) return Effect.succeed(null);
    return pageStore.get(browserStorageId).pipe(
      Effect.flatMap((page) => {
        if (!page) return Effect.succeed(null);
        const hasMatchingIdentity =
          page.identity.browserConversationId === identity.browserConversationId &&
          page.identity.browserViewScopeId === identity.browserViewScopeId &&
          page.identity.browserTabId === identity.browserTabId;
        if (hasMatchingIdentity) return Effect.succeed(page);

        this.invalidatedPageStorageIds.add(browserStorageId);
        return pageStore.delete(browserStorageId).pipe(Effect.as(null));
      }),
    );
  }

  private canAdoptProvisionalBrowserStorage(tab: BrowserSidebarTabSnapshot): boolean {
    return (
      tab.browserStorageId === `browser:legacy:${tab.browserTabId}` &&
      tab.webContentsId === null &&
      tab.lifecycleState === "cold"
    );
  }

  private adoptProvisionalBrowserStorage(
    tab: BrowserSidebarTabSnapshot,
    browserStorageId: string,
  ): Effect.Effect<BrowserSidebarTabSnapshot> {
    return Effect.gen(
      function* (this: BrowserState) {
        const key = browserTabKey(tab);
        const previousBrowserStorageId = tab.browserStorageId;
        if (!previousBrowserStorageId) {
          throw new Error("Provisional Browser storage identity is unavailable");
        }

        this.runtimeRegistry.releaseHost(tab);
        this.invalidatedPageStorageIds.delete(browserStorageId);
        let savedPage = yield* this.readSavedPage(browserStorageId, tab);
        if (!savedPage && this.pageStore) {
          yield* this.pageStore.reassociate(previousBrowserStorageId, browserStorageId);
          savedPage = yield* this.readSavedPage(browserStorageId, tab);
        }

        this.invalidatedPageStorageIds.delete(previousBrowserStorageId);

        const snapshot = this.updateTab(key, {
          browserStorageId,
          ...(savedPage
            ? {
                audioMuted: savedPage.audioMuted === true,
                faviconUrl: savedPage.faviconUrl,
                hasBrowserPage: !isBlankBrowserUrl(savedPage.url),
                pageActionsDisabled: isBlankBrowserUrl(savedPage.url),
                pendingUrl: undefined,
                title: savedPage.title,
                url: savedPage.url,
                zoomPercent: this.siteZooms.get(savedPage.url),
              }
            : {}),
        });
        this.logger.info("Migrated provisional Browser storage identity", {
          ...browserIdentity(tab),
        });
        return snapshot;
      }.bind(this),
    );
  }

  private startPage(
    key: string,
    contents: BrowserWebContentsLike,
    tab: BrowserSidebarTabSnapshot,
  ): Effect.Effect<void> {
    return Effect.gen(
      function* (this: BrowserState) {
        const url = tab.pendingUrl ?? tab.url;
        const request: BrowserNavigation = { url, phase: "requested" };
        this.navigations.set(contents, request);
        const page =
          tab.browserStorageId &&
          !tab.pendingUrl &&
          !this.invalidatedPageStorageIds.has(tab.browserStorageId)
            ? yield* this.readSavedPage(tab.browserStorageId, tab)
            : null;
        if (!this.isPending(key, contents, request)) return;
        const history = contents.navigationHistory;
        if (!page || !history) {
          this.loadPage(key, contents, url);
          return;
        }
        request.url = page.navigation.entries[page.navigation.currentIndex]?.url ?? page.url;
        this.updateTab(key, {
          url: request.url,
          lifecycleState: "restoring",
          isLoading: true,
          isWaitingForResponse: true,
          failure: undefined,
          errorMessage: undefined,
        });
        const { entries, currentIndex: index } = page.navigation;
        yield* Effect.raceFirst(
          arrivalOf(contents),
          this.runNavigation(
            key,
            contents,
            request,
            () => history.restore({ entries, index }),
            (error) => {
              // A native failure already describes the destination. Fall back only
              // when the history operation itself failed before a terminal event.
              this.logger.warn("Could not restore Browser history", {
                error: readBoundedErrorMessage(error),
              });
              this.loadPage(key, contents, page.url);
            },
          ),
        );
        const current = this.tabs.get(key);
        if (!this.isCurrentBrowserGuest(contents) || current?.lifecycleState !== "restoring")
          return;
        this.updateTab(key, {
          lifecycleState: current.presented ? "live-attached" : "live-detached",
        });
      }.bind(this),
    );
  }

  private isPending(
    key: string,
    contents: BrowserWebContentsLike,
    request: BrowserNavigation,
  ): boolean {
    return (
      this.isCurrentBrowserGuest(contents) &&
      this.tabs.get(key)?.webContentsId === contents.id &&
      this.navigations.get(contents) === request &&
      (request.phase === "requested" || request.phase === "started")
    );
  }

  private loadPage(key: string, contents: BrowserWebContentsLike, url: string): void {
    const request: BrowserNavigation = { url, phase: "requested" };
    this.navigations.set(contents, request);
    this.fork(
      this.runNavigation(
        key,
        contents,
        request,
        () => contents.loadURL(url),
        (error) => {
          const code =
            error &&
            typeof error === "object" &&
            "errno" in error &&
            typeof error.errno === "number"
              ? error.errno
              : 0;
          this.failNavigation(key, contents, request.url, code, readBoundedErrorMessage(error));
        },
      ),
    );
  }

  private runNavigation(
    key: string,
    contents: BrowserWebContentsLike,
    request: BrowserNavigation,
    start: () => Promise<void>,
    failed: (error: unknown) => void,
  ): Effect.Effect<void> {
    return Effect.suspend(() => {
      if (!this.isPending(key, contents, request)) return Effect.void;
      return Effect.tryPromise({ try: start, catch: (error) => error }).pipe(
        Effect.catch((error) =>
          Effect.sync(() => {
            if (!this.isPending(key, contents, request)) return;
            if (!endedWithoutPage(error)) return failed(error);
            request.phase = "stopped";
            this.refreshSnapshotFromWebContents(key, contents, {
              pendingUrl: undefined,
              isWaitingForResponse: false,
            });
          }),
        ),
      );
    });
  }

  private recordVisit(
    contents: BrowserWebContentsLike,
    snapshot: BrowserSidebarTabSnapshot | null,
  ): void {
    if (!snapshot || this.navigations.get(contents)?.phase !== "committed") return;
    if (this.historyStore)
      this.fork(this.historyStore.record({ url: snapshot.url, title: snapshot.title }));
    this.fork(this.persistPageSnapshotForWebContents(contents.id, contents));
  }

  private persistPageSnapshotForWebContents(
    webContentsId: number,
    contents: BrowserWebContentsLike,
  ): Effect.Effect<void> {
    const tabId = this.webContentsTabIds.get(webContentsId);
    const pageStore = this.pageStore;
    const navigationHistory = contents.navigationHistory;
    if (!tabId || !pageStore || !navigationHistory || !this.isCurrentBrowserGuest(contents))
      return Effect.void;
    if (this.navigations.get(contents)?.phase !== "committed") return Effect.void;
    const tab = this.tabs.get(tabId);
    const browserStorageId = tab?.browserStorageId;
    if (!tab || !browserStorageId || this.invalidatedPageStorageIds.has(browserStorageId)) {
      return Effect.void;
    }

    let entries: BrowserSerializedPage["navigation"]["entries"];
    let currentIndex: number;
    try {
      entries = navigationHistory.getAllEntries().map((entry) => ({
        ...(entry.pageState === undefined ? {} : { pageState: entry.pageState }),
        title: entry.title,
        url: entry.url,
      }));
      currentIndex = navigationHistory.getActiveIndex();
    } catch (error) {
      this.logger.debug("Browser navigation history is not snapshot-ready", {
        ...browserIdentity(tab),
        error: readBoundedErrorMessage(error),
      });
      return Effect.void;
    }
    if (entries.length === 0 || currentIndex < 0 || currentIndex >= entries.length) {
      return Effect.void;
    }

    const active = entries[currentIndex];
    if (!active || !sameDestination(active.url, tab.url)) return Effect.void;
    return pageStore.set({
      schemaVersion: 1,
      runtime: "electron-webview",
      browserStorageId,
      identity: browserIdentity(tab),
      title: tab.title,
      url: active.url,
      ...(tab.faviconUrl === undefined ? {} : { faviconUrl: tab.faviconUrl }),
      ...(tab.audioMuted ? { audioMuted: true } : {}),
      updatedAt: Date.now(),
      navigation: {
        currentIndex,
        entries,
      },
    });
  }

  private enforceBrowserTabBudget(browserViewScopeId: string): void {
    const entries = [...this.tabs.entries()]
      .filter(([, tab]) => tab.browserViewScopeId === browserViewScopeId)
      .map(([key, tab]) => {
        const contents = this.getAttachedWebContents(tab);
        return {
          ...browserIdentity(tab),
          activeDownload: tab.activeDownload === true,
          browserUseActive: this.browserUseTabs.has(key),
          captureActive: contents !== null && this.pictures.isTaking(contents),
          isLoading: tab.isLoading,
          lastSelectedAt: tab.lastSelectedAt ?? 0,
          lifecycleState:
            tab.lifecycleState ?? (tab.webContentsId === null ? "cold" : "live-detached"),
          mediaActive: tab.mediaActive === true,
          onAir: isBrowserPageOnAir(tab),
          presented: tab.presented === true,
          retired: this.archivedConversations.get(tab.browserConversationId)?.retired === true,
          updatedAt: tab.updatedAt,
        };
      });
    for (const candidate of selectBrowserTabsToSuspend(entries)) {
      this.fork(this.suspendBrowserTab(browserTabKey(candidate)));
    }
  }

  private suspendBrowserTab(tabId: string): Effect.Effect<void> {
    return Effect.gen(
      function* (this: BrowserState) {
        const tab = this.tabs.get(tabId);
        if (
          !tab ||
          tab.lifecycleState !== "live-detached" ||
          tab.webContentsId === null ||
          this.pendingTeardowns.has(tabId)
        ) {
          return;
        }
        const contents = this.getAttachedWebContents(tab);
        if (!contents) return;
        yield* this.persistPageSnapshotForWebContents(tab.webContentsId, contents);
        const current = this.tabs.get(tabId);
        if (
          !current ||
          current.webContentsId !== tab.webContentsId ||
          current.lifecycleState !== "live-detached"
        ) {
          return;
        }
        this.updateTab(tabId, { lifecycleState: "suspending" });
        this.requestDestroyWebview(tabId, "suspend");
      }.bind(this),
    );
  }

  private requestDestroyWebview(
    tabId: string,
    reason: BrowserSidebarDestroyWebviewRequest["reason"],
  ): void {
    const tab = this.tabs.get(tabId);
    if (!tab || tab.webContentsId === null) return;
    this.permissions.release(tab.webContentsId);

    const teardownId = `browser-webview-teardown-${++this.teardownSequence}`;
    const request: BrowserSidebarDestroyWebviewRequest = {
      ...browserIdentity(tab),
      mountGeneration: tab.mountGeneration,
      reason,
      teardownId,
    };
    this.pendingTeardowns.set(tabId, { ...request, webContentsId: tab.webContentsId });
    this.runtimeRegistry.markPendingTeardown(tab, true);
    this.logger.info("Browser destroy webview requested", {
      ...browserIdentity(tab),
      mountGeneration: tab.mountGeneration,
      reason,
      teardownId,
    });
    this.events.publish({ kind: "destroyWebview", value: request });
  }

  /** The window that has a page. */
  private windowOf(contents: BrowserWebContentsLike): BrowserWebContentsLike | null {
    const ownership = this.runtimeRegistry.getGuestOwnership(contents.id);
    const window = ownership && this.electron.webContentsFromId(ownership.ownerWebContentsId);
    return window?.isDestroyed() ? null : window;
  }

  /** The page attached to a tab, while it lives. */
  private getAttachedWebContents(tab: BrowserSidebarTabSnapshot): BrowserWebContentsLike | null {
    if (tab.webContentsId === null) return null;
    const contents = this.electron.webContentsFromId(tab.webContentsId);
    return contents?.isDestroyed() ? null : contents;
  }

  private emitState(): void {
    this.events.publish({ kind: "state", value: this.getStateSnapshot() });
  }

  private emitBrowserUseState(): void {
    this.events.publish({ kind: "browserUseState", value: this.getBrowserUseStateSnapshot() });
  }

  private handleBrowserUseCommand(command: BrowserUseCommand): void {
    if (command.type === "browser-use-upsert-tab") {
      const key = browserTabKey(command.tab);
      const conversationScopeKey = browserConversationScopeKey(command.tab);
      const snapshot = this.tabs.get(key);
      const contents = snapshot ? this.getAttachedWebContents(snapshot) : null;
      this.assertBrowserUseNavigationAllowed(
        command.tab,
        contents?.getURL() || snapshot?.url || command.tab.url,
      );
      this.browserUseTabs.set(key, {
        ...command.tab,
        updatedAt: Date.now(),
      });
      if (!this.browserUseActiveTabIdsByConversationScope.has(conversationScopeKey)) {
        this.browserUseActiveTabIdsByConversationScope.set(
          conversationScopeKey,
          command.tab.browserTabId,
        );
      }
      if (snapshot) {
        this.syncBackgroundThrottling(snapshot);
        this.putAwayRetiredPages(this.updateTab(key, { annotationAgentControlled: true }));
      }
      this.emitBrowserUseState();
      return;
    }

    if (command.type === "browser-use-release-tab") {
      const key = browserTabKey(command);
      const released = this.browserUseTabs.get(key);
      if (!released) return;
      this.browserUseTabs.delete(key);
      if (released.viewportSize) this.fork(this.syncPageViewport(key));
      const cursor = this.browserUseCursors.get(key);
      if (cursor) {
        this.events.publish({
          kind: "browserUseCursor",
          value: {
            ...cursor,
            animateMovement: false,
            visible: false,
            updatedAt: Date.now(),
          },
        });
      }
      if (this.tabs.has(key)) {
        this.putAwayRetiredPages(this.updateTab(key, { annotationAgentControlled: false }));
      }
      this.browserUseCursors.delete(key);
      this.pendingBrowserUsePresentations.delete(key);
      const conversationScopeKey = browserConversationScopeKey(command);
      if (
        this.browserUseActiveTabIdsByConversationScope.get(conversationScopeKey) ===
        command.browserTabId
      ) {
        this.browserUseActiveTabIdsByConversationScope.delete(conversationScopeKey);
      }
      this.events.publish({ kind: "pageReleased", value: browserIdentity(command) });
      this.emitBrowserUseState();
      return;
    }

    if (command.type === "browser-use-set-active-tab") {
      const conversationScopeKey = browserConversationScopeKey(command);
      if (command.browserTabId === null) {
        this.browserUseActiveTabIdsByConversationScope.delete(conversationScopeKey);
      } else {
        this.browserUseActiveTabIdsByConversationScope.set(
          conversationScopeKey,
          command.browserTabId,
        );
      }
      this.emitBrowserUseState();
      return;
    }

    if (command.type === "browser-use-resolve-presentation") {
      this.resolveBrowserUsePresentation(command.result);
      return;
    }

    if (command.type === "browser-use-set-cursor") {
      this.browserUseCursors.set(browserTabKey(command.cursor), command.cursor);
      this.events.publish({ kind: "browserUseCursor", value: command.cursor });
      this.emitBrowserUseState();
    }
  }

  /** The size an Agent holds a page at is part of its control, and ends with it. */
  private setBrowserUseViewportSize(
    identity: BrowserSidebarTabIdentity,
    viewportSize: BrowserUseTabState["viewportSize"],
  ): void {
    const key = browserTabKey(identity);
    const tab = this.browserUseTabs.get(key);
    if (!tab || tab.viewportSize === viewportSize) return;
    this.browserUseTabs.set(key, { ...tab, viewportSize, updatedAt: Date.now() });
    this.emitBrowserUseState();
  }
}

function deriveBrowserSnapshot(snapshot: BrowserSidebarTabSnapshot): BrowserSidebarTabSnapshot {
  const hasBrowserPage = !isBlankBrowserUrl(snapshot.url);
  return {
    ...snapshot,
    isWaitingForResponse: snapshot.isWaitingForResponse ?? false,
    hasBrowserPage,
    pageActionsDisabled: !hasBrowserPage || snapshot.url.trim().length === 0,
    interactionMode: snapshot.interactionMode ?? "browse",
    findState: snapshot.findState ?? DEFAULT_BROWSER_SIDEBAR_FIND_STATE,
  };
}

function isBrowserUseCommand(command: BrowserSidebarCommand): command is BrowserUseCommand {
  return (
    command.type === "browser-use-upsert-tab" ||
    command.type === "browser-use-release-tab" ||
    command.type === "browser-use-set-active-tab" ||
    command.type === "browser-use-resolve-presentation" ||
    command.type === "browser-use-set-cursor"
  );
}

function readUrlFromEventArgs(args: unknown[], fallback: string): string {
  const event = args[0] as { url?: unknown } | undefined;
  if (typeof event?.url === "string") return event.url;
  return (
    args.find((arg): arg is string => typeof arg === "string" && /^[a-z][a-z\d+.-]*:/i.test(arg)) ??
    fallback
  );
}

function readTitleFromEventArgs(args: unknown[], fallback: string): string {
  for (const arg of args) {
    if (typeof arg === "string" && arg.trim().length > 0) return arg.trim();
  }
  return fallback;
}

function readFaviconFromEventArgs(args: unknown[]): string | undefined {
  for (const arg of args) {
    if (!Array.isArray(arg)) continue;
    const favicon = arg.find((item): item is string => typeof item === "string" && item.length > 0);
    if (favicon) return favicon;
  }
  return undefined;
}

function readErrorCodeFromEventArgs(args: unknown[]): number | null {
  for (const arg of args) {
    if (typeof arg === "number" && Number.isFinite(arg)) return arg;
  }
  return null;
}

function readErrorDescriptionFromEventArgs(args: unknown[]): string | undefined {
  for (const arg of args) {
    if (typeof arg !== "string") continue;
    if (
      arg.startsWith("http:") ||
      arg.startsWith("https:") ||
      arg.startsWith("file:") ||
      arg.startsWith("about:")
    )
      continue;
    if (arg.trim().length > 0) return arg.trim();
  }
  return undefined;
}

/**
 * Whether a load ended with nothing to show and nothing wrong: something replaced or stopped it, or
 * its address has a file, no content or another app to open it. Electron calls all of the latter
 * ERR_FAILED; what really goes wrong has an event of its own, which comes first.
 */
function endedWithoutPage(error: unknown): boolean {
  if (!error || typeof error !== "object" || !("code" in error)) return false;
  return error.code === "ERR_ABORTED" || error.code === "ERR_FAILED";
}

function classifyBrowserPageFailure(
  errorCode: number | null,
  failedUrl: string,
  description: string | undefined,
): BrowserSidebarTabSnapshot["failure"] {
  const code = errorCode ?? 0;
  const normalizedDescription = description?.toLowerCase() ?? "";
  if (code === -6 && failedUrl.startsWith("file:"))
    return { kind: "file-missing", failedUrl, code };
  if (code === -105 || normalizedDescription.includes("name_not_resolved")) {
    return { kind: "dns", failedUrl, code };
  }
  if (code === -106 || normalizedDescription.includes("internet_disconnected")) {
    return { kind: "offline", failedUrl, code };
  }
  if (code === -102 || normalizedDescription.includes("connection_refused")) {
    return { kind: "refused", failedUrl, code };
  }
  if (code === -118 || normalizedDescription.includes("timed_out")) {
    return { kind: "timeout", failedUrl, code };
  }
  if ((code <= -200 && code >= -299) || normalizedDescription.includes("cert_")) {
    return { kind: "certificate", failedUrl, code };
  }
  return {
    kind: "generic",
    failedUrl,
    code,
    description: description?.slice(0, 512) ?? "Failed to load page",
  };
}

function readBoundedErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/(https?:\/\/[^\s?#]+)[?#][^\s]*/gi, "$1")
    .slice(0, 512);
}

function readRenderProcessGoneReason(args: unknown[]): string {
  for (const arg of args) {
    if (!arg || typeof arg !== "object") continue;
    const reason = (arg as { reason?: unknown }).reason;
    if (typeof reason === "string" && reason.length > 0) {
      return reason.slice(0, 128);
    }
  }
  return "crashed";
}
