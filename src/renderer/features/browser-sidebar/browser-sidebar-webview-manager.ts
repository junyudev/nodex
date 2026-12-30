import {
  makeBrowserSidebarRoutePartition,
  makeBrowserSidebarTabKey,
  type BrowserPageDrawing,
  type BrowserSidebarDestroyWebviewRequest,
  type BrowserSidebarPagePictureEvent,
  type BrowserSidebarTabIdentity,
  type BrowserSidebarThemeVariant,
  type BrowserSidebarWebviewDestroyed,
  type BrowserSidebarWebviewHostKind,
} from "../../../shared/browser-sidebar";
import type { BrowserAnnotationDesignChange } from "../../../shared/browser-annotation";
import {
  DEFAULT_BROWSER_PAGE_SIZE,
  type BrowserDeviceToolbar,
  type BrowserPageSize,
} from "../../../shared/browser/browser-page-viewport";
import { createSecureUuid } from "../../../shared/secure-runtime-id";
import {
  APP_SHELL_BROWSER_PAINT_SURFACE_LAYER_INDEX,
  APP_SHELL_BROWSER_WEBVIEW_LAYER_INDEX,
} from "../../lib/app-shell-layers";
import { markBrowserPageLayer } from "../../lib/browser-page-place";
import { readWindowZoomFactor } from "../../lib/window-zoom-factor";
import { beginWorkbenchFocus, type WorkbenchFocusAttempt } from "../../lib/workbench-focus-landing";
import { invokeBrowserSidebarCommand } from "./browser-sidebar-commands";

export type BrowserSidebarWebviewElement = HTMLElement & {
  executeJavaScript?: (code: string, userGesture?: boolean) => Promise<unknown>;
  getTitle?: () => string;
  getURL?: () => string;
  send?: (channel: string, ...args: unknown[]) => void;
};

export interface BrowserSidebarWebviewBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

type WebviewHostKey = BrowserSidebarTabIdentity;

interface SyncWebviewInput extends WebviewHostKey {
  hostKind: BrowserSidebarWebviewHostKind;
  mountGeneration: number;
  presentation: BrowserSidebarHostPresentation;
}

export interface BrowserSidebarHostPresentation {
  /** Where the page shows in the window, or null while nothing shows it. */
  readonly bounds: BrowserSidebarWebviewBounds | null;
  /** The part of `bounds` its pane leaves visible; omitted when nothing clips the page. */
  readonly clip?: BrowserSidebarWebviewBounds | null;
  readonly isVisible: boolean;
  /** The opacity its pane gives the page, such as while a panel closes. */
  readonly opacity?: number;
  readonly shouldPaint: boolean;
  /** The size the page is held at, scaled to fit `bounds`. Null gives it the size of `bounds`. */
  readonly size: BrowserPageSize | null;
}

/** What a tab opens with when Main holds no page for it. */
export interface BrowserSidebarTabStart {
  readonly deviceToolbar?: BrowserDeviceToolbar;
  readonly faviconUrl?: string;
  readonly initialUrl: string;
  readonly title?: string;
}

export interface BrowserSidebarHostClaimInput extends WebviewHostKey {
  readonly browserStorageId: string;
  readonly hostKind: BrowserSidebarWebviewHostKind;
  readonly projectId: string | null;
  readonly presentation: BrowserSidebarHostPresentation;
  /** Registers the tab with Main before its host; null when its panel has registered it. */
  readonly registerTab: BrowserSidebarTabStart | null;
  readonly themeVariant: BrowserSidebarThemeVariant;
}

export interface BrowserSidebarHostLease {
  readonly update: (input: BrowserSidebarHostClaimInput) => void;
  readonly release: () => void;
}

interface BrowserSidebarHostClaim {
  readonly claimId: string;
  readonly sequence: number;
  input: BrowserSidebarHostClaimInput;
}

interface BrowserSidebarHostReconciliation {
  activeClaimId: string | null;
  activeInput: BrowserSidebarHostClaimInput | null;
  hostGeneration: number | null;
  lifecycleEpoch: number;
  mountGeneration: number | null;
  reconciledRevision: number;
  retryAttempt: number;
  retryTimeout: ReturnType<typeof setTimeout> | null;
  revision: number;
  running: boolean;
}

type BrowserSidebarHostReconciliationOutcome = "applied" | "retry" | "stale";

const HOST_RECONCILIATION_INITIAL_RETRY_MS = 50;
const HOST_RECONCILIATION_MAX_RETRY_MS = 2_000;
/** Chromium draws as much of an embedded page as fits its window, and some more on each side. */
const DRAWN_WINDOW_SIZES = 1.3;
/** A window that draws nothing now does not keep anyone waiting for its next frames. */
const FRAMES_TIMEOUT_MS = 100;

interface ResolvedSyncWebviewInput extends SyncWebviewInput {
  rendererInstanceId: string;
  hostGeneration: number;
}

/** A page while a picture is taken of it. */
interface PagePicture {
  readonly id: string;
  /** What someone with the page in front of them sees meanwhile. */
  still: HTMLImageElement | null;
  /** The page is drawn in its own size. */
  drawsWhole: boolean;
}

interface ManagedBrowserWebviewHost {
  container: HTMLDivElement;
  pageOverlayHost: HTMLDivElement;
  disposed: boolean;
  hostKind: BrowserSidebarWebviewHostKind;
  hostGeneration: number;
  isVisible: boolean;
  mountGeneration: number;
  webview: BrowserSidebarWebviewElement;
  dispose(): void;
  drawForPicture(
    id: string,
    still: Uint8Array<ArrayBuffer> | null,
  ): Promise<BrowserPageDrawing | null>;
  endPicture(id: string): Promise<void>;
  /** Gives the page the keyboard. False while it is not on screen and running yet. */
  focus(): boolean;
  present(
    hostKind: BrowserSidebarWebviewHostKind,
    presentation: BrowserSidebarHostPresentation,
  ): void;
  resync(): void;
  shouldDestroyForHostRequest(request: BrowserSidebarDestroyWebviewRequest): boolean;
  send(channel: string, ...args: unknown[]): void;
  sync(input: ResolvedSyncWebviewInput): void;
}

const HIDDEN_PRESENTATION: BrowserSidebarHostPresentation = {
  bounds: null,
  isVisible: false,
  shouldPaint: false,
  size: null,
};

class BrowserSidebarRendererWebviewHost implements ManagedBrowserWebviewHost {
  readonly container = document.createElement("div");
  readonly pageOverlayHost = document.createElement("div");
  readonly webview: BrowserSidebarWebviewElement;
  disposed = false;
  hostKind: BrowserSidebarWebviewHostKind;
  readonly hostGeneration: number;
  isVisible = false;
  mountGeneration = 0;
  private presentation: BrowserSidebarHostPresentation = HIDDEN_PRESENTATION;
  /** The size the page last filled its place at. It keeps that one while it is behind another. */
  private filledSize: BrowserPageSize | null = null;
  private picture: PagePicture | null = null;
  private readonly disposers: Array<() => void> = [];
  private readonly pendingMessages = new Map<string, unknown[]>();
  private domReady = false;
  private paints = false;
  private presented = false;

  constructor(
    private readonly input: ResolvedSyncWebviewInput,
    /** The page has come on screen or started running, so it may be able to take the keyboard. */
    private readonly onShown: () => void,
    private readonly onHidden: () => void,
  ) {
    this.hostKind = input.hostKind;
    this.hostGeneration = input.hostGeneration;
    this.webview = document.createElement("webview") as BrowserSidebarWebviewElement;
    markBrowserPageLayer(this.container, input);
    this.container.setAttribute("data-browser-sidebar-webview-host-kind", input.hostKind);
    this.webview.style.display = "flex";
    this.webview.style.transformOrigin = "0 0";
    this.webview.setAttribute("partition", makeBrowserSidebarRoutePartition(input, input));
    // Electron needs a nonempty src to create the guest. Main chooses its first navigation.
    this.webview.setAttribute("src", "about:blank");

    this.pageOverlayHost.className = "pointer-events-none absolute inset-0";
    this.pageOverlayHost.setAttribute("data-browser-sidebar-page-overlay-host", "");
    this.container.append(this.webview, this.pageOverlayHost);
    this.ensureLifecycleListeners();
    this.syncContainerStyle();
    document.body.append(this.container);
  }

  sync(input: ResolvedSyncWebviewInput): void {
    if (this.disposed) return;
    this.mountGeneration = input.mountGeneration;
    this.present(input.hostKind, input.presentation);
  }

  present(
    hostKind: BrowserSidebarWebviewHostKind,
    presentation: BrowserSidebarHostPresentation,
  ): void {
    if (this.disposed) return;
    this.hostKind = hostKind;
    this.container.setAttribute("data-browser-sidebar-webview-host-kind", hostKind);
    this.presentation = presentation;
    this.isVisible = presentation.isVisible;
    this.syncContainerStyle();
  }

  shouldDestroyForHostRequest(request: BrowserSidebarDestroyWebviewRequest): boolean {
    if (this.mountGeneration !== request.mountGeneration) return false;
    return request.reason === "closed" || !this.isVisible;
  }

  dispose(): void {
    if (this.disposed) return;
    for (const dispose of this.disposers.splice(0)) dispose();
    this.pendingMessages.clear();
    this.container.remove();
    this.disposed = true;
  }

  resync(): void {
    if (this.disposed) return;
    this.syncContainerStyle();
  }

  focus(): boolean {
    if (this.disposed || !this.domReady || !this.presented) return false;
    this.webview.focus();
    return true;
  }

  send(channel: string, ...args: unknown[]): void {
    if (this.disposed) return;
    if (!this.domReady) {
      this.pendingMessages.set(channel, args);
      return;
    }
    try {
      this.webview.send?.(channel, ...args);
    } catch {
      this.domReady = false;
      this.pendingMessages.set(channel, args);
    }
  }

  /**
   * Draws the page in its own size, for a picture of it, until `endPicture`. The still covers a page
   * on screen first, so nobody sees it grow or its parts pass by. Null once the picture is over.
   */
  async drawForPicture(
    id: string,
    still: Uint8Array<ArrayBuffer> | null,
  ): Promise<BrowserPageDrawing | null> {
    const picture: PagePicture = { id, still: null, drawsWhole: false };
    this.picture = picture;
    const isOver = () => this.disposed || this.picture !== picture;
    if (still) {
      const image = await loadStill(still);
      if (isOver()) return null;
      this.webview.after(image);
      picture.still = image;
    }
    const isDrawn = this.paints && !picture.still;
    picture.drawsWhole = true;
    this.syncContainerStyle();
    if (!isDrawn) await nextFramesDrawn();
    if (isOver()) return null;
    const pageSize = this.pageSize();
    const windowZoom = readWindowZoomFactor();
    const drawn = (page: number, window: number) =>
      Math.min(page, window * windowZoom * DRAWN_WINDOW_SIZES);
    return {
      pageSize,
      drawnSize: {
        width: drawn(pageSize.width, window.innerWidth),
        height: drawn(pageSize.height, window.innerHeight),
      },
    };
  }

  async endPicture(id: string): Promise<void> {
    const picture = this.picture;
    if (picture?.id !== id) return;
    this.picture = null;
    if (this.disposed) return;
    this.syncContainerStyle();
    if (!picture.still) return;
    await nextFramesDrawn();
    picture.still.remove();
  }

  /**
   * The size the page is laid out at, in its own pixels. One nobody shows keeps the size it has, so
   * it is laid out only once and comes back as it was left.
   */
  private pageSize(): BrowserPageSize {
    return this.presentation.size ?? this.filledSize ?? DEFAULT_BROWSER_PAGE_SIZE;
  }

  private syncContainerStyle(): void {
    const { bounds, clip, isVisible, opacity = 1, shouldPaint, size } = this.presentation;
    const windowZoom = readWindowZoomFactor();
    const drawsWhole = this.picture?.drawsWhole === true;
    const frame = shouldPaint && isVisible && hasArea(bounds) ? bounds : null;
    if (frame && !size) {
      this.filledSize = { width: frame.width * windowZoom, height: frame.height * windowZoom };
    }
    // A page an Agent works in goes on painting where nobody sees it.
    const paints = frame !== null || drawsWhole || (shouldPaint && this.hostKind === "retained");
    this.paints = paints;
    const hiddenSize = this.pageSize();
    const box = frame ?? {
      x: paints ? 0 : -10_000,
      y: 0,
      width: hiddenSize.width / windowZoom,
      height: hiddenSize.height / windowZoom,
    };
    Object.assign(this.container.style, {
      position: "fixed",
      left: `${box.x}px`,
      top: `${box.y}px`,
      width: `${box.width}px`,
      height: `${box.height}px`,
      // Focus scrolls whatever can scroll, which would push the page out of its own place.
      overflow: "clip",
      contain: "strict",
      visibility: paints ? "visible" : "hidden",
      opacity: String(frame ? opacity : 0.001),
      clipPath: frame && clip ? makeInsetClipPath(frame, clip) : "",
      pointerEvents: frame ? "auto" : "none",
      // A presented page is web content whichever claim owns it; only a page that paints where
      // nobody sees it leaves the app-shell order.
      zIndex: String(
        frame ? APP_SHELL_BROWSER_WEBVIEW_LAYER_INDEX : APP_SHELL_BROWSER_PAINT_SURFACE_LAYER_INDEX,
      ),
    });
    const heldSize = frame ? size : null;
    Object.assign(this.webview.style, {
      width: heldSize ? `${heldSize.width / windowZoom}px` : "100%",
      height: heldSize ? `${heldSize.height / windowZoom}px` : "100%",
      transform:
        heldSize && !drawsWhole ? `scale(${readShownScale(this.presentation, windowZoom)})` : "",
    });
    this.pageOverlayHost.className = frame
      ? "pointer-events-none absolute inset-0"
      : "pointer-events-none";
    this.container.setAttribute("data-browser-sidebar-webview-visible", String(frame !== null));
    this.container.setAttribute("data-browser-sidebar-webview-painting", String(paints));
    const wasPresented = this.presented;
    this.presented = frame !== null;
    if (this.presented && !wasPresented) this.onShown();
    if (!this.presented && wasPresented) this.onHidden();
  }

  private ensureLifecycleListeners(): void {
    if (this.disposers.length > 0) return;

    const ready = () => {
      this.domReady = true;
      this.flushPendingMessages();
      this.onShown();
    };
    const disposed = () => {
      this.disposed = true;
      this.domReady = false;
      this.pendingMessages.clear();
      this.container.remove();
    };
    this.webview.addEventListener("dom-ready", ready);
    this.webview.addEventListener("destroyed", disposed);
    this.disposers.push(
      () => this.webview.removeEventListener("dom-ready", ready),
      () => this.webview.removeEventListener("destroyed", disposed),
    );
  }

  private flushPendingMessages(): void {
    if (!this.domReady || this.disposed) return;
    const pending = [...this.pendingMessages];
    this.pendingMessages.clear();
    for (const [channel, args] of pending) {
      this.send(channel, ...args);
      if (!this.domReady) return;
    }
  }
}

export class BrowserSidebarRendererWebviewManager {
  private readonly hosts = new Map<string, ManagedBrowserWebviewHost>();
  // The renderer identity namespaces generations. A monotonic counter keeps a
  // new lease newer even after every entry for that tab has been released.
  private nextMountGeneration = 1;
  private nextHostGeneration = 1;
  private readonly reservedHostGenerations = new Map<string, number>();
  private readonly annotationModes = new Map<
    string,
    {
      enabled: boolean;
      selectionMode: "inspect" | "region";
      sessionId: string;
      shortcuts?: {
        bindings: string[];
        platform: import("../../../shared/runtime-platform").RuntimePlatform;
      };
    }
  >();
  private readonly annotationDesignPreviews = new Map<
    string,
    {
      change: BrowserAnnotationDesignChange | null;
      originalView: boolean;
      sessionId: string;
    }
  >();
  private readonly pageOverlayHostListeners = new Set<() => void>();
  private readonly hostClaims = new Map<string, Map<string, BrowserSidebarHostClaim>>();
  private readonly hostReconciliations = new Map<string, BrowserSidebarHostReconciliation>();
  private readonly pendingPresentations = new Set<string>();
  private pageFocus: { readonly key: string; readonly attempt: WorkbenchFocusAttempt } | null =
    null;
  private hostClaimEpoch = 0;
  private nextHostClaimSequence = 1;
  private readonly rendererInstanceId = makeRendererInstanceId();

  readonly subscribePageOverlayHosts = (listener: () => void): (() => void) => {
    this.pageOverlayHostListeners.add(listener);
    return () => this.pageOverlayHostListeners.delete(listener);
  };

  /**
   * Claims one route-keyed guest. Overlapping panel, retained, and background claims share one
   * physical mount generation; the highest-priority presentation wins without detaching the guest.
   */
  claimHost(input: BrowserSidebarHostClaimInput): BrowserSidebarHostLease {
    const key = makeHostKey(input);
    const claimId = createSecureUuid();
    const claims = this.hostClaims.get(key) ?? new Map<string, BrowserSidebarHostClaim>();
    claims.set(claimId, {
      claimId,
      input,
      sequence: this.nextHostClaimSequence++,
    });
    this.hostClaims.set(key, claims);
    this.scheduleHostReconciliation(key);

    let released = false;
    return {
      update: (nextInput) => {
        if (released) return;
        if (makeHostKey(nextInput) !== key) {
          throw new Error("A Browser host lease cannot change route identity");
        }
        const claim = this.hostClaims.get(key)?.get(claimId);
        if (!claim) return;
        claim.input = nextInput;
        this.scheduleHostReconciliation(key);
      },
      release: () => {
        if (released) return;
        released = true;
        const current = this.hostClaims.get(key);
        if (!current?.delete(claimId)) return;
        if (current.size === 0) this.hostClaims.delete(key);
        this.scheduleHostReconciliation(key);
      },
    };
  }

  getRendererInstanceId(): string {
    return this.rendererInstanceId;
  }

  claimHostGeneration(input: WebviewHostKey): number {
    const key = makeHostKey(input);
    const existing = this.hosts.get(key);
    if (existing && !existing.disposed) return existing.hostGeneration;
    const reserved = this.reservedHostGenerations.get(key);
    if (reserved) return reserved;
    const next = this.nextHostGeneration++;
    this.reservedHostGenerations.set(key, next);
    return next;
  }

  claimMountGeneration(): number {
    return this.nextMountGeneration++;
  }

  private getWebview(input: ResolvedSyncWebviewInput): ManagedBrowserWebviewHost {
    const key = makeHostKey(input);
    const existing = this.hosts.get(key);
    if (existing && !existing.disposed) return existing;
    existing?.dispose();
    const host = new BrowserSidebarRendererWebviewHost(
      input,
      () => this.landPageFocus(key),
      () => this.releasePageFocus(key),
    );
    this.hosts.set(key, host);
    this.emitPageOverlayHostsChanged();
    return host;
  }

  syncWebview(input: SyncWebviewInput): ManagedBrowserWebviewHost {
    const key = makeHostKey(input);
    const resolvedInput: ResolvedSyncWebviewInput = {
      ...input,
      rendererInstanceId: this.rendererInstanceId,
      hostGeneration: this.claimHostGeneration(input),
    };
    const host = this.getWebview(resolvedInput);
    this.reservedHostGenerations.delete(key);
    host.sync(resolvedInput);
    const annotationMode = this.annotationModes.get(key);
    if (annotationMode) {
      host.send("browser-annotation-mode", annotationMode);
    }
    const designPreview = this.annotationDesignPreviews.get(key);
    if (designPreview) {
      host.send("browser-annotation-design-preview", {
        after: designPreview.change?.after ?? "",
        anchorId: designPreview.change?.anchorId ?? "",
        originalView: designPreview.originalView,
        property: designPreview.change?.property ?? "",
        sessionId: designPreview.sessionId,
      });
    }
    return host;
  }

  /**
   * Shows a guest as its winning claim asks, or hides it once nothing claims it. The renderer alone
   * owns this, so a page follows its pane without waiting for Main to acknowledge the claim. A
   * remounting pane releases and claims in one commit; waiting for the microtask keeps the guest
   * from being resized in between, and still lands before the frame paints.
   */
  private schedulePresentation(key: string): void {
    if (this.pendingPresentations.has(key)) return;
    this.pendingPresentations.add(key);
    queueMicrotask(() => {
      this.pendingPresentations.delete(key);
      const input = selectBrowserSidebarHostClaim(this.hostClaims.get(key))?.input;
      const host = this.hosts.get(key);
      host?.present(input?.hostKind ?? host.hostKind, input?.presentation ?? HIDDEN_PRESENTATION);
    });
  }

  private scheduleHostReconciliation(key: string): void {
    this.schedulePresentation(key);
    const state =
      this.hostReconciliations.get(key) ??
      ({
        activeClaimId: null,
        activeInput: null,
        hostGeneration: null,
        lifecycleEpoch: 0,
        mountGeneration: null,
        reconciledRevision: 0,
        retryAttempt: 0,
        retryTimeout: null,
        revision: 0,
        running: false,
      } satisfies BrowserSidebarHostReconciliation);
    if (state.retryTimeout !== null) {
      clearTimeout(state.retryTimeout);
      state.retryTimeout = null;
      state.retryAttempt = 0;
    }
    state.revision += 1;
    this.hostReconciliations.set(key, state);
    this.startHostReconciliation(key, state);
  }

  private startHostReconciliation(key: string, state: BrowserSidebarHostReconciliation): void {
    if (state.running) return;
    state.running = true;
    const epoch = this.hostClaimEpoch;
    queueMicrotask(() => {
      void this.reconcileHostClaims(key, state, epoch)
        .catch(() => "retry" as const)
        .then((outcome) => {
          state.running = false;
          if (epoch !== this.hostClaimEpoch) return;
          if (outcome === "retry") {
            this.scheduleHostReconciliationRetry(key, state, epoch);
            return;
          }
          if (outcome === "applied") state.retryAttempt = 0;
          if (state.reconciledRevision !== state.revision) {
            this.startHostReconciliation(key, state);
            return;
          }
          if (!state.activeInput && !this.hostClaims.has(key)) {
            this.hostReconciliations.delete(key);
            this.reservedHostGenerations.delete(key);
          }
        });
    });
  }

  private scheduleHostReconciliationRetry(
    key: string,
    state: BrowserSidebarHostReconciliation,
    epoch: number,
  ): void {
    if (epoch !== this.hostClaimEpoch || state.retryTimeout !== null) return;
    const delayMs = Math.min(
      HOST_RECONCILIATION_INITIAL_RETRY_MS * 2 ** state.retryAttempt,
      HOST_RECONCILIATION_MAX_RETRY_MS,
    );
    state.retryAttempt += 1;
    state.retryTimeout = setTimeout(() => {
      state.retryTimeout = null;
      if (epoch !== this.hostClaimEpoch) return;
      this.startHostReconciliation(key, state);
    }, delayMs);
  }

  private async reconcileHostClaims(
    key: string,
    state: BrowserSidebarHostReconciliation,
    epoch: number,
  ): Promise<BrowserSidebarHostReconciliationOutcome> {
    while (epoch === this.hostClaimEpoch && state.reconciledRevision !== state.revision) {
      const revision = state.revision;
      const winner = selectBrowserSidebarHostClaim(this.hostClaims.get(key));
      if (!winner) {
        const outcome = await this.releaseActiveHostClaim(state, epoch);
        if (outcome !== "applied") return outcome;
        state.reconciledRevision = revision;
        continue;
      }

      const outcome = await this.applyHostClaimWinner(state, winner, epoch);
      if (outcome !== "applied") return outcome;
      state.reconciledRevision = revision;
    }
    return epoch === this.hostClaimEpoch ? "applied" : "stale";
  }

  private async applyHostClaimWinner(
    state: BrowserSidebarHostReconciliation,
    winner: BrowserSidebarHostClaim,
    epoch: number,
  ): Promise<BrowserSidebarHostReconciliationOutcome> {
    const input = winner.input;
    const lifecycleEpoch = state.lifecycleEpoch;
    const isCurrent = () =>
      epoch === this.hostClaimEpoch && lifecycleEpoch === state.lifecycleEpoch;
    const winnerChanged =
      state.activeClaimId !== winner.claimId ||
      state.activeInput === null ||
      state.hostGeneration === null ||
      state.mountGeneration === null;
    const mountGeneration = state.mountGeneration ?? this.claimMountGeneration();
    const hostGeneration = state.hostGeneration ?? this.claimHostGeneration(input);

    if (winnerChanged) {
      const rendererResult = await invokeBrowserSidebarCommand({
        type: "register-renderer-session",
        browserViewScopeId: input.browserViewScopeId,
        rendererInstanceId: this.rendererInstanceId,
      });
      if (!isCurrent()) return "stale";
      if (!rendererResult.ok) return "retry";
      if (input.registerTab) {
        const tabResult = await invokeBrowserSidebarCommand({
          type: "register-tab",
          browserConversationId: input.browserConversationId,
          browserViewScopeId: input.browserViewScopeId,
          browserTabId: input.browserTabId,
          browserStorageId: input.browserStorageId,
          projectId: input.projectId,
          ...input.registerTab,
        });
        if (!isCurrent()) return "stale";
        if (!tabResult.ok) return "retry";
      }
      const hostResult = await invokeBrowserSidebarCommand({
        type: "register-host",
        browserConversationId: input.browserConversationId,
        browserViewScopeId: input.browserViewScopeId,
        browserTabId: input.browserTabId,
        browserStorageId: input.browserStorageId,
        rendererInstanceId: this.rendererInstanceId,
        hostGeneration,
        mountGeneration,
        hostKind: input.hostKind,
        themeVariant: input.themeVariant,
      });
      if (!isCurrent()) return "stale";
      if (!hostResult.ok) return "retry";
      state.activeClaimId = winner.claimId;
      state.activeInput = input;
      state.hostGeneration = hostGeneration;
      state.mountGeneration = mountGeneration;
    }

    // Claims may have moved on while Main registered this one; show what they ask for now.
    const shown = selectBrowserSidebarHostClaim(this.hostClaims.get(makeHostKey(input)))?.input;
    this.syncWebview({
      presentation: shown?.presentation ?? HIDDEN_PRESENTATION,
      browserConversationId: input.browserConversationId,
      browserViewScopeId: input.browserViewScopeId,
      browserTabId: input.browserTabId,
      hostKind: shown?.hostKind ?? input.hostKind,
      mountGeneration,
    });
    const presentation = input.presentation;
    const presented =
      input.hostKind === "panel" && presentation.isVisible && hasArea(presentation.bounds);
    const syncResult = await invokeBrowserSidebarCommand({
      type: "sync-host",
      browserConversationId: input.browserConversationId,
      browserViewScopeId: input.browserViewScopeId,
      browserTabId: input.browserTabId,
      rendererInstanceId: this.rendererInstanceId,
      hostGeneration,
      mountGeneration,
      hostKind: input.hostKind,
      shownScale: presented ? readShownScale(presentation, readWindowZoomFactor()) : null,
      themeVariant: input.themeVariant,
      visible: presentation.isVisible,
    });
    if (!isCurrent()) return "stale";
    if (!syncResult.ok) {
      state.activeClaimId = null;
      return "retry";
    }
    state.activeInput = input;
    return "applied";
  }

  private async releaseActiveHostClaim(
    state: BrowserSidebarHostReconciliation,
    epoch: number,
  ): Promise<BrowserSidebarHostReconciliationOutcome> {
    const lifecycleEpoch = state.lifecycleEpoch;
    const input = state.activeInput;
    const hostGeneration = state.hostGeneration;
    const mountGeneration = state.mountGeneration;
    if (!input || hostGeneration === null || mountGeneration === null) {
      state.activeClaimId = null;
      state.activeInput = null;
      state.hostGeneration = null;
      state.mountGeneration = null;
      return "applied";
    }
    const syncResult = await invokeBrowserSidebarCommand({
      type: "sync-host",
      browserConversationId: input.browserConversationId,
      browserViewScopeId: input.browserViewScopeId,
      browserTabId: input.browserTabId,
      rendererInstanceId: this.rendererInstanceId,
      hostGeneration,
      mountGeneration,
      hostKind: input.hostKind,
      shownScale: null,
      themeVariant: input.themeVariant,
      visible: false,
    });
    if (epoch !== this.hostClaimEpoch || lifecycleEpoch !== state.lifecycleEpoch) return "stale";
    if (!syncResult.ok) return "retry";
    state.activeClaimId = null;
    state.activeInput = null;
    state.hostGeneration = null;
    state.mountGeneration = null;
    return "applied";
  }

  /** Draws a page as a picture of it needs it and tells Main, or puts the page back once it is done. */
  async drawForPicture({
    pictureId,
    hold,
    ...page
  }: BrowserSidebarPagePictureEvent): Promise<void> {
    const host = this.hosts.get(makeHostKey(page));
    if (!hold) {
      await host?.endPicture(pictureId);
      return;
    }
    const drawing = await host?.drawForPicture(pictureId, hold.still);
    if (!drawing) return;
    await invokeBrowserSidebarCommand({
      type: "page-picture-ready",
      ...page,
      pictureId,
      ...drawing,
    });
  }

  destroyWebviewAtHostRequest(
    request: BrowserSidebarDestroyWebviewRequest,
    onDestroyed: (event: BrowserSidebarWebviewDestroyed) => void,
  ): void {
    const key = makeHostKey(request);
    const managedHost = this.hosts.get(key);
    const shouldDestroy = managedHost?.shouldDestroyForHostRequest(request) ?? false;
    if (shouldDestroy && managedHost) {
      managedHost.dispose();
      this.hosts.delete(key);
      this.emitPageOverlayHostsChanged();
      const reconciliation = this.hostReconciliations.get(key);
      if (reconciliation?.mountGeneration === request.mountGeneration) {
        reconciliation.lifecycleEpoch += 1;
        reconciliation.activeClaimId = null;
        reconciliation.activeInput = null;
        reconciliation.hostGeneration = null;
        reconciliation.mountGeneration = null;
        reconciliation.reconciledRevision = reconciliation.revision;
        reconciliation.retryAttempt = 0;
        if (reconciliation.retryTimeout !== null) {
          clearTimeout(reconciliation.retryTimeout);
          reconciliation.retryTimeout = null;
        }
      }
    }
    onDestroyed({
      browserConversationId: request.browserConversationId,
      browserViewScopeId: request.browserViewScopeId,
      browserTabId: request.browserTabId,
      mountGeneration: request.mountGeneration,
      reason: request.reason,
      teardownId: request.teardownId,
      disposition: shouldDestroy ? "destroyed" : "rejected",
    });
    if (shouldDestroy) {
      this.reservedHostGenerations.delete(key);
      this.annotationModes.delete(key);
      this.annotationDesignPreviews.delete(key);
    }
  }

  /**
   * The element stacked on a Browser page inside its body-level container. Anything drawn over
   * web content mounts here; an element positioned inside the panel paints beneath the page.
   */
  getPageOverlayHost(input: WebviewHostKey): HTMLElement | null {
    return this.hosts.get(makeHostKey(input))?.pageOverlayHost ?? null;
  }

  /**
   * Gives a tab's page the keyboard, as opening an address does in any browser. A page that is
   * still being made or hidden gets it once it shows, unless the person has moved on by then.
   */
  focusPage(input: WebviewHostKey): void {
    const key = makeHostKey(input);
    this.pageFocus = { key, attempt: beginWorkbenchFocus() };
    this.landPageFocus(key);
  }

  private landPageFocus(key: string): void {
    if (this.pageFocus?.key !== key) return;
    if (this.pageFocus.attempt.moved() || this.hosts.get(key)?.focus()) this.pageFocus = null;
  }

  /**
   * What someone types must not go to a page they do not see. One that is only on its way to
   * another place, such as a group of its own, has the keyboard again when it shows there, unless
   * another page is to have it by then.
   */
  private releasePageFocus(key: string): void {
    const webview = this.hosts.get(key)?.webview;
    if (!webview || document.activeElement !== webview) return;
    if (!this.pageFocus || this.pageFocus.attempt.moved())
      this.pageFocus = { key, attempt: beginWorkbenchFocus() };
    webview.blur();
  }

  resyncAttachedHosts(): void {
    for (const host of this.hosts.values()) host.resync();
  }

  setAnnotationMode(
    input: WebviewHostKey,
    enabled: boolean,
    sessionId: string,
    selectionMode: "inspect" | "region" = "inspect",
    shortcuts?: {
      bindings: string[];
      platform: import("../../../shared/runtime-platform").RuntimePlatform;
    },
  ): void {
    const key = makeHostKey(input);
    this.annotationModes.set(key, { enabled, sessionId, selectionMode, shortcuts });
    const host = this.hosts.get(key);
    if (!host || host.disposed) return;
    host.send("browser-annotation-mode", {
      enabled,
      selectionMode,
      sessionId,
      shortcuts,
    });
  }

  setAnnotationDesignPreview(
    input: WebviewHostKey,
    sessionId: string,
    change: BrowserAnnotationDesignChange | null,
    originalView: boolean,
  ): void {
    const key = makeHostKey(input);
    this.annotationDesignPreviews.set(key, {
      change,
      originalView,
      sessionId,
    });
    const host = this.hosts.get(key);
    if (!host || host.disposed) return;
    host.send("browser-annotation-design-preview", {
      after: change?.after ?? "",
      anchorId: change?.anchorId ?? "",
      originalView,
      property: change?.property ?? "",
      sessionId,
    });
  }

  disposeAll(): void {
    const hadHosts = this.hosts.size > 0;
    this.hostClaimEpoch += 1;
    this.pageFocus = null;
    for (const host of this.hosts.values()) host.dispose();
    this.hosts.clear();
    this.reservedHostGenerations.clear();
    this.annotationModes.clear();
    this.annotationDesignPreviews.clear();
    this.hostClaims.clear();
    for (const state of this.hostReconciliations.values()) {
      if (state.retryTimeout !== null) clearTimeout(state.retryTimeout);
    }
    this.hostReconciliations.clear();
    if (hadHosts) this.emitPageOverlayHostsChanged();
  }

  private emitPageOverlayHostsChanged(): void {
    for (const listener of this.pageOverlayHostListeners) listener();
  }
}

function selectBrowserSidebarHostClaim(
  claims: ReadonlyMap<string, BrowserSidebarHostClaim> | undefined,
): BrowserSidebarHostClaim | null {
  if (!claims || claims.size === 0) return null;
  return [...claims.values()].sort((left, right) => {
    const priorityDelta = hostClaimPriority(right.input) - hostClaimPriority(left.input);
    return priorityDelta !== 0 ? priorityDelta : right.sequence - left.sequence;
  })[0]!;
}

function hostClaimPriority(input: BrowserSidebarHostClaimInput): number {
  if (input.hostKind === "panel" && input.presentation.isVisible) return 3;
  if (input.hostKind === "retained") return 2;
  if (input.hostKind === "panel") return 1;
  return 1;
}

function hasArea(
  bounds: BrowserSidebarWebviewBounds | null,
): bounds is BrowserSidebarWebviewBounds {
  return bounds !== null && bounds.width > 0 && bounds.height > 0;
}

/** How large a page shows in its place, 1 being its own size. */
function readShownScale(
  { bounds, size }: Pick<BrowserSidebarHostPresentation, "bounds" | "size">,
  windowZoom: number,
): number {
  return size && hasArea(bounds) ? (bounds.width * windowZoom) / size.width : 1;
}

async function loadStill(jpeg: Uint8Array<ArrayBuffer>): Promise<HTMLImageElement> {
  const image = document.createElement("img");
  image.alt = "";
  image.decoding = "sync";
  image.className = "absolute inset-0 size-full";
  // The page under it keeps the keyboard, whatever someone presses here.
  image.addEventListener("mousedown", (event) => event.preventDefault());
  image.src = URL.createObjectURL(new Blob([jpeg], { type: "image/jpeg" }));
  try {
    await image.decode();
  } finally {
    URL.revokeObjectURL(image.src);
  }
  return image;
}

/** Resolves once what changed in the window has been drawn. */
function nextFramesDrawn(): Promise<void> {
  return new Promise((resolve) => {
    const timeout = setTimeout(resolve, FRAMES_TIMEOUT_MS);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        clearTimeout(timeout);
        resolve();
      }),
    );
  });
}

/** Empty when nothing is cut off, so a settled page carries no clip for the compositor to apply. */
function makeInsetClipPath(
  bounds: BrowserSidebarWebviewBounds,
  clip: BrowserSidebarWebviewBounds,
): string {
  const insets = [
    clip.y - bounds.y,
    bounds.x + bounds.width - clip.x - clip.width,
    bounds.y + bounds.height - clip.y - clip.height,
    clip.x - bounds.x,
  ].map((inset) => Math.max(0, inset));
  if (insets.every((inset) => inset < 0.01)) return "";
  return `inset(${insets.map((inset) => `${inset}px`).join(" ")})`;
}

function makeHostKey(input: WebviewHostKey): string {
  return makeBrowserSidebarTabKey(input);
}

export const browserSidebarRendererWebviewManager = new BrowserSidebarRendererWebviewManager();

function makeRendererInstanceId(): string {
  return createSecureUuid();
}
