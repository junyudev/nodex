import type { ExternalAgentBinding } from "../../../shared/agent-model-catalog";
export interface AgentCatalogInstance {
  readonly binding: ExternalAgentBinding;
  readonly label: string;
  readonly enabled: boolean;
  /** Runs the host's default executable, which host setup can install. */
  readonly usesHostExecutable?: boolean;
}
