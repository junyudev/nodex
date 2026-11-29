import { randomUUID } from "node:crypto";
import { dirname, isAbsolute, resolve } from "node:path";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Semaphore from "effect/Semaphore";
import * as FiberMap from "effect/FiberMap";
import * as Stream from "effect/Stream";
import { NODEX_PLUGIN_NAMESPACE } from "../../shared/agent-plugins/types";
import type { PluginMcpBrokerService } from "../../host/agent-plugins/broker/contract";
import {
  deriveModAppEntrypoints,
  derivePluginAppEntrypoints,
  modViewEntryId,
  modViewPlacements,
  pluginAppFileName,
  pluginAppLaunchInput,
  pluginAppMatchesFile,
  type ModPageContext,
  type PluginAppCatalogEntry,
} from "../../shared/agent-plugins/app-entrypoints";
import type { PluginAppBinding } from "../../shared/agent-plugins/app-binding";
import {
  includesProject,
  pluginRevision,
  runnableServer,
  type CatalogPlugin,
} from "../../host/agent-plugins/PluginCatalog";
import type {
  AgentPluginFailure,
  PluginAppLaunch,
  PluginAppViewEvent,
  ModCommandContextInput,
  ModCommandInvocation,
  ModCommandResult,
} from "../../shared/agent-plugins/ipc";
import type {
  PluginMcpLease,
  PluginMcpLeaseScope,
  PluginMcpProject,
} from "../../shared/agent-plugins/mcp-lease";
import {
  isMcpAppHtmlTooLarge,
  resolveMcpRenderableResource,
} from "../../shared/mcp-app/mcp-app-resource-contract";
import { localFileWatchHost } from "../file-watch-host";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type { WorkspaceFileQueries } from "../host-runtime/WorkspaceFileQueries";
import { pluginFileReadResult, resolvePluginFileResourceRequest } from "./plugin-app-file-resource";

type ViewOwner = {
  readonly generation: string;
  readonly windowId: number;
  readonly spaceId: string;
  readonly emit: (event: PluginAppViewEvent) => void;
};
type View = {
  readonly owner: ViewOwner;
  readonly binding: PluginAppBinding;
  readonly scope: PluginMcpLeaseScope;
  readonly lease: PluginMcpLease;
  readonly fileUri: string | undefined;
  readonly authorize: Effect.Effect<boolean>;
  readonly subscriptions: Semaphore.Semaphore;
};

const unavailable = {
  code: "app_unavailable",
  message: "This Mod app is unavailable for this Project.",
};
const fileUnavailable = {
  code: "file_unavailable",
  message: "The selected file could not be read.",
};
const commandUnavailable = {
  code: "command_unavailable",
  message: "The command could not be run.",
};
const commandDeadline = {
  code: "timeout",
  message: "The command timed out.",
};
const MOD_COMMAND_DEADLINE_MS = 30_000;

const ownerMatches = (a: ViewOwner, b: ViewOwner) =>
  a.windowId === b.windowId && a.generation === b.generation && a.spaceId === b.spaceId;

export const makePluginAppViews = Effect.fnUntraced(function* ({
  broker,
  catalog,
  changes,
  home,
  files,
  ownerIsCurrent,
  projectIsActive,
  findSessionLocation,
  findPageLocation,
  readPage,
}: {
  readonly broker: PluginMcpBrokerService;
  readonly catalog: (projectId: string | null) => Effect.Effect<readonly CatalogPlugin[], unknown>;
  readonly changes: Stream.Stream<unknown>;
  readonly home: string;
  readonly files: Pick<WorkspaceFileQueries["Service"], "binary">;
  readonly ownerIsCurrent: (owner: ViewOwner) => boolean;
  readonly projectIsActive: (project: PluginMcpProject) => Effect.Effect<boolean, unknown>;
  readonly findSessionLocation: (
    sessionId: string,
  ) => Effect.Effect<{ readonly projectId: string | null } | null, unknown>;
  readonly findPageLocation: (
    pageId: string,
  ) => Effect.Effect<{ readonly projectId: string | null } | null, unknown>;
  readonly readPage: (pageId: string) => Effect.Effect<ModPageContext, unknown>;
}) {
  const views = new Map<string, View>();
  const leases = yield* FiberMap.make<string>();
  const superviseLease = yield* FiberMap.runtime(leases)();
  const watches = yield* FiberMap.make<string>();
  const superviseWatch = yield* FiberMap.runtime(watches)();
  const getCatalog = (projectId: string | null) =>
    catalog(projectId).pipe(Effect.mapError(() => unavailable));
  const pluginName = (plugin: CatalogPlugin) =>
    plugin.presentation?.pluginName ??
    (plugin.package?.presentation?.displayName || plugin.package?.identity.name || plugin.id);
  const sourceFor = ({ id, root, package: pkg }: CatalogPlugin) =>
    root && pkg
      ? {
          packageRoot: root,
          dataRoot: resolve(home, "plugin-data", pluginRevision(id)),
          generation: pkg.digest,
          servers: pkg.mcpServers.filter(runnableServer),
        }
      : null;
  const serversFor = (entries: readonly CatalogPlugin[], projectId: string | null) =>
    entries.flatMap((plugin) => {
      const source = sourceFor(plugin);
      if (!source || !includesProject(plugin.scope, projectId)) return [];
      return source.servers.map(({ key: serverKey }) => ({
        plugin,
        pluginId: plugin.id,
        source,
        serverKey,
        presentation: plugin.presentation ?? { pluginName: pluginName(plugin) },
      }));
    });
  const deriveEntries = Effect.fnUntraced(function* (
    { plugin, serverKey }: ReturnType<typeof serversFor>[number],
    tools: readonly Tool[],
  ) {
    const diagnostics: string[] = [];
    const declared = deriveModAppEntrypoints(
      serverKey,
      tools,
      plugin.package?.mod?.views ?? [],
      (message) => diagnostics.push(message),
    );
    for (const message of diagnostics)
      yield* Effect.logWarning(message).pipe(Effect.annotateLogs({ pluginId: plugin.id }));
    return [...derivePluginAppEntrypoints(serverKey, tools), ...declared];
  });

  const list = Effect.fnUntraced(function* (project: PluginMcpProject) {
    const servers = serversFor(yield* getCatalog(project.projectId), project.projectId);
    const results = yield* Effect.forEach(
      servers,
      (server) => {
        const { pluginId, source, serverKey } = server;
        const scope: PluginMcpLeaseScope = {
          pluginId,
          generation: source.generation,
          serverKey,
          project,
          principal: { kind: "interface-view", id: randomUUID() },
        };
        return Effect.acquireUseRelease(
          broker.openLease(scope, source),
          (lease) => broker.listTools(scope, lease),
          (lease) => broker.revokeLease(lease.id),
        ).pipe(
          Effect.flatMap((tools) => deriveEntries(server, tools)),
          Effect.map((entries): PluginAppCatalogEntry[] =>
            entries.map((entry) => ({
              pluginId: server.pluginId,
              ...server.presentation,
              entryTitle: entry.title,
              entry,
            })),
          ),
          Effect.catch(() => Effect.succeed([])),
        );
      },
      { concurrency: 4 },
    );
    return results.flat();
  });

  const retire = Effect.fnUntraced(function* (id: string) {
    const view = views.get(id);
    if (!view) return;
    views.delete(id);
    yield* FiberMap.remove(watches, id);
    yield* broker.revokeLease(view.lease.id);
    if (ownerIsCurrent(view.owner)) view.owner.emit({ viewId: id, kind: "revoked" });
  });

  yield* changes.pipe(
    Stream.runForEach(() =>
      Effect.forEach(
        [...views],
        ([id, view]) =>
          Effect.flatMap(view.authorize, (active) => (active ? Effect.void : retire(id))),
        { concurrency: 4, discard: true },
      ),
    ),
    Effect.forkScoped({ startImmediately: true }),
  );

  const open = Effect.fnUntraced(function* (owner: ViewOwner, binding: PluginAppBinding) {
    const project = { spaceId: owner.spaceId, projectId: binding.projectId };
    const servers = serversFor(yield* getCatalog(binding.projectId), binding.projectId).filter(
      (server) => server.pluginId === binding.pluginId,
    );
    // The durable id contains the server key, but only an exact live declaration can grant access.
    const server = servers.find(({ serverKey }) =>
      binding.entryId.startsWith(JSON.stringify([serverKey]).slice(0, -1) + ","),
    );
    if (!server || !ownerIsCurrent(owner)) return yield* Effect.fail(unavailable);
    if (
      binding.kind === "file" &&
      binding.file.hostId === "local" &&
      !isAbsolute(binding.file.path)
    )
      return yield* Effect.fail(fileUnavailable);
    const viewId = randomUUID();
    const fileInput = pluginAppLaunchInput(binding, randomUUID());
    let approvedTool: string | undefined;
    const { pluginId, source, serverKey } = server;
    const authorize = Effect.gen(function* () {
      if (!ownerIsCurrent(owner) || !(yield* projectIsActive(project))) return false;
      if (
        binding.kind === "thread" &&
        (yield* findSessionLocation(binding.sessionId))?.projectId !== binding.projectId
      )
        return false;
      if (
        binding.kind === "page" &&
        (yield* findPageLocation(binding.pageId))?.projectId !== binding.projectId
      )
        return false;
      const entries = yield* getCatalog(binding.projectId);
      return entries.some(
        (plugin) =>
          plugin.id === pluginId &&
          plugin.root === source.packageRoot &&
          plugin.package?.digest === source.generation &&
          includesProject(plugin.scope, binding.projectId),
      );
    }).pipe(Effect.orElseSucceed(() => false));
    const scope: PluginMcpLeaseScope = {
      pluginId,
      generation: source.generation,
      serverKey,
      project,
      principal: {
        kind: "interface-view",
        id: viewId,
        ...(binding.kind === "thread" && { sessionId: binding.sessionId }),
      },
    };
    const lease = yield* broker
      .openLease(scope, source, {
        authorize,
        approval: ({ tool }) => Effect.succeed(tool.name === approvedTool ? "allow" : "deny"),
      })
      .pipe(Effect.mapError(() => unavailable));
    const view: View = {
      owner,
      binding,
      scope,
      lease,
      fileUri: fileInput.file?.resourceUri,
      authorize,
      subscriptions: yield* Semaphore.make(1),
    };
    return yield* Effect.gen(function* () {
      const tools = yield* broker.listTools(scope, lease);
      const entry = (yield* deriveEntries(server, tools)).find(
        (candidate) => candidate.id === binding.entryId && candidate.kind === binding.kind,
      );
      if (
        !entry ||
        (binding.kind === "file" &&
          !pluginAppMatchesFile(entry, pluginAppFileName(binding.file.path)))
      )
        return yield* Effect.fail(unavailable);
      const response = yield* broker.readResource(scope, lease, entry.resourceUri);
      const resource = resolveMcpRenderableResource(
        entry.resourceUri,
        {
          contents: response.contents.filter(({ uri }) => uri === entry.resourceUri),
        },
        tools.find(({ name }) => name === entry.toolName)?._meta,
      );
      if (!resource || isMcpAppHtmlTooLarge(resource)) return yield* Effect.fail(unavailable);
      const toolInput =
        binding.kind === "page" ? { page: yield* readPage(binding.pageId) } : fileInput;
      approvedTool = entry.toolName;
      const toolResult = yield* broker.callTool(scope, lease, entry.toolName, toolInput);
      if (toolResult.isError || !(yield* authorize)) return yield* Effect.fail(unavailable);
      views.set(viewId, view);
      superviseLease(
        viewId,
        broker.awaitRevoked(scope, lease).pipe(Effect.ignore, Effect.andThen(retire(viewId))),
      );
      if (!ownerIsCurrent(owner)) {
        yield* retire(viewId);
        return yield* Effect.fail(unavailable);
      }
      return { viewId, resource, toolInput, toolResult } satisfies PluginAppLaunch;
    }).pipe(
      Effect.mapError(() => unavailable),
      Effect.onExit((exit) =>
        exit._tag === "Success"
          ? Effect.void
          : Effect.andThen(retire(viewId), broker.revokeLease(lease.id)),
      ),
    );
  });

  const listCommands = (projectId: string | null) =>
    getCatalog(projectId).pipe(
      Effect.map((entries) =>
        entries.flatMap((plugin) => {
          if (!includesProject(plugin.scope, projectId)) return [];
          return (plugin.package?.mod?.commands ?? []).map(({ id, title }) => ({
            id,
            title,
            pluginId: plugin.id,
            pluginName: pluginName(plugin),
            logoUrl: plugin.presentation?.logoUrl ?? null,
          }));
        }),
      ),
    );
  // The accent belongs to the whole app, so a Mod limited to some Projects offers none.
  const listThemes = getCatalog(null).pipe(
    Effect.map((entries) =>
      entries.flatMap((plugin) => {
        if (!includesProject(plugin.scope, null)) return [];
        return (plugin.package?.mod?.themes ?? []).map((theme) => ({
          ...theme,
          pluginId: plugin.id,
          pluginName: pluginName(plugin),
        }));
      }),
    ),
  );

  const runCommand = Effect.fnUntraced(
    function* (
      owner: ViewOwner,
      input: ModCommandInvocation,
    ): Effect.fn.Return<ModCommandResult, unknown> {
      const { pluginId, projectId, sessionId, pageId } = input;
      const project = { spaceId: owner.spaceId, projectId };
      if (!ownerIsCurrent(owner) || !(yield* projectIsActive(project)))
        return yield* Effect.fail(commandUnavailable);
      const selectPlugin = getCatalog(projectId).pipe(
        Effect.map((entries) =>
          entries.find(
            (plugin) => plugin.id === pluginId && includesProject(plugin.scope, projectId),
          ),
        ),
      );
      const plugin = yield* selectPlugin;
      const mod = plugin?.package?.mod;
      const command = mod?.commands.find(({ id }) => id === input.commandId);
      const source = plugin && sourceFor(plugin);
      if (
        !plugin ||
        !mod ||
        !command ||
        !source ||
        !source.servers.some(({ key }) => key === command.server)
      )
        return yield* Effect.fail(commandUnavailable);

      const pageLocation = pageId
        ? findPageLocation(pageId).pipe(
            Effect.map((location) =>
              location && includesProject(plugin.scope, location.projectId) ? location : null,
            ),
          )
        : Effect.succeed(null);
      const chatLocation = sessionId
        ? findSessionLocation(sessionId).pipe(
            Effect.map((location) =>
              location && includesProject(plugin.scope, location.projectId) ? location : null,
            ),
          )
        : Effect.succeed(null);
      const authorize = Effect.gen(function* () {
        if (!ownerIsCurrent(owner) || !(yield* projectIsActive(project))) return false;
        const current = yield* selectPlugin;
        return (
          current?.root === source.packageRoot && current.package?.digest === source.generation
        );
      }).pipe(Effect.orElseSucceed(() => false));
      const pageForCommand =
        command.context.includes("page") && pageId ? yield* pageLocation : null;
      const chatForCommand = command.context.includes("chat") ? yield* chatLocation : null;
      const page = pageForCommand && pageId ? yield* readPage(pageId) : undefined;
      const context: ModCommandContextInput = {
        ...(page && { page }),
        ...(chatForCommand && sessionId && { chat: { sessionId } }),
        ...(projectId && command.context.includes("project") && { project: { projectId } }),
      };
      const scope: PluginMcpLeaseScope = {
        pluginId,
        generation: source.generation,
        serverKey: command.server,
        project,
        principal: { kind: "interface-view", id: randomUUID() },
      };
      const leaseAuthorized = Effect.gen(function* () {
        if (!(yield* authorize)) return false;
        if (context.page && (yield* pageLocation)?.projectId !== pageForCommand?.projectId)
          return false;
        if (context.chat && (yield* chatLocation)?.projectId !== chatForCommand?.projectId)
          return false;
        return true;
      }).pipe(Effect.orElseSucceed(() => false));
      const result = yield* Effect.acquireUseRelease(
        broker.openLease(scope, source, {
          authorize: leaseAuthorized,
          approval: ({ tool }) => Effect.succeed(tool.name === command.tool ? "allow" : "deny"),
          maxLifetimeMs: MOD_COMMAND_DEADLINE_MS,
        }),
        (lease) => broker.callTool(scope, lease, command.tool, { context }),
        (lease) => broker.revokeLease(lease.id),
      );
      const text = result.content
        .flatMap((item) => (item.type === "text" ? [item.text] : []))
        .join("\n");
      if (result.isError)
        return yield* Effect.fail({
          ...commandUnavailable,
          message: text || commandUnavailable.message,
        });
      const open = result._meta?.[`${NODEX_PLUGIN_NAMESPACE}/open`];
      const view = mod.views.find(({ id }) => id === open);
      if (!view) return { text };
      const placements = modViewPlacements(view);
      const presentation = {
        ...plugin.presentation,
        pluginName: pluginName(plugin),
        entryTitle: view.title,
      };
      const bindingFor = <K extends PluginAppBinding["kind"]>(kind: K) => ({
        kind,
        pluginId,
        projectId,
        presentation,
        entryId: modViewEntryId(view.server, view.id, kind),
      });
      // Prefer the current content surface, then the current chat, then a rail destination.
      const file = input.file;
      const filePlacement = placements.find((placement) => placement.kind === "file");
      if (
        file &&
        projectId &&
        filePlacement?.extensions.some((ext) =>
          pluginAppFileName(file.path).toLowerCase().endsWith(ext),
        )
      )
        return {
          text,
          view: { ...bindingFor("file"), projectId, file },
        };
      if (pageId && placements.some(({ kind }) => kind === "page")) {
        const home = yield* pageLocation;
        if (home)
          return {
            text,
            view: { ...bindingFor("page"), projectId: home.projectId, pageId },
          };
      }
      if (sessionId && placements.some(({ kind }) => kind === "thread")) {
        const home = yield* chatLocation;
        if (home)
          return {
            text,
            view: { ...bindingFor("thread"), projectId: home.projectId, sessionId },
          };
      }
      if (placements.some(({ kind }) => kind === "global"))
        return { text, view: bindingFor("global") };
      return { text };
    },
    Effect.mapError((error) =>
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === commandUnavailable.code
        ? (error as typeof commandUnavailable)
        : commandUnavailable,
    ),
    Effect.timeoutOrElse({
      duration: MOD_COMMAND_DEADLINE_MS,
      orElse: () => Effect.fail(commandDeadline),
    }),
  );

  const request = Effect.fnUntraced(function* (
    owner: ViewOwner,
    id: string,
    method: string,
    params: unknown,
  ) {
    const view = views.get(id);
    if (!view || !ownerMatches(view.owner, owner) || !ownerIsCurrent(owner))
      return yield* Effect.fail(unavailable);
    const active = yield* view.authorize;
    if (!active) {
      yield* retire(id);
      return yield* Effect.fail(unavailable);
    }
    if (
      (method === "ui/message" || method === "ui/update-model-context") &&
      view.binding.kind === "thread"
    )
      return {};
    if (!view.fileUri || view.binding.kind !== "file") {
      return yield* Effect.fail({
        code: "unsupported",
        message: "This operation is unavailable for this Mod app.",
      } satisfies AgentPluginFailure);
    }
    const uri = view.fileUri;
    const operation = resolvePluginFileResourceRequest(uri, method, params);
    if ("code" in operation) return yield* Effect.fail(operation);
    const file = view.binding.file;

    const watch = view.subscriptions.withPermit(
      Effect.gen(function* () {
        if (operation.method === "resources/unsubscribe") {
          yield* FiberMap.remove(watches, id);
          return {};
        }
        if (file.hostId !== "local")
          return yield* Effect.fail({
            code: "unsupported",
            message: "File change subscriptions require a local file.",
          });
        if (yield* FiberMap.has(watches, id)) return {};
        const path = resolve(file.path);
        const ready = yield* Deferred.make<void, AgentPluginFailure>();
        superviseWatch(
          id,
          localFileWatchHost
            .watch({
              path: dirname(path),
              recursive: false,
              renameEventHandling: "changed-path",
            })
            .pipe(
              Stream.runForEach((event) => {
                if (event._tag === "Ready")
                  return Deferred.succeed(ready, undefined).pipe(Effect.asVoid);
                if (event.changedPaths.length && !event.changedPaths.includes(path))
                  return Effect.void;
                return Effect.sync(() => {
                  if (views.get(id) === view && ownerIsCurrent(owner))
                    view.owner.emit({ viewId: id, kind: "resource-updated", uri });
                });
              }),
              Effect.catch(() => Deferred.fail(ready, fileUnavailable).pipe(Effect.asVoid)),
            ),
        );
        yield* Deferred.await(ready);
        return {};
      }),
    );
    const read = (representation: "text" | "blob") =>
      Effect.gen(function* () {
        const bytes = yield* files.binary(file).pipe(Effect.mapError(() => fileUnavailable));
        const response = pluginFileReadResult(uri, bytes, representation);
        if (!response)
          return yield* Effect.fail({
            code: "representation_unavailable",
            message: "The file could not be returned in the requested representation.",
          });
        return response;
      });
    const result = yield* Effect.raceFirst(
      operation.method === "resources/read" ? read(operation.representation) : watch,
      broker.awaitRevoked(view.scope, view.lease).pipe(Effect.mapError(() => unavailable)),
    ).pipe(Effect.result);
    if (!(yield* view.authorize) || views.get(id) !== view) return yield* Effect.fail(unavailable);
    return yield* Effect.fromResult(result);
  });

  return {
    list,
    listCommands,
    listThemes,
    runCommand,
    open,
    request,
    close: (owner: ViewOwner, id: string) => {
      const view = views.get(id);
      return view && ownerMatches(view.owner, owner) ? retire(id) : Effect.void;
    },
    releaseWindow: (windowId: number) =>
      Effect.forEach(
        [...views],
        ([id, view]) =>
          view.owner.windowId === windowId && !ownerIsCurrent(view.owner)
            ? retire(id)
            : Effect.void,
        { discard: true },
      ),
  };
});
