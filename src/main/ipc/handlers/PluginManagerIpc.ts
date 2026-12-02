import { getMainIntl } from "../../i18n/main-intl";
import { ElectronDesktop } from "../../platform/electron/ElectronDesktop";
import { isAbsolute } from "node:path";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type { IpcMainInvokeEvent } from "electron";
import type { PluginQueries, PluginCommands } from "../../../shared/codex-plugin-management";
import { PluginManager } from "../../codex-application/PluginManager";
import { pluginError, pluginFailure } from "../../codex-application/PluginManagementError";
import { MainConfig } from "../../app/MainConfig";
import { ElectronIpc } from "../../platform/electron/ElectronIpc";
import { requireTrustedAppRendererSender } from "../../platform/electron/TrustedRendererSender";
import { WindowRuntime } from "../../window-runtime/WindowRuntime";
import { safeSendToWindow } from "../../ipc-safe-send";
import { modNameFromId } from "../../../shared/mods/registry";
import { pluginPathComponent } from "../../../host/agent-plugins/PluginCatalog";

const context = {
  hostId: Schema.Literal("local"),
  projectId: Schema.NullOr(Schema.NonEmptyString),
};
const ContextInput = Schema.Struct(context);
const folderInput = Schema.Struct({
  ...context,
  folder: Schema.String.check(
    Schema.makeFilter((path) => isAbsolute(path) && !path.includes("\0")),
  ),
});
const updateInput = Schema.Struct({ ...context, pluginId: Schema.NonEmptyString });
const localSelector = {
  ...context,
  marketplacePath: Schema.NonEmptyString,
  remoteMarketplaceName: Schema.optionalKey(Schema.Never),
  pluginName: Schema.NonEmptyString,
};
const remoteSelector = {
  ...context,
  marketplacePath: Schema.optionalKey(Schema.Never),
  remoteMarketplaceName: Schema.NonEmptyString,
  pluginName: Schema.NonEmptyString,
};
const selector = Schema.Union([Schema.Struct(localSelector), Schema.Struct(remoteSelector)]);
const cursor = Schema.optionalKey(Schema.NullOr(Schema.String));
const personalCursor = Schema.optionalKey(
  Schema.NullOr(
    Schema.Struct({
      workspaceCreatedPageToken: Schema.NullOr(Schema.String),
      userPageToken: Schema.NullOr(Schema.String),
    }),
  ),
);
const skill = Schema.Union([
  Schema.Struct({
    ...context,
    path: Schema.NonEmptyString,
    name: Schema.optionalKey(Schema.Never),
    enabled: Schema.Boolean,
  }),
  Schema.Struct({
    ...context,
    path: Schema.optionalKey(Schema.Never),
    name: Schema.NonEmptyString,
    enabled: Schema.Boolean,
  }),
]);
export const pluginQuerySchemas = {
  "app-tools": Schema.Struct({ ...context, appId: Schema.NonEmptyString }),
  marketplaces: ContextInput,
  apps: Schema.Struct({
    ...context,
    appIds: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
    forceRefresh: Schema.optionalKey(Schema.Boolean),
  }),
  "mcp-servers": ContextInput,
  "recommended-skills": Schema.Struct({ ...context, refresh: Schema.optionalKey(Schema.Boolean) }),
  "creation-capabilities": ContextInput,
  "plugin-hooks": selector,
  list: Schema.Struct({ ...context, forceRefetch: Schema.optionalKey(Schema.Boolean) }),
  installed: ContextInput,
  "available-from-nodex": ContextInput,
  "develop-reviews": ContextInput,
  read: Schema.Union([
    Schema.Struct({ ...localSelector, forceRefreshApps: Schema.optionalKey(Schema.Boolean) }),
    Schema.Struct({ ...remoteSelector, forceRefreshApps: Schema.optionalKey(Schema.Boolean) }),
  ]),
  search: Schema.Struct({
    ...context,
    term: Schema.String,
    scope: Schema.optionalKey(Schema.Literals(["global", "personal", "workspace"])),
    cursor,
  }),
  skills: Schema.Struct({ ...context, forceReload: Schema.optionalKey(Schema.Boolean) }),
  "skill-contents": Schema.Union([
    Schema.Struct({
      ...context,
      recommendedSkillId: Schema.NonEmptyString,
      path: Schema.optionalKey(Schema.Never),
      remoteMarketplaceName: Schema.optionalKey(Schema.Never),
      remotePluginId: Schema.optionalKey(Schema.Never),
      skillName: Schema.optionalKey(Schema.Never),
    }),
    Schema.Struct({
      ...context,
      path: Schema.NonEmptyString,
      recommendedSkillId: Schema.optionalKey(Schema.Never),
      remoteMarketplaceName: Schema.optionalKey(Schema.Never),
      remotePluginId: Schema.optionalKey(Schema.Never),
      skillName: Schema.optionalKey(Schema.Never),
    }),
    Schema.Struct({
      ...context,
      path: Schema.optionalKey(Schema.Never),
      recommendedSkillId: Schema.optionalKey(Schema.Never),
      remoteMarketplaceName: Schema.NonEmptyString,
      remotePluginId: Schema.NonEmptyString,
      skillName: Schema.NonEmptyString,
    }),
  ]),
  hooks: ContextInput,
  "public-home": ContextInput,
  category: Schema.Struct({
    ...context,
    slug: Schema.NonEmptyString,
    search: Schema.optionalKey(Schema.String),
    cursor,
  }),
  personal: ContextInput,
  "personal-page": Schema.Struct({
    ...context,
    feed: Schema.Literals(["created", "shared"]),
    cursor: personalCursor,
  }),
  "marketplace-removal-preview": Schema.Struct({
    ...context,
    marketplaceName: Schema.NonEmptyString,
    marketplacePath: Schema.optionalKey(Schema.NullOr(Schema.NonEmptyString)),
  }),
} as const;
export const pluginCommandSchemas = {
  "app-tool-enabled": Schema.Struct({
    ...context,
    appId: Schema.NonEmptyString,
    toolName: Schema.NonEmptyString,
    enabled: Schema.Boolean,
  }),
  "app-enabled": Schema.Struct({
    ...context,
    appId: Schema.NonEmptyString,
    enabled: Schema.Boolean,
  }),
  "plugin-hooks-trust": selector,
  "plugin-mcp-enabled": Schema.Union([
    Schema.Struct({ ...localSelector, name: Schema.NonEmptyString, enabled: Schema.Boolean }),
    Schema.Struct({ ...remoteSelector, name: Schema.NonEmptyString, enabled: Schema.Boolean }),
  ]),
  "app-disconnect": Schema.Struct({
    ...context,
    appId: Schema.NonEmptyString,
    linkId: Schema.optionalKey(Schema.NonEmptyString),
  }),
  "mcp-save": Schema.Struct({
    ...context,
    name: Schema.NonEmptyString,
    previousName: Schema.optionalKey(Schema.NonEmptyString),
    declaration: Schema.Record(Schema.String, Schema.Json),
  }),
  "mcp-remove": Schema.Struct({ ...context, name: Schema.NonEmptyString }),
  "mcp-enabled": Schema.Struct({
    ...context,
    name: Schema.NonEmptyString,
    enabled: Schema.Boolean,
  }),
  "mcp-login": Schema.Struct({
    ...context,
    name: Schema.NonEmptyString,
    scopes: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
    clientRegistration: Schema.optionalKey(Schema.NullOr(Schema.Literals(["auto", "cimd", "dcr"]))),
  }),
  "skill-install": Schema.Struct({
    ...context,
    id: Schema.NonEmptyString,
    scope: Schema.Literals(["user", "project"]),
    cwd: Schema.optionalKey(Schema.NonEmptyString),
  }),
  "skill-uninstall": Schema.Struct({ ...context, path: Schema.NonEmptyString }),
  "prepare-helper": Schema.Struct({
    ...context,
    helper: Schema.Literals(["plugin-creator", "record-and-replay"]),
    installAttemptId: Schema.NonEmptyString,
  }),
  install: Schema.Union([
    Schema.Struct({
      ...context,
      marketplacePath: Schema.NonEmptyString,
      remoteMarketplaceName: Schema.optionalKey(Schema.Never),
      pluginName: Schema.NonEmptyString,
      installAttemptId: Schema.NonEmptyString,
    }),
    Schema.Struct({
      ...context,
      marketplacePath: Schema.optionalKey(Schema.Never),
      remoteMarketplaceName: Schema.NonEmptyString,
      pluginName: Schema.NonEmptyString,
      installAttemptId: Schema.NonEmptyString,
    }),
  ]),
  uninstall: Schema.Struct({
    ...context,
    pluginId: Schema.NonEmptyString,
    expectedSource: Schema.optionalKey(Schema.Literals(["bundled", "develop", "folder", "git"])),
  }),
  "install-from-nodex": Schema.Struct({
    ...context,
    pluginId: Schema.NonEmptyString.check(
      Schema.makeFilter((id) => {
        const name = modNameFromId(id);
        return name !== null && pluginPathComponent(name);
      }),
    ),
  }),
  "set-enabled": Schema.Struct({
    ...context,
    pluginId: Schema.NonEmptyString,
    enabled: Schema.Boolean,
  }),
  "skill-enabled": skill,
  "marketplace-add": Schema.Struct({
    ...context,
    source: Schema.NonEmptyString,
    refName: Schema.optionalKey(Schema.NullOr(Schema.String)),
    sparsePaths: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
  }),
  "marketplace-remove": Schema.Struct({
    ...context,
    marketplaceName: Schema.NonEmptyString,
    marketplacePath: Schema.optionalKey(Schema.NullOr(Schema.NonEmptyString)),
    operationId: Schema.optionalKey(Schema.NonEmptyString),
  }),
  "marketplace-upgrade": Schema.Struct({
    ...context,
    marketplaceName: Schema.optionalKey(Schema.NullOr(Schema.NonEmptyString)),
  }),
  refresh: ContextInput,
  "folder-pick": ContextInput,
  "folder-prepare": folderInput,
  "git-prepare": Schema.Struct({
    ...context,
    url: Schema.NonEmptyString,
    ref: Schema.optionalKey(Schema.NonEmptyString),
    subdirectory: Schema.optionalKey(Schema.NonEmptyString),
  }),
  "develop-answer": Schema.Struct({
    ...context,
    reviewId: Schema.String.check(Schema.isUUID()),
    approved: Schema.Boolean,
  }),
  "folder-install": Schema.Struct({ ...context, stagingId: Schema.String.check(Schema.isUUID()) }),
  "folder-discard": Schema.Struct({ ...context, stagingId: Schema.String.check(Schema.isUUID()) }),
  "folder-update": updateInput,
  update: updateInput,
  "set-project-scope": Schema.Struct({
    ...context,
    pluginId: Schema.NonEmptyString,
    scope: Schema.Union([
      Schema.Struct({ kind: Schema.Literal("all") }),
      Schema.Struct({
        kind: Schema.Literal("projects"),
        projectIds: Schema.Array(Schema.NonEmptyString),
      }),
    ]),
  }),
} as const;
export const live = Layer.effectDiscard(
  Effect.gen(function* () {
    const manager = yield* PluginManager;
    const ipc = yield* ElectronIpc;
    const config = yield* MainConfig;
    const windows = yield* WindowRuntime;
    const desktop = yield* ElectronDesktop;
    const pickFolder = Effect.fn("PluginManagerIpc.pickFolder")(function* (
      event: IpcMainInvokeEvent,
    ) {
      const owner = windows.getRegisteredWindow(event.sender.id);
      if (!owner) return null;
      return yield* Effect.tryPromise(() =>
        desktop.chooseFiles(owner, {
          title: getMainIntl().formatMessage({
            id: "main.filePicker.plugin.title",
            defaultMessage: "Choose Mod folder",
          }),
          properties: ["openDirectory"],
        }),
      ).pipe(
        Effect.map(([folder]) => folder ?? null),
        Effect.mapError(() =>
          pluginError("service_unavailable", "Could not open the folder picker."),
        ),
      );
    });
    const authorize = (event: IpcMainInvokeEvent) =>
      Effect.try({
        try: () => {
          requireTrustedAppRendererSender(event, "Plugin management", config.rendererUrl);
        },
        catch: () =>
          pluginError("policy_denied", "Mod management requires a trusted Nodex window."),
      });
    const registerQuery = <K extends keyof PluginQueries>(name: K) =>
      ipc.handleQuery(`codex:plugins:${name}`, (event, raw) =>
        authorize(event).pipe(
          Effect.andThen(
            Schema.decodeUnknownEffect(pluginQuerySchemas[name])(raw).pipe(
              Effect.mapError(() => pluginError("invalid_input", "Invalid Mod request.")),
            ),
          ),
          Effect.flatMap((input) => manager.query(name, input as PluginQueries[K]["input"])),
        ),
      );
    const registerCommand = <K extends keyof PluginCommands>(name: K) =>
      ipc.handlePlainCommand(`codex:plugins:${name}`, (event, raw) =>
        authorize(event).pipe(
          Effect.andThen(
            Schema.decodeUnknownEffect(pluginCommandSchemas[name])(raw).pipe(
              Effect.mapError(() => pluginError("invalid_input", "Invalid Mod request.")),
            ),
          ),
          Effect.flatMap((input) =>
            name === "folder-pick"
              ? pickFolder(event).pipe(
                  Effect.map((result) => result as PluginCommands[K]["output"]),
                )
              : manager.command(name, input as PluginCommands[K]["input"]),
          ),
          Effect.catch((error) => {
            const outcome = {
              status:
                error.code === "policy_denied" ? ("policy_denied" as const) : ("failed" as const),
              error: pluginFailure(error),
            };
            return Effect.succeed(
              (name === "marketplace-remove"
                ? {
                    marketplaceName: "",
                    operationId: "",
                    pluginIds: [],
                    completedPluginIds: [],
                    remainingPluginIds: [],
                    protected: error.code === "policy_denied",
                    removed: false,
                    outcome,
                  }
                : name === "folder-pick"
                  ? null
                  : name === "folder-discard"
                    ? undefined
                    : outcome) as PluginCommands[K]["output"],
            );
          }),
        ),
      );
    for (const name of Object.keys(pluginQuerySchemas) as (keyof PluginQueries)[])
      yield* registerQuery(name);
    for (const name of Object.keys(pluginCommandSchemas) as (keyof PluginCommands)[])
      yield* registerCommand(name);
    yield* manager.changes.pipe(
      Stream.runForEach((event) =>
        Effect.sync(() => {
          for (const window of windows.all())
            safeSendToWindow(window, "codex:plugins:changed", [event]);
        }),
      ),
      Effect.forkScoped({ startImmediately: true }),
    );
  }),
);
