import { expect, test } from "vite-plus/test";
import { withEmbeddedPages, type EmbeddedPages } from "../../../scripts/testing/embedded-pages";

const HEAD = `<style>
    * { box-sizing: border-box; margin: 0; border: 0; padding: 0; outline: 0 }
    input, iframe, webview, [contenteditable], x-field { display: flex; width: 300px; height: 40px }
  </style>`;

const wait = (ms: number) =>
  `for (const start = performance.now(); performance.now() < start + ${ms}; );`;
/** How far down each document shows its field: they are one below the other. */
const FIELDS = { window: 20, page: 60, near: 100, far: 140, other: 180 } as const;
type Place = keyof typeof FIELDS;
/** The first press in a page goes to one of its frames, which takes more to keep it there. */
const FRAMES = ["near", "page", "far"] as const;

const withPages = (run: (app: EmbeddedPages<Place>) => Promise<void>) =>
  withEmbeddedPages(
    {
      fixture: "embedded-page",
      documents: ({ own, other }) => ({
        window: `${HEAD}<input id="field">
          <webview id="page" src="${own}/page" style="height: 120px"></webview>
          <webview id="other" src="${own}/other"></webview>
          <script>
            const typed = () => field.value;
            var clicked = "", focused = [], before;
            addEventListener("click", () => (clicked = document.activeElement.id), true);
            addEventListener("focusin", ({ target }) => focused.push(target.id), true);
            // As a menu does when it opens, and when it closes.
            const take = () => {
              for (before = document.activeElement; before.shadowRoot?.activeElement; )
                before = before.shadowRoot.activeElement;
              field.focus();
            };
            field.addEventListener("keydown", ({ key }) => {
              if (key !== "Escape") return;
              before.focus();
              // Closing a menu keeps the window busy.
              ${wait(40)}
            });
          </script>`,
        page: `${HEAD}<input id="field">
          <iframe src="${own}/near"></iframe>
          <iframe src="${other}/far"></iframe>
          <script>const typed = () => field.value;</script>`,
        near: `${HEAD}<div id="field" contenteditable></div>
          <script>const typed = () => field.textContent;</script>`,
        far: `${HEAD}<x-field></x-field>
          <script>
            const root = document.querySelector("x-field").attachShadow({ mode: "open" });
            root.innerHTML = "<input style='all: unset; width: 100%'>";
            const typed = () => root.firstChild.value;
          </script>`,
        other: `${HEAD}<input id="field"><script>const typed = () => field.value;</script>`,
      }),
    },
    run,
  );

/** What a person does in the window and the pages. */
const person = ({ application, evaluate, pointAt, window }: EmbeddedPages<Place>) => ({
  click: async (place: Place, { tap = false } = {}) => {
    await pointAt(place, 200, FIELDS[place]);
    await evaluate("window", "clicked = ''");
    const press = window.mouse.down();
    // A tap on a trackpad lets go at once, before the page has dealt with the press.
    if (!tap) await press;
    await Promise.all([press, window.mouse.up()]);
    // The window hears of every click, and by then it knows who has the keyboard.
    const taken = place === "window" ? "field" : place === "other" ? "other" : "page";
    await expect.poll(() => evaluate("window", "clicked")).toBe(taken);
  },
  type: async (place: Place, text: string, reads: string) => {
    await window.keyboard.type(text);
    await expect.poll(() => evaluate(place, "typed()"), { message: place }).toBe(reads);
    await application.evaluate(() => globalThis.useKeyboard());
  },
  /** Presses a key while the mouse goes on moving over the page. */
  press: async (key: string) => {
    await application.evaluate(() => {
      const move = () => {
        if (!Reflect.get(globalThis, "isMoving")) return;
        globalThis.useMouse("mouseMove");
        setTimeout(move, 2);
      };
      Reflect.set(globalThis, "isMoving", true);
      move();
    });
    await window.keyboard.press(key);
    // This can interrupt Main just as it is about to run the timer. Clearing that would crash it.
    await application.evaluate(() => Reflect.set(globalThis, "isMoving", false));
  },
  /** Waits until a document gets what is typed. */
  isIn: (place: Place) =>
    expect
      .poll(() => application.evaluate(() => globalThis.findKeyboard()), {
        message: `the keyboard is in ${place}`,
      })
      .toBe(place),
});

test("types into the field that was clicked, wherever in an embedded page it is", () =>
  withPages(async (app) => {
    const { click, type } = person(app);
    for (const place of FRAMES) {
      await click("window");
      await click(place);
      await type(place, "word", "word");
    }
  }));

test("leaves a field in focus that a page has put it in, when a frame comes after that", () =>
  withPages(async ({ application, evaluate }) => {
    await evaluate("near", "field.focus()");
    await application.evaluate(({ webContents }) => {
      const frames = webContents
        .getAllWebContents()
        .flatMap((one) => one.mainFrame.framesInSubtree);
      const far = frames.find(({ url }) => url.endsWith("/far"))!;
      return Promise.all([
        new Promise((resolve) =>
          webContents.fromFrame(far)!.once("did-frame-navigate", () => setTimeout(resolve, 100)),
        ),
        far.executeJavaScript("setTimeout(() => location.reload())"),
      ]);
    });
    expect(await evaluate("page", "document.activeElement.src")).toMatch(/near$/u);
    expect(await evaluate("near", "document.activeElement.id")).toBe("field");
  }));

test("gives an embedded page the keyboard back where it had it", () =>
  withPages(async (app) => {
    const { click, isIn, press, type } = person(app);
    const run = (script: string) => app.evaluate("window", script);
    /** Main hears that the window took it once the page has it again. */
    const takeForAMoment = () => run("take(); setTimeout(() => before.focus(), 5)");

    // Someone who comes back to the page goes on where they click now, not where they were.
    await click("near");
    await click("window");
    await click("page");
    await run("take()");
    await isIn("window");
    await run("before.focus()");
    await isIn("page");

    // They may click there just as the window takes the keyboard. Main hears of that last.
    await click("near");
    await app.application.evaluate(async ({ BrowserWindow }) => {
      const [window] = BrowserWindow.getAllWindows();
      await window!.webContents.mainFrame.executeJavaScript("take()");
      globalThis.useMouse("mouseDown");
      globalThis.useMouse("mouseUp");
    });
    await isIn("page");
    await app.application.evaluate(() => globalThis.useMouse("mouseMove"));
    await takeForAMoment();
    await isIn("page");
    // Or while the page is still being taken back.
    await click("near");
    await run("take()");
    await isIn("window");
    await app.application.evaluate(() => {
      globalThis.meanwhile = () => {
        globalThis.useMouse("mouseDown");
        globalThis.useMouse("mouseUp");
      };
    });
    await run("before.focus()");
    await isIn("page");
    await app.application.evaluate(() => (globalThis.meanwhile = globalThis.useKeyboard));
    await type("page", "word", "word");
    await app.evaluate("page", "field.value = ''");

    for (const place of FRAMES) {
      // Someone has only tapped there, and moves the mouse on to what opens a menu.
      await click("window");
      await click("near");
      await click(place, { tap: true });
      await isIn(place);
      await app.pointAt("window", 200, FIELDS.window);
      await takeForAMoment();
      await isIn(place);

      await click(place);
      await type(place, "ab", "ab");
      await press("ArrowLeft");
      await run("take()");
      await isIn("window");
      // Something can close by itself, with no key and no movement of the mouse.
      await run("before.focus()");
      await isIn(place);
      await type(place, "-", "a-b");
      await run("take()");
      await isIn("window");
      await press("Escape");
      await isIn(place);
      await type(place, "-", "a--b");

      // Beside another page, which someone has gone on to.
      await click("other");
      await run("take()");
      await press("Escape");
      await isIn("other");
      await run("page.focus()");
      await isIn(place);
      await type(place, "-", "a---b");
    }

    // What a menu's command opens asks for the keyboard after the page got it back.
    await click("window");
    await run("focused = []; other.focus(); field.focus()");
    // Chromium's confirmation that the page has it takes it away once more.
    await expect.poll(() => run("focused.join()")).toBe("other,field,field");
    await type("window", "word", "word");
  }));
