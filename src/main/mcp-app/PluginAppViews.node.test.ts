import { ASYNC_WAIT_TIMEOUT_MS } from "../../../config/test-timeouts";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { BrowserWindow } from "electron";
import { expect, vi } from "vitest";
import { makeAgentPluginReader } from "../../host/agent-plugins/AgentPluginReader";
import { makePluginMcpBroker } from "../../host/agent-plugins/broker";
import { packageFilesNode } from "../../host/agent-plugins/PackageFilesNode";
import type { PluginAppBinding } from "../../shared/agent-plugins/app-binding";
import type { CatalogPlugin } from "../../host/agent-plugins/PluginCatalog";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import type { PluginMcpLeaseScope } from "../../shared/agent-plugins/mcp-lease";
import type { PluginAppViewEvent } from "../../shared/agent-plugins/ipc";
import { readWorkspaceFileBinary } from "../workspace-files-service";
import { MOD_VIEW_METHODS } from "../../shared/mods/nodex-tools";
import { ModBackground } from "../../host/mods/ModBackground";
import { ModNodexTools, type ModNodexToolsService } from "../mods/ModNodexTools";
import { ElectronClipboard } from "../platform/electron/ElectronClipboard";
import { ElectronDesktop } from "../platform/electron/ElectronDesktop";
import { makeModStorage, ModStorage } from "../../host/mods/ModStorage";
import type { ModRecord } from "../../shared/mods/registry";
import { MOD_UI_METHODS } from "../../shared/mods/ui/protocol";
import { modManifestFixture } from "../../shared/mods/manifest.testkit";
import { makePluginAppViews } from "./PluginAppViews";

// The desktop services are supplied by layers; this suite runs on host Node.
vi.mock("electron", () => ({}));

const root = fileURLToPath(
  new URL("../../host/agent-plugins/fixtures/workbench-app/", import.meta.url),
);
const project = { spaceId: "space", projectId: "field" };
const pluginId = "workbench-field-notes@nodex-mods";
const unexpectedNativeCall = (): never => {
  throw new Error("Unexpected native operation");
};
const unusedImageDecoders = {
  createImageFromBuffer: unexpectedNativeCall,
  createImageFromDataUrl: unexpectedNativeCall,
};
const desktopTestLayer = (chooseDestination: ElectronDesktop["Service"]["chooseDestination"]) =>
  Layer.succeed(ElectronDesktop, { chooseDestination } as ElectronDesktop["Service"]);
const unusedStorage = Layer.mock(ModStorage, { changes: Stream.never });
const unusedHostMethods = Layer.mergeAll(
  Layer.mock(ModNodexTools, {}),
  Layer.mock(ModBackground, {}),
  unusedStorage,
  Layer.mock(ElectronClipboard, unusedImageDecoders),
  desktopTestLayer(unexpectedNativeCall),
);

/** The workbench package with these views in place of its own. */
const modPackage = Effect.fnUntraced(function* (
  views: readonly object[],
  files: Readonly<Record<string, string>>,
) {
  const packageRoot = yield* Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "nodex-view-mod-"))),
    (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
  );
  yield* Effect.promise(async () => {
    await mkdir(join(packageRoot, "app.jyu.nodex"));
    await writeFile(join(packageRoot, "plugin.json"), await readFile(join(root, "plugin.json")));
    await writeFile(
      join(packageRoot, "app.jyu.nodex/mod.json"),
      JSON.stringify({ version: 1, views }),
    );
    for (const [path, text] of Object.entries(files))
      await writeFile(join(packageRoot, path), text);
  });
  const read = yield* makeAgentPluginReader(packageFilesNode).read(packageRoot);
  if (read.status !== "loaded") throw new Error("Fixture could not be loaded");
  return {
    id: pluginId,
    scope: { kind: "all" },
    root: packageRoot,
    package: read.package,
  } satisfies CatalogPlugin;
});

it.live(
  "launches plugin and Mod apps in their configured placements with scoped context and revokes their broker grants",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dataRoot = yield* Effect.acquireRelease(
          Effect.promise(() => mkdtemp(join(tmpdir(), "nodex-plugin-app-"))),
          (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
        );
        const plugin = yield* makeAgentPluginReader(packageFilesNode).read(root);
        if (plugin.status !== "loaded") throw new Error("Fixture could not be loaded");
        const broker = yield* makePluginMcpBroker({
          executableSearchPath: [dirname(process.execPath)],
          windowsSystemRoot: process.env.SYSTEMROOT,
          resolveHeaders: () => Effect.succeed({}),
        });
        const pluginEntry: CatalogPlugin = {
          id: pluginId,
          scope: { kind: "projects", projectIds: [project.projectId] },
          root,
          package: plugin.package,
        };
        let entries: readonly CatalogPlugin[] = [pluginEntry];
        const changes = yield* PubSub.unbounded<void>();
        const page = { id: "page", title: "Field Notes", markdown: "Clear skies." };
        let pageProjectId: string | null = project.projectId;
        let pageReads = 0;
        const scopes: PluginMcpLeaseScope[] = [];
        const file = { hostId: "local", path: join(dataRoot, "weather.fieldnote") };
        yield* Effect.promise(() => writeFile(file.path, "Clear skies"));
        const changed = yield* Deferred.make<PluginAppViewEvent>();
        const revoked = yield* Deferred.make<PluginAppViewEvent>();
        let watchedViewId: string | undefined;
        const owner = {
          windowId: 1,
          generation: "renderer",
          spaceId: project.spaceId,
          emit: (event: PluginAppViewEvent) => {
            if (event.kind === "revoked" && event.viewId !== watchedViewId) return;
            Deferred.doneUnsafe(
              event.kind === "revoked" ? revoked : changed,
              Effect.succeed(event),
            );
          },
        };
        const views = yield* makePluginAppViews({
          broker: {
            ...broker,
            openLease: (scope, ...args) => {
              scopes.push(scope);
              return broker.openLease(scope, ...args);
            },
          },
          files: {
            binary: (input) =>
              Effect.tryPromise(() => readWorkspaceFileBinary(input)).pipe(Effect.orDie),
          },
          home: dataRoot,
          documentsPath: dataRoot,
          windowFor: () => null,
          catalog: () => Effect.sync(() => entries),
          changes: Stream.fromPubSub(changes),
          findSessionLocation: (sessionId) =>
            Effect.succeed(sessionId === "chat" ? { projectId: project.projectId } : null),
          ownerIsCurrent: () => true,
          findPageLocation: (id) =>
            Effect.sync(() => (id === page.id ? { projectId: pageProjectId } : null)),
          readPage: (id) =>
            Effect.sync(() => {
              expect(id).toBe(page.id);
              pageReads++;
              return page;
            }),
          pageChanges: () => Stream.empty,
          reportProblem: () => Effect.void,
          projectIsActive: () => Effect.succeed(true),
        });
        const catalog = yield* views.list(project);
        expect(catalog.map(({ entry }) => entry.kind)).toEqual(["global", "thread", "file"]);
        expect(yield* views.list({ ...project, projectId: "other" })).toEqual([]);
        expect(yield* views.list({ ...project, projectId: null })).toEqual([]);
        entries = [{ ...pluginEntry, scope: { kind: "all" } }];
        expect(
          (yield* views.list({ ...project, projectId: null })).map(({ entry }) => entry.kind),
        ).toEqual(["global", "thread", "file"]);
        entries = [pluginEntry];
        const global = {
          kind: "global",
          projectId: project.projectId,
          pluginId,
          entryId: '["notes","open_notes","global"]',
        } satisfies PluginAppBinding;
        const globalView = yield* views.open(owner, global);
        expect(globalView.toolInput).toEqual({});
        expect(globalView.toolResult).toMatchObject({ structuredContent: { received: {} } });
        expect(globalView.resource.html).toContain("Field Notes");
        expect(
          yield* views.request(owner, globalView.viewId, "tools/call", { name: "open_notes" }),
        ).toMatchObject({ structuredContent: { received: {} } });
        yield* views.close(owner, globalView.viewId);

        const thread = {
          ...global,
          kind: "thread",
          sessionId: "chat",
          entryId: '["notes","open_notes","thread"]',
        } as const;
        expect(
          yield* Effect.flip(views.open(owner, { ...thread, sessionId: "other" })),
        ).toMatchObject({ code: "app_unavailable" });
        const threadView = yield* views.open(owner, thread);
        watchedViewId = threadView.viewId;
        expect(threadView.toolInput).toEqual({});
        expect(scopes.at(-1)).toMatchObject({
          project,
          pluginId,
          principal: { kind: "interface-view", id: threadView.viewId, sessionId: "chat" },
        });
        entries = [{ ...pluginEntry, scope: { kind: "projects", projectIds: ["other"] } }];
        yield* PubSub.publish(changes, undefined);
        expect(
          yield* Deferred.await(revoked).pipe(Effect.timeout(ASYNC_WAIT_TIMEOUT_MS)),
        ).toMatchObject({
          kind: "revoked",
          viewId: threadView.viewId,
        });
        entries = [pluginEntry];
        const binding = {
          ...global,
          kind: "file",
          entryId: '["notes","open_notes","file"]',
          file,
        } as const;
        const launch = yield* views.open(owner, binding);
        const uri = launch.toolInput.file?.resourceUri;
        expect(uri).toMatch(/^host-resource:\/\/[a-f0-9-]+$/u);
        expect(launch.toolInput).toEqual({ file: { name: "weather.fieldnote", resourceUri: uri } });
        expect(launch.toolResult).toMatchObject({
          structuredContent: { received: launch.toolInput },
        });
        const request = (method: string, params: unknown) =>
          views.request(owner, launch.viewId, method, params);
        const text = yield* request("resources/read", {
          uri,
          _meta: { "openai/resource": { representation: "text" } },
        });
        expect(text).toMatchObject({
          contents: [
            { uri, text: "Clear skies", _meta: { "openai/resource": { writable: false } } },
          ],
        });
        expect(yield* request("resources/read", { uri })).toMatchObject({
          contents: [{ uri, blob: Buffer.from("Clear skies").toString("base64") }],
        });
        for (const method of ["resources/read", "resources/subscribe", "resources/unsubscribe"]) {
          expect(
            yield* Effect.flip(request(method, { uri: "file:///another.fieldnote" })),
          ).toMatchObject({ code: "resource_not_granted" });
        }
        expect(
          yield* Effect.flip(request("openai/resources/write", { uri, text: "Cloudy" })),
        ).toMatchObject({ code: "unsupported" });
        expect(
          yield* Effect.flip(
            views.request({ ...owner, generation: "next" }, launch.viewId, "resources/read", {
              uri,
            }),
          ),
        ).toMatchObject({ code: "app_unavailable" });

        yield* request("resources/subscribe", { uri });
        yield* Effect.promise(() => writeFile(file.path, "Light clouds"));
        expect(
          yield* Deferred.await(changed).pipe(Effect.timeout(ASYNC_WAIT_TIMEOUT_MS)),
        ).toMatchObject({
          kind: "resource-updated",
          viewId: launch.viewId,
          uri,
        });
        yield* request("resources/unsubscribe", { uri });

        const mod = modManifestFixture({
          version: 1,
          views: [
            {
              id: "field-page",
              title: "Field Notes",
              server: "notes",
              tool: "open_notes",
              in: ["page"],
            },
          ],
          commands: [
            { id: "check", title: "Check", server: "notes", tool: "open_notes", context: ["chat"] },
            {
              id: "summarize",
              title: "Summarize",
              server: "notes",
              tool: "open_notes",
              context: ["page", "project"],
            },
          ],
          themes: [{ id: "field", title: "Field", accent: { light: "#2f6b3a" } }],
        });
        const modPlugin = { ...pluginEntry, package: { ...plugin.package, mod } };
        entries = [modPlugin];
        const pageEntry = (yield* views.list(project)).find(({ entry }) => entry.kind === "page");
        if (!pageEntry) throw new Error("Mod Page entry missing");
        const pageBinding = {
          ...global,
          kind: "page",
          pageId: page.id,
          entryId: pageEntry.entry.id,
        } as const;
        const command = {
          pluginId,
          commandId: "check",
          projectId: project.projectId,
          pageId: page.id,
          sessionId: "chat",
        };
        expect(yield* views.listCommands(null)).toEqual([]);
        // The accent is the whole app's, so a Mod limited to some Projects offers none.
        expect(yield* views.listThemes).toEqual([]);
        expect((yield* views.listCommands(project.projectId)).map(({ id }) => id)).toEqual([
          "check",
          "summarize",
        ]);
        const commandResult = yield* views.runCommand(owner, command);
        expect(JSON.parse(commandResult.text)).toEqual({ chat: { sessionId: "chat" } });
        expect(pageReads).toBe(0);
        expect(commandResult.view).toMatchObject(pageBinding);
        const noChat = yield* views.runCommand(owner, { ...command, sessionId: "missing" });
        expect(JSON.parse(noChat.text)).toEqual({});
        const summary = yield* views.runCommand(owner, { ...command, commandId: "summarize" });
        expect(JSON.parse(summary.text)).toEqual({
          page,
          project: { projectId: project.projectId },
        });

        const pageView = yield* views.open(owner, pageBinding);
        expect(pageView.toolResult).toMatchObject({ structuredContent: { received: { page } } });
        expect(pageReads).toBe(2);
        expect(
          yield* Effect.flip(
            views.request(owner, pageView.viewId, "tools/call", { name: "open_notes" }),
          ),
        ).toMatchObject({ code: "tool_not_granted" });
        pageProjectId = null;
        expect(yield* Effect.flip(views.open(owner, pageBinding))).toMatchObject({
          code: "app_unavailable",
        });
        expect(pageReads).toBe(2);
        expect((yield* views.runCommand(owner, command)).view).toBeUndefined();
        entries = [{ ...modPlugin, scope: { kind: "all" } }];
        expect((yield* views.listThemes).map(({ id }) => id)).toEqual(["field"]);
        expect((yield* views.open(owner, { ...pageBinding, projectId: null })).toolInput).toEqual({
          page,
        });

        // Disable the installation while a view is live.
        entries = [];
        yield* PubSub.publish(changes, undefined);
        expect(yield* Effect.flip(request("resources/read", { uri }))).toMatchObject({
          code: "app_unavailable",
        });
        expect(yield* Effect.flip(views.open(owner, binding))).toMatchObject({
          code: "app_unavailable",
        });
      }),
    ).pipe(Effect.provide(unusedHostMethods)),
);

it.live("opens a static Mod view with a revocable generation and scoped host methods", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const dir = yield* Effect.acquireRelease(
        Effect.promise(() => mkdtemp(join(tmpdir(), "nodex-static-mod-"))),
        (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
      );
      const packageRoot = join(dir, "package");
      const manifestDirectory = join(packageRoot, "app.jyu.nodex");
      const manifestPath = join(manifestDirectory, "mod.json");
      const manifest = {
        version: 1,
        views: [{ id: "usage", title: "Usage", resource: "./usage.html", in: ["page"] }],
        systemPrompts: [{ id: "plain", title: "Plain", nodex: false }],
      };
      yield* Effect.promise(async () => {
        await mkdir(manifestDirectory, { recursive: true });
        await writeFile(
          join(packageRoot, "plugin.json"),
          await readFile(join(root, "plugin.json")),
        );
        await writeFile(join(packageRoot, "usage.html"), "<h1>Usage</h1>");
        await writeFile(
          manifestPath,
          JSON.stringify({ ...manifest, nodex: ["get_usage_history"] }),
        );
      });
      const reader = makeAgentPluginReader(packageFilesNode);
      const readPackage = Effect.gen(function* () {
        const result = yield* reader.read(packageRoot);
        if (result.status !== "loaded") throw new Error("Fixture could not be loaded");
        return result.package;
      });
      let plugin: CatalogPlugin = {
        id: pluginId,
        scope: { kind: "all" },
        root: packageRoot,
        package: yield* readPackage,
      };
      const broker = yield* makePluginMcpBroker({
        executableSearchPath: [],
        windowsSystemRoot: process.env.SYSTEMROOT,
        resolveHeaders: () => Effect.succeed({}),
      });
      const changes = yield* PubSub.unbounded<void>();
      const revoked = yield* Deferred.make<PluginAppViewEvent>();
      const page = { id: "page", title: "Work", markdown: "A work log." };
      const owner = {
        windowId: 21,
        generation: "renderer",
        spaceId: project.spaceId,
        emit: (event: PluginAppViewEvent) => {
          Deferred.doneUnsafe(revoked, Effect.succeed(event));
        },
      };
      const window = {} as BrowserWindow;
      const savePath = join(dir, "chosen.txt");
      const calls: Parameters<ModNodexToolsService["call"]>[] = [];
      const clipboard: string[] = [];
      const dialogs: unknown[] = [];
      const ports = Layer.mergeAll(
        Layer.mock(ModBackground, {}),
        unusedStorage,
        Layer.succeed(ModNodexTools, {
          call: (...args) =>
            Effect.sync(() => {
              calls.push(args);
              return { content: [], structuredContent: { count: 7 } };
            }),
        }),
        Layer.mock(ElectronClipboard, {
          ...unusedImageDecoders,
          writeText: (text) =>
            Effect.sync(() => {
              clipboard.push(text);
            }),
        }),
        desktopTestLayer((...args: unknown[]) => {
          dialogs.push(args);
          return Promise.resolve(savePath);
        }),
      );
      const views = yield* makePluginAppViews({
        broker: {
          ...broker,
          openLease: () => Effect.die("Static views do not need a broker lease"),
        },
        files: { binary: () => Effect.die("No file grant") },
        home: dir,
        documentsPath: dir,
        windowFor: (id) => (id === owner.windowId ? window : null),
        catalog: () => Effect.sync(() => [plugin]),
        changes: Stream.fromPubSub(changes),
        ownerIsCurrent: () => true,
        projectIsActive: () => Effect.succeed(true),
        findSessionLocation: () => Effect.succeed(null),
        findPageLocation: () => Effect.succeed({ projectId: project.projectId }),
        reportProblem: () => Effect.void,
        readPage: () => Effect.succeed(page),
        pageChanges: () => Stream.empty,
      }).pipe(Effect.provide(ports));
      const [entry] = yield* views.list(project);
      if (!entry) throw new Error("Static view is missing from the catalog");
      const binding = {
        kind: "page",
        projectId: project.projectId,
        pluginId,
        pageId: page.id,
        entryId: entry.entry.id,
      } satisfies PluginAppBinding;
      const launched = yield* views.open(owner, binding);
      expect(launched).toMatchObject({
        resource: {
          html: "<h1>Usage</h1>",
          mimeType: "text/html;profile=mcp-app",
          metadata: { csp: { connectDomains: [], resourceDomains: [], frameDomains: [] } },
        },
        toolInput: { page },
        toolResult: { content: [], structuredContent: { page } },
      });
      const request = (method: string, params: unknown, afterAction?: boolean) =>
        views.request(owner, launched.viewId, method, params, afterAction);
      const usage = { name: "get_usage_history", arguments: { origin: "nodex" } };
      // Only what follows an action in the view is the person's.
      for (const afterAction of [true, undefined])
        expect(yield* request(MOD_VIEW_METHODS.callNodexTool, usage, afterAction)).toEqual({
          content: [],
          structuredContent: { count: 7 },
        });
      expect(calls).toEqual(
        ["person", "event"].map((cause) => [
          { modId: pluginId, projectId: project.projectId, cause },
          usage.name,
          usage.arguments,
        ]),
      );
      expect(yield* Effect.flip(request("tools/call", { name: "anything" }))).toMatchObject({
        code: "unsupported",
      });
      expect(
        yield* request(MOD_VIEW_METHODS.startChat, { systemPrompt: "plain", message: " Tidy up " }),
      ).toEqual({ systemPromptId: `${pluginId}/plain`, message: "Tidy up" });
      // A Mod can choose its own system prompts only, never the person's or another Mod's.
      expect(
        yield* Effect.flip(
          request(MOD_VIEW_METHODS.startChat, { systemPrompt: "other@nodex-mods/plain" }),
        ),
      ).toMatchObject({ code: "invalid_input" });
      // Main lets a Mod that declares usage history ask; the window asks the person.
      expect(
        yield* request(MOD_VIEW_METHODS.setAccess, { access: "agent-history", granted: true }),
      ).toEqual({});
      expect(
        yield* Effect.flip(request(MOD_VIEW_METHODS.setAccess, { granted: true })),
      ).toMatchObject({ code: "invalid_input" });
      expect(
        yield* Effect.flip(
          request(MOD_VIEW_METHODS.writeClipboard, {
            image: "data:image/png;base64,Zm9v",
          }),
        ),
      ).toMatchObject({ code: "invalid_input" });
      expect(
        yield* Effect.flip(
          request(MOD_VIEW_METHODS.saveFile, {
            suggestedName: "fake.txt",
            dataUrl: "data:text/plain;base64,not base64",
          }),
        ),
      ).toMatchObject({ code: "invalid_input" });
      expect(clipboard).toEqual([]);
      expect(dialogs).toEqual([]);
      expect(yield* request(MOD_VIEW_METHODS.writeClipboard, { text: "foo" })).toEqual({});
      expect(clipboard).toEqual(["foo"]);
      expect(
        yield* request(MOD_VIEW_METHODS.saveFile, {
          suggestedName: "../notes.txt",
          dataUrl: "data:text/plain,work%20log",
        }),
      ).toEqual({ status: "saved" });
      expect(dialogs).toEqual([[window, { defaultPath: join(dir, ".._notes.txt") }]]);
      expect(yield* Effect.promise(() => readFile(savePath, "utf8"))).toBe("work log");

      yield* Effect.promise(() => writeFile(manifestPath, JSON.stringify(manifest)));
      plugin = { ...plugin, package: yield* readPackage };
      yield* PubSub.publish(changes, undefined);
      expect(yield* Deferred.await(revoked).pipe(Effect.timeout(ASYNC_WAIT_TIMEOUT_MS))).toEqual({
        kind: "revoked",
        viewId: launched.viewId,
      });
      const replacement = yield* views.open(owner, binding);
      expect(
        yield* Effect.flip(
          views.request(owner, replacement.viewId, MOD_VIEW_METHODS.callNodexTool, usage),
        ),
      ).toMatchObject({ code: "tool_not_declared", message: expect.stringContaining(usage.name) });
      expect(calls).toHaveLength(2);

      if (process.platform === "win32") return; // File symlinks can require elevated privileges.
      yield* Effect.promise(async () => {
        const html = join(packageRoot, "usage.html");
        await rm(html);
        await symlink(savePath, html);
      });
      plugin = { ...plugin, package: yield* readPackage };
      expect(yield* Effect.flip(views.open(owner, binding))).toMatchObject({
        code: "app_unavailable",
      });
    }),
  ),
);

it.live("keeps the Page of a native view current until the Page leaves the Project", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const plugin = yield* modPackage(
        [{ id: "page", title: "Page", ui: "./page.tsx", in: ["page"] }],
        { "page.tsx": "export default () => null;" },
      );
      const pageChanges = yield* PubSub.unbounded<void>();
      const events = yield* Queue.unbounded<PluginAppViewEvent>();
      let page = { id: "page", title: "Work", markdown: "- [ ] Write" };
      let projectId: string | null = project.projectId;
      const views = yield* makePluginAppViews({
        broker: yield* makePluginMcpBroker({
          executableSearchPath: [],
          windowsSystemRoot: process.env.SYSTEMROOT,
          resolveHeaders: () => Effect.succeed({}),
        }),
        files: { binary: () => Effect.die("No file grant") },
        home: plugin.root,
        documentsPath: plugin.root,
        windowFor: () => null,
        catalog: () => Effect.succeed([plugin]),
        changes: Stream.empty,
        ownerIsCurrent: () => true,
        projectIsActive: () => Effect.succeed(true),
        findSessionLocation: () => Effect.succeed(null),
        findPageLocation: () => Effect.sync(() => ({ projectId })),
        readPage: () => Effect.sync(() => page),
        pageChanges: () => Stream.fromPubSub(pageChanges),
        reportProblem: () => Effect.void,
      }).pipe(Effect.provide(unusedHostMethods));
      const [entry] = yield* views.list(project);
      if (!entry) throw new Error("Native view is missing from the catalog");
      const owner = {
        windowId: 1,
        generation: "renderer",
        spaceId: project.spaceId,
        emit: (event: PluginAppViewEvent) => void Queue.offerUnsafe(events, event),
      };
      const { viewId, toolInput } = yield* views.open(owner, {
        kind: "page",
        projectId: project.projectId,
        pluginId,
        pageId: page.id,
        entryId: entry.entry.id,
      });
      expect(toolInput).toEqual({ page });
      const next = Queue.take(events).pipe(Effect.timeout(ASYNC_WAIT_TIMEOUT_MS));
      // A change right after the view opened is not announced to anyone yet.
      page = { ...page, markdown: "- [x] Write" };
      expect(yield* next).toEqual({ kind: "input-updated", viewId, toolInput: { page } });

      projectId = "another";
      page = { ...page, markdown: "Private" };
      yield* PubSub.publish(pageChanges, undefined);
      expect(yield* next).toEqual({ kind: "revoked", viewId });
    }),
  ),
);

it.live("shares what a Mod keeps between its native views in one Space", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const plugin = yield* modPackage(
        [
          { id: "one", title: "One", ui: "./view.tsx", in: ["rail"] },
          { id: "two", title: "Two", ui: "./view.tsx", in: ["rail"] },
          { id: "html", title: "HTML", resource: "./view.html", in: ["rail"] },
        ],
        { "view.tsx": "export default () => null;", "view.html": "<h1>View</h1>" },
      );
      const another: CatalogPlugin = { ...plugin, id: "another@nodex-mods" };
      const storage = yield* makeModStorage({
        root: plugin.root,
        list: Effect.succeed([plugin, another].map(({ id }) => ({ id }) as ModRecord)),
        removals: Stream.never,
      });
      const views = yield* makePluginAppViews({
        broker: yield* makePluginMcpBroker({
          executableSearchPath: [],
          windowsSystemRoot: process.env.SYSTEMROOT,
          resolveHeaders: () => Effect.succeed({}),
        }),
        files: { binary: () => Effect.die("No file grant") },
        home: plugin.root,
        documentsPath: plugin.root,
        windowFor: () => null,
        catalog: () => Effect.succeed([plugin, another]),
        changes: Stream.empty,
        ownerIsCurrent: () => true,
        projectIsActive: () => Effect.succeed(true),
        findSessionLocation: () => Effect.succeed(null),
        findPageLocation: () => Effect.succeed(null),
        readPage: () => Effect.die("No Page"),
        pageChanges: () => Stream.empty,
        reportProblem: () => Effect.void,
      }).pipe(Effect.provide(Layer.merge(unusedHostMethods, Layer.succeed(ModStorage, storage))));
      const events = yield* Queue.unbounded<PluginAppViewEvent>();
      const open = Effect.fnUntraced(function* (
        entryTitle: string,
        mod = pluginId,
        spaceId = project.spaceId,
      ) {
        const owner = {
          windowId: 1,
          generation: "renderer",
          spaceId,
          emit: (event: PluginAppViewEvent) => void Queue.offerUnsafe(events, event),
        };
        const entry = (yield* views.list({ ...project, spaceId })).find(
          (candidate) => candidate.pluginId === mod && candidate.entryTitle === entryTitle,
        );
        if (!entry) throw new Error(`${entryTitle} is missing from the catalog`);
        const { viewId } = yield* views.open(owner, {
          kind: "global",
          projectId: project.projectId,
          pluginId: mod,
          entryId: entry.entry.id,
        });
        return {
          viewId,
          read: views.request(owner, viewId, MOD_UI_METHODS.readStored, undefined),
          write: (params: unknown) =>
            views.request(owner, viewId, MOD_UI_METHODS.writeStored, params),
        };
      });
      const one = yield* open("One");
      const two = yield* open("Two");
      const html = yield* open("HTML");
      const elsewhere = yield* open("One", pluginId, "another space");
      const stranger = yield* open("One", another.id);

      expect(yield* one.write({ key: "tasks", value: ["Write"] })).toEqual({ revision: 1 });
      // The background module's change reaches both views, and a view's own only the other one.
      yield* storage.write({ modId: pluginId, spaceId: project.spaceId }, "timer", 5);
      const changes = yield* Queue.takeN(events, 3).pipe(Effect.timeout(ASYNC_WAIT_TIMEOUT_MS));
      const tasks = { key: "tasks", value: ["Write"], revision: 1 };
      const timer = { key: "timer", value: 5, revision: 2 };
      expect(changes).toEqual([
        { viewId: two.viewId, kind: "stored-changed", change: tasks },
        { viewId: one.viewId, kind: "stored-changed", change: timer },
        { viewId: two.viewId, kind: "stored-changed", change: timer },
      ]);
      expect(yield* two.read).toEqual({ values: { tasks: ["Write"], timer: 5 }, revision: 2 });
      expect(yield* elsewhere.read).toMatchObject({ values: {} });
      expect(yield* stranger.read).toMatchObject({ values: {} });

      expect(yield* Effect.flip(one.write({ key: "", value: 1 }))).toMatchObject({
        code: "storage_refused",
      });
      // An HTML view keeps what it stores in its own sandbox.
      expect(yield* Effect.flip(html.read)).toMatchObject({ code: "unsupported" });
    }),
  ),
);
