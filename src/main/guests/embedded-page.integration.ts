import { expect, test } from "vite-plus/test";
import { withEmbeddedPages } from "../../../scripts/testing/embedded-pages";

const STYLE = `<style>
  body { margin: 0 }
  input, iframe, webview { display: flex; width: 300px; height: 40px; border: 0; padding: 0 }
  webview { height: 120px }
</style>`;

/** How far down the field of each document is: they are one below the other. */
const FIELDS = { window: 20, page: 60, near: 100, far: 140 } as const;

test("types into the field that was clicked, wherever in an embedded page it is", () =>
  withEmbeddedPages(
    {
      fixture: "embedded-page",
      documents: ({ own, other }) => ({
        window: `${STYLE}<input><webview src="${own}/page"></webview>
          <script>
            var keyboardIn = "";
            addEventListener("click", () => (keyboardIn = document.activeElement.localName), true);
          </script>`,
        page: `${STYLE}<input>
          <iframe src="${own}/near"></iframe>
          <iframe src="${other}/far"></iframe>`,
        near: `${STYLE}<input>`,
        far: `${STYLE}<input>`,
      }),
    },
    async ({ evaluate, pointAt, window }) => {
      const click = async (place: keyof typeof FIELDS) => {
        await pointAt(place, 20, FIELDS[place]);
        await evaluate("window", "keyboardIn = ''");
        await window.mouse.down();
        await window.mouse.up();
        // The window hears of every click, and by then it knows who has the keyboard.
        const taken = place === "window" ? "input" : "webview";
        await expect.poll(() => evaluate("window", "keyboardIn")).toBe(taken);
      };
      for (const place of ["page", "near", "far"] as const) {
        await click("window");
        await click(place);
        await window.keyboard.type("word");
        const value = () => evaluate(place, "document.querySelector('input').value");
        await expect.poll(value, { message: place }).toBe("word");
      }
    },
  ));
