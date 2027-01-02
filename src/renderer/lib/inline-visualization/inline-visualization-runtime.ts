import { observeCodexDocumentAppearance } from "../codex-theme-variant";
import { parseMcpAppLinkRequest } from "../../../shared/mcp-app/mcp-app-navigation";
import { openLink } from "../link-opening";
import type { LinkOpenRequest } from "../../../shared/link-opening";
import { parseNodexDestination } from "../../../shared/nodex-reference";
import type { OpenGuestNodexReference } from "../nodex-reference-router";
import { deriveMcpAppSandboxIdentity } from "../../../shared/mcp-app/mcp-app-sandbox-contract";
import type { InlineVisualizationPreparedLease } from "./inline-visualization-prepared";
import {
  readInlineVisualizationLocale,
  subscribeInlineVisualizationLocale,
} from "./inline-visualization-prewarmer";
import {
  defineRendererCommand,
  invokePlainCommand,
  invokeRendererControl,
  invokeRendererQuery,
} from "../renderer-command";
import { parseMcpAppFollowUpMessage } from "../mcp-app/mcp-app-follow-up";
import { readDocumentTheme } from "../use-document-theme";
import type { McpAppFollowUpHandler } from "../mcp-app/mcp-app-follow-up-context";
import type { McpAppFollowUpMessage } from "../mcp-app/mcp-app-follow-up";
import type { InlineVisualizationFollowUpHandler } from "./inline-visualization-follow-up-context";
import { sendInlineVisualizationFollowUp } from "./inline-visualization-follow-up";
import {
  createInlineVisualizationAnnotations,
  type InlineVisualizationAnnotations,
} from "./inline-visualization-annotations";
import {
  VISUALIZATION_ANNOTATION_TOOL,
  type VisualizationAnnotationCommand,
} from "../../../shared/codex-visualization-annotations";
import {
  parseCodexVisualizationInteractionState,
  codexVisualizationStateEntryKey,
} from "../../../shared/codex-visualization-state";
import type { InlineVisualizationAnnotationSubmitHandler } from "./inline-visualization-follow-up-context";
import type { InlineVisualizationVariant } from "./inline-visualization-presentation";
import { createVisualizationDownloadHandler } from "./inline-visualization-download";
import {
  inlineVisualizationContentBounds,
  inlineVisualizationContentWidth,
  inlineVisualizationPaintGutter,
} from "./inline-visualization-presentation";
import { readInlineVisualizationStyleVariables } from "./inline-visualization-style-variables";
import {
  createInlineVisualizationStateUpdateHandler,
  type InlineVisualizationWidgetStateOwner,
} from "./inline-visualization-widget-state";
import {
  connectResponseGuest,
  type ConnectedResponseGuest,
  type ResponseHostHandlers,
} from "../mcp-app/mcp-app-port-rpc";
import {
  INLINE_VISUALIZATION_INITIAL_HEIGHT,
  INLINE_VISUALIZATION_MAX_HEIGHT,
  parseInlineVisualizationHeight,
} from "./inline-visualization-size";

const openExternalCommand = defineRendererCommand({
  key: "inline_visualization.open_external",
  channel: "codex:visualization:open-external",
  authority: "external",
  owner: "InlineVisualizationRuntime",
  protocol: { kind: "pending_operation" },
});
const copyImageCommand = defineRendererCommand({
  key: "inline_visualization.copy_image",
  channel: "codex:visualization:copy-image",
  authority: "external",
  owner: "InlineVisualizationRuntime",
  protocol: { kind: "pending_operation" },
});

export interface InlineVisualizationSnapshot {
  readonly status: "loading" | "ready" | "error";
  readonly height: number;
  readonly fullscreenHeight: number | null;
  readonly displayMode: "inline" | "fullscreen";
  readonly error: Error | null;
}

export interface InlineVisualizationRuntime {
  readonly element: HTMLElement;
  readonly getSnapshot: () => InlineVisualizationSnapshot;
  readonly subscribe: (listener: () => void) => () => void;
  readonly setDisplayMode: (mode: "inline" | "fullscreen") => void;
  readonly captureImage: () => Promise<Uint8Array>;
  readonly copyAsImage: () => Promise<void>;
  readonly dispose: () => Promise<void>;
  readonly annotations: InlineVisualizationAnnotations;
  readonly setActive: (active: boolean) => void;
}

interface HostCallbacks {
  readonly fail: (value: unknown) => void;
  readonly height: (value: unknown) => void;
  readonly interact: () => void;
  readonly mode: (mode: "inline" | "fullscreen") => "inline" | "fullscreen";
  readonly openExternal: (href: string, openMode?: "tab" | "popup") => Promise<void>;
  readonly followUp?: McpAppFollowUpHandler;
  readonly download?: (value: unknown) => Promise<void>;
  readonly updateWidgetState?: ResponseHostHandlers["updateWidgetState"];
  readonly annotations?: (value: unknown) => unknown;
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/** HTML widgets may report presentation state; they never acquire tool capabilities. */
export function createInlineVisualizationHostHandlers(
  callbacks: HostCallbacks,
): ResponseHostHandlers {
  const deny = () => {
    throw new Error("Inline visualizations cannot call tools");
  };
  return {
    callTool: (name, args) => {
      if (name === VISUALIZATION_ANNOTATION_TOOL) {
        if (!callbacks.annotations) return deny();
        return callbacks.annotations(args);
      }
      if (name === "__codex_inline_visualization_download__") {
        if (!callbacks.download) return deny();
        return callbacks.download(args);
      }

      if (name === "__codex_inline_visualization_error__") return callbacks.fail(args);
      if (name === "__codex_inline_visualization_height__") {
        if (
          typeof asRecord(args)?.width !== "number" ||
          parseInlineVisualizationHeight(args) === null
        )
          return deny();

        return callbacks.height(args);
      }
      if (name === "__codex_inline_visualization_click__") {
        if (typeof asRecord(args)?.isInteractive !== "boolean") return deny();
        return callbacks.interact();
      }
      if (name === "__codex_inline_visualization_hover__") return undefined;
      if (name === "__codex_inline_visualization_preview_key__") {
        if (asRecord(args)?.key === "Escape") callbacks.mode("inline");
        return undefined;
      }
      return deny();
    },
    openExternal: (value) => {
      const request = parseMcpAppLinkRequest(value);
      callbacks.interact();
      return request.openMode
        ? callbacks.openExternal(request.href, request.openMode)
        : callbacks.openExternal(request.href);
    },
    requestDisplayMode: (value) => {
      const mode = asRecord(value)?.mode;
      if (mode !== "inline" && mode !== "fullscreen") return { mode: "inline" };
      callbacks.interact();
      return { mode: callbacks.mode(mode) };
    },
    sendFollowUpMessage: (value) => {
      const message = parseMcpAppFollowUpMessage(value);
      if (!callbacks.followUp || !message) return deny();
      callbacks.interact();
      return callbacks.followUp(message);
    },

    updateWidgetState: callbacks.updateWidgetState ?? (() => ({ ok: false, retryable: false })),
  };
}

function fenceHostHandlers(
  handlers: ResponseHostHandlers,
  signal: AbortSignal,
): ResponseHostHandlers {
  return {
    ...handlers,
    ...Object.fromEntries(
      (Object.keys(handlers) as (keyof ResponseHostHandlers)[]).map((name) => [
        name,
        (...args: unknown[]) => {
          if (signal.aborted) throw new Error("The interactive response has ended");
          return handlers[name](...args);
        },
      ]),
    ),
  };
}

function theme() {
  return readDocumentTheme();
}

function visualizationUserAgent() {
  const platform = navigator.platform.toLowerCase();
  return {
    capabilities: {
      hover:
        window.matchMedia?.("(any-hover: hover)")?.matches ||
        window.matchMedia?.("(hover: hover)")?.matches ||
        false,
      touch:
        window.matchMedia?.("(any-pointer: coarse)")?.matches ||
        window.matchMedia?.("(pointer: coarse)")?.matches ||
        false,
    },
    device: {
      os: platform.includes("mac") ? "macos" : platform.includes("win") ? "windows" : "unknown",
      platform: "native",
      type: "desktop",
    },
  };
}

/** One retained guest stays mounted through inline/fullscreen changes and is disposed with its consumer. */
/** A prepared native connection cannot survive a detach/append fallback. */
function movePreparedGuest(lease: InlineVisualizationPreparedLease, target: HTMLElement): boolean {
  if (!lease.element.isConnected || !target.isConnected || typeof target.moveBefore !== "function")
    return false;
  try {
    target.moveBefore(lease.element, null);
    return true;
  } catch {
    return false;
  }
}

export function createInlineVisualizationRuntime(input: {
  readonly scopeId: string;
  readonly hostId?: string;
  readonly openLink?: (request: LinkOpenRequest) => Promise<boolean>;
  readonly readOpenNodexReference?: () => OpenGuestNodexReference | undefined;
  readonly html: string;
  readonly mountTarget?: HTMLElement;
  readonly claimStandby?: (locale: string) => InlineVisualizationPreparedLease | null;
  readonly initialHeight?: number;
  readonly active?: boolean;
  readonly onInlineHeight?: (height: number) => void;
  readonly widgetState?: InlineVisualizationWidgetStateOwner;
  readonly variant?: InlineVisualizationVariant;
  readonly allowInteractions?: boolean;
  readonly annotationsEnabled?: boolean;
  readonly onSubmitAnnotations?: InlineVisualizationAnnotationSubmitHandler;
  readonly onInteraction?: () => void;
  readonly followUp?: InlineVisualizationFollowUpHandler;
  readonly reviewFollowUp?: (
    message: McpAppFollowUpMessage,
    signal: AbortSignal,
  ) => Promise<string | null>;
}): InlineVisualizationRuntime {
  const element = document.createElement("div");
  element.className = "flex h-full min-h-0 w-full";
  input.mountTarget?.append(element);
  let webview: HTMLElement = document.createElement("webview");
  let preparedLease: InlineVisualizationPreparedLease | null = null;
  const controller = new AbortController();
  const listeners = new Set<() => void>();
  const widgetId = input.widgetState?.identity.path ?? crypto.randomUUID();
  const followUp = input.followUp;
  const allowAnnotations =
    input.allowInteractions !== false &&
    input.annotationsEnabled !== false &&
    input.variant !== "live";
  const canExpand = input.variant !== "live";
  let active = input.active !== false;
  element.inert = !active;
  let actionController = new AbortController();
  if (!active) actionController.abort();
  let presentationRevision = 0;
  let acknowledgedPresentation: { readonly revision: number; readonly active: boolean } | null =
    null;
  let presentationRequest: {
    readonly connection: ConnectedResponseGuest;
    readonly revision: number;
    readonly active: boolean;
    readonly result: Promise<boolean>;
  } | null = null;
  let annotationCommand: VisualizationAnnotationCommand | null = null;
  let environmentReady = false;
  let hasMeasurement = false;
  let connected: ConnectedResponseGuest | null = null;
  let activeSandboxId: string | null = null;
  let snapshot: InlineVisualizationSnapshot = {
    status: "loading",
    height:
      parseInlineVisualizationHeight(input.initialHeight) ?? INLINE_VISUALIZATION_INITIAL_HEIGHT,
    fullscreenHeight: null,
    displayMode: "inline",
    error: null,
  };
  let disposePromise: Promise<void> | null = null;
  let styleSnapshot = readInlineVisualizationStyleVariables();
  let styleTheme = theme();
  const bodyStyleVariables = () =>
    JSON.stringify(
      Array.from(document.body.style)
        .filter((name) => name.startsWith("--"))
        .sort()
        .map((name) => [
          name,
          document.body.style.getPropertyValue(name),
          document.body.style.getPropertyPriority(name),
        ]),
    );
  let bodyStyleSnapshot = bodyStyleVariables();
  const gutter = inlineVisualizationPaintGutter(input.html);
  let contextWidth = inlineVisualizationContentWidth(element.clientWidth, gutter);
  let recover: (error: Error) => void = () => undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  // A window behind others starts nothing in its guests, so only time it can be seen counts.
  const watchStartup = () => {
    clearTimeout(deadline);
    if (document.hidden || !active || snapshot.status !== "loading" || controller.signal.aborted)
      return;
    deadline = setTimeout(
      () => recover(new Error("The interactive response did not start")),
      15_000,
    );
  };
  document.addEventListener("visibilitychange", watchStartup, { signal: controller.signal });
  const publish = (next: InlineVisualizationSnapshot) => {
    if (controller.signal.aborted) return;
    snapshot = next;
    if (next.status !== "loading") clearTimeout(deadline);
    annotations.setPresentation({
      active,
      preview: snapshot.displayMode === "fullscreen",
      ready: snapshot.status === "ready",
    });
    listeners.forEach((listener) => listener());
  };
  const fail = (value: unknown) => {
    const error =
      value instanceof Error
        ? value
        : new Error(String(asRecord(value)?.message ?? "This response couldn’t load"));
    publish({ ...snapshot, status: "error", error });
  };
  const settleReady = () => {
    if (snapshot.status === "error" || !environmentReady || !hasMeasurement) return;
    if (snapshot.status !== "ready") publish({ ...snapshot, status: "ready", error: null });
  };
  const updateContext = async () => {
    if (!connected || controller.signal.aborted) return;
    contextWidth = inlineVisualizationContentWidth(element.clientWidth, gutter);
    await connected.api
      .update({
        availableDisplayModes: canExpand ? ["inline", "fullscreen"] : ["inline"],
        displayMode: snapshot.displayMode,
        locale: readInlineVisualizationLocale(),
        theme: theme(),
        maxHeight: INLINE_VISUALIZATION_MAX_HEIGHT,
        maxWidth: contextWidth,
        safeArea: { insets: { bottom: 0, left: 0, right: 0, top: 0 } },
        userAgent: visualizationUserAgent(),
        visualizationTheme: theme(),
        visualizationStyleVariables: styleSnapshot,
        visualizationAnnotation: annotationCommand,
      })
      .catch(() => undefined);
  };
  const syncPresentation = async () => {
    const current = connected;
    const initId = current?.initId;
    const sandboxId = activeSandboxId;
    if (!current || !initId || !sandboxId || controller.signal.aborted) return;
    while (!controller.signal.aborted) {
      if (connected !== current) return;
      const revision = Math.max(1, presentationRevision);
      const capturedActive = active;
      presentationRevision = revision;
      if (
        acknowledgedPresentation?.revision === revision &&
        acknowledgedPresentation.active === capturedActive
      )
        return;
      if (
        presentationRequest?.connection !== current ||
        presentationRequest.revision !== revision ||
        presentationRequest.active !== capturedActive
      ) {
        presentationRequest = {
          connection: current,
          revision,
          active: capturedActive,
          result: invokeRendererControl("codex:visualization:set-presentation", {
            sandboxId,
            initId,
            active: capturedActive,
            revision,
          }),
        };
      }
      const accepted = await presentationRequest.result;
      if (controller.signal.aborted || connected !== current) return;
      if (revision !== presentationRevision || capturedActive !== active) continue;
      if (!accepted) throw new Error("The response presentation is unavailable");
      acknowledgedPresentation = { revision, active: capturedActive };
      return;
    }
  };
  const cancelLocale = subscribeInlineVisualizationLocale(() => {
    void updateContext();
  });
  const setDisplayMode = (mode: "inline" | "fullscreen") => {
    const admittedMode = mode === "fullscreen" && !(active && canExpand) ? "inline" : mode;
    if (admittedMode !== snapshot.displayMode) publish({ ...snapshot, displayMode: admittedMode });
    void updateContext();
    return snapshot.displayMode;
  };
  const annotations = createInlineVisualizationAnnotations({
    allowed: allowAnnotations,
    globals: (command) => {
      annotationCommand = command;
      if (!connected || controller.signal.aborted) return;
      void connected.api.update({ visualizationAnnotation: command }).catch(() => undefined);
    },
    ...(input.widgetState
      ? {
          persist: (context) => {
            const parsed = parseCodexVisualizationInteractionState({
              modelContent: context ?? null,
            });
            return parsed.ok
              ? input.widgetState!.writeInteraction(parsed.state)
              : Promise.resolve(parsed);
          },
        }
      : {}),
    ...(input.onSubmitAnnotations
      ? {
          submit: async (message) => {
            if (controller.signal.aborted || !active || snapshot.displayMode !== "inline")
              throw new Error("The interactive response has ended");
            await input.onSubmitAnnotations!({
              ...message,
              sourceId: input.widgetState
                ? codexVisualizationStateEntryKey(input.widgetState.identity)
                : input.scopeId,
            });
          },
        }
      : {}),
  });
  annotations.setPresentation({ active, preview: false, ready: false });
  const imageCaptureInput = () => {
    if (
      controller.signal.aborted ||
      !active ||
      snapshot.status !== "ready" ||
      !connected?.initId ||
      !activeSandboxId ||
      !element.isConnected
    )
      throw new Error("The response image is unavailable");
    const bounds = webview.getBoundingClientRect();
    const captureRect = inlineVisualizationContentBounds(bounds, gutter);
    if (!captureRect) throw new Error("The response image is empty");
    return {
      sandboxId: activeSandboxId,
      initId: connected.initId,
      captureRect,
      viewportSize: { width: bounds.width, height: bounds.height },
    };
  };
  const resize = new ResizeObserver(() => {
    if (controller.signal.aborted) return;
    const nextWidth = inlineVisualizationContentWidth(element.clientWidth, gutter);
    if (nextWidth === contextWidth) return;
    contextWidth = nextWidth;
    void updateContext();
  });
  resize.observe(element);
  const stopThemeObserver = observeCodexDocumentAppearance(
    document,
    (records) => {
      const nextTheme = theme();
      const nextBodyStyle = bodyStyleVariables();
      const bodyLayoutOnly =
        nextBodyStyle === bodyStyleSnapshot &&
        nextTheme === styleTheme &&
        records.every(
          ({ target, attributeName }) => target === document.body && attributeName === "style",
        );
      bodyStyleSnapshot = nextBodyStyle;
      // Native drag cursors and selection guards do not change the widget's custom properties.
      if (bodyLayoutOnly) return;
      const nextStyle = readInlineVisualizationStyleVariables();
      if (
        nextTheme === styleTheme &&
        Object.keys(nextStyle).length === Object.keys(styleSnapshot).length &&
        Object.entries(nextStyle).every(([name, value]) => styleSnapshot[name] === value)
      )
        return;
      styleTheme = nextTheme;
      styleSnapshot = nextStyle;
      void updateContext();
    },
    { observeBody: true },
  );
  const onFailure = () => recover(new Error("This response couldn’t load"));
  const failureEvents = ["crashed", "did-fail-load", "render-process-gone"];
  const configureGuest = () => {
    webview.inert = false;
    webview.setAttribute("title", "Interactive response");
    webview.setAttribute("tabindex", "0");
    webview.className = "flex h-full min-h-0 w-full border-0 bg-transparent";
    failureEvents.forEach((name) => webview.addEventListener(name, onFailure));
  };
  const releaseConnectedGuest = () =>
    preparedLease
      ? preparedLease.dispose()
      : activeSandboxId && connected?.initId
        ? invokeRendererControl("codex:visualization:release", {
            sandboxId: activeSandboxId,
            initId: connected.initId,
          }).catch(() => undefined)
        : Promise.resolve();
  configureGuest();
  const start = async (attempt = 0): Promise<void> => {
    const attemptController = new AbortController();
    const signal = AbortSignal.any([controller.signal, attemptController.signal]);
    const downloadCapability = crypto.randomUUID();
    let preparedActivationPending = false;
    if (attempt > 0) annotations.resetDocument();
    recover = (error) => {
      if (signal.aborted || snapshot.status === "error") return;
      if (attempt > 0) {
        attemptController.abort();
        fail(error);
        return;
      }
      attemptController.abort();
      if (!preparedLease) connected?.dispose();
      failureEvents.forEach((name) => webview.removeEventListener(name, onFailure));
      webview.remove();
      const release = releaseConnectedGuest();
      connected = null;
      preparedLease = null;
      presentationRevision = 0;
      acknowledgedPresentation = null;
      presentationRequest = null;
      webview = document.createElement("webview");
      environmentReady = false;
      hasMeasurement = false;
      publish({
        ...snapshot,
        height: snapshot.height,
        fullscreenHeight: null,
        status: "loading",
        error: null,
      });
      configureGuest();
      void release;
      void start(1);
    };
    watchStartup();
    try {
      const locale = readInlineVisualizationLocale();
      const claimed = attempt === 0 && element.isConnected ? input.claimStandby?.(locale) : null;
      if (claimed && movePreparedGuest(claimed, element)) {
        failureEvents.forEach((name) => webview.removeEventListener(name, onFailure));
        webview = claimed.element;
        preparedLease = claimed;
        configureGuest();
      } else if (claimed) await claimed.dispose();
      const identity =
        preparedLease?.identity ??
        (await deriveMcpAppSandboxIdentity({
          locale,
          originScope: {
            kind: "inline_visualization",
            scopeId: attempt === 0 ? input.scopeId : `${input.scopeId}:retry`,
          },
          widgetDomain: null,
        }));
      if (signal.aborted) return;
      activeSandboxId = identity.sandboxId;
      if (!preparedLease) {
        webview.setAttribute("partition", identity.partition);
        element.append(webview);
      }
      const handlers = fenceHostHandlers(
        createInlineVisualizationHostHandlers({
          annotations: annotations.handleMessage,
          download: (value) =>
            createVisualizationDownloadHandler({
              capability: downloadCapability,
              signal: AbortSignal.any([signal, actionController.signal]),
              consumeGesture: () =>
                invokeRendererControl("codex:visualization:consume-gesture", {
                  sandboxId: identity.sandboxId,
                  initId: connected?.initId,
                }),
            })(value),

          fail: (error) => {
            if (snapshot.status !== "ready") fail(error);
          },
          height: (value) => {
            const height = parseInlineVisualizationHeight(value);
            if (height === null || !active) return;
            hasMeasurement = true;
            if (snapshot.displayMode === "fullscreen") {
              if (height !== snapshot.fullscreenHeight)
                publish({ ...snapshot, fullscreenHeight: height });
            } else {
              input.onInlineHeight?.(height);
              if (height !== snapshot.height) publish({ ...snapshot, height });
            }
            settleReady();
          },
          interact: input.onInteraction ?? (() => undefined),
          updateWidgetState: createInlineVisualizationStateUpdateHandler({
            owner: input.widgetState,
            widgetId,
            signal,
          }),
          mode: setDisplayMode,
          openExternal: async (href) => {
            if (input.allowInteractions === false) throw new Error("Interactions are disabled");
            if (!active) throw new Error("The interactive response is inactive");
            const actionSignal = actionController.signal;
            const isCurrent = () => !signal.aborted && !actionSignal.aborted && active;
            const destination = parseNodexDestination(href);
            const openNodexReference = destination ? input.readOpenNodexReference?.() : undefined;
            const allowed = await invokePlainCommand(openExternalCommand, {
              sandboxId: identity.sandboxId,
              initId: connected?.initId,
              href,
              ...(openNodexReference ? { openNodexInRenderer: true } : {}),
            });
            if (!allowed || !isCurrent()) return;
            if (destination && openNodexReference) {
              await openNodexReference(destination, isCurrent);
              return;
            }
            if (href.startsWith("nodex:")) return;
            const url = new URL(href);
            url.searchParams.delete("utm_source");
            await (input.openLink ?? openLink)({
              url: url.toString(),
              hostId: input.hostId,
              initiator: "inline_visualization",
              source: "manual",
            });
          },
          followUp: followUp
            ? (message) =>
                sendInlineVisualizationFollowUp({
                  message,
                  sourceId: input.scopeId,
                  signal: AbortSignal.any([signal, actionController.signal]),
                  consumeGesture: () =>
                    invokeRendererControl("codex:visualization:consume-gesture", {
                      sandboxId: identity.sandboxId,
                      initId: connected?.initId,
                    }),
                  review: input.reviewFollowUp ?? (async () => null),
                  send: followUp,
                })
            : undefined,
        }),
        signal,
      );
      preparedActivationPending = preparedLease !== null;
      const lease = preparedLease;
      const connection = lease
        ? await lease.activate({ handlers, signal })
        : await connectResponseGuest({
            expectedOrigin: identity.origin,
            expectedSandboxId: identity.sandboxId,
            signal,
            sourceUrl: identity.sourceUrl,
            webview,
            handlers,
          });
      if (signal.aborted) {
        if (lease) await lease.dispose();
        else connection.dispose();
        return;
      }
      connected = connection;
      if (preparedLease)
        presentationRevision = Math.max(
          presentationRevision,
          preparedLease.presentationRevision + 1,
        );
      await syncPresentation();
      if (signal.aborted) return;
      preparedActivationPending = false;
      await updateContext();
      if (signal.aborted) return;
      const [{ buildInlineVisualizationDocument }, savedState] = await Promise.all([
        import("./inline-visualization-document"),
        input.widgetState?.read(),
      ]);
      const widgetState = savedState ?? null;
      if (signal.aborted) return;
      await syncPresentation();
      if (signal.aborted) return;
      await connected.api.mount({
        html: buildInlineVisualizationDocument(input.html, {
          statePersistence: input.widgetState ? "host" : "none",
          downloadCapability,
          allowAnnotations,
          lockDocumentOverflow: input.variant === "live",
        }),
        widgetId,
        widgetState,
      });
      if (signal.aborted) return;
      environmentReady = true;
      settleReady();
    } catch (error) {
      if (signal.aborted) return;
      if (
        (asRecord(error)?.name === "TimeoutError" || preparedActivationPending) &&
        attempt === 0
      ) {
        recover(
          error instanceof Error ? error : new Error("The interactive response did not start"),
        );
        return;
      }
      fail(error);
    }
  };
  void start();
  return {
    element,
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setDisplayMode,
    annotations,
    setActive: (value) => {
      if (controller.signal.aborted || active === value) return;
      active = value;
      watchStartup();
      if (active) void updateContext();
      presentationRevision += 1;
      actionController.abort();
      if (active) actionController = new AbortController();
      element.inert = !active;
      if (!active) setDisplayMode("inline");
      void syncPresentation().catch(fail);
      annotations.setPresentation({
        active,
        preview: snapshot.displayMode === "fullscreen",
        ready: snapshot.status === "ready",
      });
    },
    captureImage: async () => {
      const signal = actionController.signal;
      const image = await invokeRendererQuery(
        "codex:visualization:capture-image",
        imageCaptureInput(),
      );
      if (signal.aborted) throw new Error("The response presentation has ended");
      return image;
    },
    copyAsImage: async () => {
      const signal = actionController.signal;
      await invokePlainCommand(copyImageCommand, imageCaptureInput());
      if (signal.aborted) throw new Error("The response presentation has ended");
    },
    dispose: () => {
      disposePromise ??= (async () => {
        const teardown = !preparedLease ? connected?.api.close().catch(() => undefined) : undefined;
        clearTimeout(deadline);
        controller.abort();
        actionController.abort();
        annotations.dispose();
        resize.disconnect();
        stopThemeObserver();
        cancelLocale();
        failureEvents.forEach((name) => webview.removeEventListener(name, onFailure));
        if (!preparedLease) connected?.dispose();
        // Detach the native guest before its ancestor; Main close is a fallback.
        webview.remove();
        element.remove();
        webview.removeAttribute("src");
        const release = releaseConnectedGuest();
        listeners.clear();
        // Teardown is best effort; it must never retain an interactive retired document.
        if (teardown) {
          let timer: ReturnType<typeof setTimeout> | undefined;
          await Promise.race([
            Promise.allSettled([teardown, release]),
            new Promise<void>((resolve) => {
              timer = setTimeout(resolve, 500);
            }),
          ]);
          if (timer) clearTimeout(timer);
          return;
        }
        await release;
      })();
      return disposePromise;
    },
  };
}
