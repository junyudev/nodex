import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { WebContentsDestructionSubscriptions } from "../platform/electron/WebContentsDestructionSubscriptions";
import { makeBrowserPermissionStore } from "../browser/browser-permission-store";
import type { BrowserPagePictures } from "../browser/browser-page-pictures";
import type { BrowserSessionPermissions } from "../browser/browser-session-permissions";
import { ElectronClipboard } from "../platform/electron/ElectronClipboard";
import * as FileSystem from "effect/FileSystem";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { TemporaryAssets } from "../local-store/TemporaryAssets";
import type {
  BrowserBrowsingDataClearResult,
  BrowserBrowsingDataKind,
  BrowserSidebarBrowserUseStateSnapshot,
  BrowserSidebarCommand,
  BrowserSidebarCommandResult,
  BrowserSidebarPhysicalHostIdentity,
  BrowserSidebarLocalServerThumbnailRequest,
  BrowserSidebarOpenNewTabRequest,
  BrowserSidebarStateSnapshot,
  BrowserSidebarTabIdentity,
  BrowserSidebarTabSnapshot,
  BrowserSidebarWebviewDestroyed,
  BrowserUseCursorState,
  BrowserUsePresentationRequest,
  BrowserUseTabState,
} from "../../shared/browser-sidebar";
import {
  BrowserState,
  type BrowserLocalServerThumbnailAdmission,
  type BrowserNavigationBlockedEvent,
} from "./BrowserState";
import {
  makeBrowserHistoryRuntime,
  type BrowserHistoryRuntime,
} from "../browser/browser-history-store";
import {
  makeBrowserLocalServerRuntime,
  type BrowserLocalServerRuntime,
} from "../browser/browser-local-server-runtime";
import {
  makeBrowserLocalServerThumbnailRuntime,
  type BrowserLocalServerThumbnailRuntime,
} from "../browser/browser-local-server-thumbnail";
import { makeBrowserPageRuntime } from "../browser/browser-page-store";
import { makeBrowserSiteZoomStore } from "../browser/browser-site-zoom-store";
import {
  make as makeBrowserSidebarEventHub,
  type BrowserSidebarEventHubService,
} from "../browser/BrowserSidebarEventHub";
import { makeBrowserPageEmulationRuntime } from "../browser/browser-page-emulation";
import {
  type BrowserAttachmentAuthorizationResult,
  makeBrowserRuntimeRegistry,
} from "../browser/browser-runtime-registry";
import { makeBrowserWebContentsListenerRuntime } from "../browser/BrowserWebContentsListenerRuntime";
import {
  browserElectronPlatform,
  type BrowserWebContentsLike,
} from "../platform/electron/BrowserElectronPlatform";
import { ElectronNet } from "../platform/electron/ElectronNet";
import { ElectronPrivacy } from "../platform/electron/ElectronPrivacy";
import { BrowserSiteStatusRuntime } from "../host-runtime/BrowserSiteStatusRuntime";

export interface BrowserCommandContext {
  readonly browserViewScopeId?: string;
  readonly ownerWebContentsId?: number;
}

export interface BrowserUseRouteIdentity {
  readonly browserConversationId: string;
  readonly browserViewScopeId: string;
  readonly codexSessionId: string;
  readonly ownerWebContentsId: number;
  readonly projectId: string | null;
}

/**
 * Synchronous host seam used only inside Electron's webview attachment callbacks.
 * It owns identity admission; asynchronous Browser behavior stays on BrowserApplication.
 */
export interface BrowserGuestHost {
  readonly configureShortcuts: BrowserState["configureGuestShortcuts"];
  readonly forwardPageShortcut: BrowserState["forwardGuestPageShortcut"];
  readonly authorizeAttachment: (
    ownerWebContentsId: number,
    route: BrowserSidebarPhysicalHostIdentity,
  ) => BrowserAttachmentAuthorizationResult;
  /** Adopts an attached guest, or returns false when the caller must close it. */
  readonly attach: (
    attachToken: string,
    ownerWebContentsId: number,
    guestWebContentsId: number,
  ) => boolean;
  readonly endImageDrag: (guestWebContentsId: number, dragToken: string) => void;
  readonly getIdentity: (guestWebContentsId: number) => BrowserSidebarTabIdentity | null;
  readonly getOwnerWebContentsId: (guestWebContentsId: number) => number | null;
  readonly isAuthorized: (guestWebContentsId: number) => boolean;
  readonly routeNavigation: (guestWebContentsId: number | undefined, url: string) => boolean;
  readonly isNavigationRestricted: (
    guestWebContentsId: number | undefined,
    url: string,
    resourceType?: string,
  ) => boolean;
  readonly isRegisteredStorage: (
    identity: BrowserSidebarTabIdentity,
    browserStorageId: string | undefined,
  ) => boolean;
  readonly releaseOwner: (ownerWebContentsId: number) => void;
  readonly revokeAttachment: (attachToken: string) => void;
  readonly startImageDrag: (
    guestWebContentsId: number,
    sourceUrl: string,
    dragToken: string,
  ) => boolean;
  /** The person has pressed in a guest's page. */
  readonly notePress: BrowserState["notePersonPress"];
  /** Loads a guest's page again, or returns false when the guest shows no Browser page. */
  readonly reloadPage: BrowserState["reloadGuest"];
  /** Zooms the site of a guest's page, or returns false when the guest shows no Browser page. */
  readonly zoomPage: BrowserState["zoomGuest"];
  /** Shows every page at the zoom of its site again after something else zoomed it. */
  readonly restorePageZooms: () => void;
}

/** Browser state projection consumed by profile and presentation capabilities. */
export interface BrowserProjection {
  readonly completeAnnotationEvidence: BrowserState["completeAnnotationEvidence"];
  readonly admitLocalServerThumbnail: (
    input: BrowserSidebarLocalServerThumbnailRequest,
  ) => BrowserLocalServerThumbnailAdmission;
  readonly getBrowserUseState: () => BrowserSidebarBrowserUseStateSnapshot;
  readonly getState: () => BrowserSidebarStateSnapshot;
  readonly getTab: (identity: BrowserSidebarTabIdentity) => BrowserSidebarTabSnapshot | null;
  readonly getWebContents: (identity: BrowserSidebarTabIdentity) => BrowserWebContentsLike | null;
  readonly hasPresentedSurfaceForThread: (threadId: string, ownerWebContentsId?: number) => boolean;
  readonly isBrowserUseIdentity: (identity: BrowserSidebarTabIdentity) => boolean;
  readonly listPendingPresentations: (
    browserViewScopeId: string,
  ) => readonly BrowserUsePresentationRequest[];
  readonly setDownloadActive: (
    identity: BrowserSidebarTabIdentity,
    activeDownload: boolean,
  ) => void;
}

/** Narrow synchronous adapter used by the physical IAB Promise protocol. */
export interface BrowserAutomationHost {
  readonly assertNavigationAllowed: (identity: BrowserSidebarTabIdentity, url: string) => void;
  readonly subscribeNavigationBlocked: (
    listener: (event: BrowserNavigationBlockedEvent) => void,
  ) => () => void;
  /** Offers an Agent each tab that a page opens and its person did not ask for. */
  readonly offerNewTabs: (
    take: (request: BrowserSidebarOpenNewTabRequest) => boolean,
  ) => () => void;
  /** Has the window of a page show a tab beside it. A page without a tab there opens none. */
  readonly openNewTab: (request: BrowserSidebarOpenNewTabRequest) => void;
  /** An Agent is about to press or type something in a page. */
  readonly notePress: (identity: BrowserSidebarTabIdentity) => void;
  readonly getTab: BrowserProjection["getTab"];
  readonly isControlled: (identity: BrowserSidebarTabIdentity) => boolean;
  readonly getWebContents: BrowserProjection["getWebContents"];
  readonly isVisible: (route: BrowserUseRouteIdentity, browserTabId: string) => boolean;
  readonly listTabs: (
    browserConversationId: string,
    browserViewScopeId: string,
  ) => readonly BrowserSidebarTabSnapshot[];
  readonly releaseDebugger: (contents: BrowserWebContentsLike) => void;
  readonly releaseTab: (identity: BrowserSidebarTabIdentity) => void;
  readonly setActiveTab: (
    identity: Omit<BrowserSidebarTabIdentity, "browserTabId">,
    browserTabId: string | null,
  ) => void;
  readonly setCursor: (cursor: BrowserUseCursorState) => boolean;
  readonly setVisible: (
    route: BrowserUseRouteIdentity,
    browserTabId: string,
    visible: boolean,
  ) => void;
  /** The tab of a chat that its person has in front of them in a window, or had last. */
  readonly tabInFront: (
    browserConversationId: string,
    browserViewScopeId: string,
  ) => BrowserSidebarTabSnapshot | null;
  readonly upsertTab: (tab: BrowserUseTabState) => void;
}

export class BrowserApplication extends Context.Service<
  BrowserApplication,
  {
    readonly applyCommand: (
      command: BrowserSidebarCommand,
      context?: BrowserCommandContext,
    ) => Effect.Effect<BrowserSidebarCommandResult, BrowserApplicationError>;
    readonly automation: BrowserAutomationHost;
    readonly clearBrowsingData: (
      kind: Exclude<BrowserBrowsingDataKind, "downloads">,
    ) => Effect.Effect<BrowserBrowsingDataClearResult, BrowserApplicationError>;
    readonly closeConversation: (browserConversationId: string) => Effect.Effect<void>;
    /** Silences and puts away an archived chat's pages, which return when the chat does. */
    readonly setConversationArchived: (browserConversationId: string, archived: boolean) => void;
    readonly downloadStarted: BrowserState["handleDownloadStarted"];
    readonly downloadFinished: BrowserState["handleDownloadFinished"];
    readonly claimSave: BrowserState["claimSave"];
    readonly saveFinished: BrowserState["handleSaveFinished"];
    readonly events: BrowserSidebarEventHubService;
    readonly guest: BrowserGuestHost;
    readonly history: BrowserHistoryRuntime;
    readonly localServers: BrowserLocalServerRuntime;
    readonly localServerThumbnail: BrowserLocalServerThumbnailRuntime;
    readonly permissions: BrowserSessionPermissions;
    readonly pictures: Pick<BrowserPagePictures, "take">;
    readonly projection: BrowserProjection;
    readonly webviewDestroyed: (
      event: BrowserSidebarWebviewDestroyed,
    ) => Effect.Effect<BrowserSidebarCommandResult, BrowserApplicationError>;
  }
>()("nodex/main/browser-application/BrowserApplication") {}

export class BrowserApplicationError extends Schema.TaggedError<BrowserApplicationError>()(
  "BrowserApplicationError",
  { operation: Schema.String, cause: Schema.Defect() },
) {}

const applicationError = (operation: string, cause: unknown): BrowserApplicationError =>
  new BrowserApplicationError({ operation, cause });

export const live = (
  userDataPath: string,
): Layer.Layer<
  BrowserApplication,
  BrowserApplicationError,
  | BrowserSiteStatusRuntime
  | ElectronNet
  | ElectronClipboard
  | ElectronPrivacy
  | FileSystem.FileSystem
  | TemporaryAssets
> =>
  Layer.effect(
    BrowserApplication,
    Effect.gen(function* () {
      const siteStatus = yield* BrowserSiteStatusRuntime;
      const rendererDestruction = yield* WebContentsDestructionSubscriptions;
      const assets = yield* TemporaryAssets;
      const electronNet = yield* ElectronNet;
      const clipboard = yield* ElectronClipboard;
      const privacy = yield* ElectronPrivacy;
      const events = yield* makeBrowserSidebarEventHub;
      const pageEmulation = yield* makeBrowserPageEmulationRuntime;
      const runBackground = yield* FiberSet.makeRuntime<never, void, never>();
      const fork = <E>(effect: Effect.Effect<void, E>): void => {
        runBackground(
          effect.pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Browser background operation failed", cause),
            ),
          ),
        );
      };
      const runtimeRegistry = makeBrowserRuntimeRegistry();
      const webContentsListeners = yield* makeBrowserWebContentsListenerRuntime;
      const localServerThumbnail = yield* makeBrowserLocalServerThumbnailRuntime();
      const localServers = yield* makeBrowserLocalServerRuntime({
        fetch: electronNet.fetch,
        invalidateThumbnail: localServerThumbnail.invalidate,
      });
      const history = yield* makeBrowserHistoryRuntime(`${userDataPath}/browser-history.json`).pipe(
        Effect.mapError((cause) => applicationError("initialize-history", cause)),
      );
      const pages = yield* makeBrowserPageRuntime(`${userDataPath}/browser-pages`).pipe(
        Effect.mapError((cause) => applicationError("initialize-pages", cause)),
      );
      const permissionStore = yield* makeBrowserPermissionStore(
        `${userDataPath}/browser-permissions.json`,
      ).pipe(Effect.mapError((cause) => applicationError("initialize-permissions", cause)));
      const siteZooms = yield* makeBrowserSiteZoomStore(
        `${userDataPath}/browser-site-zoom.json`,
      ).pipe(Effect.mapError((cause) => applicationError("initialize-site-zooms", cause)));
      const state = new BrowserState({
        rendererDestruction,
        permissionStore,
        clipboard,
        electron: browserElectronPlatform,
        events,
        fork,
        historyStore: history,
        pageEmulation,
        pageStore: pages,
        privacy,
        runtimeRegistry,
        siteStatus,
        siteZooms,
        saveBrowserImage: assets.saveUploadedImage,
        webContentsListeners,
      });
      yield* Effect.addFinalizer(() => Effect.sync(() => state.permissions.dispose()));

      const applyCommand = (command: BrowserSidebarCommand, context: BrowserCommandContext = {}) =>
        state
          .handleCommand(command, context)
          .pipe(Effect.mapError((cause) => applicationError("apply-command", cause)));
      const projection: BrowserProjection = {
        completeAnnotationEvidence: (identity, annotation, result) =>
          state.completeAnnotationEvidence(identity, annotation, result),
        admitLocalServerThumbnail: (input) => state.admitLocalServerThumbnail(input),
        getBrowserUseState: () => state.getBrowserUseStateSnapshot(),
        getState: () => state.getStateSnapshot(),
        getTab: (identity) => state.getTabSnapshot(identity),
        getWebContents: (identity) => state.getWebContentsForTab(identity),
        hasPresentedSurfaceForThread: (threadId, ownerWebContentsId) =>
          state.hasPresentedBrowserUseSurfaceForThread(threadId, ownerWebContentsId),
        isBrowserUseIdentity: (identity) => state.isBrowserUseIdentity(identity),
        listPendingPresentations: (browserViewScopeId) =>
          state.listPendingBrowserUsePresentationRequests(browserViewScopeId),
        setDownloadActive: (identity, activeDownload) =>
          state.setDownloadActive(identity, activeDownload),
      };
      const guest: BrowserGuestHost = {
        configureShortcuts: (keymap, requestNewWindow) =>
          state.configureGuestShortcuts(keymap, requestNewWindow),
        forwardPageShortcut: (guestId, commandId, accelerator) =>
          state.forwardGuestPageShortcut(guestId, commandId, accelerator),
        authorizeAttachment: (ownerWebContentsId, route) =>
          state.authorizeWebviewAttachment(ownerWebContentsId, route),
        attach: (attachToken, ownerWebContentsId, guestWebContentsId) =>
          state.attachGuest(attachToken, ownerWebContentsId, guestWebContentsId),
        endImageDrag: (guestWebContentsId, dragToken) =>
          state.endBrowserImageDrag(guestWebContentsId, dragToken),
        getIdentity: (guestWebContentsId) => state.getIdentityForWebContents(guestWebContentsId),
        getOwnerWebContentsId: (guestWebContentsId) =>
          state.getOwnerWebContentsIdForGuest(guestWebContentsId),
        isAuthorized: (guestWebContentsId) =>
          state.isAuthorizedGuestWebContents(guestWebContentsId),
        routeNavigation: (guestWebContentsId, url) =>
          state.routeBrowserNavigation(guestWebContentsId, url),
        isNavigationRestricted: (guestWebContentsId, url, resourceType) =>
          state.isRestrictedBrowserNavigation(guestWebContentsId, url, resourceType),
        isRegisteredStorage: (identity, browserStorageId) =>
          state.isRegisteredBrowserStorage(identity, browserStorageId),
        releaseOwner: (ownerWebContentsId) => state.releaseRendererOwner(ownerWebContentsId),
        revokeAttachment: (attachToken) => state.revokeAuthorizedWebviewAttachment(attachToken),
        startImageDrag: (guestWebContentsId, sourceUrl, dragToken) =>
          state.startBrowserImageDrag(guestWebContentsId, sourceUrl, dragToken),
        notePress: (guestWebContentsId) => state.notePersonPress(guestWebContentsId),
        reloadPage: (guestWebContentsId, ignoreCache) =>
          state.reloadGuest(guestWebContentsId, ignoreCache),
        zoomPage: (guestWebContentsId, zoom) => state.zoomGuest(guestWebContentsId, zoom),
        restorePageZooms: () => state.syncPageZooms(),
      };
      const automation: BrowserAutomationHost = {
        assertNavigationAllowed: (identity, url) =>
          state.assertBrowserUseNavigationAllowed(identity, url),
        subscribeNavigationBlocked: (listener) => state.subscribeNavigationBlocked(listener),
        offerNewTabs: (take) => state.offerNewTabs(take),
        openNewTab: (request) => state.openNewTab(request),
        notePress: (identity) => state.noteAgentPress(identity),
        getTab: projection.getTab,
        isControlled: (identity) => state.isBrowserUseIdentity(identity),
        getWebContents: projection.getWebContents,
        isVisible: (route, browserTabId) =>
          state.isBrowserVisibleForBrowserUse(route, browserTabId),
        listTabs: (browserConversationId, browserViewScopeId) =>
          state.listTabSnapshots(browserConversationId, browserViewScopeId),
        releaseDebugger: (contents) => state.releaseBrowserUseDebugger(contents),
        releaseTab: (identity) => state.releaseBrowserUseTab(identity),
        setActiveTab: (identity, browserTabId) =>
          state.setActiveBrowserUseTab(identity, browserTabId),
        setCursor: (cursor) => state.setBrowserUseCursor(cursor),
        setVisible: (route, browserTabId, visible) =>
          state.setBrowserVisibleForBrowserUse(route, browserTabId, visible),
        tabInFront: (browserConversationId, browserViewScopeId) =>
          state.tabInFront(browserConversationId, browserViewScopeId),
        upsertTab: (tab) => state.upsertBrowserUseTab(tab),
      };

      return BrowserApplication.of({
        applyCommand,
        automation,
        clearBrowsingData: (kind) => state.clearBrowsingData(kind),
        closeConversation: (browserConversationId) =>
          state.closeBrowserConversation(browserConversationId),
        setConversationArchived: (browserConversationId, archived) =>
          state.setConversationArchived(browserConversationId, archived),
        downloadStarted: (webContentsId, downloadId) =>
          state.handleDownloadStarted(webContentsId, downloadId),
        downloadFinished: (downloadId, status) => state.handleDownloadFinished(downloadId, status),
        claimSave: (webContentsId, requestedUrl) => state.claimSave(webContentsId, requestedUrl),
        saveFinished: (webContentsId, download, status) =>
          state.handleSaveFinished(webContentsId, download, status),
        events,
        guest,
        history,
        localServers,
        localServerThumbnail,
        permissions: state.permissions,
        pictures: state.pictures,
        projection,
        webviewDestroyed: (event) => state.handleWebviewDestroyed(event),
      });
    }),
  ).pipe(Layer.provide(WebContentsDestructionSubscriptions.live));
