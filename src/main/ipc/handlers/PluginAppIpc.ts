import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { z } from "zod";
import { PluginMcpBroker } from "../../../host/agent-plugins/broker";
import { PLUGIN_CATALOG_LOAD_DEADLINE } from "../../../host/agent-plugins/PluginCatalogCache";
import { PluginCatalogSource } from "../../../host/agent-plugins/PluginCatalogSource";
import { ModRegistry } from "../../../host/mods/ModRegistry";
import { PluginManager } from "../../codex-application/PluginManager";
import { LibraryModule } from "../../library-application/LibraryModule";
import { resourceLocationProjectId } from "../../../shared/resource-locations";
import {
  WorkbenchAbsoluteFilePathSchema,
  WorkbenchFileHostIdSchema,
} from "../../../shared/workbench-resource-identity";
import { CoreAuthority, CoreSessionAccess } from "../../core-runtime/CoreAuthority";
import { ProjectWorkspace } from "../../project-application/ProjectWorkspace";
import type {
  AgentPluginFailure,
  AgentPluginResult,
  PluginAppViewEvent,
} from "../../../shared/agent-plugins/ipc";
import { WorkbenchPluginAppBindingSchema } from "../../../shared/schemas/workbench-scene";
import { rendererSpaceParameter } from "../../../shared/space-ipc-policy";
import { MainConfig } from "../../app/MainConfig";
import { WorkspaceFileQueries } from "../../host-runtime/WorkspaceFileQueries";
import { safeBroadcastToWindows, safeSendToWebContents } from "../../ipc-safe-send";
import { DatabaseNotifierRuntime } from "../../host-runtime/DatabaseNotifierRuntime";
import { makePluginAppViews } from "../../mcp-app/PluginAppViews";
import { SystemPrompts } from "../../system-prompts/SystemPrompts";
import { ElectronIpc } from "../../platform/electron/ElectronIpc";
import { requireTrustedAppRendererSender } from "../../platform/electron/TrustedRendererSender";
import { WindowRuntime } from "../../window-runtime/WindowRuntime";

const identitySchema = z.string().min(1).max(512);
const projectIdSchema = identitySchema.nullable();
const commandSchema = z.strictObject({
  pluginId: identitySchema,
  commandId: identitySchema,
  projectId: projectIdSchema,
  pageId: identitySchema.optional(),
  sessionId: identitySchema.optional(),
  file: z
    .strictObject({
      hostId: WorkbenchFileHostIdSchema,
      path: WorkbenchAbsoluteFilePathSchema,
    })
    .optional(),
});
const viewIdSchema = z.uuid();
const requestSchema = z.strictObject({
  viewId: viewIdSchema,
  method: z.string().max(200),
  params: z.unknown().optional(),
});
const invalid = { code: "invalid_input", message: "Invalid Mod app request." };
const unavailable = {
  code: "app_unavailable",
  message: "This Mod app is unavailable for this Project.",
};

const outcome = <T>(effect: Effect.Effect<T, AgentPluginFailure>) =>
  effect.pipe(
    Effect.map((value): AgentPluginResult<T> => ({ ok: true, value })),
    Effect.catch((error) => Effect.succeed({ ok: false, error } as const)),
  );

export const live = Layer.effectDiscard(
  Effect.gen(function* () {
    const ipc = yield* ElectronIpc;
    const plugins = yield* PluginManager;
    const catalog = yield* PluginCatalogSource;
    const broker = yield* PluginMcpBroker;
    const mods = yield* ModRegistry;
    const prompts = yield* SystemPrompts;
    const config = yield* MainConfig;
    const windows = yield* WindowRuntime;
    const files = yield* WorkspaceFileQueries;
    const projects = yield* ProjectWorkspace;
    const { identity } = yield* CoreAuthority;
    const core = yield* CoreSessionAccess;
    const library = yield* LibraryModule;
    const notifier = yield* DatabaseNotifierRuntime;
    const personalSpaceId = identity.libraryId;
    const projectIsActive = (projectId: string | null) =>
      projectId === null
        ? Effect.succeed(true)
        : projects
            .getProject(projectId)
            .pipe(Effect.map((project) => project?.lifecycle === "active"));
    // A plugin change rereads the catalog in the background; views follow the reread too.
    const changes = plugins.changes.pipe(
      Stream.filter(
        ({ kind }) =>
          kind === "plugins" || kind === "account" || kind === "connection" || kind === "mcp",
      ),
      Stream.merge(catalog.published),
      Stream.tap(() =>
        Effect.sync(() =>
          safeBroadcastToWindows(windows.all(), "agent-plugins:app-event", [
            { kind: "catalog-changed" },
          ]),
        ),
      ),
    );
    const readPageContent = (pageId: string) =>
      core.use("mods.readPage", async (client, signal) => {
        const { value } = await client.libraryRead(
          { kind: "page_content", page_id: pageId },
          { signal },
        );
        if (value.kind !== "page_content" || value.value.page_id !== pageId)
          throw new Error("Core returned content for a different Page");
        return value.value;
      });
    const views = yield* makePluginAppViews({
      broker,
      files,
      changes,
      home: config.nodexHome,
      documentsPath: config.documentsPath,
      windowFor: windows.get,
      // App access follows the current catalog, never one a change has made stale.
      catalog: (projectId) =>
        catalog
          .read(projectId, { maxWait: PLUGIN_CATALOG_LOAD_DEADLINE, freshOnly: true })
          .pipe(
            Effect.flatMap((snapshot) =>
              snapshot ? Effect.succeed(snapshot.entries) : Effect.fail(unavailable),
            ),
          ),
      projectIsActive: (project) => projectIsActive(project.projectId),
      findSessionLocation: (sessionId) =>
        projects
          .getProjectSession(sessionId)
          .pipe(
            Effect.map((session) =>
              session && !session.archived ? { projectId: session.projectId } : null,
            ),
          ),
      findPageLocation: (pageId) =>
        library
          .resolveResourceLocation({ kind: "page", pageId })
          .pipe(
            Effect.map((location) =>
              location?.status === "available"
                ? { projectId: resourceLocationProjectId(location.segments) }
                : null,
            ),
          ),
      readPage: (pageId) =>
        readPageContent(pageId).pipe(
          Effect.map(({ title, body_markdown: markdown }) => ({ id: pageId, title, markdown })),
        ),
      pageChanges: (pageId) =>
        readPageContent(pageId).pipe(
          Effect.map(({ document_id: documentId }) =>
            notifier.pageContentInvalidations.pipe(
              Stream.filter((change) => {
                if (change.kind === "document") return change.documentId === documentId;
                return change.kind === "all" || change.pageIds.includes(pageId);
              }),
            ),
          ),
          Stream.unwrap,
        ),
      reportProblem: mods.reportViewProblem,
      ownerIsCurrent: (owner) =>
        windows.resolveRendererGeneration(owner.windowId) === owner.generation,
    });
    yield* windows.events.pipe(
      Stream.runForEach((event) =>
        event.kind === "released" || event.kind === "renderer-changed"
          ? views.releaseWindow(event.window.webContentsId)
          : Effect.void,
      ),
      Effect.forkScoped({ startImmediately: true }),
    );
    const authorize = (event: Electron.IpcMainInvokeEvent) =>
      Effect.try({
        try: () => {
          requireTrustedAppRendererSender(event, "Plugin apps", config.rendererUrl);
          const windowId = event.sender.id;
          const generation = windows.resolveRendererGeneration(windowId);
          if (!generation) throw new Error("No active renderer");
          const spaceId = rendererSpaceParameter(event.senderFrame?.url ?? "") ?? personalSpaceId;
          if (spaceId !== personalSpaceId) throw new Error("Plugin apps require a personal Space");
          return {
            generation,
            windowId,
            spaceId,
            emit: (payload: PluginAppViewEvent) => {
              safeSendToWebContents(event.sender, "agent-plugins:app-event", [payload]);
            },
          };
        },
        catch: () => unavailable,
      });
    const decode = <T>(schema: z.ZodType<T>, raw: unknown) =>
      Effect.try({ try: () => schema.parse(raw), catch: () => invalid });
    const projectFor = Effect.fnUntraced(function* (spaceId: string, projectId: string | null) {
      const project = { spaceId, projectId };
      const active = yield* projectIsActive(projectId).pipe(Effect.orElseSucceed(() => false));
      if (!active) return yield* Effect.fail(unavailable);
      return project;
    });
    yield* ipc.handleQuery("agent-plugins:mod-commands", (event, raw) =>
      outcome(
        Effect.gen(function* () {
          const owner = yield* authorize(event);
          const projectId = yield* decode(projectIdSchema, raw);
          yield* projectFor(owner.spaceId, projectId);
          return yield* views.listCommands(projectId);
        }),
      ),
    );
    yield* ipc.handleQuery("agent-plugins:mod-themes", (event) =>
      outcome(authorize(event).pipe(Effect.andThen(views.listThemes))),
    );
    yield* ipc.handleQuery("agent-plugins:mod-system-prompts", (event, raw) =>
      outcome(
        Effect.gen(function* () {
          const owner = yield* authorize(event);
          const projectId = yield* decode(projectIdSchema, raw);
          yield* projectFor(owner.spaceId, projectId);
          return yield* prompts
            .fromMods(projectId)
            .pipe(Effect.mapError(({ message }) => ({ code: unavailable.code, message })));
        }),
      ),
    );
    yield* ipc.handlePlainCommand("agent-plugins:mod-command-run", (event, raw) =>
      outcome(
        Effect.gen(function* () {
          const owner = yield* authorize(event);
          const input = yield* decode(commandSchema, raw);
          return yield* views.runCommand(owner, input);
        }),
      ),
    );
    yield* ipc.handleQuery("agent-plugins:app-entries", (event, raw) =>
      outcome(
        Effect.gen(function* () {
          const owner = yield* authorize(event);
          const projectId = yield* decode(projectIdSchema, raw);
          return yield* views.list(yield* projectFor(owner.spaceId, projectId));
        }),
      ),
    );
    yield* ipc.handlePlainCommand("agent-plugins:app-open", (event, raw) =>
      outcome(
        Effect.gen(function* () {
          const owner = yield* authorize(event);
          const binding = yield* decode(WorkbenchPluginAppBindingSchema, raw);
          yield* projectFor(owner.spaceId, binding.projectId);
          return yield* views.open(owner, binding);
        }),
      ),
    );
    yield* ipc.handlePlainCommand("agent-plugins:app-close", (event, raw) =>
      outcome(
        Effect.gen(function* () {
          const owner = yield* authorize(event);
          const id = yield* decode(viewIdSchema, raw);
          yield* views.close(owner, id);
        }),
      ),
    );
    yield* ipc.handlePlainCommand("agent-plugins:app-request", (event, raw) =>
      outcome(
        Effect.gen(function* () {
          const owner = yield* authorize(event);
          const { viewId, method, params } = yield* decode(requestSchema, raw);
          return yield* views.request(owner, viewId, method, params);
        }),
      ),
    );
  }),
);
