import { hostCapabilities, type HostCapabilities } from "../../shared/host-capabilities";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

export const MainConfigValue = Schema.Struct({
  assistantStreamingDebug: Schema.Boolean,
  appVersion: Schema.String,
  appBuildVersion: Schema.optionalKey(Schema.String),
  arch: Schema.String,
  argv: Schema.Array(Schema.String),
  composerAppshotHelperPath: Schema.NullOr(Schema.String),
  chromeHostRegistration: Schema.optionalKey(
    Schema.Union([
      Schema.Struct({ kind: Schema.Literal("disabled") }),
      Schema.Struct({
        kind: Schema.Literals(["production", "development", "disposable"]),
        homeDirectory: Schema.String,
      }),
    ]),
  ),
  documentsPath: Schema.String,
  environment: Schema.Record(Schema.String, Schema.String),
  environmentPath: Schema.NullOr(Schema.String),
  homeDirectory: Schema.String,
  projectsDirectory: Schema.NullOr(Schema.String),
  isolatedRunId: Schema.NullOr(Schema.String),
  isDefaultApp: Schema.Boolean,
  isPackaged: Schema.Boolean,
  /**
   * A process without windows: a team Space's Host, or a personal Profile's background Host.
   * Only a team Host keeps App Components and its service environment apart from the Profile.
   */
  headless: Schema.optionalKey(Schema.Literals(["space", "personal"])),
  /** The compiled Nodex Markdown module this process's bundle ships. */
  markdownModulePath: Schema.String,
  nodexHome: Schema.String,
  platform: Schema.String,
  profileSettingsPath: Schema.String,
  projectRootPath: Schema.String,
  rendererUrl: Schema.NullOr(Schema.String),
  resourcesPath: Schema.String,
  runtimeBinaryPath: Schema.String,
});

export type MainConfigValue = typeof MainConfigValue.Type;

export class MainConfig extends Context.Service<
  MainConfig,
  MainConfigValue & { readonly capabilities: HostCapabilities }
>()("nodex/main/app/MainConfig") {}

export class MainConfigError extends Schema.TaggedError<MainConfigError>()("MainConfigError", {
  cause: Schema.Defect(),
}) {}

const decode = Schema.decodeUnknownEffect(MainConfigValue);

export const layer = (input: unknown): Layer.Layer<MainConfig, MainConfigError> =>
  Layer.effect(
    MainConfig,
    decode(input).pipe(
      Effect.map((config) => ({
        ...config,
        capabilities: hostCapabilities(config.platform, config.arch),
      })),
      Effect.mapError((cause) => new MainConfigError({ cause })),
    ),
  );

export const testLayer = (overrides: Partial<MainConfigValue> = {}): Layer.Layer<MainConfig> =>
  Layer.succeed(
    MainConfig,
    MainConfig.of({
      capabilities: hostCapabilities(overrides.platform ?? "darwin", overrides.arch ?? "arm64"),
      assistantStreamingDebug: false,
      appVersion: "0.0.0-test",
      arch: "arm64",
      argv: [],
      composerAppshotHelperPath: null,
      documentsPath: "/tmp/Documents",
      environment: {},
      environmentPath: null,
      homeDirectory: "/tmp",
      projectsDirectory: null,
      isolatedRunId: null,
      isDefaultApp: false,
      isPackaged: false,
      markdownModulePath: "/tmp/nodex-project/nodex_markdown_bg.wasm",
      nodexHome: "/tmp/nodex-test",
      platform: "darwin",
      profileSettingsPath: "/tmp/nodex-test/config.toml",
      projectRootPath: "/tmp/nodex-project",
      rendererUrl: null,
      resourcesPath: "/tmp/nodex-resources",
      runtimeBinaryPath: "/tmp/nodex-runtime",
      ...overrides,
    }),
  );
