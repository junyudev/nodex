import { makeModRegistryNode } from "../platform/node/ModRegistryNode";
import { PORTABLE_1_0_MANIFEST_SCHEMA } from "../../shared/agent-plugins/portable-1.0.0";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as Effect from "effect/Effect";
import { it } from "@effect/vitest";
import { expect } from "vitest";
import { makeModRegistry } from "../../host/mods/ModRegistry";
import { MODS_MARKETPLACE, modId } from "../../shared/mods/registry";
import { pluginSummary } from "../../shared/test-fixtures/plugins";
import { makeModPluginReconciler, type ModPluginRequestPort } from "./mod-plugin-reconciler";

const name = "example";
const id = modId(name);

it.live(
  "registers Mods, repairs the native copy, mirrors enablement, and removes stale installs",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const home = yield* Effect.acquireRelease(
          Effect.promise(() => mkdtemp(join(tmpdir(), "nodex-mod-sync-"))),
          (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
        );
        const source = join(home, "source");
        const codexHome = join(home, "codex");
        const cache = join(codexHome, "plugins", "cache", MODS_MARKETPLACE, name, "local");
        const bundledFolder = fileURLToPath(
          new URL("../../host/mods/fixtures/bundled-theme/", import.meta.url),
        );
        const registry = yield* makeModRegistry(
          home,
          makeModRegistryNode(process.env, process.platform, [bundledFolder]),
        );
        expect((yield* registry.inventory).map(({ record }) => record.id)).toEqual([
          modId("bundled-theme"),
        ]);
        expect(
          catalogEntries(yield* Effect.promise(() => readFile(registry.catalogPath, "utf8"))),
        ).toEqual([]);
        yield* Effect.promise(() => mkdir(source));
        const installGeneration = Effect.fnUntraced(function* (description: string) {
          yield* Effect.promise(() =>
            writeFile(
              join(source, "plugin.json"),
              JSON.stringify({ $schema: PORTABLE_1_0_MANIFEST_SCHEMA, name, description }),
            ),
          );
          const review = yield* registry.prepareFolder(source);
          if (review.status !== "ready") throw new Error(review.reasons.join(" "));
          yield* registry.commit(review.preview.stagingId);
        });
        yield* installGeneration("First");
        yield* registry.setEnabled(id, false);

        let added = false;
        const configured: Record<string, { enabled: boolean }> = {};
        const writes: string[] = [];
        const request = ((method: string, params: Record<string, unknown>) =>
          Effect.promise(async () => {
            switch (method) {
              case "plugin/list": {
                const entries = catalogEntries(await readFile(registry.catalogPath, "utf8"));
                expect(entries.every((entry) => entry.name === name)).toBe(true);
                const current = entries[0];
                return {
                  marketplaces: !added
                    ? []
                    : [
                        {
                          name: MODS_MARKETPLACE,
                          path: registry.catalogPath,
                          plugins: current
                            ? [
                                pluginSummary({
                                  id,
                                  name,
                                  installed: Object.hasOwn(configured, id),
                                  enabled: configured[id]?.enabled ?? false,
                                  localVersion: "local",
                                }),
                              ]
                            : [],
                        },
                      ],
                };
              }
              case "config/read":
                return {
                  config: {},
                  layers: [
                    {
                      name: { type: "user", file: "/config.toml" },
                      version: "next",
                      config: { plugins: { ...configured } },
                    },
                  ],
                };
              case "marketplace/add":
                expect(params.source).toBe(registry.root);
                writes.push(method);
                added = true;
                return { marketplaceName: MODS_MARKETPLACE };
              case "plugin/install": {
                expect(params.pluginName).toBe(name);
                const entry = catalogEntries(await readFile(registry.catalogPath, "utf8"))[0]!;
                writes.push(method);
                await rm(cache, { recursive: true, force: true });
                await mkdir(dirname(cache), { recursive: true });
                await cp(join(registry.root, entry.source.path), cache, { recursive: true });
                configured[id] = { enabled: true };
                return {};
              }
              case "config/batchWrite": {
                writes.push(method);
                const edits = params.edits as { keyPath: string; value: boolean }[];
                expect(edits[0]?.keyPath).toBe(`plugins."${id}".enabled`);
                configured[id] = { enabled: edits[0]!.value };
                return { status: "ok" };
              }
              case "plugin/uninstall":
                expect(params.pluginId).toBe(id);
                writes.push(method);
                await rm(cache, { recursive: true, force: true });
                delete configured[id];
                return {};
              default:
                throw new Error(`Unexpected fake request ${method}`);
            }
          })) as ModPluginRequestPort<never>["request"];
        const reconcile = makeModPluginReconciler(registry, codexHome)({ request });
        yield* reconcile;
        expect(writes.splice(0)).toEqual([
          "marketplace/add",
          "plugin/install",
          "config/batchWrite",
        ]);
        expect(configured[id]?.enabled).toBe(false);

        yield* reconcile;
        expect(writes).toEqual([]);

        yield* installGeneration("Second");
        yield* reconcile;
        expect(writes.splice(0)).toEqual(["plugin/install", "config/batchWrite"]);
        expect(yield* Effect.promise(() => readFile(join(cache, "plugin.json"), "utf8"))).toContain(
          "Second",
        );

        yield* registry.uninstall(id);
        yield* reconcile;
        expect(writes.splice(0)).toEqual(["plugin/uninstall"]);
        yield* reconcile;
        expect(writes).toEqual([]);
      }),
    ),
);

function catalogEntries(raw: string) {
  return (JSON.parse(raw) as { plugins: { name: string; source: { path: string } }[] }).plugins;
}
