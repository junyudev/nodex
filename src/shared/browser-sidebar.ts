import type { BrowserSavedAnnotation, BrowserAnnotationSave } from "./browser-annotation";
import type {
  BrowserGeolocationAccuracy,
  BrowserPageDevice,
  BrowserPermissionAction,
  BrowserPermissionPrompt,
  BrowserSitePermissionName,
} from "./browser/browser-permissions";
import type { BrowserPageDialog } from "./browser/browser-page-dialogs";
import type { BrowserDeviceToolbar, BrowserPageSize } from "./browser/browser-page-viewport";
import type { BrowserPageZoom } from "./browser/browser-page-zoom";

export const BROWSER_SIDEBAR_PARTITION = "persist:codex-browser-app";
export const BROWSER_SIDEBAR_ROUTE_PARTITION_PREFIX = "persist:codex-browser-app-route:";

export interface BrowserSidebarTabIdentity {
  browserConversationId: string;
  browserViewScopeId: string;
  browserTabId: string;
}

/** A Browser page asks for a tab. The identity is that of the page. */
export interface BrowserSidebarOpenNewTabRequest extends BrowserSidebarTabIdentity {
  url: string;
  background: boolean;
  /** The tab that opens, once an Agent has its page. Otherwise the window names a new one. */
  openedTabId?: string;
  /** The receiving Workbench opens this Browser tab in a detached window. */
  openInNewWindow?: boolean;
}

/** A Browser-owned chrome URL asks the tab's panel to show this application surface. */
export interface BrowserSidebarOpenSurfaceRequest extends BrowserSidebarTabIdentity {
  surface: "downloads" | "history";
}

export interface BrowserSidebarImageDragStateEvent extends BrowserSidebarTabIdentity {
  dragToken: string;
  isActive: boolean;
}

export interface BrowserImageAttachment {
  id: string;
  fileName: string;
  source: string;
}

export type BrowserSidebarContextMenuActionEvent =
  | (BrowserSidebarTabIdentity & {
      action: "annotate";
      /** In the window and unzoomed, which is how Chromium places the menu of a page within it. */
      windowPoint: {
        x: number;
        y: number;
      };
    })
  | (BrowserSidebarTabIdentity & {
      action: "image-attached";
      attachment: BrowserImageAttachment;
    })
  | (BrowserSidebarTabIdentity & {
      /** A picture, video or sound that someone saved from the page is among the downloads. */
      action: "media-saved";
      downloadId: string;
      fileName: string;
    })
  | (BrowserSidebarTabIdentity & {
      /** The page's site takes no notes, which it may say only once someone annotates it. */
      action: "annotating-refused";
    })
  | (BrowserSidebarTabIdentity & {
      action: "error";
      message: string;
    });

export function matchesBrowserSidebarTabIdentity<Identity extends BrowserSidebarTabIdentity>(
  candidate: Identity | null | undefined,
  expected: BrowserSidebarTabIdentity,
): candidate is Identity {
  if (!candidate) return false;
  return (
    candidate.browserConversationId === expected.browserConversationId &&
    candidate.browserViewScopeId === expected.browserViewScopeId &&
    candidate.browserTabId === expected.browserTabId
  );
}

export function makeBrowserSidebarConversationScopeKey(
  identity: Pick<BrowserSidebarTabIdentity, "browserConversationId" | "browserViewScopeId">,
): string {
  return `${identity.browserConversationId}\0${identity.browserViewScopeId}`;
}

export function makeBrowserSidebarTabKey(identity: BrowserSidebarTabIdentity): string {
  return `${makeBrowserSidebarConversationScopeKey(identity)}\0${identity.browserTabId}`;
}

/** The page is seeing or hearing its person. */
export function isBrowserPageUsingDevice(
  tab: Pick<BrowserSidebarTabSnapshot, "devicesInUse">,
): boolean {
  return (tab.devicesInUse?.length ?? 0) > 0;
}

/** On air: the page can be heard, or is seeing or hearing its person, whether or not it is shown. */
export function isBrowserPageOnAir(
  tab: Pick<BrowserSidebarTabSnapshot, "audible" | "devicesInUse">,
): boolean {
  return tab.audible === true || isBrowserPageUsingDevice(tab);
}

export interface BrowserSidebarPhysicalHostIdentity extends BrowserSidebarTabIdentity {
  rendererInstanceId: string;
  hostGeneration: number;
}

export interface BrowserSidebarHostRouteIdentity extends BrowserSidebarPhysicalHostIdentity {
  mountGeneration: number;
}

export function requireWorkbenchBrowserTabProjectionId(tab: {
  readonly browserTabId: string | null;
  readonly kind: string;
}): string {
  const browserTabId = tab.browserTabId?.trim();
  if (tab.kind !== "browser" || !browserTabId) {
    throw new Error("Expected a browser tab with a logical browser identity");
  }
  return browserTabId;
}

export function makeBrowserSidebarRoutePartition(
  identity: BrowserSidebarTabIdentity,
  host?: Pick<BrowserSidebarPhysicalHostIdentity, "rendererInstanceId" | "hostGeneration">,
): string {
  const route = `${BROWSER_SIDEBAR_ROUTE_PARTITION_PREFIX}${encodeURIComponent(
    makeBrowserSidebarTabKey(identity),
  )}`;
  if (!host) return route;
  return `${route}:host:${encodeURIComponent(host.rendererInstanceId)}:${host.hostGeneration}`;
}

export function parseBrowserSidebarRoutePartition(
  partition: string | null | undefined,
): BrowserSidebarTabIdentity | null {
  if (!partition?.startsWith(BROWSER_SIDEBAR_ROUTE_PARTITION_PREFIX)) return null;
  try {
    const encodedRoute = partition
      .slice(BROWSER_SIDEBAR_ROUTE_PARTITION_PREFIX.length)
      .split(":host:", 1)[0];
    const decoded = decodeURIComponent(encodedRoute);
    const firstSeparatorIndex = decoded.indexOf("\0");
    const secondSeparatorIndex = decoded.indexOf("\0", firstSeparatorIndex + 1);
    if (
      firstSeparatorIndex <= 0 ||
      secondSeparatorIndex <= firstSeparatorIndex + 1 ||
      secondSeparatorIndex === decoded.length - 1
    ) {
      return null;
    }
    return {
      browserConversationId: decoded.slice(0, firstSeparatorIndex),
      browserViewScopeId: decoded.slice(firstSeparatorIndex + 1, secondSeparatorIndex),
      browserTabId: decoded.slice(secondSeparatorIndex + 1),
    };
  } catch {
    return null;
  }
}

export function parseBrowserSidebarHostRoutePartition(
  partition: string | null | undefined,
): BrowserSidebarPhysicalHostIdentity | null {
  const identity = parseBrowserSidebarRoutePartition(partition);
  if (!identity || !partition) return null;
  try {
    const hostMarkerIndex = partition.indexOf(":host:");
    if (hostMarkerIndex < 0) return null;
    const hostParts = partition.slice(hostMarkerIndex + ":host:".length).split(":");
    if (hostParts.length !== 2) return null;
    const rendererInstanceId = decodeURIComponent(hostParts[0] ?? "").trim();
    const hostGeneration = Number.parseInt(hostParts[1] ?? "", 10);
    if (
      rendererInstanceId.length === 0 ||
      !Number.isSafeInteger(hostGeneration) ||
      hostGeneration <= 0
    ) {
      return null;
    }
    return {
      ...identity,
      rendererInstanceId,
      hostGeneration,
    };
  } catch {
    return null;
  }
}

export type BrowserSidebarInteractionMode = "browse" | "comment";

/** What a page's own search found for `query`; the count is null until the page has answered. */
export interface BrowserSidebarFindState {
  query: string;
  activeMatchOrdinal: number | null;
  matchCount: number | null;
}

export type BrowserPageLifecycleState =
  | "cold"
  | "restoring"
  | "live-attached"
  | "live-detached"
  | "suspending"
  | "suspended"
  | "closing"
  | "closed"
  | "crashed";

export type BrowserPageFailure =
  | { kind: "file-missing"; failedUrl: string; code: number }
  | { kind: "dns"; failedUrl: string; code: number }
  | { kind: "offline"; failedUrl: string; code: number }
  | { kind: "refused"; failedUrl: string; code: number }
  | { kind: "timeout"; failedUrl: string; code: number }
  | { kind: "certificate"; failedUrl: string; code: number }
  | { kind: "crashed"; failedUrl: string; reason: string }
  | { kind: "blocked"; failedUrl: string; policy: string }
  | {
      kind: "generic";
      failedUrl: string;
      code: number;
      description: string;
    };

export const DEFAULT_BROWSER_SIDEBAR_FIND_STATE: BrowserSidebarFindState = {
  query: "",
  activeMatchOrdinal: null,
  matchCount: null,
};

export interface BrowserSidebarTabSnapshot extends BrowserSidebarTabIdentity {
  permissionPrompts?: BrowserPermissionPrompt[];
  /** The dialog this page is waiting on, if any. */
  pageDialog?: BrowserPageDialog;
  annotations?: BrowserSavedAnnotation[];
  annotationDestination?: string | null;
  annotationSessionId?: string | null;
  /** Annotating began for one note, and ends with it. */
  annotatingOnce?: boolean;
  annotationSuspended?: boolean;
  annotationPinsVisible?: boolean;
  annotationAgentControlled?: boolean;
  browserStorageId?: string;
  projectId: string | null;
  webContentsId: number | null;
  mountGeneration: number;
  url: string;
  /** Grows with every document the tab shows. A page that changes its own address stays the same. */
  documentVersion?: number;
  /** This guest stopped before showing a page, even if it inherited a history entry. */
  stoppedBeforeFirstPage?: boolean;
  pendingUrl?: string;
  title: string;
  faviconUrl?: string;
  isLoading: boolean;
  isWaitingForResponse: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  /** What the page is shown at, which every page of its site shares. */
  zoomPercent: number;
  deviceToolbar: BrowserDeviceToolbar;
  interactionMode: BrowserSidebarInteractionMode;
  findState: BrowserSidebarFindState;
  hasBrowserPage: boolean;
  pageActionsDisabled: boolean;
  presented?: boolean;
  visible?: boolean;
  lastSelectedAt?: number;
  /** Someone at this computer can hear the page now: it plays sound and nothing silences it. */
  audible?: boolean;
  /** Its person silenced this tab, whatever page it shows, until they turn it back on. */
  audioMuted?: boolean;
  /** What the page is seeing or hearing its person with now. */
  devicesInUse?: readonly BrowserPageDevice[];
  mediaActive?: boolean;
  activeDownload?: boolean;
  lifecycleState?: BrowserPageLifecycleState;
  failure?: BrowserPageFailure;
  errorMessage?: string;
  updatedAt: number;
}

export interface BrowserSidebarStateSnapshot {
  tabs: BrowserSidebarTabSnapshot[];
}

export interface BrowserSidebarLocalServerRoute {
  id: string;
  path: string;
  title: string;
  lastSeenAt: number;
  hidden: boolean;
}

export interface BrowserSidebarLocalServer {
  id: string;
  origin: string;
  host: string;
  port: number;
  protocol: "http:" | "https:";
  lastSeenAt: number;
  online: boolean;
  hidden: boolean;
  routes: BrowserSidebarLocalServerRoute[];
}

export interface BrowserSidebarLocalServersSnapshot {
  projectId: string;
  isLoading: boolean;
  servers: BrowserSidebarLocalServer[];
  hiddenServerIds: string[];
  hiddenRouteIds: string[];
  updatedAt: number;
}

export type BrowserLocalServerShowMode = "online" | "all" | "hidden";
export type BrowserLocalServerSortMode = "recently-used" | "origin";

export interface BrowserLocalServerPreferences {
  showMode: BrowserLocalServerShowMode;
  sortMode: BrowserLocalServerSortMode;
  expandedProjectIds: string[];
}

export interface BrowserLocalServerPreferencesUpdate {
  showMode?: BrowserLocalServerShowMode;
  sortMode?: BrowserLocalServerSortMode;
  expandedProjectIds?: string[];
}

export const DEFAULT_BROWSER_LOCAL_SERVER_PREFERENCES: BrowserLocalServerPreferences = {
  showMode: "online",
  sortMode: "recently-used",
  expandedProjectIds: [],
};

export interface BrowserSidebarLocalServerThumbnailRequest extends BrowserSidebarTabIdentity {
  projectId: string;
  url: string;
}

export type BrowserSidebarLocalServerThumbnailResult =
  | {
      status: "ready";
      dataUrl: string;
      capturedAt: number;
    }
  | {
      status: "unavailable";
      message: string;
    };

export interface BrowserUseCursorState extends BrowserSidebarTabIdentity {
  animateMovement?: boolean;
  moveSequence: number;
  x: number;
  y: number;
  visible: boolean;
  updatedAt: number;
}

export interface BrowserUseTabState extends BrowserSidebarTabIdentity {
  /** Exact Codex thread (or provisional project Session) that owns this runtime tab. */
  codexSessionId: string;
  projectId: string | null;
  title: string;
  url: string;
  webContentsId: number | null;
  /** The size the Agent holds the page at, while it controls it. */
  viewportSize: BrowserPageSize | null;
  updatedAt: number;
}

export interface BrowserSidebarBrowserUseStateSnapshot {
  tabs: BrowserUseTabState[];
  activeBrowserTabIdsByConversationScope: Record<string, string>;
  cursors: BrowserUseCursorState[];
}

export type BrowserUsePresentationTransition = "default" | "none";

export interface BrowserUsePresentationRequest extends BrowserSidebarTabIdentity {
  requestId: string;
  codexSessionId: string;
  projectId: string | null;
  visible: boolean;
  transition: BrowserUsePresentationTransition;
  source: "browser-use";
}

export interface BrowserUsePresentationResult extends BrowserSidebarTabIdentity {
  requestId: string;
  outcome: "accepted" | "unavailable" | "stale";
  message?: string;
}

export interface BrowserUsePageClosedEvent extends BrowserSidebarTabIdentity {
  reason: "agent" | "user" | "web-contents-destroyed";
}

export interface BrowserSidebarRuntimeSnapshot {
  annotations?: BrowserSavedAnnotation[];
  state: BrowserSidebarStateSnapshot;
  browserUseState: BrowserSidebarBrowserUseStateSnapshot;
  presentationRequests: BrowserUsePresentationRequest[];
}

/** How a page is drawn while a picture is taken of it, in the page's own pixels. */
export interface BrowserPageDrawing {
  readonly pageSize: BrowserPageSize;
  /** As much of the page as its window draws at once. */
  readonly drawnSize: BrowserPageSize;
}

/** A picture is taken of a page, which its window draws in its own size until the picture is done. */
export interface BrowserSidebarPagePictureEvent extends BrowserSidebarTabIdentity {
  readonly pictureId: string;
  /** Null once the picture is done. */
  readonly hold: {
    /** JPEG of what the page shows, to cover it with. Null when nobody has the page in front of them. */
    readonly still: Uint8Array<ArrayBuffer> | null;
  } | null;
}

export type BrowserBrowsingDataKind = "cookies" | "cache" | "site-data" | "history" | "downloads";

export type BrowserSidebarWebviewHostKind = "panel" | "background" | "retained";
export type BrowserSidebarThemeVariant = "light" | "dark";
export type BrowserSidebarWebviewDestroyReason =
  | "closed"
  | "reset"
  | "replaced"
  | "stale"
  | "unmounted"
  | "suspend";

export interface BrowserSidebarDestroyWebviewRequest extends BrowserSidebarTabIdentity {
  mountGeneration: number;
  reason: BrowserSidebarWebviewDestroyReason;
  teardownId: string;
}

export interface BrowserSidebarWebviewDestroyed extends BrowserSidebarTabIdentity {
  mountGeneration: number;
  reason: BrowserSidebarWebviewDestroyReason;
  teardownId: string;
  disposition: "destroyed" | "rejected";
}

type BrowserSidebarTargetedCommand<Command> = Command & BrowserSidebarTabIdentity;

export type BrowserSidebarCommand =
  | BrowserSidebarTargetedCommand<{ type: "retain-annotations"; ids: string[] }>
  | BrowserSidebarTargetedCommand<{
      type: "set-annotation-presentation";
      suspended?: boolean;
      pinsVisible?: boolean;
    }>
  | { type: "consume-annotations"; destination: string; ids: string[] }
  | BrowserSidebarTargetedCommand<{
      type: "configure-annotations";
      destination: string | null;
      sessionId: string;
    }>
  | BrowserSidebarTargetedCommand<{ type: "save-annotation"; input: BrowserAnnotationSave }>
  | BrowserSidebarTargetedCommand<{ type: "remove-annotations"; ids: string[] }>
  | {
      type: "register-renderer-session";
      browserViewScopeId: string;
      rendererInstanceId: string;
    }
  | {
      type: "sync-theme";
      themeVariant: BrowserSidebarThemeVariant;
    }
  | BrowserSidebarTargetedCommand<{
      type: "register-host";
      browserStorageId: string;
      rendererInstanceId: string;
      hostGeneration: number;
      mountGeneration: number;
      hostKind: BrowserSidebarWebviewHostKind;
      themeVariant: BrowserSidebarThemeVariant;
    }>
  | BrowserSidebarTargetedCommand<{
      type: "sync-host";
      rendererInstanceId: string;
      hostGeneration: number;
      mountGeneration: number;
      hostKind: BrowserSidebarWebviewHostKind;
      /** How large the page shows on screen, 1 being its own size. Null while it does not show. */
      shownScale: number | null;
      themeVariant: BrowserSidebarThemeVariant;
      visible: boolean;
    }>
  | BrowserSidebarTargetedCommand<{
      type: "register-tab";
      projectId: string | null;
      initialUrl?: string;
      title?: string;
      faviconUrl?: string;
      deviceToolbar?: BrowserDeviceToolbar;
      browserStorageId?: string;
    }>
  | BrowserSidebarTargetedCommand<{
      type: "navigate";
      url: string;
      hostId?: string;
      source?: "manual" | "local-server" | "browser-use";
      initiator?: string;
      originalUrl?: string;
    }>
  | BrowserSidebarTargetedCommand<{ type: "go-back" }>
  | BrowserSidebarTargetedCommand<{ type: "go-forward" }>
  | BrowserSidebarTargetedCommand<{ type: "reload"; ignoreCache?: boolean }>
  | BrowserSidebarTargetedCommand<{ type: "stop" }>
  | { type: "open-external"; url: string; fromErrorPage?: boolean }
  | BrowserSidebarTargetedCommand<{
      type: "open-external";
      url?: undefined;
      fromErrorPage?: boolean;
    }>
  | BrowserSidebarTargetedCommand<{ type: "close-tab" }>
  | BrowserSidebarTargetedCommand<{ type: "set-audio-muted"; muted: boolean }>
  | BrowserSidebarTargetedCommand<{
      type: "respond-permission";
      promptId: string;
      mountGeneration: number;
      action: BrowserPermissionAction;
      geolocationAccuracy?: BrowserGeolocationAccuracy;
    }>
  | BrowserSidebarTargetedCommand<{
      type: "respond-page-dialog";
      dialogId: string;
      /** OK for either kind; false is Cancel, which an alert treats as OK. */
      accept: boolean;
      /** Stop this page from opening more dialogs until it navigates. */
      suppress?: boolean;
    }>
  | BrowserSidebarTargetedCommand<{
      type: "open-permission-system-settings";
      promptId: string;
      mountGeneration: number;
    }>
  | BrowserSidebarTargetedCommand<{
      type: "reset-site-permissions";
      origin: string;
      permission?: BrowserSitePermissionName;
    }>
  | BrowserSidebarTargetedCommand<{ type: "clear-site-data"; origin: string }>
  | BrowserSidebarTargetedCommand<{ type: "set-title"; title: string }>
  | BrowserSidebarTargetedCommand<{ type: "set-favicon"; faviconUrl?: string }>
  | BrowserSidebarTargetedCommand<{ type: "set-zoom"; zoom: BrowserPageZoom }>
  | BrowserSidebarTargetedCommand<{
      type: "set-device-toolbar";
      deviceToolbar: BrowserDeviceToolbar;
    }>
  | BrowserSidebarTargetedCommand<{
      type: "set-interaction-mode";
      mode: BrowserSidebarInteractionMode;
      /** To annotate for one note, and go back to browsing with it. */
      once?: boolean;
    }>
  /** Begins one note, on what someone has selected at a point or on the element there. */
  | BrowserSidebarTargetedCommand<{
      type: "annotate-at";
      sessionId: string;
      /** As shares of the page's width and height, which hold at any zoom and drawn size. */
      point: {
        x: number;
        y: number;
      };
    }>
  /** At the match, for someone to go on there, or as if nothing had been searched. */
  | BrowserSidebarTargetedCommand<{ type: "close-find"; atMatch: boolean }>
  | BrowserSidebarTargetedCommand<{ type: "set-find-query"; query: string }>
  | BrowserSidebarTargetedCommand<{ type: "find-next" }>
  | BrowserSidebarTargetedCommand<{ type: "find-previous" }>
  | BrowserSidebarTargetedCommand<{ type: "capture-screenshot" }>
  | BrowserSidebarTargetedCommand<
      { type: "page-picture-ready"; pictureId: string } & BrowserPageDrawing
    >
  | BrowserSidebarTargetedCommand<{ type: "print" }>
  | BrowserSidebarTargetedCommand<{ type: "attach-dragged-image"; dragToken: string }>
  | BrowserSidebarTargetedCommand<{
      type: "browser-use-cursor-arrived";
      moveSequence: number;
    }>
  | { type: "local-servers-refresh"; projectId: string }
  | { type: "hide-local-server"; projectId: string; server: BrowserSidebarLocalServer }
  | { type: "unhide-local-server"; projectId: string; url: string }
  | { type: "remove-local-server-route"; projectId: string; serverUrl: string; routeUrl: string }
  | { type: "browser-use-upsert-tab"; tab: BrowserUseTabState }
  | BrowserSidebarTargetedCommand<{ type: "browser-use-release-tab" }>
  | {
      type: "browser-use-set-active-tab";
      browserConversationId: string;
      browserViewScopeId: string;
      browserTabId: string | null;
    }
  | {
      type: "browser-use-resolve-presentation";
      result: BrowserUsePresentationResult;
    }
  | { type: "browser-use-set-cursor"; cursor: BrowserUseCursorState }
  | BrowserSidebarTargetedCommand<{
      type: "browser-use-set-viewport";
      /** Null gives the page back its usual size. */
      viewportSize: BrowserPageSize | null;
    }>;

export type BrowserSidebarCommandResult =
  | {
      ok: true;
      annotation?: BrowserSavedAnnotation;
      dataUrl?: string;
      imageAttachment?: BrowserImageAttachment;
      snapshot?: BrowserSidebarTabSnapshot;
    }
  | { ok: false; message: string };

export type BrowserBrowsingDataClearResult = { ok: true } | { ok: false; message: string };
