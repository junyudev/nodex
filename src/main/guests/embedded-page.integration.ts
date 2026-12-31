import { expect, test } from "vite-plus/test";
import { withEmbeddedPages, type EmbeddedPages } from "../../../scripts/testing/embedded-pages";
import type { PageSearchFixture } from "../../../tests/fixtures/embedded-page/electron-main";
import { BrowserUseInput, readPageInput, type InputPage } from "../browser-use/browser-use-input";
import { evaluatePageScript } from "../browser-use/browser-use-page-clipboard";

const HEAD = `<style>
    * { box-sizing: border-box; margin: 0; border: 0; padding: 0; outline: 0 }
    input, iframe, webview, [contenteditable], x-field { display: flex; width: 300px; height: 40px }
  </style>
  <script>
    var entered = 0;
    addEventListener("focusin", ({ target }) => (entered += target.localName !== "a"));
  </script>`;

/** Beside the field, for a search to find. */
const LINK = `<a href="/" style="position: absolute; top: 0">link</a>
  <script>
    var followed = 0;
    addEventListener("click", (event) => {
      if (event.target.localName !== "a") return;
      event.preventDefault();
      followed += 1;
    });
  </script>`;

const wait = (ms: number) =>
  `for (const start = performance.now(); performance.now() < start + ${ms}; );`;
/** Leaves a document hardly any time for anything else. */
const KEEP_BUSY = `var busy = setInterval(() => { ${wait(60)} })`;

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
            var clicked = "", before;
            addEventListener("click", () => (clicked = document.activeElement.id), true);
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
        near: `${HEAD}<div id="field" contenteditable></div>${LINK}
          <script>const typed = () => field.textContent;</script>`,
        far: `${HEAD}<x-field></x-field>
          ${LINK}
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

/** Does something while the mouse goes on moving over the page. */
async function whileMoving<T>(
  { application }: EmbeddedPages<Place>,
  run: () => Promise<T>,
): Promise<T> {
  await application.evaluate(() => {
    const move = () => {
      if (!Reflect.get(globalThis, "isMoving")) return;
      globalThis.useMouse("mouseMove");
      setTimeout(move, 2);
    };
    Reflect.set(globalThis, "isMoving", true);
    move();
  });
  const done = await run();
  // This can interrupt Main just as it is about to run the timer. Clearing that would crash it.
  await application.evaluate(() => Reflect.set(globalThis, "isMoving", false));
  return done;
}

/** What a person does in the window and the pages. */
const person = (app: EmbeddedPages<Place>, { application, evaluate, pointAt, window } = app) => ({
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
  press: (key: string) => whileMoving(app, () => window.keyboard.press(key)),
  /** Waits until a document gets what is typed. */
  isIn: (place: Place) =>
    expect
      .poll(() => application.evaluate(() => globalThis.findKeyboard()), {
        message: `the keyboard is in ${place}`,
      })
      .toBe(place),
});

test("types into a page on the first click in a window opened in the background", () =>
  withPages(async (app) => {
    // Moving the mouse with Playwright would give the window the keyboard before the press.
    await app.application.evaluate(() => {
      globalThis.useMouse("mouseDown");
      globalThis.useMouse("mouseUp");
    });
    await person(app).type("page", "word", "word");
  }));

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

    // The window has finished taking the keyboard. A tap begins and ends before the page
    // can answer, and nobody moves the mouse again before a menu opens.
    await click("near");
    await isIn("near");
    await click("window");
    await isIn("window");
    await app.application.evaluate(() => {
      globalThis.useMouse("mouseDown");
      globalThis.useMouse("mouseUp");
    });
    await isIn("page");
    await run("take()");
    await isIn("window");
    await run("before.focus()");
    await isIn("page");

    // A tap can also land just as the window takes the keyboard. Main hears of that last.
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
      // A tap in any frame can open a menu without another movement of the mouse.
      await click("window");
      await click("near");
      await click(place, { tap: true });
      await isIn(place);
      await takeForAMoment();
      await isIn(place);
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

    // What a menu's command opens asks for the keyboard after the page got it back, at once or a
    // moment later. Someone may be typing already.
    const askLater = "new Promise((resolve) => setTimeout(() => resolve(field.focus()), 5))";
    for (const [ask, reads] of [
      ["field.focus()", "word"],
      [askLater, "wordword"],
    ] as const) {
      await click("window");
      await run(`other.focus(); ${ask}`);
      await type("window", "word", reads);
    }
  }));

test("goes on in a page that was searched where someone was in it, or at the match", () =>
  withPages(async (app) => {
    const { application, evaluate } = app;
    const { click, isIn, press, type } = person(app);
    const search: PageSearchFixture["search"] = (query, options) =>
      application.evaluate(
        (_electron, asked) => globalThis.pageSearch.search(asked.query, asked.options),
        { options, query },
      );
    const next = (): ReturnType<PageSearchFixture["step"]> =>
      application.evaluate(() => globalThis.pageSearch.step(true));
    const end = (atMatch: boolean) =>
      application.evaluate((_electron, stay) => globalThis.pageSearch.end(stay), atMatch);
    const settle = () => application.evaluate(() => globalThis.pageSearch.settle());
    const run = (script: string) => evaluate("window", script);
    /** Searches the page as soon as the window has taken the keyboard. Main hears of that last. */
    const find = (query: string) =>
      application.evaluate(async ({ BrowserWindow }, words) => {
        const [window] = BrowserWindow.getAllWindows();
        await window!.webContents.mainFrame.executeJavaScript("take()");
        return globalThis.pageSearch.search(words);
      }, query);
    /** A menu gives the page the keyboard back as it closes, and then Find opens. */
    const findFromMenu = async (query: string) => {
      await run("take()");
      await isIn("window");
      await run("before.focus(); take()");
      await application.evaluate(() => globalThis.hearOfKeyboard());
      return search(query);
    };
    /** Closes Find just before the window gives the page the keyboard back. */
    const close = (atMatch: boolean) =>
      application.evaluate(async ({ BrowserWindow }, stay) => {
        const [window] = BrowserWindow.getAllWindows();
        globalThis.pageSearch.end(stay);
        await window!.webContents.mainFrame.executeJavaScript("before.focus()");
      }, atMatch);
    /** Closes it once the page is on its way back to the match, where it would have stayed. */
    const closeLater = async (atMatch: boolean) => {
      await press("Escape");
      await application.evaluate(async (_electron, stay) => {
        await globalThis.hearOfKeyboard();
        globalThis.pageSearch.end(stay);
      }, atMatch);
    };

    // The page has not been searched before, and one of its frames takes a while to count.
    await click("page");
    await evaluate("far", KEEP_BUSY);
    expect(await find("link")).toBe("1/2");
    await evaluate("far", "clearInterval(busy)");
    await settle();
    // It is at the match by the time Find closes.
    await evaluate("page", "entered = 0");
    await closeLater(true);
    await isIn("near");
    expect(await evaluate("page", "entered")).toBe(0);

    for (const place of FRAMES) {
      // Someone may go somewhere else in the page while it is still on its way to a match.
      await click("near");
      await run("take()");
      await evaluate("near", KEEP_BUSY);
      expect(await search("link")).toBe("1/2");
      // Chromium may only just be moving the focus of the page to the match, wherever one clicks.
      await evaluate("near", "0");
      await click(place);
      await type(place, "ab", "ab");
      await evaluate("near", "clearInterval(busy)");
      await settle();
      await run("take()");
      await isIn("window");
      await run("before.focus()");
      await isIn(place);
      await press("ArrowLeft");

      // The page is as it was once nothing is found, also before Find closes.
      expect(await find("nothing")).toBe("0/0");
      await press("Escape");
      await isIn(place);
      await type(place, "-", "a-b");
      await end(true);

      // They may do something at the match in between.
      expect(await find("link")).toBe("1/2");
      await settle();
      await run("before.focus()");
      await isIn("near");
      await application.evaluate(() => globalThis.useKeyboard());
      await run("take()");
      await isIn("window");
      await closeLater(false);
      await isIn(place);
      await type(place, "-", "a--b");

      // Something is, but is not wanted any more. The page and the window both have the keyboard go
      // back then, and a frame that is busy comes to it later than the others.
      for (const [busy, match, closeFind, reads] of [
        [place, "1/2", close, "a---b"],
        ["far", "2/2", closeLater, "a----b"],
      ] as const) {
        await evaluate(busy, KEEP_BUSY);
        expect(await findFromMenu("link")).toBe("1/2");
        if (match !== "1/2") expect(await next()).toBe(match);
        await settle();
        await closeFind(false);
        await evaluate(busy, "clearInterval(busy)");
        await settle();
        await isIn(place);
        await type(place, "-", reads);
        expect(await evaluate("near", "getSelection().type")).not.toBe("Range");
      }

      // One can follow a link that was found.
      for (const [at, closeFind] of [
        ["near", close],
        ["near", closeLater],
        ["far", close],
        ["far", closeLater],
      ] as const) {
        expect(await find("link")).toBe("1/2");
        await settle();
        await evaluate(place, "entered = 0");
        // Someone may not wait until the page has arrived at the match, as in a busy frame.
        if (at === "far") {
          await evaluate(at, KEEP_BUSY);
          expect(await next()).toBe("2/2");
        }
        await closeFind(true);
        if (at === "far") await evaluate(at, "clearInterval(busy)");
        await settle();
        await isIn(at);
        if (at === "near") expect(await evaluate(place, "entered")).toBe(0);
        expect(await evaluate(at, "String(getSelection())")).toBe("link");
        await evaluate(at, "followed = 0");
        await app.window.keyboard.press("Enter");
        await expect.poll(() => evaluate(at, "followed")).toBe(1);
        await click(place);
      }

      // Another page may come up with Find still open, and someone is already typing in it.
      await type(place, "c", "a----bc");
      expect(await search("link", { byItself: true })).toBe("1/2");
      await settle();
      await isIn(place);
      await type(place, "d", "a----bcd");
      await end(false);
    }

    // Someone goes somewhere else in the page before they close Find, and is still there then.
    await click("near");
    expect(await find("link")).toBe("1/2");
    await settle();
    await click("far");
    await close(false);
    await settle();
    await isIn("far");
    // They can also get there with a key, which nobody hears of.
    await click("near");
    expect(await find("link")).toBe("1/2");
    await settle();
    await run("before.focus()");
    await isIn("near");
    await evaluate("far", "focus(), root.firstChild.focus()");
    expect(await find("lin")).toBe("1/2");
    await settle();
    await close(false);
    await settle();
    await isIn("far");
    // Going on at the match takes them there from wherever they have been,
    expect(await find("link")).toBe("1/2");
    await settle();
    await click("far");
    await run("take()");
    await closeLater(true);
    await settle();
    await isIn("near");
    // unless they go somewhere else before the page has come to it.
    expect(await find("link")).toBe("1/2");
    await settle();
    await evaluate("near", KEEP_BUSY);
    await end(true);
    await click("far");
    await evaluate("near", "clearInterval(busy)");
    await settle();
    await isIn("far");
  }));

/** The fixture also sends Shift while the window hands a page the keyboard. */
const HEAR_LETTERS = `var keys = "";
  addEventListener("keydown", ({ key }) => {
    if (key.length === 1) keys += key;
  })`;

test("keeps the keyboard on a page that reloads with a frame in focus", () =>
  withPages(async (app) => {
    const { click, type, isIn } = person(app);
    const reload = (leave = false) =>
      app.evaluate(
        "window",
        `new Promise(resolve => {
          page.addEventListener("did-finish-load", () => resolve(true), { once: true });
          page.reload();
          ${leave ? "take()" : ""}
        })`,
      );

    await click("near");
    await isIn("near");
    await reload();
    await app.evaluate("page", "field.focus()");
    await type("page", "ab", "ab");

    await click("far");
    await isIn("far");
    await whileMoving(app, () => reload());
    await app.evaluate("page", HEAR_LETTERS);
    await app.window.keyboard.type("cd");
    expect(await app.evaluate("page", "keys")).toBe("cd");

    await click("far");
    await reload(true);
    await type("window", "ef", "ef");
  }));

test("keeps the keyboard where it is when a page removes a frame", () =>
  withPages(async (app) => {
    const { click, isIn, type } = person(app);
    await app.evaluate("page", HEAR_LETTERS);
    // The keyboard moved from one frame straight to another.
    await click("near");
    await click("far");
    await isIn("far");
    await app.evaluate("page", "document.activeElement.remove()");
    await isIn("page");
    await app.window.keyboard.type("ab");
    expect(await app.evaluate("page", "keys")).toBe("ab");

    // It was in a frame within another one, of which the page doesn't hear. The next key tells.
    await app.evaluate(
      "near",
      `const inner = document.createElement("iframe");
      inner.src = location.href;
      inner.style = "position: absolute; top: 0";
      document.body.append(inner);
      new Promise((resolve) => (inner.onload = () => resolve(true)))`,
    );
    await app.window.mouse.click(200, FIELDS.near);
    await expect
      .poll(() => app.evaluate("near", "document.activeElement.localName"))
      .toBe("iframe");
    await app.evaluate("near", "document.activeElement.remove()");
    await app.application.evaluate(({ BrowserWindow }) =>
      globalThis.useKeyboard(BrowserWindow.getAllWindows()[0]!.webContents),
    );
    await isIn("page");
    await app.window.keyboard.type("cd");
    expect(await app.evaluate("page", "keys")).toBe("abcd");

    // It has already moved to another page when the first one takes the frame out.
    await click("near");
    await isIn("near");
    await click("other");
    await isIn("other");
    await type("other", "c", "c");
    await app.evaluate("page", "document.querySelector('iframe').remove()");
    await type("other", "d", "cd");
  }));

test("types a whole string in a frame of another site without exposing it to the page", () =>
  withPages(async (app) => {
    const { click, isIn } = person(app);
    await click("far");
    await isIn("far");
    const id = await app.evaluate<number>("window", "page.getWebContentsId()");
    const contextId: number = await app.application.evaluate(async ({ webContents }, page) => {
      const port = webContents.fromId(page)!.debugger;
      port.attach();
      const { frameTree } = await port.sendCommand("Page.getFrameTree");
      const world = await port.sendCommand("Page.createIsolatedWorld", {
        frameId: frameTree.frame.id,
        worldName: "browser-use-input-guard",
      });
      return world.executionContextId;
    }, id);
    const send: InputPage["send"] = (method, params, sessionId) =>
      app.application.evaluate(
        ({ webContents }, command) =>
          webContents
            .fromId(command.id)!
            .debugger.sendCommand(command.method, command.params, command.sessionId),
        { id, method, params, sessionId },
      );
    const input = new BrowserUseInput({
      send,
      openFrame: async (targetId) => {
        const { sessionId } = (await send("Target.attachToTarget", {
          targetId,
          flatten: true,
        })) as { sessionId: string };
        return sessionId;
      },
    });
    // The client's paste lands on the outer iframe if its script cannot follow the focus.
    await app.evaluate(
      "page",
      "var pasted = false; addEventListener('paste', () => pasted = true)",
    );
    const args = {
      action: "paste",
      typedText: true,
      clipboardItems: [{ entries: [{ mime_type: "text/plain", text: "robot" }] }],
      documentOnly: false,
      requireDocumentFocus: false,
    };
    const expression = `(async () => {
      const pageFunction = () => document.activeElement.dispatchEvent(new Event("paste", { bubbles: true }));
      const data = await pageFunction(${JSON.stringify(args)});
      return { ok: true, data };
    })()`;
    await evaluatePageScript(
      { expression, contextId, awaitPromise: true, returnByValue: true },
      (params) => send("Runtime.evaluate", params),
      (text) =>
        input.perform(
          readPageInput("Input.insertText", { text }),
          undefined,
          new AbortController().signal,
        ),
    );
    expect(await app.evaluate("far", "typed()")).toBe("robot");
    expect(await app.evaluate("page", "pasted")).toBe(false);
  }));
