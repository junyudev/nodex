import { join } from "node:path";
import type * as Redacted from "effect/Redacted";
import { codexAgent } from "../../shared/agents/codex";
import { claudeAgent } from "../../shared/agents/claude";
import {
  providerKeyBaseUrl,
  providerKeyClaudeModelEnvironment,
  providerKeyModelName,
  providerKeyRecommendedModel,
  providerKeyRuntimeInstanceId,
  providerKeyTarget,
  type ProviderKeyConnection,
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
    const named = models.map((model) => ({
      slug: model.id,
      name: providerKeyModelName(connection.preset, model),
    }));
    const defaultModel = providerKeyRecommendedModel(
      connection.preset,
      models.map((model) => model.id),
    );
    if (connection.agent === codexAgent.driver) {
      const catalog = providerKeyCodexCatalog(homePath, connection.preset, models);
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
          models: models.map((model, index) => {
            const entry = named[index]!;
            if (
              connection.preset !== "custom" ||
              model.reasoningEfforts !== undefined ||
              model.defaultReasoningEffort ||
              !model.requestEfforts?.length
            )
              return entry;
            return {
              ...entry,
              capabilities: {
                optionDescriptors: [
                  {
                    id: "reasoningEffort",
                    label: "Reasoning",
                    type: "select" as const,
                    manualOnly: true,
                    ...(model.requestEffortsUnverified ? { unverified: true } : {}),
                    options: model.requestEfforts.map((id) => ({ id, label: id })),
                  },
                ],
              },
            };
          }),
          key: catalog ? key : undefined,
          keyVariable: codexKeyVariable,
          providerId: "key_connection",
          providerName: displayName,
          baseUrl,
          plainTools: true,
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
                'web_search="disabled"',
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
        models: named,
        key,
        baseUrl,
        settings: providerKeyClaudeModelEnvironment(models, connection.preset),
      }),
    ] as const;
  });
  const providers = Object.fromEntries<(typeof entries)[number][1]>(entries);
  return { providers, catalogs };
}
