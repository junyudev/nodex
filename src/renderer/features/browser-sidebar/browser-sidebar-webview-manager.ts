import {
  makeBrowserSidebarRoutePartition,
  makeBrowserSidebarTabKey,
  type BrowserSidebarBrowserUseCaptureSurfaceEvent,
  type BrowserSidebarDestroyWebviewRequest,
  type BrowserSidebarTabIdentity,
  type BrowserSidebarTabSnapshot,
  type BrowserSidebarThemeVariant,
  type BrowserSidebarWebviewDestroyed,
  type BrowserSidebarWebviewHostKind,
} from "../../../shared/browser-sidebar";
import type { BrowserAnnotationDesignChange } from "../../../shared/browser-annotation";
import { createSecureUuid } from "../../../shared/secure-runtime-id";
import {
  APP_SHELL_BROWSER_PAINT_SURFACE_LAYER_INDEX,
  APP_SHELL_BROWSER_WEBVIEW_LAYER_INDEX,
} from "../../lib/app-shell-layers";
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
type CaptureSurface = Pick<
  BrowserSidebarBrowserUseCaptureSurfaceEvent,
  "surfaceSize" | "preferExistingBounds"
>;

interface ManagedWebviewInput extends WebviewHostKey {
  browserStorageId?: string;
  projectId: string | null;
  hostKind: BrowserSidebarWebviewHostKind;
}

interface SyncWebviewInput extends ManagedWebviewInput {
  bounds: BrowserSidebarWebviewBounds | null;
  mountGeneration: number;
  clip?: BrowserSidebarWebviewBounds | null;
  isVisible?: boolean;
  opacity?: number;
  shouldPaint?: boolean;
}

export interface BrowserSidebarHostPresentation {
  readonly bounds: BrowserSidebarWebviewBounds | null;
  /** The part of `bounds` its pane leaves visible; omitted when nothing clips the page. */
  readonly clip?: BrowserSidebarWebviewBounds | null;
  readonly isVisible: boolean;
  /** The opacity its pane gives the page, such as while a panel closes. */
  readonly opacity?: number;
  readonly shouldPaint: boolean;
}

/** What a tab opens with when Main holds no page for it. */
export interface BrowserSidebarTabStart {
  readonly deviceToolbarState?: BrowserSidebarTabSnapshot["deviceToolbarState"];
  readonly deviceToolbarVisible?: boolean;
  readonly faviconUrl?: string;
  readonly initialUrl: string;
  readonly title?: string;
}

export interface BrowserSidebarHostClaimInput extends ManagedWebviewInput {
  readonly browserStorageId: string;
  readonly pagePersistence: "browser-use" | "durable";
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

interface ResolvedSyncWebviewInput extends SyncWebviewInput {
  rendererInstanceId: string;
  hostGeneration: number;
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
  /** Gives the page the keyboard. False while it is not on screen and running yet. */
  focus(): boolean;
  present(
    hostKind: BrowserSidebarWebviewHostKind,
    presentation: BrowserSidebarHostPresentation,
  ): void;
  resync(): void;
  shouldDestroyForHostRequest(request: BrowserSidebarDestroyWebviewRequest): boolean;
  send(channel: string, ...args: unknown[]): void;
  setCaptureSurface(surface: CaptureSurface | null): void;
  sync(input: ResolvedSyncWebviewInput): void;
}

const HIDDEN_PRESENTATION: BrowserSidebarHostPresentation = {
  bounds: null,
  isVisible: false,
  shouldPaint: false,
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
  private captureSurface: CaptureSurface | null = null;
  private readonly disposers: Array<() => void> = [];
  private readonly pendingMessages = new Map<string, unknown[]>();
  private domReady = false;
  private presented = false;

  constructor(
    private readonly input: ResolvedSyncWebviewInput,
    /** The page has come on screen or started running, so it may be able to take the keyboard. */
    private readonly onShown: () => void,
  ) {
    this.hostKind = input.hostKind;
    this.hostGeneration = input.hostGeneration;
    this.webview = document.createElement("webview") as BrowserSidebarWebviewElement;
    this.container.setAttribute("data-browser-sidebar-webview-manager-root", "");
    this.container.setAttribute(
      "data-browser-sidebar-conversation-id",
      input.browserConversationId,
    );
    this.container.setAttribute("data-browser-sidebar-view-scope-id", input.browserViewScopeId);
    this.container.setAttribute("data-browser-sidebar-browser-tab-id", input.browserTabId);
    this.container.setAttribute("data-browser-sidebar-webview-host-kind", input.hostKind);
    this.webview.className = "h-full w-full";
    this.webview.style.display = "flex";
    this.webview.style.width = "100%";
    this.webview.style.height = "100%";
    this.webview.setAttribute("partition", makeBrowserSidebarRoutePartition(input, input));
    // Electron needs a nonempty src to create the guest. Main chooses its first navigation.
    this.webview.setAttribute("src", "about:blank");
    this.webview.setAttribute("data-browser-sidebar-conversation-id", input.browserConversationId);
    this.webview.setAttribute("data-browser-sidebar-view-scope-id", input.browserViewScopeId);
    this.webview.setAttribute("data-browser-sidebar-browser-tab-id", input.browserTabId);
    this.webview.setAttribute(
      "data-browser-sidebar-page-storage-id",
      resolveBrowserStorageId(input),
    );
    this.webview.setAttribute("data-browser-sidebar-webview-host-root", "");
    this.webview.setAttribute("data-browser-sidebar-webview-host-kind", input.hostKind);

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
    this.container.setAttribute(
      "data-browser-sidebar-conversation-id",
      input.browserConversationId,
    );
    this.container.setAttribute("data-browser-sidebar-view-scope-id", input.browserViewScopeId);
    this.container.setAttribute("data-browser-sidebar-browser-tab-id", input.browserTabId);
    this.webview.setAttribute(
      "data-browser-sidebar-mount-generation",
      String(input.mountGeneration),
    );
    if (input.projectId === null) {
      this.webview.removeAttribute("data-browser-sidebar-project-id");
    } else {
      this.webview.setAttribute("data-browser-sidebar-project-id", input.projectId);
    }
    this.present(input.hostKind, {
      bounds: input.bounds,
      clip: input.clip,
      isVisible: input.isVisible !== false,
      opacity: input.opacity,
      shouldPaint: input.shouldPaint !== false,
    });
  }

  present(
    hostKind: BrowserSidebarWebviewHostKind,
    presentation: BrowserSidebarHostPresentation,
  ): void {
    if (this.disposed) return;
    this.hostKind = hostKind;
    this.container.setAttribute("data-browser-sidebar-webview-host-kind", hostKind);
    this.webview.setAttribute("data-browser-sidebar-webview-host-kind", hostKind);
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

  setCaptureSurface(surface: CaptureSurface | null): void {
    if (this.disposed) return;
    this.captureSurface = surface;
    this.syncContainerStyle();
  }

  private syncContainerStyle(): void {
    const { bounds: pageBounds, clip, opacity = 1 } = this.presentation;
    const captureSize = this.captureSurface?.surfaceSize;
    const hasCaptureSurface = Boolean(
      captureSize && captureSize.width > 0 && captureSize.height > 0,
    );
    const useExistingBounds =
      this.captureSurface?.preferExistingBounds === true &&
      pageBounds !== null &&
      pageBounds.width > 1 &&
      pageBounds.height > 1;
    const captureBounds =
      captureSize && hasCaptureSurface && !useExistingBounds
        ? { ...captureSize, x: 0, y: 0 }
        : null;
    const bounds = captureBounds ?? pageBounds;
    const shouldPaint =
      (this.presentation.shouldPaint || hasCaptureSurface) &&
      bounds !== null &&
      bounds.width > 0 &&
      bounds.height > 0;
    const shouldPresent =
      this.presentation.shouldPaint && shouldPaint && this.isVisible && captureBounds === null;
    const shouldPaintHidden =
      shouldPaint && !shouldPresent && (hasCaptureSurface || this.hostKind === "retained");
    if ((shouldPresent || shouldPaintHidden) && bounds) {
      Object.assign(this.container.style, {
        position: "fixed",
        left: `${shouldPaintHidden ? 0 : bounds.x}px`,
        top: `${shouldPaintHidden ? 0 : bounds.y}px`,
        width: `${bounds.width}px`,
        height: `${bounds.height}px`,
        visibility: "visible",
        opacity: shouldPaintHidden ? "0.001" : String(opacity),
        clipPath: shouldPaintHidden || !clip ? "" : makeInsetClipPath(bounds, clip),
        pointerEvents: shouldPaintHidden ? "none" : "auto",
        overflow: "hidden",
        // A presented page is web content whichever claim owns it; only the hidden paint surface
        // leaves the app-shell order.
        zIndex: String(
          shouldPaintHidden
            ? APP_SHELL_BROWSER_PAINT_SURFACE_LAYER_INDEX
            : APP_SHELL_BROWSER_WEBVIEW_LAYER_INDEX,
        ),
        contain: shouldPaintHidden ? "layout paint size style" : "layout style paint",
        transform: shouldPaintHidden ? "translate3d(0, 0, 0)" : "",
      });
    } else {
      Object.assign(this.container.style, {
        position: "fixed",
        left: "-10000px",
        top: "0px",
        width: "1px",
        height: "1px",
        visibility: "hidden",
        opacity: "0",
        clipPath: "",
        pointerEvents: "none",
        overflow: "hidden",
        zIndex: "",
        contain: "",
        transform: "",
      });
    }
    const paintsPage = shouldPresent || shouldPaintHidden;
    const size = paintsPage ? "100%" : "1px";
    this.webview.className = paintsPage ? "h-full w-full" : "";
    this.webview.style.display = "flex";
    this.webview.style.width = size;
    this.webview.style.height = size;
    this.webview.style.visibility = paintsPage ? "" : "hidden";
    this.webview.style.opacity = paintsPage ? "" : "0";
    this.webview.style.pointerEvents = shouldPresent ? "" : "none";
    this.webview.style.backgroundColor = "";
    this.pageOverlayHost.className = shouldPresent
      ? "pointer-events-none absolute inset-0"
      : "pointer-events-none";
    this.container.setAttribute(
      "data-browser-sidebar-webview-visible",
      shouldPresent ? "true" : "false",
    );
    this.container.setAttribute(
      "data-browser-sidebar-webview-painting",
      paintsPage ? "true" : "false",
    );
    const appears = shouldPresent && !this.presented;
    this.presented = shouldPresent;
    if (appears) this.onShown();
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
  private readonly browserUseCaptureSurfaces = new Map<string, CaptureSurface>();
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
    const host = new BrowserSidebarRendererWebviewHost(input, () => this.landPageFocus(key));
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
    host.setCaptureSurface(this.browserUseCaptureSurfaces.get(key) ?? null);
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
        pagePersistence: input.pagePersistence,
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
      ...(shown?.presentation ?? HIDDEN_PRESENTATION),
      browserConversationId: input.browserConversationId,
      browserViewScopeId: input.browserViewScopeId,
      browserTabId: input.browserTabId,
      browserStorageId: input.browserStorageId,
      projectId: input.projectId,
      hostKind: shown?.hostKind ?? input.hostKind,
      mountGeneration,
    });
    const presentation = input.presentation;
    const presented = Boolean(
      input.hostKind === "panel" &&
      presentation.isVisible &&
      presentation.bounds &&
      presentation.bounds.width > 0 &&
      presentation.bounds.height > 0,
    );
    const syncResult = await invokeBrowserSidebarCommand({
      type: "sync-host",
      browserConversationId: input.browserConversationId,
      browserViewScopeId: input.browserViewScopeId,
      browserTabId: input.browserTabId,
      rendererInstanceId: this.rendererInstanceId,
      hostGeneration,
      mountGeneration,
      hostKind: input.hostKind,
      presented,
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
      presented: false,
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

  setBrowserUseCaptureSurface(event: BrowserSidebarBrowserUseCaptureSurfaceEvent): void {
    const key = makeHostKey(event);
    if (event.surfaceSize) {
      this.browserUseCaptureSurfaces.set(key, event);
    } else {
      this.browserUseCaptureSurfaces.delete(key);
    }
    this.hosts.get(key)?.setCaptureSurface(event.surfaceSize ? event : null);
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
      this.browserUseCaptureSurfaces.delete(key);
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
    this.browserUseCaptureSurfaces.clear();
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

function resolveBrowserStorageId(
  input: WebviewHostKey & {
    browserStorageId?: string;
  },
): string {
  return input.browserStorageId ?? `browser:legacy:${input.browserTabId}`;
}

function makeHostKey(input: WebviewHostKey): string {
  return makeBrowserSidebarTabKey(input);
}

export const browserSidebarRendererWebviewManager = new BrowserSidebarRendererWebviewManager();

function makeRendererInstanceId(): string {
  return createSecureUuid();
}
