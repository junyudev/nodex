import { describe, expect, vi } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";
import * as Stream from "effect/Stream";
import { it } from "@effect/vitest";
import type { PluginSummary } from "@nodex/codex-app-server-protocol/v2/PluginSummary";
import {
  makeTestedBrowserAppServerPair,
  writeBrowserRuntimeFixture,
} from "./browser-runtime-test-fixture";
import {
  resolveBrowserRuntimeBundle,
  type BrowserRuntimeAvailability,
} from "./browser-runtime-bundle";
import { nodexDesktopToolMarketplaceName } from "./bundled-desktop-tool-marketplace";
import { BROWSER_SKILL_PATH } from "./desktop-tool-agent-guidance";
import {
  browserPluginRequestPortFromPromise,
  makeBrowserPluginReconciler,
  materializeDesktopToolPlugins,
  type BrowserPluginReconcilerOptions,
} from "./browser-plugin-reconciler";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DesktopToolRuntime,
  testLayer as desktopToolsLayer,
} from "../host-runtime/DesktopToolRuntime";
import { ComputerUseRuntime } from "../host-runtime/ComputerUseRuntime";
import { providerKeyHome } from "../agent-runtime/provider-key-providers";

function makeTestBrowserPluginReconciler(
  options: Omit<BrowserPluginReconcilerOptions, "codexHome"> & {
    readonly staleCache?: RevisedPluginName;
    readonly shouldPublishInstalledSkill?: () => boolean;
    readonly client: {
      readonly request: (method: string, params?: unknown) => Promise<unknown>;
    };
  },
) {
  const codexHome = path.join(options.runtimeStateHome, "fixture-codex");
  const marketplaceName = nodexDesktopToolMarketplaceName(options.runtimeStateHome);
  const skills = {
    browser: BROWSER_SKILL_PATH,
    "computer-use": "skills/computer-use/SKILL.md",
  };
  const cachedSkill = (pluginName: RevisedPluginName, version: string) =>
    path.join(codexHome, "plugins/cache", marketplaceName, pluginName, version, skills[pluginName]);
  if (options.staleCache) {
    const stalePath = cachedSkill(options.staleCache, "1.0.0-test");
    fs.mkdirSync(path.dirname(stalePath), { recursive: true });
    fs.writeFileSync(stalePath, "Vendor skill before Nodex guidance\n");
  }
  const publishSkill = (pluginName: RevisedPluginName) => {
    const source = path.join(
      options.runtimeStateHome,
      ".tmp",
      "bundled-marketplaces",
      marketplaceName,
      "plugins",
      pluginName,
      skills[pluginName],
    );
    if (!fs.existsSync(source)) return;
    const cachePath = cachedSkill(pluginName, MATERIALIZED_VERSIONS[pluginName]);
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    fs.copyFileSync(source, cachePath);
  };
  const client = browserPluginRequestPortFromPromise({
    request: async (method, params) => {
      if (method === "plugin/list") {
        for (const pluginName of ["browser", "computer-use"] as const) {
          if (pluginName !== options.staleCache) publishSkill(pluginName);
        }
      }
      const result = await options.client.request(method, params);
      if (method === "plugin/install" && (options.shouldPublishInstalledSkill?.() ?? true)) {
        const { pluginName } = params as { pluginName: string };
        if (pluginName === "browser" || pluginName === "computer-use") publishSkill(pluginName);
      }
      return result;
    },
  });
  return makeBrowserPluginReconciler({
    ...options,
    codexHome,
    get browserRuntime() {
      return options.browserRuntime;
    },
  }).pipe(
    Effect.map((reconciler) => ({
      ...reconciler,
      ensureInstalled: reconciler
        .ensureInstalled(
          Effect.succeed({
            client,
            readInventory: Effect.succeed(null),
          }),
        )
        .pipe(Effect.map(({ plugins }) => plugins)),
    })),
  );
}

async function makeRuntime() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nodex-browser-plugin-"));
  const bundleRoot = path.join(root, "browser-runtime");
  const manifest = writeBrowserRuntimeFixture(bundleRoot);
  const testedPair = makeTestedBrowserAppServerPair({ bundleRoot, manifest });
  const browserRuntime = await resolveBrowserRuntimeBundle({
    appServerIdentity: testedPair.appServer,
    runtimeRoot: root,
    targetArch: "arm64",
    targetPlatform: "darwin",
    testedPairs: [testedPair],
  });
  if (browserRuntime.status === "unavailable") throw new Error(browserRuntime.message);
  const runtimeStateHome = path.join(root, "state");
  const marketplaceName = nodexDesktopToolMarketplaceName(runtimeStateHome);
  const marketplaceRoot = path.join(
    runtimeStateHome,
    ".tmp",
    "bundled-marketplaces",
    marketplaceName,
  );
  const marketplacePath = path.join(marketplaceRoot, ".agents", "plugins", "marketplace.json");
  return {
    browserRuntime,
    marketplaceName,
    marketplacePath,
    marketplaceRoot,
    root,
    runtimeStateHome,
  };
}

const MATERIALIZED_BROWSER_VERSION = "1.0.0-test+nodex.7";
const MATERIALIZED_COMPUTER_USE_VERSION = "1.0.0-test+nodex.1";
const MATERIALIZED_VERSIONS = {
  browser: MATERIALIZED_BROWSER_VERSION,
  "computer-use": MATERIALIZED_COMPUTER_USE_VERSION,
};
type RevisedPluginName = keyof typeof MATERIALIZED_VERSIONS;

function plugin(input: {
  enabled: boolean;
  installed: boolean;
  name?: "browser" | "chrome" | "computer-use";
  marketplaceName?: string;
  version: string;
}): PluginSummary {
  const name = input.name ?? "browser";
  return {
    authPolicy: "ON_INSTALL",
    availability: "AVAILABLE",
    disabledReason: null,
    eligiblePlanTypes: null,
    enabled: input.enabled,
    id: `${name}@${input.marketplaceName ?? "openai-bundled"}`,
    installPolicy: "AVAILABLE",
    installPolicySource: null,
    installed: input.installed,
    installedAt: null,
    interface: null,
    keywords: [],
    localVersion: input.version,
    mustShowInstallationInterstitial: null,
    name,
    remotePluginId: null,
    shareContext: null,
    source: { type: "local", path: `/tmp/${name}` },
    version: input.version,
  };
}

const computerUnavailable = {
  status: "unavailable",
  reason: "disabled",
  message: "disabled",
} as const;
const disabledComputerUse = ComputerUseRuntime.of({
  current: () => computerUnavailable,
  ensureReady: Effect.succeed(computerUnavailable),
  managedServiceChanges: Stream.empty,
  managedServiceSnapshot: () => ({ generation: 0, status: "pending" }),
  reconcileManagedService: () => Effect.succeed({ generation: 0, status: "pending" }),
});

describe("BrowserPluginReconciler", () => {
  it.effect(
    "installs the Browser skill in the key's Codex home before enabling it for a chat",
    () =>
      Effect.gen(function* () {
        const fixture = yield* Effect.promise(() => makeRuntime());
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => fs.rmSync(fixture.root, { recursive: true, force: true })),
        );
        const home = providerKeyHome(fixture.root, { id: "key-fixture", agent: "codex" });
        const browserId = `browser@${fixture.marketplaceName}`;
        const foreignBrowserId = "browser@nodex-desktop-012345abcdef";
        const browserSource = path.join(fixture.marketplaceRoot, "plugins", "browser");
        const browserCache = path.join(
          home,
          "plugins",
          "cache",
          fixture.marketplaceName,
          "browser",
          MATERIALIZED_BROWSER_VERSION,
        );
        let registered = false;
        let globallyEnabled = false;
        let opens = 0;
        let requests = 0;
        const client = browserPluginRequestPortFromPromise({
          request: async (method, params) => {
            requests++;
            if (method === "marketplace/add") {
              expect(params).toEqual({ source: fixture.marketplaceRoot });
              registered = true;
              return {};
            }
            if (method === "plugin/install") {
              expect(params).toEqual({
                marketplacePath: fixture.marketplacePath,
                pluginName: "browser",
              });
              fs.rmSync(browserCache, { recursive: true, force: true });
              fs.cpSync(browserSource, browserCache, { recursive: true });
              globallyEnabled = true;
              return {};
            }
            if (method === "config/batchWrite") {
              expect(params).toMatchObject({
                edits: [{ keyPath: `plugins.${browserId}.enabled`, value: false }],
              });
              globallyEnabled = false;
              return {};
            }
            if (method === "skills/list") return { data: [] };
            if (method !== "plugin/list") throw new Error(`Unexpected request: ${method}`);
            return {
              marketplaces: registered
                ? [
                    {
                      name: fixture.marketplaceName,
                      path: fixture.marketplacePath,
                      plugins: [
                        plugin({
                          marketplaceName: fixture.marketplaceName,
                          enabled: globallyEnabled,
                          installed: fs.existsSync(browserCache),
                          version: MATERIALIZED_BROWSER_VERSION,
                        }),
                      ],
                    },
                  ]
                : [],
            };
          },
        });
        const serverPath = path.join(fixture.root, "artifact-template-picker.mjs");
        fs.writeFileSync(serverPath, "");
        const listSkills = () =>
          Effect.sync(() => {
            requests++;
            return { data: [] };
          });
        const runtime = yield* DesktopToolRuntime.pipe(
          Effect.provide(
            desktopToolsLayer({
              browserRuntime: fixture.browserRuntime,
              runtimeStateHome: fixture.runtimeStateHome,
              codexHome: path.join(fixture.root, "main"),
              availableBackends: () => ["chrome"],
              computerUse: disabledComputerUse,
              artifactTemplatePickerEnabled: Effect.succeed(true),
              artifactTemplatePickerRuntime: { serverPath, nodePath: "/node" },
              localPlugins: {
                client: { request: () => Effect.die("The main Codex home was selected") },
                listSkills,
              },
              openPluginHome: (target) => {
                opens++;
                expect(target.path).toBe(home);
                return Effect.succeed({
                  client,
                  listSkills,
                  listPlugins: () =>
                    Effect.sync(() => {
                      requests++;
                      return {
                        marketplaces: [
                          {
                            name: "nodex-desktop-012345abcdef",
                            path: null,
                            interface: null,
                            plugins: [
                              {
                                ...plugin({ enabled: true, installed: true, version: "other" }),
                                id: foreignBrowserId,
                              },
                            ],
                          },
                        ],
                        marketplaceLoadErrors: [],
                      };
                    }),
                });
              },
              readConfigRequirements: Effect.die("Unexpected requirements read"),
            }),
          ),
        );
        const target = { path: home, binaryPath: path.join(fixture.root, "bin", "codex") };
        const config = yield* runtime.threadConfig(fixture.root, target);
        expect(config).toMatchObject({
          [`plugins.${browserId}.enabled`]: true,
          [`plugins.${foreignBrowserId}.enabled`]: false,
          [`plugins.chrome@${fixture.marketplaceName}.enabled`]: false,
          "mcp_servers.node_repl": { env: { BROWSER_USE_AVAILABLE_BACKENDS: "chrome" } },
        });
        expect(globallyEnabled).toBe(false);
        expect(fs.readFileSync(path.join(browserCache, BROWSER_SKILL_PATH), "utf8")).toBe(
          fs.readFileSync(path.join(browserSource, BROWSER_SKILL_PATH), "utf8"),
        );
        expect(opens).toBe(1);
        const coldRequests = requests;
        const marker = path.join(browserCache, "retained");
        fs.writeFileSync(marker, "retained");
        expect(yield* runtime.threadConfig(home, target)).toMatchObject({
          [`plugins.${browserId}.enabled`]: true,
          [`plugins.${foreignBrowserId}.enabled`]: false,
          "mcp_servers.openai_artifact_template_picker":
            config?.["mcp_servers.openai_artifact_template_picker"],
          "mcp_servers.node_repl": { env: { BROWSER_USE_AVAILABLE_BACKENDS: "chrome" } },
        });
        expect(fs.existsSync(marker)).toBe(true);
        expect(opens).toBe(1);
        expect(requests).toBe(coldRequests);

        expect(yield* runtime.threadConfig(fixture.root, null)).toMatchObject({
          [`plugins.${browserId}.enabled`]: false,
          "mcp_servers.node_repl": { env: { BROWSER_USE_AVAILABLE_BACKENDS: "chrome" } },
        });
        expect(opens).toBe(1);
      }),
  );

  it.effect("keeps js available and logs the cause once when keyed plugin provisioning fails", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(() => makeRuntime());
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => fs.rmSync(fixture.root, { recursive: true, force: true })),
      );
      const home = providerKeyHome(fixture.root, { id: "failing-key", agent: "codex" });
      const cause = new Error("Codex plugin transport closed");
      const client = browserPluginRequestPortFromPromise({
        request: async () => {
          throw cause;
        },
      });
      const runtime = yield* DesktopToolRuntime.pipe(
        Effect.provide(
          desktopToolsLayer({
            browserRuntime: fixture.browserRuntime,
            runtimeStateHome: fixture.runtimeStateHome,
            codexHome: path.join(fixture.root, "main"),
            availableBackends: () => ["iab"],
            computerUse: disabledComputerUse,
            localPlugins: {
              client: { request: () => Effect.die("Unexpected primary app-server request") },
            },
            openPluginHome: () =>
              Effect.succeed({
                client,
                listPlugins: () =>
                  Effect.die("The failed transport must not be used for inventory"),
              }),
            readConfigRequirements: Effect.die("Unexpected config requirements request"),
          }),
        ),
      );
      const warnings: unknown[] = [];
      const start = runtime
        .threadConfig(fixture.root, {
          path: home,
          binaryPath: path.join(fixture.root, "bin", "codex"),
        })
        .pipe(
          Effect.provide(
            Logger.layer([
              Logger.make((entry) => {
                warnings.push(entry.message);
              }),
            ]),
          ),
        );
      const skillPath = path.join(
        fixture.marketplaceRoot,
        "plugins",
        "browser",
        BROWSER_SKILL_PATH,
      );
      for (const config of [yield* start, yield* start]) {
        expect(config).toMatchObject({
          [`plugins.browser@${fixture.marketplaceName}.enabled`]: false,
          [`plugins.chrome@${fixture.marketplaceName}.enabled`]: false,
          [`plugins.computer-use@${fixture.marketplaceName}.enabled`]: false,
          "mcp_servers.node_repl": {
            enabled: true,
            env: { BROWSER_USE_AVAILABLE_BACKENDS: "iab" },
          },
        });
        const repl = config?.["mcp_servers.node_repl"] as { env?: Record<string, string> };
        const overrides = JSON.parse(repl.env?.NODE_REPL_TOOL_OVERRIDES ?? "null");
        expect(overrides.tools.js.description).toContain(`\`${skillPath}\``);
      }
      expect(fs.existsSync(skillPath)).toBe(true);
      expect(warnings).toEqual([
        [
          "Could not provision Codex desktop plugins",
          { cause: expect.objectContaining({ operation: "request.plugin/list", cause }) },
        ],
      ]);
    }),
  );

  it.effect(
    "leaves external and other Profile plugins intact while reconciling its own tools",
    () =>
      Effect.gen(function* () {
        const fixture = yield* Effect.promise(() => makeRuntime());
        let availableBackends: Array<"iab"> = ["iab"];
        let registered = false;
        let installed = false;
        let globallyEnabled = false;
        const externalMarketplaces = ["openai-bundled", "nodex-desktop-other-profile"].map(
          (marketplaceName) => ({
            interface: null,
            name: marketplaceName,
            path: `/external/${marketplaceName}`,
            plugins: ["browser", "chrome", "computer-use"].map((name) =>
              plugin({
                enabled: true,
                installed: true,
                marketplaceName,
                name: name as "browser" | "chrome" | "computer-use",
                version: "external-version",
              }),
            ),
          }),
        );
        const externalBefore = structuredClone(externalMarketplaces);
        const request = vi.fn(async (method: string, params?: unknown) => {
          if (method === "plugin/list") {
            return {
              featuredPluginIds: [],
              marketplaceLoadErrors: [],
              marketplaces: [
                ...externalMarketplaces,
                ...(registered
                  ? [
                      {
                        interface: null,
                        name: fixture.marketplaceName,
                        path: fixture.marketplacePath,
                        plugins: [
                          plugin({
                            enabled: globallyEnabled,
                            installed,
                            marketplaceName: fixture.marketplaceName,
                            version: MATERIALIZED_BROWSER_VERSION,
                          }),
                        ],
                      },
                    ]
                  : []),
              ],
            };
          }
          if (method === "marketplace/add") {
            expect(params).toEqual({ source: fixture.marketplaceRoot });
            registered = true;
            return {
              marketplaceName: fixture.marketplaceName,
              installedRoot: fixture.marketplaceRoot,
              alreadyAdded: false,
            };
          }
          if (method === "plugin/install") {
            expect(params).toEqual({
              marketplacePath: fixture.marketplacePath,
              pluginName: "browser",
            });
            installed = true;
            globallyEnabled = true;
            return { appsNeedingAuth: [], authPolicy: "ON_INSTALL" };
          }
          if (method === "plugin/uninstall") {
            expect(params).toEqual({ pluginId: `browser@${fixture.marketplaceName}` });
            installed = false;
            return {};
          }
          if (method === "config/batchWrite") {
            expect(params).toEqual({
              edits: [
                {
                  keyPath: `plugins.browser@${fixture.marketplaceName}.enabled`,
                  value: false,
                  mergeStrategy: "replace",
                },
              ],
              expectedVersion: null,
              filePath: null,
              reloadUserConfig: true,
            });
            globallyEnabled = false;
            return {
              status: "ok",
              version: "test",
              filePath: "/fixture/config.toml",
              overriddenMetadata: null,
            };
          }
          if (method === "skills/list") return { data: [] };
          throw new Error(`Unexpected request: ${method}`);
        });

        try {
          let runtime: BrowserRuntimeAvailability = {
            status: "unavailable",
            reason: "not-installed",
            message: "Desktop Tools are not installed.",
          };
          const reconciler = yield* makeTestBrowserPluginReconciler({
            availableBackends: () => availableBackends,
            get browserRuntime() {
              return runtime;
            },
            client: { request },
            runtimeStateHome: fixture.runtimeStateHome,
          });
          expect(yield* reconciler.ensureInstalled).toMatchObject({
            status: "unavailable",
            reason: "runtime-unavailable",
          });
          runtime = fixture.browserRuntime;
          expect(yield* reconciler.result).toBeNull();
          expect(yield* reconciler.ensureInstalled).toMatchObject({
            status: "ready",
            enabled: true,
          });
          expect(installed).toBe(true);
          expect(globallyEnabled).toBe(false);
          availableBackends = [];
          expect(yield* reconciler.ensureInstalled).toMatchObject({
            status: "unavailable",
            reason: "backend-unavailable",
          });
          expect(installed).toBe(false);
          expect(externalMarketplaces).toEqual(externalBefore);
          expect(request.mock.calls.some(([method]) => method === "marketplace/remove")).toBe(
            false,
          );
        } finally {
          fs.rmSync(fixture.root, { force: true, recursive: true });
        }
      }),
  );

  it.effect("reuses the exact installed bundled plugin without reinstalling", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(() => makeRuntime());
      const request = vi.fn(async (method: string) => {
        if (method === "plugin/list") {
          return {
            featuredPluginIds: [],
            marketplaceLoadErrors: [],
            marketplaces: [
              {
                interface: null,
                name: fixture.marketplaceName,
                path: fixture.marketplacePath,
                plugins: [
                  plugin({
                    marketplaceName: fixture.marketplaceName,
                    enabled: false,
                    installed: true,
                    version: MATERIALIZED_BROWSER_VERSION,
                  }),
                ],
              },
            ],
          };
        }
        throw new Error(`Unexpected request: ${method}`);
      });

      try {
        const reconciler = yield* makeTestBrowserPluginReconciler({
          browserRuntime: fixture.browserRuntime,
          client: { request },
          runtimeStateHome: fixture.runtimeStateHome,
        });
        expect(yield* reconciler.ensureInstalled).toEqual({
          computerUse: {
            message: "Computer Use runtime capability is unavailable",
            reason: "capability-unavailable",
            status: "unavailable",
          },
          enabled: true,
          installedVersion: MATERIALIZED_BROWSER_VERSION,
          marketplaceRoot: fixture.marketplaceRoot,
          status: "ready",
        });
        yield* reconciler.ensureInstalled;
        expect(request.mock.calls.filter(([method]) => method === "plugin/install")).toHaveLength(
          0,
        );
        expect(request.mock.calls.filter(([method]) => method === "marketplace/add")).toHaveLength(
          0,
        );
      } finally {
        fs.rmSync(fixture.root, { force: true, recursive: true });
      }
    }),
  );

  it.effect("coalesces concurrent reconciliation through one serialized state transition", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(() => makeRuntime());
      const request = vi.fn(async (method: string) => {
        if (method === "plugin/list") {
          return {
            featuredPluginIds: [],
            marketplaceLoadErrors: [],
            marketplaces: [
              {
                interface: null,
                name: fixture.marketplaceName,
                path: fixture.marketplacePath,
                plugins: [
                  plugin({
                    marketplaceName: fixture.marketplaceName,
                    enabled: false,
                    installed: true,
                    version: MATERIALIZED_BROWSER_VERSION,
                  }),
                ],
              },
            ],
          };
        }
        throw new Error(`Unexpected request: ${method}`);
      });

      try {
        const reconciler = yield* makeTestBrowserPluginReconciler({
          browserRuntime: fixture.browserRuntime,
          client: { request },
          runtimeStateHome: fixture.runtimeStateHome,
        });
        const results = yield* Effect.all(
          [reconciler.ensureInstalled, reconciler.ensureInstalled],
          { concurrency: "unbounded" },
        );

        expect(results.map((result) => result.status)).toEqual(["ready", "ready"]);
        expect(request.mock.calls.filter(([method]) => method === "plugin/list")).toHaveLength(1);
      } finally {
        fs.rmSync(fixture.root, { force: true, recursive: true });
      }
    }),
  );

  it.effect.each(["browser", "computer-use"] as const)(
    "refreshes a stale %s skill even when the marketplace reports the new version",
    (staleCache) =>
      Effect.gen(function* () {
        const fixture = yield* Effect.promise(() => makeRuntime());
        let shouldPublishInstalledSkill = false;
        const request = vi.fn(async (method: string) => {
          if (method === "plugin/list") {
            return {
              featuredPluginIds: [],
              marketplaceLoadErrors: [],
              marketplaces: [
                {
                  interface: null,
                  name: fixture.marketplaceName,
                  path: fixture.marketplacePath,
                  plugins: [
                    plugin({
                      marketplaceName: fixture.marketplaceName,
                      enabled: false,
                      installed: true,
                      version: MATERIALIZED_BROWSER_VERSION,
                    }),
                    ...(staleCache === "computer-use"
                      ? [
                          plugin({
                            marketplaceName: fixture.marketplaceName,
                            enabled: false,
                            installed: true,
                            name: "computer-use",
                            version: MATERIALIZED_COMPUTER_USE_VERSION,
                          }),
                        ]
                      : []),
                  ],
                },
              ],
            };
          }
          if (method === "plugin/install") {
            return { appsNeedingAuth: [], authPolicy: "ON_INSTALL" };
          }
          if (method === "config/batchWrite")
            return {
              status: "ok",
              version: "test",
              filePath: "/fixture/config.toml",
              overriddenMetadata: null,
            };
          if (method === "skills/list") return { data: [] };
          throw new Error(`Unexpected request: ${method}`);
        });

        try {
          const reconciler = yield* makeTestBrowserPluginReconciler({
            browserRuntime: fixture.browserRuntime,
            computerUseAvailable: () => staleCache === "computer-use",
            staleCache,
            shouldPublishInstalledSkill: () => shouldPublishInstalledSkill,
            client: { request },
            runtimeStateHome: fixture.runtimeStateHome,
          });
          const first = yield* reconciler.ensureInstalled;
          if (staleCache === "computer-use") {
            expect(first).toMatchObject({ enabled: true, status: "ready" });
            expect(yield* reconciler.result).toEqual(first);
          }
          const staleResult =
            staleCache === "computer-use" && first.status === "ready" ? first.computerUse : first;
          expect(staleResult).toMatchObject({
            reason: "reconciliation-failed",
            status: "unavailable",
          });

          shouldPublishInstalledSkill = true;
          const result = yield* reconciler.ensureInstalled;
          if (result.status !== "ready") throw new Error(result.message);
          const revised = staleCache === "computer-use" ? result.computerUse : result;
          expect(revised).toMatchObject({
            installedVersion: MATERIALIZED_VERSIONS[staleCache],
            status: "ready",
          });
          expect(request.mock.calls.filter(([method]) => method === "plugin/install")).toEqual([
            [
              "plugin/install",
              { marketplacePath: fixture.marketplacePath, pluginName: staleCache },
            ],
            [
              "plugin/install",
              { marketplacePath: fixture.marketplacePath, pluginName: staleCache },
            ],
          ]);
        } finally {
          fs.rmSync(fixture.root, { force: true, recursive: true });
        }
      }),
  );

  it.effect("installs Browser and Computer Use from the materialized marketplace", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(() => makeRuntime());
      const installed = new Set<string>();
      const request = vi.fn(async (method: string, params?: unknown) => {
        if (method === "plugin/list") {
          return {
            featuredPluginIds: [],
            marketplaceLoadErrors: [],
            marketplaces: [
              {
                interface: null,
                name: fixture.marketplaceName,
                path: fixture.marketplacePath,
                plugins: [
                  plugin({
                    marketplaceName: fixture.marketplaceName,
                    enabled: false,
                    installed: installed.has("browser"),
                    version: MATERIALIZED_BROWSER_VERSION,
                  }),
                  plugin({
                    marketplaceName: fixture.marketplaceName,
                    enabled: false,
                    installed: installed.has("computer-use"),
                    name: "computer-use",
                    version: MATERIALIZED_COMPUTER_USE_VERSION,
                  }),
                ],
              },
            ],
          };
        }
        if (method === "plugin/install") {
          const pluginName = (params as { pluginName: string }).pluginName;
          installed.add(pluginName);
          return { appsNeedingAuth: [], authPolicy: "ON_INSTALL" };
        }
        if (method === "config/batchWrite")
          return {
            status: "ok",
            version: "test",
            filePath: "/fixture/config.toml",
            overriddenMetadata: null,
          };
        if (method === "skills/list") return { data: [] };
        throw new Error(`Unexpected request: ${method}`);
      });

      try {
        const reconciler = yield* makeTestBrowserPluginReconciler({
          browserRuntime: fixture.browserRuntime,
          client: { request },
          computerUseAvailable: () => true,
          runtimeStateHome: fixture.runtimeStateHome,
        });

        expect(yield* reconciler.ensureInstalled).toMatchObject({
          computerUse: {
            enabled: true,
            installedVersion: MATERIALIZED_COMPUTER_USE_VERSION,
            pluginRoot: path.join(fixture.marketplaceRoot, "plugins", "computer-use"),
            status: "ready",
          },
          enabled: true,
          status: "ready",
        });
        expect(
          request.mock.calls
            .filter(([method]) => method === "plugin/install")
            .map(([, params]) => (params as { pluginName: string }).pluginName),
        ).toEqual(["browser", "computer-use"]);
      } finally {
        fs.rmSync(fixture.root, { force: true, recursive: true });
      }
    }),
  );

  it.effect("gives host agents the revised Computer Use skill directly", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(() => makeRuntime());
      try {
        const result = yield* materializeDesktopToolPlugins({
          availableBackends: () => [],
          browserRuntime: fixture.browserRuntime,
          computerUseAvailable: true,
          runtimeStateHome: path.join(fixture.runtimeStateHome, "host-desktop-tools"),
        });

        if (result.status !== "ready" || result.computerUse.status !== "ready") {
          throw new Error("Expected the host Computer Use plugin");
        }
        expect(result.computerUse.installedVersion).toBe(MATERIALIZED_COMPUTER_USE_VERSION);
        expect(
          fs.readFileSync(
            path.join(result.computerUse.pluginRoot, "skills", "computer-use", "SKILL.md"),
            "utf8",
          ),
        ).toContain("## Web pages and safe actions in Nodex");
      } finally {
        fs.rmSync(fixture.root, { force: true, recursive: true });
      }
    }),
  );

  it.effect("replaces only the current Profile marketplace source before verification", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(() => makeRuntime());
      let source = "/tmp/obsolete-openai-bundled";
      const request = vi.fn(async (method: string, params?: unknown) => {
        if (method === "plugin/list") {
          return {
            featuredPluginIds: [],
            marketplaceLoadErrors: [],
            marketplaces: [
              {
                interface: null,
                name: fixture.marketplaceName,
                path: source,
                plugins: [
                  plugin({
                    marketplaceName: fixture.marketplaceName,
                    enabled: false,
                    installed: true,
                    version: MATERIALIZED_BROWSER_VERSION,
                  }),
                ],
              },
            ],
          };
        }
        if (method === "marketplace/remove") {
          expect(params).toEqual({ marketplaceName: fixture.marketplaceName });
          source = "";
          return {
            marketplaceName: fixture.marketplaceName,
            installedRoot: "/tmp/obsolete-openai-bundled",
          };
        }
        if (method === "marketplace/add") {
          source = fixture.marketplacePath;
          return {
            marketplaceName: fixture.marketplaceName,
            installedRoot: source,
            alreadyAdded: false,
          };
        }
        throw new Error(`Unexpected request: ${method}`);
      });

      try {
        const reconciler = yield* makeTestBrowserPluginReconciler({
          browserRuntime: fixture.browserRuntime,
          client: { request },
          runtimeStateHome: fixture.runtimeStateHome,
        });
        expect(yield* reconciler.ensureInstalled).toMatchObject({
          status: "ready",
        });
        expect(request.mock.calls.map(([method]) => method)).toEqual([
          "plugin/list",
          "marketplace/remove",
          "marketplace/add",
          "plugin/list",
        ]);
      } finally {
        fs.rmSync(fixture.root, { force: true, recursive: true });
      }
    }),
  );

  it.effect("fails closed when installation cannot be verified", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(() => makeRuntime());
      let shouldFail = true;
      try {
        const reconciler = yield* makeTestBrowserPluginReconciler({
          browserRuntime: fixture.browserRuntime,
          client: {
            request: async (method) => {
              if (shouldFail) throw new Error("unsupported");
              if (method === "plugin/list") {
                return {
                  featuredPluginIds: [],
                  marketplaceLoadErrors: [],
                  marketplaces: [
                    {
                      interface: null,
                      name: fixture.marketplaceName,
                      path: fixture.marketplacePath,
                      plugins: [
                        plugin({
                          marketplaceName: fixture.marketplaceName,
                          enabled: false,
                          installed: true,
                          version: MATERIALIZED_BROWSER_VERSION,
                        }),
                      ],
                    },
                  ],
                };
              }
              throw new Error(`Unexpected request: ${method}`);
            },
          },
          runtimeStateHome: fixture.runtimeStateHome,
        });
        expect(yield* reconciler.ensureInstalled).toMatchObject({
          cause: {
            operation: "request.plugin/list",
            cause: { message: "unsupported" },
          },
          message: "Desktop tool plugin reconciliation failed: unsupported",
          reason: "reconciliation-failed",
          status: "unavailable",
        });
        shouldFail = false;
        expect(yield* reconciler.ensureInstalled).toMatchObject({
          status: "ready",
        });
      } finally {
        fs.rmSync(fixture.root, { force: true, recursive: true });
      }
    }),
  );

  it.effect("removes an installed Browser plugin when no host backend is available", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(() => makeRuntime());
      let availableBackends: Array<"iab"> = [];
      let installed = true;
      const request = vi.fn(async (method: string, params?: unknown) => {
        if (method === "plugin/list") {
          return {
            featuredPluginIds: [],
            marketplaceLoadErrors: [],
            marketplaces: [
              {
                interface: null,
                name: fixture.marketplaceName,
                path: fixture.marketplacePath,
                plugins: [
                  plugin({
                    marketplaceName: fixture.marketplaceName,
                    enabled: false,
                    installed,
                    version: MATERIALIZED_BROWSER_VERSION,
                  }),
                ],
              },
            ],
          };
        }
        if (method === "plugin/uninstall") {
          expect(params).toEqual({ pluginId: `browser@${fixture.marketplaceName}` });
          installed = false;
          return {};
        }
        if (method === "plugin/install") {
          installed = true;
          return { appsNeedingAuth: [], authPolicy: "ON_INSTALL" };
        }
        if (method === "config/batchWrite")
          return {
            status: "ok",
            version: "test",
            filePath: "/fixture/config.toml",
            overriddenMetadata: null,
          };
        if (method === "skills/list") return { data: [] };
        throw new Error(`Unexpected request: ${method}`);
      });

      try {
        const reconciler = yield* makeTestBrowserPluginReconciler({
          availableBackends: () => availableBackends,
          browserRuntime: fixture.browserRuntime,
          client: { request },
          runtimeStateHome: fixture.runtimeStateHome,
        });

        expect(yield* reconciler.ensureInstalled).toEqual({
          message: "Desktop tool host backends are unavailable",
          reason: "backend-unavailable",
          status: "unavailable",
        });
        expect(request.mock.calls.map(([method]) => method)).toEqual([
          "plugin/list",
          "plugin/uninstall",
          "skills/list",
          "plugin/list",
        ]);

        availableBackends = ["iab"];
        expect(yield* reconciler.ensureInstalled).toEqual({
          computerUse: {
            message: "Computer Use runtime capability is unavailable",
            reason: "capability-unavailable",
            status: "unavailable",
          },
          enabled: true,
          installedVersion: MATERIALIZED_BROWSER_VERSION,
          marketplaceRoot: fixture.marketplaceRoot,
          status: "ready",
        });
        expect(request.mock.calls.filter(([method]) => method === "plugin/uninstall")).toHaveLength(
          1,
        );
        expect(request.mock.calls.filter(([method]) => method === "plugin/install")).toHaveLength(
          1,
        );
      } finally {
        fs.rmSync(fixture.root, { force: true, recursive: true });
      }
    }),
  );

  it.effect("retires an installed Chrome copy even after it leaves the marketplace", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(() => makeRuntime());
      const retiredCache = path.join(
        fixture.runtimeStateHome,
        "fixture-codex",
        "plugins",
        "cache",
        fixture.marketplaceName,
        "chrome",
      );
      fs.mkdirSync(retiredCache, { recursive: true });
      const request = vi.fn(async (method: string, params?: unknown) => {
        if (method === "plugin/uninstall") {
          expect(params).toEqual({ pluginId: `chrome@${fixture.marketplaceName}` });
          fs.rmSync(retiredCache, { recursive: true });
          return {};
        }
        if (method === "plugin/list")
          return {
            marketplaces: [
              {
                name: fixture.marketplaceName,
                path: fixture.marketplacePath,
                plugins: [
                  plugin({
                    marketplaceName: fixture.marketplaceName,
                    enabled: false,
                    installed: true,
                    version: MATERIALIZED_BROWSER_VERSION,
                  }),
                ],
              },
            ],
          };
        throw new Error(`Unexpected request: ${method}`);
      });
      try {
        const reconciler = yield* makeTestBrowserPluginReconciler({
          availableBackends: () => ["chrome"],
          browserRuntime: fixture.browserRuntime,
          client: { request },
          runtimeStateHome: fixture.runtimeStateHome,
        });
        expect(yield* reconciler.ensureInstalled).toMatchObject({ status: "ready", enabled: true });
        expect(fs.existsSync(retiredCache)).toBe(false);
        expect(fs.existsSync(path.join(fixture.marketplaceRoot, "plugins", "chrome"))).toBe(false);
      } finally {
        fs.rmSync(fixture.root, { force: true, recursive: true });
      }
    }),
  );
});
