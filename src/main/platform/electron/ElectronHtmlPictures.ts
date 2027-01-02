import { fileURLToPath, pathToFileURL } from "node:url";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { session, type Session } from "electron";
import { visualizationResources } from "../../../shared/mcp-app/visualization-sandbox";
import { openElectronHiddenPage } from "./ElectronHiddenPage";

/** A phone's column, so a view lays itself out to be read there, at a phone's pixel density. */
const WIDTH = 400;
const SCALE = 3;
/** Long enough for any view worth a glance; the rest is for the computer. */
const MAX_HEIGHT = 2_400;
const LAYOUT_HEIGHT = 800;
const PARTITION = "nodex-html-pictures";

export class ElectronHtmlPictureError extends Schema.TaggedError<ElectronHtmlPictureError>()(
  "ElectronHtmlPictureError",
  { operation: Schema.String, cause: Schema.Defect() },
) {}

export class ElectronHtmlPictures extends Context.Service<
  ElectronHtmlPictures,
  {
    /** Draws an HTML file from end to end in a window no one sees, as a PNG. */
    readonly draw: (file: string) => Effect.Effect<Uint8Array, ElectronHtmlPictureError>;
  }
>()("nodex/main/platform/electron/ElectronHtmlPictures") {}

const remoteResources = visualizationResources.filter((source) => source.startsWith("https://"));
const PASSIVE_RESOURCES = new Set(["script", "stylesheet", "image", "font", "media"]);

/** Compared as paths, since Node and Chromium escape different characters in a file's URL. */
function namesFile(url: string, file: string): boolean {
  try {
    return fileURLToPath(url) === file;
  } catch {
    return false;
  }
}

/** What a view may load is the same here as in its chat: itself and the few public libraries. */
export function mayLoadForHtmlPicture(
  request: { readonly url: string; readonly resourceType: string },
  file: string,
): boolean {
  if (request.url.startsWith("file:"))
    return request.resourceType === "mainFrame" && namesFile(request.url, file);
  if (/^(?:data|blob):/u.test(request.url)) return true;
  return (
    PASSIVE_RESOURCES.has(request.resourceType) &&
    remoteResources.some((source) =>
      source.endsWith("/")
        ? request.url.startsWith(source)
        : request.url === source || request.url.startsWith(`${source}/`),
    )
  );
}

/** Runs in the page: waits for its fonts and for its height to settle, then reports the height. */
async function settledHeight(): Promise<number> {
  await document.fonts.ready;
  const measure = () =>
    Math.ceil(
      Math.max(
        document.documentElement.getBoundingClientRect().bottom,
        ...Array.from(document.body.children, (element) => element.getBoundingClientRect().bottom),
      ) + window.scrollY,
    );
  let height = measure();
  for (let steady = 0, waited = 0; steady < 3 && waited < 20; waited += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const next = measure();
    steady = next === height ? steady + 1 : 0;
    height = next;
  }
  return height;
}

const withinView = (height: number): number =>
  Number.isFinite(height) ? Math.min(MAX_HEIGHT, Math.max(1, Math.ceil(height))) : LAYOUT_HEIGHT;

export const live: Layer.Layer<ElectronHtmlPictures> = Layer.effect(
  ElectronHtmlPictures,
  Effect.gen(function* () {
    // One window at a time: pictures are small and asked for by a reader who scrolls.
    const turn = yield* Semaphore.make(1);
    let current = "";
    let prepared: Session | null = null;
    const partition = () => {
      if (prepared) return prepared;
      const value = session.fromPartition(PARTITION, { cache: false });
      value.setPermissionRequestHandler((_contents, _permission, decide) => decide(false));
      value.setPermissionCheckHandler(() => false);
      value.on("will-download", (event) => event.preventDefault());
      value.webRequest.onBeforeRequest((request, decide) =>
        decide({ cancel: !mayLoadForHtmlPicture(request, current) }),
      );
      prepared = value;
      return value;
    };
    const draw = Effect.fn("ElectronHtmlPictures.draw")(function* (file: string) {
      current = file;
      const page = yield* openElectronHiddenPage({
        viewport: { width: WIDTH, height: LAYOUT_HEIGHT, scale: SCALE },
        session: partition(),
      });
      yield* page.load(pathToFileURL(file).href);
      const height = withinView(Number(yield* page.evaluate(`(${settledHeight.toString()})()`)));
      yield* page.resize({ width: WIDTH, height, scale: SCALE });
      return yield* page.capture({ width: WIDTH, height });
    });
    return ElectronHtmlPictures.of({
      draw: (file) =>
        turn.withPermits(1)(
          draw(file).pipe(
            Effect.scoped,
            Effect.mapError(
              ({ operation, cause }) => new ElectronHtmlPictureError({ operation, cause }),
            ),
            Effect.timeoutOrElse({
              duration: "15 seconds",
              orElse: () =>
                Effect.fail(
                  new ElectronHtmlPictureError({
                    operation: "timeout",
                    cause: new Error("The view took too long to draw"),
                  }),
                ),
            }),
          ),
        ),
    });
  }),
);
