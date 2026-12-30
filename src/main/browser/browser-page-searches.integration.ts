import { expect, test } from "vite-plus/test";
import { withEmbeddedPages } from "../../../scripts/testing/embedded-pages";
import type { PageSearchFixture } from "../../../tests/fixtures/page-search/electron-main";

/**
 * Two sites, by turns: a page, a frame of the other site far down in it within a component, one of
 * its own inside that, and a plain one at the end. A screen or more is between the page's words.
 */
const documents = ({ own, other }: { readonly own: string; readonly other: string }) => ({
  window: `<input autofocus><webview src="${own}/page"></webview>`,
  page: `<p>early word</p>
    <p style="margin: 2000px 0">late word</p>
    <div><template shadowrootmode="open">
      <iframe src="${other}/frame"></iframe>
    </template></div>
    <iframe src="${other}/last"></iframe>`,
  frame: `<p>word</p><iframe src="${own}/inside"></iframe><p>word</p>`,
  inside: "<p>word</p><p>word</p>",
  last: "<p>word</p>",
});

/** Leaves a document hardly any time to paint, and has it say when it has painted in view. */
const KEEP_BUSY = `var painted = false, busy = setInterval(() => {
    const until = performance.now() + 60;
    while (performance.now() < until);
  });
  new IntersectionObserver(([{ isIntersecting }]) => {
    painted ||= isIntersecting;
  }).observe(document.querySelector("p"));`;
const NEXT_FRAMES = `new Promise((painted) =>
  requestAnimationFrame(() => requestAnimationFrame(() => painted())))`;

test("finds every word in a page and its frames while the window has the keyboard", () =>
  withEmbeddedPages({ fixture: "page-search", documents }, async ({ application, evaluate }) => {
    const search = (query: string): ReturnType<PageSearchFixture["search"]> =>
      application.evaluate((_electron, words) => globalThis.pageSearch.search(words), query);
    const steps = async (count: number, forward: boolean) => {
      const found: string[] = [];
      for (let step = 0; step < count; step += 1)
        found.push(
          await application.evaluate((_electron, on) => globalThis.pageSearch.step(on), forward),
        );
      return found;
    };
    const place = () => evaluate("page", "scrollY");
    const found = (...matches: number[]) => matches.map((match) => `${match}/7`);

    expect(await search("word")).toBe("1/7");
    expect(await steps(8, true)).toEqual(found(2, 3, 4, 5, 6, 7, 1, 2));
    expect(await steps(8, false)).toEqual(found(1, 7, 6, 5, 4, 3, 2, 1));

    // Chromium does not paint a frame while it is out of view, and would never scroll to it.
    await expect.poll(place).toBe(0);
    expect(await steps(2, true)).toEqual(found(2, 3));
    await expect.poll(place).toBeGreaterThan(3000);

    // Words that only occur above the match the page is at are gone back to.
    expect(await search("late")).toBe("1/1");
    await expect.poll(place).toBeLessThan(3000);
    expect(await search("early")).toBe("1/1");
    await expect.poll(place).toBe(0);

    // A page that names the part in view in its address is still the same page. Another entry in the
    // history with another address is another page.
    expect(await search("word")).toBe("1/7");
    await evaluate("page", "history.replaceState(null, '', '/page/part')");
    expect(await steps(1, true)).toEqual(found(2));
    await evaluate("page", "history.pushState(null, '', '#part')");
    expect(await steps(1, false)).toEqual(found(1));
    expect(await steps(1, true)).toEqual(found(2));
    await evaluate("page", "history.pushState(null, '', '/page/other')");
    expect(await steps(1, true)).toEqual(found(1));

    // A frame goes to its match when it next paints, however late that is. By then something else
    // may be searched for, and it must not take the page along.
    await evaluate("page", "document.querySelector('div').remove()");
    expect(await search("word")).toBe("1/3");
    await evaluate("last", KEEP_BUSY);
    expect(await steps(1, false)).toEqual(["3/3"]);
    await expect.poll(place, { interval: 5 }).toBeGreaterThan(1900);
    expect(await search("early")).toBe("1/1");
    await expect.poll(() => evaluate("last", "painted")).toBe(true);
    await evaluate("page", NEXT_FRAMES);
    expect(await place()).toBe(0);
    await evaluate("last", "clearInterval(busy)");

    // A page that has lost everything it had found says so.
    expect(await search("word")).toBe("1/3");
    await evaluate("page", "document.body.replaceChildren()");
    expect(await steps(1, true)).toEqual(["0/0"]);
  }));
