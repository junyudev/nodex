import { join } from "node:path";
import type * as Redacted from "effect/Redacted";
import { codexAgent } from "../../shared/agents/codex";
import { claudeAgent } from "../../shared/agents/claude";
import {
  CLAUDE_EFFORT_LEVELS,
  claudeEffortOption,
  fitClaudeEffort,
} from "../../shared/claude-models";
import {
  providerKeyBaseUrl,
  providerKeyClaudeModelEnvironment,
  providerKeyDiscoversEfforts,
  providerKeyModelName,
  providerKeyRecommendedModel,
  providerKeyRuntimeInstanceId,
  providerKeyTarget,
  type ProviderKeyConnection,
  type ProviderKeyModel,
} from "../../shared/provider-keys";
import { managedClaudeProvider } from "./managed-claude-provider";
import { managedCodexProvider, type ManagedCodexComponent } from "./managed-codex-provider";
import { providerKeyCodexCatalog } from "./provider-key-codex-catalog";

export function providerKeyComponentDemand(
  connections: readonly Pick<ProviderKeyConnection, "agent" | "enabled">[],
) {
  const agents = new Set(connections.filter(({ enabled }) => enabled).map(({ agent }) => agent));
  return { codex: agents.has(codexAgent.driver), claudeCode: agents.has(claudeAgent.driver) };
}

export const providerKeyHome = (
  home: string,
  { id, agent }: Pick<ProviderKeyConnection, "id" | "agent">,
) => join(home, "account", "keys", id, agent === codexAgent.driver ? codexAgent.driver : "claude");

/**
 * How a model with discovered levels runs in Codex, which sends no effort until the person chooses
 * one, so nothing automatic may pick a level.
 */
const codexEffort = ({ requestEfforts, requestEffortsUnverified }: ProviderKeyModel) =>
  requestEfforts?.length
    ? {
        capabilities: {
          optionDescriptors: [
            {
              id: "reasoningEffort",
              label: "Reasoning",
              type: "select" as const,
              manualOnly: true,
              ...(requestEffortsUnverified ? { unverified: true } : {}),
              options: requestEfforts.map((id) => ({ id, label: id })),
            },
          ],
        },
      }
    : {};

/**
 * Claude Code always sends an effort, High for a model it does not know, so that is the default
 * wherever the gateway takes it. It offers no Off: Claude Code turns thinking off for such a model
 * by leaving it out of the request, and the model then thinks anyway.
 */
const claudeEffort = ({ requestEfforts, requestEffortsUnverified }: ProviderKeyModel) => {
  const levels = CLAUDE_EFFORT_LEVELS.filter((level) => requestEfforts?.includes(level));
  return levels.length
    ? {
        capabilities: {
          optionDescriptors: [
            {
              ...claudeEffortOption(levels, fitClaudeEffort("high", levels)),
              ...(requestEffortsUnverified ? { unverified: true } : {}),
            },
          ],
        },
      }
    : {};
};

const codexKeyVariable = "CODEX_PROVIDER_API_KEY";

export function providerKeyProviders(
  input: ManagedCodexComponent & {
    readonly home: string;
    readonly connections: readonly ProviderKeyConnection[];
    readonly keys: ReadonlyMap<string, Redacted.Redacted>;
  },
) {
  const catalogs: {
    readonly instanceId: string;
    readonly path: string;
    readonly contents: string;
  }[] = [];
  const entries = input.connections.map((connection) => {
    const { id, displayName, models } = connection;
    const key = connection.enabled ? input.keys.get(id) : undefined;
    const instanceId = providerKeyRuntimeInstanceId(connection);
    const homePath = providerKeyHome(input.home, connection);
    const baseUrl = providerKeyBaseUrl(providerKeyTarget(connection));
    const entries = <Effort extends object>(effort: (model: ProviderKeyModel) => Effort) =>
      models.map((model) => ({
        slug: model.id,
        name: providerKeyModelName(connection.preset, model),
        ...(providerKeyDiscoversEfforts(connection, model) ? effort(model) : {}),
      }));
    const defaultModel = providerKeyRecommendedModel(
      connection.preset,
      models.map((model) => model.id),
    );
    if (connection.agent === codexAgent.driver) {
      const catalog = providerKeyCodexCatalog(homePath, connection.preset, models);
      const webSearchModels = models.flatMap(({ id, webSearch }) => (webSearch ? [id] : []));
      if (catalog && key)
        catalogs.push({ instanceId, path: catalog.path, contents: catalog.contents });
      return [
        instanceId,
        managedCodexProvider({
          codexBinary: input.codexBinary,
          codexUnavailable: input.codexUnavailable,
          codexSearchPath: input.codexSearchPath,
          homePath,
          displayName,
          defaultModel,
          models: entries(codexEffort),
          key: catalog ? key : undefined,
          keyVariable: codexKeyVariable,
          providerId: "key_connection",
          providerName: displayName,
          baseUrl,
          plainTools: { webSearchModels },
          overrides: catalog
            ? [
                `model_catalog_json=${JSON.stringify(catalog.path)}`,
                `model=${JSON.stringify(catalog.model)}`,
                `review_model=${JSON.stringify(catalog.quickModel)}`,
                // These Guardian classifiers hardcode OpenAI model IDs.
                "features.guardianv2=false",
                "features.guardianv2_decisions_comparison=false",
                "features.guardianv3=false",
                "features.memories=false",
                "features.apps=false",
                // Codex rewrites "cached", an index only OpenAI has, to "live" under full access, so
                // "live" alone sends the request that was checked in every permission mode.
                `web_search="${webSearchModels.length ? "live" : "disabled"}"`,
                // OpenAI's own search endpoint, which would replace the provider's search.
                "features.standalone_web_search=false",
                "analytics.enabled=false",
                "feedback.enabled=false",
                `shell_environment_policy.exclude=[${JSON.stringify(codexKeyVariable)}]`,
              ]
            : [],
        }),
      ] as const;
    }
    return [
      instanceId,
      managedClaudeProvider({
        homePath,
        displayName,
        defaultModel,
        models: entries(claudeEffort),
        key,
        baseUrl,
        settings: providerKeyClaudeModelEnvironment(models, connection.preset),
      }),
    ] as const;
  });
  const providers = Object.fromEntries<(typeof entries)[number][1]>(entries);
  return { providers, catalogs };
}
