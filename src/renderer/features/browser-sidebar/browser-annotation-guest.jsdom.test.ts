import { expect, test, vi } from "vite-plus/test";
import type {
  BrowserSavedAnnotation,
  BrowserAnnotationSelectionEvent,
} from "../../../shared/browser-annotation";
const guest = vi.hoisted(() => ({
  listeners: new Map<string, (...args: unknown[]) => void>(),
  send: vi.fn(),
}));
vi.mock("electron", () => ({
  ipcRenderer: {
    on: (channel: string, listener: (...args: unknown[]) => void) =>
      guest.listeners.set(channel, listener),
    send: guest.send,
  },
}));
vi.mock("../../../preload/browser-webmcp", () => ({ installBrowserWebMcp: () => undefined }));
test("same-mode synchronization preserves selected targets and saved pins survive exiting mode", async () => {
  await import("../../../preload/browser-guest");
  const target = document.createElement("button");
  target.id = "target";
  target.textContent = "Target";
  document.body.append(target);
  const mode = guest.listeners.get("browser-annotation-mode")!;
  mode({}, { enabled: true, sessionId: "editor", selectionMode: "inspect" });
  target.dispatchEvent(new MouseEvent("pointermove", { bubbles: true }));
  target.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  const selection = guest.send.mock.calls.find(
    ([channel]) => channel === "browser-annotation-selection",
  )?.[1] as BrowserAnnotationSelectionEvent;
  expect(selection.anchor.selector).toBe("#target");
  mode(
    {},
    {
      enabled: true,
      sessionId: "editor",
      selectionMode: "inspect",
      designPreview: {
        anchorId: selection.anchor.id,
        property: "fontSize",
        before: "13px",
        after: "24px",
      },
    },
  );
  expect(target.style.fontSize).toBe("24px");
  const record: BrowserSavedAnnotation = {
    schemaVersion: 1,
    id: "note",
    number: 1,
    destination: "session:chat",
    browserTabId: "tab",
    pageUrl: location.href,
    pageTitle: "Example",
    createdAt: 1,
    note: "Readable",
    anchors: [selection.anchor],
    evidenceState: "pending",
  };
  const sync = guest.listeners.get("browser-annotation-saved")!;
  sync({}, [record]);
  sync({}, [record]);
  const presentation = guest.listeners.get("browser-annotation-presentation")!;
  presentation({}, { suspended: false, pinsVisible: false, agentControlled: false });
  expect(
    document.querySelector<HTMLButtonElement>("[data-nodex-browser-annotation-marker]")!.style
      .display,
  ).toBe("none");
  presentation({}, { suspended: true, pinsVisible: true, agentControlled: false });
  const suspendedClick = new MouseEvent("click", { bubbles: true, cancelable: true });
  target.dispatchEvent(suspendedClick);
  expect(suspendedClick.defaultPrevented).toBe(false);
  presentation({}, { suspended: false, pinsVisible: true, agentControlled: false });
  const resumedClick = new MouseEvent("click", { bubbles: true, cancelable: true });
  target.dispatchEvent(resumedClick);
  expect(resumedClick.defaultPrevented).toBe(true);
  presentation({}, { suspended: false, pinsVisible: true, agentControlled: true });
  const controlledClick = new MouseEvent("click", { bubbles: true, cancelable: true });
  target.dispatchEvent(controlledClick);
  expect(controlledClick.defaultPrevented).toBe(false);
  expect(target.style.fontSize).toBe("");
  presentation({}, { suspended: false, pinsVisible: true, agentControlled: false });
  mode({}, { enabled: false });
  const markers = document.querySelectorAll<HTMLButtonElement>(
    "[data-nodex-browser-annotation-marker]",
  );
  expect(markers).toHaveLength(1);
  expect(markers[0]?.textContent).toBe("1");
  markers[0]!.click();
  expect(guest.send).toHaveBeenLastCalledWith("browser-annotation-open", {
    annotationId: "note",
    anchor: expect.objectContaining({ id: selection.anchor.id }),
  });
  sync({}, [{ ...record, pageUrl: "https://other.example" }]);
  expect(document.querySelectorAll("[data-nodex-browser-annotation-marker]")).toHaveLength(0);
  sync({}, []);
  target.remove();
});

test("a note that is being written when its page loads again finds its target there", async () => {
  await import("../../../preload/browser-guest");
  const target = document.body.appendChild(document.createElement("button"));
  target.id = "loaded-again";
  const mode = guest.listeners.get("browser-annotation-mode")!;
  const state = { enabled: true, sessionId: "reload-editor", selectionMode: "inspect" };
  const anchor = {
    id: "from-the-document-before",
    kind: "element",
    pageUrl: location.href,
    selector: "#loaded-again",
    rect: { x: 1, y: 2, width: 3, height: 4 },
  };
  guest.send.mockClear();
  try {
    mode(
      {},
      {
        ...state,
        targets: [anchor],
        designPreview: { anchorId: anchor.id, property: "opacity", before: "1", after: "0.5" },
      },
    );
    expect(target.style.opacity).toBe("0.5");
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(guest.send).toHaveBeenCalledWith("browser-annotation-anchor-update", {
      sessionId: "reload-editor",
      anchor: expect.objectContaining({
        id: anchor.id,
        // Where it is now, in a document that has no layout here.
        rect: { x: 0, y: 0, width: 0, height: 0 },
      }),
    });
    mode({}, state);
    expect(target.style.opacity).toBe("");
  } finally {
    mode({}, { enabled: false });
    target.remove();
  }
});

test("a note being written goes along when its page changes its own address, a saved one stays", async () => {
  await import("../../../preload/browser-guest");
  const target = document.body.appendChild(document.createElement("button"));
  target.id = "written-about";
  const mode = guest.listeners.get("browser-annotation-mode")!;
  const save = guest.listeners.get("browser-annotation-saved")!;
  const address = location.href;
  const anchorAt = async (pageUrl: string) => {
    guest.send.mockClear();
    history.replaceState(null, "", pageUrl);
    // jsdom has no Navigation API to tell of it.
    window.dispatchEvent(new Event("resize"));
    await new Promise((resolve) => requestAnimationFrame(resolve));
    return guest.send.mock.calls
      .filter(([channel]) => channel === "browser-annotation-anchor-update")
      .map(([, update]) => (update as { anchor: { id: string; pageUrl: string } }).anchor)
      .filter(({ id }) => id === anchor.id)
      .map(({ pageUrl: at }) => at);
  };
  const pins = () =>
    [...document.querySelectorAll("[data-nodex-browser-annotation-marker]")].map(
      (pin) => pin.textContent,
    );
  guest.send.mockClear();
  mode({}, { enabled: true, sessionId: "address-editor", selectionMode: "inspect" });
  target.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  const { anchor } = guest.send.mock.calls.find(
    ([channel]) => channel === "browser-annotation-selection",
  )?.[1] as BrowserAnnotationSelectionEvent;
  try {
    const written = `${address}#written`;
    expect(await anchorAt(written)).toEqual([written]);
    save({}, [{ id: "note", number: 1, pageUrl: written, anchors: [anchor] }]);
    expect(pins()).toEqual(["1"]);
    expect(await anchorAt(`${address}#elsewhere`)).toEqual([]);
    expect(pins()).toEqual([]);
    expect(await anchorAt(written)).toEqual([written]);
    expect(pins()).toEqual(["1"]);
  } finally {
    history.replaceState(null, "", address);
    save({}, []);
    mode({}, { enabled: false });
    target.remove();
  }
});

test("a note is about the clicked spot, and about selected text only where that was meant", async () => {
  await import("../../../preload/browser-guest");
  const page = document.body.appendChild(document.createElement("main"));
  page.innerHTML = '<p id="text">Alpha Bravo</p><button id="other">Other</button><img id="photo">';
  const element = (id: string) => page.querySelector<HTMLElement>(`#${id}`)!;
  const box = (x: number, y: number) =>
    ({ x, y, width: 50, height: 20 }) as unknown as DOMRect & DOMRectList;
  // jsdom lays nothing out: the selected words are at the top left, and the button is below.
  const rects = { bounding: vi.fn(() => box(0, 0)), all: vi.fn(() => [box(0, 0)]) };
  Object.assign(Range.prototype, {
    getBoundingClientRect: rects.bounding,
    getClientRects: rects.all,
  });
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: (_x: number, y: number) => element(y < 20 ? "text" : "other"),
  });
  const words = element("text").firstChild!;
  const mode = guest.listeners.get("browser-annotation-mode")!;
  const at = (x: number, y: number) => ({ clientX: x, clientY: y, bubbles: true });
  const openMenu = (id: string, x: number, y: number) =>
    element(id).dispatchEvent(new MouseEvent("contextmenu", at(x, y)));
  const annotated = (act: () => void) => {
    guest.send.mockClear();
    act();
    const { anchor } = guest.send.mock.calls.find(
      ([channel]) => channel === "browser-annotation-selection",
    )?.[1] as BrowserAnnotationSelectionEvent;
    return [anchor.kind, anchor.selectedText ?? anchor.selector];
  };
  const pick = (x: number, y: number) =>
    annotated(() =>
      guest.listeners.get("browser-annotation-select-at")!(
        {},
        { sessionId: "menu", point: { x: x / innerWidth, y: y / innerHeight } },
      ),
    );
  const click = (x: number, y: number, detail = 1) =>
    annotated(() => {
      const target = element(y < 20 ? "text" : "other");
      target.dispatchEvent(new PointerEvent("pointerdown", { ...at(5, y), button: 0 }));
      target.dispatchEvent(new MouseEvent("click", { ...at(x, y), detail }));
    });
  try {
    mode({}, { enabled: true, sessionId: "menu", selectionMode: "inspect" });
    getSelection()!.setBaseAndExtent(words, 6, words, 11);
    openMenu("text", 10, 10);
    // macOS selects the word under the pointer once the menu is open.
    getSelection()!.setBaseAndExtent(words, 0, words, 5);
    expect(pick(10, 10)).toEqual(["text", "Bravo"]);
    // One menu, one note.
    expect(pick(10, 10)).toEqual(["element", "#text"]);

    openMenu("other", 10, 30);
    expect(pick(10, 30)).toEqual(["element", "#other"]);
    openMenu("photo", 10, 10);
    expect(pick(10, 10)).toEqual(["element", "#text"]);

    expect(click(6, 30)).toEqual(["element", "#other"]);
    expect(click(40, 10)).toEqual(["text", "Alpha"]);
    expect(click(5, 10, 2)).toEqual(["text", "Alpha"]);
  } finally {
    mode({}, { enabled: false });
    getSelection()!.removeAllRanges();
    Reflect.deleteProperty(document, "elementFromPoint");
    Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
    Reflect.deleteProperty(Range.prototype, "getClientRects");
    page.remove();
  }
});

test.each(["released outside the page", "blur", "pagehide"])(
  "cancels a region when the pointer is %s",
  async (interruption) => {
    await import("../../../preload/browser-guest");
    const mode = guest.listeners.get("browser-annotation-mode")!;
    mode({}, { enabled: true, sessionId: "region-editor", selectionMode: "region" });
    guest.send.mockClear();

    const pointer = (type: string, x: number, y: number, buttons: number) =>
      document.body.dispatchEvent(
        new PointerEvent(type, {
          pointerId: 1,
          button: type === "pointermove" ? -1 : 0,
          buttons,
          clientX: x,
          clientY: y,
          bubbles: true,
          cancelable: true,
        }),
      );

    try {
      pointer("pointerdown", 10, 20, 1);
      pointer("pointermove", 30, 40, 1);
      const overlay = document.querySelector<HTMLDivElement>(
        "[data-nodex-browser-annotation-overlay]",
      )!;
      expect(overlay.style.display).toBe("block");

      if (interruption === "released outside the page") {
        pointer("pointermove", 50, 60, 0);
      } else {
        window.dispatchEvent(new Event(interruption));
      }
      expect(overlay.style.display).toBe("none");
      pointer("pointerup", 50, 60, 0);
      expect(guest.send).not.toHaveBeenCalledWith(
        "browser-annotation-selection",
        expect.anything(),
      );

      pointer("pointerdown", 50, 60, 1);
      pointer("pointerup", 70, 80, 0);
      expect(guest.send).toHaveBeenCalledWith(
        "browser-annotation-selection",
        expect.objectContaining({
          anchor: expect.objectContaining({ rect: { x: 50, y: 60, width: 20, height: 20 } }),
        }),
      );
    } finally {
      mode({}, { enabled: false });
    }
  },
);
