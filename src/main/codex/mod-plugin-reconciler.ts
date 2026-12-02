import { readdir, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import type {
  ClientRequestMethod,
  ClientRequestParamsByMethod,
  ClientRequestResponsesByMethod,
} from "@nodex/effect-codex-app-server/rpc";
import type { ConfigReadResponse } from "@nodex/codex-app-server-protocol/v2/ConfigReadResponse";
import type { ConfigEdit } from "@nodex/codex-app-server-protocol/v2/ConfigEdit";
import * as Effect from "effect/Effect";
import { pluginPathComponent, resolvePluginCache } from "../../host/agent-plugins/PluginCatalog";
import { packageFilesNode } from "../../host/agent-plugins/PackageFilesNode";
import type { ModRegistry } from "../../host/mods/ModRegistry";
import { MODS_MARKETPLACE, modId, modNameFromId } from "../../shared/mods/registry";
import {
  configuredTable,
  writablePluginConfigLayer,
} from "../codex-application/PluginSettingsModel";

type ModMethod = Extract<
  ClientRequestMethod,
  | "plugin/list"
  | "marketplace/add"
  | "plugin/install"
  | "plugin/uninstall"
  | "config/read"
  | "config/batchWrite"
>;

export interface ModPluginRequestPort<E> {
  readonly request: <M extends ModMethod>(
    method: M,
    params: ClientRequestParamsByMethod[M],
  ) => Effect.Effect<ClientRequestResponsesByMethod[M], E>;
}

const canonical = (path: string) => realpath(path).catch(() => resolve(path));
const cachedNames = Effect.fnUntraced(function* (home: string) {
  const names = yield* Effect.tryPromise(async () =>
    (await readdir(join(home, "plugins", "cache", MODS_MARKETPLACE), { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && pluginPathComponent(entry.name))
      .map(({ name }) => modId(name)),
  ).pipe(Effect.orElseSucceed(() => []));
  const installed = yield* Effect.forEach(
    names,
    (id) => resolvePluginCache(home, id, null).pipe(Effect.map((path) => (path ? id : null))),
    { concurrency: 4 },
  );
  return installed.filter((id) => id !== null);
});

const observedDigest = (home: string, id: string, version: string | null) =>
  resolvePluginCache(home, id, version).pipe(
    Effect.flatMap((path) =>
      path
        ? packageFilesNode.open(path).pipe(Effect.flatMap(({ digest }) => digest))
        : Effect.succeed(null),
    ),
    Effect.orElseSucceed(() => null),
  );

export const makeModPluginReconciler = (registry: ModRegistry["Service"], codexHome: string) => {
  // Codex's installer may exclude files (for example symlinks in a developing Mod). Keep
  // both observations so repeated reconciliation doesn't reinstall an unchanged native copy.
  const installed = new Map<string, { desired: string; observed: string | null }>();
  return Effect.fn("ModPluginReconciler.reconcile")(function* <E>(client: ModPluginRequestPort<E>) {
    const localMarketplace = client
      .request("plugin/list", { cwds: [], marketplaceKinds: ["local"] })
      .pipe(
        Effect.map(({ marketplaces }) =>
          marketplaces.find(({ name }) => name === MODS_MARKETPLACE),
        ),
      );
    const desired = yield* registry.codexInventory;
    let marketplace = yield* localMarketplace;
    if (!marketplace) {
      const added = yield* client.request("marketplace/add", { source: registry.root });
      if (added.marketplaceName !== MODS_MARKETPLACE)
        return yield* Effect.fail(new Error("Codex registered an unexpected Mod marketplace."));
      marketplace = yield* localMarketplace;
    }
    const marketplacePath = marketplace?.path;
    if (!marketplacePath || !marketplace)
      return yield* Effect.fail(new Error("Codex did not publish the Mods marketplace."));
    const pathMatches = yield* Effect.promise(
      async () => (await canonical(marketplacePath)) === (await canonical(registry.catalogPath)),
    );
    if (!pathMatches)
      return yield* Effect.fail(new Error("The Mods marketplace name is already in use."));

    const readConfig = client
      .request("config/read", { cwd: null, includeLayers: true })
      .pipe(Effect.map((response) => response as unknown as ConfigReadResponse));
    let config = yield* readConfig;
    const userPlugins = (config: ConfigReadResponse) =>
      configuredTable(configuredTable(writablePluginConfigLayer(config)?.config).plugins);
    // A removed package is no longer in plugin/list. Discover stale copies and overrides
    // through the cache and the owning user config, in addition to the native catalog.
    const stale = new Set([
      ...(yield* cachedNames(codexHome)),
      ...Object.keys(userPlugins(config)).filter((id) => {
        const name = modNameFromId(id);
        return name !== null && pluginPathComponent(name);
      }),
      ...marketplace.plugins.filter(({ installed }) => installed).map(({ id }) => id),
    ]);
    const failures: E[] = [];
    const attempt = (operation: Effect.Effect<unknown, E>) =>
      operation.pipe(
        Effect.as(true),
        Effect.orElseSucceed((error) => {
          failures.push(error);
          return false;
        }),
      );
    const available = new Set<string>();
    let changed = false;
    for (const mod of desired) {
      const { id, name } = mod.record;
      stale.delete(id);
      if (!mod.package) continue;
      const digest = mod.package.digest;
      const current = marketplace.plugins.find((plugin) => plugin.id === id);
      const copied = yield* observedDigest(codexHome, id, current?.localVersion ?? null);
      const last = installed.get(id);
      const matches =
        copied === digest ||
        (copied !== null && last?.desired === digest && last.observed === copied);
      if (!current?.installed || !matches) {
        if (
          !(yield* attempt(client.request("plugin/install", { marketplacePath, pluginName: name })))
        )
          continue;
        changed = true;
        installed.set(id, {
          desired: digest,
          observed: yield* observedDigest(codexHome, id, null),
        });
      }
      available.add(id);
    }
    for (const id of stale) {
      if (!(yield* attempt(client.request("plugin/uninstall", { pluginId: id })))) continue;
      changed = true;
      installed.delete(id);
    }
    if (changed) config = yield* readConfig;
    const configured = userPlugins(config);
    const edits = desired.flatMap(({ record: { id, enabled } }): ConfigEdit[] => {
      if (!available.has(id) || configuredTable(configured[id]).enabled === enabled) return [];
      return [
        {
          keyPath: `plugins.${JSON.stringify(id)}.enabled`,
          value: enabled,
          mergeStrategy: "replace",
        },
      ];
    });
    const complete = () => (failures.length ? Effect.fail(failures[0]!) : Effect.void);
    if (!edits.length) return yield* complete();
    const user = writablePluginConfigLayer(config);
    if (!user || user.name.type !== "user")
      return yield* Effect.fail(new Error("Versioned Codex user configuration is unavailable."));
    const result = yield* client.request("config/batchWrite", {
      edits: edits as unknown as ClientRequestParamsByMethod["config/batchWrite"]["edits"],
      filePath: user.name.file,
      expectedVersion: user.version,
      reloadUserConfig: true,
    });
    if (result.status === "okOverridden")
      return yield* Effect.fail(new Error("Mod enablement is overridden by Codex policy."));
    return yield* complete();
  });
};
