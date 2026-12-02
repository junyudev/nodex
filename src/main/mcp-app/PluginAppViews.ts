import { randomUUID } from "node:crypto";
import { dirname, isAbsolute, resolve } from "node:path";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Semaphore from "effect/Semaphore";
import * as FiberMap from "effect/FiberMap";
import * as Stream from "effect/Stream";
import { z } from "zod";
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
  sortPluginAppEntries,
  type PluginAppEntrypoint,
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
  MCP_APP_HTML_MAX_BYTES,
  resolveMcpRenderableResource,
} from "../../shared/mcp-app/mcp-app-resource-contract";
import { localFileWatchHost } from "../file-watch-host";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import type { WorkspaceFileQueries } from "../host-runtime/WorkspaceFileQueries";
import { isModHostOnlyTool, type ModManifest } from "../../shared/mods/manifest";
import { isModNodexTool, MOD_VIEW_METHODS } from "../../shared/mods/nodex-tools";
import { modNameFromId } from "../../shared/mods/registry";
import { packageFilesNode } from "../../host/agent-plugins/PackageFilesNode";
import { ModNodexTools } from "../mods/ModNodexTools";
import { makeModViewNativeMethods } from "./mod-view-native-methods";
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
  /** A registry Mod can have no manifest. Native plugin views have no Mod authority. */
  readonly mod: ModManifest | null | undefined;
  readonly server?: { readonly scope: PluginMcpLeaseScope; readonly lease: PluginMcpLease };
  readonly retired: Deferred.Deferred<never, AgentPluginFailure>;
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

const accessRequestInput = z.strictObject({
  access: z.literal("agent-history"),
  granted: z.boolean(),
});

const callToolInput = z.object({
  name: z.string().min(1).max(128),
  arguments: z.record(z.string(), z.unknown()).optional(),
});

const ownerMatches = (a: ViewOwner, b: ViewOwner) =>
  a.windowId === b.windowId && a.generation === b.generation && a.spaceId === b.spaceId;

export const makePluginAppViews = Effect.fnUntraced(function* ({
  broker,
  catalog,
  changes,
  documentsPath,
  home,
  windowFor,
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
  readonly documentsPath: string;
  readonly home: string;
  readonly windowFor: Parameters<typeof makeModViewNativeMethods>[0]["windowFor"];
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
  const nodexTools = yield* ModNodexTools;
  const nativeMethods = yield* makeModViewNativeMethods({ documentsPath, windowFor });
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
  const labelMetadata = (plugin: CatalogPlugin) => {
    const localizations = plugin.package?.mod?.localizations;
    return { pluginName: pluginName(plugin), ...(localizations && { localizations }) };
  };
  const appPresentation = (plugin: CatalogPlugin, entryTitle: string, modViewId?: string) => ({
    ...plugin.presentation,
    ...labelMetadata(plugin),
    entryTitle,
    ...(modViewId && { modViewId }),
  });
  const entriesFor = (plugin: CatalogPlugin, entries: readonly PluginAppEntrypoint[]) =>
    entries.map((entry): PluginAppCatalogEntry => ({
      pluginId: plugin.id,
      ...appPresentation(plugin, entry.title, entry.modViewId),
      entry,
    }));
  const installedMod = (plugin: CatalogPlugin) =>
    modNameFromId(plugin.id) ? (plugin.package?.mod ?? null) : undefined;
  const deriveEntries = Effect.fnUntraced(function* (
    plugin: CatalogPlugin,
    serverKey: string,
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
  const staticEntries = (plugin: CatalogPlugin) =>
    deriveModAppEntrypoints(null, [], installedMod(plugin)?.views ?? [], () => {});

  const list = Effect.fnUntraced(function* (project: PluginMcpProject) {
    const plugins = (yield* getCatalog(project.projectId)).filter(
      (plugin) => plugin.root && includesProject(plugin.scope, project.projectId),
    );
    const declared = plugins.flatMap((plugin) => entriesFor(plugin, staticEntries(plugin)));
    const servers = plugins.flatMap((plugin) => {
      const source = sourceFor(plugin);
      if (!source) return [];
      return source.servers.map(({ key: serverKey }) => ({ plugin, source, serverKey }));
    });
    const results = yield* Effect.forEach(
      servers,
      ({ plugin, source, serverKey }) => {
        const scope: PluginMcpLeaseScope = {
          pluginId: plugin.id,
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
          Effect.flatMap((tools) => deriveEntries(plugin, serverKey, tools)),
          Effect.map((entries) => entriesFor(plugin, entries)),
          Effect.catch(() => Effect.succeed([])),
        );
      },
      { concurrency: 4 },
    );
    return sortPluginAppEntries([...declared, ...results.flat()]);
  });

  const retire = Effect.fnUntraced(function* (id: string) {
    const view = views.get(id);
    if (!view) return;
    views.delete(id);
    yield* Deferred.fail(view.retired, unavailable);
    yield* FiberMap.remove(watches, id);
    if (view.server) yield* broker.revokeLease(view.server.lease.id);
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
    const plugin = (yield* getCatalog(binding.projectId)).find(
      (entry) => entry.id === binding.pluginId && includesProject(entry.scope, binding.projectId),
    );
    const source = plugin && sourceFor(plugin);
    if (!plugin || !source || !ownerIsCurrent(owner)) return yield* Effect.fail(unavailable);
    if (
      binding.kind === "file" &&
      binding.file.hostId === "local" &&
      !isAbsolute(binding.file.path)
    )
      return yield* Effect.fail(fileUnavailable);
    const mod = installedMod(plugin);
    const viewId = randomUUID();
    const fileInput = pluginAppLaunchInput(binding, randomUUID());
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
        (entry) =>
          entry.id === plugin.id &&
          entry.root === source.packageRoot &&
          entry.package?.digest === source.generation &&
          includesProject(entry.scope, binding.projectId),
      );
    }).pipe(Effect.orElseSucceed(() => false));
    const matchesPlacement = (entry: PluginAppEntrypoint) =>
      entry.id === binding.entryId &&
      entry.kind === binding.kind &&
      (binding.kind !== "file" ||
        pluginAppMatchesFile(entry, pluginAppFileName(binding.file.path)));
    const readToolInput =
      binding.kind === "page"
        ? readPage(binding.pageId).pipe(
            Effect.map((page) => ({ page })),
            Effect.mapError(() => unavailable),
          )
        : Effect.succeed(fileInput);
    const activate = Effect.fnUntraced(function* (
      resource: PluginAppLaunch["resource"],
      toolInput: PluginAppLaunch["toolInput"],
      toolResult: CallToolResult,
      server?: View["server"],
    ) {
      const view: View = {
        owner,
        binding,
        mod,
        server,
        fileUri: fileInput.file?.resourceUri,
        authorize,
        retired: yield* Deferred.make<never, AgentPluginFailure>(),
        subscriptions: yield* Semaphore.make(1),
      };
      if (toolResult.isError || !(yield* authorize) || !ownerIsCurrent(owner))
        return yield* Effect.fail(unavailable);
      views.set(viewId, view);
      if (server)
        superviseLease(
          viewId,
          broker
            .awaitRevoked(server.scope, server.lease)
            .pipe(Effect.ignore, Effect.andThen(retire(viewId))),
        );
      return { viewId, resource, toolInput, toolResult } satisfies PluginAppLaunch;
    });
    if (!(yield* authorize)) return yield* Effect.fail(unavailable);
    const staticEntry = staticEntries(plugin).find(matchesPlacement);
    if (staticEntry?.serverKey === null) {
      const files = yield* packageFilesNode
        .open(source.packageRoot)
        .pipe(Effect.mapError(() => unavailable));
      const path = files.inspect(staticEntry.resourcePath);
      if (path.kind !== "file" || path.size > MCP_APP_HTML_MAX_BYTES)
        return yield* Effect.fail(unavailable);
      // A developing Mod can change on disk before the catalog observes the new generation.
      const digest = yield* files.digest.pipe(Effect.mapError(() => unavailable));
      if (digest !== source.generation) return yield* Effect.fail(unavailable);
      const bytes = yield* files.read(path.path).pipe(Effect.mapError(() => unavailable));
      const uri = staticEntry.resourceUri;
      const resource = resolveMcpRenderableResource(uri, {
        contents: [
          { uri, mimeType: "text/html;profile=mcp-app", text: new TextDecoder().decode(bytes) },
        ],
      });
      if (!resource || isMcpAppHtmlTooLarge(resource)) return yield* Effect.fail(unavailable);
      const toolInput = yield* readToolInput;
      return yield* activate(resource, toolInput, { content: [], structuredContent: toolInput });
    }
    // The durable id contains the server key, but only an exact live declaration can grant access.
    const server = source.servers.find(({ key }) =>
      binding.entryId.startsWith(JSON.stringify([key]).slice(0, -1) + ","),
    );
    if (!server) return yield* Effect.fail(unavailable);
    const serverKey = server.key;
    const scope: PluginMcpLeaseScope = {
      pluginId: plugin.id,
      generation: source.generation,
      serverKey,
      project,
      principal: {
        kind: "interface-view",
        id: viewId,
        ...(binding.kind === "thread" && { sessionId: binding.sessionId }),
      },
    };
    let launchTool: string | undefined;
    const lease = yield* broker
      .openLease(scope, source, {
        authorize,
        approval: ({ tool }) =>
          Effect.succeed(
            tool.name === launchTool ||
              (mod !== undefined && !isModHostOnlyTool(mod, serverKey, tool.name))
              ? "allow"
              : "deny",
          ),
      })
      .pipe(Effect.mapError(() => unavailable));
    return yield* Effect.gen(function* () {
      const tools = yield* broker.listTools(scope, lease);
      const entry = (yield* deriveEntries(plugin, serverKey, tools)).find(matchesPlacement);
      if (!entry || entry.serverKey === null) return yield* Effect.fail(unavailable);
      const response = yield* broker.readResource(scope, lease, entry.resourceUri);
      const resource = resolveMcpRenderableResource(
        entry.resourceUri,
        { contents: response.contents.filter(({ uri }) => uri === entry.resourceUri) },
        tools.find(({ name }) => name === entry.toolName)?._meta,
      );
      if (!resource || isMcpAppHtmlTooLarge(resource)) return yield* Effect.fail(unavailable);
      const toolInput = yield* readToolInput;
      launchTool = entry.toolName;
      const toolResult = yield* broker.callTool(scope, lease, entry.toolName, toolInput);
      launchTool = undefined;
      return yield* activate(resource, toolInput, toolResult, { scope, lease });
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
            ...labelMetadata(plugin),
            logoUrl: plugin.presentation?.logoUrl ?? null,
            glyphUrl: plugin.presentation?.glyphUrl ?? null,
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
          ...labelMetadata(plugin),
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
      const presentation = appPresentation(plugin, view.title, view.id);
      const bindingFor = <K extends PluginAppBinding["kind"]>(kind: K) => ({
        kind,
        pluginId,
        projectId,
        presentation,
        entryId: modViewEntryId(view, kind),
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

  const unsupported = {
    code: "unsupported",
    message: "This operation is unavailable for this Mod app.",
  };
  const request = Effect.fnUntraced(function* (
    owner: ViewOwner,
    id: string,
    method: string,
    params: unknown,
  ) {
    const view = views.get(id);
    if (!view || !ownerMatches(view.owner, owner) || !ownerIsCurrent(owner))
      return yield* Effect.fail(unavailable);
    const assertCurrent = Effect.gen(function* () {
      if (views.get(id) === view && (yield* view.authorize) && views.get(id) === view) return;
      yield* retire(id);
      return yield* Effect.fail(unavailable);
    });
    yield* assertCurrent;
    const whileActive = <A>(operation: Effect.Effect<A, AgentPluginFailure>) =>
      Effect.raceFirst(operation, Deferred.await(view.retired)).pipe(
        Effect.result,
        Effect.tap(() => assertCurrent),
        Effect.flatMap(Effect.fromResult),
      );
    if (method === MOD_VIEW_METHODS.setAccess) {
      // Main decides whether this Mod may ask; the window then asks the person and makes the change.
      const input = accessRequestInput.safeParse(params);
      if (!input.success)
        return yield* Effect.fail({ code: "invalid_input", message: "Invalid access request." });
      if (!view.mod?.nodex?.includes("get_usage_history"))
        return yield* Effect.fail({
          code: "tool_not_declared",
          message: 'Agent history access is for Mods that declare "get_usage_history".',
        });
      return {};
    }
    if (method === MOD_VIEW_METHODS.callNodexTool || method === "tools/call") {
      if (view.mod === undefined) return yield* Effect.fail(unsupported);
      const input = callToolInput.safeParse(params);
      if (!input.success)
        return yield* Effect.fail({ code: "invalid_input", message: "Invalid MCP tool call." });
      const { name, arguments: args } = input.data;
      if (method === MOD_VIEW_METHODS.callNodexTool) {
        if (!isModNodexTool(name) || !view.mod?.nodex?.includes(name))
          return yield* Effect.fail({
            code: "tool_not_declared",
            message: `The Mod did not declare the Nodex tool "${name}".`,
          });
        const { pluginId: modId, projectId } = view.binding;
        return yield* whileActive(nodexTools.call({ modId, projectId }, name, args));
      }
      const server = view.server;
      if (!server) return yield* Effect.fail(unsupported);
      if (isModHostOnlyTool(view.mod, server.scope.serverKey, name))
        return yield* Effect.fail({
          code: "tool_not_granted",
          message: "This tool is reserved for a Mod command.",
        });
      return yield* whileActive(
        broker.callTool(server.scope, server.lease, name, args).pipe(
          Effect.mapError(() => ({
            code: "tool_unavailable",
            message: `The Mod server could not call "${name}".`,
          })),
        ),
      );
    }
    if (method === MOD_VIEW_METHODS.writeClipboard) {
      if (view.mod === undefined) return yield* Effect.fail(unsupported);
      return yield* whileActive(nativeMethods.writeClipboard(params));
    }
    if (method === MOD_VIEW_METHODS.saveFile) {
      if (view.mod === undefined) return yield* Effect.fail(unsupported);
      return yield* whileActive(nativeMethods.saveFile(owner.windowId, params, assertCurrent));
    }
    if (
      (method === "ui/message" || method === "ui/update-model-context") &&
      view.binding.kind === "thread"
    )
      return {};
    if (!view.fileUri || view.binding.kind !== "file") return yield* Effect.fail(unsupported);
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
    return yield* whileActive(
      operation.method === "resources/read" ? read(operation.representation) : watch,
    );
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
