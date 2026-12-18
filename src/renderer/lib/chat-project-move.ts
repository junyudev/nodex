import { agentRuntimeRuntime } from "./agent-runtime-runtime";
import { createUuidV7 } from "../../shared/uuid-v7";

/** Moves a chat into a Project, or out of every Project, then refreshes the lists it left and joined. */
export async function moveChatToProject(input: {
  readonly sessionId: string;
  readonly from: string | null;
  readonly to: string | null;
  readonly refresh: (projectId: string | null) => Promise<unknown>;
}): Promise<void> {
  await agentRuntimeRuntime.moveSession({
    operationId: `session-move:${createUuidV7()}`,
    sessionId: input.sessionId,
    projectId: input.to,
  });
  await Promise.all(
    [...new Set([input.from, input.to])].map((projectId) =>
      input.refresh(projectId).catch(() => undefined),
    ),
  );
}
