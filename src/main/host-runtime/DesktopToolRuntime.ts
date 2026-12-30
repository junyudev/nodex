import { isWslWorkspacePath } from "../../shared/codex-workspace-paths";
import path from "node:path";
import type { HostDesktopTools } from "@nodex/agent-runtime/contracts";
import type {
  ClientRequestParamsByMethod,
  ClientRequestResponsesByMethod,
} from "@nodex/effect-codex-app-server/rpc";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type * as Scope from "effect/Scope";
import type { ThreadStartParams } from "@nodex/codex-app-server-protocol/v2/ThreadStartParams";
import type { ConfigRequirementsReadResponse } from "@nodex/codex-app-server-protocol/v2/ConfigRequirementsReadResponse";
import type { SkillsListResponse } from "@nodex/codex-app-server-protocol/v2/SkillsListResponse";
import type { PluginInstalledResponse } from "@nodex/codex-app-server-protocol/v2/PluginInstalledResponse";
import type { BrowserRuntimeBackend } from "../../shared/browser-runtime-metadata";
import {
  BrowserPluginReconcileError,
  makeBrowserPluginReconciler,
  materializeDesktopToolPlugins,
  type BrowserPluginReconciler,
  type BrowserPluginReconcileResult,
  type BrowserPluginRequestPort,
} from "../codex/browser-plugin-reconciler";
import type { BrowserRuntimeAvailability } from "../codex/browser-runtime-bundle";
import { DISABLED_DESKTOP_TOOL_REPL_CONFIG } from "../codex/codex-thread-config";
import { reapCodexReplScratch } from "../codex/desktop-tool-environment";
import type { NodeExecutionRuntime } from "../platform/node/NodeExecutionRuntime";
import {
  BrowserUseThreadConfigBuilder,
  type WindowsDesktopToolServerOptions,
  buildDesktopToolPluginOverrides,
} from "../codex/browser-use-thread-config";
import {
  isForeignDesktopToolPlugin,
  isRetiredDesktopToolPlugin,
} from "../codex/bundled-desktop-tool-marketplace";
import {
  buildArtifactTemplatePickerConfig,
  flattenArtifactTemplateSkills,
  resolveArtifactTemplatePickerRuntime,
  type ArtifactTemplatePickerRuntime,
} from "../codex/artifact-template-picker";
import { CodexGateway } from "../codex-runtime/CodexGateway";
import { BrowserUseRuntime } from "./BrowserUseRuntime";
import { ComputerUseRuntime, type ComputerUseRuntimeResult } from "./ComputerUseRuntime";

export class DesktopToolRuntimeError extends Schema.TaggedError<DesktopToolRuntimeError>()(
  "DesktopToolRuntimeError",
  { operation: Schema.String, cause: Schema.Defect() },
) {}

export interface DesktopToolRuntimeSnapshot {
  readonly browserPluginReady: boolean;
  readonly computerUsePluginReady: boolean;
  readonly computerUse: ComputerUseRuntimeResult | null;
  readonly plugins: BrowserPluginReconcileResult | null;
}

/** The isolated home and executable of a Profile-managed Codex provider. */
export interface DesktopToolCodexHome {
  readonly path: string;
  readonly binaryPath: string;
}

type ThreadConfig = NonNullable<ThreadStartParams["config"]>;
type PluginInventory = {
  readonly disabledPluginIds: readonly string[];
  readonly artifactTemplates: ThreadConfig | null;
};

type PluginHome = {
  readonly client: BrowserPluginRequestPort;
  readonly listPlugins?: (
    cwd?: string | null,
  ) => Effect.Effect<PluginInstalledResponse, DesktopToolRuntimeError>;
  readonly listSkills?: (
    cwd?: string | null,
  ) => Effect.Effect<SkillsListResponse, DesktopToolRuntimeError>;
};
type PluginHomeMethod = Parameters<BrowserPluginRequestPort["request"]>[0] | "plugin/installed";
type PluginHomeRequest = <M extends PluginHomeMethod>(
  method: M,
  params: ClientRequestParamsByMethod[M],
) => Effect.Effect<ClientRequestResponsesByMethod[M], unknown>;

export class DesktopToolRuntime extends Context.Service<
  DesktopToolRuntime,
  {
    readonly browserRuntime: BrowserRuntimeAvailability;
    readonly codexCompatible: () => boolean;
    readonly ensureComputerUse: Effect.Effect<ComputerUseRuntimeResult, DesktopToolRuntimeError>;
    readonly ensureReady: Effect.Effect<DesktopToolRuntimeSnapshot, DesktopToolRuntimeError>;
    readonly readConfigRequirements: Effect.Effect<
      ConfigRequirementsReadResponse,
      DesktopToolRuntimeError
    >;
    readonly desktopTools: Effect.Effect<HostDesktopTools | null, DesktopToolRuntimeError>;
    /**
     * A null home uses Profile tools with a user-owned Codex configuration. The tools can record
     * and return audio for `audioModels`, the home's models that hear it.
     */
    readonly threadConfig: (
      cwd?: string | null,
      home?: DesktopToolCodexHome | null,
      audioModels?: readonly string[],
    ) => Effect.Effect<ThreadConfig | null, DesktopToolRuntimeError>;
  }
>()("nodex/main/host-runtime/DesktopToolRuntime") {}

interface DesktopToolRuntimeOptions {
  readonly windows?: WindowsDesktopToolServerOptions & { readonly ready: Effect.Effect<void> };
  readonly platform?: string;
  readonly browserRuntime: BrowserRuntimeAvailability;
  readonly codexDesktopToolsCompatible?: () => boolean;
  readonly nodeRuntime: NodeExecutionRuntime;
  readonly codexHome: string;
  readonly isPackaged: boolean;
  readonly projectRootPath: string;
  readonly resourcesPath: string;
  readonly runtimeStateHome: string;
  readonly openCodexHome: (
    home: DesktopToolCodexHome,
  ) => Effect.Effect<{ readonly request: PluginHomeRequest }, unknown, Scope.Scope>;
}

interface DesktopToolRuntimeLayerOptions {
  readonly windows?: DesktopToolRuntimeOptions["windows"];
  readonly platform?: string;
  readonly availableBackends: () => readonly BrowserRuntimeBackend[];
  readonly browsersReady?: Effect.Effect<void>;
  readonly preferredExtensionInstanceId?: Effect.Effect<string | undefined>;
  readonly codexDesktopToolsCompatible?: () => boolean;
  readonly hostPlugins?: (
    computerUseAvailable: boolean,
  ) => Effect.Effect<BrowserPluginReconcileResult, DesktopToolRuntimeError>;
  readonly browserRuntime: BrowserRuntimeAvailability;
  readonly codexHome: string;
  readonly artifactTemplatePickerEnabled?: Effect.Effect<boolean, DesktopToolRuntimeError>;
  readonly artifactTemplatePickerRuntime?: ArtifactTemplatePickerRuntime | null;
  readonly computerUse: ComputerUseRuntime["Service"];
  readonly localPlugins: PluginHome;
  readonly openPluginHome?: (
    target: DesktopToolCodexHome,
  ) => Effect.Effect<PluginHome, DesktopToolRuntimeError, Scope.Scope>;
  readonly readConfigRequirements: Effect.Effect<
    ConfigRequirementsReadResponse,
    DesktopToolRuntimeError
  >;
  readonly runtimeStateHome: string;
}

function pluginReconciliationFailure(result: BrowserPluginReconcileResult) {
  const status = result.status === "ready" ? result.computerUse : result;
  return status.status === "unavailable" && status.reason === "reconciliation-failed"
    ? status
    : null;
}

const make = (options: DesktopToolRuntimeLayerOptions) =>
  Effect.gen(function* () {
    if (options.platform === "darwin") {
      yield* Effect.tryPromise(() => reapCodexReplScratch(options.runtimeStateHome)).pipe(
        Effect.catch((cause) => Effect.logWarning("Could not reap Desktop Tool scratch", cause)),
      );
    }
    const isolatedPluginHomes = new Map<string, BrowserPluginReconciler<PluginInventory>>();
    const reportedPluginFailures = new Set<string>();
    // A Profile's Codex homes share the same marketplace source, as well as one
    // reconciliation result per destination. Serialize source updates across homes.
    const reconciliation = yield* Semaphore.make(1);
    const hostMaterialization = yield* Semaphore.make(1);
    const snapshot = (pluginResult: BrowserPluginReconcileResult | null) => {
      const computerUse = options.computerUse.current();
      return {
        browserPluginReady: pluginResult?.status === "ready" && pluginResult.enabled,
        computerUsePluginReady:
          pluginResult?.status === "ready" &&
          pluginResult.computerUse.status === "ready" &&
          computerUse?.status === "available",
        computerUse,
        plugins: pluginResult,
      } satisfies DesktopToolRuntimeSnapshot;
    };
    const makeReconciler = <Inventory = null>(codexHome: string) =>
      makeBrowserPluginReconciler<Inventory>({
        availableBackends: options.availableBackends,
        codexHome: path.resolve(codexHome),
        get browserRuntime() {
          return options.browserRuntime;
        },
        computerUseAvailable: () => options.computerUse.current()?.status === "available",
        runtimeStateHome: options.runtimeStateHome,
      });
    const localReconciler = yield* makeReconciler(options.codexHome);
    const ensureLocalPlugins = localReconciler
      .ensureInstalled(
        Effect.succeed({
          client: options.localPlugins.client,
          readInventory: Effect.succeed(null),
        }),
      )
      .pipe(
        reconciliation.withPermits(1),
        Effect.map(({ plugins }) => plugins),
      );
    const materializePlugins = (runtimeStateHome: string, computerUseAvailable: boolean) =>
      materializeDesktopToolPlugins({
        runtimeStateHome,
        browserRuntime: options.browserRuntime,
        availableBackends: options.availableBackends,
        computerUseAvailable,
      }).pipe(
        Effect.mapError(
          (cause) => new DesktopToolRuntimeError({ operation: "prepare-desktop-plugins", cause }),
        ),
      );
    const ensureComputerUse = options.computerUse.ensureReady.pipe(
      Effect.mapError(
        (cause) => new DesktopToolRuntimeError({ operation: "computer-use-ready", cause }),
      ),
    );
    // A chat's JavaScript session starts over when what it can control changes, so the first Turn
    // after the app opens waits until that is known.
    const ensureNativeTools = Effect.all(
      [
        (options.windows?.ready ?? Effect.void).pipe(Effect.andThen(ensureComputerUse)),
        options.browsersReady ?? Effect.void,
      ],
      { concurrency: "unbounded" },
    ).pipe(Effect.map(([computerUse]) => computerUse));
    const ensureReady = ensureNativeTools.pipe(
      Effect.flatMap(() =>
        options.codexDesktopToolsCompatible?.() === false
          ? Effect.succeed(null)
          : ensureLocalPlugins,
      ),
      Effect.map(snapshot),
    );
    const artifactTemplatePickerConfig = (home?: PluginHome, cwd?: string | null) =>
      Effect.gen(function* () {
        if (!(yield* options.artifactTemplatePickerEnabled ?? Effect.succeed(false))) return null;
        const runtime = options.artifactTemplatePickerRuntime ?? null;
        if (!runtime) return null;
        const base = buildArtifactTemplatePickerConfig({ runtime });
        if (!base) return null;
        if (!home?.listSkills) return base;
        const skills = yield* home.listSkills(cwd).pipe(Effect.option);
        if (skills._tag === "None") return base;
        return (
          buildArtifactTemplatePickerConfig({
            runtime,
            skills: flattenArtifactTemplateSkills(skills.value),
          }) ?? base
        );
      });
    const disabledPluginIds = (home: PluginHome, cwd?: string | null) => {
      if (!home.listPlugins) return Effect.succeed<readonly string[]>([]);
      return home.listPlugins(cwd).pipe(
        Effect.map((inventory) =>
          inventory.marketplaces
            .flatMap((marketplace) => marketplace.plugins)
            .filter(
              ({ id }) =>
                isRetiredDesktopToolPlugin(id) ||
                isForeignDesktopToolPlugin(id, options.runtimeStateHome),
            )
            .map(({ id }) => id),
        ),
      );
    };
    const openIsolatedHome = (target: DesktopToolCodexHome) =>
      Effect.suspend(
        () =>
          options.openPluginHome?.(target) ??
          Effect.fail(
            new DesktopToolRuntimeError({
              operation: "desktop-plugins.open-home",
              cause: new Error("The Codex home is unavailable"),
            }),
          ),
      ).pipe(
        Effect.map((home) => ({
          client: home.client,
          readInventory: Effect.all({
            disabledPluginIds: disabledPluginIds(home),
            artifactTemplates: artifactTemplatePickerConfig(home, target.path),
          }),
        })),
      );
    const ensureIsolatedPlugins = (home: DesktopToolCodexHome) =>
      reconciliation.withPermits(1)(
        Effect.gen(function* () {
          const resolved = path.resolve(home.path);
          let reconciler = isolatedPluginHomes.get(resolved);
          if (!reconciler) {
            reconciler = yield* makeReconciler<PluginInventory>(resolved);
            isolatedPluginHomes.set(resolved, reconciler);
          }
          return yield* reconciler.ensureInstalled(openIsolatedHome(home));
        }),
      );
    const localThreadPlugins = Effect.fnUntraced(function* (cwd?: string | null) {
      const plugins = yield* ensureLocalPlugins;
      const inventory = pluginReconciliationFailure(plugins)
        ? null
        : {
            disabledPluginIds: yield* disabledPluginIds(options.localPlugins, cwd),
            artifactTemplates: yield* artifactTemplatePickerConfig(options.localPlugins, cwd),
          };
      return { plugins, inventory };
    });
    const prepareThreadPlugins = Effect.fnUntraced(function* (
      cwd: string | null | undefined,
      home: DesktopToolCodexHome | null | undefined,
      computerUse: ComputerUseRuntimeResult,
    ) {
      const fallback = materializePlugins(
        options.runtimeStateHome,
        computerUse.status === "available",
      ).pipe(reconciliation.withPermits(1), Effect.ignore);
      if (home === null) {
        yield* fallback;
        return {
          enablePlugins: false,
          plugins: null,
          inventory: {
            disabledPluginIds: [],
            artifactTemplates: yield* artifactTemplatePickerConfig(options.localPlugins, cwd),
          },
        };
      }

      const prepared = yield* Effect.result(
        home ? ensureIsolatedPlugins(home) : localThreadPlugins(cwd),
      );
      const state = Result.isSuccess(prepared) ? prepared.success : null;
      const failure = state && pluginReconciliationFailure(state.plugins);
      const homePath = path.resolve(home?.path ?? options.codexHome);
      if (state?.inventory && !failure) {
        reportedPluginFailures.delete(homePath);
        return { ...state, inventory: state.inventory, enablePlugins: true };
      }

      const cause = Result.isFailure(prepared)
        ? prepared.failure
        : (failure?.cause ?? new Error(failure?.message ?? "Desktop plugin inventory is missing"));
      if (!reportedPluginFailures.has(homePath)) {
        reportedPluginFailures.add(homePath);
        yield* Effect.logWarning("Could not provision Codex desktop plugins", { cause });
      }
      yield* fallback;
      return {
        enablePlugins: false,
        plugins: null,
        inventory: state?.inventory ?? {
          disabledPluginIds: [],
          artifactTemplates: yield* artifactTemplatePickerConfig(),
        },
      };
    });
    // A Thread asking for desktop tools is itself the readiness boundary.
    const threadConfig = Effect.fnUntraced(function* (
      cwd?: string | null,
      home?: DesktopToolCodexHome | null,
      audioModels: readonly string[] = [],
    ) {
      if (isWslWorkspacePath(cwd) || (!home && options.codexDesktopToolsCompatible?.() === false))
        return DISABLED_DESKTOP_TOOL_REPL_CONFIG;

      const computerUse = yield* ensureNativeTools;
      const { enablePlugins, inventory, plugins } = yield* prepareThreadPlugins(
        cwd,
        home,
        computerUse,
      );
      const current = snapshot(plugins);
      const { disabledPluginIds: disabledDesktopPluginIds, artifactTemplates } = inventory;
      const preferredExtensionInstanceId = yield* (
        options.preferredExtensionInstanceId ?? Effect.succeed(undefined)
      );
      const desktop = yield* Effect.try({
        try: () => {
          const result = new BrowserUseThreadConfigBuilder({
            availableBackends: () =>
              !enablePlugins || current.browserPluginReady ? options.availableBackends() : [],
            browserRuntime: options.browserRuntime,
            preferredExtensionInstanceId,
            windows: options.windows,
            codexHome: options.codexHome,
            disabledDesktopPluginIds,
            audioModels,
            computerUsePluginReady: () => !enablePlugins || current.computerUsePluginReady,
            computerUseRuntime: () => current.computerUse,
            runtimeStateHome: options.runtimeStateHome,
          }).buildResult({ enablePlugins });
          if (result.status === "available") return result.config;
          const overrides = buildDesktopToolPluginOverrides(disabledDesktopPluginIds);
          if (options.platform === "win32")
            return { ...overrides, ...DISABLED_DESKTOP_TOOL_REPL_CONFIG };
          return disabledDesktopPluginIds.length > 0 ? overrides : null;
        },
        catch: (cause) => new DesktopToolRuntimeError({ operation: "thread-config", cause }),
      });
      if (!desktop) return artifactTemplates;
      if (!artifactTemplates) return desktop;
      return { ...desktop, ...artifactTemplates };
    });
    return DesktopToolRuntime.of({
      get browserRuntime() {
        return options.browserRuntime;
      },
      codexCompatible: options.codexDesktopToolsCompatible ?? (() => true),
      ensureComputerUse,
      ensureReady,
      readConfigRequirements: ensureReady.pipe(
        Effect.andThen(options.readConfigRequirements),
        Effect.mapError(
          (cause) => new DesktopToolRuntimeError({ operation: "config-requirements", cause }),
        ),
      ),
      desktopTools: ensureNativeTools.pipe(
        Effect.andThen(
          Effect.gen(function* () {
            const computerUse = options.computerUse.current();
            const hostPlugins = options.hostPlugins
              ? yield* options
                  .hostPlugins(computerUse?.status === "available")
                  .pipe(hostMaterialization.withPermits(1))
              : yield* materializePlugins(
                  path.join(options.runtimeStateHome, "host-desktop-tools"),
                  computerUse?.status === "available",
                ).pipe(hostMaterialization.withPermits(1));
            const preferredExtensionInstanceId = yield* (
              options.preferredExtensionInstanceId ?? Effect.succeed(undefined)
            );
            return yield* Effect.try({
              try: () =>
                new BrowserUseThreadConfigBuilder({
                  availableBackends: options.availableBackends,
                  preferredExtensionInstanceId,
                  browserRuntime: options.browserRuntime,
                  windows: options.windows,
                  codexHome: options.codexHome,
                  computerUsePluginReady: () =>
                    hostPlugins.status === "ready" && hostPlugins.computerUse.status === "ready",
                  computerUseRuntime: () => computerUse,
                  runtimeStateHome: options.runtimeStateHome,
                }).buildDesktopTools(hostPlugins),
              catch: (cause) => new DesktopToolRuntimeError({ operation: "desktop-tools", cause }),
            });
          }),
        ),
      ),
      threadConfig,
    });
  });

const fromPorts = (options: DesktopToolRuntimeLayerOptions): Layer.Layer<DesktopToolRuntime> =>
  Layer.effect(DesktopToolRuntime, make(options));

function pluginHome(request: PluginHomeRequest): PluginHome {
  return {
    client: {
      request: (method, params) =>
        request(method, params).pipe(
          Effect.mapError(
            (cause) => new BrowserPluginReconcileError({ operation: `request.${method}`, cause }),
          ),
        ),
    },
    listPlugins: (cwd) =>
      request("plugin/installed", {
        cwds: cwd == null ? null : [cwd],
        installSuggestionPluginNames: [],
      }).pipe(
        Effect.map((response) => response as unknown as PluginInstalledResponse),
        Effect.mapError(
          (cause) => new DesktopToolRuntimeError({ operation: "desktop-plugins.list", cause }),
        ),
      ),
    listSkills: (cwd) =>
      request("skills/list", cwd == null ? {} : { cwds: [cwd] }).pipe(
        Effect.map((response) => response as unknown as SkillsListResponse),
        Effect.mapError(
          (cause) =>
            new DesktopToolRuntimeError({ operation: "artifact-template-picker.skills", cause }),
        ),
      ),
  };
}

export const live = (
  options: DesktopToolRuntimeOptions,
): Layer.Layer<DesktopToolRuntime, never, BrowserUseRuntime | CodexGateway | ComputerUseRuntime> =>
  Layer.effect(
    DesktopToolRuntime,
    Effect.gen(function* () {
      const computerUse = yield* ComputerUseRuntime;
      const browserUse = yield* BrowserUseRuntime;
      const gateway = yield* CodexGateway;
      const artifactTemplatePickerRuntime = resolveArtifactTemplatePickerRuntime({
        nodePath:
          options.nodeRuntime.status === "available" ? options.nodeRuntime.executable : null,
        isPackaged: options.isPackaged,
        projectRootPath: options.projectRootPath,
        resourcesPath: options.resourcesPath,
      });
      return yield* make({
        availableBackends: browserUse.availableBackends,
        browsersReady: browserUse.ready,
        preferredExtensionInstanceId: browserUse.preferredExtensionInstanceId,
        get browserRuntime() {
          return options.browserRuntime;
        },
        codexDesktopToolsCompatible: options.codexDesktopToolsCompatible,
        windows: options.windows,
        platform: options.platform,
        codexHome: options.codexHome,
        artifactTemplatePickerEnabled: Effect.succeed(true),
        artifactTemplatePickerRuntime,
        computerUse,
        localPlugins: pluginHome(gateway.requestLocal),
        openPluginHome: (home) =>
          options.openCodexHome(home).pipe(
            Effect.map(({ request }) =>
              pluginHome((method, params) =>
                request(method, params).pipe(Effect.timeout("15 seconds")),
              ),
            ),
            Effect.mapError(
              (cause) =>
                new DesktopToolRuntimeError({ operation: "desktop-plugins.open-home", cause }),
            ),
          ),
        readConfigRequirements: gateway.requestLocal("configRequirements/read", undefined).pipe(
          Effect.map((response) => response as unknown as ConfigRequirementsReadResponse),
          Effect.mapError(
            (cause) =>
              new DesktopToolRuntimeError({ operation: "config-requirements.request", cause }),
          ),
        ),
        runtimeStateHome: options.runtimeStateHome,
      });
    }),
  );

export const testLayer = fromPorts;
