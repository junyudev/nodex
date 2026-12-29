import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Scope from "effect/Scope";
import { z } from "zod";
import { DEFAULT_BROWSER_PAGE_ZOOM } from "../../shared/browser/browser-page-zoom";
import { BrowserZoomPercentSchema } from "../../shared/browser/browser-schemas";
import { makeDurableFile, type DurableFileError } from "../durable-file";

const StoreSchema = z
  .object({
    schemaVersion: z.literal(1),
    sites: z.array(
      z.object({ site: z.string().min(1), zoomPercent: BrowserZoomPercentSchema }).strict(),
    ),
  })
  .strict();

/** What each site is zoomed to, in percent. A site is at 100 until its person changes that. */
export interface BrowserSiteZooms {
  readonly get: (url: string) => number;
  /** Takes effect at once, so that a page keeps up with a held key, and is saved soon after. */
  readonly set: (url: string, zoomPercent: number) => Effect.Effect<void>;
}

/** A site is a host, on any port. Addresses without a host are one site for each scheme. */
function siteOf(address: string): string {
  const url = URL.parse(address);
  return url?.hostname.replace(/\.$/u, "") || url?.protocol || address;
}

export const makeBrowserSiteZoomStore = Effect.fnUntraced(function* (
  filePath: string,
): Effect.fn.Return<BrowserSiteZooms, DurableFileError, FileSystem.FileSystem | Scope.Scope> {
  const file = yield* makeDurableFile<ReadonlyMap<string, number>>({
    filePath,
    empty: () => new Map(),
    decode: (contents) =>
      new Map(
        StoreSchema.parse(JSON.parse(contents)).sites.map(({ site, zoomPercent }) => [
          site,
          zoomPercent,
        ]),
      ),
    encode: (zooms) =>
      JSON.stringify(
        StoreSchema.parse({
          schemaVersion: 1,
          sites: Array.from(zooms, ([site, zoomPercent]) => ({ site, zoomPercent })),
        }),
      ),
  });
  return {
    get: (url) => file.current().get(siteOf(url)) ?? DEFAULT_BROWSER_PAGE_ZOOM,
    set: (url, zoomPercent) =>
      file.change((zooms) => {
        const next = new Map(zooms);
        if (zoomPercent === DEFAULT_BROWSER_PAGE_ZOOM) next.delete(siteOf(url));
        else next.set(siteOf(url), zoomPercent);
        return next;
      }, "1 second"),
  };
});
