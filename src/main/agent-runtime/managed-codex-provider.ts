import { isAbsolute } from "node:path";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { CodexSettings, type AgentRuntimeConfiguration } from "@nodex/agent-runtime/contracts";
import { codexAgent } from "../../shared/agents/codex";
import { shellQuote } from "../platform/node/NodexCliShell";
import { declaredProviderEnvironment } from "./provider-environment";

export type ManagedCodexComponent = {
  readonly codexBinary?: string;
  readonly codexUnavailable?: AgentRuntimeConfiguration["providers"][string]["componentUnavailable"];
  /** The search path the managed Codex needs when execution's own lacks its package tools. */
  readonly codexSearchPath?: string;
};

const readCodexHomeSettings = Schema.decodeUnknownOption(
  Schema.Struct({
    isolated: CodexSettings.fields.isolated,
    homePath: CodexSettings.fields.homePath,
    binaryPath: CodexSettings.fields.binaryPath,
  }),
);

export function managedCodexHome(
  provider: AgentRuntimeConfiguration["providers"][string] | undefined,
) {
  if (provider?.driver !== codexAgent.driver || provider.enabled === false) return null;
  const settings = readCodexHomeSettings(provider.config);
  if (Option.isNone(settings)) return null;
  const { homePath, binaryPath, isolated } = settings.value;
  if (!isolated || !isAbsolute(homePath) || !isAbsolute(binaryPath)) return null;
  return { path: homePath, binaryPath };
}

export function managedCodexProvider<
  Model extends { readonly slug: string; readonly name: string },
>(
  input: ManagedCodexComponent & {
    readonly homePath: string;
    readonly displayName: string;
    readonly models: readonly Model[];
    /** The listed model to recommend, when the connection recommends one. */
    readonly defaultModel?: string | undefined;
    readonly key: Redacted.Redacted | undefined;
    readonly keyVariable: string;
    readonly providerId: string;
    readonly providerName: string;
    readonly baseUrl: string;
    /**
     * The service may know only plain function tools, so the Runtime translates Codex's others. It
     * offers Codex's web search, which the service itself runs, only to the models named here.
     */
    readonly plainTools?: { readonly webSearchModels: readonly string[] };
    readonly overrides?: readonly string[];
  },
) {
  const { baseUrl, homePath, key, keyVariable, providerId } = input;
  const overrides = [
    `model_provider=${JSON.stringify(providerId)}`,
    `model_providers.${providerId}={name=${JSON.stringify(input.providerName)},base_url=${JSON.stringify(baseUrl)},wire_api="responses",env_key=${JSON.stringify(keyVariable)},requires_openai_auth=false,supports_websockets=false}`,
    'cli_auth_credentials_store="ephemeral"',
    `sqlite_home=${JSON.stringify(homePath)}`,
    ...(input.overrides ?? []),
  ];
  return {
    driver: codexAgent.driver,
    displayName: input.displayName,
    enabled: key !== undefined,
    ...(input.codexUnavailable ? { componentUnavailable: input.codexUnavailable } : {}),
    modelAllowlist: input.models.map(({ slug }) => slug),
    ...(input.defaultModel ? { defaultModel: input.defaultModel } : {}),
    environment: key
      ? declaredProviderEnvironment(
          {
            CODEX_HOME: homePath,
            CODEX_SQLITE_HOME: homePath,
            [keyVariable]: Redacted.value(key),
            ...(input.codexSearchPath ? { PATH: input.codexSearchPath } : {}),
          },
          [keyVariable],
        )
      : [],
    config: {
      setupMode: "existing" as const,
      isolated: true,
      ...(input.codexBinary ? { binaryPath: input.codexBinary } : {}),
      homePath,
      // Values use TOML basic strings. Escape apostrophes before the runtime's argv tokenizer.
      launchArgs: overrides
        .flatMap((value) => ["-c", shellQuote(value.replaceAll("'", "\\u0027"))])
        .join(" "),
      customModels: input.models,
      ...(input.plainTools
        ? { plainToolEndpoint: { providerId, baseUrl, ...input.plainTools } }
        : {}),
    },
  };
}
