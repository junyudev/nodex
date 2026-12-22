import { compareSemverVersions } from "../../../packages/agent-runtime/vendor/shared/src/semver";
import type { AgentDefinition } from "./definition";
import type { AgentReadinessProvider } from "./readiness";

/** A newer release of the installation an Agent runs on. */
export interface AgentUpdateOffer {
  /** Every Agent that runs on one installation shares its offer. */
  readonly installation: string;
  readonly currentVersion: string;
  readonly version: string;
  /** What the release brings: the Agent's models this installation is too old to run. */
  readonly models: readonly string[];
  /** False when only the tool that installed it can update it. */
  readonly canUpdate: boolean;
  readonly running: boolean;
}

/** The newer release to offer for an Agent, or null while its installation is current. */
export function agentUpdateOffer(
  definition: AgentDefinition,
  provider: AgentReadinessProvider,
): AgentUpdateOffer | null {
  const advisory = provider.versionAdvisory;
  if (!definition.setup?.updates || !provider.enabled || !provider.installed) return null;
  if (advisory?.status !== "behind_latest" || !advisory.latestVersion || !provider.version)
    return null;
  const { latestVersion: version } = advisory;
  const families = definition.modelFamilies ?? [];
  return {
    // Two copies installed by hand can only be told apart by the version each one runs.
    installation: advisory.updateCommand ?? provider.version,
    currentVersion: provider.version,
    version,
    models: (provider.updateRequiredModels ?? [])
      .filter(({ minVersion }) => compareSemverVersions(version, minVersion) >= 0)
      .map(({ name }) => {
        const family = families.find((prefix) => name.startsWith(prefix));
        return family ? name.slice(family.length) : name;
      }),
    canUpdate: advisory.canUpdate,
    running: provider.updateState?.status === "running",
  };
}
