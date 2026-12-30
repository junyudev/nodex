import { describe, expect, test } from "vite-plus/test";
import { cdp } from "vite-plus/test/browser";
import { BrowserUseInput, readPageInput } from "./browser-use-input";

type Dispatch = (method: string, params: Record<string, unknown>) => Promise<unknown>;

const chromium: Dispatch = (method, params) =>
  (cdp() as unknown as { readonly send: Dispatch })
    .send(method, params)
    .catch(({ message }: { readonly message: string }) => Promise.reject(new Error(message)));
const input = new BrowserUseInput({
  send: chromium,
  openFrame: () => Promise.reject(new Error("Every frame here shares the process of the page")),
});
const agent: Dispatch = (method, params) =>
  input.perform(readPageInput(method, params), undefined, new AbortController().signal);

interface Point {
  readonly x: number;
  readonly y: number;
}

/** What each key is to a debugger, with the editing command that macOS makes of it. */
const KEYS: Record<string, readonly [code: string, keyCode: number, does?: string]> = {
  ArrowDown: ["ArrowDown", 40, "moveDown"],
  ArrowLeft: ["ArrowLeft", 37, "moveLeft"],
  ArrowRight: ["ArrowRight", 39, "moveRight"],
  Backspace: ["Backspace", 8, "deleteBackward"],
  Delete: ["Delete", 46, "deleteForward"],
  Enter: ["Enter", 13],
  Escape: ["Escape", 27],
  PageDown: ["PageDown", 34],
  Tab: ["Tab", 9],
  " ": ["Space", 32],
};
const SHIFT = 8;
const SHIFTED: Record<string, string> = {
  ArrowLeft: "moveLeftAndModifySelection",
  ArrowRight: "moveRightAndModifySelection",
};

/** Moves, presses and types in the way a debugger asks for it. */
class Hand {
  constructor(readonly dispatch: Dispatch) {}

  private async mouse(type: string, { x, y }: Point, more: Record<string, unknown> = {}) {
    // The test runs in a frame of the page that the debugger is in.
    const frame = window.frameElement!.getBoundingClientRect();
    await this.dispatch("Input.dispatchMouseEvent", {
      type,
      x: x + frame.x,
      y: y + frame.y,
      ...more,
    });
  }

  async move(at: Point, buttons = 0) {
    await this.mouse("mouseMoved", at, { button: buttons ? "left" : "none", buttons });
  }

  async press(at: Point, clickCount = 1) {
    await this.mouse("mousePressed", at, { button: "left", buttons: 1, clickCount });
  }

  async release(at: Point, clickCount = 1) {
    await this.mouse("mouseReleased", at, { button: "left", buttons: 0, clickCount });
  }

  async click(at: Point, clicks = 1) {
    await this.move(at);
    for (let count = 1; count <= clicks; count++) {
      await this.press(at, count);
      await this.release(at, count);
    }
  }

  async drag(from: Point, ...to: readonly Point[]) {
    await this.move(from);
    await this.press(from);
    for (const at of to) await this.move(at, 1);
    await this.release(to.at(-1)!);
  }

  async wheel(at: Point, deltaY: number) {
    await this.move(at);
    await this.mouse("mouseWheel", at, { deltaX: 0, deltaY });
  }

  async key(key: string, modifiers = 0) {
    const [code, keyCode, does] = KEYS[key] ?? [`Key${key.toUpperCase()}`, key.charCodeAt(0) - 32];
    const command = modifiers === SHIFT ? SHIFTED[key] : does;
    const text = key === "Enter" ? "\r" : key.length === 1 ? key : "";
    const common = { key, code, windowsVirtualKeyCode: keyCode, modifiers };
    await this.dispatch("Input.dispatchKeyEvent", {
      ...common,
      type: text ? "keyDown" : "rawKeyDown",
      ...(text ? { text } : {}),
      ...(command ? { commands: [command] } : {}),
    });
    await this.dispatch("Input.dispatchKeyEvent", { ...common, type: "keyUp" });
  }

  /** What a key types can come after the key, as something of its own. */
  async typeApart(text: string) {
    for (const key of text.split("")) {
      const common = { key, windowsVirtualKeyCode: 0 };
      await this.dispatch("Input.dispatchKeyEvent", { ...common, type: "rawKeyDown" });
      await this.dispatch("Input.dispatchKeyEvent", { ...common, type: "char", text: key });
      await this.dispatch("Input.dispatchKeyEvent", { ...common, type: "keyUp" });
    }
  }

  async keys(...keys: readonly string[]) {
    for (const key of keys) await this.key(key);
  }

  async type(text: string) {
    await this.keys(...text.split(""));
  }
}

const EVENTS =
  "pointermove mousemove pointerdown mousedown pointerup mouseup click dblclick dragstart keydown keypress keyup beforeinput textInput input change focusin submit textupdate";

const nameOf = (target: EventTarget | null | undefined): string =>
  target && "id" in target ? String(target.id) : "";

/** Notes what a page gets to know of its input. */
const listen = (log: string[], view: Window, signal: AbortSignal) => {
  const note = (event: Event) => {
    const [target] = event.composedPath();
    // Chromium gives the focus to what is in a frame. The frame itself only gets it from a script.
    if (event.type === "focusin" && nameOf(target) === "frame") return;
    const { button, buttons, detail, clientX, clientY } = event as MouseEvent;
    // Between two presses Chromium hears more often where the pointer is.
    if (event.type.endsWith("move") && buttons === 0) return;
    const { key, code, keyCode, charCode } = event as KeyboardEvent;
    const { inputType, data } = event as InputEvent;
    const about: unknown[] = [event.type, nameOf(target)];
    if (clientX !== undefined)
      about.push(button, buttons, detail, Math.round(clientX), Math.round(clientY));
    if (code !== undefined) about.push(key, code, keyCode, charCode);
    if (data !== undefined) about.push(inputType, JSON.stringify(data));
    if (event.type === "beforeinput" && nameOf(target) === "note")
      for (const range of (event as InputEvent).getTargetRanges())
        about.push(`${range.startOffset}-${range.endOffset}`);
    log.push(about.join(" "));
  };
  for (const kind of EVENTS.split(" "))
    view.document.addEventListener(kind, note, { capture: true, signal });
};

const selectionIn = ({ activeElement, defaultView }: Document) => {
  const field = activeElement as HTMLInputElement | null;
  if (typeof field?.selectionStart === "number")
    return `${field.selectionStart}-${field.selectionEnd}`;
  return `${defaultView?.getSelection()}`;
};

/** What a page looks like after its input. */
const stateOf = (page: Document): unknown => ({
  focused: nameOf(page.activeElement),
  selected: selectionIn(page),
  scrolled: page.defaultView?.scrollY,
  values: [...page.querySelectorAll<HTMLInputElement>("input, textarea")].map((field) =>
    ["checkbox", "radio"].includes(field.type) ? field.checked : field.value,
  ),
  notes: [...page.querySelectorAll("[contenteditable]")].map(({ innerHTML }) => innerHTML),
  frames: [...page.querySelectorAll("iframe")].map((frame) => stateOf(frame.contentDocument!)),
});

const find = (id: string): HTMLElement => {
  const search = (root: ParentNode): HTMLElement | null => {
    for (const element of root.querySelectorAll<HTMLElement>("*")) {
      if (element.id === id) return element;
      const inner = element.shadowRoot && search(element.shadowRoot);
      if (inner) return inner;
    }
    return null;
  };
  return search(document)!;
};
const at = (id: string, dx = 0, dy = 0): Point => {
  const box = find(id).getBoundingClientRect();
  return { x: Math.round(box.x + box.width / 2 + dx), y: Math.round(box.y + box.height / 2 + dy) };
};
/** A place in the page's frame, which has a border and a padding and may show at another size. */
const inFrame = (id: string): Point => {
  const frame = find("frame") as HTMLIFrameElement;
  const outer = frame.getBoundingClientRect();
  const inner = frame.contentDocument!.getElementById(id)!.getBoundingClientRect();
  const scale = outer.width / frame.offsetWidth;
  const edge = frame.clientLeft + Number.parseFloat(getComputedStyle(frame).paddingLeft);
  return {
    x: Math.round(outer.x + (edge + inner.x + inner.width / 2) * scale),
    y: Math.round(outer.y + (edge + inner.y + inner.height / 2) * scale),
  };
};

const show = async (html: string) => {
  const style = "<style>* { font: 16px/20px monospace; margin: 0 }</style>";
  document.body.innerHTML = style + html;
  await Promise.all(
    [...document.querySelectorAll("iframe")].map(
      (frame) => new Promise((resolve) => frame.addEventListener("load", resolve, { once: true })),
    ),
  );
};
const focusAt = (id: string, start: number, end = start) => {
  const element = find(id);
  element.focus();
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement)
    element.setSelectionRange(start, end);
  else getSelection()!.setBaseAndExtent(element.firstChild!, start, element.firstChild!, end);
};

const FIELD = `<input id="field" value="hello world" style="width: 200px">`;
const FORM = `<form id="form" onsubmit="event.preventDefault()">${FIELD}<button id="send">Send</button></form>`;
const NOTE = `<div id="note" contenteditable style="width: 200px; height: 60px">some text</div>`;
const FRAME = `<button id="before">before</button><iframe id="frame" style="border: 9px solid; padding: 6px" srcdoc="${`<body id='inside'>${FORM}${NOTE}<p id='text'>words</p>`.replaceAll('"', "&quot;")}"></iframe><button id="after">after</button>`;
const SHADOW = `<button id="before">before</button><div id="host"></div><button id="after">after</button>`;
const addShadow = () => {
  const root = find("host").attachShadow({ mode: "open" });
  root.innerHTML = `${FIELD}<div id="deeper"></div>`;
  const deeper = root.getElementById("deeper")!.attachShadow({ mode: "open" });
  deeper.innerHTML = `<button id="deep">deep</button>`;
};

interface Case {
  readonly html: string;
  readonly prepare?: () => void;
  readonly act: (hand: Hand) => Promise<void>;
}

const CASES: Record<string, Case> = {
  "clicks a button, but not one that is off": {
    html: `<button id="on"><span id="label">On</span></button><button id="off" disabled><span id="dead">Off</span></button>`,
    act: async (hand) => {
      await hand.click(at("label"));
      await hand.click(at("dead"));
    },
  },
  "clicks a box by its label": {
    html: `${FIELD}<input id="box" type="checkbox"><label id="label" for="box">Box</label>`,
    prepare: () => focusAt("field", 2),
    act: (hand) => hand.click(at("label")),
  },
  "clicks where the text goes": {
    html: FIELD,
    act: async (hand) => {
      await hand.click(at("field", -50));
      await hand.type("X");
    },
  },
  "clicks where the text goes in an email": {
    html: `<input id="field" type="email" value="hello@there" style="width: 200px">`,
    act: async (hand) => {
      await hand.click(at("field", -50));
      await hand.type("X");
    },
  },
  "selects a word and types over it": {
    html: NOTE,
    act: async (hand) => {
      await hand.click(at("note", -30, -20), 2);
      await hand.type("my");
    },
  },
  "selects text by dragging": {
    html: `<p id="text" style="width: 300px">The quick brown fox jumps over</p>`,
    act: (hand) => hand.drag(at("text", -100), at("text", -20), at("text", 20)),
  },
  "goes to a word of a link that is being written": {
    html: `<div id="note" contenteditable><p id="text">one</p><p><a id="link" href="#there">two three</a></p></div>`,
    prepare: () => focusAt("text", 1),
    act: async (hand) => {
      await hand.click(at("link", -20));
      await hand.type("X");
    },
  },
  "leaves the selection alone on a link that is only read": {
    html: `<p id="text">one two</p><a id="link" href="#there">three four</a>`,
    prepare: () =>
      getSelection()!.setBaseAndExtent(find("text").firstChild!, 1, find("text").firstChild!, 5),
    act: (hand) => hand.click(at("link")),
  },
  "types over a field on a card that can be carried": {
    html: `<div draggable="true" style="padding: 9px">${FIELD}</div>`,
    act: async (hand) => {
      await hand.click(at("field", -50), 3);
      await hand.type("X");
    },
  },
  "selects text on a card that the page keeps in place": {
    html: `<p id="card" draggable="true" style="width: 300px" ondragstart="event.preventDefault()">The quick brown fox jumps over</p>`,
    act: (hand) => hand.drag(at("card", -100), at("card", -60), at("card", 20)),
  },
  "moves a slider": {
    html: `<input id="slider" type="range" min="10" max="30" step="2" value="12" style="width: 216px"><input id="turned" type="range" dir="rtl" style="width: 216px">`,
    act: async (hand) => {
      await hand.click(at("slider", 40));
      await hand.drag(at("slider", 40), at("slider", 70), at("slider", 300));
      await hand.click(at("slider", 94));
      await hand.click(at("turned", 50));
    },
  },
  "leaves the focus where the page wants it": {
    html: `${FIELD}<button id="button" onmousedown="event.preventDefault()">Bold</button>`,
    prepare: () => focusAt("field", 2, 5),
    act: (hand) => hand.click(at("button")),
  },
  "keeps the pointer with what took hold of it": {
    html: `<div id="grip" style="width: 60px; user-select: none">grip</div><div id="rest">rest</div>`,
    prepare: () => {
      const grip = find("grip");
      grip.addEventListener("pointerdown", ({ pointerId }) => grip.setPointerCapture(pointerId));
    },
    act: (hand) => hand.drag(at("grip"), at("rest", 100)),
  },
  "types into a form and sends it": {
    html: FORM,
    prepare: () => focusAt("field", 5, 11),
    act: async (hand) => {
      await hand.type(" you");
      await hand.keys("Backspace", "ArrowLeft", "ArrowLeft", "Delete", "Enter");
    },
  },
  "tells a page that a field changed when it leaves it": {
    html: FORM,
    prepare: () => focusAt("field", 5),
    act: (hand) => hand.keys("a", "Tab"),
  },
  "tells a page of each change to a field once": {
    html: FORM,
    prepare: () => focusAt("field", 5),
    act: async (hand) => {
      await hand.keys("Backspace", "Enter", "Enter", "Tab");
      await hand.key("Tab", SHIFT);
      await hand.keys("ArrowRight", "Enter", "a", "Enter", "b", "Tab");
    },
  },
  "types a space that comes after its key": {
    html: `${FIELD}<div style="height: 3000px"></div>`,
    prepare: () => focusAt("field", 5),
    act: (hand) => hand.typeApart("a b"),
  },
  "breaks lines as each field does": {
    html: `<textarea id="area">one two</textarea>${NOTE}`,
    prepare: () => focusAt("area", 3),
    act: async (hand) => {
      await hand.key("Enter");
      await hand.click(at("note", -60, -20));
      await hand.keys("Enter", "a");
      await hand.key("Enter", SHIFT);
      await hand.type("b");
    },
  },
  "asks a page that does its edits itself": {
    html: NOTE,
    prepare: () => {
      focusAt("note", 4);
      find("note").addEventListener("beforeinput", (event) => event.preventDefault());
    },
    act: (hand) => hand.keys("a", "Backspace", "Enter", "Delete"),
  },
  "asks a page that knows only the older event": {
    html: NOTE,
    prepare: () => {
      focusAt("note", 4);
      find("note").addEventListener("textInput", (event) => event.preventDefault());
    },
    act: (hand) => hand.keys("a", "Enter"),
  },
  "types into what draws its text itself": {
    html: `<div id="canvas" tabindex="0" style="height: 40px">drawn</div>`,
    prepare: () => {
      const { EditContext } = globalThis as unknown as {
        EditContext: new (init: object) => EventTarget;
      };
      const context = new EditContext({ text: "one two", selectionStart: 3, selectionEnd: 3 });
      context.addEventListener("textupdate", (event) => {
        const { text, updateRangeStart, updateRangeEnd } = event as Event & Record<string, unknown>;
        find("canvas").textContent += `|${text} ${updateRangeStart}-${updateRangeEnd}`;
      });
      Object.assign(find("canvas"), { editContext: context }).focus();
    },
    act: (hand) => hand.keys("a", "Enter", "Backspace", "Backspace", "Delete"),
  },
  "presses what has the focus": {
    html: `<button id="button">Button</button><input id="box" type="checkbox"><input id="one" type="radio" name="n" checked><input id="two" type="radio" name="n"><input id="range" type="range" min="0" max="10" value="5">`,
    prepare: () => find("button").focus(),
    act: async (hand) => {
      await hand.keys(" ", "Enter", "Tab", " ", "Tab", "ArrowRight", "Tab", "ArrowRight");
    },
  },
  "clicks and types in shadow trees": {
    html: SHADOW,
    prepare: addShadow,
    act: async (hand) => {
      await hand.click(at("deep"));
      await hand.click(at("field", 80));
      await hand.key("Backspace");
    },
  },
  "leaves a field for the space beside it in a shadow tree": {
    html: `<div id="host"></div>`,
    prepare: () => {
      const root = find("host").attachShadow({ mode: "open" });
      root.innerHTML = `${FIELD}<p id="blank">blank</p>`;
      root.addEventListener("change", ({ target }) => ((target as HTMLElement).title = "changed"));
      focusAt("field", 5);
    },
    act: async (hand) => {
      await hand.key("Backspace");
      await hand.click(at("blank"));
    },
  },
  "tabs through shadow trees": {
    html: SHADOW,
    prepare: () => {
      addShadow();
      find("before").focus();
    },
    act: (hand) => hand.keys("Tab", "Tab", "Tab"),
  },
  "clicks and types in a frame": {
    html: `<div style="transform: scale(0.5); transform-origin: 0 0">${FRAME}</div>`,
    act: async (hand) => {
      await hand.click(inFrame("text"), 2);
      await hand.click(inFrame("field"));
      await hand.keys("a", "Enter");
    },
  },
  "tabs into a frame and out of it": {
    html: FRAME,
    prepare: () => find("before").focus(),
    act: async (hand) => {
      await hand.keys("Tab", "Tab", "Tab", "Tab");
      await hand.key("Tab", SHIFT);
    },
  },
  "stays in a trap for the focus": {
    html: `<div id="start" tabindex="0"></div><button id="only">Only</button><div id="end" tabindex="0"></div><button id="behind">Behind</button>`,
    prepare: () => {
      const only = find("only");
      for (const id of ["start", "end"]) find(id).addEventListener("focus", () => only.focus());
      only.focus();
    },
    act: (hand) => hand.key("Tab"),
  },
  "closes the dialog in front": {
    html: `<dialog id="dialog"><button id="in">In</button></dialog><button id="out">Out</button>`,
    prepare: () => (find("dialog") as HTMLDialogElement).showModal(),
    act: (hand) => hand.key("Escape"),
  },
};

describe("an Agent's input in a page", () => {
  const record = async ({ html, prepare, act }: Case, dispatch: Dispatch) => {
    getSelection()?.removeAllRanges();
    await show(html);
    await new Hand(chromium).move({ x: 0, y: 0 });
    prepare?.();
    const log: string[] = [];
    const done = new AbortController();
    const frames = [...document.querySelectorAll("iframe")].map((frame) => frame.contentWindow!);
    for (const view of [window, ...frames]) listen(log, view, done.signal);
    await act(new Hand(dispatch));
    done.abort();
    return { log, page: stateOf(document) };
  };

  test.each(Object.entries(CASES))("%s, as Chromium does", async (_name, one) => {
    const expected = await record(one, chromium);
    expect(expected.log).not.toEqual([]);
    expect(await record(one, agent)).toEqual(expected);
  });

  test("scrolls what is under the pointer, then what is around it", async () => {
    await show(
      `<div id="outer" style="height: 200px; overflow: auto"><div id="inner" style="height: 100px; overflow: auto"><div style="height: 130px">inner</div></div><iframe id="still" srcdoc="still" style="height: 40px"></iframe><div style="height: 900px"></div></div>`,
    );
    const hand = new Hand(agent);
    const tops = () => [find("inner").scrollTop, find("outer").scrollTop];
    await hand.wheel(at("inner"), 50);
    expect(tops()).toEqual([30, 0]);
    await hand.wheel(at("inner"), 50);
    expect(tops()).toEqual([30, 50]);
    await hand.wheel(at("still"), 25);
    expect(tops()).toEqual([30, 75]);

    find("inner").style.overscrollBehavior = "contain";
    await hand.wheel(at("inner"), 50);
    find("outer").addEventListener("wheel", (event) => event.preventDefault(), { passive: false });
    await hand.wheel(at("still", 200), 50);
    expect(tops()).toEqual([30, 75]);
  });

  test("scrolls a page whose body says how far that goes", async () => {
    await show(
      `<style>body { overflow-x: hidden; overscroll-behavior: none }</style><p id="text">text</p><div style="height: 3000px"></div>`,
    );
    const hand = new Hand(agent);
    await hand.wheel(at("text"), 50);
    expect(window.scrollY).toBe(50);
    await hand.key("PageDown");
    expect(window.scrollY).toBeGreaterThan(50);
    window.scrollTo(0, 0);
  });

  test("scrolls with a key what was pressed last", async () => {
    await show(
      `<div id="pane" style="height: 60px; overflow: auto"><p id="text">text</p><button>Button</button><div style="height: 900px"></div></div>`,
    );
    const hand = new Hand(agent);
    await hand.click(at("text"));
    await hand.key(" ");
    expect(find("pane").scrollTop).toBeGreaterThan(40);
  });

  test("lets go of the pointer that the page took hold of", async () => {
    await show(`<div id="grip">grip</div><button id="rest">rest</button>`);
    const [grip, rest] = [find("grip"), find("rest")];
    const log: string[] = [];
    grip.addEventListener("pointerdown", ({ pointerId }) => grip.setPointerCapture(pointerId));
    for (const kind of ["gotpointercapture", "lostpointercapture"])
      grip.addEventListener(kind, () => log.push(kind));
    rest.addEventListener("click", () => log.push("click rest"));
    await new Hand(agent).drag(at("grip"), at("rest"));
    expect(grip.hasPointerCapture(1)).toBe(false);
    await new Hand(chromium).click(at("rest"));
    expect(log).toEqual(["gotpointercapture", "lostpointercapture", "click rest"]);
  });

  test("does one thing after the other", async () => {
    await show(FIELD);
    focusAt("field", 0, 11);
    const hand = new Hand(agent);
    await Promise.all([hand.key("a"), hand.key("b"), hand.key("c")]);
    expect((find("field") as HTMLInputElement).value).toBe("abc");
  });

  test("keeps to itself what goes on in a frame", async () => {
    await show(FRAME);
    const asked: string[] = [];
    const spy = (kind: string) => () => {
      asked.push(kind);
      return null;
    };
    Object.defineProperties(document, {
      activeElement: { configurable: true, get: spy("activeElement") },
      elementFromPoint: { configurable: true, value: spy("elementFromPoint") },
    });
    try {
      const hand = new Hand(agent);
      await hand.click(inFrame("field"));
      await hand.type("X");
    } finally {
      Reflect.deleteProperty(document, "activeElement");
      Reflect.deleteProperty(document, "elementFromPoint");
    }
    expect(asked).toEqual([]);
    const inside = (find("frame") as HTMLIFrameElement).contentDocument!;
    expect((inside.getElementById("field") as HTMLInputElement).value).toContain("X");
    expect(Object.keys(window).filter((name) => /nodex/iu.test(name))).toEqual([]);
  });

  test("closes a frame from inside it", async () => {
    await show(
      `<iframe id="frame" srcdoc="<button id='close' onclick='frameElement.remove()'>Close</button>"></iframe>`,
    );
    await new Hand(agent).click(inFrame("close"));
    expect(document.querySelector("iframe")).toBeNull();
  });

  test("ends what is held down when the Agent leaves", async () => {
    await show(`<div id="grip">grip</div><div id="cargo" draggable="true">cargo</div>`);
    const log: string[] = [];
    for (const kind of ["pointerup", "mouseup", "click", "dragstart", "dragend"])
      document.addEventListener(kind, (event) => log.push(`${kind} ${nameOf(event.target)}`), true);
    const hand = new Hand(agent);
    await hand.move(at("grip"));
    await hand.press(at("grip"));
    input.leave();
    const heard = ["pointerup ", "mouseup "];
    await expect.poll(() => log).toEqual(heard);
    await hand.press(at("cargo"));
    await hand.move(at("cargo", 40), 1);
    input.leave();
    await expect.poll(() => log).toEqual([...heard, "dragstart cargo", "dragend cargo"]);
  });

  test("carries something to where the page takes it", async () => {
    await show(
      `<div id="cargo" draggable="true">cargo</div><div id="takes">takes</div><div id="refuses">refuses</div>`,
    );
    const log: string[] = [];
    for (const kind of ["dragstart", "dragenter", "dragleave", "drop", "dragend"]) {
      document.body.addEventListener(kind, (event) => {
        const { dropEffect } = (event as DragEvent).dataTransfer!;
        log.push(
          [kind, nameOf(event.target), ...(kind === "dragend" ? [dropEffect] : [])].join(" "),
        );
      });
    }
    find("cargo").addEventListener("dragstart", ({ dataTransfer }) => {
      dataTransfer!.setData("text/plain", "the cargo");
      dataTransfer!.effectAllowed = "move";
    });
    for (const [id, effect] of [
      ["takes", "move"],
      ["refuses", "copy"],
    ] as const) {
      find(id).addEventListener("dragover", (event) => {
        event.preventDefault();
        event.dataTransfer!.dropEffect = effect;
      });
      find(id).addEventListener("drop", ({ dataTransfer }) =>
        log.push(dataTransfer!.getData("text/plain")),
      );
    }
    const hand = new Hand(agent);
    await hand.drag(at("cargo"), at("takes"));
    await hand.drag(at("cargo"), at("takes"), at("refuses"));
    expect(log).toEqual([
      "dragstart cargo",
      "dragenter takes",
      "the cargo",
      "drop takes",
      "dragend cargo move",
      "dragstart cargo",
      "dragenter takes",
      "dragenter refuses",
      "dragleave takes",
      "dragleave refuses",
      "dragend cargo none",
    ]);
  });

  test("says so when there is nothing to write in", async () => {
    await show(`<button id="button">Button</button>`);
    find("button").focus();
    await expect(agent("Input.insertText", { text: "hello" })).rejects.toThrow(
      "No text field has the focus",
    );
  });
});
