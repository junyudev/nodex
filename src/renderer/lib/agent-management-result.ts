import type {
  AgentManagementFailure,
  AgentManagementResult,
} from "../../shared/agent-management-result";
import { errorMessage } from "./error-message";

/** Transport and programming failures become an `invalid_request` failure with their message. */
const transportFailure = (cause: unknown): AgentManagementFailure => ({
  reason: "invalid_request",
  message: errorMessage(cause),
});

export const settleAgentManagement = async <Value>(
  run: () => Promise<AgentManagementResult<Value>>,
): Promise<AgentManagementResult<Value>> => {
  try {
    return await run();
  } catch (cause) {
    return { ok: false, error: transportFailure(cause) };
  }
};
