import { randomUUID } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import { session as electronSession, type Session } from "electron";
import { PluginMcpBroker } from "../../host/agent-plugins/broker";
import { packageFilesNode } from "../../host/agent-plugins/PackageFilesNode";
import { pluginInstallation } from "../../host/agent-plugins/PluginCatalog";
import { ModRegistry } from "../../host/mods/ModRegistry";
import { compileModUi, modUiDocument } from "../../host/mods/ModUiBundle";
import { modUiSurfaceOf, modViewPlacements } from "../../shared/agent-plugins/app-entrypoints";
import type { PluginAppLaunchInput } from "../../shared/agent-plugins/launch-input";
import type { PluginMcpLeaseScope } from "../../shared/agent-plugins/mcp-lease";
import type { AgentPluginPackage } from "../../shared/agent-plugins/types";
import { APP_RENDERER_URL } from "../../shared/app-renderer-policy";
import { isModHostOnlyTool } from "../../shared/mods/manifest";
import {
  MOD_PREVIEW_DRAW,
  MOD_PREVIEW_ROUTE,
  MOD_PREVIEW_WIDTHS,
  type ModPreviewPicture,
} from "../../shared/mods/ui/preview";
import { MainConfig } from "../app/MainConfig";
import { CoreAuthority } from "../core-runtime/CoreAuthority";
import { denyGuestPermissionsAndDownloads } from "../guests/isolated-guest-policy";
import { getMainLocale } from "../i18n/main-intl";
import {
  localMcpAppHtmlResponse,
  readLocalMcpAppDocument,
} from "../mcp-app/mcp-app-local-document";
import { configurePageFileHtmlNetwork } from "../page-files/page-file-html-network";
import { openElectronHiddenPage } from "../platform/electron/ElectronHiddenPage";
import { ModPreview, ModPreviewError, type ModPreviewInput } from "./ModPreview";
import { makeModPreviewRun, type ModPreviewRunOptions } from "./ModPreviewRun";

/** Kept in memory only, and emptied before each run. */
const PARTITION = "nodex-mod-preview";
/** Two sites, so the Mod's code runs in a process of its own and cannot touch Nodex's end. */
const HOST_ORIGIN = "https://nodex-preview.invalid";
const VIEW_ORIGIN = "https://mod-view.invalid";
const MESSAGES = "nodexPreviewMessage";
const HOST_DOCUMENT = `<!doctype html><meta charset="utf-8"><iframe src="${VIEW_ORIGIN}/"></iframe><script>
addEventListener("message", (event) => {
  if (event.source === frames[0]) ${MESSAGES}(JSON.stringify(event.data));
});
</script>`;
const HOST_POLICY = `default-src 'none'; script-src 'unsafe-inline'; frame-src ${VIEW_ORIGIN}`;

const SCALE = 2;
const MIN_HEIGHT = 48;
const MAX_HEIGHT = 1_600;
/** Leaves room for the outline in one tool result. */
const MAX_PICTURE_BYTES = 480 * 1024;
const DRAW_LIMIT = "20 seconds";
const DEADLINE = "60 seconds";

const fail = (message: string) => Effect.fail(new ModPreviewError({ message }));

export const live = Layer.effect(
  ModPreview,
  Effect.gen(function* () {
    const registry = yield* ModRegistry;
    const broker = yield* PluginMcpBroker;
    const config = yield* MainConfig;
    const { identity } = yield* CoreAuthority;
    // One preview at a time: each has the partition to itself.
    const turn = yield* Semaphore.make(1);
    let html = "";
    let prepared: Session | null = null;

    const isolatedSession = Effect.gen(function* () {
      if (!prepared) {
        const created = electronSession.fromPartition(PARTITION, { cache: false });
        denyGuestPermissionsAndDownloads(created);
        yield* configurePageFileHtmlNetwork(created);
        created.webRequest.onBeforeRequest(({ url }, decide) =>
          decide({ cancel: url !== `${HOST_ORIGIN}/` && url !== `${VIEW_ORIGIN}/` }),
        );
        created.protocol.handle("https", ({ url }) => {
          if (url === `${HOST_ORIGIN}/`) return localMcpAppHtmlResponse(HOST_DOCUMENT, HOST_POLICY);
          if (url !== `${VIEW_ORIGIN}/`) return new Response(null, { status: 404 });
          const document = readLocalMcpAppDocument({ html }, HOST_ORIGIN);
          return localMcpAppHtmlResponse(document.html, document.policy);
        });
        prepared = created;
      }
      const session = prepared;
      yield* Effect.promise(() => session.clearStorageData());
      return session;
    });

    /** The view's own server, as the person approved it when they loaded the Mod. */
    const toolCaller = Effect.fnUntraced(function* (
      modId: string,
      root: string,
      pkg: AgentPluginPackage,
      serverKey: string,
    ) {
      const scope: PluginMcpLeaseScope = {
        pluginId: modId,
        generation: pkg.digest,
        serverKey,
        project: { spaceId: identity.libraryId, projectId: null },
        principal: { kind: "interface-view", id: randomUUID() },
      };
      const lease = yield* Effect.acquireRelease(
        broker.openLease(scope, pluginInstallation(config.nodexHome, modId, root, pkg), {
          approval: ({ tool }) =>
            Effect.succeed(isModHostOnlyTool(pkg.mod, serverKey, tool.name) ? "deny" : "allow"),
        }),
        ({ id }) => broker.revokeLease(id),
      ).pipe(
        Effect.mapError(
          () => new ModPreviewError({ message: `The Mod’s server "${serverKey}" did not start.` }),
        ),
      );
      const call: NonNullable<ModPreviewRunOptions["callTool"]> = (name, args) =>
        broker
          .callTool(scope, lease, name, args)
          .pipe(Effect.mapError(() => ({ message: `The Mod server could not call "${name}".` })));
      return call;
    });

    const draw = Effect.fnUntraced(function* (picture: ModPreviewPicture) {
      const width = MOD_PREVIEW_WIDTHS[picture.surface];
      const viewport = { width, height: MAX_HEIGHT };
      const page = yield* openElectronHiddenPage({
        viewport: { ...viewport, scale: SCALE },
        theme: picture.theme,
      });
      const url = new URL(config.rendererUrl ?? APP_RENDERER_URL);
      url.searchParams.set("initialRoute", MOD_PREVIEW_ROUTE);
      yield* page.load(url.href);
      const drawn = yield* page.evaluate(`(async () => {
        while (!window.${MOD_PREVIEW_DRAW}) await new Promise((next) => setTimeout(next, 20));
        return window.${MOD_PREVIEW_DRAW}(${JSON.stringify(picture)});
      })()`);
      const fullHeight = Math.max(MIN_HEIGHT, Math.floor(Number(drawn)) || 0);
      const height = Math.min(MAX_HEIGHT, fullHeight);
      if (picture.surface === "sidebar") {
        // A section's controls show while the pointer is over its heading.
        yield* page.hover(width / 2, 12);
        yield* Effect.sleep("150 millis");
      }
      const sharp = yield* page.capture({ width, height });
      const png =
        sharp.byteLength > MAX_PICTURE_BYTES
          ? yield* page.resize(viewport).pipe(Effect.andThen(page.capture({ width, height })))
          : sharp;
      return { png, width, height, fullHeight };
    }, Effect.scoped);

    const preview = Effect.fn("ModPreview.preview")(function* (input: ModPreviewInput) {
      const { id, theme = "light", language = getMainLocale(), steps = [] } = input;
      const mod = yield* registry
        .readPackage(id)
        .pipe(Effect.mapError(({ message }) => new ModPreviewError({ message })));
      // Steps in any other Mod's view would use its server for an Agent nobody gave it to.
      if (!mod?.package || mod.record.source.kind !== "develop")
        return yield* fail("Preview a Mod you are writing. Load its folder with develop first.");
      const views = mod.package.mod?.views ?? [];
      const view = views.find((candidate) => candidate.id === input.view);
      if (!view)
        return yield* fail(
          `The Mod has no view "${input.view}". ${
            views.length > 0
              ? `It has ${views.map((known) => `"${known.id}"`).join(", ")}.`
              : "See its diagnostics."
          }`,
        );
      if (!("ui" in view))
        return yield* fail(
          `"${view.id}" draws its own HTML. Open its page in a browser to see it; preview is for views with a ui source.`,
        );
      const places = modViewPlacements(view).map(({ kind }) => modUiSurfaceOf(kind));
      const surface = input.surface ?? places[0];
      if (!surface || !places.includes(surface))
        return yield* fail(`"${view.id}" opens in: ${places.join(", ")}.`);
      if (surface === "page" && !input.page)
        return yield* fail("A view beside a Page needs a sample page: { title, markdown }.");
      if (surface === "file" && !input.file)
        return yield* fail("A view for a file needs a sample file: { name, text }.");

      const base = { surface, theme, language };
      const files = yield* packageFilesNode
        .open(mod.root)
        .pipe(Effect.mapError(() => new ModPreviewError({ message: "The folder is unreadable." })));
      const compiled = yield* compileModUi(files, view.ui).pipe(
        Effect.mapError(() => new ModPreviewError({ message: "The folder is unreadable." })),
      );
      if (compiled.problems.length > 0)
        return {
          ...base,
          tree: null,
          stopped: null,
          settled: true,
          problems: compiled.problems,
          asked: [],
          picture: null,
        };

      const file = input.file && {
        resourceUri: `nodex-preview:///${encodeURIComponent(input.file.name)}`,
        text: input.file.text,
      };
      const launch: PluginAppLaunchInput = {
        ...(surface === "page" && input.page && { page: { id: "preview", ...input.page } }),
        ...(surface === "file" &&
          input.file &&
          file && { file: { name: input.file.name, resourceUri: file.resourceUri } }),
      };
      html = yield* modUiDocument(compiled, surface, launch);
      const session = yield* isolatedSession;
      const callTool =
        view.server === undefined
          ? undefined
          : yield* toolCaller(id, mod.root, mod.package, view.server);
      let receive: (message: unknown) => void = () => {};
      const page = yield* openElectronHiddenPage({
        viewport: { width: MOD_PREVIEW_WIDTHS[surface], height: 600 },
        session,
        theme,
        messages: {
          name: MESSAGES,
          receive: (message) => receive(JSON.parse(message)),
        },
      });
      const run = yield* makeModPreviewRun({
        surface,
        context: {
          theme,
          locale: language,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        },
        stored: input.stored,
        file,
        callTool,
        send: (message) =>
          page
            .evaluate(
              `frames[0].postMessage(${JSON.stringify({ jsonrpc: "2.0", ...message })}, "${VIEW_ORIGIN}")`,
            )
            .pipe(Effect.ignore),
      });
      receive = run.receive;
      yield* page.load(`${HOST_ORIGIN}/`);

      let settled = yield* run.settle;
      let stopped: { readonly step: number; readonly message: string } | null = null;
      for (const [index, step] of steps.entries()) {
        const problem = yield* run.perform(step);
        if (problem === null) continue;
        stopped = { step: index + 1, message: problem };
        break;
      }
      if (steps.length > 0) settled = yield* run.settle;
      const { tree, problems, asked } = run.read();
      const picture =
        tree === null
          ? null
          : yield* draw({
              tree,
              surface,
              theme,
              locale: language,
              view: { id: view.id, title: view.title },
              ...(mod.package.mod?.localizations && {
                localizations: mod.package.mod.localizations,
              }),
            }).pipe(
              // The outline is worth having without its picture.
              Effect.timeout(DRAW_LIMIT),
              Effect.tapError((error) =>
                Effect.logWarning("A Mod preview could not be drawn", error),
              ),
              Effect.orElseSucceed(() => null),
            );
      return {
        ...base,
        tree,
        stopped,
        settled,
        problems: problems.map((problem) => ({
          ...problem,
          path: problem.path || view.ui.replace(/^\.\//u, ""),
        })),
        asked,
        picture,
      };
    }, Effect.scoped);

    return ModPreview.of({
      preview: (input) =>
        turn.withPermits(1)(
          preview(input).pipe(
            Effect.mapError((error) =>
              error instanceof ModPreviewError
                ? error
                : new ModPreviewError({ message: "The preview could not run." }),
            ),
            Effect.timeoutOrElse({
              duration: DEADLINE,
              orElse: () => fail("The preview took too long."),
            }),
          ),
        ),
    });
  }),
);
