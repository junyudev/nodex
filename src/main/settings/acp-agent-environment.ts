import { workBuddySiteFor } from "@nodex/agent-runtime/workbuddy-sites";
import path from "node:path";
import { z } from "zod";
import {
  AGENT_ENVIRONMENT_LIMIT,
  createAgentEnvironmentNameSchema,
} from "../../shared/agent-environment";
import {
  ACP_AGENT_INSTANCE_LIMIT,
  AcpAgentInstanceFields,
  AcpAgentSettingsUpdateSchema,
  acpEnvironmentNameError,
  hasValidAcpAgentPreset,
  isAcpProfileEnvironmentName,
  type AcpAgentSettings,
  type UpdateAcpAgentSettingsInput,
} from "../../shared/acp-agent-settings";
import { LegacyAcpInstanceIdSchema } from "../../shared/agents/legacy-identity";
import { CLAUDE_ACP_AGENT_DEFINITION } from "../../shared/acp-agent-definitions";
import {
  presentAgentEnvironment,
  resolveAgentEnvironment,
  storedAgentEnvironmentSchema,
  writeAgentEnvironments,
  type AgentEnvironmentStorage,
} from "./agent-environment-storage";

const storedEnvironment = storedAgentEnvironmentSchema(
  createAgentEnvironmentNameSchema(acpEnvironmentNameError),
).superRefine((variable, context) => {
  if (!isAcpProfileEnvironmentName(variable.name)) return;
  if (variable.sensitive || !path.isAbsolute(variable.value))
    context.addIssue({
      code: "custom",
      message: "Saved profile directories must be nonsecret absolute paths.",
    });
});
const storedInstance = z
  .object({
    ...AcpAgentInstanceFields,
    id: LegacyAcpInstanceIdSchema,
    environment: z
      .array(storedEnvironment)
      .max(AGENT_ENVIRONMENT_LIMIT)
      .refine(
        (values) => new Set(values.map(({ name }) => name.toUpperCase())).size === values.length,
      ),
  })
  .strict();
const legacyInstance = z
  .object({
    id: LegacyAcpInstanceIdSchema,
    agentDefinitionId: AcpAgentInstanceFields.agentDefinitionId,
    packageRoot: z.string().refine(path.isAbsolute),
    nodeExecutable: z.string().refine(path.isAbsolute),
    enabled: z.boolean(),
    credentials: AcpAgentInstanceFields.credentials,
    proxy: AcpAgentInstanceFields.proxy,
  })
  .strict()
  .transform(({ packageRoot, nodeExecutable, ...instance }) => ({
    ...instance,
    displayName:
      instance.agentDefinitionId === CLAUDE_ACP_AGENT_DEFINITION.id
        ? CLAUDE_ACP_AGENT_DEFINITION.title
        : instance.agentDefinitionId,
    source: {
      kind: "local" as const,
      executable: nodeExecutable,
      args: [path.join(packageRoot, CLAUDE_ACP_AGENT_DEFINITION.entryRelativePath)],
    },
    environment: [],
    customModels: [],
  }));
const legacyStoredInstances = z
  .array(z.union([storedInstance, legacyInstance]))
  .max(ACP_AGENT_INSTANCE_LIMIT)
  .refine((instances) => new Set(instances.map(({ id }) => id)).size === instances.length);
const storedInstances = legacyStoredInstances.refine((instances) =>
  instances.every(
    (instance) =>
      AcpAgentInstanceFields.id.safeParse(instance.id).success && hasValidAcpAgentPreset(instance),
  ),
);
export type StoredAcpInstances = z.infer<typeof storedInstances>;
type Storage = Omit<AgentEnvironmentStorage, "backend">;
export function readStoredAcpInstances(
  value: unknown,
  options?: { readonly forMigration: true },
): StoredAcpInstances {
  const result = (options?.forMigration ? legacyStoredInstances : storedInstances).safeParse(
    value ?? [],
  );
  if (!result.success) throw new Error("Invalid saved ACP Agent settings.");
  return result.data;
}
export const presentAcpInstances = (instances: StoredAcpInstances): AcpAgentSettings => ({
  instances: instances.map((instance) => ({
    ...instance,
    displayName: workBuddySiteFor(instance.id)?.displayName ?? instance.displayName,
    environment: presentAgentEnvironment(instance.environment),
  })),
});
export function writeAcpInstances(
  source: Storage,
  input: UpdateAcpAgentSettingsInput,
  previous: StoredAcpInstances,
  publish: (next: StoredAcpInstances) => void,
): void {
  const result = AcpAgentSettingsUpdateSchema.safeParse(input);
  if (!result.success)
    throw new Error(
      result.error.issues.find(({ code }) => code === "custom")?.message ??
        "Invalid ACP Agent settings.",
    );
  for (const instance of result.data.instances) {
    const old = previous.find(({ id }) => id === instance.id);
    if (
      old &&
      (old.agentDefinitionId !== instance.agentDefinitionId ||
        ("preset" in old ? old.preset : undefined) !== instance.preset)
    )
      throw new Error("An existing Agent instance cannot change its identity. Add a new instance.");
    if (
      old?.source.kind === "registry" &&
      instance.source.kind === "registry" &&
      old.source.agentId !== instance.source.agentId
    )
      throw new Error(
        "An existing Agent instance cannot change its registry Agent. Add a new instance.",
      );
  }
  for (const instance of result.data.instances) {
    const old = previous.find(({ id }) => id === instance.id);
    if (!old) continue;
    const roots = (entry: {
      credentials: unknown;
      environment: readonly { name: string; sensitive: boolean; value?: string | null }[];
    }) =>
      JSON.stringify({
        credentials: entry.credentials,
        directories: entry.environment
          .filter(({ name, sensitive }) => !sensitive && isAcpProfileEnvironmentName(name))
          .map(({ name, value }) => [name, value])
          .sort(([a], [b]) => String(a).localeCompare(String(b))),
      });
    if (roots(old) !== roots(instance))
      throw new Error(
        "An existing Agent instance cannot change its profile location. Add a new instance.",
      );
  }
  writeAgentEnvironments({ ...source, backend: "acp" }, result.data.instances, previous, publish);
}
/** Secrets are resolved only inside Main, immediately before configuring the Runtime. */
export function resolveAcpLaunchConfiguration(
  source: Storage,
  instances: StoredAcpInstances,
  id: string,
) {
  const stored = instances.find((instance) => instance.id === id);
  if (!stored?.enabled) throw new Error("ACP Agent instance is unavailable or disabled.");
  return {
    instance: presentAcpInstances([stored]).instances[0]!,
    environment: resolveAgentEnvironment({ ...source, backend: "acp" }, stored),
  };
}
