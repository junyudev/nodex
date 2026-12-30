import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import { app, BrowserWindow, type WebContents } from "electron";
import path from "node:path";
import { BrowserPageSearches } from "../../../src/main/browser/browser-page-searches";

/** Each answers with the match the page is at and how many it has, such as "2/6". */
export interface PageSearchFixture {
  readonly search: (query: string) => Promise<string>;
  readonly step: (forward: boolean) => Promise<string>;
}
declare global {
  var pageSearch: PageSearchFixture;
}

const argument = (name: string) => process.argv[process.argv.indexOf(name) + 1]!;
app.setPath("userData", path.join(argument("--home"), "user-data"));

/** The app's searches of a page that is embedded in the window, which keeps the keyboard. */
const program = Effect.gen(function* () {
  yield* Effect.promise(() => app.whenReady());
  const fork = yield* FiberSet.makeRuntime();
  const window = new BrowserWindow({ width: 800, height: 600, webPreferences: { webviewTag: true } });
  const attached = new Promise<WebContents>((resolve) =>
    window.webContents.once("did-attach-webview", (_event, contents) => resolve(contents)),
  );
  yield* Effect.promise(() => window.loadURL(argument("--url")));
  window.webContents.focus();
  const contents = yield* Effect.promise(() => attached);

  let query = "";
  let answer = (_found: string) => {};
  const answered = () => new Promise<string>((resolve) => (answer = resolve));
  const searches = new BrowserPageSearches(fork, (_contents, forward) =>
    searches.begin(contents, query, forward),
  );
  contents.on("found-in-page", (_event, result) => {
    const found = searches.read(contents, result);
    if (found) answer(`${found.activeMatchOrdinal}/${found.matchCount}`);
  });
  globalThis.pageSearch = {
    search: (next) => {
      const found = answered();
      query = next;
      searches.begin(contents, query);
      return found;
    },
    step: (forward) => {
      const found = answered();
      searches.step(contents, query, forward);
      return found;
    },
  };
  yield* Effect.callback<void>((resume) => {
    const quit = () => resume(Effect.void);
    app.once("before-quit", quit);
    return Effect.sync(() => app.removeListener("before-quit", quit));
  });
}).pipe(Effect.scoped);
NodeRuntime.runMain(program, { disableErrorReporting: true });
