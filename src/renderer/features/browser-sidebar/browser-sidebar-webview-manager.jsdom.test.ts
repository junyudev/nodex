import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import {
  BrowserSidebarRendererWebviewManager,
  type BrowserSidebarHostPresentation,
  type BrowserSidebarWebviewElement,
} from "./browser-sidebar-webview-manager";
import type { BrowserSidebarWebviewDestroyed } from "../../../shared/browser-sidebar";
import { parseBrowserSidebarHostRoutePartition } from "../../../shared/browser-sidebar";
import { APP_SHELL_BROWSER_WEBVIEW_LAYER_INDEX } from "../../lib/app-shell-layers";

let activeManagers: BrowserSidebarRendererWebviewManager[] = [];

afterEach(() => {
  for (const manager of activeManagers) manager.disposeAll();
  activeManagers = [];
  document.body.innerHTML = "";
  vi.useRealTimers();
  Object.defineProperty(window, "api", { configurable: true, value: undefined });
});

function createManager() {
  const manager = new BrowserSidebarRendererWebviewManager();
  activeManagers.push(manager);
  return manager;
}

const visibleBounds = { x: 10, y: 20, width: 320, height: 240 };
const shown = { bounds: visibleBounds, isVisible: true, shouldPaint: true, size: null };
const behind = { bounds: null, isVisible: false, shouldPaint: false, size: null };

const retainedClaim = {
  browserConversationId: "session-1",
  browserViewScopeId: "window-session-1",
  browserTabId: "browser-use:runtime-page",
  browserStorageId: "browser:use:browser-use:runtime-page",
  projectId: "alpha",
  hostKind: "retained" as const,
  registerTab: { initialUrl: "https://example.com" },
  presentation: { ...behind, shouldPaint: true },
  themeVariant: "dark" as const,
};

function installBrowserCommandHandler(
  handler: (command: Record<string, unknown>) => Promise<unknown> | unknown,
): void {
  Object.defineProperty(window, "api", {
    configurable: true,
    value: {
      invoke: async (_channel: string, command: Record<string, unknown>) => await handler(command),
    },
  });
}

async function settleHostReconciliation(): Promise<void> {
  for (let index = 0; index < 32; index += 1) await Promise.resolve();
}

function getManagerRoot(
  browserTabId = "tab-browser",
  browserConversationId?: string,
  browserViewScopeId?: string,
) {
  const conversationSelector =
    browserConversationId === undefined
      ? ""
      : `[data-browser-sidebar-conversation-id='${browserConversationId}']`;
  const scopeSelector =
    browserViewScopeId === undefined
      ? ""
      : `[data-browser-sidebar-view-scope-id='${browserViewScopeId}']`;
  return document.body.querySelector<HTMLElement>(
    `[data-browser-sidebar-webview-manager-root]${conversationSelector}${scopeSelector}[data-browser-sidebar-browser-tab-id='${browserTabId}']`,
  );
}

describe("BrowserSidebarRendererWebviewManager", () => {
  test("retries a rejected host registration without another lease update", async () => {
    vi.useFakeTimers();
    const commands: Record<string, unknown>[] = [];
    let registrationAttempts = 0;
    installBrowserCommandHandler((command) => {
      commands.push(command);
      if (command.type !== "register-host") return { ok: true };
      registrationAttempts += 1;
      return registrationAttempts === 1
        ? { ok: false, message: "renderer session is settling" }
        : { ok: true };
    });
    const manager = createManager();

    manager.claimHost(retainedClaim);
    await settleHostReconciliation();

    expect(registrationAttempts).toBe(1);
    expect(getManagerRoot(retainedClaim.browserTabId)).toBeNull();

    await vi.advanceTimersByTimeAsync(100);
    await settleHostReconciliation();

    expect(registrationAttempts).toBe(2);
    expect(getManagerRoot(retainedClaim.browserTabId)).not.toBeNull();
    expect(commands.filter((command) => command.type === "sync-host")).toHaveLength(1);
  });

  test("backs off after a transport rejection instead of spinning", async () => {
    vi.useFakeTimers();
    let registrationAttempts = 0;
    installBrowserCommandHandler((command) => {
      if (command.type !== "register-host") return { ok: true };
      registrationAttempts += 1;
      throw new Error("preload bridge is restarting");
    });
    const manager = createManager();

    manager.claimHost(retainedClaim);
    await settleHostReconciliation();
    await vi.advanceTimersByTimeAsync(49);
    await settleHostReconciliation();
    expect(registrationAttempts).toBe(1);

    await vi.advanceTimersByTimeAsync(1);
    await settleHostReconciliation();
    expect(registrationAttempts).toBe(2);

    await vi.advanceTimersByTimeAsync(99);
    await settleHostReconciliation();
    expect(registrationAttempts).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    await settleHostReconciliation();
    expect(registrationAttempts).toBe(3);
  });

  test("re-registers a claimed host with fresh generations after Main destroys its guest", async () => {
    const commands: Record<string, unknown>[] = [];
    installBrowserCommandHandler((command) => {
      commands.push(command);
      return { ok: true };
    });
    const manager = createManager();
    const lease = manager.claimHost(retainedClaim);
    await settleHostReconciliation();
    const originalWebview = getManagerRoot(retainedClaim.browserTabId)?.querySelector("webview");
    const firstRegistration = commands.find((command) => command.type === "register-host");
    if (!firstRegistration) throw new Error("Expected initial host registration");

    manager.destroyWebviewAtHostRequest(
      {
        browserConversationId: retainedClaim.browserConversationId,
        browserViewScopeId: retainedClaim.browserViewScopeId,
        browserTabId: retainedClaim.browserTabId,
        mountGeneration: firstRegistration.mountGeneration as number,
        reason: "reset",
        teardownId: "reset-1",
      },
      () => undefined,
    );
    expect(getManagerRoot(retainedClaim.browserTabId)).toBeNull();

    lease.update({
      ...retainedClaim,
      registerTab: { ...retainedClaim.registerTab, title: "Navigated again" },
    });
    await settleHostReconciliation();

    const registrations = commands.filter((command) => command.type === "register-host");
    expect(registrations).toHaveLength(2);
    expect(registrations[1]?.hostGeneration).toBe(2);
    expect(registrations[1]?.mountGeneration).toBe(2);
    expect(getManagerRoot(retainedClaim.browserTabId)?.querySelector("webview")).not.toBe(
      originalWebview,
    );
  });

  test("follows and leaves its closing panel while Main is still answering", async () => {
    let answer: (() => void) | null = null;
    let stalled = false;
    installBrowserCommandHandler((command) =>
      stalled && command.type === "sync-host"
        ? new Promise((resolve) => {
            answer = () => resolve({ ok: true });
          })
        : { ok: true },
    );
    const manager = createManager();
    const claim = {
      ...retainedClaim,
      browserTabId: "tab-browser",
      hostKind: "panel" as const,
      presentation: shown,
    };
    const lease = manager.claimHost(claim);
    await settleHostReconciliation();
    const root = getManagerRoot();
    expect(root?.style.clipPath).toBe("");

    stalled = true;
    for (const clippedPx of [80, 200]) {
      lease.update({
        ...claim,
        presentation: {
          ...claim.presentation,
          clip: {
            ...visibleBounds,
            x: visibleBounds.x + clippedPx,
            width: visibleBounds.width - clippedPx,
          },
          opacity: 1 - clippedPx / visibleBounds.width,
        },
      });
      await settleHostReconciliation();
    }
    expect(answer).not.toBeNull();
    expect(root?.style.width).toBe("320px");
    expect(root?.style.clipPath).toBe("inset(0px 0px 0px 200px)");
    expect(root?.style.opacity).toBe("0.375");

    lease.release();
    await settleHostReconciliation();
    expect(root?.getAttribute("data-browser-sidebar-webview-visible")).toBe("false");
    expect(root?.style.visibility).toBe("hidden");
  });

  test("never shows a page whose panel closed while Main was registering it", async () => {
    let register: (() => void) | null = null;
    installBrowserCommandHandler((command) =>
      command.type === "register-host"
        ? new Promise((resolve) => {
            register = () => resolve({ ok: true });
          })
        : { ok: true },
    );
    const manager = createManager();
    const lease = manager.claimHost({
      ...retainedClaim,
      hostKind: "panel",
      presentation: shown,
    });
    await settleHostReconciliation();
    lease.release();
    expect(register).not.toBeNull();
    (register as (() => void) | null)?.();
    await settleHostReconciliation();
    expect(
      getManagerRoot(retainedClaim.browserTabId)?.getAttribute(
        "data-browser-sidebar-webview-visible",
      ),
    ).toBe("false");
  });

  test("gives a page the keyboard once it shows and runs, unless the person has moved on", async () => {
    installBrowserCommandHandler(() => ({ ok: true }));
    const manager = createManager();
    const composer = document.body.appendChild(document.createElement("textarea"));
    const makePage = async (browserTabId: string) => {
      manager.claimHost({
        ...retainedClaim,
        browserTabId,
        hostKind: "panel",
        presentation: shown,
      });
      await settleHostReconciliation();
      const page = getManagerRoot(browserTabId)?.querySelector<HTMLElement>("webview");
      if (!page) throw new Error("Expected a page");
      page.tabIndex = -1;
      return page;
    };

    manager.focusPage({ ...retainedClaim, browserTabId: "wanted" });
    const wanted = await makePage("wanted");
    expect(document.activeElement).toBe(document.body);
    wanted.dispatchEvent(new Event("dom-ready"));
    expect(document.activeElement).toBe(wanted);

    manager.focusPage({ ...retainedClaim, browserTabId: "left-behind" });
    const leftBehind = await makePage("left-behind");
    composer.focus();
    leftBehind.dispatchEvent(new Event("dom-ready"));
    expect(document.activeElement).toBe(composer);

    // A page that is already there takes it at once.
    manager.focusPage({ ...retainedClaim, browserTabId: "wanted" });
    expect(document.activeElement).toBe(wanted);
  });

  test("takes the keyboard from a page that is out of sight until it shows again", async () => {
    installBrowserCommandHandler(() => ({ ok: true }));
    const manager = createManager();
    const composer = document.body.appendChild(document.createElement("textarea"));
    const claim = { ...retainedClaim, hostKind: "panel" as const };
    const lease = manager.claimHost({ ...claim, presentation: shown });
    await settleHostReconciliation();
    const page = getManagerRoot(retainedClaim.browserTabId)?.querySelector<HTMLElement>("webview");
    if (!page) throw new Error("Expected a page");
    page.tabIndex = -1;
    page.dispatchEvent(new Event("dom-ready"));
    page.focus();

    const present = async (presentation: BrowserSidebarHostPresentation) => {
      lease.update({ ...claim, presentation });
      await settleHostReconciliation();
    };

    // On its way to another group, and then behind another tab while the person writes a message.
    await present(behind);
    expect(document.activeElement).toBe(document.body);
    await present(shown);
    expect(document.activeElement).toBe(page);

    await present(behind);
    composer.focus();
    await present(shown);
    expect(document.activeElement).toBe(composer);
  });

  test("partitions equal browser tab ids by window view scope", () => {
    const manager = createManager();
    const browserTabId = "browser:shared";
    const firstIdentity = {
      browserConversationId: "conversation/one",
      browserViewScopeId: "window-session-1",
      browserTabId,
    } as const;
    const secondIdentity = {
      browserConversationId: "conversation/one",
      browserViewScopeId: "window-session-2",
      browserTabId,
    } as const;

    const firstGeneration = manager.claimMountGeneration();
    const secondGeneration = manager.claimMountGeneration();
    manager.syncWebview({
      ...firstIdentity,
      hostKind: "background",
      presentation: behind,
      mountGeneration: firstGeneration,
    });
    manager.syncWebview({
      ...secondIdentity,
      hostKind: "background",
      presentation: behind,
      mountGeneration: secondGeneration,
    });

    const firstRoot = getManagerRoot(
      browserTabId,
      firstIdentity.browserConversationId,
      firstIdentity.browserViewScopeId,
    );
    const secondRoot = getManagerRoot(
      browserTabId,
      secondIdentity.browserConversationId,
      secondIdentity.browserViewScopeId,
    );
    expect(firstRoot === secondRoot).toBe(false);
    expect(
      parseBrowserSidebarHostRoutePartition(
        firstRoot?.querySelector("webview")?.getAttribute("partition"),
      ),
    ).toMatchObject(firstIdentity);
    expect(
      parseBrowserSidebarHostRoutePartition(
        secondRoot?.querySelector("webview")?.getAttribute("partition"),
      ),
    ).toMatchObject(secondIdentity);
  });

  test("keeps one connected guest when a retained Browser Use page becomes the visible panel", () => {
    const manager = createManager();
    const identity = {
      browserConversationId: "session-1",
      browserViewScopeId: "window-session-1",
      browserTabId: "browser-use:runtime-page",
    } as const;
    const retainedGeneration = manager.claimMountGeneration();
    manager.syncWebview({
      ...identity,
      hostKind: "retained",
      presentation: { ...behind, shouldPaint: true },
      mountGeneration: retainedGeneration,
    });

    const retainedRoot = getManagerRoot(identity.browserTabId);
    const retainedWebview = retainedRoot?.querySelector("webview");
    const retainedCursorHost = retainedRoot?.querySelector(
      "[data-browser-sidebar-page-overlay-host]",
    );
    const stableParent = retainedRoot?.parentElement;

    const panelGeneration = manager.claimMountGeneration();
    manager.syncWebview({
      ...identity,
      hostKind: "panel",
      presentation: shown,
      mountGeneration: panelGeneration,
    });

    const panelRoot = getManagerRoot(identity.browserTabId);
    expect(panelRoot).toBe(retainedRoot);
    expect(panelRoot?.parentElement).toBe(stableParent);
    expect(panelRoot?.parentElement).toBe(document.body);
    expect(panelRoot?.querySelector("webview")).toBe(retainedWebview);
    expect(panelRoot?.querySelector("[data-browser-sidebar-page-overlay-host]")).toBe(
      retainedCursorHost,
    );
    expect((retainedWebview as HTMLElement).isConnected).toBe(true);
    expect(panelRoot?.getAttribute("data-browser-sidebar-webview-host-kind")).toBe("panel");
    expect(panelRoot?.style.zIndex).toBe(String(APP_SHELL_BROWSER_WEBVIEW_LAYER_INDEX));
  });

  test("keeps a page's size when it goes behind, and scales a set size to the page's place", () => {
    const manager = createManager();
    const sync = (presentation: BrowserSidebarHostPresentation) =>
      manager.syncWebview({
        ...retainedClaim,
        browserTabId: "tab-browser",
        hostKind: "panel",
        mountGeneration: manager.claimMountGeneration(),
        presentation,
      });
    sync(shown);
    const root = getManagerRoot();
    const webview = root?.querySelector<HTMLElement>("webview");
    if (!root || !webview) throw new Error("Expected a page");
    const place = () => [root.style.left, root.style.width, root.style.height];
    const page = () => [webview.style.width, webview.style.height, webview.style.transform];
    expect(page()).toEqual(["100%", "100%", ""]);

    // Laid out at any other size, it would come back scrolled to another place.
    sync(behind);
    expect(place()).toEqual(["-10000px", "320px", "240px"]);

    const size = { width: 1_280, height: 960 };
    sync({ ...shown, size });
    expect(place()).toEqual(["10px", "320px", "240px"]);
    expect(page()).toEqual(["1280px", "960px", "scale(0.25)"]);

    sync({ ...behind, size });
    expect(place()).toEqual(["-10000px", "1280px", "960px"]);
    expect(page()).toEqual(["100%", "100%", ""]);
  });

  describe("while a picture is taken of a page", () => {
    const identity = {
      browserConversationId: "session-1",
      browserViewScopeId: "window-session-1",
      browserTabId: "tab-browser",
    } as const;
    const picture = { ...identity, pictureId: "picture-1" };
    const hold = { still: new Uint8Array([1]) };

    /** A page shown at a quarter of its size, and a still that is ready once `decode` is called. */
    const showPage = () => {
      const answers: Record<string, unknown>[] = [];
      installBrowserCommandHandler((command) => {
        answers.push(command);
        return { ok: true };
      });
      let decode = () => {};
      const decoded = new Promise<void>((resolve) => {
        decode = resolve;
      });
      URL.createObjectURL = () => "blob:still";
      URL.revokeObjectURL = () => undefined;
      HTMLImageElement.prototype.decode = () => decoded;
      const manager = createManager();
      manager.syncWebview({
        ...identity,
        hostKind: "panel",
        presentation: { ...shown, size: { width: 1_280, height: 960 } },
        mountGeneration: manager.claimMountGeneration(),
      });
      const root = getManagerRoot()!;
      const page = root.querySelector<HTMLElement>("webview")!;
      return {
        answers,
        decode,
        manager,
        look: () => [[...root.children].map((child) => child.localName), page.style.transform],
      };
    };
    const asShown = [["webview", "div"], "scale(0.25)"];

    test("draws it in its own size behind a still, and puts it back", async () => {
      const { answers, decode, look, manager } = showPage();
      const drawn = manager.drawForPicture({ ...picture, hold });
      expect(look()).toEqual(asShown);
      decode();
      await drawn;
      expect(look()).toEqual([["webview", "img", "div"], ""]);
      expect(answers).toEqual([
        {
          type: "page-picture-ready",
          ...picture,
          pageSize: { width: 1_280, height: 960 },
          drawnSize: { width: 1_280, height: 960 },
        },
      ]);
      await manager.drawForPicture({ ...picture, hold: null });
      expect(look()).toEqual(asShown);
    });

    test("leaves it alone when the picture is over before its still is ready", async () => {
      const { answers, decode, look, manager } = showPage();
      const drawn = manager.drawForPicture({ ...picture, hold });
      await manager.drawForPicture({ ...picture, hold: null });
      decode();
      await drawn;
      expect(look()).toEqual(asShown);
      expect(answers).toEqual([]);
    });
  });

  test("does not destroy the current visible host for a stale non-close generation request", () => {
    const manager = createManager();
    const destroyed: BrowserSidebarWebviewDestroyed[] = [];

    const firstGeneration = manager.claimMountGeneration();
    manager.syncWebview({
      browserConversationId: "session-1",
      browserViewScopeId: "window-session-1",
      browserTabId: "tab-browser",
      hostKind: "panel",
      presentation: shown,
      mountGeneration: firstGeneration,
    });
    const secondGeneration = manager.claimMountGeneration();
    manager.syncWebview({
      browserConversationId: "session-1",
      browserViewScopeId: "window-session-1",
      browserTabId: "tab-browser",
      hostKind: "panel",
      presentation: shown,
      mountGeneration: secondGeneration,
    });

    manager.destroyWebviewAtHostRequest(
      {
        browserConversationId: "session-1",
        browserViewScopeId: "window-session-1",
        browserTabId: "tab-browser",
        mountGeneration: firstGeneration,
        reason: "unmounted",
        teardownId: "stale",
      },
      (event) => destroyed.push(event),
    );

    expect(getManagerRoot()?.querySelector("webview") !== null).toBe(true);
    expect(destroyed.length).toBe(1);
    expect(destroyed[0]?.mountGeneration).toBe(firstGeneration);
  });

  test("preserves one navigated guest across visible A to hidden B to visible A claims", () => {
    const manager = createManager();

    const firstGeneration = manager.claimMountGeneration();
    manager.syncWebview({
      browserConversationId: "session-1",
      browserViewScopeId: "window-session-1",
      browserTabId: "tab-browser",
      hostKind: "panel",
      presentation: shown,
      mountGeneration: firstGeneration,
    });
    const root = getManagerRoot();
    const webview = root?.querySelector("webview");
    const originalParent = webview?.parentElement;
    expect(webview !== null).toBe(true);
    (webview as BrowserSidebarWebviewElement).getURL = () => "https://example.com/navigated";

    const secondGeneration = manager.claimMountGeneration();
    manager.syncWebview({
      browserConversationId: "session-1",
      browserViewScopeId: "window-session-1",
      browserTabId: "tab-browser",
      hostKind: "background",
      presentation: behind,
      mountGeneration: secondGeneration,
    });

    expect(getManagerRoot() === root).toBe(true);
    expect(webview?.parentElement === originalParent).toBe(true);

    const thirdGeneration = manager.claimMountGeneration();
    manager.syncWebview({
      browserConversationId: "session-1",
      browserViewScopeId: "window-session-1",
      browserTabId: "tab-browser",
      hostKind: "panel",
      presentation: shown,
      mountGeneration: thirdGeneration,
    });

    expect(getManagerRoot() === root).toBe(true);
    expect(root?.querySelector("webview") === webview).toBe(true);
    expect((webview as BrowserSidebarWebviewElement).getURL?.()).toBe(
      "https://example.com/navigated",
    );
  });

  test("destroys an explicitly closed runtime host at most once", () => {
    const manager = createManager();
    const identity = {
      browserConversationId: "session-1",
      browserViewScopeId: "window-session-1",
      browserTabId: "tab-browser",
    } as const;
    const mountGeneration = manager.claimMountGeneration();
    manager.syncWebview({
      ...identity,
      hostKind: "panel",
      presentation: shown,
      mountGeneration,
    });
    const root = getManagerRoot();
    if (!root) throw new Error("Expected managed Browser host");
    const remove = root.remove.bind(root);
    let removeCount = 0;
    root.remove = () => {
      removeCount += 1;
      remove();
    };
    const request = {
      ...identity,
      mountGeneration,
      reason: "closed",
      teardownId: "explicit-close",
    } as const;

    manager.destroyWebviewAtHostRequest(request, () => undefined);
    manager.destroyWebviewAtHostRequest(request, () => undefined);

    expect(removeCount).toBe(1);
    expect(root.isConnected).toBe(false);
  });
});
