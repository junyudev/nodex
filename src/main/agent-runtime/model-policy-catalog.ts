import { managedNodexAccountId } from "../nodex-account/managed-providers";
import type { AgentRuntimeOperations } from "@nodex/agent-runtime/contracts";
import type { NodexAccountIdentity } from "../../shared/nodex-account";
import { isNodexProviderId } from "../../shared/nodex-models";
import { projectModelPolicyCatalog, type ModelPolicy } from "../../shared/model-policy";
import type { NodexModelAccess } from "../platform/NodexModelAccessPlatform";

type Providers = AgentRuntimeOperations["providers.read"]["output"];
/** Account metadata supplies Settings inventory even when no managed execution instance exists. */
export function modelPolicyCatalog(
  providers: Providers,
  policy: ModelPolicy,
  managed: {
    readonly identity: NodexAccountIdentity;
    readonly access: Pick<NodexModelAccess, "models">;
  } | null,
): Providers {
  // Late runtime snapshots may still contain retired accounts or models.
  const visible = providers.filter((p) => p.source !== "nodex" && !isNodexProviderId(p.instanceId));
  if (!managed) return projectModelPolicyCatalog(visible, policy);
  const account = managedNodexAccountId(managed.identity);
  for (const [kind, driver, protocol] of [
    ["codex", "codex", "openai"],
    ["claude", "claudeAgent", "anthropic"],
  ] as const) {
    const instanceId = `nodex_${kind}_${account}`;
    const entries = managed.access.models.filter((model) => model.protocol === protocol);
    if (!entries.length) continue;
    const live = providers.find((provider) => provider.instanceId === instanceId);
    visible.push({
      instanceId,
      driver,
      source: "nodex",
      displayName: "Nodex",
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: providers[0]?.checkedAt ?? "1970-01-01T00:00:00.000Z",
      slashCommands: [],
      skills: [],
      ...live,
      models: entries.map((model) => ({
        slug: model.id,
        isCustom: false,
        capabilities: null,
        ...live?.models.find((entry) => entry.slug === model.id),
        name: model.label,
      })),
    });
  }
  return projectModelPolicyCatalog(visible, policy);
}
