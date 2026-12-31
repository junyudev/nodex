import { afterEach, beforeAll, beforeEach, describe, expect, vi, test } from "vite-plus/test";
import { act, fireEvent, waitFor } from "@testing-library/react";
import { useLayoutEffect } from "react";
import type { BrowserAnnotatingState } from "../../../shared/browser-annotation";
import {
  type BrowserSidebarBrowserUseStateSnapshot,
  type BrowserSidebarFindState,
  type BrowserUseCursorState,
  type BrowserUseTabState,
} from "../../../shared/browser-sidebar";
import {
  ContentSearchProvider,
  useContentSearch,
  type ContentSearchController,
} from "@/features/content-search/content-search-context";
import { DEFAULT_BROWSER_DEVICE_TOOLBAR } from "../../../shared/browser/browser-page-viewport";
import type { WorkbenchTabProjection } from "@/lib/types";
import type { WorkbenchSessionRenderProjection } from "@/lib/workbench-session-presentation";
import { makeBrowserPageFixture } from "../../test/browser-page-fixture";
import { renderWithAppMaitai as render } from "../../test/app-maitai";
import { settleAsyncRender } from "../../test/dom";
import { keydownForChord } from "../../test/workbench-chords";
import { browserSidebarRendererWebviewManager } from "./browser-sidebar-webview-manager";
import { openLink } from "@/lib/link-opening";
import { workbenchPanelContainsFocus } from "@/lib/workbench-focus-landing";
import { resolveFocusedPanelTabCycleScope } from "@/lib/workbench-panel-shortcut-scope";

let BrowserSidebarPanel: (typeof import("./browser-sidebar-panel"))["BrowserSidebarPanel"];
let invokeCalls: unknown[][] = [];
let apiListeners = new Map<string, Set<(payload: unknown) => void>>();
/** What the answer to a tab's registration waits for. */
let registration = Promise.resolve();

const answerInvoke = async (channel: string, ...args: unknown[]) => {
  invokeCalls.push([channel, ...args]);
  if (channel === "browser-downloads-list") return { downloads: [] };
  if ((args[0] as { type?: string } | undefined)?.type === "register-tab") await registration;
  return { ok: true };
};

vi.mock("@/lib/link-opening", () => ({
  openLink: vi.fn(async () => true),
}));

vi.mock("@/lib/api", () => ({
  invoke: (channel: string, ...args: unknown[]) => answerInvoke(channel, ...args),
  subscribeProjectSessionChanges: () => () => undefined,
  subscribeProjectChanges: () => () => undefined,
  subscribeCodexHostMessages: () => () => undefined,
  subscribeDesktopNotificationActions: () => () => undefined,
  subscribeAppUpdateStatus: () => () => undefined,
  getWindowFocusState: async () => true,
  subscribeWindowFocusChanges: () => () => undefined,
}));

vi.mock("@/lib/use-theme", () => ({
  useTheme: () => ({
    theme: "dark",
    resolved: "dark",
    setTheme: () => undefined,
  }),
}));

beforeAll(async () => {
  const module = await import("./browser-sidebar-panel");
  BrowserSidebarPanel = module.BrowserSidebarPanel;
});

beforeEach(() => {
  invokeCalls = [];
  registration = Promise.resolve();
  vi.mocked(openLink).mockClear();
  apiListeners = new Map();
  Object.defineProperty(window, "api", {
    configurable: true,
    value: {
      invoke: answerInvoke,
      on: (channel: string, listener: (payload: unknown) => void) => {
        const listeners = apiListeners.get(channel) ?? new Set();
        listeners.add(listener);
        apiListeners.set(channel, listeners);
        return () => {
          listeners.delete(listener);
        };
      },
    },
  });
});

afterEach(async () => {
  await act(async () => {
    browserSidebarRendererWebviewManager.disposeAll();
    await Promise.resolve();
  });
});

describe("BrowserSidebarPanel chrome", () => {
  test.each(["file:///tmp/page.html", "data:text/html,hello"])(
    "preserves the trusted initial URL %s when registering the tab",
    async (url) => {
      const tab = { ...loadedBrowserTab, config: { ...loadedBrowserTab.config, url } };
      const view = render(
        <BrowserSidebarPanel
          tab={tab}
          activeSession={{ ...activeSession, tabs: [tab] }}
          browserViewScopeId="window-session-1"
          isVisible
          onRefreshSessions={async () => []}
        />,
      );
      await settleAsyncRender();

      const input = view.getByPlaceholderText("Search or enter a URL") as HTMLInputElement;
      expect(input.value).toBe(url);
      expect(readBrowserCommandCalls("register-tab")).toEqual([
        expect.objectContaining({ initialUrl: url }),
      ]);
    },
  );

  test("does not close the browser guest when the React panel unmounts", async () => {
    const view = render(
      <BrowserSidebarPanel
        tab={loadedBrowserTab}
        activeSession={{ ...activeSession, tabs: [loadedBrowserTab] }}
        browserViewScopeId="window-session-1"
        isVisible
        onRefreshSessions={async () => [{ ...activeSession, tabs: [loadedBrowserTab] }]}
      />,
    );

    await settleAsyncRender();
    view.unmount();
    await settleAsyncRender();

    const commandTypes = invokeCalls
      .filter((call) => call[0] === "browser-sidebar-command")
      .map((call) => (call[1] as { type?: string } | undefined)?.type)
      .join(",");
    expect(commandTypes.includes("unregister-tab")).toBe(false);
    expect(commandTypes.includes("close-tab")).toBe(false);
  });

  test("opens only an address that was typed, and only once, wherever the page goes meanwhile", async () => {
    const view = render(
      <BrowserSidebarPanel
        tab={loadedBrowserTab}
        activeSession={{ ...activeSession, tabs: [loadedBrowserTab] }}
        browserViewScopeId="window-session-1"
        isVisible
        onRefreshSessions={async () => []}
      />,
    );
    await settleAsyncRender();
    const input = view.getByPlaceholderText("Search or enter a URL") as HTMLInputElement;
    const pageGoesTo = (url: string) =>
      emitApiEvent("browser-sidebar-state", {
        tabs: [makeBrowserPageFixture({ browserViewScopeId: "window-session-1", url })],
      });
    const openedAddresses = () =>
      readBrowserCommandCalls("navigate").map((command) => (command as { url: string }).url);

    await act(async () => input.focus());
    await pageGoesTo("https://www.moved.example/by-itself");
    expect(input.value).toBe("moved.example/by-itself");
    await act(async () => input.blur());
    expect(openedAddresses()).toEqual([]);

    await act(async () => {
      input.focus();
      fireEvent.change(input, { target: { value: "example.org" } });
    });
    await pageGoesTo("https://www.moved.example/again");
    expect(input.value).toBe("example.org");
    await act(async () => fireEvent.submit(input.closest("form")!));
    expect(document.activeElement).not.toBe(input);
    await pageGoesTo("https://www.example.org/en/welcome");
    expect(input.value).toBe("example.org/en/welcome");
    await act(async () => {
      input.focus();
      input.blur();
    });
    expect(openedAddresses()).toEqual(["https://example.org"]);
  });

  test("Find asks a page once for each query, as soon as the page can be asked", async () => {
    let find!: ContentSearchController;
    let register = () => undefined as void;
    registration = new Promise((resolve) => {
      register = resolve;
    });
    function ReadFind() {
      const current = useContentSearch();
      useLayoutEffect(() => {
        find = current;
      }, [current]);
      return null;
    }
    render(
      <ContentSearchProvider>
        <ReadFind />
        <BrowserSidebarPanel
          tab={loadedBrowserTab}
          activeSession={{ ...activeSession, tabs: [loadedBrowserTab] }}
          activeForContentSearch
          browserViewScopeId="window-session-1"
          isVisible
          onRefreshSessions={async () => []}
        />
      </ContentSearchProvider>,
    );
    await settleAsyncRender();
    const pageReports = (findState: BrowserSidebarFindState) =>
      emitApiEvent("browser-sidebar-state", { tabs: [makeBrowserPageFixture({ findState })] });
    const asked = () => readBrowserCommandCalls("set-find-query").map(({ query }) => query);

    await act(async () => find.requestOpen({ query: "needle" }));
    expect(find.state.domain).toBe("browser");
    expect(find.resultLabel).toBe("Searching…");
    expect(asked()).toEqual([]);
    await act(async () => register());
    expect(asked()).toEqual(["needle"]);
    await pageReports({ query: "needle", activeMatchOrdinal: null, matchCount: null });
    await pageReports({ query: "needle", activeMatchOrdinal: 1, matchCount: 3 });
    expect(find.resultLabel).toBe("1 / 3 results");
    expect(asked()).toEqual(["needle"]);

    // What the page found for the earlier words is no answer to these.
    await act(async () => find.setQuery("needles"));
    expect(find.resultLabel).toBe("Searching…");
    await pageReports({ query: "needles", activeMatchOrdinal: 0, matchCount: 0 });
    expect(find.resultLabel).toBe("No results");
    expect(asked()).toEqual(["needle", "needles"]);

    expect(readBrowserCommandCalls("close-find")).toHaveLength(0);
    await act(async () => find.close());
    expect(readBrowserCommandCalls("close-find")).toHaveLength(1);
  });

  test("accepts browser events only for the complete Window Session tab identity", async () => {
    const view = render(
      <BrowserSidebarPanel
        tab={loadedBrowserTab}
        activeSession={{ ...activeSession, tabs: [loadedBrowserTab] }}
        browserViewScopeId="window-session-1"
        isVisible
        onRefreshSessions={async () => [{ ...activeSession, tabs: [loadedBrowserTab] }]}
      />,
    );
    await settleAsyncRender();

    const addressInput = view.container.querySelector<HTMLInputElement>(
      "[data-browser-sidebar-address-input='true']",
    );
    if (!addressInput) throw new Error("Expected Browser address input");
    const initialAddress = addressInput.value;
    const showsAgentCursor = () =>
      Number(view.getByTestId("browser-agent-cursor").style.opacity) > 0;

    await emitApiEvent("browser-sidebar-state", {
      tabs: [
        makeBrowserPageFixture({
          browserViewScopeId: "window-session-2",
          url: "https://wrong-window.example/",
          isLoading: true,
        }),
      ],
    });

    expect(addressInput.value).toBe(initialAddress);
    expect(view.queryByLabelText("Stop") === null).toBe(true);

    await emitApiEvent("browser-sidebar-state", {
      tabs: [
        makeBrowserPageFixture({
          browserViewScopeId: "window-session-1",
          url: "https://exact-window.example/",
          isLoading: true,
        }),
      ],
    });

    expect(addressInput.value).toBe("exact-window.example");
    expect(view.queryByLabelText("Stop") === null).toBe(false);

    await emitApiEvent(
      "browser-sidebar-browser-use-state",
      makeBrowserUseStateSnapshot({
        scopeId: "window-session-2",
        activeScopeId: "window-session-1",
        title: "Wrong window agent",
        cursorVisible: true,
      }),
    );
    await emitApiEvent(
      "browser-sidebar-browser-use-cursor-state",
      makeBrowserUseCursor("window-session-2", { visible: true }),
    );
    expect(showsAgentCursor()).toBe(false);
    expect(view.queryByText("Wrong window agent") === null).toBe(true);

    await emitApiEvent(
      "browser-sidebar-browser-use-state",
      makeBrowserUseStateSnapshot({
        scopeId: "window-session-1",
        activeScopeId: "window-session-1",
        title: "Exact window agent",
        cursorVisible: true,
      }),
    );

    expect(showsAgentCursor()).toBe(true);
    expect(view.queryByText("Exact window agent") === null).toBe(true);

    await emitApiEvent("browser-sidebar-browser-use-state", {
      tabs: [],
      activeBrowserTabIdsByConversationScope: {
        "session-1\0window-session-1": "tab-browser",
      },
      cursors: [],
    } satisfies BrowserSidebarBrowserUseStateSnapshot);

    await waitFor(() => expect(showsAgentCursor()).toBe(false));

    await emitApiEvent(
      "browser-sidebar-browser-use-cursor-state",
      makeBrowserUseCursor("window-session-1", { visible: true }),
    );

    expect(showsAgentCursor()).toBe(false);
  });

  test("remounts the visible panel without recreating or reparenting the webview", async () => {
    const first = render(
      <BrowserSidebarPanel
        tab={loadedBrowserTab}
        activeSession={{ ...activeSession, tabs: [loadedBrowserTab] }}
        browserViewScopeId="window-session-1"
        isVisible
        onRefreshSessions={async () => [{ ...activeSession, tabs: [loadedBrowserTab] }]}
      />,
    );
    await settleAsyncRender();
    const firstRoot = document.body.querySelector("[data-browser-sidebar-webview-manager-root]");
    const firstWebview = firstRoot?.querySelector("webview");
    const firstParent = firstWebview?.parentElement;

    first.unmount();
    await settleAsyncRender();

    const second = render(
      <BrowserSidebarPanel
        tab={loadedBrowserTab}
        activeSession={{ ...activeSession, tabs: [loadedBrowserTab] }}
        browserViewScopeId="window-session-1"
        isVisible
        onRefreshSessions={async () => [{ ...activeSession, tabs: [loadedBrowserTab] }]}
      />,
    );
    await settleAsyncRender();
    const secondRoot = document.body.querySelector("[data-browser-sidebar-webview-manager-root]");
    const secondWebview = secondRoot?.querySelector("webview");

    expect(secondRoot === firstRoot).toBe(true);
    expect(secondWebview === firstWebview).toBe(true);
    expect(secondWebview?.parentElement === firstParent).toBe(true);
    second.unmount();
  });

  test("a page that has the keyboard is in the panel group that shows it", async () => {
    const view = render(
      <section data-app-shell-focus-area="right-panel">
        <div data-panel-group-leaf-id="second">
          <BrowserSidebarPanel
            tab={loadedBrowserTab}
            activeSession={{ ...activeSession, tabs: [loadedBrowserTab] }}
            browserViewScopeId="window-session-1"
            isVisible
            onRefreshSessions={async () => []}
          />
        </div>
      </section>,
    );
    await settleAsyncRender();

    const page = document.querySelector("webview") as HTMLElement;
    expect(view.container.contains(page)).toBe(false);
    expect(resolveFocusedPanelTabCycleScope(page)).toEqual({ panelId: "right", leafId: "second" });
    expect(workbenchPanelContainsFocus("right", page)).toBe(true);
    expect(workbenchPanelContainsFocus("bottom", page)).toBe(false);
    view.unmount();
  });

  test("Reload loads the page again from wherever in its panel group the keyboard is", async () => {
    const view = render(
      <>
        <textarea aria-label="Message" />
        <section data-app-shell-focus-area="right-panel">
          <div data-panel-group-leaf-id="second">
            <button type="button">Tab</button>
          </div>
          <div data-panel-group-leaf-id="second">
            <BrowserSidebarPanel
              tab={loadedBrowserTab}
              activeSession={{ ...activeSession, tabs: [loadedBrowserTab] }}
              browserViewScopeId="window-session-1"
              isVisible
              onRefreshSessions={async () => []}
            />
          </div>
        </section>
      </>,
    );
    await settleAsyncRender();
    const press = async (focused: HTMLElement, chord: string) => {
      const event = new KeyboardEvent("keydown", keydownForChord(chord));
      await act(async () => void focused.dispatchEvent(event));
      const ignored = readBrowserCommandCalls("reload").map((command) => command.ignoreCache);
      invokeCalls = [];
      return { claimed: event.defaultPrevented, ignored };
    };

    const tab = view.getByRole("button", { name: "Tab" });
    const address = view.getByPlaceholderText("Search or enter a URL");
    expect(await press(tab, "CmdOrCtrl+R")).toEqual({ claimed: true, ignored: [false] });
    expect(await press(address, "CmdOrCtrl+Shift+R")).toEqual({ claimed: true, ignored: [true] });
    // Anywhere else it is the window's.
    expect(await press(view.getByRole("textbox", { name: "Message" }), "CmdOrCtrl+R")).toEqual({
      claimed: false,
      ignored: [],
    });
    view.unmount();
  });

  test("a note borrows the keyboard from its page, unless someone types elsewhere", async () => {
    const panel = (visible: boolean) => (
      <>
        <textarea aria-label="Message" />
        {visible && (
          <BrowserSidebarPanel
            tab={loadedBrowserTab}
            activeSession={{ ...activeSession, tabs: [loadedBrowserTab] }}
            browserViewScopeId="window-session-1"
            isVisible
            onRefreshSessions={async () => []}
          />
        )}
      </>
    );
    const view = render(panel(true));
    await settleAsyncRender();
    await givePageRoom(view.container);
    const page = document.querySelector<HTMLElement>("webview")!;
    page.tabIndex = -1;
    await act(async () => void page.dispatchEvent(new Event("dom-ready")));
    const { url } = loadedBrowserTab.config;
    const showPage = (state: Parameters<typeof makeBrowserPageFixture>[0]) =>
      emitApiEvent("browser-sidebar-state", {
        tabs: [makeBrowserPageFixture({ interactionMode: "comment", url, ...state })],
      });
    const pickTarget = async () => {
      const sessionId = readBrowserCommandCalls("configure-annotations").at(-1)
        ?.sessionId as string;
      await act(async () => page.focus());
      const { browserConversationId, browserViewScopeId, browserTabId } = makeBrowserPageFixture();
      await emitApiEvent("browser-annotation-selection", {
        browserConversationId,
        browserViewScopeId,
        browserTabId,
        selection: {
          sessionId,
          multiSelect: false,
          anchor: {
            id: "target",
            kind: "element",
            pageUrl: url,
            selector: "#target",
            rect: { x: 0, y: 0, width: 10, height: 10 },
          },
        },
      });
    };
    const note = () => view.queryByRole("textbox", { name: "Annotation note" });
    const message = view.getByRole("textbox", { name: "Message" });

    await showPage({});
    await pickTarget();
    expect(document.activeElement).toBe(note());
    await act(async () => void fireEvent.keyDown(note()!, { key: "Escape" }));
    expect(note()).toBeNull();
    expect(document.activeElement).toBe(page);

    // An Agent takes the page over and lets it go, while a message is being written.
    await pickTarget();
    await showPage({ annotationAgentControlled: true });
    expect(document.activeElement).toBe(document.body);
    await act(async () => message.focus());
    await showPage({});
    expect(note()).not.toBeNull();
    expect(document.activeElement).toBe(message);

    // The editor can leave the tree while its page stays open.
    await act(
      async () => void fireEvent.change(note()!, { target: { value: "Keep this question" } }),
    );
    view.rerender(panel(false));
    view.rerender(panel(true));
    await settleAsyncRender();
    await givePageRoom(view.container);
    await showPage({});
    expect((note() as HTMLTextAreaElement).value).toBe("Keep this question");
    expect(document.activeElement).toBe(message);

    // Leaving annotation puts the note away with its mark, and annotating again shows it.
    await showPage({ interactionMode: "browse" });
    expect(note()).toBeNull();
    await showPage({});
    expect((note() as HTMLTextAreaElement).value).toBe("Keep this question");

    // What is being typed is not meant for another page, once that one shows.
    await act(async () => note()!.focus());
    const another = "https://another.example/";
    await showPage({ url: another, pendingUrl: another });
    expect(document.activeElement).toBe(note());
    await showPage({ url: another, documentVersion: 2 });
    expect(note()).toBeNull();
    expect(document.activeElement).toBe(document.body);

    // The page can leave and come back at the same address while the panel is away.
    await showPage({ documentVersion: 3 });
    await pickTarget();
    await act(
      async () => void fireEvent.change(note()!, { target: { value: "For this page only" } }),
    );
    view.rerender(panel(false));
    await showPage({ url: another, documentVersion: 4 });
    await showPage({ documentVersion: 5 });
    view.rerender(panel(true));
    await settleAsyncRender();
    await givePageRoom(view.container);
    await showPage({ documentVersion: 5 });
    expect(note()).toBeNull();
    view.unmount();
  });

  test("annotating goes on in the page's next document, and rests while Space is held", async () => {
    const view = render(
      <BrowserSidebarPanel
        tab={loadedBrowserTab}
        activeSession={{ ...activeSession, tabs: [loadedBrowserTab] }}
        browserViewScopeId="window-session-1"
        isVisible
        onRefreshSessions={async () => []}
      />,
    );
    await settleAsyncRender();
    await givePageRoom(view.container);
    const page = document.querySelector<HTMLElement>("webview")!;
    page.tabIndex = -1;
    const told = vi.fn<(channel: string, state: BrowserAnnotatingState) => void>();
    Object.assign(page, { send: told });
    const showDocument = () => act(async () => void page.dispatchEvent(new Event("dom-ready")));
    await showDocument();
    const { url } = loadedBrowserTab.config;
    await emitApiEvent("browser-sidebar-state", {
      tabs: [makeBrowserPageFixture({ interactionMode: "comment", url })],
    });
    const annotating = told.mock.lastCall;
    expect(annotating).toEqual([
      "browser-annotation-mode",
      expect.objectContaining({ enabled: true, targets: [] }),
    ]);
    const target = {
      id: "target",
      kind: "element",
      pageUrl: url,
      selector: "#target",
      rect: { x: 0, y: 0, width: 10, height: 10 },
    };
    const { browserConversationId, browserViewScopeId, browserTabId } = makeBrowserPageFixture();
    await emitApiEvent("browser-annotation-selection", {
      browserConversationId,
      browserViewScopeId,
      browserTabId,
      selection: { sessionId: annotating?.[1].sessionId, multiSelect: false, anchor: target },
    });
    told.mockClear();
    await showDocument();
    expect(told.mock.calls).toEqual([
      ["browser-annotation-mode", { ...annotating![1], targets: [target] }],
    ]);

    const holds = () => {
      const calls = readBrowserCommandCalls("set-annotation-presentation");
      return calls.map(({ suspended }) => suspended);
    };
    const control = view.getByRole("button", { name: "Exit comment mode" });
    const space = { key: " ", code: "Space" };
    await act(async () => {
      control.focus();
      fireEvent.keyDown(control, space);
      fireEvent.keyDown(control, { ...space, repeat: true });
    });
    expect(holds()).toEqual([true]);
    // They click in the page. Now it is the page that Space comes up in.
    await act(async () => {
      page.focus();
      fireEvent.blur(window);
    });
    expect(holds()).toEqual([true]);
    // This time they go to another app.
    await act(async () => {
      control.focus();
      fireEvent.keyDown(control, space);
      fireEvent.blur(window);
    });
    expect(holds()).toEqual([true, true, false]);
    view.unmount();
    expect(told.mock.lastCall?.[1].enabled).toBe(false);
  });

  test("typing the size a page has from its panel holds the page at it", async () => {
    const room = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, 0, 640, 480));
    const deviceToolbar = { ...DEFAULT_BROWSER_DEVICE_TOOLBAR, visible: true, size: null };
    const tab = { ...loadedBrowserTab, config: { ...loadedBrowserTab.config, deviceToolbar } };
    const view = render(
      <BrowserSidebarPanel
        tab={tab}
        activeSession={{ ...activeSession, tabs: [tab] }}
        browserViewScopeId="window-session-1"
        isVisible
        onRefreshSessions={async () => []}
      />,
    );
    try {
      await settleAsyncRender();
      const width = view.getByLabelText("Page width") as HTMLInputElement;
      const type = (value: string) =>
        act(async () => {
          fireEvent.change(width, { target: { value } });
          fireEvent.keyDown(width, { key: "Enter" });
        });
      expect([width.value, width.placeholder]).toEqual(["", "640"]);

      await type("640");
      expect(width.value).toBe("640");
      await type("640");
      expect(readBrowserCommandCalls("set-device-toolbar")).toEqual([
        expect.objectContaining({
          deviceToolbar: expect.objectContaining({ size: { width: 640, height: 480 } }),
        }),
      ]);
    } finally {
      room.mockRestore();
      view.unmount();
    }
  });

  test("registers a Project Scene Browser without inventing a Codex Session", async () => {
    const view = render(
      <BrowserSidebarPanel
        tab={loadedBrowserTab}
        surfaceContext={{
          browserConversationId: "project:alpha",
          codexSessionId: null,
        }}
        browserViewScopeId="window-session-1"
        isVisible
        onRefreshSessions={async () => []}
      />,
    );
    await settleAsyncRender();

    const [registerCommand] = readBrowserCommandCalls("register-tab");
    expect(registerCommand).toMatchObject({
      browserConversationId: "project:alpha",
      browserViewScopeId: "window-session-1",
    });
    expect(registerCommand).not.toHaveProperty("codexSessionId");
    view.unmount();
  });

  test("a page that renames its tab does not make the tab open it again", async () => {
    const deviceToolbar = { ...DEFAULT_BROWSER_DEVICE_TOOLBAR, visible: true };
    const renderTab = (page: { title: string; url: string; faviconUrl?: string }) => {
      const tab = {
        ...loadedBrowserTab,
        title: page.title,
        config: { ...loadedBrowserTab.config, ...page, deviceToolbar },
      };
      return (
        <BrowserSidebarPanel
          tab={tab}
          activeSession={{ ...activeSession, tabs: [tab] }}
          browserViewScopeId="window-session-1"
          isVisible
          onRefreshSessions={async () => []}
        />
      );
    };
    const view = render(renderTab({ title: "Inbox", url: "https://mail.example/" }));
    await settleAsyncRender();
    const opened = () =>
      ["register-tab", "register-host"].map((type) => readBrowserCommandCalls(type).length);
    expect(opened()).toEqual([1, 1]);

    view.rerender(
      renderTab({
        title: "Inbox (1)",
        url: "https://mail.example/#unread",
        faviconUrl: "https://mail.example/unread.png",
      }),
    );
    await settleAsyncRender();
    expect(opened()).toEqual([1, 1]);
    view.unmount();
  });

  test("hides the guest immediately when its tab stops being shown", async () => {
    const loadedSession = {
      ...activeSession,
      tabs: [loadedBrowserTab],
    };
    const onRefreshSessions = async () => [loadedSession];
    const renderPanel = (isVisible: boolean) => (
      <BrowserSidebarPanel
        tab={loadedBrowserTab}
        activeSession={loadedSession}
        browserViewScopeId="window-session-1"
        isVisible={isVisible}
        onRefreshSessions={onRefreshSessions}
      />
    );
    const view = render(renderPanel(true));
    await settleAsyncRender();

    await givePageRoom(view.container);

    const managerRoot = document.body.querySelector<HTMLElement>(
      "[data-browser-sidebar-webview-manager-root]",
    );
    expect(managerRoot?.getAttribute("data-browser-sidebar-webview-visible")).toBe("true");
    const registerHostCount = readBrowserCommandCalls("register-host").length;

    view.rerender(renderPanel(false));
    await settleAsyncRender();

    expect(managerRoot?.getAttribute("data-browser-sidebar-webview-visible")).toBe("false");
    expect(managerRoot?.style.left).toBe("-10000px");
    expect(managerRoot?.style.visibility).toBe("hidden");
    expect(readBrowserCommandCalls("register-host")).toHaveLength(registerHostCount);
    expect(readBrowserCommandCalls("sync-host").at(-1)).toMatchObject({
      shownScale: null,
      visible: false,
    });
  });
});

async function emitApiEvent(channel: string, payload: unknown) {
  await act(async () => {
    for (const listener of apiListeners.get(channel) ?? []) {
      listener(payload);
    }
    await Promise.resolve();
  });
}

function readBrowserCommandCalls(type: string): Array<Record<string, unknown>> {
  return invokeCalls.flatMap((call) => {
    if (call[0] !== "browser-sidebar-command") return [];
    const command = call[1] as Record<string, unknown> | undefined;
    return command?.type === type ? [command] : [];
  });
}

/** The layout has room for the page, which jsdom would not give it. */
async function givePageRoom(container: HTMLElement) {
  const reactHost = container.querySelector<HTMLElement>(
    "[data-browser-sidebar-webview-host-root]",
  );
  if (!reactHost) throw new Error("Expected Browser webview host");
  setElementRect(reactHost, { left: 24, top: 48, width: 320, height: 240 });
  await act(async () => {
    window.dispatchEvent(new Event("resize"));
    await Promise.resolve();
  });
}

function setElementRect(
  element: HTMLElement,
  rect: { left: number; top: number; width: number; height: number },
) {
  Object.defineProperty(element, "getBoundingClientRect", {
    configurable: true,
    value: () => ({
      left: rect.left,
      top: rect.top,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      x: rect.left,
      y: rect.top,
      width: rect.width,
      height: rect.height,
      toJSON: () => rect,
    }),
  });
}

const browserTab: WorkbenchTabProjection & { preview: true } = {
  id: "tab-browser",
  sessionId: "session-1",
  browserTabId: "tab-browser",
  projectId: "alpha",
  panelId: "right",
  kind: "browser",
  title: "Browser",
  order: 0,
  config: {
    projectId: "alpha",
    url: "about:blank",
  },
  stateKey: 0,
  state: null,
  createdAt: "2026-06-09T00:00:00.000Z",
  updatedAt: "2026-06-09T00:00:00.000Z",
  preview: true,
};

const activeSession: WorkbenchSessionRenderProjection = {
  id: "session-1",
  projectId: "alpha",
  noThreadFallbackTitle: "Session",
  displayTitle: "Session",
  activityAt: 0,
  managed: false,
  pinned: false,
  pinnedOrder: null,
  archived: false,
  archivedAt: null,
  snooze: null,
  wokeAt: null,
  pageTurn: null,
  canManage: true,
  canStop: true,
  unread: false,
  panels: {
    right: {
      collapsed: false,
      layout: {
        version: 2,
        root: {
          type: "leaf",
          id: "right-root",
          tabIds: ["tab-browser"],
          activeTabId: "tab-browser",
          mruTabIds: ["tab-browser"],
        },
        activeLeafId: "right-root",
        mruLeafIds: ["right-root"],
      },
      size: {},
    },
    bottom: {
      collapsed: true,
      layout: {
        version: 2,
        root: { type: "leaf", id: "bottom-root", tabIds: [], activeTabId: null, mruTabIds: [] },
        activeLeafId: "bottom-root",
        mruLeafIds: ["bottom-root"],
      },
      size: {},
    },
  },
  thread: null,
  tabs: [browserTab],
  createdAt: "2026-06-09T00:00:00.000Z",
  updatedAt: "2026-06-09T00:00:00.000Z",
};

const loadedBrowserTab = {
  id: browserTab.id,
  sessionId: browserTab.sessionId,
  browserTabId: browserTab.browserTabId,
  projectId: browserTab.projectId,
  panelId: browserTab.panelId,
  kind: browserTab.kind,
  title: browserTab.title,
  order: browserTab.order,
  config: {
    projectId: "alpha",
    url: "https://www.google.com/",
    title: "Google",
  },
  stateKey: browserTab.stateKey,
  state: browserTab.state,
  createdAt: browserTab.createdAt,
  updatedAt: browserTab.updatedAt,
} satisfies WorkbenchTabProjection;

function makeBrowserUseStateSnapshot({
  scopeId,
  activeScopeId,
  title,
  cursorVisible,
}: {
  scopeId: string;
  activeScopeId: string;
  title: string;
  cursorVisible: boolean;
}): BrowserSidebarBrowserUseStateSnapshot {
  return {
    tabs: [makeBrowserUseTab(scopeId, { title })],
    activeBrowserTabIdsByConversationScope: {
      [`session-1\0${activeScopeId}`]: "tab-browser",
    },
    cursors: [makeBrowserUseCursor(scopeId, { visible: cursorVisible })],
  };
}

function makeBrowserUseTab(
  browserViewScopeId: string,
  overrides: Partial<BrowserUseTabState> = {},
): BrowserUseTabState {
  return {
    browserConversationId: "session-1",
    browserViewScopeId,
    browserTabId: "tab-browser",
    codexSessionId: "thread-1",
    projectId: "alpha",
    title: "Browser agent",
    url: "https://www.google.com/",
    webContentsId: 42,
    viewportSize: null,
    updatedAt: 1,
    ...overrides,
  };
}

function makeBrowserUseCursor(
  browserViewScopeId: string,
  overrides: Partial<BrowserUseCursorState> = {},
): BrowserUseCursorState {
  return {
    browserConversationId: "session-1",
    browserViewScopeId,
    browserTabId: "tab-browser",
    moveSequence: 1,
    x: 20,
    y: 30,
    visible: false,
    updatedAt: 1,
    ...overrides,
  };
}
