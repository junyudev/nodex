import { make as makeFollowThread } from "./FollowThreadAppTools";
import { make as makeWaits } from "./WaitAppTools";
import { make as makeMessageHandback } from "./MessageHandbackAppTools";
import { sessionControlSchemas } from "../../shared/nodex-app-tools/session-control-schemas";
import {
  makeControls as makeSessionControls,
  makeCommands as makeSessionCommands,
} from "./NativeSessionTools";
import { make as makeHandoffStatusTools } from "./HandoffStatusAppTools";
import { make as makeSessionHandoffTools } from "./SessionHandoffAppTools";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { appToolCatalog, ordinaryAppToolCatalog } from "../../shared/nodex-app-tools/catalog";
import { sidebarSchemas } from "../../shared/nodex-app-tools/sidebar-schemas";
import { sessionSchemas } from "../../shared/nodex-app-tools/session-schemas";
import { sessionObservationSchemas } from "../../shared/nodex-app-tools/session-observation-schemas";
import { GitWorkerRuntime } from "../host-runtime/GitWorkerRuntime";
import { ProjectWorkspace } from "../project-application/ProjectWorkspace";
import { AppToolInvocationInbox, type AppToolInvocation } from "./AppToolInvocationInbox";

import { emptyAppToolArguments } from "../../shared/nodex-app-tools/empty-arguments";
import {
  parseAppToolArguments,
  toolFailure as failure,
  toolSuccess as success,
} from "./app-tool-result";
import { make as makeContentQueries } from "./ContentQueryAppTools";
import { make as makeContentTools } from "./ContentAppTools";
import { isContentTool } from "../../shared/nodex-app-tools/content-catalog";
import { make as makeTerminalTools } from "./TerminalAppTools";
import { accountSchemas } from "../../shared/nodex-app-tools/account-schemas";
import { make as makeAccountTools } from "./AccountAppTools";
import { make as makeDependencyTools } from "./WorkspaceDependencyAppTools";
import { make as makePluginTools } from "./PluginAppTools";
import { make as makeModTools } from "./ModAppTools";
import { makeAgent as makeUsageHistory } from "./UsageHistoryAppTools";
import { usageHistoryTool } from "../../shared/nodex-app-tools/usage-history-schema";
import { modsTool } from "../../shared/nodex-app-tools/mod-schema";
import { make as makeWorkspaceTools } from "./WorkspaceAppTools";
import { make as makeSessionTools } from "./SessionAppTools";
import { make as makeDecisionTools } from "./DecisionRunAppTools";
import { make as makeWorkTools } from "./WorkAppTools";
import { make as makeInboxTools } from "./InboxAppTools";

import { make as makeAutomationTools } from "./AutomationAppTools";
import { make as makeWorkbenchTools } from "./WorkbenchAppTools";
import { workbenchObservationSchemas } from "../../shared/nodex-app-tools/workbench-observation-schemas";
import { workbenchControlSchemas } from "../../shared/nodex-app-tools/workbench-control-schemas";
import { sessionPresentationSchemas } from "../../shared/nodex-app-tools/session-presentation-schemas";
import { isNativeAppTool } from "./HostedAppToolCatalog";
import { captureAppToolAuthority, type AppToolCaller } from "./AppToolCaller";
import { CodexTurnAuthority } from "../codex-application/CodexTurnAuthority";
import { makeDesktopToolCapabilities } from "./DesktopToolCapabilities";
import { CodexGateway } from "../codex-runtime/CodexGateway";
import { DesktopToolRuntime } from "../host-runtime/DesktopToolRuntime";
import { isWslWorkspacePath } from "../../shared/codex-workspace-paths";
import { agentDefinition } from "../../shared/agents/registry";

export const make = Effect.gen(function* () {
  const workspace = yield* ProjectWorkspace;
  const git = yield* GitWorkerRuntime;
  const turns = yield* CodexTurnAuthority;
  const gateway = yield* CodexGateway;
  const desktopRuntime = yield* DesktopToolRuntime;
  const readDesktopTools = yield* makeDesktopToolCapabilities;
  const desktopEvidence = Effect.fnUntraced(function* (caller: AppToolCaller, cwd: string | null) {
    if (caller.hostId !== gateway.localHostId) return { kind: "remote" } as const;
    if (isWslWorkspacePath(cwd)) return { kind: "wsl" } as const;
    if (caller.desktopTools) return caller.desktopTools;
    if (!desktopRuntime.codexCompatible()) return { kind: "unverified_runtime" } as const;
    const attachment = yield* (
      gateway.desktopToolAttachment?.(caller.threadId, caller.generation) ?? Effect.succeed(null)
    );
    return { kind: "local", attachment } as const;
  });
  const contentQueries = yield* makeContentQueries;
  const contentTools = yield* makeContentTools;
  const terminalTools = yield* makeTerminalTools;
  const accountTools = yield* makeAccountTools;
  const dependencyTools = yield* makeDependencyTools;
  const pluginTools = yield* makePluginTools;
  const modTools = yield* makeModTools;
  const usageHistory = yield* makeUsageHistory;
  const workspaceTools = yield* makeWorkspaceTools;
  const sessionControls = yield* makeSessionControls;
  const sessionTools = yield* makeSessionTools;
  const inboxTools = yield* makeInboxTools;
  const workTools = yield* makeWorkTools;
  const followThread = yield* makeFollowThread;
  const waits = yield* makeWaits;
  const messageHandback = yield* makeMessageHandback;
  const decisionTools = yield* makeDecisionTools;
  const sessionCommands = yield* makeSessionCommands;
  const sessionHandoffTools = yield* makeSessionHandoffTools;
  const handoffStatusTools = yield* makeHandoffStatusTools;
  const automationTools = yield* makeAutomationTools;
  const workbenchTools = yield* makeWorkbenchTools;
  return Effect.fn("AppToolInterpreter.execute")(function* (
    input: AppToolInvocation,
  ): Effect.fn.Return<CallToolResult> {
    if (!input.caller.isActive()) return failure("call_withdrawn");
    const native = agentDefinition(input.caller.backend).capabilities.nativeApplicationTools;
    if (native && !isNativeAppTool(input.name)) return failure("tool_unavailable");
    if (native && !(yield* captureAppToolAuthority(input.caller, turns)))
      return failure("authority_unavailable");
    if (!appToolCatalog.some((tool) => tool.name === input.name)) return failure("unknown_tool");
    if (input.name === "load_workspace_dependencies") return yield* dependencyTools(input);
    const isContentQuery =
      input.name === "query_content" || input.name === "describe_content_schema";
    const isWorkspaceTool =
      Object.hasOwn(sidebarSchemas, input.name) || Object.hasOwn(sessionSchemas, input.name);
    const isSessionObservation = Object.hasOwn(sessionObservationSchemas, input.name);
    const isWorkbenchTool =
      Object.hasOwn(workbenchObservationSchemas, input.name) ||
      Object.hasOwn(workbenchControlSchemas, input.name) ||
      Object.hasOwn(sessionPresentationSchemas, input.name);
    if (
      !isContentQuery &&
      !isContentTool(input.name) &&
      !Object.hasOwn(accountSchemas, input.name) &&
      !isWorkspaceTool &&
      !isSessionObservation &&
      !Object.hasOwn(sessionControlSchemas, input.name) &&
      !isWorkbenchTool &&
      input.name !== "create_session" &&
      input.name !== "send_message_to_session" &&
      input.name !== "session_question" &&
      input.name !== "send_to_inbox" &&
      input.name !== "report_work" &&
      input.name !== "hand_back_message" &&
      input.name !== "follow_thread" &&
      input.name !== "wait_for" &&
      input.name !== "cancel_wait" &&
      input.name !== "inbox_suggest" &&
      input.name !== "automation_assessment_read" &&
      input.name !== "automation_assessment_submit" &&
      input.name !== "reply_to_origin" &&
      input.name !== "answer_inbox_question" &&
      input.name !== "start_work" &&
      input.name !== "fork_session" &&
      input.name !== "merge_session_back" &&
      input.name !== "handoff_session" &&
      input.name !== "get_handoff_status" &&
      input.name !== "automations_update" &&
      input.name !== "read_session_terminal" &&
      input.name !== "uninstall_plugin" &&
      input.name !== modsTool.name &&
      input.name !== usageHistoryTool.name &&
      Object.keys(input.arguments).length !== 0
    ) {
      const parsed = parseAppToolArguments(emptyAppToolArguments, input.arguments);
      if (!parsed.success) return parsed.result;
    }
    const thread = yield* workspace
      .getThread(input.caller.threadId)
      .pipe(Effect.catch(() => Effect.succeed(null)));
    if (!thread || thread.executionHostId !== input.caller.hostId)
      return failure("session_unavailable");
    if (!input.caller.isActive()) return failure("call_withdrawn");
    if (isContentQuery) return yield* contentQueries(input);
    if (isContentTool(input.name)) return yield* contentTools(input);
    if (input.name === "read_session_terminal") return yield* terminalTools(input);
    if (Object.hasOwn(accountSchemas, input.name)) return yield* accountTools(input);
    if (input.name === "uninstall_plugin") return yield* pluginTools(input);
    if (input.name === modsTool.name) return yield* modTools(input);
    if (input.name === usageHistoryTool.name) return yield* usageHistory(input);
    if (Object.hasOwn(sessionControlSchemas, input.name)) return yield* sessionControls(input);
    if (isWorkspaceTool) return yield* workspaceTools(input);
    if (isSessionObservation) return yield* sessionTools(input);
    if (isWorkbenchTool) return yield* workbenchTools(input);
    if (input.name === "automations_update") return yield* automationTools(input);
    if (input.name === "handoff_session") return yield* sessionHandoffTools(input);
    if (input.name === "get_handoff_status") return yield* handoffStatusTools(input);
    if (
      input.name === "automation_assessment_read" ||
      input.name === "automation_assessment_submit" ||
      input.name === "inbox_suggest" ||
      input.name === "answer_inbox_question"
    )
      return yield* decisionTools(input);
    if (input.name === "follow_thread") return yield* followThread(input);
    if (input.name === "wait_for" || input.name === "cancel_wait") return yield* waits(input);
    if (input.name === "hand_back_message") return yield* messageHandback(input);
    if (
      input.name === "report_work" ||
      input.name === "start_work" ||
      input.name === "reply_to_origin"
    )
      return yield* workTools(input);
    if (
      input.name === "send_to_inbox" ||
      input.name === "inbox_read" ||
      input.name === "inbox_decide"
    )
      return yield* inboxTools(input);
    if (
      input.name === "create_session" ||
      input.name === "fork_session" ||
      input.name === "merge_session_back" ||
      input.name === "send_message_to_session" ||
      input.name === "session_question"
    )
      return yield* sessionCommands(input);
    if (input.name === "get_app_capabilities") {
      const { caller } = input;
      const desktopTools = yield* readDesktopTools(yield* desktopEvidence(caller, thread.cwd));
      if (!caller.isActive()) return failure("call_withdrawn");
      return success({
        desktopTools,
        backend: input.caller.backend ?? "codex",
        transport: "native_mcp",
        hostId: input.caller.hostId,
        tools: ordinaryAppToolCatalog
          .map(({ name }) => name)
          .filter((name) => !native || isNativeAppTool(name)),
        sessionContext: native ? "session_history" : "workbench_observation",
        contentAccess: "profile_sql",
        workbenchControl: native ? "unavailable" : "revision_fenced_commands",
        publicSharing: "unavailable",
        pullRequestAttachment: "unavailable",
        ...(native
          ? {
              applicationToolLifetime: "native_connection",
              backgroundApplicationTools: "available",
            }
          : {}),
        cloudTasks: "unavailable",
      });
    }
    if (input.name === "list_projects") {
      const projects = yield* workspace.listProjects.pipe(
        Effect.flatMap((items) =>
          Effect.forEach(
            items,
            (project) =>
              Effect.gen(function* () {
                const metadata = project.primaryWorkspaceRoot
                  ? yield* git
                      .request({
                        method: "stable-metadata",
                        params: { cwd: project.primaryWorkspaceRoot },
                      })
                      .pipe(Effect.catch(() => Effect.succeed(null)))
                  : null;
                return {
                  projectId: project.id,
                  name: project.name,
                  path: project.primaryWorkspaceRoot,
                  hostId: "local",
                  isGitRepository:
                    metadata && !metadata.errorMessage ? metadata.isGitRepository : null,
                  gitStatus: !project.primaryWorkspaceRoot
                    ? "no_workspace"
                    : !metadata || metadata.errorMessage
                      ? "unavailable"
                      : "available",
                };
              }),
            { concurrency: 4 },
          ),
        ),
        Effect.catch(() => Effect.succeed(null)),
      );
      if (!input.caller.isActive()) return failure("call_withdrawn");
      if (!projects) return failure("projects_unavailable");
      return success({ projects });
    }
    const context = {
      sessionId: thread.sessionId,
      threadId: input.caller.threadId,
      turnId: input.caller.turnId,
      projectId: thread.projectId,
      hostId: input.caller.hostId,
      cwd: thread.cwd,
    };
    return success(context);
  });
});

export const live = Layer.effectDiscard(
  Effect.gen(function* () {
    const inbox = yield* AppToolInvocationInbox;
    const execute = yield* make;
    yield* inbox.invocations.pipe(
      Stream.runForEach((ticket) => inbox.interpret(ticket, execute).pipe(Effect.forkScoped)),
      Effect.forkScoped,
    );
  }),
);
