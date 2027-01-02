import type { ContextMenuParams, NativeImage } from "electron";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { isHttpUrl } from "../../shared/browser-url-policy";
import type {
  BrowserElectronPlatform,
  BrowserWebContentsLike,
} from "../platform/electron/BrowserElectronPlatform";
import {
  canFetchBrowserImage,
  fetchBrowserImage,
  type FetchedBrowserImage,
} from "./browser-image-attachment";

/** A picture, video or sound that someone opened the page menu on. */
export type BrowserPageMediaTarget = BrowserPageFile & Pick<ContextMenuParams, "frame" | "x" | "y">;

/** A file that a page shows, and what the page says about asking for it. */
type BrowserPageFile = Pick<ContextMenuParams, "frameURL" | "srcURL"> &
  Partial<Pick<ContextMenuParams, "referrerPolicy">>;

export class BrowserPageMediaError extends Schema.TaggedError<BrowserPageMediaError>()(
  "BrowserPageMediaError",
  { operation: Schema.String, cause: Schema.Defect() },
) {}

/** Whether the process that draws the page draws this frame of it too. */
const isDrawnWithPage = (frame: BrowserPageMediaTarget["frame"]): boolean =>
  !frame?.parent || (frame.processId === frame.parent.processId && isDrawnWithPage(frame.parent));

export const canCopyBrowserImage = ({ frame, srcURL }: BrowserPageMediaTarget): boolean =>
  isDrawnWithPage(frame) || canFetchBrowserImage(srcURL);

/**
 * What the page sent when it asked for the file itself, by the browser's default policy. Many sites
 * refuse their files to whoever does not say which page they are for. Chromium refuses to send more
 * than that policy allows, and a session's `fetch` passes over the `referrer` of a request.
 */
function requestHeadersFor({
  frameURL,
  referrerPolicy,
  srcURL,
}: BrowserPageFile): Readonly<Record<string, string>> {
  if (!isHttpUrl(frameURL) || !isHttpUrl(srcURL)) return {};
  // Electron types this as an object and hands over the policy's name.
  const policy = String(referrerPolicy);
  const page = new URL(frameURL);
  const file = new URL(srcURL);
  if (policy === "no-referrer") return {};
  if (page.origin === file.origin)
    return { Referer: `${page.origin}${page.pathname}${page.search}` };
  const isDowngrade = page.protocol === "https:" && file.protocol === "http:";
  return policy === "same-origin" || isDowngrade ? {} : { Referer: `${page.origin}/` };
}

/** Takes pictures, videos and sounds out of a page for the person who uses it. */
export class BrowserPageMedia {
  /** What someone asked to save from each page and has not begun to arrive. */
  private readonly saves = new Map<number, Set<string>>();

  constructor(
    private readonly deps: {
      readonly decodeImage: BrowserElectronPlatform["decodeImage"];
      readonly writeImage: (image: NativeImage) => Effect.Effect<void, unknown>;
    },
  ) {}

  fetchImage(
    contents: BrowserWebContentsLike,
    file: BrowserPageFile,
  ): Effect.Effect<FetchedBrowserImage, BrowserPageMediaError> {
    return Effect.tryPromise({
      try: () =>
        fetchBrowserImage({
          fetch: contents.session.fetch.bind(contents.session),
          headers: requestHeadersFor(file),
          sourceUrl: file.srcURL,
        }),
      catch: (cause) => new BrowserPageMediaError({ operation: "fetch-image", cause }),
    });
  }

  /**
   * Chromium copies the picture it has drawn, and of a page only what one process draws. Another
   * site's frame has its own, and asked there it does nothing and says nothing: that picture is
   * fetched and decoded, out of reach of the page it is on.
   */
  copyImage(
    contents: BrowserWebContentsLike,
    target: BrowserPageMediaTarget,
  ): Effect.Effect<void, BrowserPageMediaError> {
    if (isDrawnWithPage(target.frame))
      return Effect.try({
        try: () => contents.copyImageAt(target.x, target.y),
        catch: (cause) => new BrowserPageMediaError({ operation: "copy-image", cause }),
      });
    return this.fetchImage(contents, target).pipe(
      Effect.flatMap((image) =>
        this.deps.decodeImage(image).pipe(
          Effect.flatMap(this.deps.writeImage),
          Effect.mapError((cause) => new BrowserPageMediaError({ operation: "copy-image", cause })),
        ),
      ),
    );
  }

  /** Saves a file as the page's downloads are, and remembers that its person asked for it. */
  save(contents: BrowserWebContentsLike, target: BrowserPageMediaTarget): void {
    const asked = this.saves.get(contents.id) ?? new Set();
    this.saves.set(contents.id, asked.add(target.srcURL));
    contents.downloadURL(target.srcURL, { headers: requestHeadersFor(target) });
  }

  /** Whether a download that begins is one that someone asked to save. Each request counts once. */
  claimSave(webContentsId: number, requestedUrl: string): boolean {
    return this.saves.get(webContentsId)?.delete(requestedUrl) ?? false;
  }

  forget(webContentsId: number): void {
    this.saves.delete(webContentsId);
  }
}
