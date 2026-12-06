import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { AgentHostTool } from "@nodex/agent-runtime/contracts";
import type { AppToolCaller } from "../main/app-tools/AppToolCaller";
import type { AppToolInvocation } from "../main/app-tools/AppToolInvocationInbox";
import { appToolCatalog, appToolGroups } from "../shared/nodex-app-tools/catalog";

export const hostToolGroupByName = new Map(
  Object.entries(appToolGroups).flatMap(([group, tools]) =>
    tools.map((tool) => [tool.name, group as keyof typeof appToolGroups] as const),
  ),
);
export type HostToolGroupExecutor = (input: AppToolInvocation) => Effect.Effect<CallToolResult>;

export const runtimeHostToolCatalog: ReadonlyArray<AgentHostTool> = appToolCatalog.map((tool) => ({
  name: tool.name,
  ...(tool.description
    ? {
        description:
          tool.name === "create_session"
            ? "Create and start a Session in a chosen Project and local or worktree environment, on your provider and model unless model is given."
            : tool.name === "fork_session"
              ? "Fork a Session's history into an independent Session in its Project; omit sessionId to fork your own Thread. Choose same-directory or worktree."
              : tool.description,
      }
    : {}),
  inputSchema: tool.inputSchema,
  ...(tool.annotations ? { annotations: { ...tool.annotations } } : {}),
  ...(tool.requiredCapability ? { requiredCapability: tool.requiredCapability } : {}),
}));
export const HostAppToolCatalog = Context.Reference<ReadonlyArray<AgentHostTool>>(
  "nodex/host/HostAppToolCatalog",
  { defaultValue: () => runtimeHostToolCatalog },
);
export type AgentRuntimeHostToolExecutor = (
  caller: AppToolCaller,
  name: string,
  input: Record<string, unknown>,
) => Effect.Effect<CallToolResult>;

/** Product tools with optional platform capabilities supplied by the embedding shell. */
export class HostToolExecutor extends Context.Service<
  HostToolExecutor,
  {
    readonly execute: AgentRuntimeHostToolExecutor;
  }
>()("nodex/host/HostToolExecutor") {}
