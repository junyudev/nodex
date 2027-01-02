import { AUDIO_INPUT_MAX_BYTES } from "../../shared/audio-input";
import { CodexGitProbe, make as makeGitProbe } from "../codex-application/CodexGitProbe";
import { CoreRequestClass } from "../core-runtime/CoreRequestClass";
import { HostInvocation } from "../../host/HostInvocation";
import { HostWorkspace, HostWorkspaceError } from "../../host/HostWorkspace";
import {
  ApplicationSettings,
  make as makeApplicationSettings,
} from "../settings/ApplicationSettings";
import { makeTestApplicationSettings } from "../settings/ApplicationSettings.test-support";
import { DEFAULT_AGENT_RUNTIME_SETTINGS } from "../../shared/agent-runtime-settings";
import { exceededDispatchModeLimit } from "@nodex/agent-runtime/orchestration/DispatchModeLimit";
import {
  AgentRuntimeProcessError,
  type AgentRuntimeProcessDelivery,
} from "../platform/node/AgentRuntimeProcess";
import { assert, it } from "@effect/vitest";
import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, normalize } from "node:path";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import type { components } from "@nodex/core-protocol";
import {
  DEFAULT_RUNTIME_MODE,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  type AgentCommand,
  type AgentRuntimeMethod,
  type AgentRuntimeOperations,
  type AgentSnapshot,
} from "@nodex/agent-runtime/contracts";
import { describePastedText } from "@nodex/agent-runtime/pasted-text";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Clock from "effect/Clock";
import * as Cause from "effect/Cause";

import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import * as Deferred from "effect/Deferred";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Exit from "effect/Exit";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { CoreModules, live as coreModulesLive } from "../core-runtime/CoreModules";
import { CoreSessionAccess } from "../core-runtime/CoreAuthority";
import { classifyCoreOperationFailure } from "../core-runtime/CoreRuntimeError";
import {
  withCoreScenario,
  type CoreScenarioContext,
} from "../../../scripts/scenarios/harness/core-scenario-harness";
import { DOCUMENT_SYNC_RECOVERY_SCENARIO_ID } from "../../../scripts/scenarios/scenarios/document-sync-recovery";
import { createOperationId } from "../core-runtime/operation-identity";
import { CoreApplicationAgent } from "../core-runtime/CoreApplicationAgent";
import { CoreModuleResponseError } from "../core-client/core-client";
import { CoreHttpError, CoreRateLimitError, CoreTransportError } from "../core-client/local-http";
import { AgentRuntimeSupervisorError } from "./AgentRuntimeSupervisor";
import { makeLegacyRuntimeWorktree } from "./LegacyRuntimeWorktree";
import { coreRuntimeError, type CoreRuntimeError } from "../core-runtime/CoreRuntimeError";
import type { ProjectWorkspaceApplyInput, ProjectWorkspaceRead } from "../core-client/types";
import { ProjectRuntimeLifecycleRuntime } from "../host-runtime/ProjectRuntimeLifecycleRuntime";
import { ProjectWorkspace, ProjectWorkspaceError } from "../project-application/ProjectWorkspace";
import type { ProjectSession } from "../../shared/types";
import type {
  AgentRuntimeSessionTarget,
  AgentRuntimeTaskCancelInput,
} from "../../shared/agent-runtime-api";
import type { NativeConversationImportInput } from "../../shared/native-session-catalog";
import {
  agentRuntimeProviderFixture,
  agentRuntimeRow,
  agentRuntimeSnapshotFixture,
} from "../../shared/testing/agent-runtime-snapshot";
import {
  AGENT_IMAGE_LIMITS,
  imageTooLargeToSend,
  unreadableImage,
} from "../agent-backend/AgentImageFitting";
import { IMAGE_SIZE_LIMIT_MESSAGE } from "../../shared/managed-assets";
import { PageCheckoutError, PageWorkspaceError } from "../agent-backend/PageWorkspaceApplication";
import {
  make,
  AgentRuntimeApplicationError,
  agentRuntimeFailureReason,
  type AgentRuntimeApplication,
  type AgentRuntimeLaunch,
  type AgentRuntimeApplicationConnection,
  type AgentRuntimeApplicationOptions,
} from "./AgentRuntimeApplication";
import { make as makeProviderCatalog } from "./AgentRuntimeProviderCatalog";
import { inboundTextHash } from "./ChatMessageDelivery";
import { MessageHeld } from "../../host/mods/ModMessages";
import { chatTitleFromWords } from "../../shared/session-title";
import {
  DEFAULT_MODEL_POLICY,
  projectModelPolicyCatalog,
  setDefaultModel,
  setModelOn,
} from "../../shared/model-policy";

type Binding = components["schemas"]["ProjectWorkspaceAgentRuntimeSessionBinding"];
type TaskOperation = (
  input: AgentRuntimeTaskCancelInput & { readonly taskIds: readonly string[] },
) => Effect.Effect<unknown, AgentRuntimeApplicationError>;
const launch: AgentRuntimeLaunch = {
  launchId: "launch:one",
  acceptedAt: 1791993600000,
  sessionId: "session:one",
  projectId: "project",
  title: "Task",
  initialPageIds: ["page:linked"],
  modelSelection: { instanceId: "claude", model: "claude-sonnet" },
  interactionMode: "default",
  message: { messageId: "message:first", text: "Build it" },
};
const pageWorkspace = {
  base_commit_oid: "a".repeat(40),
  branch_name: "nodex-12-work",
} as components["schemas"]["PageWorkspace"];
/** The Page's one checkout, as a chat that works there leases it. */
const pageCheckout = {
  branchName: pageWorkspace.branch_name,
  location: {
    cwd: "/page-workspace",
    workspaceRoots: ["/page-workspace"],
    managedWorktreePath: "/page-workspace",
    projectlessOutputDirectory: null,
    projectlessWorkspaceBrowserRoot: null,
  },
  retain: Effect.void,
  attach: () => Effect.void,
};
type FixtureNativeImport = NativeConversationImportInput & { readonly projectId: string | null };
const codexImport: FixtureNativeImport & {
  readonly title: string;
  readonly model: string | null;
} = {
  backendKind: "codex",
  requestId: "019d0000-0000-7000-8000-000000000002",
  acceptedAt: 1791993600000,
  nativeSessionId: "019abcde-1234-7000-8000-123456789abc",
  expectedHome: "/native/codex",
  projectId: "project",
  cwd: "/replacement/imported",
  title: "Imported task",
  model: "model-b",
};

/** Tests consume the same admission outcome as renderer callers, with a prepared source fixture. */
const unwrapImported = (
  outcome: import("../../shared/native-session-catalog").NativeConversationImportOutcome,
) => {
  if (outcome.kind === "not_admitted")
    return Effect.fail(
      new AgentRuntimeApplicationError({
        operation: "import",
        message: outcome.message,
        admissionRejected: true,
      }),
    );
  const { kind: _kind, ...result } = outcome;
  return Effect.succeed(result);
};
const submitFixtureNativeImport = (
  owner: AgentRuntimeApplication["Service"],
  { projectId, ...input }: FixtureNativeImport,
  prepare: Parameters<AgentRuntimeApplication["Service"]["submitNativeImport"]>[1],
) => owner.submitNativeImport(input, prepare, Effect.succeed(projectId));
const importConversation = (
  owner: AgentRuntimeApplication["Service"],
  input: FixtureNativeImport & { readonly title: string; readonly model: string | null },
) =>
  submitFixtureNativeImport(
    owner,
    input,
    Effect.succeed({ title: input.title, model: input.model }),
  ).pipe(Effect.flatMap(unwrapImported));
const recoverCompletedImport = (
  owner: AgentRuntimeApplication["Service"],
  input: FixtureNativeImport,
) =>
  submitFixtureNativeImport(
    owner,
    input,
    Effect.fail(new Error("Completed recovery must not read the source")),
  ).pipe(Effect.flatMap(unwrapImported));

const snapshot = (
  threadId: string,
  rootThreadId = threadId,
  projectId = "project",
): AgentSnapshot =>
  agentRuntimeSnapshotFixture({
    snapshot: { snapshotSequence: 0, historyCursor: "cursor:older", hasMoreHistory: true },
    thread: {
      id: threadId,
      projectId,
      lineage:
        threadId === rootThreadId
          ? { rootThreadId, parentThreadId: null, relationshipToParent: null }
          : { rootThreadId, parentThreadId: rootThreadId, relationshipToParent: "subagent" },
    },
  });

const setExecutionHold = (fixture: ReturnType<typeof setup>, threadId: string, held: boolean) => {
  const current = fixture.snapshots.get(threadId)!;
  fixture.snapshots.set(threadId, {
    ...current,
    projection: {
      ...current.projection,
      thread: {
        ...current.projection.thread,
        executionHandoff: held ? { operationId: "handoff", recoveryRequired: true } : null,
      },
    },
  });
};

const storedImage = {
  path: "/managed/attachment.jpg",
  originalPath: "/pictures/original.png",
  attachment: {
    type: "image",
    id: "image",
    name: "Original",
    mimeType: "image/jpeg",
    sizeBytes: 3,
    width: 120,
    height: 80,
    original: {
      kind: "file",
      path: "/pictures/original.png",
      mimeType: "image/png",
      sizeBytes: 10,
    },
  },
} as const satisfies AgentRuntimeOperations["thread.attachment"]["output"];

const importedFixture = (
  resources: AgentRuntimeOperations["attachments.import"]["input"]["attachments"],
  prefix: string,
) =>
  resources.map(({ source: _path, original, width, height, ...attachment }, index) => {
    const id = `${prefix}_${index}`;
    if (!attachment.mimeType.startsWith("image/"))
      return { ...attachment, type: "file" as const, id };
    const metadata =
      original?.kind === "kept"
        ? { kind: original.kind, mimeType: original.mimeType, sizeBytes: original.sizeBytes }
        : original;
    return {
      ...attachment,
      type: "image" as const,
      id,
      ...(width === undefined ? {} : { width }),
      ...(height === undefined ? {} : { height }),
      ...(metadata ? { original: metadata } : {}),
    };
  });

const setup = (
  options: Partial<import("./AgentRuntimeApplication").AgentRuntimeApplicationOptions> = {},
  additionalProviders: AgentRuntimeOperations["providers.read"]["output"] = [],
  importResources?: (
    input: AgentRuntimeOperations["attachments.import"]["input"],
  ) => Effect.Effect<AgentRuntimeOperations["attachments.import"]["output"], unknown>,
  coreWorkspace?: CoreModules["Service"]["workspace"],
) => {
  const bindings = new Map<string, Binding>();
  const titles = new Map<string, string>();
  const acceptedTexts = new Map<string, string>();
  const acceptedActors = new Map<string, "user" | "agent" | "system">();
  const publishedMessages = new Map<string, string[]>();
  const snapshots = new Map<string, AgentSnapshot>();
  const commands = new Map<string, AgentCommand>();
  const imports = new Map<string, AgentRuntimeOperations["thread.import-native"]["input"]>();
  const messageLaunches = new Map<
    string,
    NonNullable<AgentRuntimeOperations["thread.message-launch"]["output"]>
  >();
  const calls: Array<{ method: AgentRuntimeMethod; input: unknown }> = [];
  const applied: ProjectWorkspaceApplyInput[] = [];
  const receipt = new Map<string, string>();
  const actors: unknown[] = [];
  const hostInvocations: { kind: string; proof: string | null }[] = [];
  const order: string[] = [];
  const cleanups = new Map<
    string,
    {
      cleanup_id: string;
      session_id: string;
      project_id: string | null;
      runtime_id: string;
      runtime_thread_id: string;
      created_at: string;
    }
  >();
  const providers = [
    {
      instanceId: "codex",
      driver: "codex",
      enabled: true,
      installed: true,
      status: "ready",
      auth: { status: "authenticated" },
      models: [
        {
          slug: "model-a",
          name: "Model A",
          isDefault: true,
          capabilities: {
            inputModalities: ["text", "image"],
            optionDescriptors: [
              {
                id: "reasoningEffort",
                type: "select",
                options: [{ id: "medium", isDefault: true }, { id: "high" }],
              },
              {
                id: "serviceTier",
                type: "select",
                options: [{ id: "default", isDefault: true }, { id: "fast" }],
              },
            ],
          },
        },
        {
          slug: "model-b",
          name: "Model B",
          capabilities: {
            inputModalities: ["text"],
            optionDescriptors: [
              { id: "reasoningEffort", type: "select", options: [{ id: "low", isDefault: true }] },
              {
                id: "serviceTier",
                type: "select",
                options: [{ id: "default", isDefault: true }, { id: "fast" }],
              },
            ],
          },
        },
      ],
    },
    ...additionalProviders,
  ] as unknown as AgentRuntimeOperations["providers.read"]["output"];
  const state = {
    storeCoordinate: null as string | null,
    missingProjects: new Set<string>(),
    stopSettles: true,
    executionHolds: [] as import("../../shared/work-application").ExecutionHold[],
    pauseRequested: true,
    executionFences: new Set<string>(),
    archived: false,
    lifecycle: "active",
    mode: "auto",
    runtimeId: "engine",
    failMessage: false,
    questionResponseReason: null as "not_found" | "not_pending" | "unsupported" | null,
    taskOperationError: null as AgentRuntimeProcessError | null,
    messageDispatchError: null as AgentRuntimeProcessError | null,
    admitMessageRuns: false,
    holdMessages: false,
    failTitleWrite: false,
    failThreadCreate: false,
    failCodexImportBeforeCommit: false,
    nativeSession: null as ProjectSession | null,
    nativeBackendSession: null as Awaited<
      Effect.Success<ReturnType<ProjectWorkspace["Service"]["readThreadBackendSession"]>>
    >,
    failCodexImportAcknowledgment: false,
    codexModelsAvailable: true,
    nativeImportSourceHome: codexImport.expectedHome,
    nativeImportRejection: null as AgentRuntimeProcessError | null,
    antigravityVerifyRejection: null as AgentRuntimeProcessError | null,
    acpSourceFingerprint: "source-one",
    acpImported: false,
    refusedThreadReceipt: false,
    failCore: false,
    projectWorkspaceRoot: "/workspace" as string | null,
    /** A team Project's canonical remote; Core then reports no local root. */
    projectRepository: null as string | null,
    failCoreAcknowledgment: false,
    failBindingProof: false,
    missingSessionLookupError: null as CoreRuntimeError | null,
    beforeCoreRead: (_input: ProjectWorkspaceRead): Effect.Effect<void, CoreRuntimeError> =>
      Effect.void,
    archiveAfterThreadCreate: false,
    replaceBindingProof: false,
    gateDepth: 0,
    denyAgent: false,
    failDeleteAcknowledgment: false,
    failCleanupAcknowledgment: false,
    failEngineDelete: false,
    failEnginePromotionAfterCommit: false,
    failEngineArchive: false,
    generatedTitle: null as string | null,
    /** Receives what the title model was asked. */
    titleAsked: null as Deferred.Deferred<unknown> | null,
    supersededTitle: false,
    supersededArchive: false,
    rejectAttachmentImport: false,
    rollbackImmediate: true,
    rollbackFails: false,
    workLaunchPage: null as string | null,
    decisionRequestPending: true,
    automationExecutionValid: true,
    automationAssessmentDecisionId: null as string | null,
    automationAssessmentValid: true,
    sessionWorkPage: null as string | null,
    /** Core's durable record that a chat joined its Page's Workspace. */
    joinedPageWorkspace: false,
    messageReplay: null as AgentRuntimeOperations["thread.message-replay"]["output"],
    nativeReceipt: null as AgentRuntimeOperations["native-message.receipt"]["output"],
  };
  const readValue = (input: ProjectWorkspaceRead) =>
    (input.kind === "agent_session" || input.kind === "agent_authority") && state.denyAgent
      ? Effect.fail(new Error("Session is outside the admitted Project"))
      : input.kind === "agent_runtime_session_binding_by_execution" && state.failBindingProof
        ? Effect.fail(new Error("Core binding proof is unavailable"))
        : input.kind === "agent_runtime_session_binding" &&
            !bindings.has(input.session_id) &&
            state.missingSessionLookupError
          ? Effect.fail(state.missingSessionLookupError)
          : Effect.sync(() => {
              if (input.kind === "execution_holds")
                return { value: { kind: input.kind, holds: state.executionHolds } };
              if (input.kind === "decision_run") {
                const decision = applied
                  .map(({ intent }) => intent)
                  .find(
                    (intent) =>
                      intent.kind === "create_agent_runtime_session" &&
                      intent.session_id === input.session_id &&
                      intent.decision_run,
                  );
                return {
                  value: {
                    kind: input.kind,
                    decision_run:
                      decision?.kind === "create_agent_runtime_session"
                        ? decision.decision_run
                        : null,
                    pending: state.decisionRequestPending,
                  },
                };
              }
              if (input.kind === "effective_execution_hold")
                return { value: { kind: input.kind, holds: state.executionHolds } };
              if (input.kind === "agent_runtime_execution_cleanup_window")
                return {
                  value: {
                    kind: "agent_runtime_execution_cleanup_window",
                    cleanups: {
                      items: [...cleanups.values()].filter(
                        (cleanup) => cleanup.runtime_id === input.runtime_id,
                      ),
                      next_cursor: null,
                      has_more: false,
                    },
                  },
                };
              if (input.kind === "automation_assessments")
                return {
                  value: {
                    kind: "automation_assessments",
                    value: { kind: "launch_authority", valid: state.automationAssessmentValid },
                  },
                };
              if (input.kind === "session_work_page")
                return { value: { kind: "session_work_page", page_id: state.sessionWorkPage } };
              if (input.kind === "session_workspace")
                return {
                  value: {
                    kind: "session_workspace",
                    workspace: state.joinedPageWorkspace ? pageWorkspace : null,
                  },
                };
              if (input.kind === "page_work_launch")
                return {
                  value: {
                    kind: "page_work_launch",
                    launch: state.workLaunchPage
                      ? {
                          page_id: state.workLaunchPage,
                          session_id: launch.sessionId,
                          automation_decision_id: state.automationAssessmentDecisionId,
                        }
                      : null,
                  },
                };
              if (input.kind === "agent_session") {
                order.push("core.agent-session");
                return {
                  value: {
                    kind: "agent_session",
                    session: { archived: state.archived },
                    thread: null,
                  },
                };
              }
              if (input.kind === "agent_authority")
                return {
                  value: {
                    kind: "agent_authority",
                    resolution: {
                      authority: input.provenance.authority,
                      persisted: true,
                    },
                  },
                };
              if (input.kind === "project")
                return {
                  value: {
                    kind: "project",
                    project: {
                      id: input.project_id,
                      name: "Project",
                      primary_workspace_root: state.projectRepository
                        ? null
                        : state.projectWorkspaceRoot,
                      lifecycle: state.lifecycle,
                      sources: state.projectRepository
                        ? [
                            {
                              kind: "repository" as const,
                              remote: state.projectRepository,
                              order: 0,
                            },
                          ]
                        : state.projectWorkspaceRoot
                          ? [
                              {
                                kind: "directory" as const,
                                path: state.projectWorkspaceRoot,
                                order: 0,
                              },
                            ]
                          : [],
                    },
                  },
                };
              if (input.kind === "session")
                return {
                  value: {
                    kind: "session",
                    session: {
                      archived: state.archived,
                      display_title: titles.get(input.session_id) ?? "Task",
                    },
                  },
                };
              if (input.kind === "agent_runtime_session_binding")
                return {
                  value: {
                    kind: "agent_runtime_session_binding",
                    binding: bindings.get(input.session_id) ?? null,
                  },
                };
              if (input.kind === "agent_runtime_session_binding_window")
                return {
                  value: {
                    kind: "agent_runtime_session_binding_window",
                    bindings: {
                      items: [...bindings.values()].filter(
                        (binding) =>
                          binding.runtime_id === input.runtime_id &&
                          (input.scope.kind === "temporary"
                            ? binding.side_chat_source_session_id !== undefined
                            : input.scope.kind === "all" ||
                              binding.project_id === input.scope.project_id),
                      ),
                      next_cursor: null,
                      authority: { projection_revision: 1 },
                    },
                  },
                };
              if (input.kind === "agent_runtime_session_binding_by_execution") {
                return {
                  value: {
                    kind: "agent_runtime_session_binding",
                    binding: state.replaceBindingProof
                      ? {
                          ...[...bindings.values()][0]!,
                          session_id: "another-session",
                        }
                      : ([...bindings.values()].find(
                          (binding) =>
                            binding.runtime_id === input.runtime_id &&
                            binding.runtime_thread_id === input.runtime_thread_id,
                        ) ?? null),
                  },
                };
              }
              throw new Error("Unexpected Core read");
            });
  const read = (input: ProjectWorkspaceRead) =>
    state.beforeCoreRead(input).pipe(Effect.andThen(readValue(input)));
  const apply = (input: ProjectWorkspaceApplyInput) =>
    Effect.gen(function* () {
      actors.push(yield* CoreApplicationAgent);
      hostInvocations.push({
        kind: input.intent.kind === "mutate_session" ? input.intent.intent.kind : input.intent.kind,
        proof: yield* HostInvocation,
      });
      if (state.failCore) return yield* Effect.fail(new Error("Core refused Page access"));
      if (
        state.failTitleWrite &&
        input.intent.kind === "mutate_session" &&
        input.intent.intent.kind === "set_fallback_title"
      )
        return yield* Effect.fail(new Error("Core title storage unavailable"));
      if (
        input.intent.kind === "acknowledge_agent_runtime_execution_cleanup" &&
        state.failCleanupAcknowledgment
      )
        return yield* Effect.fail(new Error("Core cleanup acknowledgment unavailable"));
      const encoded = JSON.stringify(input.intent);
      const previous = receipt.get(input.operationId);
      if (previous !== undefined && previous !== encoded)
        return yield* Effect.fail(new Error("Immutable request changed"));
      if (previous !== undefined) return {};
      if (
        input.intent.kind === "mutate_session" &&
        input.intent.intent.kind === "record_agent_message"
      )
        return {};
      applied.push(input);
      receipt.set(input.operationId, encoded);
      const intent = input.intent;
      if (intent.kind === "acknowledge_decision_run_stopped") return {};
      if (intent.kind === "record_chat_delivery") return {};
      if (intent.kind === "acknowledge_agent_runtime_execution_cleanup") {
        cleanups.delete(intent.cleanup_id);
        return {};
      }
      if (intent.kind === "move_session") {
        const binding = bindings.get(intent.session_id);
        if (binding) bindings.set(intent.session_id, { ...binding, project_id: intent.project_id });
        return {};
      }
      if (intent.kind === "mutate_session" && intent.intent.kind === "set_fallback_title") {
        const current = titles.get(intent.session_id) ?? "Task";
        if (intent.intent.replaces == null || current === intent.intent.replaces)
          titles.set(intent.session_id, intent.intent.title);
        return {};
      }
      if (
        intent.kind !== "create_agent_runtime_session" &&
        intent.kind !== "adopt_native_session_execution"
      )
        throw new Error("Unexpected Core intent");
      bindings.set(intent.session_id, {
        session_id: intent.session_id,
        project_id: intent.project_id,
        runtime_id: intent.runtime_id,
        runtime_thread_id: intent.runtime_thread_id,
        launch_request_id: intent.launch_request_id,
        bound_at: "2026-10-14T00:00:00Z",
        ...(intent.kind === "create_agent_runtime_session" && intent.side_chat_source_session_id
          ? { side_chat_source_session_id: intent.side_chat_source_session_id }
          : {}),
      });
      if (intent.kind === "create_agent_runtime_session")
        titles.set(intent.session_id, intent.title);
      order.push("core.bind");
      if (state.failCoreAcknowledgment)
        return yield* Effect.fail(new Error("Core binding committed before disconnect"));
      return { outcome: { affected_session_ids: [intent.session_id] } };
    });
  const request = <M extends AgentRuntimeMethod>(
    method: M,
    input: AgentRuntimeOperations[M]["input"],
  ) =>
    Effect.gen(function* () {
      assert.equal(
        state.gateDepth,
        0,
        "A callback-capable runtime request must not retain the Project permit",
      );
      calls.push({ method, input });
      order.push(method);
      if (
        state.taskOperationError &&
        (method === "background.stop" ||
          method === "background.output" ||
          method === "tasks.cancel")
      )
        return yield* state.taskOperationError;
      if (method === "thread.goal") return { changed: true } as AgentRuntimeOperations[M]["output"];
      if (method === "thread.stop" || method === "thread.stop-host-input")
        return { stopped: true } as AgentRuntimeOperations[M]["output"];
      if (method === "background.stop") {
        const request = input as AgentRuntimeOperations["background.stop"]["input"];
        return {
          stopping: request.taskIds,
        } as AgentRuntimeOperations[M]["output"];
      }
      if (method === "background.output") {
        const request = input as AgentRuntimeOperations["background.output"]["input"];
        return (
          request.taskId === "missing"
            ? null
            : { text: "Output tail", truncated: true, totalBytes: 9000 }
        ) as AgentRuntimeOperations[M]["output"];
      }
      if (method === "tasks.cancel") {
        const request = input as AgentRuntimeOperations["tasks.cancel"]["input"];
        return {
          taskId: request.taskId,
          status: "cancelled",
        } as AgentRuntimeOperations[M]["output"];
      }
      if (method === "acp.sessions.prepareImport")
        return {
          threadId: `nodex:thread:acp-${state.acpSourceFingerprint}`,
          sourceFingerprint: state.acpSourceFingerprint,
          cwd: "/workspace",
          title: "ACP conversation",
          canLoad: true,
          canResume: false,
          imported: state.acpImported,
        } as AgentRuntimeOperations[M]["output"];
      if (method === "acp.sessions.import") {
        const request = input as AgentRuntimeOperations["acp.sessions.import"]["input"];
        state.acpImported = true;
        return { threadId: request.threadId } as AgentRuntimeOperations[M]["output"];
      }
      if (method === "providers.read")
        return (
          state.codexModelsAvailable
            ? providers
            : providers.map((provider) => ({ ...provider, models: [] }))
        ) as AgentRuntimeOperations[M]["output"];
      if (method === "antigravity.history.verify") {
        if (state.antigravityVerifyRejection)
          return yield* Effect.fail(state.antigravityVerifyRejection);
        return {} as AgentRuntimeOperations[M]["output"];
      }
      if (method === "native-imports.find") {
        const query = input as AgentRuntimeOperations["native-imports.find"]["input"];
        return {
          imports: [...imports.values()]
            .filter(
              (entry) =>
                entry.backendKind === query.backendKind &&
                entry.sourceHome === query.sourceHome &&
                query.nativeThreadIds.includes(entry.sourceNativeThreadId),
            )
            .map((entry) => ({
              sourceNativeThreadId: entry.sourceNativeThreadId,
              threadId: entry.threadId,
            })),
        } as AgentRuntimeOperations[M]["output"];
      }
      if (method === "thread.import-native") {
        if (state.nativeImportRejection) return yield* Effect.fail(state.nativeImportRejection);
        const request = input as AgentRuntimeOperations["thread.import-native"]["input"];
        if (state.failCodexImportBeforeCommit) {
          state.failCodexImportBeforeCommit = false;
          return yield* Effect.fail(new Error("Runtime stopped before importing history"));
        }
        if (!imports.has(request.commandId)) {
          imports.set(request.commandId, request);
          const imported = snapshot(request.threadId, request.threadId, request.projectId);
          snapshots.set(request.threadId, {
            ...imported,
            projection: {
              ...imported.projection,
              thread: {
                ...imported.projection.thread,
                modelSelection: request.modelSelection,
                worktreePath: request.cwd,
                interactionMode: request.interactionMode ?? "default",
                historyOrigin: "native_import",
                executionHandoff: null,
              },
            },
          });
        }
        if (state.failCodexImportAcknowledgment) {
          state.failCodexImportAcknowledgment = false;
          return yield* Effect.fail(new Error("Runtime reply lost after importing history"));
        }
        return { threadId: request.threadId } as AgentRuntimeOperations[M]["output"];
      }
      if (method === "native.prediction.clear") return null as AgentRuntimeOperations[M]["output"];
      if (method === "native-message.receipt" || method === "native-message.reserve")
        return state.nativeReceipt as AgentRuntimeOperations[M]["output"];
      if (method === "thread.message-stage") {
        const { resources, ...request } =
          input as AgentRuntimeOperations["thread.message-stage"]["input"];
        const imported = importResources
          ? yield* importResources({
              threadId: request.threadId,
              messageId: request.messageId,
              attachments: resources,
            })
          : null;
        const staged = messageLaunches.get(request.messageId) ?? {
          ...request,
          message: {
            ...request.message,
            attachments: [
              ...request.message.attachments,
              ...(imported?.attachments ?? importedFixture(resources, "staged")),
            ],
          },
        };
        messageLaunches.set(request.messageId, staged);
        return staged as AgentRuntimeOperations[M]["output"];
      }
      if (method === "thread.message-launch")
        return (messageLaunches.get((input as { messageId: string }).messageId) ??
          null) as AgentRuntimeOperations[M]["output"];
      if (method === "thread.message-replay") {
        if (state.messageReplay) return state.messageReplay as AgentRuntimeOperations[M]["output"];
        const request = input as AgentRuntimeOperations["thread.message-replay"]["input"];
        return (
          messageLaunches.has(request.messageId) && commands.has(request.commandId)
            ? {
                sequence: commands.size,
                messageId: request.messageId,
                runId: "run:launched",
                status: "running",
                delivery: "started",
              }
            : null
        ) as AgentRuntimeOperations[M]["output"];
      }
      if (method === "thread.message-admit")
        return { admitted: true } as AgentRuntimeOperations[M]["output"];
      if (method === "command.receipt") {
        const request = input as AgentRuntimeOperations["command.receipt"]["input"];
        if (imports.has(request.commandId))
          return {
            status: "accepted",
            sequence: 1,
            error: null,
          } as AgentRuntimeOperations[M]["output"];
        const admitted = commands.get(request.commandId);
        if (admitted?.type === "thread.create" && state.refusedThreadReceipt)
          return {
            status: "rejected",
            sequence: commands.size,
            error: "Model unavailable",
          } as AgentRuntimeOperations[M]["output"];
        return (
          admitted ? { status: "accepted", sequence: commands.size, error: null } : null
        ) as AgentRuntimeOperations[M]["output"];
      }
      if (method === "text.generate-structured") {
        if (state.titleAsked) yield* Deferred.succeed(state.titleAsked, input);
        return (
          state.generatedTitle === null
            ? yield* Effect.fail(new Error("No title model"))
            : { title: state.generatedTitle }
        ) as AgentRuntimeOperations[M]["output"];
      }
      if (method === "command.dispatch") {
        const { command, sideChatPromotion } =
          input as AgentRuntimeOperations["command.dispatch"]["input"];
        if (command.type === "thread.promote_side_chat") {
          const current = snapshots.get(command.threadId)!;
          if (
            current.projection.runs.some((run) =>
              ["preparing", "queued", "starting", "running", "waiting"].includes(run.status),
            )
          )
            return yield* new AgentRuntimeProcessError({
              reason: "rejected",
              engineTag: "OrchestratorDispatchError",
              message:
                "Finish the reply, queued messages and pending requests before opening this side chat as a chat.",
            });
          if (sideChatPromotion && coreWorkspace) {
            yield* coreWorkspace.apply({
              operationId: sideChatPromotion.operationId,
              intent: {
                kind: "promote_side_chat",
                session_id: sideChatPromotion.sessionId,
                request_id: sideChatPromotion.requestId,
                runtime_id: state.runtimeId,
                runtime_thread_id: command.threadId,
              },
            });
          }
          if (state.failEnginePromotionAfterCommit)
            return yield* Effect.fail(new Error("Runtime closed after the Core commit"));
          const { sideChat: _sideChat, ...thread } = current.projection.thread;
          snapshots.set(command.threadId, {
            ...current,
            projection: { ...current.projection, thread },
          });
        }
        if (command.type === "runtime-request.respond" && state.questionResponseReason)
          return yield* new AgentRuntimeProcessError({
            reason: "rejected",
            message: "The question changed during admission",
            engineTag: "OrchestratorDispatchError",
            engineReason: state.questionResponseReason,
          });
        if (command.type === "message.dispatch" && state.messageDispatchError)
          return yield* state.messageDispatchError;
        if (command.type === "thread.delete" && state.failEngineDelete)
          return yield* Effect.fail(new Error("Engine disconnected before deletion"));
        if (command.type === "thread.archive" && state.failEngineArchive)
          return yield* Effect.fail(new Error("Engine stopped before archiving"));
        if (command.type === "thread.create" && state.failThreadCreate) {
          state.failThreadCreate = false;
          return yield* Effect.fail(new Error("Process stopped after the Session was bound"));
        }
        if (command.type === "message.dispatch" && state.failMessage) {
          state.failMessage = false;
          return yield* Effect.fail(new Error("Connection closed after Thread creation"));
        }
        if (commands.has(command.commandId))
          return { sequence: commands.size } as AgentRuntimeOperations[M]["output"];
        commands.set(command.commandId, command);
        if (command.type === "thread.create") {
          order.push("engine.thread.create");
          const created = snapshot(command.threadId, command.threadId, command.projectId);
          snapshots.set(command.threadId, {
            ...created,
            projection: {
              ...created.projection,
              thread: {
                ...created.projection.thread,
                modelSelection: command.modelSelection,
                runtimeMode: command.runtimeMode,
                interactionMode: command.interactionMode,
                branch: command.branch,
                worktreePath: command.worktreePath,
                ...(command.executionLocation
                  ? { executionLocation: command.executionLocation }
                  : {}),
              },
            },
          });
          if (state.archiveAfterThreadCreate) state.lifecycle = "archived";
        }
        if (command.type === "message.dispatch") {
          order.push("engine.message.dispatch");
          if (command.dispatchMode.type === "defer_start" || state.admitMessageRuns) {
            acceptedTexts.set(JSON.stringify([command.threadId, command.messageId]), command.text);
            acceptedActors.set(
              JSON.stringify([command.threadId, command.messageId]),
              command.createdBy,
            );
            const current = snapshots.get(command.threadId)!;
            const blocked =
              state.holdMessages ||
              current.projection.runs.some((run) =>
                ["preparing", "starting", "running", "waiting"].includes(run.status),
              );
            if (!blocked)
              publishedMessages.set(command.threadId, [
                ...(publishedMessages.get(command.threadId) ?? []),
                command.messageId,
              ]);
            snapshots.set(command.threadId, {
              ...current,
              projection: {
                ...current.projection,
                runs: [
                  ...current.projection.runs,
                  {
                    id: `run:${command.messageId}`,
                    userMessageId: command.messageId,
                    status:
                      command.dispatchMode.type === "defer_start"
                        ? "preparing"
                        : blocked
                          ? "queued"
                          : "starting",
                    ordinal: current.projection.runs.length + 1,
                  } as never,
                ],
              },
            });
          }
        }
        if (command.type === "queue.resume" && state.admitMessageRuns) {
          const current = snapshots.get(command.threadId)!;
          const blocked = current.projection.runs.some((run) =>
            ["preparing", "starting", "running", "waiting"].includes(run.status),
          );
          const queued =
            !blocked &&
            current.projection.runs.find(
              (run) =>
                run.status === "queued" &&
                (command.runId === undefined || run.id === command.runId),
            );
          if (queued) {
            publishedMessages.set(command.threadId, [
              ...(publishedMessages.get(command.threadId) ?? []),
              queued.userMessageId,
            ]);
            snapshots.set(command.threadId, {
              ...current,
              projection: {
                ...current.projection,
                runs: current.projection.runs.map((run) =>
                  run.id === queued.id ? { ...run, status: "starting" } : run,
                ),
              },
            });
          }
        }
        if (
          command.type === "prepared-run.release" ||
          command.type === "prepared-run.fail" ||
          command.type === "prepared-run.retry"
        ) {
          const current = snapshots.get(command.threadId)!;
          const status =
            command.type === "prepared-run.release"
              ? "starting"
              : command.type === "prepared-run.fail"
                ? "failed"
                : "preparing";
          snapshots.set(command.threadId, {
            ...current,
            projection: {
              ...current.projection,
              runs: current.projection.runs.map((run) =>
                run.id === command.runId ? ({ ...run, status } as never) : run,
              ),
            },
          });
        }
        if (command.type === "run.interrupt" && state.stopSettles) {
          const current = snapshots.get(command.threadId)!;
          snapshots.set(command.threadId, {
            ...current,
            projection: {
              ...current.projection,
              runs: current.projection.runs.map((run) =>
                run.id === command.runId ? { ...run, status: "interrupted" as const } : run,
              ),
            },
          });
        }
        if (
          command.type === "thread.archive" ||
          command.type === "thread.unarchive" ||
          command.type === "thread.delete" ||
          command.type === "thread.metadata.update"
        ) {
          const current = snapshots.get(command.threadId);
          if (current)
            snapshots.set(command.threadId, {
              ...current,
              projection: {
                ...current.projection,
                thread: {
                  ...current.projection.thread,
                  ...(command.type === "thread.archive"
                    ? { archivedAt: "2026-10-14T00:00:00Z" }
                    : {}),
                  ...(command.type === "thread.unarchive" ? { archivedAt: null } : {}),
                  ...(command.type === "thread.delete"
                    ? { deletedAt: "2026-10-14T00:00:00Z" }
                    : {}),
                  ...(command.type === "thread.metadata.update"
                    ? {
                        ...(command.title === undefined ? {} : { title: command.title }),
                        ...(command.projectId === undefined
                          ? {}
                          : { projectId: command.projectId }),
                        ...(command.worktreePath === undefined
                          ? {}
                          : { worktreePath: command.worktreePath }),
                        ...(command.executionLocation
                          ? { executionLocation: command.executionLocation }
                          : {}),
                        ...(command.branch === undefined ? {} : { branch: command.branch }),
                      }
                    : {}),
                },
              },
            });
          if (command.type === "thread.metadata.update" && command.projectId !== undefined)
            for (const [id, child] of snapshots) {
              if (
                id === command.threadId ||
                child.projection.thread.lineage.rootThreadId !== command.threadId
              )
                continue;
              snapshots.set(id, {
                ...child,
                projection: {
                  ...child.projection,
                  thread: { ...child.projection.thread, projectId: command.projectId },
                },
              });
            }
        }
        if (command.type === "thread.fork") {
          const source = snapshots.get(command.sourceThreadId)!;
          const independent = command.rootPolicy === "independent_root";
          snapshots.set(command.targetThreadId, {
            ...source,
            projection: {
              ...source.projection,
              thread: {
                ...source.projection.thread,
                id: command.targetThreadId,
                title: command.title ?? source.projection.thread.title,
                sideChat: command.sideChat
                  ? { sourceThreadId: command.sourceThreadId, sourceRunId: null, nativeFork: false }
                  : undefined,
                capturedContext: command.sideChat ? true : undefined,
                lineage: {
                  rootThreadId: independent
                    ? command.targetThreadId
                    : source.projection.thread.lineage.rootThreadId,
                  parentThreadId: independent ? null : command.sourceThreadId,
                  relationshipToParent: independent ? null : "fork",
                },
                forkedFrom: {
                  type: "run",
                  threadId: command.sourceThreadId,
                  runId: command.sourcePoint.type === "run" ? command.sourcePoint.runId : "latest",
                },
              },
              runs: [],
            },
          });
        }
        return { sequence: commands.size } as AgentRuntimeOperations[M]["output"];
      }
      if (method === "sessions.metadata") {
        const ids = (input as AgentRuntimeOperations["sessions.metadata"]["input"]).threadIds;
        return ids
          .filter((id) => snapshots.has(id))
          .map((threadId) => ({
            threadId,
            activeRunId: null,
            itemCount: 0,
          })) as unknown as AgentRuntimeOperations[M]["output"];
      }
      if (method === "thread.execution")
        return {
          selectedRunId: null,
          runId: null,
          status: null,
          continuationPending: false,
          activeFlags: [],
          revision: "metadata",
        } as unknown as AgentRuntimeOperations[M]["output"];
      if (method === "thread.read-details")
        return {
          waitingAdmissions: [],
          runCount: 0,
          pendingRequestCount: 0,
          pendingRequests: [],
          recentRuns: [],
          nextOrdinal: null,
        } as unknown as AgentRuntimeOperations[M]["output"];
      if (method === "thread.execution-hold")
        return {
          fenced: state.executionFences.has((input as { threadId: string }).threadId),
        } as AgentRuntimeOperations[M]["output"];
      if (method === "thread.pause") {
        state.executionFences.add((input as { threadId: string }).threadId);
        return {
          status: state.pauseRequested ? "requested" : "stopped",
        } as AgentRuntimeOperations[M]["output"];
      }
      if (method === "thread.prewarm") return null as AgentRuntimeOperations[M]["output"];
      if (method === "thread.resume") {
        state.executionFences.delete((input as { threadId: string }).threadId);
        return { status: "resumed" } as AgentRuntimeOperations[M]["output"];
      }
      if (method === "thread.read") {
        const value = snapshots.get((input as { threadId: string }).threadId);
        if (!value) return null as AgentRuntimeOperations[M]["output"];
        const active = value.projection.runs.findLast((run) =>
          ["preparing", "starting", "running", "waiting"].includes(run.status),
        );
        return {
          ...value.projection.thread,
          activeRunId: active?.id ?? null,
          latestRunId: value.projection.runs.at(-1)?.id ?? null,
          status: active?.status ?? "idle",
        } as AgentRuntimeOperations[M]["output"];
      }
      if (method === "thread.fork-source") {
        const request = input as AgentRuntimeOperations["thread.fork-source"]["input"];
        const runs = snapshots.get(request.threadId)?.projection.runs ?? [];
        return (runs.findLast(
          (run) =>
            (request.runId === undefined || run.id === request.runId) &&
            ["completed", "waiting", "failed", "interrupted", "cancelled"].includes(run.status),
        )?.id ?? null) as AgentRuntimeOperations[M]["output"];
      }
      if (method === "thread.rollback") {
        const request = input as AgentRuntimeOperations["thread.rollback"]["input"];
        const current = snapshots.get(request.threadId)!;
        const run = current.projection.runs.find((run) => run.id === request.runId)!;
        const commandId = `rollback:${request.requestId}`;
        snapshots.set(request.threadId, {
          ...current,
          projection: {
            ...current.projection,
            thread: {
              ...current.projection.thread,
              ...(state.rollbackFails
                ? { rollbackFailure: { requestId: commandId, message: "Native rollback refused" } }
                : {}),
            },
            runs: current.projection.runs.map((value) =>
              value.id === run.id && state.rollbackImmediate && !state.rollbackFails
                ? { ...value, status: "rolled_back" as const }
                : value,
            ),
          },
        });
        return {
          commandId,
          userMessageId: run.userMessageId,
          sequence: 1,
        } as AgentRuntimeOperations[M]["output"];
      }
      if (method === "thread.authority") {
        const request = input as { threadId: string; runId: string };
        const run = snapshots
          .get(request.threadId)
          ?.projection.runs.find((candidate) => candidate.id === request.runId);
        return (run ? { status: run.status } : null) as AgentRuntimeOperations[M]["output"];
      }
      if (method === "store.coordinate.read")
        return { coordinate: state.storeCoordinate } as AgentRuntimeOperations[M]["output"];
      if (method === "store.coordinate.record") {
        state.storeCoordinate = (input as { coordinate: string }).coordinate;
        return { recorded: true } as AgentRuntimeOperations[M]["output"];
      }
      if (method === "execution.workspace-in-use") {
        const { path } = input as AgentRuntimeOperations["execution.workspace-in-use"]["input"];
        const inUse = [...snapshots.values()].some(
          ({ projection: { thread } }) => thread.deletedAt === null && thread.worktreePath === path,
        );
        return { inUse } as AgentRuntimeOperations[M]["output"];
      }
      if (method === "execution.roots") {
        const request = input as { cursor?: string; limit?: number };
        const roots = [...snapshots.values()]
          .map((value) => value.projection.thread)
          .filter((thread) => thread.lineage.rootThreadId === thread.id && !thread.sideChat)
          .sort((a, b) => a.id.localeCompare(b.id));
        const items = roots
          .filter((thread) => !request.cursor || thread.id > request.cursor)
          .slice(0, request.limit ?? 200);
        const last = items.at(-1);
        return {
          items: items.map((thread) => ({
            rootThreadId: thread.id,
            projectId: thread.projectId,
            title: thread.title,
            createdAt: thread.createdAt,
            deleted: thread.deletedAt !== null,
          })),
          nextCursor: last && roots.some((thread) => thread.id > last.id) ? last.id : null,
        } as AgentRuntimeOperations[M]["output"];
      }
      if (method === "execution.activity")
        return {
          snapshotSequence: 1,
          items: [...snapshots.values()].flatMap((value) => {
            const active = value.projection.runs.find((run) =>
              ["preparing", "starting", "running", "waiting"].includes(run.status),
            );
            return active
              ? [
                  {
                    rootThreadId: value.projection.thread.id,
                    status: "running",
                    activeRunId: active.id,
                    pendingRequestCount: 0,
                    backgroundTasks: [],
                    providerInstanceId: "codex",
                    model: "model-a",
                    updatedAt: "2026-10-14T00:00:00Z",
                  },
                ]
              : [];
          }),
          nextCursor: null,
        } as unknown as AgentRuntimeOperations[M]["output"];
      if (method === "run.outcome") {
        const request = input as AgentRuntimeOperations["run.outcome"]["input"];
        const run = snapshots
          .get(request.threadId)
          ?.projection.runs.find((run) => run.userMessageId === request.messageId);
        return (
          run
            ? { runId: run.id, status: run.status, completedAt: null, finalAssistantItemId: null }
            : null
        ) as AgentRuntimeOperations[M]["output"];
      }
      if (method === "thread.questions.list")
        return { requestIds: [] } as AgentRuntimeOperations[M]["output"];
      if (method === "thread.snapshot" || method === "thread.control") {
        const value = snapshots.get((input as { threadId: string }).threadId);
        if (!value) return yield* Effect.fail(new Error("Thread missing"));
        return value as AgentRuntimeOperations[M]["output"];
      }
      if (method === "thread.run-message" && state.admitMessageRuns) {
        const request = input as AgentRuntimeOperations["thread.run-message"]["input"];
        const run = snapshots
          .get(request.threadId)
          ?.projection.runs.find((value) => value.id === request.runId);
        const text =
          run && acceptedTexts.get(JSON.stringify([request.threadId, run.userMessageId]));
        return (
          text === undefined ? null : { role: "user", text }
        ) as AgentRuntimeOperations[M]["output"];
      }
      if (method === "thread.opening-request") {
        const { threadId } = input as AgentRuntimeOperations["thread.opening-request"]["input"];
        const messageId = publishedMessages.get(threadId)?.[0];
        const key = JSON.stringify([threadId, messageId]);
        const text = acceptedTexts.get(key);
        const run = snapshots
          .get(threadId)
          ?.projection.runs.find((run) => run.userMessageId === messageId);
        return (
          text === undefined
            ? null
            : {
                id: messageId,
                threadId,
                runId: run?.id,
                role: "user",
                text,
                createdBy: acceptedActors.get(key) ?? "user",
              }
        ) as AgentRuntimeOperations[M]["output"];
      }
      if (method === "thread.queued-preview") {
        const request = input as AgentRuntimeOperations["thread.queued-preview"]["input"];
        const projection = snapshots.get(request.threadId)?.projection;
        const run = projection?.runs.find(
          (run) => run.id === request.runId && run.status === "queued",
        );
        const message = projection?.messages.find((message) => message.id === run?.userMessageId);
        return (
          run && message
            ? {
                threadId: request.threadId,
                runId: run.id,
                messageId: message.id,
                text: message.text,
                images: message.attachments.filter((attachment) => attachment.type === "image"),
              }
            : null
        ) as AgentRuntimeOperations[M]["output"];
      }
      if (method === "project.close")
        return { closedBindings: 2 } as AgentRuntimeOperations[M]["output"];
      if (method === "project.roots") {
        const { projectId } = input as AgentRuntimeOperations["project.roots"]["input"];
        return {
          threadIds: [...snapshots.values()]
            .map((value) => value.projection.thread)
            .filter(
              (thread) =>
                thread.projectId === projectId && thread.id === thread.lineage.rootThreadId,
            )
            .map((thread) => thread.id),
          nextCursor: null,
        } as AgentRuntimeOperations[M]["output"];
      }
      if (method === "project.activity")
        return {
          snapshotSequence: 3,
          run: null,
          runtimeRequest: null,
          nativeBackground: null,
        } as AgentRuntimeOperations[M]["output"];
      if (method === "thread.compact") {
        const request = input as AgentRuntimeOperations["thread.compact"]["input"];
        return {
          commandId: `compact:${request.requestId}`,
          messageId: `message:${request.requestId}`,
          runId: `run:${request.requestId}`,
          sequence: 1,
        } as AgentRuntimeOperations[M]["output"];
      }
      if (method === "native-child-work.read")
        return { children: [] } as AgentRuntimeOperations[M]["output"];
      if (method === "workflow-run.read") return null as AgentRuntimeOperations[M]["output"];
      if (method === "thread.history")
        return {
          snapshotSequence: 9,
          items: [],
          nextCursor: "next",
          hasMoreHistory: true,
        } as AgentRuntimeOperations[M]["output"];
      if (method === "attachments.import") {
        const request = input as AgentRuntimeOperations["attachments.import"]["input"];
        if (importResources)
          return (yield* importResources(request)) as AgentRuntimeOperations[M]["output"];
        if (state.rejectAttachmentImport) return yield* Effect.fail(new Error("Import failed"));
        return {
          attachments: importedFixture(request.attachments, "imported"),
        } as AgentRuntimeOperations[M]["output"];
      }
      if (method === "thread.send") {
        const request = input as AgentRuntimeOperations["thread.send"]["input"];
        const thread = snapshots.get(request.threadId)?.projection.thread;
        const exceeded =
          request.modeLimit && thread
            ? exceededDispatchModeLimit(request.modeLimit, thread)
            : undefined;
        if (exceeded)
          return yield* new AgentRuntimeProcessError({
            reason: "rejected",
            message: exceeded,
            engineTag: "OrchestratorThreadAboveModeLimitError",
            engineReason: exceeded,
          });
        if (state.admitMessageRuns) {
          const current = snapshots.get(request.threadId)!;
          const existing = current.projection.runs.find(
            (run) => run.userMessageId === request.messageId,
          );
          if (!existing) {
            commands.set(request.commandId, {
              type: "message.dispatch",
              commandId: request.commandId,
              threadId: request.threadId,
              messageId: request.messageId,
              text: request.text,
              attachments: request.attachments,
              dispatchMode: {
                type: request.mode === "queue" ? "queue_after_active" : "start_immediately",
              },
              createdBy: request.createdBy,
              creationSource: request.createdBy === "agent" ? "mcp" : "web",
            });
            acceptedTexts.set(JSON.stringify([request.threadId, request.messageId]), request.text);
            acceptedActors.set(
              JSON.stringify([request.threadId, request.messageId]),
              request.createdBy,
            );
            if (request.mode !== "queue")
              publishedMessages.set(request.threadId, [
                ...(publishedMessages.get(request.threadId) ?? []),
                request.messageId,
              ]);
            snapshots.set(request.threadId, {
              ...current,
              projection: {
                ...current.projection,
                runs: [
                  ...current.projection.runs,
                  {
                    id: `run:${request.messageId}`,
                    userMessageId: request.messageId,
                    status: request.mode === "queue" ? "queued" : "starting",
                    ordinal: current.projection.runs.length + 1,
                  } as never,
                ],
              },
            });
          }
          return {
            sequence: commands.size,
            messageId: request.messageId,
            runId: existing?.id ?? `run:${request.messageId}`,
            status: request.mode === "queue" ? "queued" : "starting",
            delivery: request.mode === "queue" ? "queued" : "started",
          } as AgentRuntimeOperations[M]["output"];
        }
        return {
          sequence: commands.size,
          messageId: request.messageId,
          runId: "run:canonical-delivery",
          status: "queued",
          delivery: "queued",
        } as AgentRuntimeOperations[M]["output"];
      }
      if (method === "thread.item" || method === "thread.item.full")
        return null as AgentRuntimeOperations[M]["output"];
      if (method === "thread.attachment") return storedImage as AgentRuntimeOperations[M]["output"];
      return { id: "project" } as AgentRuntimeOperations[M]["output"];
    });
  const connection = (): AgentRuntimeApplicationConnection => ({
    identity: {
      runtimeId: state.runtimeId,
      runtimeGeneration: "process",
      schemaVersion: 1,
      databasePath: "/runtime/db",
      mcpEndpoint: "http://127.0.0.1",
      lastSequence: 0,
    },
    request,
  });
  const sessionValue = (sessionId: string): ProjectSession => {
    const binding = bindings.get(sessionId);
    return {
      id: sessionId,
      projectId: binding?.project_id ?? "project",
      archived: state.archived,
      noThreadFallbackTitle: titles.get(sessionId) ?? "Task",
      displayTitle: titles.get(sessionId) ?? "Task",
      executionRef: binding
        ? { runtimeId: binding.runtime_id, threadId: binding.runtime_thread_id }
        : null,
    } as ProjectSession;
  };
  const mutateSession = <A>(method: string, mutate: () => A) =>
    Effect.gen(function* () {
      order.push(`core.${method}`);
      if (state.failCore || state.denyAgent)
        return yield* Effect.fail(new Error("Core rejected Session mutation"));
      return { value: yield* Effect.try(mutate), apply: {} as never };
    }).pipe(Effect.mapError((cause) => new ProjectWorkspaceError({ operation: method, cause })));
  const deletedChatFolders = new Map<
    string,
    import("@nodex/core-protocol").components["schemas"]["ChatFolder"]
  >();
  const owner = make({
    ...options,
    nativeImportSourceHome:
      options.nativeImportSourceHome ??
      ((connection) =>
        Effect.sync(() => {
          assert.equal(connection.identity.runtimeId, state.runtimeId);
          order.push("codex.import-source-home");
          return state.nativeImportSourceHome;
        })),
    connect: options.connect ?? Effect.sync(connection),
    currentConnection: options.currentConnection ?? Effect.sync(connection),
    projectless: options.projectless ?? {
      engineProjectId: "profile:projectless",
      workspaceRoot: "/tasks",
      ensureWorkspaceRoot: Effect.void,
    },
  }).pipe(
    Effect.provideService(CodexGitProbe, makeGitProbe({ environment: process.env })),
    Effect.provideService(CoreModules, {
      workspace: coreWorkspace ?? { read, apply },
      automation: {
        read: () =>
          Effect.sync(() => {
            order.push("core.automation-execution");
            return {
              value: {
                kind: "automation_execution_admission",
                valid: state.automationExecutionValid,
              },
            };
          }),
      },
    } as never),
    Effect.provideService(ProjectWorkspace, {
      getProject: (id: string) =>
        Effect.succeed(
          state.missingProjects.has(id) ? null : ({ id, lifecycle: state.lifecycle } as never),
        ),
      getProjectSession: (id: string) =>
        Effect.succeed(
          state.nativeSession?.id === id && !bindings.has(id)
            ? state.nativeSession
            : sessionValue(id),
        ),
      readThreadBackendSession: (id: string) =>
        Effect.succeed(
          state.nativeBackendSession?.threadId === id ? state.nativeBackendSession : null,
        ),
      renameProjectSession: (command) =>
        mutateSession("rename", () => {
          const title = state.supersededTitle ? "Newer title" : command.payload.input.title.trim();
          titles.set(command.payload.sessionId, title);
          return sessionValue(command.payload.sessionId);
        }),
      archiveProjectSession: (command) =>
        mutateSession("archive", () => {
          state.archived = !state.supersededArchive;
          return sessionValue(command.payload.sessionId);
        }),
      unarchiveProjectSession: (command) =>
        mutateSession("unarchive", () => {
          state.archived = state.supersededArchive;
          return sessionValue(command.payload.sessionId);
        }),
      setProjectSessionPinned: (command) =>
        mutateSession("pin", () => sessionValue(command.payload.sessionId)),
      deleteProjectSession: (command) =>
        mutateSession("delete", () => {
          const binding = bindings.get(command.payload.sessionId);
          if (binding) {
            cleanups.set(command.payload.sessionId, {
              cleanup_id: command.payload.sessionId,
              session_id: command.payload.sessionId,
              project_id: binding.project_id ?? null,
              runtime_id: binding.runtime_id,
              runtime_thread_id: binding.runtime_thread_id,
              created_at: "2026-10-14T00:00:00Z",
            });
            bindings.delete(command.payload.sessionId);
          }
          if (state.failDeleteAcknowledgment)
            throw new Error("Core reply lost after committed deletion");
          return true;
        }).pipe(
          Effect.map(({ value }) => ({
            value,
            apply: {
              status: "no_op",
              observed: { commit_head: 0, store_epoch: "epoch" },
              receipt: {
                duplicate: false,
                operation_id: command.operationId,
                affected_project_ids: [],
                affected_session_ids: [command.payload.sessionId],
              },
              outcome: {
                affected_project_ids: [],
                affected_session_ids: [command.payload.sessionId],
                affected_thread_ids: [],
                deleted_chat_folders: deletedChatFolders.has(command.payload.sessionId)
                  ? [deletedChatFolders.get(command.payload.sessionId)!]
                  : [],
              },
            } satisfies import("../core-client/types").ProjectWorkspaceApplyResult,
          })),
        ),
    } satisfies Partial<ProjectWorkspace["Service"]> as unknown as ProjectWorkspace["Service"]),
    Effect.provideService(ProjectRuntimeLifecycleRuntime, {
      runExclusive: (_projectId, operation) =>
        Effect.sync(() => {
          state.gateDepth += 1;
        }).pipe(
          Effect.andThen(operation),
          Effect.ensuring(
            Effect.sync(() => {
              state.gateDepth -= 1;
            }),
          ),
        ),
    }),
    Effect.provide(NodeServices.layer),
  );
  return {
    owner,
    connection,
    bindings,
    titles,
    snapshots,
    commands,
    imports,
    calls,
    applied,
    actors,
    hostInvocations,
    order,
    state,
    cleanups,
    deletedChatFolders,
  };
};

const openReads: ReadonlyArray<{
  readonly operation: string;
  readonly method: AgentRuntimeMethod;
  readonly run: (
    owner: AgentRuntimeApplication["Service"],
    target: AgentRuntimeSessionTarget,
  ) => Effect.Effect<unknown, AgentRuntimeApplicationError>;
}> = [
  { operation: "read", method: "thread.snapshot", run: (owner, target) => owner.read(target) },
  {
    operation: "control",
    method: "thread.control",
    run: (owner, target) => owner.control({ ...target, requireActive: true }),
  },
  {
    operation: "overview",
    method: "tasks.overview",
    run: (owner, target) => owner.overview(target),
  },
  {
    operation: "resolve-target",
    method: "thread.read",
    run: (owner, target) => owner.resolveTarget(target),
  },
];

const openReadTarget = { sessionId: launch.sessionId };
const profileBusy =
  "Another Nodex is already running Agents for this Profile (pid 42, started 2026-10-15T09:00:00.000Z). Quit it and try again.";
it.effect.each([
  {
    name: "a Profile writer conflict",
    error: new AgentRuntimeSupervisorError({
      operation: "start",
      profileBusyMessage: profileBusy,
    }),
    message: profileBusy,
  },
  {
    name: "a failed start",
    error: new AgentRuntimeSupervisorError({ operation: "start" }),
    message: /^Agent execution could not start\./u,
  },
  {
    name: "paused restarts",
    error: new AgentRuntimeSupervisorError({ operation: "recovery-exhausted" }),
    message: /^Agent execution stopped unexpectedly several times/u,
  },
])("says why Agent execution is unavailable after $name", ({ error, message }) =>
  Effect.gen(function* () {
    const { owner } = setup({ connect: Effect.fail(error) });
    const runtime = yield* owner;
    for (const failure of [
      yield* runtime.catalog({ refresh: true }).pipe(Effect.flip),
      yield* runtime.read(openReadTarget).pipe(Effect.flip),
    ]) {
      if (typeof message === "string") assert.equal(failure.message, message);
      else assert.match(failure.message, message);
    }
  }),
);

const setupOpenRead = () => {
  const attempts: number[] = [];
  let connection: AgentRuntimeApplicationConnection;
  const fixture = setup({
    connect: Effect.gen(function* () {
      attempts.push(yield* Clock.currentTimeMillis);
      return connection;
    }),
  });
  connection = fixture.connection();
  fixture.bindings.set(launch.sessionId, {
    session_id: launch.sessionId,
    project_id: launch.projectId,
    runtime_id: connection.identity.runtimeId,
    runtime_thread_id: "thread:open",
    launch_request_id: launch.launchId,
    bound_at: "2026-10-14T00:00:00Z",
  });
  fixture.snapshots.set("thread:open", snapshot("thread:open"));
  return {
    ...fixture,
    attempts,
    replaceConnection: (replacement: AgentRuntimeApplicationConnection) => {
      connection = replacement;
    },
  };
};
const openReadCoreFailure = (retryable: boolean) =>
  classifyCoreOperationFailure(
    "workspace.read",
    new CoreModuleResponseError({
      code: "deadline_exceeded",
      message: "Core read failed",
      retryable,
      recovery: { kind: "none" },
    }),
  );

const transientOpenReads = openReads.flatMap((read) =>
  [
    { name: "Core", error: openReadCoreFailure(true) },
    {
      name: "HTTP 429",
      error: classifyCoreOperationFailure(
        "workspace.read",
        new CoreRateLimitError(new CoreHttpError(429, "Device request capacity reached"), 1_000),
      ),
    },
  ].map((failure) => ({ ...read, ...failure })),
);

it.effect.each(transientOpenReads)(
  "$operation retries transient $name reads after each full backoff",
  ({ run, error }) =>
    Effect.gen(function* () {
      const fixture = setupOpenRead();
      const owner = yield* fixture.owner;
      const expected = yield* run(owner, openReadTarget);
      fixture.attempts.length = 0;
      let remaining = 2;
      fixture.state.beforeCoreRead = (input) =>
        input.kind === "project" && remaining-- > 0 ? Effect.fail(error) : Effect.void;
      const reading = yield* run(owner, openReadTarget).pipe(Effect.forkScoped);
      yield* TestClock.adjust(0);
      assert.deepEqual(fixture.attempts, [0]);
      assert.equal(fixture.state.gateDepth, 0);
      yield* TestClock.adjust(749);
      assert.deepEqual(fixture.attempts, [0]);
      assert.isUndefined(reading.pollUnsafe());
      yield* TestClock.adjust(1);
      assert.deepEqual(fixture.attempts, [0, 750]);
      yield* TestClock.adjust(1499);
      assert.deepEqual(fixture.attempts, [0, 750]);
      assert.isUndefined(reading.pollUnsafe());
      yield* TestClock.adjust(1);
      assert.deepEqual(fixture.attempts, [0, 750, 2250]);
      assert.deepEqual(yield* Fiber.join(reading), expected);
    }),
);

it.effect.each(transientOpenReads)(
  "$operation stops after five attempts and preserves the $name failure",
  ({ operation, run, error }) =>
    Effect.gen(function* () {
      const fixture = setupOpenRead();
      const owner = yield* fixture.owner;
      fixture.state.beforeCoreRead = () => Effect.fail(error);
      const reading = yield* run(owner, openReadTarget).pipe(Effect.result, Effect.forkScoped);
      yield* TestClock.adjust(0);
      const expectedTimes = [0];
      for (const wait of [750, 1500, 3000, 6000]) {
        yield* TestClock.adjust(wait - 1);
        assert.deepEqual(fixture.attempts, expectedTimes);
        assert.isUndefined(reading.pollUnsafe());
        assert.equal(fixture.state.gateDepth, 0);
        yield* TestClock.adjust(1);
        expectedTimes.push(expectedTimes.at(-1)! + wait);
        assert.deepEqual(fixture.attempts, expectedTimes);
      }
      const result = yield* Fiber.join(reading);
      assert.equal(result._tag, "Failure");
      if (result._tag !== "Failure") return;
      assert.instanceOf(result.failure, AgentRuntimeApplicationError);
      assert.equal(result.failure.operation, operation);
      assert.equal(result.failure.message, "Agent operation could not be completed");
      assert.strictEqual(result.failure.cause, error);
      yield* TestClock.adjust("1 minute");
      assert.deepEqual(fixture.attempts, [0, 750, 2250, 5250, 11250]);
    }),
);

const immediateOpenReadFailures = [
  { name: "non-retryable Core", error: openReadCoreFailure(false) },
  ...(["aborted", "unknown"] as const).map((kind) => ({
    name: `Core transport ${kind}`,
    error: classifyCoreOperationFailure(
      "workspace.read",
      new CoreTransportError(kind, "response", null, undefined),
    ),
  })),
  ...(["rejected", "protocol", "start", "host-deadline"] as const).map((reason) => ({
    name: `engine ${reason}`,
    error: new AgentRuntimeProcessError({
      reason,
      message: "Engine request failed",
      cause: openReadCoreFailure(true),
    }),
  })),
  ...(["start", "recovery-exhausted"] as const).map((operation) => ({
    name: `Supervisor ${operation}`,
    error: new AgentRuntimeSupervisorError({ operation, cause: openReadCoreFailure(true) }),
  })),
];

it.effect.each(
  openReads.flatMap((read) =>
    immediateOpenReadFailures.map((failure) => ({ ...read, ...failure })),
  ),
)("$operation immediately surfaces $name failures", ({ operation, run, error }) =>
  Effect.gen(function* () {
    const fixture = setupOpenRead();
    const connection = fixture.connection();
    fixture.replaceConnection({ ...connection, request: () => Effect.fail(error) });
    const owner = yield* fixture.owner;
    const result = yield* run(owner, openReadTarget).pipe(Effect.result);
    assert.equal(result._tag, "Failure");
    if (result._tag !== "Failure") return;
    assert.equal(result.failure.operation, operation);
    assert.strictEqual(result.failure.cause, error);
    assert.deepEqual(fixture.attempts, [0]);
    assert.equal(yield* Clock.currentTimeMillis, 0);
    yield* TestClock.adjust("1 minute");
    assert.deepEqual(fixture.attempts, [0]);
  }),
);

it.effect.each(openReads)(
  "$operation immediately surfaces a definitive Session failure",
  ({ run }) =>
    Effect.gen(function* () {
      const fixture = setupOpenRead();
      const current = fixture.snapshots.get("thread:open")!;
      fixture.snapshots.set("thread:open", {
        ...current,
        projection: {
          ...current.projection,
          thread: {
            ...current.projection.thread,
            lineage: {
              rootThreadId: "thread:other",
              parentThreadId: null,
              relationshipToParent: null,
            },
          },
        },
      });
      const owner = yield* fixture.owner;
      const result = yield* run(owner, openReadTarget).pipe(Effect.result);
      assert.equal(result._tag, "Failure");
      if (result._tag !== "Failure") return;
      assert.equal(result.failure.operation, "thread");
      assert.equal(result.failure.message, "Thread does not belong to this Session");
      assert.isUndefined(result.failure.cause);
      assert.deepEqual(fixture.attempts, [0]);
      assert.equal(yield* Clock.currentTimeMillis, 0);
    }),
);

it.effect.each(
  openReads.flatMap((read) =>
    (["connection_lost", "timeout", "unreachable"] as const).map((kind) => ({ ...read, kind })),
  ),
)("$operation retries a Core transport $kind failure", ({ run, kind }) =>
  Effect.gen(function* () {
    const fixture = setupOpenRead();
    const owner = yield* fixture.owner;
    const expected = yield* run(owner, openReadTarget);
    fixture.attempts.length = 0;
    const error = classifyCoreOperationFailure(
      "workspace.read",
      new CoreTransportError(kind, "response", null, undefined),
    );
    let failed = false;
    fixture.state.beforeCoreRead = () => {
      if (failed) return Effect.void;
      failed = true;
      return Effect.fail(error);
    };
    const reading = yield* run(owner, openReadTarget).pipe(Effect.forkScoped);
    yield* TestClock.adjust(749);
    assert.deepEqual(fixture.attempts, [0]);
    yield* TestClock.adjust(1);
    assert.deepEqual(yield* Fiber.join(reading), expected);
    assert.deepEqual(fixture.attempts, [0, 750]);
  }),
);

it.effect.each(
  openReads.flatMap((read) =>
    (["closed", "pressure"] as const).map((reason) => ({ ...read, reason })),
  ),
)(
  "$operation reconnects after an engine $reason failure",
  ({ run, method: failingMethod, reason }) =>
    Effect.gen(function* () {
      const fixture = setupOpenRead();
      const owner = yield* fixture.owner;
      const expected = yield* run(owner, openReadTarget);
      fixture.attempts.length = 0;
      const original = fixture.connection();
      let originalFailures = 0;
      fixture.replaceConnection({
        ...original,
        request: (method, input) => {
          if (method !== failingMethod) return original.request(method, input);
          originalFailures += 1;
          return Effect.fail(
            new AgentRuntimeProcessError({ reason, message: "Runtime unavailable" }),
          );
        },
      });
      const reading = yield* run(owner, openReadTarget).pipe(Effect.forkScoped);
      yield* TestClock.adjust(0);
      assert.equal(originalFailures, 1);
      assert.equal(fixture.state.gateDepth, 0);
      const replacement = fixture.connection();
      const replacementCalls: AgentRuntimeMethod[] = [];
      fixture.replaceConnection({
        ...replacement,
        identity: { ...replacement.identity, runtimeGeneration: "replacement" },
        request: (method, input) => {
          replacementCalls.push(method);
          return replacement.request(method, input);
        },
      });
      yield* TestClock.adjust(749);
      assert.deepEqual(replacementCalls, []);
      yield* TestClock.adjust(1);
      assert.deepEqual(yield* Fiber.join(reading), expected);
      assert.include(replacementCalls, failingMethod);
      assert.equal(originalFailures, 1);
      assert.deepEqual(fixture.attempts, [0, 750]);
    }),
);

it.effect.each(openReads)("$operation stops retrying when interrupted during backoff", ({ run }) =>
  Effect.gen(function* () {
    const fixture = setupOpenRead();
    const owner = yield* fixture.owner;
    fixture.state.beforeCoreRead = () => Effect.fail(openReadCoreFailure(true));
    const reading = yield* run(owner, openReadTarget).pipe(Effect.forkScoped);
    yield* TestClock.adjust(749);
    assert.deepEqual(fixture.attempts, [0]);
    yield* Fiber.interrupt(reading);
    const exit = yield* Fiber.await(reading);
    assert.isTrue(Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause));
    yield* TestClock.adjust("1 minute");
    assert.deepEqual(fixture.attempts, [0]);
  }),
);

it.effect("resolves busy execution roots to their existing product Sessions without new work", () =>
  Effect.gen(function* () {
    const fixture = setup();
    const owner = yield* fixture.owner;
    const created = yield* owner.launch(launch);
    const commandCount = fixture.commands.size;
    assert.deepEqual(
      yield* owner.sessionsForThreads([created.threadId, "missing", created.threadId]),
      [{ sessionId: launch.sessionId, threadId: created.threadId }],
    );
    assert.equal(fixture.commands.size, commandCount);
  }),
);

it.effect("binds an independent imported chat before reading its history into the Runtime", () =>
  Effect.gen(function* () {
    const fixture = setup();
    const owner = yield* fixture.owner;
    const result = yield* importConversation(owner, codexImport);
    assert.equal(result.sessionId, codexImport.requestId);
    assert.equal(result.projectId, codexImport.projectId);
    assert.notEqual(result.threadId, codexImport.nativeSessionId);
    assert.equal(fixture.bindings.get(result.sessionId)?.runtime_thread_id, result.threadId);
    assert.isBelow(
      fixture.order.indexOf("codex.import-source-home"),
      fixture.order.indexOf("providers.read"),
    );
    assert.isBelow(
      fixture.order.indexOf("codex.import-source-home"),
      fixture.order.indexOf("core.bind"),
    );
    assert.isBelow(
      fixture.order.indexOf("core.bind"),
      fixture.order.indexOf("thread.import-native"),
    );
    const imported = [...fixture.imports.values()][0]!;
    assert.deepEqual(imported, {
      commandId: imported.commandId,
      threadId: result.threadId,
      projectId: "project",
      title: codexImport.title,
      backendKind: "codex",
      sourceHome: codexImport.expectedHome,
      sourceNativeThreadId: codexImport.nativeSessionId,
      modelSelection: { instanceId: "codex", model: "model-b" },
      cwd: codexImport.cwd,
      runtimeMode: DEFAULT_RUNTIME_MODE,
    });
    assert.equal(fixture.applied.length, 1);
    assert.deepEqual(fixture.applied[0]!.intent, {
      kind: "create_agent_runtime_session",
      session_id: result.sessionId,
      project_id: codexImport.projectId,
      title: codexImport.title,
      initial_page_ids: [],
      agent_selection: { instanceId: "codex", model: "model-b", effort: null },
      runtime_id: "engine",
      runtime_thread_id: result.threadId,
      launch_request_id: `native-import:${codexImport.requestId}`,
    });
    assert.deepEqual([...fixture.commands.values()], []);
    assert.isFalse(fixture.calls.some((call) => call.method === "thread.snapshot"));
  }),
);

it.effect.each(["native-session", " x ", "x", "n".repeat(1024)])(
  "connects an ACP native session after Core admission and returns the existing product Session on repeated import",
  (nativeSessionId) =>
    Effect.gen(function* () {
      const instanceId = "personal"!;
      const fixture = setup({}, [
        {
          instanceId,
          driver: "acpRegistry",
          enabled: true,
          models: [{ slug: "native-model", isDefault: true }],
        },
      ] as unknown as AgentRuntimeOperations["providers.read"]["output"]);
      const owner = yield* fixture.owner;
      const input = {
        instanceId,
        sessionId: nativeSessionId,
        requestId: "import-acp-session",
        acceptedAt: 10,
        projectId: "project",
        cwd: "/workspace",
      };
      const result = yield* owner.importAcp(input);
      for (const method of ["acp.sessions.prepareImport", "acp.sessions.import"]) {
        assert.deepInclude(fixture.calls.find((call) => call.method === method)?.input, {
          sessionId: nativeSessionId,
        });
      }
      assert.deepEqual(result, {
        sessionId: input.requestId,
        threadId: "nodex:thread:acp-source-one",
        projectId: "project",
      });
      assert.isBelow(
        fixture.order.indexOf("core.bind"),
        fixture.order.indexOf("acp.sessions.import"),
      );
      assert.equal(fixture.applied.length, 1);
      assert.deepEqual([...fixture.commands.values()], []);
      assert.deepEqual(
        yield* owner.importAcp({ ...input, requestId: "another-import-request" }),
        result,
      );
      assert.equal(fixture.applied.length, 1);
      assert.equal(
        fixture.calls.filter(({ method }) => method === "acp.sessions.import").length,
        1,
      );
    }),
);
it.effect.each(["", "n".repeat(1025)])(
  "refuses invalid native ACP identities before admission",
  (sessionId) =>
    Effect.gen(function* () {
      const fixture = setup();
      const owner = yield* fixture.owner;
      const result = yield* owner
        .importAcp({
          instanceId: "agent",
          sessionId,
          requestId: "import-acp-session",
          acceptedAt: 10,
          projectId: "project",
          cwd: "/workspace",
        })
        .pipe(Effect.result);
      assert.equal(result._tag, "Failure");
      assert.deepEqual(fixture.calls, []);
      assert.equal(fixture.applied.length, 0);
    }),
);
it.effect("refuses an ACP import request reused after its native source identity changes", () =>
  Effect.gen(function* () {
    const instanceId = "personal"!;
    const fixture = setup({}, [
      {
        instanceId,
        driver: "acpRegistry",
        enabled: true,
        models: [{ slug: "native-model", isDefault: true }],
      },
    ] as unknown as AgentRuntimeOperations["providers.read"]["output"]);
    const owner = yield* fixture.owner;
    const input = {
      instanceId,
      sessionId: "native-session",
      requestId: "import-acp-session",
      acceptedAt: 10,
      projectId: "project",
      cwd: "/workspace",
    };
    yield* owner.importAcp(input);
    fixture.state.acpSourceFingerprint = "another-home";
    fixture.state.acpImported = false;
    assert.equal((yield* Effect.result(owner.importAcp(input)))._tag, "Failure");
    assert.equal(fixture.applied.length, 1);
    assert.equal(fixture.calls.filter(({ method }) => method === "acp.sessions.import").length, 1);
  }),
);

it.effect(
  "imports Claude with its own execution Agent and recovers a completed receipt after its source profile disappears",
  () =>
    Effect.gen(function* () {
      const instanceConfigId = "personal";
      const instanceId = instanceConfigId!;
      const fixture = setup({}, [
        {
          instanceId,
          driver: "claudeAgent",
          enabled: true,
          installed: true,
          status: "ready",
          models: [{ slug: "claude-sonnet", name: "Sonnet", isDefault: true }],
        },
      ] as unknown as AgentRuntimeOperations["providers.read"]["output"]);
      fixture.state.nativeImportSourceHome = "/native/claude";
      const input = {
        ...codexImport,
        backendKind: "claude" as const,
        instanceConfigId,
        expectedHome: "/native/claude",
        model: null,
      };
      const owner = yield* fixture.owner;
      const result = yield* importConversation(owner, input);
      const imported = [...fixture.imports.values()][0]!;
      assert.equal(imported.backendKind, "claude");
      assert.equal(imported.sourceHome, "/native/claude");
      assert.deepEqual(imported.modelSelection, { instanceId, model: "claude-sonnet" });
      assert.notEqual(result.threadId, input.nativeSessionId);
      const copies = yield* owner.findNativeImports({
        backendKind: "claude",
        sourceHome: input.expectedHome,
        nativeThreadIds: [input.nativeSessionId],
      });
      assert.deepEqual(copies, [
        {
          nativeSessionId: input.nativeSessionId,
          importedSessionId: result.sessionId,
          importedThreadId: result.threadId,
        },
      ]);
      assert.deepEqual(
        yield* owner.findNativeImports({
          backendKind: "codex",
          sourceHome: input.expectedHome,
          nativeThreadIds: [input.nativeSessionId],
        }),
        [],
      );
      const calls = fixture.calls.length;
      const homeReads = fixture.order.filter((item) => item === "codex.import-source-home").length;
      fixture.state.nativeImportSourceHome = "/removed-profile";
      fixture.state.codexModelsAvailable = false;
      assert.deepEqual(yield* recoverCompletedImport(owner, input), result);
      assert.equal(
        fixture.order.filter((item) => item === "codex.import-source-home").length,
        homeReads,
      );
      assert.isFalse(
        fixture.calls
          .slice(calls)
          .some(
            (call) => call.method === "providers.read" || call.method === "thread.import-native",
          ),
      );
      assert.equal(fixture.imports.size, 1);
    }),
);

it.effect("an empty Profile can browse native sources without starting an execution process", () =>
  Effect.gen(function* () {
    let connections = 0;
    const fixture = setup({
      runtimeExists: Effect.succeed(false),
      currentConnection: Effect.succeed(null),
      connect: Effect.sync(() => {
        connections++;
        throw new Error("Cold runtime must stay cold");
      }),
    });
    const owner = yield* fixture.owner;
    assert.deepEqual(
      yield* owner.findNativeImports({
        backendKind: "claude",
        sourceHome: "/native/claude",
        nativeThreadIds: [codexImport.nativeSessionId],
      }),
      [],
    );
    assert.equal(connections, 0);
  }),
);

it.effect(
  "imports projectless history into the selected directory and an available Codex model",
  () =>
    Effect.gen(function* () {
      const fixture = setup();
      const owner = yield* fixture.owner;
      const result = yield* importConversation(owner, {
        ...codexImport,
        projectId: null,
        model: "retired-model",
      });
      const imported = [...fixture.imports.values()][0]!;
      assert.equal(result.projectId, null);
      assert.equal(fixture.bindings.get(result.sessionId)?.project_id, null);
      assert.equal(imported.projectId, "profile:projectless");
      assert.equal(imported.cwd, codexImport.cwd);
      assert.deepEqual(imported.modelSelection, { instanceId: "codex", model: "model-a" });
      assert.deepEqual([...fixture.commands.values()], []);
    }),
);

it.effect.each([true, false])(
  "respects the model switches when importing a Codex chat (default model on: %s)",
  (defaultOn) =>
    Effect.gen(function* () {
      const codex = { instanceId: "codex", driver: "codex" };
      const sourceOff = setModelOn(DEFAULT_MODEL_POLICY, codex, "model-b", false);
      const policy = setModelOn(sourceOff, codex, "model-a", defaultOn);
      const fixture = setup({
        providerCatalog: {
          lastKnown: Effect.succeed(null),
          saved: Effect.succeed(null),
          record: () => Effect.void,
          project: (providers) => Effect.succeed(projectModelPolicyCatalog(providers, policy)),
        },
      });
      const owner = yield* fixture.owner;
      const outcome = yield* submitFixtureNativeImport(
        owner,
        codexImport,
        Effect.succeed({ title: codexImport.title, model: codexImport.model }),
      );
      if (defaultOn) {
        assert.equal(outcome.kind, "imported");
        assert.deepEqual([...fixture.imports.values()][0]?.modelSelection, {
          instanceId: "codex",
          model: "model-a",
        });
        assert.deepEqual([...fixture.commands.values()], []);
        return;
      }
      assert.deepEqual(outcome, {
        kind: "not_admitted",
        message: "Turn on a model for this Agent in Settings > Agents, then try again.",
      });
      assert.equal(fixture.bindings.size, 0);
      assert.equal(fixture.imports.size, 0);
    }),
);

it.effect("Core refusal or missing Codex models admits no Runtime import", () =>
  Effect.gen(function* () {
    const refused = setup();
    refused.state.failCore = true;
    const refusedOwner = yield* refused.owner;
    yield* importConversation(refusedOwner, codexImport).pipe(Effect.flip);
    assert.equal(refused.bindings.size, 0);
    assert.equal(refused.imports.size, 0);
    assert.isFalse(refused.calls.some((call) => call.method === "thread.import-native"));
    assert.isFalse(refused.calls.some((call) => call.method === "project.upsert"));

    const unavailable = setup();
    unavailable.state.codexModelsAvailable = false;
    const unavailableOwner = yield* unavailable.owner;
    const failure = yield* importConversation(unavailableOwner, codexImport).pipe(Effect.flip);
    assert.equal(
      failure.message,
      "This Agent has no available model. Check Agent settings, then try again.",
    );
    assert.equal(unavailable.bindings.size, 0);
    assert.equal(unavailable.applied.length, 0);
    assert.equal(unavailable.imports.size, 0);
    assert.isFalse(unavailable.calls.some((call) => call.method === "thread.import-native"));
  }),
);

it.effect("resolves where a Project's work runs through the host's own workspace mapping", () =>
  Effect.gen(function* () {
    const remote = "https://github.com/acme/platform";
    const hosted = <E, R>(owner: Effect.Effect<AgentRuntimeApplication["Service"], E, R>) =>
      owner.pipe(
        Effect.provideService(HostWorkspace, {
          projectlessRoot: "/execution/tasks",
          resolve: (sources) =>
            Effect.forEach(sources, (source) =>
              source.kind === "repository" && source.remote === remote
                ? Effect.succeed("/execution/clones/platform")
                : Effect.fail(
                    new HostWorkspaceError({
                      message: "Map this repository on the Host before starting work",
                    }),
                  ),
            ),
        }),
      );
    const fixture = setup();
    fixture.state.projectRepository = remote;
    const owner = yield* hosted(fixture.owner);
    // Core has no local root for a repository source; the host's clone is where work runs.
    assert.deepEqual(yield* owner.executionWorkspace("project"), {
      available: true,
      workspaceRoot: "/execution/clones/platform",
      sourceRoots: ["/execution/clones/platform"],
    });
    assert.deepEqual(yield* owner.executionWorkspace(null), {
      available: true,
      workspaceRoot: "/tasks",
      sourceRoots: ["/tasks"],
    });

    fixture.state.projectRepository = "https://github.com/acme/unmapped";
    assert.deepEqual(yield* owner.executionWorkspace("project"), {
      available: false,
      reason: "Map this repository on the Host before starting work",
    });

    fixture.state.projectRepository = remote;
    fixture.state.lifecycle = "archived";
    for (const chat of ["new", "existing"] as const)
      assert.deepEqual(yield* owner.executionWorkspace("project", chat), {
        available: false,
        reason: "Choose an active Project to run this task",
      });

    // An existing chat keeps its own directory, so only a new one needs the Project's workspace.
    fixture.state.lifecycle = "active";
    fixture.state.projectRepository = null;
    fixture.state.projectWorkspaceRoot = null;
    assert.deepEqual(yield* owner.executionWorkspace("project", "new"), {
      available: false,
      reason: "This Project has no execution workspace",
    });
    assert.isTrue((yield* owner.executionWorkspace("project", "existing")).available);
  }),
);

it.effect("imports and continues in an explicit directory when its Project has no workspace", () =>
  Effect.gen(function* () {
    const fixture = setup();
    fixture.state.projectWorkspaceRoot = null;
    const owner = yield* fixture.owner;
    const imported = yield* importConversation(owner, codexImport);
    yield* owner.message({
      sessionId: imported.sessionId,
      message: { messageId: "continue-import", text: "Continue from this history" },
    });
    assert.equal(
      fixture.snapshots.get(imported.threadId)!.projection.thread.worktreePath,
      codexImport.cwd,
    );
    assert.isTrue(
      [...fixture.commands.values()].some((command) => command.type === "message.dispatch"),
    );
    const fresh = setup();
    fresh.state.projectWorkspaceRoot = null;
    const freshOwner = yield* fresh.owner;
    const refused = yield* freshOwner.launch(launch).pipe(Effect.flip);
    assert.equal(refused.message, "This Project has no execution workspace");
    assert.equal(fresh.bindings.size, 0);
  }),
);

it.effect(
  "recovers an uncertain import binding only when its exact durable identity is proven",
  () =>
    Effect.gen(function* () {
      const fixture = setup();
      fixture.state.failCoreAcknowledgment = true;
      fixture.state.failBindingProof = true;
      const owner = yield* fixture.owner;
      yield* importConversation(owner, codexImport).pipe(Effect.flip);
      assert.equal(fixture.bindings.size, 1);
      assert.isFalse(fixture.calls.some((call) => call.method === "thread.import-native"));
      assert.isFalse(fixture.calls.some((call) => call.method === "project.upsert"));

      fixture.state.failBindingProof = false;
      fixture.state.failCoreAcknowledgment = false;
      const recovered = yield* importConversation(owner, codexImport);
      assert.equal(
        recovered.threadId,
        fixture.bindings.get(codexImport.requestId)?.runtime_thread_id,
      );
      assert.equal(fixture.applied.length, 1);
      assert.equal(fixture.imports.size, 1);
      assert.deepEqual([...fixture.commands.values()], []);
    }),
);

it.effect("rejects another Session's proof of an uncertain import binding", () =>
  Effect.gen(function* () {
    const fixture = setup();
    fixture.state.failCoreAcknowledgment = true;
    fixture.state.replaceBindingProof = true;
    const owner = yield* fixture.owner;
    yield* importConversation(owner, codexImport).pipe(Effect.flip);
    assert.isFalse(fixture.calls.some((call) => call.method === "thread.import-native"));
    assert.deepEqual([...fixture.commands.values()], []);
  }),
);

it.effect("retries an uncertain Runtime import with the same command and one destination", () =>
  Effect.gen(function* () {
    const fixture = setup();
    fixture.state.failCodexImportAcknowledgment = true;
    const owner = yield* fixture.owner;
    yield* importConversation(owner, codexImport).pipe(Effect.flip);
    const first = [...fixture.imports.values()][0]!;
    const result = yield* importConversation(owner, codexImport);
    assert.equal(result.threadId, first.threadId);
    assert.equal(fixture.imports.size, 1);
    assert.equal(fixture.bindings.size, 1);
    assert.equal(fixture.applied.length, 1);
    assert.deepEqual(
      fixture.calls
        .filter((call) => call.method === "thread.import-native")
        .map((call) => call.input),
      [first],
    );
    assert.deepEqual([...fixture.commands.values()], []);
  }),
);

it.effect.each([
  { nativeSessionId: "01a0ae8c-a700-7571-a2bd-e305e9c63892" },
  { expectedHome: "/native/another-codex" },
  { cwd: "/another/imported-directory" },
  { backendKind: "claude" as const, instanceConfigId: "personal" },
])("refuses to reuse an import request with a different source or working folder %#", (patch) =>
  Effect.gen(function* () {
    const fixture = setup();
    const owner = yield* fixture.owner;
    yield* importConversation(owner, codexImport);
    const failure = yield* importConversation(owner, {
      ...codexImport,
      ...patch,
    } as FixtureNativeImport & { title: string; model: string | null }).pipe(Effect.flip);
    assert.equal(failure.message, "This import request already belongs to another conversation");
    assert.equal(fixture.bindings.size, 1);
    assert.equal(fixture.applied.length, 1);
    assert.equal(fixture.imports.size, 1);
    assert.equal(fixture.calls.filter((call) => call.method === "thread.import-native").length, 1);
  }),
);

it.effect("an interrupted import cannot be opened as an empty chat and remains retryable", () =>
  Effect.gen(function* () {
    const fixture = setup();
    fixture.state.failCodexImportBeforeCommit = true;
    const owner = yield* fixture.owner;
    yield* importConversation(owner, codexImport).pipe(Effect.flip);
    const failure = yield* owner.inspect({ sessionId: codexImport.requestId }).pipe(Effect.flip);
    assert.equal(failure.message, "This import was interrupted. Retry it from Conversations.");
    assert.equal(fixture.imports.size, 0);
    assert.deepEqual([...fixture.commands.values()], []);
    const result = yield* importConversation(owner, codexImport);
    assert.equal(result.threadId, fixture.bindings.get(codexImport.requestId)?.runtime_thread_id);
    assert.equal(fixture.imports.size, 1);
    assert.equal(fixture.applied.length, 1);
    assert.deepEqual([...fixture.commands.values()], []);
  }),
);

it.effect(
  "refuses a restored reader from another history home before admitting any import side effects",
  () =>
    Effect.gen(function* () {
      const fixture = setup();
      fixture.state.nativeImportSourceHome = "/profile/agent-runtime/native-history/captured-codex";
      const owner = yield* fixture.owner;
      const failure = yield* importConversation(owner, codexImport).pipe(Effect.flip);
      assert.match(failure.message, /history|home|restored/iu);
      assert.deepEqual(fixture.order, ["codex.import-source-home"]);
      assert.equal(fixture.applied.length, 0);
      assert.equal(fixture.bindings.size, 0);
      assert.equal(fixture.imports.size, 0);
      assert.equal(fixture.commands.size, 0);
      assert.deepEqual(fixture.calls, []);
    }),
);

it.effect("recovers a completed import without its source account or a current model catalog", () =>
  Effect.gen(function* () {
    const fixture = setup();
    fixture.state.failCodexImportAcknowledgment = true;
    const owner = yield* fixture.owner;
    yield* importConversation(owner, codexImport).pipe(Effect.flip);
    fixture.state.codexModelsAvailable = false;
    fixture.state.nativeImportSourceHome = "/different-or-removed-source";
    const sourceChecks = fixture.order.filter((step) => step === "codex.import-source-home").length;
    const callCount = fixture.calls.length;
    const result = yield* recoverCompletedImport(owner, codexImport);
    assert.deepEqual(result, {
      sessionId: codexImport.requestId,
      threadId: fixture.bindings.get(codexImport.requestId)!.runtime_thread_id,
      projectId: codexImport.projectId,
    });
    assert.equal(
      fixture.order.filter((step) => step === "codex.import-source-home").length,
      sourceChecks,
    );
    assert.isFalse(
      fixture.calls
        .slice(callCount)
        .some((call) => call.method === "providers.read" || call.method === "thread.import-native"),
    );
    assert.equal(fixture.applied.length, 1);
    setExecutionHold(fixture, result!.threadId, true);
    assert.equal(
      (yield* recoverCompletedImport(owner, codexImport).pipe(Effect.result))._tag,
      "Failure",
    );
    const refused = yield* recoverCompletedImport(owner, { ...codexImport, cwd: "/changed" }).pipe(
      Effect.flip,
    );
    assert.equal(refused.message, "This import request already belongs to another conversation");
  }),
);

it.effect(
  "allows deleting a failed history import while retaining other handoff lifecycle guards",
  () =>
    Effect.gen(function* () {
      const fixture = setup();
      const owner = yield* fixture.owner;
      const opened = yield* importConversation(owner, codexImport);
      const current = fixture.snapshots.get(opened.threadId)!;
      fixture.snapshots.set(opened.threadId, {
        ...current,
        projection: {
          ...current.projection,
          thread: {
            ...current.projection.thread,
            activeProviderThreadId: null,
            executionHandoff: { operationId: "native-import:pending", recoveryRequired: true },
          },
        },
      });
      const command = { operationId: "delete-import", payload: { sessionId: opened.sessionId } };
      assert.equal((yield* owner.archiveSession(command).pipe(Effect.result))._tag, "Failure");
      yield* owner.deleteSession(command);
      assert.equal(fixture.bindings.size, 0);
      assert.isNotNull(fixture.snapshots.get(opened.threadId)!.projection.thread.deletedAt);
      assert.equal(fixture.cleanups.size, 0);
    }),
);

/** Background preparation dispatches on its own fiber; yield until the command lands. */
const awaitCommand = (fixture: ReturnType<typeof setup>, type: AgentCommand["type"]) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 1_000; attempt += 1) {
      const found = [...fixture.commands.values()].find((command) => command.type === type);
      if (found) return found;
      yield* Effect.yieldNow;
    }
    return yield* Effect.die(new Error(`${type} was never dispatched`));
  });

it.effect("clears transient predictions only on an already-running connection", () =>
  Effect.gen(function* () {
    const connect = Effect.die(new Error("Prediction cleanup must not start execution"));
    const cold = setup({
      runtimeExists: Effect.succeed(true),
      currentConnection: Effect.succeed(null),
      connect,
    });
    const coldOwner = yield* cold.owner;
    yield* coldOwner.clearPredictions();
    yield* coldOwner.clearPredictions("thread:root");
    assert.deepEqual(cold.calls, []);
    const running = setup({ connect });
    const runningOwner = yield* running.owner;
    yield* runningOwner.clearPredictions("thread:root");
    yield* runningOwner.clearPredictions();
    assert.deepEqual(running.calls, [
      { method: "native.prediction.clear", input: { threadId: "thread:root" } },
      { method: "native.prediction.clear", input: {} },
    ]);
  }),
);

it.effect("creates and binds an absent product Session before dispatch and reuses its launch", () =>
  Effect.gen(function* () {
    const fixture = setup();
    fixture.state.missingSessionLookupError = coreRuntimeError({
      operation: "workspace.read",
      reason: "operation",
      retryable: false,
      cause: new CoreModuleResponseError({
        code: "not_found",
        message: "Session is unavailable in this Library",
        retryable: false,
        recovery: { kind: "none" },
      }),
    });
    const owner = yield* fixture.owner;
    const opened = yield* owner.launch(launch);
    assert.deepEqual(yield* owner.launch(launch), opened);
    assert.equal(fixture.bindings.get(launch.sessionId)?.runtime_thread_id, opened.threadId);
    assert.equal(fixture.applied.length, 1);
    assert.isBelow(
      fixture.order.indexOf("core.bind"),
      fixture.order.indexOf("engine.message.dispatch"),
    );
    assert.equal(
      [...fixture.commands.values()].filter((command) => command.type === "message.dispatch")
        .length,
      1,
    );
  }),
);

it.effect("a bound Session whose launch stopped before its Thread existed opens normally", () =>
  Effect.gen(function* () {
    const fixture = setup();
    const owner = yield* fixture.owner;
    fixture.state.failThreadCreate = true;
    assert.equal((yield* owner.launch(launch).pipe(Effect.result))._tag, "Failure");
    const bound = fixture.bindings.get(launch.sessionId)!;
    assert.isFalse(fixture.snapshots.has(bound.runtime_thread_id));
    const opened = yield* owner.read({ sessionId: launch.sessionId });
    assert.equal(opened.threadId, bound.runtime_thread_id);
    const created = [...fixture.commands.values()].find(
      (command) => command.type === "thread.create",
    );
    assert.deepEqual(created?.type === "thread.create" ? created.modelSelection : null, {
      instanceId: "codex",
      model: "model-a",
    });
    // A later send uses the same Thread; no second Session or Thread appears.
    yield* owner.message({
      sessionId: launch.sessionId,
      message: { messageId: "message:resend", text: "Build it" },
    });
    assert.equal(fixture.bindings.size, 1);
    assert.equal(
      [...fixture.commands.values()].filter((command) => command.type === "thread.create").length,
      1,
    );
  }),
);

it.effect("other binding lookup failures prevent new Session metadata and dispatch", () =>
  Effect.gen(function* () {
    const fixture = setup();
    fixture.state.missingSessionLookupError = coreRuntimeError({
      operation: "workspace.read",
      reason: "operation",
      retryable: false,
      cause: new CoreModuleResponseError({
        code: "conflict",
        message: "Execution identity changed",
        retryable: false,
        recovery: { kind: "none" },
      }),
    });
    const owner = yield* fixture.owner;
    const result = yield* owner.launch(launch).pipe(Effect.result);
    assert.equal(result._tag, "Failure");
    if (result._tag === "Failure")
      assert.equal(result.failure.cause, fixture.state.missingSessionLookupError);
    assert.equal(fixture.calls.length, 0);
    assert.equal(fixture.bindings.size, 0);
    assert.equal(fixture.applied.length, 0);
  }),
);

it.effect(
  "replaces queued presentation only after its edit receipt and exact unstarted Run proof",
  () =>
    Effect.gen(function* () {
      const replacements: unknown[] = [];
      const replaceQueuedRuntimeMessage: import("../../host/TurnPresentation").CodexTurnPresentation["Service"]["replaceQueuedRuntimeMessage"] =
        (...input) =>
          Effect.sync(() => {
            replacements.push(input);
            fixture.order.push("presentation.replace");
            return null;
          });
      const fixture = setup({
        presentation: {
          admitRuntimeMessage: () => Effect.succeed(null),
          replaceQueuedRuntimeMessage,
        } as never,
      });
      const owner = yield* fixture.owner;
      const result = yield* owner.launch(launch);
      const original = fixture.snapshots.get(result.threadId)!;
      fixture.snapshots.set(result.threadId, {
        ...original,
        projection: {
          ...original.projection,
          runs: [
            {
              id: "queued",
              userMessageId: "queued-message",
              status: "queued",
              ordinal: 2,
            } as never,
          ],
        },
      });
      const ticket = { ticketId: "018f0097-a39b-7000-8000-000000000000" };
      const edit = {
        sessionId: result.sessionId,
        threadId: result.threadId,
        action: "edit" as const,
        requestId: "edit-one",
        runId: "queued",
        presentationTicket: ticket,
        message: { messageId: "queued-message", text: "Changed" },
      };
      fixture.order.length = 0;
      yield* owner.queue(edit);
      assert.deepEqual(replacements, [[ticket, result.threadId, "queued-message", "edit-one"]]);
      assert.isBelow(
        fixture.order.indexOf("command.dispatch"),
        fixture.order.indexOf("run.outcome"),
      );
      assert.isBelow(
        fixture.order.indexOf("run.outcome"),
        fixture.order.indexOf("presentation.replace"),
      );
      fixture.snapshots.set(result.threadId, {
        ...original,
        projection: {
          ...original.projection,
          runs: [
            {
              id: "queued",
              userMessageId: "queued-message",
              status: "starting",
              ordinal: 2,
            } as never,
          ],
        },
      });
      yield* owner.queue({ ...edit, requestId: "edit-late" });
      assert.lengthOf(replacements, 1);
    }),
);

it.effect(
  "admits captured presentation on the bound engine Thread before dispatching a Session message",
  () =>
    Effect.gen(function* () {
      const admitted: Array<unknown> = [];
      const admitRuntimeMessage: import("../../host/TurnPresentation").CodexTurnPresentation["Service"]["admitRuntimeMessage"] =
        (ticket, target, threadId, messageId) =>
          Effect.sync(() => {
            fixture.order.push("presentation.admit");
            admitted.push({ ticket, target, threadId, messageId });
            return null;
          });
      const fixture = setup({
        presentation: {
          admitRuntimeMessage,
        } as never,
      });
      const owner = yield* fixture.owner;
      const ticket = { ticketId: "018f0097-a39b-7000-8000-000000000000" };
      const result = yield* owner.launch({ ...launch, presentationTicket: ticket });
      assert.deepEqual(admitted[0], {
        ticket,
        target: { kind: "session", sessionId: launch.sessionId, launchId: launch.launchId },
        threadId: result.threadId,
        messageId: launch.message.messageId,
      });
      assert.isBelow(
        fixture.order.indexOf("presentation.admit"),
        fixture.order.lastIndexOf("engine.message.dispatch"),
      );
      fixture.order.length = 0;
      yield* owner.message({
        sessionId: result.sessionId,
        threadId: result.threadId,
        presentationTicket: ticket,
        message: { messageId: "message:next", text: "Next" },
      });
      assert.deepEqual(admitted[1], {
        ticket,
        target: { kind: "thread", threadId: result.threadId },
        threadId: result.threadId,
        messageId: "message:next",
      });
      assert.isBelow(
        fixture.order.indexOf("presentation.admit"),
        fixture.order.indexOf("engine.message.dispatch"),
      );
    }),
);

it.effect(
  "binds the product Session before execution metadata and starts one execution on retry",
  () =>
    Effect.gen(function* () {
      const fixture = setup();
      const owner = yield* fixture.owner;
      fixture.state.failMessage = true;
      assert.isTrue((yield* owner.launch(launch).pipe(Effect.result))._tag === "Failure");
      const bound = fixture.bindings.get(launch.sessionId)!;
      assert.isBelow(
        fixture.order.indexOf("core.bind"),
        fixture.order.indexOf("engine.thread.create"),
      );
      assert.equal(fixture.commands.size, 1);
      const result = yield* owner.launch(launch);
      assert.equal(result.sessionId, launch.sessionId);
      assert.equal(result.threadId, bound.runtime_thread_id);
      assert.equal(fixture.applied.length, 1);
      assert.equal(fixture.commands.size, 2);
      assert.isBelow(
        fixture.order.indexOf("core.bind"),
        fixture.order.indexOf("engine.message.dispatch"),
      );
      assert.deepEqual(fixture.applied[0]!.intent, {
        kind: "create_agent_runtime_session",
        session_id: launch.sessionId,
        project_id: launch.projectId,
        title: "Task",
        initial_page_ids: launch.initialPageIds ?? [],
        agent_selection: { instanceId: "claude", model: "claude-sonnet", effort: null },
        runtime_id: "engine",
        runtime_thread_id: result.threadId,
        launch_request_id: launch.launchId,
      });
      const changed = yield* owner
        .launch({ ...launch, message: { ...launch.message, text: "Different launch" } })
        .pipe(Effect.result);
      assert.equal(changed._tag, "Success");
      assert.equal(fixture.commands.size, 2);
    }),
);

it.effect("message admission survives archive and never materializes an unbound Session", () =>
  Effect.gen(function* () {
    const fixture = setup();
    const owner = yield* fixture.owner;
    assert.equal(
      yield* owner.messageAdmission({
        sessionId: launch.sessionId,
        messageId: launch.message.messageId,
      }),
      null,
    );
    assert.equal(fixture.commands.size, 0);
    const opened = yield* owner.launch(launch);
    fixture.state.archived = true;
    const receipt = yield* owner.messageAdmission({
      sessionId: launch.sessionId,
      messageId: launch.message.messageId,
    });
    assert.equal(receipt?.status, "accepted");
    assert.equal(receipt?.threadId, opened.threadId);
    assert.equal(
      yield* owner.messageAdmission({ sessionId: launch.sessionId, messageId: "not-sent" }),
      null,
    );
    const wrongOwner = yield* owner
      .messageAdmission({
        sessionId: launch.sessionId,
        messageId: launch.message.messageId,
        expectedExecutionRef: { runtimeId: "other", threadId: opened.threadId },
      })
      .pipe(Effect.result);
    assert.equal(wrongOwner._tag, "Failure");
    fixture.bindings.set(launch.sessionId, {
      ...fixture.bindings.get(launch.sessionId)!,
      runtime_thread_id: "thread:replacement",
    });
    const frozen = yield* owner.messageAdmission({
      sessionId: launch.sessionId,
      messageId: launch.message.messageId,
      expectedExecutionRef: { runtimeId: "engine", threadId: opened.threadId },
    });
    assert.equal(frozen?.status, "accepted");
    assert.equal(frozen?.threadId, opened.threadId);
  }),
);

it.effect("a competing launch refuses admission while the original receipt stays readable", () =>
  Effect.gen(function* () {
    const fixture = setup();
    const owner = yield* fixture.owner;
    const opened = yield* owner.launch(launch);
    const before = fixture.commands.size;
    const error = yield* owner
      .launch({ ...launch, launchId: "competing-launch" })
      .pipe(Effect.flip);
    assert.isTrue(error.admissionRejected);
    assert.equal(fixture.commands.size, before);

    fixture.bindings.set(launch.sessionId, {
      ...fixture.bindings.get(launch.sessionId)!,
      launch_request_id: "replacement-launch",
      runtime_thread_id: "replacement-root",
    });
    const receipt = yield* owner.messageAdmission({
      sessionId: launch.sessionId,
      launchId: launch.launchId,
      messageId: launch.message.messageId,
    });
    assert.equal(receipt?.status, "accepted");
    assert.equal(receipt?.threadId, opened.threadId);
  }),
);

it.effect("Thread acceptance is not message acceptance, but a refused launch is final", () =>
  Effect.gen(function* () {
    const fixture = setup();
    const owner = yield* fixture.owner;
    fixture.state.failMessage = true;
    const result = yield* owner.launch(launch).pipe(Effect.result);
    assert.equal(result._tag, "Failure");
    const input = {
      sessionId: launch.sessionId,
      messageId: launch.message.messageId,
      launchId: launch.launchId,
    };
    assert.equal(yield* owner.messageAdmission(input), null);
    fixture.state.refusedThreadReceipt = true;
    const refused = yield* owner.messageAdmission(input);
    assert.equal(refused?.status, "rejected");
    assert.equal(refused?.error, "Model unavailable");
  }),
);

it.effect("control reads retain Session ownership without hydrating transcript history", () =>
  Effect.gen(function* () {
    const fixture = setup();
    const owner = yield* fixture.owner;
    const opened = yield* owner.launch(launch);
    const target = { sessionId: opened.sessionId, threadId: opened.threadId };
    yield* owner.listQuestionIds(target);
    assert.isTrue(fixture.calls.some((call) => call.method === "thread.questions.list"));
    const value = yield* owner.control(target);
    assert.equal(value.sessionId, opened.sessionId);
    assert.equal(value.threadId, opened.threadId);
    assert.deepEqual(value.waitingAdmissions, []);
    assert.isTrue(fixture.calls.some((call) => call.method === "thread.control"));
    assert.isFalse(fixture.calls.some((call) => call.method === "thread.snapshot"));
    assert.isFalse(fixture.calls.some((call) => call.method === "thread.history"));
    yield* owner.control({ ...target, runId: "queued:exact" });
    assert.deepEqual(
      fixture.calls.filter((call) => call.method === "thread.control").at(-1)!.input,
      {
        threadId: opened.threadId,
        runId: "queued:exact",
      },
    );
    fixture.snapshots.set("foreign", snapshot("foreign"));
    const before = fixture.calls.filter((call) => call.method === "thread.control").length;
    assert.equal(
      (yield* owner.control({ ...target, threadId: "foreign" }).pipe(Effect.result))._tag,
      "Failure",
    );
    assert.equal(fixture.calls.filter((call) => call.method === "thread.control").length, before);
  }),
);

it.effect("background operations route exact Session targets with stable write identities", () =>
  Effect.gen(function* () {
    let writes = 0;
    const fixture = setup({
      writing: (effect) =>
        Effect.sync(() => {
          writes += 1;
        }).pipe(Effect.andThen(effect)),
    });
    const owner = yield* fixture.owner;
    const opened = yield* owner.launch(launch);
    fixture.snapshots.set("child", snapshot("child", opened.threadId));
    const target = { sessionId: opened.sessionId };
    const child = { ...target, threadId: "child" };
    const before = writes;
    const stop = { ...target, requestId: "stop:one", taskIds: ["background:one"] };
    assert.deepEqual(yield* owner.stopBackground(stop), { stopping: ["background:one"] });
    yield* owner.stopBackground({ ...stop, threadId: opened.threadId });
    const stopChild = { ...child, requestId: stop.requestId, taskIds: ["background:child"] };
    assert.deepEqual(yield* owner.stopBackground(stopChild), { stopping: ["background:child"] });
    yield* owner.stopBackground({ ...stopChild, requestId: "stop:two" });
    const cancel = { ...child, requestId: stop.requestId, taskId: "delegated:one" };
    assert.deepEqual(yield* owner.cancelTask(cancel), {
      taskId: cancel.taskId,
      status: "cancelled",
    });
    yield* owner.cancelTask(cancel);
    assert.equal(writes, before + 6);
    assert.deepEqual(yield* owner.backgroundOutput({ ...target, taskId: "background:one" }), {
      text: "Output tail",
      truncated: true,
      totalBytes: 9000,
    });
    assert.equal(yield* owner.backgroundOutput({ ...child, taskId: "missing" }), null);
    assert.equal(writes, before + 6, "Output reads do not acquire write authority");
    const stops = fixture.calls
      .filter((call) => call.method === "background.stop")
      .map((call) => call.input as AgentRuntimeOperations["background.stop"]["input"]);
    assert.deepEqual(stops[0], {
      threadId: opened.threadId,
      taskIds: ["background:one"],
      commandId: stops[0]!.commandId,
    });
    assert.deepEqual(stops[1], stops[0]);
    assert.deepEqual(stops[2], {
      threadId: "child",
      taskIds: ["background:child"],
      commandId: stops[2]!.commandId,
    });
    assert.isNotEmpty(stops[0]!.commandId);
    assert.notEqual(stops[0]!.commandId, stops[2]!.commandId);
    assert.notEqual(stops[2]!.commandId, stops[3]!.commandId);
    const cancellations = fixture.calls
      .filter((call) => call.method === "tasks.cancel")
      .map((call) => call.input as AgentRuntimeOperations["tasks.cancel"]["input"]);
    assert.deepEqual(cancellations[0], {
      threadId: "child",
      taskId: cancel.taskId,
      commandId: cancellations[0]!.commandId,
    });
    assert.deepEqual(cancellations[1], cancellations[0]);
    assert.notEqual(cancellations[0]!.commandId, stops[2]!.commandId);
    assert.deepEqual(
      fixture.calls.filter((call) => call.method === "background.output").map((call) => call.input),
      [
        { threadId: opened.threadId, taskId: "background:one" },
        { threadId: "child", taskId: "missing" },
      ],
    );
    assert.isFalse(fixture.calls.some((call) => call.method === "thread.snapshot"));
  }),
);

it.effect(
  "task operations reject foreign Threads and revoked Session authority before routing",
  () =>
    Effect.gen(function* () {
      const fixture = setup();
      const owner = yield* fixture.owner;
      const opened = yield* owner.launch(launch);
      fixture.snapshots.set("foreign", snapshot("foreign"));
      const input = {
        sessionId: opened.sessionId,
        threadId: "foreign",
        requestId: "stop:one",
        taskId: "task:one",
        taskIds: ["task:one"],
      };
      const operations: ReadonlyArray<TaskOperation> = [
        owner.stopBackground,
        owner.backgroundOutput,
        owner.cancelTask,
      ];
      for (const operation of operations) {
        const error = yield* operation(input).pipe(Effect.flip);
        assert.instanceOf(error, AgentRuntimeApplicationError);
        assert.equal(error.message, "Thread does not belong to this Session");
        fixture.state.denyAgent = true;
        yield* operation({ ...input, threadId: opened.threadId }).pipe(
          Effect.provideService(CoreApplicationAgent, agent),
          Effect.flip,
        );
      }
      assert.isFalse(
        fixture.calls.some((call) =>
          ["background.stop", "background.output", "tasks.cancel"].includes(call.method),
        ),
      );
    }),
);

it.effect(
  "task operations reject malformed identities and expose actionable runtime failures",
  () =>
    Effect.gen(function* () {
      const fixture = setup();
      const owner = yield* fixture.owner;
      const opened = yield* owner.launch(launch);
      const input = {
        sessionId: opened.sessionId,
        requestId: "stop:one",
        taskId: "task:one",
        taskIds: ["task:one"],
      };
      const operations: ReadonlyArray<TaskOperation> = [
        owner.stopBackground,
        owner.backgroundOutput,
        owner.cancelTask,
      ];
      for (const operation of operations) {
        for (const invalid of [
          operation === owner.stopBackground ? { taskIds: [" "] } : { taskId: " " },
          { threadId: " foreign" },
          { sessionId: "" },
        ]) {
          const error = yield* operation({ ...input, ...invalid }).pipe(Effect.flip);
          assert.instanceOf(error, AgentRuntimeApplicationError);
        }
      }
      for (const taskIds of [
        undefined,
        [],
        ["same", "same"],
        Array.from({ length: 26 }, (_, i) => `task:${i}`),
      ])
        yield* owner.stopBackground({ ...input, taskIds } as never).pipe(Effect.flip);
      const writes: ReadonlyArray<TaskOperation> = [owner.stopBackground, owner.cancelTask];
      for (const operation of writes)
        yield* operation({ ...input, requestId: "" }).pipe(Effect.flip);
      assert.isFalse(
        fixture.calls.some((call) =>
          ["background.stop", "background.output", "tasks.cancel"].includes(call.method),
        ),
      );
      fixture.state.taskOperationError = new AgentRuntimeProcessError({
        reason: "rejected",
        message: "Provider connection closed",
      });
      const failures: ReadonlyArray<readonly [TaskOperation, string]> = [
        [owner.stopBackground, "Could not stop background tasks: Provider connection closed"],
        [
          owner.backgroundOutput,
          "Could not read background task output: Provider connection closed",
        ],
        [owner.cancelTask, "Could not stop delegated task: Provider connection closed"],
      ];
      for (const [operation, message] of failures) {
        const error = yield* operation(input).pipe(Effect.flip);
        assert.instanceOf(error, AgentRuntimeApplicationError);
        assert.equal(error.message, message);
        assert.equal(error.cause, fixture.state.taskOperationError);
      }
    }),
);

it.effect(
  "compaction resolves the exact Session descendant and revalidates current write authority",
  () =>
    Effect.gen(function* () {
      const fixture = setup();
      const owner = yield* fixture.owner;
      const opened = yield* owner.launch(launch);
      fixture.snapshots.set("child", snapshot("child", opened.threadId));
      const compact = { sessionId: opened.sessionId, threadId: "child", requestId: "compact:one" };
      assert.equal((yield* owner.compact(compact)).runId, "run:compact:one");
      assert.deepEqual(fixture.calls.find((call) => call.method === "thread.compact")?.input, {
        threadId: "child",
        requestId: "compact:one",
      });
      fixture.snapshots.set("foreign", snapshot("foreign"));
      assert.equal(
        (yield* owner.compact({ ...compact, threadId: "foreign" }).pipe(Effect.result))._tag,
        "Failure",
      );
      fixture.state.denyAgent = true;
      assert.equal(
        (yield* owner
          .compact(compact)
          .pipe(Effect.provideService(CoreApplicationAgent, agent), Effect.result))._tag,
        "Failure",
      );
      assert.equal(fixture.calls.filter((call) => call.method === "thread.compact").length, 1);
      assert.isFalse(fixture.calls.some((call) => call.method === "thread.snapshot"));
    }),
);

it.effect(
  "queue mutations stay within an authorized Session descendant and never hydrate history",
  () =>
    Effect.gen(function* () {
      const fixture = setup();
      const owner = yield* fixture.owner;
      const opened = yield* owner.launch(launch);
      fixture.snapshots.set("child", snapshot("child", opened.threadId));
      const target = { sessionId: opened.sessionId, threadId: "child" };
      yield* owner.queue({
        ...target,
        requestId: "reorder",
        action: "reorder",
        orderedRunIds: ["queued:a", "queued:b"],
      });
      const commands = [...fixture.commands.values()].filter(
        (command) => command.type === "queued-run.reorder",
      );
      assert.deepEqual(
        commands.map((command) =>
          command.type === "queued-run.reorder"
            ? [command.threadId, command.runId, command.beforeRunId]
            : [],
        ),
        [
          ["child", "queued:b", null],
          ["child", "queued:a", "queued:b"],
        ],
      );
      yield* owner.queueMessage({
        ...target,
        message: { messageId: "queued:message", text: "Queued" },
      });
      const queued = [...fixture.commands.values()].find(
        (command) => command.type === "message.dispatch" && command.messageId === "queued:message",
      );
      assert.equal(queued?.type, "message.dispatch");
      if (queued?.type === "message.dispatch") {
        assert.deepEqual(queued.dispatchMode, { type: "queue_after_active" });
        assert.isUndefined(queued.deliveryIntent);
      }
      fixture.state.denyAgent = true;
      const before = fixture.commands.size;
      assert.equal(
        (yield* owner
          .queue({ ...target, requestId: "cancel", action: "cancel", runId: "queued:a" })
          .pipe(Effect.provideService(CoreApplicationAgent, agent), Effect.result))._tag,
        "Failure",
      );
      assert.equal(
        (yield* owner
          .queue({
            ...target,
            requestId: "invalid-order",
            action: "reorder",
            orderedRunIds: ["queued:a", "queued:a"],
          })
          .pipe(Effect.result))._tag,
        "Failure",
      );
      assert.equal(fixture.commands.size, before);
      assert.isFalse(
        fixture.calls.some(
          (call) => call.method === "thread.snapshot" || call.method === "thread.history",
        ),
      );
      assert.isFalse(
        fixture.calls.some(
          (call) => call.method === "thread.control" || call.method === "providers.read",
        ),
      );
    }),
);

it.effect(
  "rollback observes the exact admitted message before it permits an edited submission",
  () =>
    Effect.gen(function* () {
      const fixture = setup({
        subscribeExecutionChanges: Effect.succeed(Stream.succeed(undefined)),
      });
      const owner = yield* fixture.owner;
      const opened = yield* owner.launch(launch);
      const current = fixture.snapshots.get(opened.threadId)!;
      fixture.snapshots.set(opened.threadId, {
        ...current,
        projection: {
          ...current.projection,
          runs: [
            {
              id: "run:edit",
              threadId: opened.threadId,
              userMessageId: "original-message",
              ordinal: 1,
              status: "completed",
            } as never,
          ],
        },
      });
      const target = {
        sessionId: opened.sessionId,
        requestId: "edit",
        runId: "run:edit",
        message: { messageId: "replacement", text: "edited" },
      };
      yield* owner.rewriteMessage(target);
      assert.deepEqual(fixture.calls.find((call) => call.method === "run.outcome")?.input, {
        threadId: opened.threadId,
        messageId: "original-message",
      });
      assert.isFalse(fixture.calls.some((call) => call.method === "thread.snapshot"));
      fixture.state.rollbackFails = true;
      assert.equal(
        (yield* owner.rewriteMessage({ ...target, requestId: "failed" }).pipe(Effect.result))._tag,
        "Failure",
      );
      fixture.state.denyAgent = true;
      const before = fixture.calls.filter((call) => call.method === "thread.rollback").length;
      assert.equal(
        (yield* owner
          .rewriteMessage(target)
          .pipe(Effect.provideService(CoreApplicationAgent, agent), Effect.result))._tag,
        "Failure",
      );
      assert.equal(
        fixture.calls.filter((call) => call.method === "thread.rollback").length,
        before,
      );
    }),
);

it.effect("a person's first prompt is titled once, replacing only the provisional title", () =>
  Effect.gen(function* () {
    const fixture = setup();
    fixture.state.generatedTitle = "Fix login failure";
    const owner = yield* fixture.owner;
    yield* owner
      .launch({ ...launch, modelSelection: { instanceId: "codex", model: "model-b" } })
      .pipe(Effect.provideService(HostInvocation, "short-lived-member-proof"));
    const titled = yield* Effect.gen(function* () {
      for (let attempt = 0; attempt < 50; attempt += 1) {
        const write = fixture.applied.find(
          (value) =>
            value.intent.kind === "mutate_session" &&
            value.intent.intent.kind === "set_fallback_title",
        );
        if (write) return write;
        yield* Effect.yieldNow;
      }
      return null;
    });
    assert.deepEqual(titled?.intent, {
      kind: "mutate_session",
      session_id: "session:one",
      intent: { kind: "set_fallback_title", title: "Fix login failure", replaces: "Task" },
    });
    assert.equal(
      fixture.hostInvocations.find(({ kind }) => kind === "create_agent_runtime_session")?.proof,
      "short-lived-member-proof",
    );
    assert.equal(
      fixture.hostInvocations.find(({ kind }) => kind === "set_fallback_title")?.proof,
      null,
    );
    const generation = fixture.calls.find((call) => call.method === "text.generate-structured");
    assert.deepEqual((generation?.input as { modelSelection: unknown }).modelSelection, {
      instanceId: "codex",
      model: "model-b",
      options: [{ id: "reasoningEffort", value: "low" }],
    });
  }),
);

it.effect("a held first message creates nothing, and a chat is named only by checked words", () =>
  Effect.gen(function* () {
    const secret = "sk-live-0123456789abcdef";
    const guard = { modId: "guard", name: "Key guard" };
    const hide = (text: string) => text.replaceAll(secret, "[key hidden]");
    const hid = (count: number) => ({
      changes: [{ ...guard, kind: "hid" as const, hidden: [{ label: "key", count }] }],
    });
    const fixture = setup({
      messageMods: {
        check: ({ text, parts, without }) =>
          without.includes(guard.modId)
            ? Effect.succeed({ text, parts })
            : text.includes("hold this")
              ? Effect.fail(new MessageHeld({ message: "It names Acme.", heldBy: [guard] }))
              : Effect.succeed({
                  text: hide(text),
                  parts: parts.map(hide),
                  mods: hid([text, ...parts].join().split(secret).length - 1),
                }),
      },
    });
    fixture.state.generatedTitle = "Deploy the site";
    const titleAsked = yield* Deferred.make<unknown>();
    fixture.state.titleAsked = titleAsked;
    const owner = yield* fixture.owner;
    const held = {
      ...launch,
      modelSelection: { instanceId: "codex", model: "model-b" },
      title: "Please hold this",
      message: { ...launch.message, text: "Please hold this" },
    };
    const refused = yield* owner.launch(held).pipe(Effect.flip);
    assert.deepInclude(refused, {
      message: "It names Acme.",
      held: { message: "It names Acme.", heldBy: [guard] },
      admissionRejected: true,
    });
    assert.isEmpty(fixture.applied);
    assert.isEmpty(fixture.commands);
    assert.isFalse(fixture.calls.some(({ method }) => method === "thread.message-stage"));

    // The cut that makes a title leaves half the key, which no Mod would recognize.
    const text = `${"Deploy the site. ".repeat(6)}Use ${secret} and then tell me`;
    const fs = yield* FileSystem.FileSystem;
    const source = join(yield* fs.makeTempDirectoryScoped(), "pasted.txt");
    const pasted = `token=${secret}`;
    yield* fs.writeFileString(source, pasted);
    yield* owner.launch({
      ...held,
      title: { words: text },
      // What the Runtime keeps to finish this launch after a restart.
      messageFingerprint: "a".repeat(64),
      message: { ...launch.message, text },
      resources: [
        {
          name: "pasted.txt",
          mimeType: "text/plain",
          sizeBytes: Buffer.byteLength(pasted),
          source,
          pastedText: describePastedText(pasted),
        },
      ],
    });
    assert.include(JSON.stringify(yield* Deferred.await(titleAsked)), "[key hidden]");
    for (const given of [...fixture.calls, ...fixture.commands.values(), ...fixture.applied])
      assert.notInclude(JSON.stringify(given), "sk-live");
    const staged = fixture.calls.find(({ method }) => method === "thread.message-stage");
    assert.deepInclude((staged?.input as { message: object }).message, {
      text: hide(text),
      // In the message and in the pasted text. The title repeats the message and counts for nothing.
      guarded: { mods: hid(2) },
    });
    const created = [...fixture.commands.values()].find(({ type }) => type === "thread.create");
    assert.deepInclude(created, { title: chatTitleFromWords(hide(text)) });
    // The words are checked once, so the Runtime is told not to ask again.
    const sent = [...fixture.commands.values()].find(({ type }) => type === "message.dispatch");
    assert.deepInclude(sent, { text: hide(text), guarded: { mods: hid(2) } });
    assert.deepInclude(sent?.type === "message.dispatch" ? sent.attachments[0] : undefined, {
      sizeBytes: Buffer.byteLength(hide(pasted)),
    });
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("the Runtime and Core get only checked words, whichever way a message is sent", () =>
  Effect.gen(function* () {
    const secret = "sk-live-0123456789abcdef";
    const guard = { modId: "guard", name: "Key guard" };
    const hide = (text: string) => text.replaceAll(secret, "[key hidden]");
    const fixture = setup({
      subscribeExecutionChanges: Effect.succeed(Stream.succeed(undefined)),
      messageMods: {
        check: ({ text, parts, from }) =>
          from !== "person"
            ? Effect.succeed({ text, parts })
            : text.includes("hold this")
              ? Effect.fail(new MessageHeld({ message: "It names Acme.", heldBy: [guard] }))
              : Effect.succeed({
                  text: hide(text),
                  parts: parts.map(hide),
                  mods: { changes: [{ ...guard, kind: "hid" as const }], rewriting: [guard] },
                }),
      },
    });
    const owner = yield* fixture.owner;
    const opened = yield* owner.launch(launch);
    const target = { sessionId: opened.sessionId, threadId: opened.threadId };
    const current = fixture.snapshots.get(opened.threadId)!;
    fixture.snapshots.set(opened.threadId, {
      ...current,
      projection: {
        ...current.projection,
        runs: [
          {
            id: "run:edit",
            threadId: opened.threadId,
            userMessageId: "original-message",
            ordinal: 1,
            status: "completed",
          } as never,
        ],
      },
    });
    const fs = yield* FileSystem.FileSystem;
    const source = join(yield* fs.makeTempDirectoryScoped(), "pasted.txt");
    const pasted = `token=${secret}`;
    yield* fs.writeFileString(source, pasted);
    const resources = [
      {
        name: "pasted.txt",
        mimeType: "text/plain",
        sizeBytes: Buffer.byteLength(pasted),
        source,
        pastedText: describePastedText(pasted),
      },
    ];
    const say = (messageId: string, text = `Use ${secret}`) => ({ messageId, text });
    const edit = { ...target, runId: "run:edit" };
    const ways = {
      message: (message: { messageId: string; text: string }) =>
        owner.message({ ...target, message, resources }),
      managed: (message: { messageId: string; text: string }) =>
        owner.sendMessage({ ...target, mode: "queue", message, resources }),
      queued: (message: { messageId: string; text: string }) =>
        owner.queue({
          ...edit,
          action: "edit",
          requestId: `queue:${message.messageId}`,
          message,
          resources,
        }),
      resent: (message: { messageId: string; text: string }) =>
        owner.rewriteMessage({
          ...edit,
          requestId: `rewrite:${message.messageId}`,
          message,
          resources,
        }),
    };
    for (const [way, send] of Object.entries(ways)) {
      const before = fixture.calls.length;
      const refused = yield* send(say(`${way}:held`, "Please hold this")).pipe(Effect.flip);
      assert.deepInclude(refused, { held: { message: "It names Acme.", heldBy: [guard] } });
      // Nothing was stored, and an edited message's chat was not rewound.
      assert.notIncludeMembers(
        fixture.calls.slice(before).map(({ method }) => method),
        ["attachments.import", "command.dispatch", "thread.send", "thread.rollback"],
      );
      const calls = fixture.calls.length;
      const commands = fixture.commands.size;
      yield* send(say(way));
      const given = [
        ...fixture.calls.slice(calls).map(({ input }) => input),
        ...[...fixture.commands.values()].slice(commands),
      ];
      assert.notInclude(JSON.stringify([...given, ...fixture.applied]), secret);
      assert.deepInclude(
        given.find((input) => (input as { text?: string }).text !== undefined),
        {
          text: "Use [key hidden]",
          guarded: {
            mods: {
              changes: [{ ...guard, kind: "hid" }],
              rewriting: [guard],
              checkedFrom: "person",
            },
          },
        },
        way,
      );
    }

    // Nodex puts a Page's work request together, so its words can be held but not rewritten.
    const asked: unknown[] = [];
    const work = setup({
      messageMods: {
        check: ({ text, parts, from, rewritable }) => {
          asked.push({ from, rewritable });
          return Effect.succeed({ text, parts });
        },
      },
    });
    yield* (yield* work.owner).launch({
      ...launch,
      messageOrigin: "host",
      requestedBy: "automation",
    });
    assert.deepEqual(asked[0], { from: "automation", rewritable: false });
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect.each(["snapshot", "live update", "timeout"] as const)(
  "titles a chat from its opening Run's native session (%s)",
  (source) =>
    Effect.gen(function* () {
      const readyToRead = yield* Deferred.make<void>();
      const observing = yield* Deferred.make<AgentRuntimeOperations["events.observe"]["input"]>();
      const released = yield* Deferred.make<string>();
      const notifications = yield* Queue.unbounded<AgentRuntimeProcessDelivery>();
      let fixture: ReturnType<typeof setup>;
      fixture = setup(
        {
          connect: Effect.sync((): AgentRuntimeApplicationConnection => {
            const connection = fixture.connection();
            return {
              ...connection,
              subscribeNotifications: Effect.succeed(Stream.fromQueue(notifications)),
              request: <M extends AgentRuntimeMethod>(
                method: M,
                input: AgentRuntimeOperations[M]["input"],
              ) =>
                Effect.gen(function* () {
                  if (method === "run.outcome") yield* Deferred.await(readyToRead);
                  if (method === "events.observe") {
                    const request = input as AgentRuntimeOperations["events.observe"]["input"];
                    yield* Deferred.succeed(observing, request);
                    return {
                      subscribed: true,
                      subscriptionId: "title",
                      afterSequence: request.afterSequence ?? 0,
                    } as AgentRuntimeOperations[M]["output"];
                  }
                  if (method === "events.unobserve") {
                    const request = input as AgentRuntimeOperations["events.unobserve"]["input"];
                    yield* Deferred.succeed(released, request.subscriptionId);
                    return { unsubscribed: true } as AgentRuntimeOperations[M]["output"];
                  }
                  return yield* connection.request(method, input);
                }),
            };
          }),
        },
        [
          agentRuntimeProviderFixture({
            instanceId: "antigravity",
            driver: "acpRegistry",
            supportsTextGeneration: false,
            models: [
              {
                slug: "gemini-flash",
                name: "Gemini Flash",
                isDefault: true,
                isCustom: false,
                capabilities: null,
              },
            ],
          }),
        ],
      );
      fixture.state.admitMessageRuns = true;
      fixture.state.codexModelsAvailable = false;
      const owner = yield* fixture.owner;
      const { threadId, sessionId } = yield* owner.launch({
        ...launch,
        modelSelection: { instanceId: "antigravity", model: "gemini-flash" },
      });
      const title = "Run the smoke test";
      const root = agentRuntimeRow("providerThreads", {
        id: "provider:root",
        appThreadId: threadId,
        ownerNodeId: null,
        lastRunOrdinal: 1,
        nativeMetadata: { title },
      });
      const bindRoot = () => {
        const current = fixture.snapshots.get(threadId)!;
        fixture.snapshots.set(threadId, {
          ...current,
          projection: {
            ...current.projection,
            runs: current.projection.runs.map((run) => ({ ...run, providerThreadId: root.id })),
            providerThreads: [root],
          },
        });
      };
      if (source === "snapshot") bindRoot();
      yield* Deferred.succeed(readyToRead, undefined);

      if (source !== "snapshot") {
        assert.deepEqual(yield* Deferred.await(observing), {
          threadId,
          afterSequence: 0,
          eventTypes: ["provider-thread.updated"],
        });
        if (source === "live update") {
          bindRoot();
          const updates = [
            { ...root, nativeMetadata: { title: "  " } },
            { ...root, lastRunOrdinal: 2, nativeMetadata: { title: "Later reply" } },
            { ...root, id: "provider:other", nativeMetadata: { title: "Different native thread" } },
            root,
            { ...root, nativeMetadata: { title: "Second title" } },
          ];
          yield* Queue.offerAll(
            notifications,
            updates.map((payload, index): AgentRuntimeProcessDelivery => ({
              delivery: index + 1,
              notification: {
                type: "event",
                subscriptionId: "title",
                event: {
                  sequence: index + 1,
                  commandId: null,
                  event: {
                    id: `event:${index}`,
                    threadId,
                    type: "provider-thread.updated",
                    payload,
                    occurredAt: "2026-10-14T00:00:00Z",
                  },
                },
              },
            })),
          );
        } else {
          yield* TestClock.adjust("2 minutes");
        }
        assert.equal(yield* Deferred.await(released), "title");
      }
      yield* TestClock.adjust(0);
      assert.equal(fixture.titles.get(sessionId), source === "timeout" ? launch.title : title);
      assert.isFalse(fixture.calls.some((call) => call.method === "text.generate-structured"));
    }),
);

it.effect(
  "Core alone owns titles while archive reaches the engine gate and is repaired after a failure",
  () =>
    Effect.gen(function* () {
      const fixture = setup();
      const owner = yield* fixture.owner;
      const opened = yield* owner.launch(launch);
      const titleBefore = fixture.snapshots.get(opened.threadId)!.projection.thread.title;
      const dispatched = fixture.commands.size;
      yield* owner.renameSession({
        operationId: "rename",
        payload: { sessionId: opened.sessionId, input: { title: "Renamed" } },
      });
      assert.include(fixture.order, "core.rename");
      assert.equal(fixture.commands.size, dispatched);
      assert.equal(fixture.snapshots.get(opened.threadId)!.projection.thread.title, titleBefore);
      const archive = { operationId: "archive", payload: { sessionId: opened.sessionId } };
      yield* owner.archiveSession(archive);
      assert.isNotNull(fixture.snapshots.get(opened.threadId)!.projection.thread.archivedAt);
      yield* owner.unarchiveSession({ ...archive, operationId: "unarchive" });
      assert.isNull(fixture.snapshots.get(opened.threadId)!.projection.thread.archivedAt);
      fixture.state.supersededArchive = true;
      const settled = fixture.commands.size;
      yield* owner.archiveSession({ ...archive, operationId: "old-archive" });
      assert.equal(fixture.commands.size, settled);
      fixture.state.supersededArchive = false;
      fixture.state.failEngineArchive = true;
      const failed = yield* owner
        .archiveSession({ ...archive, operationId: "archive-again" })
        .pipe(Effect.result);
      assert.equal(failed._tag, "Failure");
      if (failed._tag === "Failure")
        assert.equal(failed.failure.committedOperationId, "archive-again");
      assert.isTrue(fixture.state.archived);
      assert.isNull(fixture.snapshots.get(opened.threadId)!.projection.thread.archivedAt);
      fixture.state.failEngineArchive = false;
      // A background continuation keeps the root live; the next engine start closes the gap.
      const live = fixture.snapshots.get(opened.threadId)!;
      fixture.snapshots.set(opened.threadId, {
        ...live,
        projection: {
          ...live.projection,
          runs: [{ id: "background", threadId: opened.threadId, status: "waiting" }] as never,
        },
      });
      yield* owner.reconcileLiveExecutions();
      assert.isNotNull(fixture.snapshots.get(opened.threadId)!.projection.thread.archivedAt);
      assert.isFalse(
        fixture.calls.some(
          ({ method }) => method === "thread.snapshot" || method === "thread.history",
        ),
      );
    }),
);

it.effect(
  "Core refusal prevents execution changes and draft deletion keeps an unused runtime cold",
  () =>
    Effect.gen(function* () {
      const fixture = setup({ runtimeExists: Effect.succeed(false) });
      const owner = yield* fixture.owner;
      const target = { operationId: "delete", payload: { sessionId: "draft" } };
      fixture.state.failCore = true;
      assert.equal((yield* owner.deleteSession(target).pipe(Effect.result))._tag, "Failure");
      fixture.state.failCore = false;
      yield* owner.deleteSession(target);
      assert.deepEqual(fixture.calls, []);
      assert.equal(fixture.cleanups.size, 0);
    }),
);

it.effect.each([true, false])(
  "deletion cleans an empty folder only when Runtime execution released it (fork: %s)",
  (forked) =>
    Effect.gen(function* () {
      const directory = "/tasks/shared";
      const cleaned: string[] = [];
      const f = setup({
        cleanDeletedChatFolders: (folders) =>
          Effect.sync(() => {
            cleaned.push(...folders.map((folder) => folder.path));
          }),
      });
      const owner = yield* f.owner;
      const source = yield* owner.launch({ ...launch, projectId: null, worktreePath: directory });
      if (forked) {
        const snapshot = f.snapshots.get(source.threadId)!;
        f.snapshots.set(source.threadId, {
          ...snapshot,
          projection: {
            ...snapshot.projection,
            runs: [{ id: "run:source", ordinal: 1, status: "completed" } as never],
          },
        });
        yield* owner.fork({
          source: { sessionId: source.sessionId },
          sessionId: "session:fork",
          requestId: "fork:request",
          acceptedAt: launch.acceptedAt,
          environment: "same-directory",
        });
      }
      f.deletedChatFolders.set(source.sessionId, {
        execution_host_id: "local",
        path: directory,
        origin: "generated",
      });
      yield* owner.deleteSession({
        operationId: "delete",
        payload: { sessionId: source.sessionId },
      });
      assert.deepEqual(cleaned, forked ? [] : [directory]);
    }),
);

it.effect("listing models while execution is stopped never starts it; refresh always does", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const declared = { identity: "declared", running: false };
    const providerCatalog = yield* makeProviderCatalog({
      home: yield* fs.makeTempDirectoryScoped({ prefix: "nodex-catalog-" }),
      identity: Effect.sync(() => declared.identity),
      running: Effect.sync(() => declared.running),
    });
    const fixture = setup({ providerCatalog });
    const owner = yield* fixture.owner;
    const reads = () => fixture.calls.filter((call) => call.method === "providers.read").length;
    // Nothing was kept yet, so the first listing reads live and keeps the result.
    const live = yield* owner.catalog();
    assert.equal(reads(), 1);
    assert.deepEqual(yield* owner.catalog(), live);
    assert.equal(reads(), 1);
    yield* owner.catalog({ refresh: true });
    assert.equal(reads(), 2);
    declared.running = true;
    yield* owner.catalog();
    assert.equal(reads(), 3);
    declared.running = false;
    // Changed provider settings are listed live once, then kept again.
    declared.identity = "changed";
    yield* owner.catalog();
    yield* owner.catalog();
    assert.equal(reads(), 4);
    // A read of named Agents answers from what was kept, narrowed to them.
    const kept = live[0]!.instanceId;
    assert.deepEqual(
      (yield* owner.catalog({ instanceIds: [kept] })).map((provider) => provider.instanceId),
      [kept],
    );
    assert.equal(reads(), 4);
    // Live, it reaches the process and never stands in for the whole catalog.
    declared.running = true;
    yield* owner.catalog({ instanceIds: [kept] });
    assert.equal(reads(), 5);
    declared.running = false;
    assert.deepEqual(yield* owner.catalog(), live);
    assert.equal(reads(), 5);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("usage observers read the known catalog without ever starting execution", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const declared = { identity: "declared", running: false };
    const providerCatalog = yield* makeProviderCatalog({
      home: yield* fs.makeTempDirectoryScoped({ prefix: "nodex-catalog-" }),
      identity: Effect.sync(() => declared.identity),
      running: Effect.sync(() => declared.running),
    });
    const fixture = setup({
      providerCatalog,
      whileRunning: (effect) => (declared.running ? effect : Effect.succeed(null)),
    });
    const owner = yield* fixture.owner;
    const reads = () => fixture.calls.filter((call) => call.method === "providers.read").length;
    // Stopped with nothing kept: nothing is known, and nothing is started to find out.
    assert.isNull(yield* owner.knownCatalog());
    assert.equal(reads(), 0);
    // Running: the live answer is served and kept for later stopped reads.
    declared.running = true;
    const live = yield* owner.knownCatalog();
    assert.equal(reads(), 1);
    declared.running = false;
    assert.deepEqual(yield* owner.knownCatalog(), live);
    assert.equal(reads(), 1);
    // A changed provider declaration makes the kept copy unknown again.
    declared.identity = "changed";
    assert.isNull(yield* owner.knownCatalog());
    assert.equal(reads(), 1);
    // A check of named Agents reaches only a running process and never replaces the kept copy.
    const first = live?.[0];
    if (!first) throw new Error("Expected a live catalog");
    const named = { instanceIds: [first.instanceId], refresh: true };
    assert.isNull(yield* owner.catalogWhileRunning(named));
    assert.equal(reads(), 1);
    declared.running = true;
    yield* owner.catalogWhileRunning(named);
    assert.deepEqual(fixture.calls.at(-1), { method: "providers.read", input: named });
    declared.identity = "declared";
    declared.running = false;
    assert.deepEqual(yield* owner.knownCatalog(), live);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "accepted Session deletion retains durable cleanup on disconnect and restart settles it once",
  () =>
    Effect.gen(function* () {
      const fixture = setup();
      const owner = yield* fixture.owner;
      const opened = yield* owner.launch(launch);
      fixture.state.failEngineDelete = true;
      const failed = yield* owner
        .deleteSession({ operationId: "delete", payload: { sessionId: opened.sessionId } })
        .pipe(Effect.result);
      assert.equal(failed._tag, "Failure");
      if (failed._tag === "Failure") assert.equal(failed.failure.committedOperationId, "delete");
      assert.equal(fixture.bindings.size, 0);
      assert.equal(fixture.cleanups.size, 1);
      fixture.state.failEngineDelete = false;
      fixture.state.failCleanupAcknowledgment = true;
      assert.equal((yield* owner.cleanupDeletedSessions.pipe(Effect.result))._tag, "Failure");
      assert.isNotNull(fixture.snapshots.get(opened.threadId)!.projection.thread.deletedAt);
      assert.equal(fixture.cleanups.size, 1);
      const deleted = [...fixture.commands.values()].filter(
        (command) => command.type === "thread.delete",
      );
      fixture.state.failCleanupAcknowledgment = false;
      assert.deepEqual(yield* owner.cleanupDeletedSessions, { completed: 1 });
      assert.deepEqual(yield* owner.cleanupDeletedSessions, { completed: 0 });
      assert.equal(fixture.cleanups.size, 0);
      assert.equal(
        [...fixture.commands.values()].filter((command) => command.type === "thread.delete").length,
        deleted.length,
      );
    }),
);

it.effect(
  "an unknown Core deletion reply never dispatches before durable cleanup is recovered",
  () =>
    Effect.gen(function* () {
      const fixture = setup();
      const owner = yield* fixture.owner;
      const opened = yield* owner.launch(launch);
      fixture.state.failDeleteAcknowledgment = true;
      const before = fixture.commands.size;
      const failed = yield* owner
        .deleteSession({ operationId: "delete", payload: { sessionId: opened.sessionId } })
        .pipe(Effect.result);
      assert.equal(failed._tag, "Failure");
      if (failed._tag === "Failure") assert.isUndefined(failed.failure.committedOperationId);
      assert.equal(fixture.commands.size, before);
      assert.equal(fixture.cleanups.size, 1);
      fixture.state.failDeleteAcknowledgment = false;
      assert.deepEqual(yield* owner.cleanupDeletedSessions, { completed: 1 });
    }),
);

it.effect("Core Page refusal and Project lifecycle changes prevent execution admission", () =>
  Effect.gen(function* () {
    const fixture = setup();
    const owner = yield* fixture.owner;
    fixture.state.failCore = true;
    assert.equal((yield* owner.launch(launch).pipe(Effect.result))._tag, "Failure");
    assert.equal(fixture.bindings.size, 0);
    // A Session Core refuses never gains execution metadata or a workspace.
    assert.deepEqual([...fixture.commands.values()], []);
    fixture.state.failCore = false;
    yield* owner.launch(launch);
    const before = fixture.commands.size;
    fixture.state.lifecycle = "archived";
    assert.equal(
      (yield* owner
        .message({ sessionId: launch.sessionId, message: { messageId: "next", text: "Continue" } })
        .pipe(Effect.result))._tag,
      "Failure",
    );
    assert.equal(fixture.commands.size, before);
    // Read-only history and Stop remain available when the Project stops admitting work.
    yield* owner.history({ sessionId: launch.sessionId, cursor: "opaque" });
  }),
);

it.effect(
  "an uncertain Core commit is reconciled only from the exact immutable execution binding",
  () =>
    Effect.gen(function* () {
      const fixture = setup();
      const owner = yield* fixture.owner;
      fixture.state.failCoreAcknowledgment = true;
      const result = yield* owner.launch(launch);
      assert.equal(result.threadId, fixture.bindings.get(launch.sessionId)!.runtime_thread_id);
      assert.equal(fixture.commands.size, 2);
      assert.equal(fixture.applied.length, 1);
      assert.isBelow(
        fixture.order.indexOf("core.bind"),
        fixture.order.indexOf("engine.message.dispatch"),
      );
    }),
);

it.effect("another Session's execution binding cannot acknowledge a failed launch", () =>
  Effect.gen(function* () {
    const fixture = setup();
    const owner = yield* fixture.owner;
    fixture.state.failCoreAcknowledgment = true;
    fixture.state.replaceBindingProof = true;
    assert.equal((yield* owner.launch(launch).pipe(Effect.result))._tag, "Failure");
    assert.deepEqual([...fixture.commands.values()], []);
  }),
);

it.effect(
  "an unproven Core binding admits no workspace or execution until the same request succeeds",
  () =>
    Effect.gen(function* () {
      const events: string[] = [];
      const fixture = setup({
        prepareWorkspace: () =>
          Effect.succeed({
            location: {
              cwd: "/worktrees/uncertain",
              workspaceRoots: ["/worktrees/uncertain"],
              managedWorktreePath: "/worktrees/uncertain",
              projectlessOutputDirectory: null,
              projectlessWorkspaceBrowserRoot: null,
            },
            retain: Effect.sync(() => {
              events.push("retain");
            }),
            attach: (threadId) =>
              Effect.sync(() => {
                events.push(`attach:${threadId}`);
              }),
          }),
      });
      const owner = yield* fixture.owner;
      fixture.state.failCoreAcknowledgment = true;
      fixture.state.failBindingProof = true;
      const input = { ...launch, runInTarget: "newWorktree" as const };
      assert.equal((yield* owner.launch(input).pipe(Effect.result))._tag, "Failure");
      assert.deepEqual(events, []);
      assert.deepEqual([...fixture.commands.values()], []);
      fixture.state.failBindingProof = false;
      fixture.state.failCoreAcknowledgment = false;
      const result = yield* owner.launch(input);
      assert.equal(result.threadId, fixture.bindings.get(launch.sessionId)!.runtime_thread_id);
      assert.equal(fixture.applied.length, 1);
      yield* awaitCommand(fixture, "prepared-run.release");
      assert.deepEqual(events, [`attach:${result.threadId}`]);
      assert.isFalse(fixture.calls.some((call) => call.method === "thread.snapshot"));
    }),
);

it.effect("a Project archived while its launch is in flight admits no Run", () =>
  Effect.gen(function* () {
    const fixture = setup();
    const owner = yield* fixture.owner;
    fixture.state.archiveAfterThreadCreate = true;
    assert.equal((yield* owner.launch(launch).pipe(Effect.result))._tag, "Failure");
    // The bound Session keeps its deterministic Thread; nothing executes in an archived Project.
    assert.equal(fixture.bindings.size, 1);
    assert.deepEqual(
      [...fixture.commands.values()].map((command) => command.type),
      ["thread.create"],
    );
  }),
);

it.effect(
  "rejects another runtime and unrelated execution roots while allowing mutable Project routing",
  () =>
    Effect.gen(function* () {
      const fixture = setup();
      const owner = yield* fixture.owner;
      const result = yield* owner.launch(launch);
      const child = snapshot("child", result.threadId);
      fixture.snapshots.set("child", {
        ...child,
        projection: {
          ...child.projection,
          thread: { ...child.projection.thread, workflowRun: true },
        },
      });
      assert.isTrue(
        (yield* owner.inspect({ sessionId: launch.sessionId, threadId: "child" })).thread
          .workflowRun,
      );
      assert.equal(
        (yield* owner.read({ sessionId: launch.sessionId, threadId: "child" })).threadId,
        "child",
      );
      fixture.snapshots.set("foreign", snapshot("foreign", result.threadId, "other-project"));
      fixture.snapshots.set("unrelated", snapshot("unrelated", "another-root"));
      assert.deepEqual(
        yield* owner.nativeChildWork({ sessionId: launch.sessionId, threadId: "child" }),
        { children: [] },
      );
      assert.deepEqual(fixture.calls.at(-1), {
        method: "native-child-work.read",
        input: { threadId: "child" },
      });
      assert.isNull(yield* owner.workflowRun({ sessionId: launch.sessionId, threadId: "child" }));
      assert.deepEqual(fixture.calls.at(-1), {
        method: "workflow-run.read",
        input: { threadId: "child" },
      });
      const beforeRefusal = fixture.calls.length;
      assert.equal(
        (yield* owner
          .nativeChildWork({ sessionId: launch.sessionId, threadId: "unrelated" })
          .pipe(Effect.result))._tag,
        "Failure",
      );
      assert.isFalse(
        fixture.calls
          .slice(beforeRefusal)
          .some(({ method }) => method === "native-child-work.read"),
      );
      assert.equal(
        (yield* owner
          .workflowRun({ sessionId: launch.sessionId, threadId: "unrelated" })
          .pipe(Effect.result))._tag,
        "Failure",
      );
      assert.isFalse(
        fixture.calls.slice(beforeRefusal).some(({ method }) => method === "workflow-run.read"),
      );
      assert.equal(
        (yield* owner.read({ sessionId: launch.sessionId, threadId: "foreign" })).threadId,
        "foreign",
      );
      for (const threadId of ["unrelated"])
        assert.equal(
          (yield* owner.read({ sessionId: launch.sessionId, threadId }).pipe(Effect.result))._tag,
          "Failure",
        );
      fixture.state.runtimeId = "replacement-engine";
      const before = fixture.calls.length;
      assert.equal(
        (yield* owner.read({ sessionId: launch.sessionId }).pipe(Effect.result))._tag,
        "Failure",
      );
      assert.equal(fixture.calls.length, before);
    }),
);

it.effect(
  "sends message delivery intent to the serialized engine and preserves cursor boundaries",
  () =>
    Effect.gen(function* () {
      const fixture = setup();
      const owner = yield* fixture.owner;
      const result = yield* owner.launch(launch);
      yield* owner.message({
        sessionId: launch.sessionId,
        intent: "steer",
        message: { messageId: "next", text: "Adjust it", attachments: [] },
      });
      const command = [...fixture.commands.values()].at(-1)!;
      assert.equal(command.type, "message.dispatch");
      if (command.type !== "message.dispatch") throw new Error("Expected message");
      assert.equal(command.threadId, result.threadId);
      assert.equal(command.deliveryIntent, "steer");
      assert.deepEqual(command.dispatchMode, { type: "start_immediately" });
      const page = yield* owner.history({
        sessionId: launch.sessionId,
        cursor: "opaque-oldest",
        throughEntryId: "entry-boundary",
        conversationOnly: true,
      });
      assert.equal(page.nextCursor, "next");
      assert.deepEqual(fixture.calls.at(-1), {
        method: "thread.history",
        input: {
          threadId: result.threadId,
          cursor: "opaque-oldest",
          throughEntryId: "entry-boundary",
          conversationOnly: true,
        },
      });
    }),
);

it.effect("refuses a queued message when its frozen root was rebound before admission", () =>
  Effect.gen(function* () {
    const fixture = setup();
    const owner = yield* fixture.owner;
    const opened = yield* owner.launch(launch);
    const binding = fixture.bindings.get(launch.sessionId)!;
    fixture.bindings.set(launch.sessionId, {
      ...binding,
      runtime_thread_id: "replacement-root",
    });
    fixture.snapshots.set("replacement-root", snapshot("replacement-root"));
    const before = fixture.commands.size;
    const result = yield* owner
      .queueMessage({
        sessionId: launch.sessionId,
        threadId: opened.threadId,
        message: { messageId: "frozen-follow-up", text: "Keep the original target" },
      })
      .pipe(Effect.result);
    assert.equal(result._tag, "Failure");
    assert.equal(fixture.commands.size, before);
  }),
);

it.effect("a message continues the chat on another Agent only while the chat can hand over", () =>
  Effect.gen(function* () {
    const fixture = setup();
    const owner = yield* fixture.owner;
    const opened = yield* owner.launch(launch);
    const withProjection = (projection: Partial<AgentSnapshot["projection"]>) => {
      const current = fixture.snapshots.get(opened.threadId)!;
      fixture.snapshots.set(opened.threadId, {
        ...current,
        projection: {
          ...current.projection,
          thread: { ...current.projection.thread, activeProviderThreadId: "provider-thread" },
          providerSessions: [],
          ...projection,
        },
      });
    };
    const send = (messageId: string) =>
      owner
        .message({
          sessionId: launch.sessionId,
          threadId: opened.threadId,
          message: {
            messageId,
            text: "Continue on Codex",
            modelSelection: { instanceId: "codex", model: "gpt" },
          },
        })
        .pipe(Effect.result);
    const dispatched = (messageId: string) =>
      [...fixture.commands.values()].find(
        (command) => command.type === "message.dispatch" && command.messageId === messageId,
      );
    withProjection({
      runs: [{ id: "run", ordinal: 1, status: "starting", providerThreadId: null } as never],
      providerThreads: [],
    });
    const starting = yield* send("while-starting");
    assert.equal(starting._tag, "Failure");
    assert.isUndefined(dispatched("while-starting"));
    withProjection({
      runs: [
        {
          id: "run",
          ordinal: 1,
          status: "completed",
          providerThreadId: "provider-thread",
        } as never,
      ],
      providerThreads: [
        {
          id: "provider-thread",
          appThreadId: opened.threadId,
          providerInstanceId: "claude",
          providerSessionId: null,
          nativeThreadRef: { driver: "claudeAgent", nativeId: "native", strength: "strong" },
        } as never,
      ],
    });
    const finished = yield* send("after-finish");
    assert.equal(finished._tag, "Success");
    assert.deepEqual(
      (dispatched("after-finish") as Extract<AgentCommand, { type: "message.dispatch" }>)
        .modelSelection,
      { instanceId: "codex", model: "gpt" },
    );
  }),
);

it.effect(
  "a fork merges its newest finished Run into the chat it came from, once both allow it",
  () =>
    Effect.gen(function* () {
      const fixture = setup();
      const owner = yield* fixture.owner;
      const source = yield* owner.launch(launch);
      const sourceSnapshot = fixture.snapshots.get(source.threadId)!;
      fixture.snapshots.set(source.threadId, {
        ...sourceSnapshot,
        projection: {
          ...sourceSnapshot.projection,
          runs: [{ id: "run:source", ordinal: 1, status: "completed" } as never],
        },
      });
      const fork = yield* owner.fork({
        source: { sessionId: source.sessionId },
        sessionId: "session:fork",
        requestId: "fork:request",
        acceptedAt: launch.acceptedAt,
        environment: "same-directory",
        sourceRunId: "run:source",
      });
      const setRuns = (threadId: string, runs: readonly { id: string; status: string }[]) => {
        const current = fixture.snapshots.get(threadId)!;
        fixture.snapshots.set(threadId, {
          ...current,
          projection: {
            ...current.projection,
            runs: runs.map((run, index) => ({ ...run, ordinal: index + 1 }) as never),
          },
        });
      };
      const merge = (requestId: string) =>
        owner.mergeBack({ sessionId: fork.sessionId, requestId }).pipe(Effect.result);
      const merges = () =>
        [...fixture.commands.values()].filter((command) => command.type === "thread.merge_back");
      // Nothing finished in the fork yet, then the source is busy with its own reply.
      assert.equal((yield* merge("merge:empty"))._tag, "Failure");
      setRuns(fork.threadId, [
        { id: "fork:done", status: "completed" },
        { id: "fork:working", status: "running" },
      ]);
      assert.equal((yield* merge("merge:partial"))._tag, "Failure");
      setRuns(fork.threadId, [{ id: "fork:done", status: "completed" }]);
      setRuns(source.threadId, [{ id: "source:running", status: "running" }]);
      assert.equal((yield* merge("merge:busy"))._tag, "Failure");
      assert.lengthOf(merges(), 0);
      setRuns(source.threadId, [{ id: "source:done", status: "completed" }]);
      const merged = yield* owner.mergeBack({ sessionId: fork.sessionId, requestId: "merge:one" });
      assert.deepEqual(merged, {
        sessionId: source.sessionId,
        projectId: "project",
        threadId: source.threadId,
      });
      const [command] = merges();
      assert.deepInclude(command, {
        sourceThreadId: fork.threadId,
        targetThreadId: source.threadId,
        sourcePoint: { type: "run", runId: "fork:done" },
      });
      // A chat that is not a fork has nothing to merge.
      assert.equal(
        (yield* owner
          .mergeBack({ sessionId: source.sessionId, requestId: "merge:source" })
          .pipe(Effect.result))._tag,
        "Failure",
      );
    }),
);

it.effect("a goal control cannot use another Session’s thread", () =>
  Effect.gen(function* () {
    const fixture = setup();
    const owner = yield* fixture.owner;
    const result = yield* owner.launch(launch);
    const target = { sessionId: result.sessionId, action: "clear" as const };
    assert.isTrue(yield* owner.goal({ ...target, threadId: "foreign" }).pipe(Effect.isFailure));
    assert.isFalse(fixture.calls.some(({ method }) => method === "thread.goal"));
    assert.deepEqual(yield* owner.goal(target), { changed: true });
    assert.deepInclude(fixture.calls.find(({ method }) => method === "thread.goal")?.input, {
      threadId: result.threadId,
      action: "clear",
    });
  }),
);

it.effect("Stop targets the selected Run and never substitutes a newer foreground Run", () =>
  Effect.gen(function* () {
    const fixture = setup();
    const owner = yield* fixture.owner;
    const result = yield* owner.launch(launch);
    const current = fixture.snapshots.get(result.threadId)!;
    fixture.snapshots.set(result.threadId, {
      ...current,
      projection: {
        ...current.projection,
        runs: [
          { id: "old", threadId: result.threadId, status: "completed" },
          { id: "new", threadId: result.threadId, status: "starting", userMessageId: "opening" },
        ] as never,
      },
    });
    assert.deepEqual(yield* owner.stop({ sessionId: launch.sessionId, runId: "old" }), {
      stopped: false,
    });
    assert.deepEqual(yield* owner.stop({ sessionId: launch.sessionId, runId: "foreign" }), {
      stopped: false,
    });
    assert.deepEqual(
      yield* owner.stop({ sessionId: launch.sessionId, openingMessageId: "another-message" }),
      {
        stopped: false,
      },
    );
    assert.deepEqual(
      yield* owner.stop({ sessionId: launch.sessionId, openingMessageId: "opening" }),
      {
        stopped: true,
      },
    );
    yield* owner.stop({ sessionId: launch.sessionId, runId: "new" });
    const stops = [...fixture.commands.values()].filter(
      (command) => command.type === "run.interrupt",
    );
    assert.equal(stops.length, 1);
    assert.deepEqual(stops[0], {
      type: "run.interrupt",
      commandId: stops[0]!.commandId,
      threadId: result.threadId,
      runId: "new",
      foregroundOnly: true,
      holdQueue: true,
    });
  }),
);

it.effect("user input replies require an exact pending request owned by the selected Run", () =>
  Effect.gen(function* () {
    const fixture = setup();
    const owner = yield* fixture.owner;
    const result = yield* owner.launch(launch);
    const current = fixture.snapshots.get(result.threadId)!;
    fixture.snapshots.set(result.threadId, {
      ...current,
      projection: {
        ...current.projection,
        runs: [{ id: "run", threadId: result.threadId, status: "waiting" }] as never,
        nodes: [{ id: "node", threadId: result.threadId, runId: "run" }] as never,
        runtimeRequests: [
          {
            id: "request",
            kind: "user_input",
            nodeId: "node",
            status: "pending",
            responseCapability: { type: "live", providerSessionId: "native-session" },
          },
        ] as never,
      },
    });
    assert.equal(
      (yield* owner
        .respond({
          sessionId: launch.sessionId,
          runId: "other",
          requestId: "request",
          answers: { question: ["Yes"] },
        })
        .pipe(Effect.result))._tag,
      "Failure",
    );
    yield* owner.respond({
      sessionId: launch.sessionId,
      runId: "run",
      requestId: "request",
      answers: { question: ["Yes"] },
      respondedBy: {
        kind: "agent" as const,
        senderThreadId: "source-chat",
        senderSessionId: "source-session",
      },
      requirePending: true,
      responseFingerprint: "exact-response",
      modeLimit: { runtimeMode: "full-access" as const, interactionMode: "plan" as const },
    });
    const command = [...fixture.commands.values()].at(-1)!;
    assert.equal(command.type, "runtime-request.respond");
    if (command.type !== "runtime-request.respond") throw new Error("Expected response");
    assert.deepEqual(command.answers, { question: ["Yes"] });
    assert.equal(command.requestId, "request");
    assert.equal(command.decision, undefined);
    assert.deepEqual(command.respondedBy, {
      kind: "agent",
      senderThreadId: "source-chat",
      senderSessionId: "source-session",
    });
    assert.isTrue(command.requirePending);
    assert.equal(command.responseFingerprint, "exact-response");
    const dispatched = fixture.calls.filter((call) => call.method === "command.dispatch").at(-1);
    assert.deepInclude(dispatched?.input, {
      modeLimit: { runtimeMode: "full-access", interactionMode: "plan" },
    });
    fixture.state.questionResponseReason = "not_pending";
    const rejected = yield* owner
      .respond({
        sessionId: launch.sessionId,
        runId: "run",
        requestId: "request",
        answers: { question: "Yes" },
      })
      .pipe(Effect.flip);
    assert.equal(rejected.questionReason, "not_pending");
  }),
);

it.effect(
  "gives each optional-answer batch a stable distinct receipt and records the words it sends",
  () =>
    Effect.gen(function* () {
      const fixture = setup();
      const owner = yield* fixture.owner;
      const result = yield* owner.launch(launch);
      const current = fixture.snapshots.get(result.threadId)!;
      const showQuestion = (answers?: Record<string, string>) =>
        fixture.snapshots.set(result.threadId, {
          ...current,
          projection: {
            ...current.projection,
            nodes: [
              { id: "question-node", threadId: result.threadId, runId: "source-run" },
            ] as never,
            turnItems: [
              {
                type: "user_input_request",
                requestId: "optional-question",
                questions: [
                  { id: "first", question: "Which scope?", required: false },
                  { id: "second", question: "Which channel?", required: false },
                ],
                ...(answers ? { questionAnswer: { answers, attachmentsByQuestionId: {} } } : {}),
              },
            ] as never,
            runtimeRequests: [
              {
                id: "optional-question",
                kind: "user_input",
                nodeId: "question-node",
                status: "resolved",
                responseCapability: { type: "message", replyFormat: "codex_question_reply" },
              },
            ] as never,
          },
        });
      showQuestion();
      const input = {
        sessionId: result.sessionId,
        runId: "source-run",
        requestId: "optional-question",
        submissionId: "batch-first",
        answers: { first: "Project" },
      };
      yield* owner.respond(input);
      // An answer the chat already has is sent again without another record of it.
      showQuestion(input.answers);
      yield* owner.respond(input);
      yield* owner.respond({
        ...input,
        submissionId: "batch-second",
        answers: { second: "Release" },
      });
      const responses = [...fixture.commands.values()].filter(
        (command) => command.type === "runtime-request.respond",
      );
      assert.strictEqual(responses.length, 2);
      assert.notStrictEqual(responses[0]?.commandId, responses[1]?.commandId);
      assert.deepEqual(
        responses.map((command) => command.messageId),
        ["batch-first", "batch-second"],
      );
      assert.deepEqual(
        fixture.applied.flatMap(({ intent }) =>
          intent.kind === "record_chat_delivery" && intent.question_answer_run_id === "source-run"
            ? [[intent.delivery_id, intent.body_hash]]
            : [],
        ),
        [
          ["batch-first", inboundTextHash("> Which scope?\n\nProject")],
          ["batch-second", inboundTextHash("> Which channel?\n\nRelease")],
        ],
      );
      const addressed = fixture.calls.filter((call) => call.method === "thread.control").at(-1);
      assert.deepInclude(addressed?.input, { requestId: "optional-question", runId: "source-run" });
    }),
);

it.effect(
  "prepares an idempotent decision root with the configured model and shared directory",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const f = setup({
          projectless: {
            engineProjectId: "profile:projectless",
            workspaceRoot: "/profile/tasks",
            ensureWorkspaceRoot: Effect.void,
          },
          prepareWorkspace: () => Effect.die("Decision runs must bypass workspace preparation"),
        });
        const runtime = yield* f.owner;
        const input = {
          decision: { kind: "routing" as const, request_id: "decision-request", generation: 1 },
          title: "Nodex · Routing “README”",
          modelSelection: launch.modelSelection,
        };
        const sessionId = yield* runtime.prepareDecisionRun(input);
        assert.isNotNull(sessionId);
        assert.equal(yield* runtime.prepareDecisionRun(input), sessionId);
        const replaced = yield* runtime.prepareDecisionRun({
          ...input,
          decision: { ...input.decision, generation: 2 },
        });
        assert.isNotNull(replaced);
        assert.notEqual(replaced, sessionId);
        const bindings = f.applied
          .map(({ intent }) => intent)
          .filter((intent) => intent.kind === "create_agent_runtime_session");
        assert.lengthOf(bindings, 2);
        assert.deepInclude(bindings[0], {
          project_id: null,
          initial_page_ids: [],
          decision_run: input.decision,
          title: input.title,
        });
        const creates = [...f.commands.values()].filter(
          (command) => command.type === "thread.create",
        );
        assert.lengthOf(creates, 2);
        assert.deepInclude(creates[0], {
          title: input.title,
          worktreePath: "/profile/tasks",
          modelSelection: input.modelSelection,
          createdBy: "system",
          creationSource: "server",
        });
        assert.isFalse(
          f.calls.some(
            ({ method }) => method === "thread.send" || method.startsWith("text.generate"),
          ),
        );
        const message = { sessionId: sessionId!, message: launch.message };
        for (const mode of ["queue", "steer"] as const) {
          const denied = yield* runtime.sendMessage({ ...message, mode }).pipe(Effect.flip);
          assert.include(agentRuntimeFailureReason(denied), "Decision runs are read-only");
        }
        const denied = yield* runtime.message(message).pipe(Effect.flip);
        assert.include(agentRuntimeFailureReason(denied), "Decision runs are read-only");
        assert.isFalse(f.calls.some(({ method }) => method === "thread.send"));
        yield* runtime.sendMessage({ ...message, mode: "queue", origin: "host" });
        assert.equal(f.calls.filter(({ method }) => method === "thread.send").length, 1);

        f.state.decisionRequestPending = false;
        const acknowledged = () =>
          f.applied.filter(({ intent }) => intent.kind === "acknowledge_decision_run_stopped")
            .length;
        // A run that already finished is only acknowledged: an ordinary decision never ends "Stopped".
        assert.equal(
          yield* runtime.retireDecisionRun(replaced!, { stopWorking: false }),
          "retired",
        );
        assert.isFalse(f.calls.some(({ method }) => method === "thread.stop"));
        assert.equal(acknowledged(), 1);
        // One still working keeps its grace, then stops with its transcript kept.
        const decisionThread = String(bindings[0]!.runtime_thread_id);
        const current = f.snapshots.get(decisionThread)!;
        f.snapshots.set(decisionThread, {
          ...current,
          projection: {
            ...current.projection,
            runs: [{ id: "run:decision", status: "running" }] as never,
          },
        });
        assert.equal(
          yield* runtime.retireDecisionRun(sessionId!, { stopWorking: false }),
          "waiting",
        );
        assert.isFalse(f.calls.some(({ method }) => method === "thread.stop"));
        assert.equal(acknowledged(), 1);
        assert.equal(yield* runtime.retireDecisionRun(sessionId!), "retired");
        assert.deepInclude(f.calls.find(({ method }) => method === "thread.stop")?.input, {
          retire: true,
        });
        assert.equal(acknowledged(), 2);
        const ended = yield* runtime
          .sendMessage({ ...message, mode: "queue", origin: "host" })
          .pipe(Effect.flip);
        assert.include(agentRuntimeFailureReason(ended), "The Nodex decision request ended");
        assert.equal(f.calls.filter(({ method }) => method === "thread.send").length, 1);
      }),
    ),
);

it.effect(
  "lazily prepares a fresh projectless root and retries without duplicating its bound execution",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.acquireRelease(
        Effect.tryPromise(() => mkdtemp(join(tmpdir(), "nodex-projectless-root-"))),
        (directory) => Effect.promise(() => rm(directory, { recursive: true, force: true })),
      );
      const workspaceRoot = join(home, "tasks");
      const fixture = setup({
        projectless: {
          engineProjectId: "profile:projectless",
          workspaceRoot,
          ensureWorkspaceRoot: Effect.tryPromise(() =>
            mkdir(workspaceRoot, { recursive: true }),
          ).pipe(
            Effect.tap(() => Effect.sync(() => fixture.order.push("workspace.root.ready"))),
            Effect.asVoid,
          ),
        },
      });
      const owner = yield* fixture.owner;
      assert.equal(
        (yield* Effect.tryPromise(() => access(workspaceRoot)).pipe(Effect.result))._tag,
        "Failure",
      );
      const input = { ...launch, projectId: null, initialPageIds: [] };
      const result = yield* owner.launch(input);
      assert.equal(
        yield* Effect.tryPromise(() => realpath(workspaceRoot)),
        join(yield* Effect.tryPromise(() => realpath(home)), "tasks"),
      );
      const initial = yield* Effect.tryPromise(() => stat(workspaceRoot));
      assert.deepEqual(yield* owner.launch(input), result);
      assert.equal((yield* Effect.tryPromise(() => stat(workspaceRoot))).ino, initial.ino);
      assert.equal(result.projectId, null);
      assert.equal(fixture.bindings.get(launch.sessionId)!.project_id, null);
      assert.isFalse(fixture.calls.some((call) => call.method === "thread.snapshot"));
      assert.equal(
        (yield* owner.read({ sessionId: result.sessionId })).snapshot.projection.thread.projectId,
        "profile:projectless",
      );
      assert.deepEqual(fixture.calls.find((call) => call.method === "project.upsert")!.input, {
        id: "profile:projectless",
        title: "Tasks",
        workspaceRoot,
      });
      assert.isBelow(
        fixture.order.indexOf("workspace.root.ready"),
        fixture.order.indexOf("project.upsert"),
      );
      assert.isBelow(
        fixture.order.indexOf("core.bind"),
        fixture.order.indexOf("engine.message.dispatch"),
      );
      assert.equal(fixture.order.filter((operation) => operation === "core.bind").length, 1);
      assert.equal(
        [...fixture.commands.values()].filter((command) => command.type === "thread.create").length,
        1,
      );
      assert.equal(
        [...fixture.commands.values()].filter((command) => command.type === "message.dispatch")
          .length,
        1,
      );
    }).pipe(Effect.scoped),
);

const agent = {
  profile_id: "profile",
  authority: {
    actor_project_id: "project",
    thread_id: "actor",
    turn_id: "turn",
    root_thread_id: "actor",
    library_id: "library",
    store_epoch: "epoch",
  },
} as const satisfies components["schemas"]["AgentTurnProvenance"];

it.effect("Agent-authored launch retains its provenance for Core Session and Page admission", () =>
  Effect.gen(function* () {
    const fixture = setup();
    const owner = yield* fixture.owner;
    yield* owner.launch(launch).pipe(Effect.provideService(CoreApplicationAgent, agent));
    assert.deepEqual(fixture.actors, [agent]);
    assert.equal(fixture.state.gateDepth, 0);
  }),
);

it.effect(
  "a worktree launch keeps its prompt durable while one workspace is prepared and released",
  () =>
    Effect.gen(function* () {
      const events: string[] = [];
      const preparationProofs: (string | null)[] = [];
      const preparationClasses: string[] = [];
      const prepared: import("../agent-backend/NativeSessionWorkspace").NativeSessionWorkspaceInput[] =
        [];
      const fixture = setup({
        prepareWorkspace: (input) =>
          Effect.gen(function* () {
            preparationProofs.push(yield* HostInvocation);
            preparationClasses.push(yield* CoreRequestClass);
            prepared.push(input);
            yield* Effect.addFinalizer(() =>
              Effect.sync(() => {
                events.push("release");
              }),
            );
            return {
              location: {
                cwd: "/worktrees/task/packages/app",
                workspaceRoots: ["/worktrees/task/packages/app"],
                managedWorktreePath: "/worktrees/task",
                projectlessOutputDirectory: null,
                projectlessWorkspaceBrowserRoot: null,
              },
              retain: Effect.sync(() => {
                events.push("retain");
              }),
              attach: (threadId) =>
                Effect.sync(() => {
                  events.push(`attach:${threadId}`);
                }),
            };
          }),
      });
      const owner = yield* fixture.owner;
      const input = {
        ...launch,
        runInTarget: "newWorktree" as const,
        runInEnvironmentPath: "environment.toml",
        worktreeStartingState: { type: "branch" as const, branchName: "feature" },
      };
      const result = yield* owner
        .launch(input)
        .pipe(
          Effect.provideService(HostInvocation, "short-lived-member-proof"),
          Effect.provideService(CoreRequestClass, "interactive"),
        );
      yield* awaitCommand(fixture, "prepared-run.release");
      const types = [...fixture.commands.values()].map((command) => command.type);
      // The prompt is durable before any filesystem work; the Run starts after relocation.
      assert.deepEqual(types, [
        "thread.create",
        "message.dispatch",
        "prepared-run.progress",
        "thread.metadata.update",
        "prepared-run.release",
      ]);
      const dispatched = [...fixture.commands.values()][1] as Extract<
        AgentCommand,
        { type: "message.dispatch" }
      >;
      assert.deepEqual(dispatched.dispatchMode, {
        type: "defer_start",
        workspaceStrategy: { type: "worktree", baseRef: "feature" },
      });
      assert.deepEqual(events, [`attach:${result.threadId}`, "release"]);
      assert.equal(prepared[0]!.sourceCwd, "/workspace");
      assert.equal(prepared[0]!.localEnvironmentConfigPath, "environment.toml");
      assert.equal(
        fixture.snapshots.get(result.threadId)!.projection.thread.worktreePath,
        "/worktrees/task/packages/app",
      );
      assert.isFalse(
        fixture.calls.some((call) => call.method === "thread.snapshot"),
        "Launch must not hydrate transcript bodies",
      );
      yield* owner.launch(input);
      assert.deepEqual(preparationProofs, [null]);
      assert.deepEqual(preparationClasses, ["interactive"]);
      assert.equal(
        fixture.hostInvocations.find(({ kind }) => kind === "create_agent_runtime_session")?.proof,
        "short-lived-member-proof",
      );
      assert.equal(prepared.length, 1, "Receipt replay never prepares a second workspace");
    }),
);

it.effect("a launch that a busy computer cut short still opens its chat in a new worktree", () =>
  Effect.gen(function* () {
    let prepared = 0;
    const fixture = setup({
      prepareWorkspace: () =>
        Effect.sync(() => {
          prepared += 1;
          return {
            location: {
              cwd: "/worktrees/task",
              workspaceRoots: ["/worktrees/task"],
              managedWorktreePath: "/worktrees/task",
              projectlessOutputDirectory: null,
              projectlessWorkspaceBrowserRoot: null,
            },
            retain: Effect.void,
            attach: () => Effect.void,
          };
        }),
    });
    const owner = yield* fixture.owner;
    fixture.state.messageDispatchError = new AgentRuntimeProcessError({
      reason: "rejected",
      message: "Couldn’t confirm who sent this message",
      engineReason: "member_admission_unavailable",
    });
    const input = {
      ...launch,
      runInTarget: "newWorktree" as const,
      worktreeStartingState: { type: "branch" as const, branchName: "feature" },
    };
    const interrupted = yield* owner.launch(input).pipe(Effect.flip);
    assert.isTrue(interrupted.retryable);
    assert.include(
      [...fixture.commands.values()].map(({ type }) => type),
      "thread.create",
    );

    fixture.state.messageDispatchError = null;
    yield* owner.launch(input);
    yield* awaitCommand(fixture, "prepared-run.release");
    const dispatched = yield* awaitCommand(fixture, "message.dispatch");
    assert.deepInclude(dispatched, {
      dispatchMode: {
        type: "defer_start",
        workspaceStrategy: { type: "worktree", baseRef: "feature" },
      },
    });
    assert.equal(prepared, 1);
  }),
);

for (const [code, expectedClass, expectedCode] of [
  ["overloaded", "transport_error", "overloaded"],
  ["core_unavailable", "transport_error", "core_unavailable"],
  ["deadline_exceeded", "transport_error", "deadline_exceeded"],
  ["maintenance_in_progress", "transport_error", "maintenance_in_progress"],
  ["cancelled", "unknown", "cancelled"],
  ["stale_store_epoch", "unknown", "stale_store_epoch"],
  ["aborted", "unknown", "cancelled"],
  ["connection_lost", "transport_error", null],
  ["bare_503", "transport_error", null],
  ["invalid_input", "validation_error", null],
  ["rate_limit", "transport_error", "rate_limit"],
] as const) {
  it.effect(`reports ${code} during deferred Page Workspace preparation`, () =>
    Effect.gen(function* () {
      const underlying = (() => {
        switch (code) {
          case "rate_limit":
            return new CoreRateLimitError(new CoreHttpError(429, "Request rate exceeded"), 1_000);
          case "aborted":
          case "connection_lost":
            return new CoreTransportError(code, "response", null, undefined);
          case "bare_503":
            return new CoreHttpError(503, "Service unavailable");
          default:
            return new CoreModuleResponseError({
              code,
              message: "Workspace could not be prepared",
              retryable: code !== "invalid_input",
              recovery:
                code === "stale_store_epoch"
                  ? { kind: "current_store_epoch", store_epoch: "epoch:current" }
                  : { kind: "none" },
            });
        }
      })();
      const fixture = setup({
        pageWorkspaces: {
          claim: () => Effect.succeed({ workspace: pageWorkspace, lease: null }),
          prepare: () =>
            Effect.fail(
              new PageWorkspaceError({
                cause: coreRuntimeError({
                  operation: "workspace.read",
                  reason: "operation",
                  retryable: true,
                  cause: underlying,
                }),
              }),
            ),
        },
      });
      const owner = yield* fixture.owner;
      yield* owner.launch({ ...launch, workPage: { pageId: "page:work" } });
      const failed = yield* awaitCommand(fixture, "prepared-run.fail");
      if (failed.type !== "prepared-run.fail") return yield* Effect.die("Missing failure");
      assert.deepInclude(failed.failure, {
        class: expectedClass,
        code: expectedCode,
        retryable: true,
      });
    }),
  );
}

it.effect.each([
  {
    name: "transport loss",
    cause: coreRuntimeError({
      operation: "workspace.apply",
      reason: "transport-loss",
      retryable: true,
    }),
    message: "Core is temporarily unavailable",
  },
  {
    name: "cancellation",
    cause: new CoreModuleResponseError({
      code: "cancelled",
      message: "Core request was canceled",
      recovery: { kind: "none" },
      retryable: true,
    }),
    message: "Page Workspace preparation was canceled",
  },
  {
    name: "stale Store epoch",
    cause: new CoreModuleResponseError({
      code: "stale_store_epoch",
      message: "Store epoch did not match",
      recovery: { kind: "current_store_epoch", store_epoch: "epoch:current" },
      retryable: true,
    }),
    message: "The Store changed during Page Workspace preparation",
  },
])("reports $name when a Page Workspace claim fails before creating a Run", ({ cause, message }) =>
  Effect.gen(function* () {
    const claimFailure = new PageWorkspaceError({ cause });
    const fixture = setup({
      pageWorkspaces: {
        claim: () => Effect.fail(claimFailure),
        prepare: () => Effect.die("The launch could not claim its Workspace"),
      },
    });
    const owner = yield* fixture.owner;
    const result = yield* owner
      .launch({ ...launch, workPage: { pageId: "page:work" } })
      .pipe(Effect.result);
    if (result._tag === "Success") return yield* Effect.die("Launch unexpectedly succeeded");
    assert.include(result.failure.message, message);
    assert.strictEqual(result.failure.cause, claimFailure);
    assert.isUndefined(result.failure.admissionRejected);
    assert.isFalse([...fixture.commands.values()].some(({ type }) => type === "message.dispatch"));
  }),
);

it.effect("a failed worktree preparation can be retried or started in the source checkout", () =>
  Effect.gen(function* () {
    let attempts = 0;
    const fixture = setup({
      prepareWorkspace: () =>
        Effect.suspend(() =>
          (attempts += 1) === 1
            ? Effect.fail(
                new Error(`Branch feature is checked out elsewhere\n${"detail ".repeat(1_000)}\n`),
              )
            : Effect.succeed({
                location: {
                  cwd: "/worktrees/retried",
                  workspaceRoots: ["/worktrees/retried"],
                  managedWorktreePath: "/worktrees/retried",
                  projectlessOutputDirectory: null,
                  projectlessWorkspaceBrowserRoot: null,
                },
                retain: Effect.void,
                attach: () => Effect.void,
              }),
        ) as never,
    });
    const owner = yield* fixture.owner;
    const result = yield* owner.launch({ ...launch, runInTarget: "newWorktree" });
    const failed = (yield* awaitCommand(fixture, "prepared-run.fail")) as Extract<
      AgentCommand,
      { type: "prepared-run.fail" }
    >;
    assert.include(failed.failure.message, "checked out elsewhere");
    // A tool can report more than the engine stores; the failure is still recorded.
    assert.equal(failed.failure.message, failed.failure.message.trim());
    assert.isAtMost(failed.failure.message.length, 4_096);
    const runId = failed.runId;
    yield* owner.retryPreparation({
      sessionId: result.sessionId,
      requestId: "retry-one",
      runId,
      workLocally: false,
    });
    yield* awaitCommand(fixture, "prepared-run.release");
    assert.equal(
      fixture.snapshots.get(result.threadId)!.projection.thread.worktreePath,
      "/worktrees/retried",
    );
    assert.equal(attempts, 2);
  }),
);

it.effect("a preparation interrupted by a restart fails readably instead of waiting forever", () =>
  Effect.gen(function* () {
    const fixture = setup({
      prepareWorkspace: () => Effect.never as never,
    });
    const owner = yield* fixture.owner;
    const result = yield* owner.launch({ ...launch, runInTarget: "newWorktree" });
    // A fresh Main process has no live preparation for the waiting Run.
    const restarted = yield* fixture.owner;
    yield* restarted.reconcileLiveExecutions();
    const failed = [...fixture.commands.values()].find(
      (command) => command.type === "prepared-run.fail",
    ) as Extract<AgentCommand, { type: "prepared-run.fail" }> | undefined;
    assert.include(failed?.failure.message ?? "", "interrupted");
    assert.equal(failed?.threadId, result.threadId);
  }),
);

it.effect(
  "rejects image launches before binding or materialization using the final configured model",
  () =>
    Effect.gen(function* () {
      for (const message of [
        { modelSelection: { instanceId: "codex", model: "model-b" } },
        { modelSelection: { instanceId: "codex", model: "unknown" } },
        { agentConfigs: [{ model: "model-b" }] },
      ]) {
        let materialized = 0;
        const fixture = setup({
          resolveImageAsset: () => {
            materialized += 1;
            throw new Error("Image source must not be resolved");
          },
        });
        const owner = yield* fixture.owner;
        const result = yield* owner
          .launch({
            ...launch,
            modelSelection: { instanceId: "codex", model: "model-a" },
            message: {
              messageId: "refused-image",
              text: "Read it",
              images: [{ source: "nodex://assets/private.png" }],
              ...message,
            },
          })
          .pipe(Effect.result);
        assert.equal(result._tag, "Failure");
        if (result._tag === "Failure") assert.match(result.failure.message, /image/i);
        assert.equal(materialized, 0);
        assert.equal(fixture.applied.length, 0);
        assert.equal(fixture.bindings.size, 0);
        assert.equal(fixture.commands.size, 0);
      }
    }),
);

it.effect("admits images when Agent config selects vision from a text-only default", () =>
  Effect.gen(function* () {
    const fixture = setup();
    const owner = yield* fixture.owner;
    yield* owner.launch({
      ...launch,
      modelSelection: { instanceId: "codex", model: "model-b" },
      message: {
        messageId: "configured-vision",
        text: "Read it",
        agentConfigs: [{ model: "model-a" }],
        images: [{ source: "data:image/png;base64,aW1hZ2U=" }],
      },
    });
    const dispatched = [...fixture.commands.values()].find(
      (command) => command.type === "message.dispatch",
    );
    assert.equal(dispatched?.type, "message.dispatch");
    if (dispatched?.type !== "message.dispatch") throw new Error("Expected admitted message");
    assert.equal(dispatched.modelSelection?.model, "model-a");
    assert.equal(dispatched.attachments[0]?.type, "image");
    assert.equal(fixture.bindings.size, 1);
  }),
);

it.effect(
  "rejects follow-up image sources and persisted image references for the requested model",
  () =>
    Effect.gen(function* () {
      let materialized = 0;
      const fixture = setup({
        resolveImageAsset: () => {
          materialized += 1;
          throw new Error("Image source must not be resolved");
        },
      });
      const owner = yield* fixture.owner;
      const created = yield* owner.launch({
        ...launch,
        modelSelection: { instanceId: "codex", model: "model-a" },
      });
      const initialCommands = fixture.commands.size;
      for (const attachment of [
        { images: [{ source: "nodex://assets/private.png" }] },
        {
          attachments: [
            { type: "image", id: "owned", name: "Image", mimeType: "image/png", sizeBytes: 10 },
          ],
        },
      ]) {
        const result = yield* owner
          .message({
            sessionId: created.sessionId,
            message: {
              messageId: "refused-follow-up",
              text: "Read it",
              modelSelection: { instanceId: "codex", model: "model-b" },
              ...attachment,
            },
          })
          .pipe(Effect.result);
        assert.equal(result._tag, "Failure");
      }
      assert.equal(materialized, 0);
      assert.equal(fixture.commands.size, initialCommands);
      assert.isFalse(fixture.calls.some((call) => call.method === "attachments.import"));
    }),
);

it.effect(
  "validates an image queue edit against its exact Run model, independently of the Thread default",
  () =>
    Effect.gen(function* () {
      let materialized = 0;
      const fixture = setup({
        resolveImageAsset: () => {
          materialized += 1;
          throw new Error("Image source must not be resolved");
        },
      });
      const owner = yield* fixture.owner;
      const created = yield* owner.launch({
        ...launch,
        modelSelection: { instanceId: "codex", model: "model-a" },
      });
      const original = fixture.snapshots.get(created.threadId)!;
      const run = {
        id: "queued-image",
        userMessageId: "queued-message",
        status: "queued",
        ordinal: 2,
        modelSelection: { instanceId: "codex", model: "model-b" },
        interactionMode: "default",
      };
      fixture.snapshots.set(created.threadId, {
        ...original,
        projection: { ...original.projection, runs: [run as never] },
      });
      const edit = {
        sessionId: created.sessionId,
        requestId: "image-edit",
        action: "edit" as const,
        runId: run.id,
        message: { messageId: run.userMessageId, text: "" },
        resources: [
          {
            name: "queued.png",
            mimeType: "image/png",
            sizeBytes: 5,
            source: "data:image/png;base64,aW1hZ2U=",
          },
        ],
      };
      assert.equal((yield* owner.queue(edit).pipe(Effect.result))._tag, "Failure");
      assert.equal(materialized, 0);
      assert.isTrue(
        fixture.calls.some(
          (call) =>
            call.method === "thread.control" && (call.input as { runId?: string }).runId === run.id,
        ),
      );
      fixture.snapshots.set(created.threadId, {
        ...original,
        projection: {
          ...original.projection,
          thread: { ...original.projection.thread, modelSelection: run.modelSelection },
          runs: [{ ...run, modelSelection: { instanceId: "codex", model: "model-a" } } as never],
        },
      });
      yield* owner.queue({ ...edit, requestId: "image-edit-supported" });
      const edited = [...fixture.commands.values()].findLast(
        (command) => command.type === "queued-run.edit",
      );
      assert.deepEqual(
        edited?.attachments?.map(({ name }) => name),
        ["queued.png"],
      );
    }),
);

it.effect("refuses a queued model change that would retain incompatible images", () =>
  Effect.gen(function* () {
    const fixture = setup();
    const owner = yield* fixture.owner;
    const created = yield* owner.launch({
      ...launch,
      modelSelection: { instanceId: "codex", model: "model-a" },
    });
    const original = fixture.snapshots.get(created.threadId)!;
    const run = {
      id: "queued-retained",
      userMessageId: "queued-message",
      status: "queued",
      ordinal: 2,
      modelSelection: { instanceId: "codex", model: "model-a" },
      interactionMode: "default",
    };
    fixture.snapshots.set(created.threadId, {
      ...original,
      projection: {
        ...original.projection,
        runs: [run as never],
        messages: [
          {
            id: run.userMessageId,
            text: "Read it",
            attachments: [
              { type: "image", id: "owned", name: "Image", mimeType: "image/png", sizeBytes: 10 },
            ],
          } as never,
        ],
      },
    });
    const before = fixture.commands.size;
    const result = yield* owner
      .queue({
        sessionId: created.sessionId,
        requestId: "retained-edit",
        action: "edit",
        runId: run.id,
        message: {
          messageId: run.userMessageId,
          text: "Use text model",
          modelSelection: { instanceId: "codex", model: "model-b" },
        },
      })
      .pipe(Effect.result);
    assert.equal(result._tag, "Failure");
    assert.equal(fixture.commands.size, before);
  }),
);

it.effect(
  "owned images are persisted after Thread admission and scoped detail keeps its bound target",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped();
      const originalPath = join(directory, "attached.png");
      yield* fs.writeFileString(originalPath, "image");
      const prepared: string[] = [];
      const fixture = setup({
        resolveImageAsset: (fileName) => {
          prepared.push(fileName);
          return originalPath;
        },
      });
      const owner = yield* fixture.owner;
      const result = yield* owner.launch({
        ...launch,
        modelSelection: { instanceId: "codex", model: "model-a" },
        message: {
          messageId: "image-message",
          text: "",
          images: [{ source: "nodex://assets/attached.png", caption: "Diagram" }],
        },
      });
      const persistIndex = fixture.calls.findIndex((call) => call.method === "attachments.import");
      assert.isAbove(
        persistIndex,
        fixture.calls.findIndex((call) => call.method === "command.dispatch"),
      );
      const dispatched = [...fixture.commands.values()].find(
        (command) => command.type === "message.dispatch",
      ) as Extract<AgentCommand, { type: "message.dispatch" }>;
      assert.deepEqual(dispatched.attachments, [
        { type: "image", id: "imported_0", name: "Diagram", mimeType: "image/png", sizeBytes: 5 },
      ]);
      const before = prepared.length;
      fixture.snapshots.set("foreign", snapshot("foreign", "unrelated"));
      assert.equal(
        (yield* owner
          .message({
            sessionId: result.sessionId,
            threadId: "foreign",
            message: {
              messageId: "foreign-image",
              text: "",
              images: [{ source: "nodex://assets/foreign.png" }],
            },
          })
          .pipe(Effect.result))._tag,
        "Failure",
      );
      assert.equal(prepared.length, before);
      yield* owner.item({
        sessionId: result.sessionId,
        itemId: "inherited",
        sourceThreadId: "ancestor",
      });
      assert.deepEqual(fixture.calls.at(-1)!.input, {
        threadId: result.threadId,
        itemId: "inherited",
        sourceThreadId: "ancestor",
      });
      yield* owner.item({
        sessionId: result.sessionId,
        itemId: "inherited",
        sourceThreadId: "ancestor",
        full: true,
      });
      assert.deepEqual(fixture.calls.at(-1), {
        method: "thread.item.full",
        input: {
          threadId: result.threadId,
          itemId: "inherited",
          sourceThreadId: "ancestor",
        },
      });
      yield* owner.itemContent({
        sessionId: result.sessionId,
        itemId: "inherited",
        sourceThreadId: "ancestor",
        format: "json",
        textOffset: 4000,
        maxChars: 2000,
      });
      assert.deepEqual(fixture.calls.at(-1), {
        method: "thread.item.content",
        input: {
          threadId: result.threadId,
          itemId: "inherited",
          sourceThreadId: "ancestor",
          format: "json",
          textOffset: 4000,
          maxChars: 2000,
        },
      });
      yield* owner.timeline({
        sessionId: result.sessionId,
        view: "activity",
        order: "newest_first",
        beforeItem: { sourceThreadId: "ancestor", sourceItemId: "inherited" },
        limit: 7,
      });
      assert.deepEqual(fixture.calls.at(-1), {
        method: "thread.timeline",
        input: {
          threadId: result.threadId,
          view: "activity",
          order: "newest_first",
          beforeItem: { sourceThreadId: "ancestor", sourceItemId: "inherited" },
          limit: 7,
        },
      });
      const beforeForeignRead = fixture.calls.length;
      assert.equal(
        (yield* owner
          .itemContent({
            sessionId: result.sessionId,
            threadId: "foreign",
            itemId: "inherited",
            format: "text",
            maxChars: 2000,
          })
          .pipe(Effect.result))._tag,
        "Failure",
      );
      assert.equal(
        fixture.calls
          .slice(beforeForeignRead)
          .some((call) => call.method === "thread.item.content"),
        false,
      );
      const image = yield* owner.attachment({
        sessionId: result.sessionId,
        itemId: "inherited",
        sourceThreadId: "ancestor",
        attachmentId: "image",
      });
      assert.deepEqual(image, storedImage);
      assert.deepEqual(fixture.calls.at(-1), {
        method: "thread.attachment",
        input: {
          threadId: result.threadId,
          itemId: "inherited",
          sourceThreadId: "ancestor",
          attachmentId: "image",
        },
      });
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("Session forks bind a distinct root while inspection and overview remain body-free", () =>
  Effect.gen(function* () {
    const prepared: import("../agent-backend/NativeSessionWorkspace").NativeSessionWorkspaceInput[] =
      [];
    const fixture = setup({
      prepareWorkspace: (input) =>
        Effect.sync(() => {
          prepared.push(input);
          const root =
            input.runInTarget === "newWorktree" ? "/worktrees/fork" : "/worktrees/source";
          const cwd = `${root}/packages/app`;
          return {
            location: {
              cwd,
              workspaceRoots: [cwd],
              managedWorktreePath: root,
              projectlessOutputDirectory: null,
              projectlessWorkspaceBrowserRoot: null,
            },
            retain: Effect.void,
            attach: () => Effect.void,
          };
        }),
    });
    const owner = yield* fixture.owner;
    const source = yield* owner.launch(launch);
    const sourceSnapshot = fixture.snapshots.get(source.threadId)!;
    fixture.snapshots.set(source.threadId, {
      ...sourceSnapshot,
      projection: {
        ...sourceSnapshot.projection,
        runs: [{ id: "run:source", ordinal: 1, status: "completed" } as never],
      },
    });
    const before = fixture.calls.filter((call) => call.method === "thread.snapshot").length;
    yield* owner.inspect({ sessionId: source.sessionId });
    fixture.state.missingSessionLookupError = coreRuntimeError({
      operation: "workspace.read",
      reason: "operation",
      retryable: false,
      cause: new CoreModuleResponseError({
        code: "not_found",
        message: "Session is unavailable in this Library",
        retryable: false,
        recovery: { kind: "none" },
      }),
    });
    const result = yield* owner.fork({
      source: { sessionId: source.sessionId },
      sessionId: "session:fork",
      requestId: "fork:request",
      acceptedAt: launch.acceptedAt,
      environment: "same-directory",
      sourceRunId: "run:source",
    });
    assert.isNull(result.relocation);
    const command = [...fixture.commands.values()].find(
      (command) => command.type === "thread.fork",
    )!;
    assert.equal(command.type, "thread.fork");
    if (command.type !== "thread.fork") return;
    assert.equal(command.rootPolicy, "independent_root");
    assert.deepEqual(command.sourcePoint, { type: "run", runId: "run:source" });
    assert.equal(fixture.bindings.get(result.sessionId)?.runtime_thread_id, result.threadId);
    assert.equal(
      (yield* owner.inspect({ sessionId: result.sessionId })).rootThreadId,
      result.threadId,
    );
    assert.equal(fixture.calls.filter((call) => call.method === "thread.snapshot").length, before);
    const retry = yield* owner.fork({
      source: { sessionId: source.sessionId },
      sessionId: "session:fork",
      requestId: "fork:request",
      acceptedAt: launch.acceptedAt,
      environment: "same-directory",
      sourceRunId: "run:source",
    });
    assert.deepEqual(retry, result);
    assert.equal(
      [...fixture.commands.values()].filter((command) => command.type === "thread.fork").length,
      1,
    );
    const preparedBeforeFork = prepared.length;
    const worktreeInput = {
      source: { sessionId: source.sessionId },
      sessionId: "session:worktree-fork",
      requestId: "fork:worktree-request",
      acceptedAt: launch.acceptedAt,
      environment: "worktree" as const,
      sourceRunId: "run:source",
      runInEnvironmentPath: "environment.toml",
    };
    const worktree = yield* owner.fork(worktreeInput);
    assert.deepEqual(worktree.relocation, { from: "/worktrees/source", to: "/worktrees/fork" });
    assert.deepEqual(yield* owner.fork(worktreeInput), worktree);
    assert.equal(prepared.length, preparedBeforeFork + 1);
    assert.equal(prepared.at(-1)!.localEnvironmentConfigPath, "environment.toml");
    assert.equal(prepared.at(-1)!.sourceCwd, "/worktrees/source/packages/app");
    assert.equal(
      (yield* owner.inspect({ sessionId: worktree.sessionId })).thread.worktreePath,
      "/worktrees/fork/packages/app",
    );
    assert.equal(fixture.calls.filter((call) => call.method === "thread.snapshot").length, before);
  }),
);

it.effect.each([undefined, "run:missing", "run:active"])(
  "rejects an unavailable fork source %s before creating a Session",
  (sourceRunId) =>
    Effect.gen(function* () {
      const fixture = setup();
      const owner = yield* fixture.owner;
      const source = yield* owner.launch(launch);
      const current = fixture.snapshots.get(source.threadId)!;
      fixture.snapshots.set(source.threadId, {
        ...current,
        projection: {
          ...current.projection,
          runs:
            sourceRunId === undefined
              ? []
              : [{ id: "run:active", ordinal: 1, status: "running" } as never],
        },
      });
      const mutations = fixture.applied.length;
      const commands = fixture.commands.size;
      const result = yield* owner
        .fork({
          source: { sessionId: source.sessionId },
          sessionId: "session:invalid-fork",
          requestId: "fork:invalid",
          acceptedAt: launch.acceptedAt,
          environment: "same-directory",
          ...(sourceRunId === undefined ? {} : { sourceRunId }),
        })
        .pipe(Effect.result);
      assert.equal(result._tag, "Failure");
      assert.equal(fixture.applied.length, mutations);
      assert.equal(fixture.commands.size, commands);
      assert.isFalse(fixture.bindings.has("session:invalid-fork"));
    }),
);

it.effect("head forks freeze the Runtime-selected non-Git source before binding the Session", () =>
  Effect.gen(function* () {
    const fixture = setup();
    const owner = yield* fixture.owner;
    const source = yield* owner.launch(launch);
    const current = fixture.snapshots.get(source.threadId)!;
    fixture.snapshots.set(source.threadId, {
      ...current,
      projection: {
        ...current.projection,
        runs: [
          { id: "run:old", ordinal: 1, status: "completed", checkpointId: "checkpoint:old" },
          { id: "run:head", ordinal: 2, status: "interrupted", checkpointId: null },
          { id: "run:queued", ordinal: 3, status: "queued", checkpointId: null },
        ] as never,
      },
    });
    const before = fixture.calls.length;
    const orderBefore = fixture.order.length;
    const fork = yield* owner.fork({
      source: { sessionId: source.sessionId },
      sessionId: "session:head-fork",
      requestId: "fork:head",
      acceptedAt: launch.acceptedAt,
      environment: "same-directory",
    });
    assert.deepInclude(
      [...fixture.commands.values()].find((command) => command.type === "thread.fork"),
      { sourcePoint: { type: "run", runId: "run:head" } },
    );
    assert.equal(fixture.bindings.get(fork.sessionId)?.runtime_thread_id, fork.threadId);
    const order = fixture.order.slice(orderBefore);
    assert.isBelow(order.indexOf("thread.fork-source"), order.indexOf("core.bind"));
    assert.deepEqual(
      fixture.calls.slice(before).filter((call) => call.method === "thread.fork-source"),
      [{ method: "thread.fork-source", input: { threadId: source.threadId } }],
    );
    assert.isFalse(
      fixture.calls
        .slice(before)
        .some((call) =>
          ["thread.snapshot", "thread.history", "thread.control"].includes(call.method),
        ),
    );
  }),
);

it.effect(
  "Inbox forks preserve their destination title and settle a nullable workspace choice once",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: "nodex-inbox-fork-" });
        const worktreePath = join(directory, "worktree");
        const worktreeSources: Array<string | null> = [];
        const fixture = setup({
          prepareWorkspace: ({ sourceCwd, runInTarget }) =>
            Effect.sync(() => {
              const createsWorktree = runInTarget === "newWorktree";
              if (createsWorktree) worktreeSources.push(sourceCwd);
              const cwd = createsWorktree ? worktreePath : directory;
              return {
                location: {
                  cwd,
                  workspaceRoots: [cwd],
                  managedWorktreePath: createsWorktree ? cwd : null,
                  projectlessOutputDirectory: null,
                  projectlessWorkspaceBrowserRoot: null,
                },
                retain: Effect.void,
                attach: () => Effect.void,
              };
            }),
        });
        const owner = yield* fixture.owner;
        const source = yield* owner.launch(launch);
        const current = fixture.snapshots.get(source.threadId)!;
        fixture.snapshots.set(source.threadId, {
          ...current,
          projection: {
            ...current.projection,
            thread: {
              ...current.projection.thread,
              worktreePath: directory,
              ...(current.projection.thread.executionLocation
                ? {
                    executionLocation: {
                      ...current.projection.thread.executionLocation,
                      cwd: directory,
                    },
                  }
                : {}),
            },
            runs: [{ id: "run:finished", ordinal: 1, status: "completed" }] as never,
          },
        });
        fixture.titles.set("session:inbox-destination", "Reviewed follow-up");
        const input = {
          source: { sessionId: source.sessionId },
          sessionId: "session:inbox-destination",
          requestId: "inbox-fork:durable",
          acceptedAt: launch.acceptedAt,
          environment: "same-directory" as const,
        };
        const result = yield* owner
          .fork({ ...input, inbox: { newWorktree: true } })
          .pipe(Effect.result);
        assert.strictEqual(result._tag, "Failure");
        if (result._tag === "Failure") {
          assert.isTrue(result.failure.admissionRejected);
          assert.strictEqual(
            result.failure.message,
            "The source chat's execution directory is not a Git repository",
          );
        }
        const fork = yield* owner.fork({ ...input, inbox: { newWorktree: null } });
        const thread = fixture.snapshots.get(fork.threadId)!.projection.thread;
        assert.strictEqual(thread.title, "Reviewed follow-up");
        assert.strictEqual(thread.worktreePath, directory);
        assert.deepInclude(thread.forkedFrom, { type: "run", runId: "run:finished" });
        yield* Effect.promise(() => promisify(execFile)("git", ["init", directory]));
        // The execution directory changing while Inbox admission is retried cannot change the fork.
        assert.deepEqual(yield* owner.fork({ ...input, inbox: { newWorktree: null } }), fork);
        assert.strictEqual(
          [...fixture.commands.values()].filter(({ type }) => type === "thread.fork").length,
          1,
        );
        assert.isEmpty(worktreeSources);
        const withGit = {
          ...input,
          sessionId: "session:inbox-worktree",
          requestId: "inbox-fork:worktree",
          inbox: { newWorktree: null },
        };
        const isolated = yield* owner.fork(withGit);
        assert.deepEqual(isolated.relocation, { from: directory, to: worktreePath });
        assert.strictEqual(
          fixture.snapshots.get(isolated.threadId)?.projection.thread.worktreePath,
          worktreePath,
        );
        assert.deepEqual(yield* owner.fork(withGit), isolated);
        assert.deepEqual(worktreeSources, [directory]);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect.each(["conflict", "transport-loss"] as const)(
  "a destination binding %s prevents fork metadata and Core mutations",
  (reason) =>
    Effect.gen(function* () {
      const fixture = setup();
      const owner = yield* fixture.owner;
      const source = yield* owner.launch(launch);
      const failure = coreRuntimeError({
        operation: "workspace.read",
        reason: reason === "conflict" ? "operation" : "transport-loss",
        retryable: reason === "transport-loss",
        cause:
          reason === "conflict"
            ? new CoreModuleResponseError({
                code: "conflict",
                message: "Execution identity changed",
                retryable: false,
                recovery: { kind: "none" },
              })
            : new Error("Core connection closed before lookup completed"),
      });
      fixture.state.missingSessionLookupError = failure;
      const commands = fixture.commands.size;
      const mutations = fixture.applied.length;
      const result = yield* owner
        .fork({
          source: { sessionId: source.sessionId },
          sessionId: "session:unconfirmed-fork",
          requestId: "fork:unconfirmed-request",
          acceptedAt: launch.acceptedAt,
          environment: "same-directory",
        })
        .pipe(Effect.result);
      assert.equal(result._tag, "Failure");
      if (result._tag === "Failure") assert.equal(result.failure.cause, failure);
      assert.equal(fixture.commands.size, commands);
      assert.equal(fixture.applied.length, mutations);
      assert.equal(fixture.bindings.has("session:unconfirmed-fork"), false);
    }),
);

it.effect(
  "Project activity and archived history reads never acquire execution admission gates",
  () =>
    Effect.gen(function* () {
      const fixture = setup();
      const owner = yield* fixture.owner;
      const created = yield* owner.launch(launch);
      fixture.state.lifecycle = "archived";
      const before = fixture.calls.length;
      yield* owner.inspect({ sessionId: created.sessionId });
      assert.equal(fixture.state.gateDepth, 0);
      assert.deepEqual(yield* owner.projectActivity("project"), {
        snapshotSequence: 3,
        run: null,
        runtimeRequest: null,
        nativeBackground: null,
      });
      assert.isFalse(fixture.calls.slice(before).some((call) => call.method === "thread.snapshot"));
      assert.equal(
        (yield* owner.projectActivity("different-project").pipe(
          Effect.provideService(CoreApplicationAgent, {
            authority: { actor_project_id: "project" },
          } as never),
          Effect.result,
        ))._tag,
        "Success",
      );
    }),
);

it.effect("Runtime usage spans the complete launch saga and leaves inspections outside it", () =>
  Effect.gen(function* () {
    let writers = 0;
    const fixture = setup({
      writing: (effect) =>
        Effect.gen(function* () {
          writers++;
          return yield* effect;
        }),
    });
    const owner = yield* fixture.owner;
    const started = yield* owner.launch(launch);
    assert.equal(writers, 1);
    yield* owner.inspect({ sessionId: started.sessionId });
    yield* owner.read({ sessionId: started.sessionId });
    assert.equal(writers, 1);
    yield* owner.message({
      sessionId: started.sessionId,
      message: { messageId: "writer-message", text: "Next" },
    });
    assert.equal(writers, 2);
  }),
);

it.effect("Session lifecycle waits for the handoff lane while stop remains available", () =>
  Effect.gen(function* () {
    for (const kind of ["archive", "delete", "move"] as const) {
      const fixture = setup();
      const owner = yield* fixture.owner;
      const started = yield* owner.launch(launch);
      const active = fixture.snapshots.get(started.threadId)!;
      fixture.snapshots.set(started.threadId, {
        ...active,
        projection: { ...active.projection, runs: [{ id: "active", status: "running" } as never] },
      });
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const handoff = yield* owner
        .withExecutionLocation(
          started.sessionId,
          Effect.gen(function* () {
            setExecutionHold(fixture, started.threadId, true);
            yield* Deferred.succeed(entered, undefined);
            yield* Deferred.await(release);
            setExecutionHold(fixture, started.threadId, false);
          }),
        )
        .pipe(Effect.forkChild);
      yield* Deferred.await(entered);
      const operation =
        kind === "archive"
          ? owner
              .archiveSession({ operationId: kind, payload: { sessionId: started.sessionId } })
              .pipe(Effect.asVoid)
          : kind === "delete"
            ? owner
                .deleteSession({ operationId: kind, payload: { sessionId: started.sessionId } })
                .pipe(Effect.asVoid)
            : owner
                .moveSession({
                  operationId: kind,
                  sessionId: started.sessionId,
                  projectId: "other",
                })
                .pipe(Effect.asVoid);
      const attempt = yield* operation.pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      assert.isTrue(fixture.bindings.has(started.sessionId));
      assert.isFalse(fixture.state.archived);
      assert.strictEqual(fixture.bindings.get(started.sessionId)?.project_id, "project");
      assert.notInclude(fixture.order, `core.${kind}`);
      assert.isFalse(fixture.applied.some((value) => value.intent.kind === "move_session"));
      assert.deepEqual(yield* owner.stop({ sessionId: started.sessionId, runId: "active" }), {
        stopped: true,
      });
      assert.isTrue(
        fixture.calls.some(
          (call) =>
            call.method === "command.dispatch" &&
            (call.input as AgentRuntimeOperations["command.dispatch"]["input"]).command.type ===
              "run.interrupt",
        ),
      );
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(handoff);
      yield* Fiber.join(attempt);
      if (kind === "archive") assert.isTrue(fixture.state.archived);
      if (kind === "delete") assert.isFalse(fixture.bindings.has(started.sessionId));
      if (kind === "move")
        assert.strictEqual(fixture.bindings.get(started.sessionId)?.project_id, "other");
    }
  }),
);

it.effect(
  "durable handoff recovery rejects destructive Session lifecycle before Core mutation",
  () =>
    Effect.gen(function* () {
      for (const kind of ["archive", "delete", "move"] as const) {
        const fixture = setup();
        const owner = yield* fixture.owner;
        const started = yield* owner.launch(launch);
        setExecutionHold(fixture, started.threadId, true);
        const operation =
          kind === "archive"
            ? owner
                .archiveSession({ operationId: kind, payload: { sessionId: started.sessionId } })
                .pipe(Effect.asVoid)
            : kind === "delete"
              ? owner
                  .deleteSession({ operationId: kind, payload: { sessionId: started.sessionId } })
                  .pipe(Effect.asVoid)
              : owner
                  .moveSession({
                    operationId: kind,
                    sessionId: started.sessionId,
                    projectId: "other",
                  })
                  .pipe(Effect.asVoid);
        assert.strictEqual((yield* operation.pipe(Effect.result))._tag, "Failure");
        assert.isTrue(fixture.bindings.has(started.sessionId));
        assert.isFalse(fixture.state.archived);
        assert.strictEqual(fixture.bindings.get(started.sessionId)?.project_id, "project");
        assert.notInclude(fixture.order, `core.${kind}`);
        assert.isFalse(fixture.applied.some((value) => value.intent.kind === "move_session"));
        setExecutionHold(fixture, started.threadId, false);
        yield* operation;
        if (kind === "archive") assert.isTrue(fixture.state.archived);
        if (kind === "delete") assert.isFalse(fixture.bindings.has(started.sessionId));
        if (kind === "move")
          assert.strictEqual(fixture.bindings.get(started.sessionId)?.project_id, "other");
      }
    }),
);

it.effect(
  "closing archived Project execution rechecks current authority and never loads transcript history",
  () =>
    Effect.gen(function* () {
      const fixture = setup();
      const owner = yield* fixture.owner;
      fixture.state.lifecycle = "archived";
      assert.deepEqual(yield* owner.closeProjectExecution("project"), { closedBindings: 2 });
      assert.isFalse(
        fixture.calls.some(
          (call) => call.method === "thread.snapshot" || call.method === "thread.control",
        ),
      );
      fixture.state.denyAgent = true;
      assert.equal(
        (yield* owner
          .closeProjectExecution("project")
          .pipe(Effect.provideService(CoreApplicationAgent, agent), Effect.result))._tag,
        "Failure",
      );
      fixture.state.denyAgent = false;
      yield* owner
        .closeProjectExecution("foreign")
        .pipe(Effect.provideService(CoreApplicationAgent, agent));
      assert.equal(fixture.calls.at(-1)?.method, "project.close");
    }),
);

it.effect(
  "reconciles Core-only placement changes before child execution and both Project activity reads",
  () =>
    Effect.gen(function* () {
      const fixture = setup();
      const owner = yield* fixture.owner;
      const started = yield* owner.launch(launch);
      fixture.snapshots.set("child", snapshot("child", started.threadId));
      fixture.bindings.set(started.sessionId, {
        ...fixture.bindings.get(started.sessionId)!,
        project_id: "other",
      });
      fixture.calls.length = 0;
      yield* owner.message({
        sessionId: started.sessionId,
        threadId: "child",
        message: { messageId: "moved-message", text: "Continue" },
      });
      assert.equal(fixture.snapshots.get(started.threadId)?.projection.thread.projectId, "other");
      assert.equal(fixture.snapshots.get("child")?.projection.thread.projectId, "other");
      assert.isFalse(fixture.calls.some((call) => call.method === "thread.snapshot"));
      fixture.bindings.set(started.sessionId, {
        ...fixture.bindings.get(started.sessionId)!,
        project_id: "third",
      });
      yield* owner.projectActivity("other");
      assert.equal(fixture.snapshots.get(started.threadId)?.projection.thread.projectId, "third");
      yield* owner.projectActivity("third");
      assert.isFalse(
        fixture.calls.some(
          (call) =>
            call.method === "thread.snapshot" ||
            call.method === "thread.control" ||
            call.method === "thread.history",
        ),
      );
    }),
);

it.effect(
  "moves a bound Session without changing execution identity and keeps empty Profile lifecycle checks cold",
  () =>
    Effect.gen(function* () {
      const fixture = setup();
      const owner = yield* fixture.owner;
      const started = yield* owner.launch(launch);
      yield* owner.moveSession({
        operationId: "move:one",
        sessionId: started.sessionId,
        projectId: "other",
      });
      assert.equal(fixture.bindings.get(started.sessionId)?.runtime_thread_id, started.threadId);
      assert.equal(fixture.snapshots.get(started.threadId)?.projection.thread.projectId, "other");
      const cold = setup({ runtimeExists: Effect.succeed(false) });
      const coldOwner = yield* cold.owner;
      assert.deepEqual(yield* coldOwner.projectActivity("project"), {
        snapshotSequence: 0,
        run: null,
        runtimeRequest: null,
        nativeBackground: null,
      });
      assert.deepEqual(yield* coldOwner.closeProjectExecution("project"), { closedBindings: 0 });
      assert.deepEqual(cold.calls, []);
    }),
);

it.effect(
  "retries an admitted launch after a Core Session move using current placement and one durable message",
  () =>
    Effect.gen(function* () {
      const fixture = setup();
      const owner = yield* fixture.owner;
      const started = yield* owner.launch(launch);
      fixture.bindings.set(started.sessionId, {
        ...fixture.bindings.get(started.sessionId)!,
        project_id: "moved",
      });
      const appliedCount = fixture.applied.length;
      const commandCount = fixture.commands.size;
      const resumed = yield* owner.launch({
        ...launch,
        sourceRoot: "/old-source-no-longer-configured",
      });
      assert.equal(resumed.sessionId, started.sessionId);
      assert.equal(resumed.threadId, started.threadId);
      assert.equal(resumed.projectId, "moved");
      assert.equal(fixture.applied.length, appliedCount);
      assert.equal(fixture.commands.size, commandCount + 1);
      assert.equal(fixture.snapshots.get(started.threadId)?.projection.thread.projectId, "moved");
      assert.isFalse(
        fixture.calls.some(
          (call) => call.method === "thread.snapshot" || call.method === "thread.history",
        ),
      );
    }),
);

it.effect(
  "captures NFM intelligence and planning before binding and workspace creation and retries once",
  () =>
    Effect.gen(function* () {
      let workspaceCalls = 0;
      const fixture = setup({
        prepareWorkspace: () =>
          Effect.sync(() => {
            workspaceCalls++;
            assert.equal(
              fixture.calls.filter((call) => call.method === "providers.read").length,
              1,
            );
            // The product Session is admitted before any workspace work starts.
            assert.equal(fixture.applied.length, 1);
            return {
              location: { cwd: "/workspace", branch: null, worktreePath: null },
              retain: Effect.void,
              attach: () => Effect.void,
            } as never;
          }),
      });
      const owner = yield* fixture.owner;
      const input = {
        ...launch,
        modelSelection: { instanceId: "codex", model: "model-a" },
        message: {
          ...launch.message,
          agentConfigs: [
            { mode: "default", reasoning: "high" },
            { mode: "plan", provider: "openai", model: "model-b", reasoning: "low", speed: "fast" },
          ],
        },
      } satisfies AgentRuntimeLaunch;
      const result = yield* owner.launch(input);
      yield* owner.launch(input);
      assert.equal(workspaceCalls, 1);
      const created = [...fixture.commands.values()].find(
        (command) => command.type === "thread.create",
      )!;
      assert.equal(created.type, "thread.create");
      if (created.type !== "thread.create") return;
      assert.equal(created.interactionMode, "plan");
      assert.deepEqual(created.modelSelection, {
        instanceId: "codex",
        model: "model-b",
        options: [
          { id: "reasoningEffort", value: "low" },
          { id: "serviceTier", value: "fast" },
        ],
      });
      const submitted = [...fixture.commands.values()].filter(
        (command) => command.type === "message.dispatch",
      );
      assert.equal(submitted.length, 1);
      assert.equal(submitted[0]?.messageId, input.message.messageId);
      assert.deepEqual(submitted[0]?.modelSelection, created.modelSelection);
      assert.equal(submitted[0]?.interactionMode, "plan");
      assert.equal(result.sessionId, input.sessionId);
      assert.isFalse(
        fixture.calls.some(
          (call) => call.method === "thread.snapshot" || call.method === "thread.history",
        ),
      );
    }),
);

it.effect(
  "rejects invalid or non-Codex Agent config before creating workspace or execution metadata",
  () =>
    Effect.gen(function* () {
      for (const [selection, config] of [
        [{ instanceId: "claude", model: "claude-sonnet" }, { mode: "plan" }],
        [{ instanceId: "codex", model: "model-a" }, { provider: "anthropic" }],
        [{ instanceId: "codex", model: "model-a" }, { model: "missing" }],
        [{ instanceId: "codex", model: "model-a" }, { reasoning: "unknown" }],
        [{ instanceId: "codex", model: "model-a" }, { speed: "unknown" }],
        [{ instanceId: "codex", model: "model-a" }, { unknownAttributes: ["harness"] }],
      ] satisfies Array<
        [
          AgentRuntimeLaunch["modelSelection"],
          import("../../shared/types").CodexPromptAgentConfigInput,
        ]
      >) {
        let workspaces = 0;
        const fixture = setup({
          prepareWorkspace: () =>
            Effect.sync(() => {
              workspaces++;
              throw new Error("Unexpected workspace");
            }),
        });
        const owner = yield* fixture.owner;
        const rejected = yield* owner
          .launch({
            ...launch,
            modelSelection: selection,
            message: { ...launch.message, agentConfigs: [config] },
          })
          .pipe(Effect.result);
        assert.equal(rejected._tag, "Failure");
        assert.equal(workspaces, 0);
        assert.equal(fixture.commands.size, 0);
        assert.equal(fixture.bindings.size, 0);
      }
    }),
);

it.effect(
  "parses raw Markdown lines, respects structured input and queues overrides without steering",
  () =>
    Effect.gen(function* () {
      const fixture = setup();
      const owner = yield* fixture.owner;
      const created = yield* owner.launch({
        ...launch,
        modelSelection: { instanceId: "codex", model: "model-a" },
      });
      const markdown = {
        sessionId: created.sessionId,
        message: {
          messageId: "message:markdown",
          text: ':agent-config{mode="plan" reasoning="high" speed="standard"}\nNext task',
        },
      };
      const invalid = yield* owner.message({ ...markdown, intent: "steer" }).pipe(Effect.result);
      assert.equal(invalid._tag, "Failure");
      assert.isFalse(
        [...fixture.commands.values()].some(
          (command) =>
            command.type === "message.dispatch" && command.messageId === markdown.message.messageId,
        ),
      );
      yield* owner.message(markdown);
      const command = [...fixture.commands.values()].find(
        (value) => value.type === "message.dispatch" && value.messageId === "message:markdown",
      )!;
      if (command.type !== "message.dispatch") throw new Error("Expected message command");
      assert.equal(command.text, "Next task");
      assert.equal(command.interactionMode, "plan");
      assert.deepEqual(command.modelSelection?.options, [
        { id: "reasoningEffort", value: "high" },
        { id: "serviceTier", value: "default" },
      ]);
      assert.equal(command.dispatchMode.type, "queue_after_active");
      assert.isUndefined(command.deliveryIntent);
      yield* owner.message({
        sessionId: created.sessionId,
        message: {
          messageId: "message:inherit",
          text: "Inherit current preferences",
          agentConfigs: [{}],
        },
      });
      const inherited = [...fixture.commands.values()].find(
        (value) => value.type === "message.dispatch" && value.messageId === "message:inherit",
      )!;
      if (inherited.type !== "message.dispatch") throw new Error("Expected inherited message");
      assert.equal(inherited.interactionMode, "default");
      assert.deepEqual(inherited.modelSelection?.options, [
        { id: "reasoningEffort", value: "medium" },
        { id: "serviceTier", value: "default" },
      ]);
      const catalogCount = fixture.calls.filter((call) => call.method === "providers.read").length;
      yield* owner.message({
        sessionId: created.sessionId,
        message: {
          messageId: "message:literal",
          text: ':agent-config{model="missing"}\n\nLiteral',
          agentConfigs: [],
        },
      });
      const literal = [...fixture.commands.values()].find(
        (value) => value.type === "message.dispatch" && value.messageId === "message:literal",
      )!;
      assert.equal(
        literal.type === "message.dispatch" && literal.text,
        ':agent-config{model="missing"}\n\nLiteral',
      );
      assert.equal(
        fixture.calls.filter((call) => call.method === "providers.read").length,
        catalogCount,
      );
      yield* owner.queue({
        sessionId: created.sessionId,
        requestId: "edit:markdown",
        action: "edit",
        runId: "queued",
        message: {
          messageId: "message:queued",
          text: "Edited task",
          agentConfigs: [{ model: "model-b", mode: "default" }],
        },
      });
      const edited = [...fixture.commands.values()].find(
        (value) => value.type === "queued-run.edit",
      )!;
      if (edited.type !== "queued-run.edit") throw new Error("Expected queued edit");
      assert.equal(edited.interactionMode, "default");
      assert.equal(edited.modelSelection?.model, "model-b");
      assert.equal(edited.text, "Edited task");
      // A Member's edit from another Device replaces the queued files with the ones it carries.
      yield* owner.queue({
        sessionId: created.sessionId,
        requestId: "edit:files",
        action: "edit",
        runId: "queued",
        message: { messageId: "message:queued", text: "Edited with notes" },
        resources: [
          {
            source: "/host/exports/notes.md",
            name: "notes.md",
            mimeType: "text/markdown",
            sizeBytes: 9,
          },
        ],
      });
      const withFiles = [...fixture.commands.values()].findLast(
        (value) => value.type === "queued-run.edit",
      )!;
      if (withFiles.type !== "queued-run.edit") throw new Error("Expected queued edit");
      assert.equal(withFiles.text, "Edited with notes");
      assert.deepEqual(
        withFiles.attachments?.map(({ name }) => name),
        ["notes.md"],
      );
    }),
);

it.effect(
  "answers Session-origin questions with unknown Run and refuses stale or fabricated attribution without transcript reads",
  () =>
    Effect.gen(function* () {
      const fixture = setup();
      const owner = yield* fixture.owner;
      const result = yield* owner.launch(launch);
      const current = fixture.snapshots.get(result.threadId)!;
      const request = {
        id: "question:session",
        nodeId: "question:node",
        kind: "user_input",
        providerTurnId: null,
        status: "pending",
        responseCapability: { type: "live", providerSessionId: "native-session" },
      };
      fixture.snapshots.set(result.threadId, {
        ...current,
        projection: {
          ...current.projection,
          runs: [
            { id: "completed-a", status: "completed" },
            { id: "foreground-b", status: "running" },
          ] as never,
          nodes: [
            { id: "question:node", threadId: result.threadId, runId: null, providerTurnId: null },
          ] as never,
          runtimeRequests: [request] as never,
        },
      });
      const before = fixture.calls.length;
      const source = {
        sessionId: result.sessionId,
        requestId: request.id,
        runId: null,
        answers: { question: ["Yes"] },
      };
      assert.equal(
        (yield* owner.respond({ ...source, runId: "foreground-b" }).pipe(Effect.result))._tag,
        "Failure",
      );
      yield* owner.respond(source);
      const responses = [...fixture.commands.values()].filter(
        (command) => command.type === "runtime-request.respond",
      );
      assert.equal(responses.length, 1);
      assert.equal(responses[0]?.requestId, request.id);
      assert.deepEqual(responses[0]?.answers, source.answers);
      assert.isFalse(
        fixture.calls
          .slice(before)
          .some((call) => call.method === "thread.snapshot" || call.method === "thread.history"),
      );
      const pending = fixture.snapshots.get(result.threadId)!;
      fixture.snapshots.set(result.threadId, {
        ...pending,
        projection: {
          ...pending.projection,
          runtimeRequests: [
            {
              ...request,
              status: "expired",
              responseCapability: { type: "not_resumable", reason: "Native connection closed" },
            },
          ] as never,
        },
      });
      assert.equal((yield* owner.respond(source).pipe(Effect.result))._tag, "Failure");
      assert.equal(
        [...fixture.commands.values()].filter(
          (command) => command.type === "runtime-request.respond",
        ).length,
        1,
      );
    }),
);

it.effect(
  "a person's message that starts a Run carries interactive state the Agent has not seen",
  () =>
    Effect.gen(function* () {
      const parts = [{ path: "/responses/chart.html", state: { selected: 2 } }];
      let unsent: { key: string; parts: readonly unknown[] } | undefined = {
        key: "state:1",
        parts,
      };
      const marked: string[] = [];
      const fixture = setup({
        interactiveState: {
          unsent: () => Effect.succeed(unsent),
          sent: (_threadId, key) =>
            Effect.sync(() => {
              marked.push(key);
              unsent = undefined;
            }),
        },
      });
      const owner = yield* fixture.owner;
      const launched = yield* owner.launch(launch);
      const settle = () => {
        const current = fixture.snapshots.get(launched.threadId)!;
        fixture.snapshots.set(launched.threadId, {
          ...current,
          projection: {
            ...current.projection,
            runs: current.projection.runs.map((run) => ({ ...run, status: "completed" }) as never),
          },
        });
      };
      const dispatched = (messageId: string) =>
        [...fixture.commands.values()].find(
          (command) => command.type === "message.dispatch" && command.messageId === messageId,
        ) as Extract<AgentCommand, { type: "message.dispatch" }>;
      settle();
      yield* owner.message({
        sessionId: launch.sessionId,
        message: { messageId: "message:state", text: "Use the selection" },
      });
      const carried = dispatched("message:state");
      assert.equal(carried.text, "Use the selection");
      assert.equal(carried.context?.records[0]?.label, "Interactive response state");
      assert.deepEqual(
        (carried.context?.records[0] as { payload: { items: unknown } } | undefined)?.payload.items,
        parts,
      );
      assert.deepEqual(marked, ["state:1"]);

      // Unchanged state is not offered again.
      settle();
      yield* owner.message({
        sessionId: launch.sessionId,
        message: { messageId: "message:plain", text: "Thanks" },
      });
      assert.equal(dispatched("message:plain").text, "Thanks");

      // A steer leaves new state for a later message that starts a Run.
      unsent = { key: "state:2", parts };
      settle();
      yield* owner.message({
        sessionId: launch.sessionId,
        message: { messageId: "message:steer", text: "Also this" },
        intent: "steer",
      });
      assert.equal(dispatched("message:steer").text, "Also this");
      assert.deepEqual(marked, ["state:1"]);
    }),
);

const importPreparationRefusal = () =>
  new AgentRuntimeApplicationError({
    operation: "import",
    message: "Choose an existing working directory for the imported chat.",
    admissionRejected: true,
  });
const preparedImport = Effect.succeed({ title: codexImport.title, model: codexImport.model });

it.effect(
  "proves a validation refusal before admission, then accepts corrected parameters as a new request",
  () =>
    Effect.gen(function* () {
      const fixture = setup();
      const owner = yield* fixture.owner;
      const first = yield* submitFixtureNativeImport(
        owner,
        codexImport,
        Effect.fail(importPreparationRefusal()),
      );
      assert.deepEqual(first, {
        kind: "not_admitted",
        message: importPreparationRefusal().message,
      });
      assert.equal(fixture.bindings.size, 0);
      assert.equal(fixture.imports.size, 0);
      const corrected = {
        ...codexImport,
        requestId: "019d0000-0000-7000-8000-000000000003",
        cwd: "/corrected/workspace",
      };
      const result = yield* submitFixtureNativeImport(owner, corrected, preparedImport);
      assert.equal(result.kind, "imported");
      assert.equal([...fixture.imports.values()][0]?.cwd, corrected.cwd);
      assert.equal(fixture.bindings.size, 1);
    }),
);

it.effect("source/model/Project validation is definitive only before the binding attempt", () =>
  Effect.gen(function* () {
    for (const change of [
      (fixture: ReturnType<typeof setup>) => {
        fixture.state.nativeImportSourceHome = "/different-history";
      },
      (fixture: ReturnType<typeof setup>) => {
        fixture.state.codexModelsAvailable = false;
      },
      (fixture: ReturnType<typeof setup>) => {
        fixture.state.lifecycle = "archived";
      },
    ]) {
      const fixture = setup();
      change(fixture);
      const owner = yield* fixture.owner;
      assert.equal(
        (yield* submitFixtureNativeImport(owner, codexImport, preparedImport)).kind,
        "not_admitted",
      );
      assert.equal(fixture.bindings.size, 0);
    }
    const fixture = setup();
    const owner = yield* fixture.owner;
    assert.equal(
      (yield* submitFixtureNativeImport(
        owner,
        codexImport,
        Effect.fail(new Error("Source transport disconnected")),
      ).pipe(Effect.result))._tag,
      "Failure",
    );
    fixture.state.failCore = true;
    assert.equal(
      (yield* submitFixtureNativeImport(owner, codexImport, preparedImport).pipe(Effect.result))
        ._tag,
      "Failure",
    );
    assert.equal(fixture.bindings.size, 0);
  }),
);

it.effect(
  "partial or complete admission never returns not_admitted, even when later validation fails",
  () =>
    Effect.gen(function* () {
      const fixture = setup();
      const owner = yield* fixture.owner;
      fixture.state.failCodexImportBeforeCommit = true;
      assert.equal(
        (yield* submitFixtureNativeImport(owner, codexImport, preparedImport).pipe(Effect.result))
          ._tag,
        "Failure",
      );
      assert.equal(fixture.bindings.size, 1);
      assert.equal(
        (yield* submitFixtureNativeImport(
          owner,
          codexImport,
          Effect.fail(importPreparationRefusal()),
        ).pipe(Effect.result))._tag,
        "Failure",
      );
      fixture.state.failCodexImportBeforeCommit = false;
      const completed = yield* owner.submitNativeImport(
        codexImport,
        preparedImport,
        Effect.die("Retry must retain the admitted Project without resolving placement again"),
      );
      assert.equal(completed.kind, "imported");
      assert.equal(completed.kind === "imported" && completed.projectId, codexImport.projectId);
      assert.deepEqual(
        yield* submitFixtureNativeImport(
          owner,
          codexImport,
          Effect.fail(importPreparationRefusal()),
        ),
        completed,
      );
      assert.equal(
        (yield* submitFixtureNativeImport(
          owner,
          { ...codexImport, cwd: "/changed" },
          preparedImport,
        ).pipe(Effect.result))._tag,
        "Failure",
      );
      assert.equal(fixture.imports.size, 1);
    }),
);

it.effect(
  "serializes the no-binding rejection proof with a concurrent attempt of the same request",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = setup();
        const owner = yield* fixture.owner;
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        let secondPrepared = false;
        const first = yield* submitFixtureNativeImport(
          owner,
          codexImport,
          Effect.gen(function* () {
            yield* Deferred.succeed(started, undefined);
            yield* Deferred.await(release);
            return yield* importPreparationRefusal();
          }),
        ).pipe(Effect.forkChild);
        yield* Deferred.await(started);
        const second = yield* submitFixtureNativeImport(
          owner,
          codexImport,
          Effect.sync(() => {
            secondPrepared = true;
            return { title: codexImport.title, model: codexImport.model };
          }),
        ).pipe(Effect.forkChild);
        yield* Effect.yieldNow;
        assert.equal(secondPrepared, false);
        assert.equal(fixture.bindings.size, 0);
        yield* Deferred.succeed(release, undefined);
        assert.equal((yield* Fiber.join(first)).kind, "not_admitted");
        assert.equal((yield* Fiber.join(second)).kind, "imported");
        assert.equal(fixture.bindings.size, 1);
        assert.equal(fixture.imports.size, 1);
      }),
    ),
);

it.effect(
  "preserves only known rejected search cursor failures as actionable application errors",
  () =>
    Effect.gen(function* () {
      for (const test of [
        {
          reason: "rejected",
          tag: "SessionSearchError",
          engineReason: "cursor_stale",
          expected: "cursor_stale",
        },
        {
          reason: "rejected",
          tag: "SessionSearchError",
          engineReason: "invalid_cursor",
          expected: "invalid_cursor",
        },
        {
          reason: "closed",
          tag: "SessionSearchError",
          engineReason: "cursor_stale",
          expected: undefined,
        },
        {
          reason: "rejected",
          tag: "OtherError",
          engineReason: "cursor_stale",
          expected: undefined,
        },
      ] as const) {
        const error = new AgentRuntimeProcessError({
          reason: test.reason,
          message: "Remote failure",
          engineTag: test.tag,
          engineReason: test.engineReason,
        });
        const fixture = setup({
          connect: Effect.succeed({
            identity: {
              runtimeId: "runtime",
              runtimeGeneration: "generation",
              schemaVersion: 1,
              databasePath: "/db",
              mcpEndpoint: "http://127.0.0.1",
              lastSequence: 0,
            },
            request: () => Effect.fail(error),
          } as AgentRuntimeApplicationConnection),
        });
        const owner = yield* fixture.owner;
        const requests: readonly Effect.Effect<unknown, AgentRuntimeApplicationError>[] = [
          owner.sessionSearch({ query: "alpha", cursor: "pending" }),
          owner.sessionSearchResolve({ query: "alpha", references: [] }),
        ];
        for (const request of requests) {
          const result = yield* request.pipe(Effect.flip);
          assert.equal(result.cursorReason, test.expected);
        }
      }
    }),
);

it.effect("records the conversation whose message starts a chat as that message's sender", () =>
  Effect.gen(function* () {
    const fixture = setup();
    const owner = yield* fixture.owner;
    yield* owner.launch({
      ...launch,
      sender: { threadId: "nodex:thread:caller", runId: "run:caller" },
    });
    const first = [...fixture.commands.values()].find(
      (command) => command.type === "message.dispatch",
    );
    assert.deepInclude(first, { senderThreadId: "nodex:thread:caller", senderRunId: "run:caller" });
  }),
);

it.effect("names a chat by its Session and a subagent by its own title, each with its Agent", () =>
  Effect.gen(function* () {
    const fixture = setup();
    const owner = yield* fixture.owner;
    const launched = yield* owner.launch(launch);
    fixture.titles.set(launched.sessionId, "Passkey sign-in");
    const root = fixture.snapshots.get(launched.threadId)!;
    fixture.snapshots.set("child", {
      ...root,
      projection: {
        ...root.projection,
        thread: {
          ...root.projection.thread,
          id: "child",
          title: "WebAuthn routes",
          providerDriver: "codex",
          modelSelection: {
            instanceId: "codex",
            model: "gpt-6.1-sol",
            options: [{ id: "reasoningEffort", value: "xhigh" }],
          },
          lineage: {
            ...root.projection.thread.lineage,
            rootThreadId: launched.threadId,
            parentThreadId: launched.threadId,
            relationshipToParent: "subagent",
          },
        } as never,
      },
    });

    const chat = yield* owner.identify(launched.threadId);
    assert.deepInclude(chat, {
      threadId: launched.threadId,
      sessionId: launched.sessionId,
      title: "Passkey sign-in",
      role: "chat",
      archived: false,
      host: null,
    });
    assert.deepEqual(yield* owner.identify("child"), {
      threadId: "child",
      sessionId: launched.sessionId,
      title: "WebAuthn routes",
      role: "subagent",
      agent: { kind: "codex", providerInstanceId: "codex", model: "gpt-6.1-sol", effort: "xhigh" },
      archived: false,
      host: null,
    });
    const workflowThreadId = "thread:provider:claudeAgent:native-thread:task-workflow";
    const child = fixture.snapshots.get("child")!;
    fixture.snapshots.set(workflowThreadId, {
      ...child,
      projection: {
        ...child.projection,
        thread: {
          ...child.projection.thread,
          id: workflowThreadId,
          title: "passkey-rollout",
          workflowRun: true,
          providerDriver: "claudeAgent",
          modelSelection: {
            instanceId: "claudeAgent",
            model: "claude-opus-5",
            options: [{ id: "effort", value: "high" }],
          },
        } as never,
      },
    });
    assert.deepEqual(yield* owner.identify(workflowThreadId), {
      threadId: workflowThreadId,
      sessionId: launched.sessionId,
      title: "passkey-rollout",
      role: "subagent",
      workflowRun: true,
      agent: {
        kind: "claudeAgent",
        providerInstanceId: "claudeAgent",
        model: "claude-opus-5",
        effort: "high",
      },
      archived: false,
      host: null,
    });
    assert.isNull(yield* owner.identify("nodex:thread:missing"));

    fixture.state.archived = true;
    assert.isTrue((yield* owner.identify(launched.threadId))?.archived);
  }),
);

it.effect(
  "routes resource-only sends to a verified child and returns the canonical delivery result",
  () =>
    Effect.gen(function* () {
      const fixture = setup();
      const owner = yield* fixture.owner;
      const launched = yield* owner.launch(launch);
      const root = fixture.snapshots.get(launched.threadId)!;
      fixture.snapshots.set("child", {
        ...root,
        projection: {
          ...root.projection,
          thread: {
            ...root.projection.thread,
            id: "child",
            lineage: {
              ...root.projection.thread.lineage,
              rootThreadId: launched.threadId,
              parentThreadId: launched.threadId,
              relationshipToParent: "subagent",
            },
          },
        },
      });
      const resources = [
        {
          name: "report.txt",
          mimeType: "text/plain",
          sizeBytes: 6,
          source: "/authorized/export/report.txt",
        },
      ];
      const before = fixture.calls.length;
      const delivered = yield* owner.sendMessage({
        sessionId: launched.sessionId,
        threadId: "child",
        mode: "queue",
        resources,
        message: { messageId: "message:resource", text: "" },
        senderThreadId: launched.threadId,
      });
      assert.equal(delivered.threadId, "child");
      assert.equal(delivered.delivery, "queued");
      assert.equal(delivered.runId, "run:canonical-delivery");
      const calls = fixture.calls.slice(before);
      const imported = calls.find((call) => call.method === "attachments.import")!;
      assert.equal((imported.input as { threadId: string }).threadId, "child");
      const sent = calls.find((call) => call.method === "thread.send")!;
      assert.deepEqual((sent.input as { attachments: unknown }).attachments, [
        {
          type: "file",
          id: "imported_0",
          name: "report.txt",
          mimeType: "text/plain",
          sizeBytes: 6,
        },
      ]);
      assert.isFalse(calls.some((call) => call.method === "command.dispatch"));
      fixture.snapshots.set("foreign", snapshot("foreign", "foreign-root"));
      const invalidBefore = fixture.calls.length;
      assert.equal(
        (yield* owner
          .sendMessage({
            sessionId: launched.sessionId,
            threadId: "foreign",
            mode: "queue",
            resources,
            message: { messageId: "message:forged", text: "" },
          })
          .pipe(Effect.result))._tag,
        "Failure",
      );
      assert.isFalse(
        fixture.calls
          .slice(invalidBefore)
          .some((call) => call.method === "attachments.import" || call.method === "thread.send"),
      );
    }),
);

it.effect(
  "recovers accepted message delivery before reimporting resources or checking changed Plan/model settings",
  () =>
    Effect.gen(function* () {
      const fixture = setup();
      const owner = yield* fixture.owner;
      const launched = yield* owner.launch(launch);
      fixture.state.messageReplay = {
        sequence: 1,
        messageId: "message:accepted",
        runId: "run:accepted",
        status: "completed",
        delivery: "queued",
      };
      const before = fixture.calls.length;
      const result = yield* owner.sendMessage({
        sessionId: launched.sessionId,
        mode: "queue",
        messageFingerprint: "a".repeat(64),
        modeLimit: { runtimeMode: "full-access", interactionMode: "plan" },
        resources: [
          { name: "gone.png", mimeType: "image/png", sizeBytes: 10, source: "/removed/source.png" },
        ],
        message: {
          messageId: "message:accepted",
          text: "",
          modelSelection: { instanceId: "removed-provider", model: "removed-model" },
        },
      });
      assert.equal(result.runId, "run:accepted");
      assert.equal(result.delivery, "queued");
      const calls = fixture.calls.slice(before);
      assert.isTrue(calls.some((call) => call.method === "thread.message-replay"));
      assert.isFalse(
        calls.some((call) =>
          ["attachments.import", "providers.read", "thread.send", "command.dispatch"].includes(
            call.method,
          ),
        ),
      );
      fixture.state.denyAgent = true;
      const revokedBefore = fixture.calls.length;
      const revoked = yield* owner
        .replayMessage({
          sessionId: launched.sessionId,
          messageId: "message:accepted",
          fingerprint: "a".repeat(64),
        })
        .pipe(Effect.provideService(CoreApplicationAgent, agent), Effect.result);
      assert.equal(revoked._tag, "Failure");
      assert.isFalse(
        fixture.calls.slice(revokedBefore).some((call) => call.method === "thread.message-replay"),
      );
    }),
);

it.effect(
  "a recovered draft launch keeps its first-message receipt ahead of mutable preparation",
  () =>
    Effect.gen(function* () {
      const fixture = setup();
      const owner = yield* fixture.owner;
      const input = { ...launch, messageFingerprint: "a".repeat(64) };
      const launched = yield* owner.launch(input);
      fixture.state.messageReplay = {
        sequence: 1,
        messageId: launch.message.messageId,
        runId: "run:accepted",
        status: "running",
        delivery: "started",
      };
      const before = fixture.calls.length;
      const retry = yield* owner.launch({
        ...input,
        modeLimit: { runtimeMode: "full-access", interactionMode: "plan" },
        interactionMode: "default",
        resources: [
          { name: "gone.png", mimeType: "image/png", sizeBytes: 10, source: "/removed/source.png" },
        ],
      });
      assert.deepEqual(retry, launched);
      assert.isFalse(
        fixture.calls
          .slice(before)
          .some((call) =>
            ["attachments.import", "providers.read", "command.dispatch"].includes(call.method),
          ),
      );
    }),
);

it.effect(
  "resumes an interrupted Plan draft from its retained model and owned resources without default hydration",
  () =>
    Effect.gen(function* () {
      const fixture = setup();
      const owner = yield* fixture.owner;
      fixture.state.failThreadCreate = true;
      const input = {
        ...launch,
        runtimeMode: "full-access" as const,
        messageFingerprint: "a".repeat(64),
        interactionMode: "plan" as const,
        modeLimit: { runtimeMode: "full-access" as const, interactionMode: "plan" as const },
        modelSelection: { instanceId: "codex", model: "model-b" },
        resources: [
          {
            name: "draft.txt",
            mimeType: "text/plain",
            sizeBytes: 7,
            source: "/authorized/draft.txt",
          },
        ],
        message: { messageId: "message:draft-interrupted", text: "" },
      };
      assert.equal((yield* owner.launch(input).pipe(Effect.result))._tag, "Failure");
      const binding = fixture.bindings.get(launch.sessionId)!;
      assert.isFalse(fixture.snapshots.has(binding.runtime_thread_id));
      const before = fixture.calls.length;
      assert.isNull(
        yield* owner.replayMessage({
          sessionId: input.sessionId,
          messageId: input.message.messageId,
          fingerprint: input.messageFingerprint,
        }),
      );
      assert.isFalse(
        fixture.snapshots.has(binding.runtime_thread_id),
        "A receipt query never manufactures defaults",
      );
      assert.equal(
        (yield* owner
          .resumeMessageLaunch({
            sessionId: input.sessionId,
            launchId: input.launchId,
            messageId: input.message.messageId,
            fingerprint: input.messageFingerprint,
            modeLimit: { runtimeMode: "auto", interactionMode: "plan" },
          })
          .pipe(Effect.result))._tag,
        "Failure",
      );
      assert.isFalse(
        fixture.snapshots.has(binding.runtime_thread_id),
        "Fresh recovery still obeys the current caller ceiling",
      );
      fixture.state.codexModelsAvailable = false;
      const resumed = yield* owner.resumeMessageLaunch({
        sessionId: input.sessionId,
        launchId: input.launchId,
        messageId: input.message.messageId,
        fingerprint: input.messageFingerprint,
        modeLimit: { runtimeMode: "full-access", interactionMode: "plan" },
      });
      assert.equal(resumed?.delivery, "started");
      const created = fixture.snapshots.get(binding.runtime_thread_id)!.projection.thread;
      assert.equal(created.interactionMode, "plan");
      assert.deepEqual(created.modelSelection, input.modelSelection);
      const calls = fixture.calls.slice(before);
      assert.isFalse(
        calls.some((call) =>
          ["providers.read", "attachments.import", "thread.message-stage"].includes(call.method),
        ),
      );
      assert.equal(
        [...fixture.commands.values()].filter((command) => command.type === "message.dispatch")
          .length,
        1,
      );
      const sent = [...fixture.commands.values()].find(
        (command) => command.type === "message.dispatch",
      )!;
      assert.equal(
        sent.type === "message.dispatch" ? sent.attachments[0]?.name : null,
        "draft.txt",
      );
    }),
);

it.effect(
  "stages prompt image sources through their canonical materializer before first-message delivery",
  () =>
    Effect.gen(function* () {
      const fixture = setup();
      const owner = yield* fixture.owner;
      yield* owner.launch({
        ...launch,
        messageFingerprint: "a".repeat(64),
        modelSelection: { instanceId: "codex", model: "model-a" },
        message: {
          messageId: "message:staged-image",
          text: "",
          images: [{ source: "data:image/png;base64,aW1hZ2U=", caption: "Evidence" }],
        },
      });
      const stage = fixture.calls.find((call) => call.method === "thread.message-stage")!
        .input as AgentRuntimeOperations["thread.message-stage"]["input"];
      assert.deepEqual(
        stage.resources.map(({ source: _source, ...metadata }) => metadata),
        [{ name: "Evidence", mimeType: "image/png", sizeBytes: 5 }],
      );
      assert.isFalse(stage.resources[0]!.source.startsWith("data:"));
      assert.isFalse(
        yield* Effect.promise(() =>
          access(stage.resources[0]!.source).then(
            () => true,
            () => false,
          ),
        ),
      );
      const sent = [...fixture.commands.values()].find(
        (command) => command.type === "message.dispatch",
      )!;
      assert.equal(sent.type === "message.dispatch" ? sent.attachments[0]?.name : null, "Evidence");
      assert.isFalse(fixture.calls.some((call) => call.method === "attachments.import"));
    }),
);

const fittedBytes = Uint8Array.of(9, 8, 7);
const fitFixtureImage: NonNullable<AgentRuntimeApplicationOptions["fitImage"]> = () =>
  Promise.resolve({ mediaType: "image/jpeg", bytes: fittedBytes, width: 120, height: 80 });

it.effect("preserves Composer file originals and keeps only oversized managed originals", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped();
    const profile = join(directory, "profile");
    const media = join(directory, "media");
    yield* fs.makeDirectory(profile);
    yield* fs.makeDirectory(media);
    const profileAlias = join(directory, "profile-alias");
    yield* fs.symlink(profile, profileAlias);
    const smallFile = join(directory, "picked.png");
    const largeFile = join(directory, "dropped.png");
    const profileFile = join(profile, "local.png");
    const managedSmall = join(media, "small.png");
    const managedLarge = join(media, "large.png");
    const oversized = AGENT_IMAGE_LIMITS.imageBytes + 1;
    const smallBytes = Uint8Array.of(1, 2, 3);
    for (const path of [smallFile, profileFile, managedSmall])
      yield* fs.writeFile(path, smallBytes);
    for (const path of [largeFile, managedLarge])
      yield* fs.writeFile(path, Buffer.alloc(oversized));

    const fitted: Array<[string | Uint8Array, number]> = [];
    const copies: string[] = [];
    const mimeType = "image/png";
    const smallOriginal = {
      kind: "file" as const,
      path: smallFile,
      mimeType,
      sizeBytes: smallBytes.length,
    };
    const largeOriginal = {
      kind: "file" as const,
      path: largeFile,
      mimeType,
      sizeBytes: oversized,
    };
    const keptOriginal = { kind: "kept" as const, mimeType, sizeBytes: oversized };
    const copy = { mimeType: "image/jpeg", sizeBytes: fittedBytes.length, width: 120, height: 80 };
    const fixture = setup(
      {
        ownedImageRoots: [profile, media],
        resolveImageAsset: (name) => join(media, name),
        fitImage: (source, budget) => {
          fitted.push([source, budget]);
          return fitFixtureImage(source, budget);
        },
      },
      [],
      ({ attachments }) =>
        Effect.gen(function* () {
          const [picked, dropped, pastedLarge, pastedSmall, profileImage] = attachments;
          assert.deepEqual(picked, {
            name: "Picked",
            mimeType,
            sizeBytes: smallBytes.length,
            source: smallFile,
            original: smallOriginal,
          });
          assert.deepEqual(yield* fs.readFile(picked!.source), smallBytes);
          assert.deepEqual(dropped?.original, largeOriginal);
          assert.deepEqual(pastedLarge?.original, { ...keptOriginal, source: managedLarge });
          for (const image of [dropped!, pastedLarge!]) {
            assert.deepEqual(yield* fs.readFile(image.source), fittedBytes);
            copies.push(image.source);
          }
          assert.equal(pastedSmall?.source, managedSmall);
          assert.isUndefined(pastedSmall?.original);
          assert.equal(profileImage?.source, join(profileAlias, "local.png"));
          assert.isUndefined(profileImage?.original);
          return { attachments: importedFixture(attachments, "composer") };
        }),
    );
    const owner = yield* fixture.owner;
    yield* owner.launch({
      ...launch,
      modelSelection: { instanceId: "codex", model: "model-a" },
      message: {
        ...launch.message,
        images: [
          { caption: "Picked", source: pathToFileURL(smallFile).href },
          { caption: "Dropped", source: largeFile },
          { caption: "Pasted large", source: "nodex://assets/large.png" },
          { caption: "Pasted small", source: "nodex://assets/small.png" },
          { caption: "Profile image", source: join(profileAlias, "local.png") },
        ],
      },
    });
    const budget = AGENT_IMAGE_LIMITS.totalBytes / 5;
    assert.deepEqual(fitted, [
      [largeFile, budget],
      [managedLarge, budget],
    ]);
    assert.lengthOf(
      fixture.calls.filter(({ method }) => method === "attachments.import"),
      1,
    );
    for (const path of copies) assert.isFalse(yield* fs.exists(path));
    for (const path of [smallFile, largeFile, managedSmall, managedLarge, profileFile])
      assert.isTrue(yield* fs.exists(path));
    const sent = [...fixture.commands.values()].find(
      (command) => command.type === "message.dispatch",
    );
    assert.deepEqual(sent?.attachments, [
      {
        type: "image",
        id: "composer_0",
        name: "Picked",
        mimeType,
        sizeBytes: smallBytes.length,
        original: smallOriginal,
      },
      { type: "image", id: "composer_1", name: "Dropped", ...copy, original: largeOriginal },
      { type: "image", id: "composer_2", name: "Pasted large", ...copy, original: keptOriginal },
      {
        type: "image",
        id: "composer_3",
        name: "Pasted small",
        mimeType,
        sizeBytes: smallBytes.length,
      },
      {
        type: "image",
        id: "composer_4",
        name: "Profile image",
        mimeType,
        sizeBytes: smallBytes.length,
      },
    ]);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("dispatches an image-only launch without first-message staging", () =>
  Effect.gen(function* () {
    const fixture = setup();
    const owner = yield* fixture.owner;
    yield* owner.launch({
      ...launch,
      modelSelection: { instanceId: "codex", model: "model-a" },
      resources: [
        {
          name: "draft.png",
          mimeType: "image/png",
          sizeBytes: 3,
          source: "data:image/png;base64,AQID",
        },
      ],
      message: { messageId: "message:draft-resource", text: "" },
    });
    const message = [...fixture.commands.values()].find(
      (command) =>
        command.type === "message.dispatch" && command.messageId === "message:draft-resource",
    );
    assert.deepEqual(
      message?.type === "message.dispatch" &&
        message.attachments.map(({ type, name }) => ({ type, name })),
      [{ type: "image", name: "draft.png" }],
    );
  }),
);

it.effect("copies selected audio and documents into the launched Thread as file attachments", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "nodex-chat-file-fixture-" });
    const files = ["notes.pdf", "recording.wav"].map((name) => ({ name, path: join(root, name) }));
    for (const file of files) yield* fs.writeFileString(file.path, "fixture");
    const fixture = setup();
    const owner = yield* fixture.owner;
    const created = yield* owner.launch({
      ...launch,
      message: { messageId: "with-files", text: "Read the attachments", uploads: files },
    });
    const imported = fixture.calls.find(({ method }) => method === "attachments.import");
    assert.isDefined(imported);
    const input = imported?.input as AgentRuntimeOperations["attachments.import"]["input"];
    assert.equal(input.threadId, created.threadId);
    assert.deepEqual(
      input.attachments.map(({ name, mimeType, sizeBytes }) => ({ name, mimeType, sizeBytes })),
      [
        { name: "notes.pdf", mimeType: "application/pdf", sizeBytes: 7 },
        { name: "recording.wav", mimeType: "audio/wav", sizeBytes: 7 },
      ],
    );
    const message = [...fixture.commands.values()].find(
      (command) => command.type === "message.dispatch",
    );
    assert.deepEqual(
      message?.attachments.map(({ name }) => name),
      files.map(({ name }) => name),
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("keeps a dictation marked as audio input and refuses a clip it could not hear", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "nodex-chat-audio-fixture-" });
    const clip = { name: "dictation.webm", path: join(root, "dictation.webm") };
    yield* fs.writeFileString(clip.path, "fixture");
    const audio = { dictation: { durationMs: 1_200 } };
    const fixture = setup();
    const owner = yield* fixture.owner;
    yield* owner.launch({
      ...launch,
      message: { messageId: "dictated", text: "Hello", uploads: [{ ...clip, audio }] },
    });
    const imports = () => fixture.calls.filter(({ method }) => method === "attachments.import");
    const input = imports()[0]!.input as AgentRuntimeOperations["attachments.import"]["input"];
    assert.deepEqual(
      input.attachments.map(({ mimeType, audioInput }) => ({ mimeType, audioInput })),
      [{ mimeType: "audio/webm", audioInput: audio }],
    );
    for (const [size, reason] of [
      [AUDIO_INPUT_MAX_BYTES + 1, "too large to send"],
      [0, "Couldn’t read dictation.webm"],
    ] as const) {
      yield* fs.truncate(clip.path, size);
      const refused = yield* owner
        .sendMessage({
          sessionId: launch.sessionId,
          mode: "auto",
          message: { messageId: `size-${size}`, text: "Hello", uploads: [{ ...clip, audio: {} }] },
        })
        .pipe(Effect.flip);
      assert.include(refused.message, reason);
    }
    assert.lengthOf(imports(), 1);
  }).pipe(Effect.provide(NodeServices.layer)),
);

const largeImageResources = () =>
  [0x51, 0xb4].map((value, index) => {
    const bytes = Buffer.alloc(9 * 1024 * 1024, value);
    return {
      name: `Image ${index + 1}.png`,
      mimeType: "image/png",
      sizeBytes: bytes.byteLength,
      source: `data:image/png;base64,${bytes.toString("base64")}`,
    };
  });
const resourceDigest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

it.effect(
  "fits a large Library image in the same budget as Composer images and preserves order",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "nodex-library-image-test-" });
      const source = join(directory, "exported-file");
      const sizeBytes = PROVIDER_SEND_TURN_MAX_IMAGE_BYTES + 1024;
      yield* fs.writeFile(source, Buffer.alloc(sizeBytes, 0xa5));
      const upload = { path: join(directory, "upload.txt"), name: "upload.txt" };
      yield* fs.writeFileString(upload.path, "local");
      const retained = {
        type: "image" as const,
        id: "retained-image",
        name: "retained.png",
        mimeType: "image/png",
        sizeBytes: 3,
      };
      const file = {
        source: "/authorized/export/notes.txt",
        name: "notes.txt",
        mimeType: "text/plain",
        sizeBytes: 5,
      };
      const fitted: [string | Uint8Array, number][] = [];
      const temporary: string[] = [];
      const fixture = setup(
        {
          fitImage: (input, budget) => {
            fitted.push([input, budget]);
            return fitFixtureImage(input, budget);
          },
        },
        [],
        (input) =>
          Effect.gen(function* () {
            const [photo, , gif, uploaded, ...composer] = input.attachments;
            assert.deepEqual(photo?.original, {
              kind: "kept",
              source,
              mimeType: "image/png",
              sizeBytes,
            });
            assert.equal(
              resourceDigest(yield* fs.readFile(source)),
              resourceDigest(Buffer.alloc(sizeBytes, 0xa5)),
            );
            assert.deepEqual(photo && (yield* fs.readFile(photo.source)), fittedBytes);
            assert.deepEqual(gif && (yield* fs.readFile(gif.source)), Uint8Array.of(1, 2, 3));
            for (const item of [gif!, uploaded!, ...composer]) {
              assert.isUndefined(item.original);
              assert.isTrue(yield* fs.exists(item.source));
              temporary.push(item.source);
            }
            temporary.push(photo!.source);
            return { attachments: importedFixture(input.attachments, "imported") };
          }),
      );
      const owner = yield* fixture.owner;
      yield* owner.launch({ ...launch, modelSelection: { instanceId: "codex", model: "model-a" } });
      const composer = Array.from({ length: 3 }, (_, index) => ({
        source: "data:image/png;base64,AQID",
        caption: `Composer ${index + 1}`,
      }));
      const sent = yield* owner.sendMessage({
        sessionId: launch.sessionId,
        mode: "auto",
        message: {
          messageId: "message:large-images",
          text: "Read the attachments",
          images: composer,
          attachments: [retained],
          uploads: [upload],
        },
        resources: [
          { source, name: "photo.png", mimeType: "image/png", sizeBytes },
          file,
          {
            source: "data:image/gif;base64,AQID",
            name: "animation.gif",
            mimeType: "image/gif",
            sizeBytes: 3,
          },
        ],
      });
      assert.equal(sent.delivery, "queued");
      assert.deepEqual(fitted, [[source, AGENT_IMAGE_LIMITS.totalBytes / 5]]);
      assert.lengthOf(
        fixture.calls.filter((call) => call.method === "attachments.import"),
        1,
      );
      for (const path of temporary) assert.isFalse(yield* fs.exists(path));
      assert.isTrue(yield* fs.exists(source));
      const request = fixture.calls.find((call) => call.method === "thread.send")!
        .input as AgentRuntimeOperations["thread.send"]["input"];
      assert.deepEqual(
        request.attachments.map(({ type: _type, id: _id, ...attachment }) => attachment),
        [
          { name: "retained.png", mimeType: "image/png", sizeBytes: 3 },
          {
            name: "photo.png",
            mimeType: "image/jpeg",
            sizeBytes: fittedBytes.length,
            width: 120,
            height: 80,
            original: { kind: "kept", mimeType: "image/png", sizeBytes },
          },
          { name: "notes.txt", mimeType: "text/plain", sizeBytes: 5 },
          { name: "animation.gif", mimeType: "image/gif", sizeBytes: 3 },
          { name: "upload.txt", mimeType: "text/plain", sizeBytes: 5 },
          ...composer.map(({ caption }) => ({
            name: caption,
            mimeType: "image/png",
            sizeBytes: 3,
          })),
        ],
      );
      for (const call of fixture.calls)
        assert.isBelow(Buffer.byteLength(JSON.stringify(call)), 16 * 1024 * 1024);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("counts Composer and resource images together before reading their sources", () =>
  Effect.gen(function* () {
    const fixture = setup();
    const owner = yield* fixture.owner;
    yield* owner.launch({ ...launch, modelSelection: { instanceId: "codex", model: "model-a" } });
    const error = yield* owner
      .sendMessage({
        sessionId: launch.sessionId,
        mode: "auto",
        resources: [
          { name: "extra.png", mimeType: "image/png", sizeBytes: 3, source: "/missing/extra.png" },
        ],
        message: {
          messageId: "message:too-many-images",
          text: "",
          images: Array.from({ length: AGENT_IMAGE_LIMITS.count }, () => ({
            source: "data:image/png;base64,AQID",
          })),
        },
      })
      .pipe(Effect.flip);
    assert.equal(error.message, `Attach at most ${AGENT_IMAGE_LIMITS.count} images`);
  }),
);

it.effect(
  "retains independent draft images after temporary source cleanup and interrupted launch",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const owned = yield* fs.makeTempDirectoryScoped({ prefix: "nodex-owned-draft-test-" });
      const sources: string[] = [];
      const digests: string[] = [];
      let imports = 0;
      const fixture = setup({ fitImage: fitFixtureImage }, [], (request) =>
        Effect.gen(function* () {
          imports += 1;
          assert.isBelow(Buffer.byteLength(JSON.stringify(request)), 16 * 1024 * 1024);
          for (const [index, resource] of request.attachments.entries()) {
            const bytes = yield* fs.readFile(resource.source);
            sources.push(resource.source);
            yield* fs.copyFile(resource.source, join(owned, String(index)));
            if (resource.original?.kind === "kept") {
              assert.deepEqual(bytes, fittedBytes);
              sources.push(resource.original.source);
              digests.push(resourceDigest(yield* fs.readFile(resource.original.source)));
              yield* fs.copyFile(resource.original.source, join(owned, `original-${index}`));
            } else {
              digests.push(resourceDigest(bytes));
            }
          }
          const attachments = importedFixture(request.attachments, "owned_draft");
          return { attachments };
        }),
      );
      const owner = yield* fixture.owner;
      fixture.state.failThreadCreate = true;
      const resources = largeImageResources();
      const input = {
        ...launch,
        modelSelection: { instanceId: "codex", model: "model-a" },
        messageFingerprint: "b".repeat(64),
        resources,
        message: {
          ...launch.message,
          images: [{ source: "data:image/webp;base64,AQID", caption: "Composer" }],
        },
      };
      assert.equal((yield* owner.launch(input).pipe(Effect.result))._tag, "Failure");
      assert.lengthOf(sources, 5);
      for (const source of sources) assert.isFalse(yield* fs.exists(source));
      const resumed = yield* owner.resumeMessageLaunch({
        sessionId: launch.sessionId,
        launchId: launch.launchId,
        messageId: launch.message.messageId,
        fingerprint: input.messageFingerprint,
        modeLimit: { runtimeMode: "full-access", interactionMode: "default" },
      });
      assert.equal(resumed?.delivery, "started");
      assert.equal(imports, 1);
      const expected = [
        ...resources.map(({ source }) => Buffer.from(source.split(",")[1]!, "base64")),
        Buffer.from([1, 2, 3]),
      ];
      assert.deepEqual(digests, expected.map(resourceDigest));
      for (const [index, digest] of digests.entries()) {
        const file = index < resources.length ? `original-${index}` : String(index);
        assert.equal(resourceDigest(yield* fs.readFile(join(owned, file))), digest);
      }
      for (const call of fixture.calls)
        assert.isBelow(Buffer.byteLength(JSON.stringify(call)), 16 * 1024 * 1024);
      const sent = [...fixture.commands.values()].find(
        (command) => command.type === "message.dispatch",
      );
      assert.equal(sent?.type, "message.dispatch");
      if (sent?.type !== "message.dispatch") throw new Error("Expected recovered dispatch");
      assert.deepEqual(
        sent.attachments.map(({ id, name, mimeType }) => ({ id, name, mimeType })),
        [
          { id: "owned_draft_0", name: resources[0]!.name, mimeType: "image/jpeg" },
          { id: "owned_draft_1", name: resources[1]!.name, mimeType: "image/jpeg" },
          { id: "owned_draft_2", name: "Composer", mimeType: "image/webp" },
        ],
      );
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "releases inline source files on failed and interrupted sends before the owner closes",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      for (const interrupted of [false, true]) {
        const captured = yield* Deferred.make<readonly string[]>();
        const fixture = setup({}, [], (request) =>
          Effect.gen(function* () {
            const sources = request.attachments.map((resource) => resource.source);
            for (const source of sources) assert.isTrue(yield* fs.exists(source));
            yield* Deferred.succeed(captured, sources);
            return yield* interrupted
              ? Effect.never
              : Effect.fail(new Error("Runtime import failed"));
          }),
        );
        const owner = yield* fixture.owner;
        yield* owner.launch({
          ...launch,
          modelSelection: { instanceId: "codex", model: "model-a" },
        });
        const send = owner.sendMessage({
          sessionId: launch.sessionId,
          message: { messageId: `message:cleanup-${interrupted}`, text: "Read it" },
          mode: "auto",
          resources: [
            {
              name: "notes.txt",
              mimeType: "text/plain",
              sizeBytes: 3,
              source: "data:text/plain;base64,AQID",
            },
          ],
        });
        if (interrupted) {
          const fiber = yield* Effect.forkChild(send);
          yield* Deferred.await(captured);
          yield* Fiber.interrupt(fiber);
        } else assert.equal((yield* send.pipe(Effect.result))._tag, "Failure");
        for (const source of yield* Deferred.await(captured))
          assert.isFalse(yield* fs.exists(source));
        assert.isFalse(fixture.calls.some((call) => call.method === "thread.send"));
      }
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("refuses unreadable and oversized resource images with a public reason", () =>
  Effect.gen(function* () {
    const internal = Object.assign(new Error("private filesystem diagnostic"), { code: "EIO" });
    let codecFailure: Error = internal;
    const fixture = setup({
      fitImage: () => Promise.reject(codecFailure),
    });
    const owner = yield* fixture.owner;
    yield* owner.launch({ ...launch, modelSelection: { instanceId: "codex", model: "model-a" } });
    const before = fixture.calls.length;
    const unreadable = unreadableImage().message;
    const resource = {
      name: "image.png",
      mimeType: "image/png",
      sizeBytes: 3,
      source: "data:image/png;base64,AQID",
    };
    const send = (image: typeof resource) =>
      owner
        .sendMessage({
          sessionId: launch.sessionId,
          message: { messageId: "message:invalid-image", text: "Read it" },
          mode: "auto",
          resources: [image],
        })
        .pipe(Effect.flip);
    for (const [input, refusal] of [
      [{ sizeBytes: 2, source: "data:image/png;base64,AQID" }, unreadable],
      [{ sizeBytes: 3, source: "data:image/png;base64,A===" }, unreadable],
      [{ sizeBytes: 3, source: "data:image/jpeg;base64,AQID" }, unreadable],
      [{ sizeBytes: 3, source: "/missing/image.png" }, unreadable],
      [
        { sizeBytes: AGENT_IMAGE_LIMITS.sourceBytes + 1, source: "data:image/png;base64,AQID" },
        IMAGE_SIZE_LIMIT_MESSAGE,
      ],
    ] as const) {
      const error = yield* send({ ...resource, ...input });
      assert.equal(error.message, refusal);
    }
    const large = largeImageResources()[0]!;
    assert.equal((yield* send(large)).message, unreadable);
    codecFailure = unreadableImage(new Error("private decoder diagnostic"));
    assert.equal((yield* send(large)).message, unreadable);
    codecFailure = imageTooLargeToSend();
    assert.equal((yield* send(large)).message, codecFailure.message);
    assert.isFalse(
      fixture.calls
        .slice(before)
        .some((call) => call.method === "attachments.import" || call.method === "thread.send"),
    );
  }),
);

it.effect(
  "adopts one settled Native Session after import, preserving Plan and recovering an uncertain Core reply",
  () =>
    Effect.gen(function* () {
      const fixture = setup();
      fixture.state.nativeSession = {
        id: "session:native",
        projectId: "project",
        displayTitle: "Native work",
        archived: false,
        thread: {
          threadId: codexImport.nativeSessionId,
          executionHostId: "local",
          backendBinding: { driver: "codex", instanceId: "codex" },
          cwd: "/native/work",
          statusType: "idle",
        },
      } as ProjectSession;
      const owner = yield* fixture.owner;
      const request = {
        sessionId: "session:native",
        requestId: "adopt:one",
        acceptedAt: launch.acceptedAt,
        expectedNativeThreadId: codexImport.nativeSessionId,
        expectedNativeHostId: "local",
        interactionMode: "plan" as const,
        model: "model-b",
      };
      fixture.state.failCodexImportBeforeCommit = true;
      assert.equal((yield* owner.adoptNativeSession(request).pipe(Effect.result))._tag, "Failure");
      assert.equal(fixture.bindings.size, 0, "Failed source capture keeps Native ownership");
      fixture.state.failCoreAcknowledgment = true;
      const adopted = yield* owner.adoptNativeSession(request);
      assert.equal(adopted.sessionId, "session:native");
      assert.equal(fixture.bindings.size, 1);
      assert.equal(
        fixture.snapshots.get(adopted.threadId)!.projection.thread.interactionMode,
        "plan",
      );
      const bindingIndex = fixture.order.indexOf("core.bind");
      assert.isAbove(bindingIndex, fixture.order.indexOf("runtime.thread.import-native"));
      const readsBefore = fixture.order.filter(
        (entry) => entry === "codex.import-source-home",
      ).length;
      fixture.state.nativeSession = null;
      fixture.state.nativeImportSourceHome = "/removed/source";
      const retry = yield* owner.adoptNativeSession(request);
      assert.deepEqual(retry, adopted);
      assert.equal(
        fixture.order.filter((entry) => entry === "codex.import-source-home").length,
        readsBefore,
      );
      assert.equal(
        fixture.applied.filter((entry) => entry.intent.kind === "adopt_native_session_execution")
          .length,
        1,
      );
    }),
);

it.effect("refuses an active Native adoption without changing its binding", () =>
  Effect.gen(function* () {
    const fixture = setup();
    fixture.state.nativeSession = {
      id: "session:native",
      projectId: "project",
      displayTitle: "Busy",
      archived: false,
      thread: {
        threadId: codexImport.nativeSessionId,
        executionHostId: "local",
        backendBinding: { driver: "codex", instanceId: "codex" },
        cwd: "/native/work",
        statusType: "active",
      },
    } as ProjectSession;
    const owner = yield* fixture.owner;
    const result = yield* owner
      .adoptNativeSession({
        sessionId: "session:native",
        requestId: "adopt:busy",
        acceptedAt: launch.acceptedAt,
        expectedNativeThreadId: codexImport.nativeSessionId,
        expectedNativeHostId: "local",
        interactionMode: "default",
      })
      .pipe(Effect.flip);
    assert.equal(result.adoptionReason, "active_source_busy");
    assert.equal(fixture.bindings.size, 0);
    assert.equal(fixture.imports.size, 0);
  }),
);

it.effect("a Plan caller cannot use message config to widen the final send or launch mode", () =>
  Effect.gen(function* () {
    const fixture = setup();
    const owner = yield* fixture.owner;
    const message = {
      messageId: "message:ceiling",
      text: "Do it",
      agentConfigs: [{ mode: "default" }],
    };
    const launchResult = yield* owner
      .launch({
        ...launch,
        interactionMode: "plan",
        modeLimit: { runtimeMode: "full-access", interactionMode: "plan" },
        modelSelection: { instanceId: "codex", model: "model-a" },
        message,
      })
      .pipe(Effect.flip);
    assert.equal(launchResult.message, "interaction_mode_escalation_denied");
    assert.equal(fixture.bindings.size, 0, "A widened draft is rejected before binding");
    const started = yield* owner.launch({
      ...launch,
      interactionMode: "plan",
      modelSelection: { instanceId: "codex", model: "model-a" },
      modeLimit: { runtimeMode: "full-access", interactionMode: "plan" },
    });
    const first = fixture.calls.find(
      (call) =>
        call.method === "command.dispatch" &&
        (call.input as AgentRuntimeOperations["command.dispatch"]["input"]).command.type ===
          "message.dispatch",
    );
    assert.deepEqual(
      (first!.input as AgentRuntimeOperations["command.dispatch"]["input"]).modeLimit,
      { runtimeMode: "full-access", interactionMode: "plan" },
    );
    const before = fixture.calls.length;
    const sendResult = yield* owner
      .sendMessage({
        sessionId: started.sessionId,
        mode: "auto",
        modeLimit: { runtimeMode: "full-access", interactionMode: "plan" },
        message,
      })
      .pipe(Effect.flip);
    assert.equal(sendResult.message, "interaction_mode_escalation_denied");
    assert.isFalse(fixture.calls.slice(before).some((call) => call.method === "thread.send"));
    yield* owner.sendMessage({
      sessionId: started.sessionId,
      mode: "auto",
      modeLimit: { runtimeMode: "full-access", interactionMode: "plan" },
      message: { messageId: "message:allowed-plan", text: "Continue planning" },
    });
    const sent = fixture.calls.find((call) => call.method === "thread.send")!;
    assert.deepEqual((sent.input as AgentRuntimeOperations["thread.send"]["input"]).modeLimit, {
      runtimeMode: "full-access",
      interactionMode: "plan",
    });
  }),
);

it.effect("does not read same-named metadata from a different execution store", () =>
  Effect.gen(function* () {
    const fixture = setup();
    const owner = yield* fixture.owner;
    const failure = yield* owner
      .sessionMetadata({ runtimeId: "retired-runtime", threadIds: ["same-thread"] })
      .pipe(Effect.flip);
    assert.equal(failure.operation, "session-metadata");
    assert.match(failure.message, /bound execution store/);
    assert.isFalse(fixture.calls.some((call) => call.method === "sessions.metadata"));
  }),
);

it.effect(
  "authorizes original Native receipt reads independently from a later execution binding",
  () =>
    Effect.gen(function* () {
      const fixture = setup();
      const owner = yield* fixture.owner;
      fixture.state.nativeReceipt = {
        admitted: false,
        sessionId: "session:native",
        hostId: "original-host",
        threadId: "native-thread",
        phase: "confirmed",
        attemptId: "attempt",
        result: {
          messageId: "accepted-message",
          runId: "accepted-turn",
          status: "completed",
          delivery: "started",
        },
      };
      const input = {
        sessionId: "session:native",
        messageId: "accepted-message",
        fingerprint: "a".repeat(64),
      };
      assert.equal((yield* owner.nativeMessageReceipt(input))?.hostId, "original-host");
      const beforeReserve = fixture.calls.length;
      const refused = yield* owner
        .nativeMessageReserve({
          ...input,
          hostId: "original-host",
          threadId: "native-thread",
          attemptId: "new-attempt",
          expiresAt: Date.now() + 60000,
        })
        .pipe(Effect.result);
      assert.equal(refused._tag, "Failure");
      assert.isFalse(
        fixture.calls.slice(beforeReserve).some((call) => call.method === "native-message.reserve"),
      );
      fixture.state.denyAgent = true;
      const beforeRead = fixture.calls.length;
      const revoked = yield* owner
        .nativeMessageReceipt(input)
        .pipe(Effect.provideService(CoreApplicationAgent, agent), Effect.result);
      assert.equal(revoked._tag, "Failure");
      assert.isFalse(
        fixture.calls.slice(beforeRead).some((call) => call.method === "native-message.receipt"),
      );
    }),
);

it.effect(
  "side chats replay without recapturing and delete only their own execution through their Runtime owner",
  () =>
    Effect.gen(function* () {
      const f = setup();
      const owner = yield* f.owner;
      const source = yield* owner.launch(launch);
      const sourceBefore = structuredClone(f.snapshots.get(source.threadId));
      const input = {
        source: { sessionId: source.sessionId },
        sessionId: "side",
        requestId: "side:one",
        acceptedAt: launch.acceptedAt,
      };
      const side = yield* owner.createSideChat(input);
      assert.isNull(side.relocation);
      assert.equal(f.bindings.get(side.sessionId)?.side_chat_source_session_id, source.sessionId);
      const fork = [...f.commands.values()].find((c) => c.type === "thread.fork");
      assert.isTrue(fork?.type === "thread.fork" && fork.sideChat);
      assert.lengthOf(f.snapshots.get(side.threadId)!.projection.runs, 0);
      assert.deepEqual(f.snapshots.get(source.threadId), sourceBefore);
      const before = f.calls.length;
      assert.deepEqual(yield* owner.createSideChat(input), side);
      assert.isFalse(f.calls.slice(before).some((c) => c.method === "thread.fork-source"));
      assert.equal([...f.commands.values()].filter((c) => c.type === "thread.fork").length, 1);
      yield* owner.createSideChat({ ...input, requestId: "changed" }).pipe(Effect.flip);
      const refused = yield* owner
        .deleteSideChat({ sessionId: source.sessionId, requestId: "not-side" })
        .pipe(Effect.flip);
      assert.equal(refused.message, "Only a side chat can be deleted this way");
      assert.deepEqual(
        yield* owner.deleteSideChat({ sessionId: side.sessionId, requestId: "delete-side" }),
        { deleted: true },
      );
      assert.deepEqual(
        yield* owner.deleteSideChat({ sessionId: side.sessionId, requestId: "delete-side" }),
        { deleted: false },
      );
      assert.isTrue(f.bindings.has(source.sessionId));
      assert.isFalse(f.bindings.has(side.sessionId));
      assert.equal(f.cleanups.size, 0);
      assert.isNotNull(f.snapshots.get(side.threadId)!.projection.thread.deletedAt);
      assert.deepEqual(f.snapshots.get(source.threadId), sourceBefore);
    }),
);

it.effect("retrying a deleted side chat settles its pending execution cleanup", () =>
  Effect.gen(function* () {
    const f = setup();
    const owner = yield* f.owner;
    const source = yield* owner.launch(launch);
    const side = yield* owner.createSideChat({
      source: { sessionId: source.sessionId },
      sessionId: "side:delete-retry",
      requestId: "side:create",
      acceptedAt: launch.acceptedAt,
    });
    const input = { sessionId: side.sessionId, requestId: "side:delete" };
    f.state.failEngineDelete = true;
    yield* owner.deleteSideChat(input).pipe(Effect.flip);
    assert.isFalse(f.bindings.has(side.sessionId));
    assert.equal(f.cleanups.size, 1);
    assert.isNull(f.snapshots.get(side.threadId)!.projection.thread.deletedAt);
    f.state.failEngineDelete = false;
    assert.deepEqual(yield* owner.deleteSideChat(input), { deleted: false });
    assert.equal(f.cleanups.size, 0);
    assert.isNotNull(f.snapshots.get(side.threadId)!.projection.thread.deletedAt);
    assert.isTrue(f.bindings.has(source.sessionId));
  }),
);

it.effect("a missing side-chat Thread never becomes a new ordinary conversation", () =>
  Effect.gen(function* () {
    const f = setup();
    const owner = yield* f.owner;
    const source = yield* owner.launch(launch);
    const side = yield* owner.createSideChat({
      source: { sessionId: source.sessionId },
      sessionId: "side:missing",
      requestId: "side:missing:create",
      acceptedAt: launch.acceptedAt,
    });
    f.snapshots.delete(side.threadId);
    const before = f.commands.size;
    yield* owner.read({ sessionId: side.sessionId }).pipe(Effect.flip);
    assert.equal(f.commands.size, before);
    assert.equal(f.bindings.get(side.sessionId)?.runtime_thread_id, side.threadId);
  }),
);

it.effect("settles every Core deletion receipt for a source and its attached side chat", () =>
  Effect.gen(function* () {
    const f = setup();
    const owner = yield* f.owner;
    const source = yield* owner.launch(launch);
    const side = yield* owner.createSideChat({
      source: { sessionId: source.sessionId },
      sessionId: "side:cleanup",
      requestId: "side:cleanup:create",
      acceptedAt: launch.acceptedAt,
    });
    // Core enqueues one cleanup per deleted Session, including cascaded children.
    for (const session of [side, source]) {
      const binding = f.bindings.get(session.sessionId)!;
      f.cleanups.set(session.sessionId, {
        cleanup_id: session.sessionId,
        session_id: session.sessionId,
        project_id: binding.project_id ?? null,
        runtime_id: binding.runtime_id,
        runtime_thread_id: binding.runtime_thread_id,
        created_at: "2026-10-14T00:00:00Z",
      });
      f.bindings.delete(session.sessionId);
    }
    assert.deepEqual(yield* owner.cleanupDeletedSessions, { completed: 2 });
    assert.equal(f.cleanups.size, 0);
    assert.isNotNull(f.snapshots.get(side.threadId)!.projection.thread.deletedAt);
    assert.isNotNull(f.snapshots.get(source.threadId)!.projection.thread.deletedAt);
    assert.deepEqual(yield* owner.cleanupDeletedSessions, { completed: 0 });
  }),
);

const sideChatTitleFixture = Effect.fnUntraced(function* (instanceId = "claude") {
  const fixture = setup();
  fixture.state.admitMessageRuns = true;
  const owner = yield* fixture.owner;
  const source = yield* owner.launch({
    ...launch,
    modelSelection: { instanceId, model: "model-a" },
  });
  const side = yield* owner.createSideChat({
    source: { sessionId: source.sessionId },
    sessionId: "side:title",
    requestId: "side:title:create",
    acceptedAt: launch.acceptedAt,
  });
  return { fixture, owner, source, side };
});

const acquireTitleCoreScenario = Effect.acquireRelease(
  Effect.callback<
    { scenario: CoreScenarioContext; release: () => void; completed: Promise<void> },
    unknown
  >((resume) => {
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const completed = withCoreScenario(
      { scenarioId: DOCUMENT_SYNC_RECOVERY_SCENARIO_ID },
      async (scenario) => {
        resume(Effect.succeed({ scenario, release, completed }));
        await released;
      },
    );
    void completed.catch((cause) => resume(Effect.fail(cause)));
  }),
  ({ release, completed }) =>
    Effect.promise(() => {
      release();
      return completed;
    }),
);

const scenarioCoreModules = Effect.fnUntraced(function* (scenario: CoreScenarioContext) {
  const access = CoreSessionAccess.of({
    handshake: Effect.die("unused handshake"),
    use: (operation, run, options) =>
      Effect.tryPromise({
        try: (signal) =>
          run(
            options?.projectId ? scenario.client.forProject(options.projectId) : scenario.client,
            signal,
          ),
        catch: (cause) => classifyCoreOperationFailure(operation, cause),
      }),
  });
  const modules = yield* Layer.build(
    coreModulesLive.pipe(Layer.provide(Layer.succeed(CoreSessionAccess, access))),
  );
  return Context.get(modules, CoreModules);
});

it.effect("persists the first side title through the real Core boundary and restart", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { scenario } = yield* acquireTitleCoreScenario;
      const core = yield* scenarioCoreModules(scenario);
      // Runtime admission stays deterministic; all Session writes and reads cross real Core.
      const f = setup({}, [], undefined, core.workspace);
      f.state.admitMessageRuns = true;
      f.state.generatedTitle = "Task";
      const owner = yield* f.owner;
      const projectId = scenario.manifest.projectId;
      const acceptedAt = Math.trunc(performance.timeOrigin + performance.now());
      const source = yield* owner.launch({
        ...launch,
        acceptedAt,
        projectId,
        initialPageIds: [],
        modelSelection: { instanceId: "claude", model: "model-a" },
      });
      yield* core.workspace.apply(
        {
          operationId: createOperationId("test.source-reminder"),
          intent: {
            kind: "mutate_session",
            session_id: source.sessionId,
            intent: { kind: "set_snooze", until: "2020-01-01T00:00:00.000Z" },
          },
        },
        undefined,
        projectId,
      );
      const side = yield* owner.createSideChat({
        source: { sessionId: source.sessionId },
        sessionId: "side:real-core-title",
        requestId: "create:real-core-title",
        acceptedAt,
      });
      const displayTitle = (sessionId: string) =>
        core.workspace
          .read({ kind: "session", session_id: sessionId }, undefined, projectId)
          .pipe(
            Effect.map((read) =>
              read.value.kind === "session" ? read.value.session.display_title : null,
            ),
          );
      assert.equal(yield* displayTitle(side.sessionId), "Side chat");
      const input = {
        sessionId: side.sessionId,
        message: {
          messageId: "side:real-core-first",
          text: "**Inspect** the launch checklist",
        },
      };
      assert.equal((yield* owner.message(input)).sideChatTitle, "Inspect the launch checklist");
      assert.equal(yield* displayTitle(side.sessionId), "Inspect the launch checklist");
      assert.equal((yield* owner.message(input)).sideChatTitle, "Inspect the launch checklist");
      assert.equal(yield* displayTitle(source.sessionId), "Task");
      const current = f.snapshots.get(side.threadId)!;
      f.snapshots.set(side.threadId, {
        ...current,
        projection: {
          ...current.projection,
          runs: current.projection.runs.map((run) => ({ ...run, status: "completed" })),
        },
      });
      const snoozeFor = (sessionId: string) =>
        core.workspace
          .read({ kind: "session", session_id: sessionId }, undefined, projectId)
          .pipe(
            Effect.map((snapshot) =>
              snapshot.value.kind === "session" ? snapshot.value.session.snooze?.until : undefined,
            ),
          );
      assert.equal(yield* snoozeFor(source.sessionId), "2020-01-01T00:00:00.000Z");
      assert.isUndefined(yield* snoozeFor(side.sessionId));
      yield* core.workspace.apply(
        {
          operationId: createOperationId("test.side-chat.rename"),
          intent: {
            kind: "mutate_session",
            session_id: side.sessionId,
            intent: { kind: "rename", title: "Keep this title" },
          },
        },
        undefined,
        projectId,
      );
      // A replayed opening receipt no longer names the renamed side chat's tab.
      assert.isUndefined((yield* owner.message(input)).sideChatTitle);
      assert.equal(yield* displayTitle(side.sessionId), "Keep this title");
      yield* Effect.promise(() => scenario.withStoppedCore(async () => {}));
      assert.equal(yield* displayTitle(side.sessionId), "Keep this title");
      assert.equal(yield* displayTitle(source.sessionId), "Task");
    }),
  ),
);

it.effect("opens an idle side chat as a chat and repairs a lost Runtime commit", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { scenario } = yield* acquireTitleCoreScenario;
      const core = yield* scenarioCoreModules(scenario);
      const f = setup({}, [], undefined, core.workspace);
      f.state.admitMessageRuns = true;
      const owner = yield* f.owner;
      const acceptedAt = Math.trunc(performance.timeOrigin + performance.now());
      const source = yield* owner.launch({
        ...launch,
        projectId: scenario.manifest.projectId,
        initialPageIds: [],
        acceptedAt,
      });
      const create = (sessionId: string) =>
        owner.createSideChat({
          source: { sessionId: source.sessionId },
          requestId: `create:${sessionId}`,
          sessionId,
          acceptedAt,
        });
      const side = yield* create("side:promote");
      const input = { sessionId: side.sessionId, requestId: "side:promote-request" };
      const binding = core.workspace
        .read({ kind: "agent_runtime_session_binding", session_id: side.sessionId })
        .pipe(
          Effect.map(({ value }) =>
            value.kind === "agent_runtime_session_binding" ? value.binding : null,
          ),
        );
      yield* owner.message({
        sessionId: side.sessionId,
        message: { messageId: "busy", text: "Check the launch" },
      });
      const busy = yield* owner.promoteSideChat(input).pipe(Effect.flip);
      assert.match(busy.message, /Finish the reply/);
      assert.equal((yield* binding)?.side_chat_source_session_id, source.sessionId);
      const current = f.snapshots.get(side.threadId)!;
      f.snapshots.set(side.threadId, {
        ...current,
        projection: {
          ...current.projection,
          runs: current.projection.runs.map((run) => ({ ...run, status: "completed" })),
        },
      });
      assert.deepEqual(yield* owner.promoteSideChat(input), { promoted: true });
      assert.deepEqual(yield* owner.promoteSideChat(input), { promoted: false });
      assert.deepEqual(yield* owner.promoteSideChat({ ...input, requestId: "another-request" }), {
        promoted: false,
      });
      const promoted = yield* binding;
      assert.isUndefined(promoted?.side_chat_source_session_id);
      assert.equal(promoted?.runtime_thread_id, side.threadId);
      assert.equal(promoted?.project_id, scenario.manifest.projectId);
      assert.isUndefined(f.snapshots.get(side.threadId)?.projection.thread.sideChat);

      const interrupted = yield* create("side:interrupted-promotion");
      const retry = { sessionId: interrupted.sessionId, requestId: "side:interrupted" };
      f.state.failEnginePromotionAfterCommit = true;
      yield* owner.promoteSideChat(retry).pipe(Effect.flip);
      assert.isDefined(f.snapshots.get(interrupted.threadId)?.projection.thread.sideChat);
      f.state.failEnginePromotionAfterCommit = false;
      assert.deepEqual(yield* owner.promoteSideChat(retry), { promoted: false });
      assert.isUndefined(f.snapshots.get(interrupted.threadId)?.projection.thread.sideChat);
    }),
  ),
);

it.effect.each(["codex", "claude", "opencode", "acp"])(
  "%s side chats take their first admitted request as title before a reply",
  (instanceId) =>
    Effect.gen(function* () {
      const { fixture: f, owner, side, source } = yield* sideChatTitleFixture(instanceId);
      const text = "Context\n## My request:\n**Inspect** [the request](https://example.com)\n now";
      const result = yield* owner.message({
        sessionId: side.sessionId,
        message: { messageId: "side:first", text },
      });
      assert.equal(result.sideChatTitle, "Inspect the request now");
      assert.equal(f.titles.get(side.sessionId), "Inspect the request now");
      assert.equal(f.titles.get(source.sessionId), "Task");
      assert.equal(f.snapshots.get(side.threadId)!.projection.runs[0]!.status, "starting");
      const later = yield* owner.message({
        sessionId: side.sessionId,
        message: { messageId: "side:later", text: "A later request" },
      });
      assert.isUndefined(later.sideChatTitle);
      assert.equal(f.titles.get(side.sessionId), "Inspect the request now");
    }),
);

it.effect(
  "a rejected first side request leaves the default title available for an accepted retry",
  () =>
    Effect.gen(function* () {
      const { fixture: f, owner, side } = yield* sideChatTitleFixture();
      const input = {
        sessionId: side.sessionId,
        message: { messageId: "first", text: "Retry this request" },
      };
      f.state.failMessage = true;
      yield* owner.message(input).pipe(Effect.flip);
      assert.equal(f.titles.get(side.sessionId), "Side chat");
      assert.equal((yield* owner.message(input)).sideChatTitle, "Retry this request");
      assert.equal(f.titles.get(side.sessionId), "Retry this request");
    }),
);

it.effect(
  "an idle side request with Agent configuration is titled when its Run starts immediately",
  () =>
    Effect.gen(function* () {
      const { fixture: f, owner, side } = yield* sideChatTitleFixture("codex");
      const result = yield* owner.message({
        sessionId: side.sessionId,
        message: {
          messageId: "first",
          text: ':agent-config{mode="plan"}\n**Inspect** status',
        },
      });
      assert.equal(result.sideChatTitle, "Inspect status");
      assert.equal(f.titles.get(side.sessionId), "Inspect status");
      assert.equal(f.snapshots.get(side.threadId)!.projection.runs[0]!.status, "starting");
    }),
);

it.effect.each(["attachment-only", "agent"] as const)(
  "an admitted %s opening side request keeps the default title and later requests do not replace it",
  (kind) =>
    Effect.gen(function* () {
      const { fixture: f, owner, side } = yield* sideChatTitleFixture();
      const message =
        kind === "attachment-only"
          ? {
              messageId: "first",
              text: "",
              attachments: [
                {
                  type: "file" as const,
                  id: "file:one",
                  name: "notes.txt",
                  mimeType: "text/plain",
                  sizeBytes: 4,
                },
              ],
            }
          : { messageId: "first", text: "Opening request" };
      const first = owner.message({ sessionId: side.sessionId, message });
      const result = yield* kind === "agent"
        ? first.pipe(Effect.provideService(CoreApplicationAgent, agent))
        : first;
      assert.isUndefined(result.sideChatTitle);
      assert.equal(f.titles.get(side.sessionId), "Side chat");
      const later = yield* owner.message({
        sessionId: side.sessionId,
        message: { messageId: "later", text: "Later title" },
      });
      assert.isUndefined(later.sideChatTitle);
      assert.equal(f.titles.get(side.sessionId), "Side chat");
    }),
);

it.effect.each([false, true])(
  "queue intake titles a side request only when it is actually published, held %s",
  (held) =>
    Effect.gen(function* () {
      const { fixture: f, owner, side } = yield* sideChatTitleFixture();
      f.state.holdMessages = held;
      const result = yield* owner.queueMessage({
        sessionId: side.sessionId,
        message: { messageId: "first", text: "Opening request" },
      });
      assert.equal(result.sideChatTitle, held ? undefined : "Opening request");
      assert.equal(f.titles.get(side.sessionId), held ? "Side chat" : "Opening request");
    }),
);

it.effect.each(["interactive", "semantic"] as const)(
  "a person replaying an Agent's %s opening cannot name the side chat",
  (entry) =>
    Effect.gen(function* () {
      const { fixture: f, owner, side } = yield* sideChatTitleFixture();
      const input = {
        sessionId: side.sessionId,
        message: { messageId: "agent:first", text: "Agent opening request" },
      };
      const admitted =
        entry === "interactive"
          ? yield* owner.message(input).pipe(Effect.provideService(CoreApplicationAgent, agent))
          : yield* owner
              .sendMessage({ ...input, mode: "auto" })
              .pipe(Effect.provideService(CoreApplicationAgent, agent));
      assert.isUndefined(admitted.sideChatTitle);
      assert.isUndefined((yield* owner.message(input)).sideChatTitle);
      f.state.messageReplay = {
        sequence: 1,
        messageId: input.message.messageId,
        runId: "run:agent:first",
        status: "starting",
        delivery: "started",
      };
      const replayed = yield* owner.sendMessage({
        ...input,
        mode: "auto",
        messageFingerprint: "agent-opening-fingerprint",
        message: { ...input.message, text: "Person retry text" },
      });
      assert.isUndefined(replayed.sideChatTitle);
      assert.equal(f.titles.get(side.sessionId), "Side chat");
      assert.lengthOf(f.snapshots.get(side.threadId)!.projection.runs, 1);
    }),
);

it.effect.each(["sent-second", "resumed-second"] as const)(
  "the first published side request names the chat when a queued first Run is activated after %s",
  (order) =>
    Effect.gen(function* () {
      const { fixture: f, owner, side } = yield* sideChatTitleFixture();
      f.state.holdMessages = true;
      yield* owner.queueMessage({
        sessionId: side.sessionId,
        message: { messageId: "queued:first", text: "Older queued request" },
      });
      if (order === "resumed-second")
        yield* owner.queueMessage({
          sessionId: side.sessionId,
          message: { messageId: "sent:second", text: "Chosen first request" },
        });
      f.state.holdMessages = false;
      const result =
        order === "sent-second"
          ? yield* owner.message({
              sessionId: side.sessionId,
              message: { messageId: "sent:second", text: "Chosen first request" },
            })
          : yield* owner.queue({
              sessionId: side.sessionId,
              requestId: "resume:second",
              action: "resume",
              runId: "run:sent:second",
            });
      assert.equal(result.sideChatTitle, "Chosen first request");
      assert.equal(f.titles.get(side.sessionId), "Chosen first request");
      const current = f.snapshots.get(side.threadId)!;
      f.snapshots.set(side.threadId, {
        ...current,
        projection: {
          ...current.projection,
          runs: current.projection.runs.map((run) =>
            run.userMessageId === "sent:second" ? { ...run, status: "completed" } : run,
          ),
        },
      });
      const resumed = yield* owner.queue({
        sessionId: side.sessionId,
        requestId: "resume:older",
        action: "resume",
        runId: "run:queued:first",
      });
      assert.isUndefined(resumed.sideChatTitle);
      assert.equal(f.titles.get(side.sessionId), "Chosen first request");
    }),
);

it.effect.each([undefined, "run:first"])(
  "resuming the first queued side request names it only after activation, selected Run %s",
  (runId) =>
    Effect.gen(function* () {
      const { fixture: f, owner, side } = yield* sideChatTitleFixture();
      f.state.holdMessages = true;
      yield* owner.queueMessage({
        sessionId: side.sessionId,
        message: { messageId: "first", text: "**Inspect** the paused request" },
      });
      assert.equal(f.titles.get(side.sessionId), "Side chat");
      const input = {
        sessionId: side.sessionId,
        requestId: "resume:first",
        action: "resume" as const,
        ...(runId ? { runId } : {}),
      };
      const result = yield* owner.queue(input);
      assert.equal(result.sideChatTitle, "Inspect the paused request");
      assert.equal(f.titles.get(side.sessionId), "Inspect the paused request");
      assert.equal(f.snapshots.get(side.threadId)!.projection.runs[0]!.status, "starting");
      const replayed = yield* owner.queue(input);
      assert.equal(replayed.sideChatTitle, "Inspect the paused request");
      assert.lengthOf(f.snapshots.get(side.threadId)!.projection.runs, 1);
    }),
);

it.effect(
  "semantic sends return the full first-request title while Core keeps a bounded Unicode prefix",
  () =>
    Effect.gen(function* () {
      const { fixture: f, owner, side } = yield* sideChatTitleFixture();
      const text = `${"中".repeat(1_999)}😀 more request text`;
      const result = yield* owner.sendMessage({
        sessionId: side.sessionId,
        mode: "auto",
        message: { messageId: "first", text },
      });
      assert.equal(result.delivery, "started");
      assert.equal(result.sideChatTitle, text);
      assert.equal(f.titles.get(side.sessionId), "中".repeat(1_999));
      const later = yield* owner.sendMessage({
        sessionId: side.sessionId,
        mode: "auto",
        message: { messageId: "later", text: "Changed title" },
      });
      assert.isUndefined(later.sideChatTitle);
    }),
);

it.effect(
  "accepted side requests still return their title when metadata storage fails, and replay repairs it",
  () =>
    Effect.gen(function* () {
      const { fixture: f, owner, side } = yield* sideChatTitleFixture();
      const input = {
        sessionId: side.sessionId,
        message: { messageId: "first", text: "Accepted request" },
      };
      f.state.failTitleWrite = true;
      assert.equal((yield* owner.message(input)).sideChatTitle, "Accepted request");
      assert.equal(f.titles.get(side.sessionId), "Side chat");
      f.state.failTitleWrite = false;
      assert.equal((yield* owner.message(input)).sideChatTitle, "Accepted request");
      assert.equal(f.titles.get(side.sessionId), "Accepted request");
      assert.lengthOf(f.snapshots.get(side.threadId)!.projection.runs, 1);
    }),
);

it.effect(
  "semantic receipt replay restores the accepted first side title without dispatching again",
  () =>
    Effect.gen(function* () {
      const { fixture: f, owner, side } = yield* sideChatTitleFixture();
      const input = {
        sessionId: side.sessionId,
        mode: "auto" as const,
        message: { messageId: "first", text: "Accepted semantic request" },
      };
      const accepted = yield* owner.sendMessage(input);
      f.state.messageReplay = {
        sequence: 1,
        messageId: "first",
        runId: accepted.runId,
        status: accepted.status,
        delivery: accepted.delivery,
      };
      const before = f.calls.length;
      const replayed = yield* owner.sendMessage({
        ...input,
        messageFingerprint: "accepted-fingerprint",
        message: { messageId: "first", text: "Changed retry text" },
      });
      assert.equal(replayed.sideChatTitle, "Accepted semantic request");
      assert.isFalse(f.calls.slice(before).some((call) => call.method === "thread.send"));
      assert.lengthOf(f.snapshots.get(side.threadId)!.projection.runs, 1);
    }),
);

it.effect("first-request titles cannot overwrite a manually renamed side Session", () =>
  Effect.gen(function* () {
    const { fixture: f, owner, side } = yield* sideChatTitleFixture();
    yield* owner.renameSession({
      operationId: "rename:side",
      payload: { sessionId: side.sessionId, input: { title: "My title" } },
    });
    yield* owner.message({
      sessionId: side.sessionId,
      message: { messageId: "first", text: "First request" },
    });
    assert.equal(f.titles.get(side.sessionId), "My title");
  }),
);

it.effect(
  "replayed side-message receipts use the accepted request instead of altered retry text",
  () =>
    Effect.gen(function* () {
      const { fixture: f, owner, side } = yield* sideChatTitleFixture();
      const input = {
        sessionId: side.sessionId,
        message: { messageId: "first", text: "The accepted request" },
      };
      yield* owner.message(input);
      const replayed = yield* owner.message({
        ...input,
        message: { ...input.message, text: "Unaccepted replacement text" },
      });
      assert.equal(replayed.sideChatTitle, "The accepted request");
      assert.equal(f.titles.get(side.sessionId), "The accepted request");
      assert.lengthOf(f.snapshots.get(side.threadId)!.projection.runs, 1);
    }),
);

it.effect.each(["stored", "live", "standard"] as const)(
  "native side capture preserves current settings without adopting its source or reopening history (%s)",
  (settings) =>
    Effect.gen(function* () {
      const f = setup({
        defaultRuntimeMode: Effect.succeed("auto"),
        ...(settings === "stored"
          ? {}
          : {
              nativeCodexSettings: (threadId) => {
                assert.equal(threadId, codexImport.nativeSessionId);
                return {
                  model: "model-b",
                  reasoningEffort: settings === "standard" ? null : "low",
                  serviceTier: settings === "standard" ? null : "fast",
                  personality: null,
                  collaborationMode: {
                    mode: "plan",
                    settings: {
                      model: "model-b",
                      reasoning_effort: "low",
                      developer_instructions: null,
                    },
                  },
                };
              },
            }),
      });
      f.state.nativeSession = {
        id: "native-source",
        projectId: "project",
        displayTitle: "Native source",
        archived: false,
        thread: {
          threadId: codexImport.nativeSessionId,
          executionHostId: "local",
          backendBinding: { driver: "codex", instanceId: "codex" },
          cwd: "/native/work",
          statusType: "active",
          executionProfile: { modelId: "model-b", reasoningEffort: "low", serviceTier: "fast" },
        },
      } as ProjectSession;
      const original = structuredClone(f.state.nativeSession);
      const owner = yield* f.owner;
      const input = {
        source: { sessionId: "native-source", threadId: codexImport.nativeSessionId },
        sessionId: "native-side",
        requestId: "native-side:create",
        acceptedAt: launch.acceptedAt,
      };
      const side = yield* owner.createSideChat(input);
      assert.isFalse(f.bindings.has("native-source"));
      assert.deepEqual(f.state.nativeSession, original);
      const capture = [...f.imports.values()][0]!;
      assert.isTrue(capture.sideChatCapture);
      assert.equal(capture.runtimeMode, "auto");
      assert.equal(capture.sourceNativeThreadId, codexImport.nativeSessionId);
      assert.equal(capture.interactionMode, settings === "stored" ? undefined : "plan");
      assert.deepEqual(capture.modelSelection, {
        instanceId: "codex",
        model: "model-b",
        options:
          settings === "standard"
            ? [{ id: "serviceTier", value: "default" }]
            : [
                { id: "reasoningEffort", value: "low" },
                { id: "serviceTier", value: "fast" },
              ],
      });
      assert.isNotNull(f.snapshots.get(capture.threadId)!.projection.thread.deletedAt);
      assert.equal(f.bindings.size, 1);
      const reads = f.calls.filter((c) => c.method === "thread.import-native").length;
      f.state.nativeSession = null;
      assert.deepEqual(yield* owner.createSideChat(input), side);
      assert.equal(f.calls.filter((c) => c.method === "thread.import-native").length, reads);
    }),
);

it.effect.each(["current", "missing", "account", "home"] as const)(
  "captures passive Claude history with its native identity and choices only from the current profile (%s)",
  (profile) =>
    Effect.gen(function* () {
      const backendBinding = { driver: "claudeAgent" as const, instanceId: "personal" };
      const instanceId = backendBinding.instanceId!;
      const f = setup({}, [
        {
          instanceId,
          driver: "claudeAgent",
          enabled: true,
          models: [
            { slug: "claude_DwwtN-gWKTuDgY0CipiA2mDkEAwUiZeUsBeQSfYr0Ks", isDefault: true },
            {
              slug: "claude-current",
              capabilities: {
                optionDescriptors: [
                  { id: "effort", type: "select", options: [{ id: "high" }] },
                  { id: "fastMode", type: "boolean" },
                  { id: "thinking", type: "boolean" },
                  { id: "contextWindow", type: "select", options: [{ id: "1m" }] },
                ],
              },
            },
          ],
        },
      ] as unknown as AgentRuntimeOperations["providers.read"]["output"]);
      f.state.nativeImportSourceHome = "/native/claude";
      f.state.nativeSession = {
        id: "native-source",
        projectId: "project",
        displayTitle: "Claude source",
        archived: false,
        thread: {
          threadId: "claude-product-thread",
          executionHostId: "local",
          backendBinding,
          cwd: "/native/work",
          statusType: "idle",
        },
      } as ProjectSession;
      f.state.nativeBackendSession = {
        threadId: "claude-product-thread",
        backendBinding:
          profile === "account" ? { ...backendBinding, instanceId: "other" } : backendBinding,
        backendSessionId: codexImport.nativeSessionId,
        nativeHome: profile === "home" ? "/different/claude" : "/native/claude",
        updatedAt: 0,
        runtimeOptions: null,
        nativeState: {
          ever_saved: true,
          preferences: {
            model: "claude-current",
            effort: "high",
            fast: true,
            thinking: false,
            context: "1m",
            interaction_mode: "plan",
          },
        },
      };
      if (profile === "missing") f.state.nativeBackendSession = null;
      const original = structuredClone(f.state.nativeBackendSession);
      const owner = yield* f.owner;
      const create = owner.createSideChat({
        source: { sessionId: "native-source" },
        sessionId: "native-side",
        requestId: "native-side:create",
        acceptedAt: launch.acceptedAt,
      });
      if (profile !== "current") {
        yield* create.pipe(Effect.flip);
        assert.equal(f.imports.size, 0);
        assert.equal(f.bindings.size, 0);
        return;
      }
      yield* create;
      const capture = [...f.imports.values()][0]!;
      assert.equal(capture.sourceNativeThreadId, codexImport.nativeSessionId);
      assert.equal(capture.sourceHome, "/native/claude");
      assert.equal(capture.interactionMode, "plan");
      assert.deepEqual(capture.modelSelection, {
        instanceId,
        model: "claude-current",
        options: [
          { id: "fastMode", value: true },
          { id: "thinking", value: false },
          { id: "contextWindow", value: "1m" },
          { id: "effort", value: "high" },
        ],
      });
      assert.isFalse(f.bindings.has("native-source"));
      assert.deepEqual(f.state.nativeBackendSession, original);
    }),
);

it.effect(
  "reconnection retains attached side Sessions and continues through the persisted binding",
  () =>
    Effect.gen(function* () {
      const f = setup();
      const owner = yield* f.owner;
      const source = yield* owner.launch(launch);
      const side = yield* owner.createSideChat({
        source: { sessionId: source.sessionId },
        sessionId: "orphan-side",
        requestId: "orphan:create",
        acceptedAt: launch.acceptedAt,
      });
      const persisted = structuredClone(f.bindings.get(side.sessionId));
      const reconnected = yield* f.owner;
      yield* reconnected.reconcileStore(f.connection(), "profile:reconnected");
      yield* reconnected.cleanupDeletedSessions;
      const read = yield* reconnected.read({ sessionId: side.sessionId });
      assert.equal(read.snapshot.projection.thread.id, side.threadId);
      yield* reconnected.message({
        sessionId: side.sessionId,
        message: { messageId: "side:after-reconnect", text: "Continue the side question" },
      });
      assert.deepEqual(f.bindings.get(side.sessionId), persisted);
      assert.equal(f.bindings.size, 2);
      assert.equal(f.cleanups.size, 0);
      assert.isNull(f.snapshots.get(side.threadId)!.projection.thread.deletedAt);
      assert.isNull(f.snapshots.get(source.threadId)!.projection.thread.deletedAt);
      assert.isTrue(
        [...f.commands.values()].some(
          (command) => command.type === "message.dispatch" && command.threadId === side.threadId,
        ),
      );
    }),
);

for (const runtimeMode of [undefined, "approval-required", "auto", "full-access"] as const) {
  it.effect(`launches with ${runtimeMode ?? "the Profile default"} native execution mode`, () =>
    Effect.gen(function* () {
      const f = setup({ defaultRuntimeMode: Effect.succeed("auto") });
      const owner = yield* f.owner;
      const result = yield* owner.launch({ ...launch, ...(runtimeMode ? { runtimeMode } : {}) });
      assert.equal(
        f.snapshots.get(result.threadId)!.projection.thread.runtimeMode,
        runtimeMode ?? "auto",
      );
      const read = yield* owner.read({ sessionId: result.sessionId });
      assert.equal(read.snapshot.projection.thread.runtimeMode, runtimeMode ?? "auto");
      yield* owner.setModes({
        sessionId: result.sessionId,
        requestId: "set-native",
        runtimeMode: "approval-required",
      });
      assert.deepInclude([...f.commands.values()].at(-1), {
        type: "thread.runtime-mode.set",
        threadId: result.threadId,
        runtimeMode: "approval-required",
      });
    }),
  );
}

it.effect("defaults recovered roots and imported Sessions to the current Profile preference", () =>
  Effect.gen(function* () {
    const f = setup({ defaultRuntimeMode: Effect.succeed("auto") });
    const owner = yield* f.owner;
    f.state.failThreadCreate = true;
    assert.equal((yield* owner.launch(launch).pipe(Effect.result))._tag, "Failure");
    const recovered = yield* owner.read({ sessionId: launch.sessionId });
    assert.equal(recovered.snapshot.projection.thread.runtimeMode, "auto");
    yield* importConversation(owner, codexImport);
    assert.equal([...f.imports.values()][0]?.runtimeMode, "auto");
  }),
);

it.effect(
  "rejects native launch escalation before binding and carries restricted ceilings to commands",
  () =>
    Effect.gen(function* () {
      const f = setup();
      const owner = yield* f.owner;
      const modeLimit = { runtimeMode: "approval-required", interactionMode: "default" } as const;
      const denied = yield* owner
        .launch({ ...launch, runtimeMode: "full-access", modeLimit })
        .pipe(Effect.flip);
      assert.equal(denied.message, "runtime_mode_escalation_denied");
      assert.equal(f.bindings.size, 0);
      const launched = yield* owner.launch({
        ...launch,
        runtimeMode: "approval-required",
        modeLimit,
      });
      for (const call of f.calls.filter((call) => call.method === "command.dispatch")) {
        const input = call.input as AgentRuntimeOperations["command.dispatch"]["input"];
        if (input.command.type === "thread.create" || input.command.type === "message.dispatch")
          assert.deepEqual(input.modeLimit, modeLimit);
      }
      yield* owner.sendMessage({
        sessionId: launched.sessionId,
        mode: "auto",
        modeLimit,
        message: { messageId: "restricted-send", text: "Continue" },
      });
      assert.deepEqual(
        (
          f.calls.findLast((call) => call.method === "thread.send")!
            .input as AgentRuntimeOperations["thread.send"]["input"]
        ).modeLimit,
        modeLimit,
      );
      const current = f.snapshots.get(launched.threadId)!;
      f.snapshots.set(launched.threadId, {
        ...current,
        projection: {
          ...current.projection,
          thread: { ...current.projection.thread, runtimeMode: "full-access" },
        },
      });
      assert.equal(
        (yield* owner
          .sendMessage({
            sessionId: launched.sessionId,
            mode: "auto",
            modeLimit,
            message: { messageId: "escalating-send", text: "Continue" },
          })
          .pipe(Effect.flip)).message,
        "runtime_mode_escalation_denied",
      );
    }),
);

for (const kind of [
  "command",
  "file-read",
  "file-change",
  "permission",
  "mcp-elicitation",
] as const) {
  it.effect(`admits exact live ${kind} approval decisions and supported decline feedback`, () =>
    Effect.gen(function* () {
      const f = setup();
      const owner = yield* f.owner;
      const launched = yield* owner.launch(launch);
      const current = f.snapshots.get(launched.threadId)!;
      f.snapshots.set(launched.threadId, {
        ...current,
        projection: {
          ...current.projection,
          nodes: [
            { id: "approval-node", threadId: launched.threadId, runId: "approval-run" },
          ] as never,
          providerSessions: [{ id: "approval-session", status: "waiting" }] as never,
          runtimeRequests: [
            {
              id: "approval",
              kind,
              nodeId: "approval-node",
              status: "pending",
              responseCapability: {
                type: "live",
                providerSessionId: "approval-session",
                supportsFeedback: true,
              },
            },
          ] as never,
          turnItems: [
            {
              id: "approval-item",
              type: "approval_request",
              requestId: "approval",
              options: [
                { decision: "acceptForSession", label: "Allow for session" },
                { decision: "decline", label: "Decline" },
              ],
            },
          ] as never,
        },
      });
      const input = { sessionId: launched.sessionId, requestId: "approval", runId: "approval-run" };
      for (const invalid of [
        { ...input, runId: "another-run", decision: "decline" as const },
        { ...input, decision: "accept" as const },
        { ...input, decision: "acceptForSession" as const, feedback: "No" },
        { ...input, decision: "decline" as const, feedback: " " },
        { ...input, decision: "decline" as const, answers: {} },
        {
          ...input,
          decision: "decline" as const,
          respondedBy: { kind: "agent" as const, senderThreadId: "agent" },
        },
      ])
        assert.equal((yield* owner.respond(invalid).pipe(Effect.result))._tag, "Failure");
      assert.equal(
        (yield* owner
          .respond({ ...input, decision: "decline" })
          .pipe(Effect.provideService(CoreApplicationAgent, agent), Effect.result))._tag,
        "Failure",
      );
      yield* owner.respond({
        ...input,
        decision: "acceptForSession",
        submissionId: "approval-batch",
      });
      yield* owner.respond({
        ...input,
        decision: "decline",
        feedback: "Keep the network disabled",
        submissionId: "decline-batch",
      });
      assert.deepInclude([...f.commands.values()].at(-1), {
        type: "runtime-request.respond",
        decision: "decline",
        feedback: "Keep the network disabled",
      });
      const snapshot = f.snapshots.get(launched.threadId)!;
      f.snapshots.set(launched.threadId, {
        ...snapshot,
        projection: { ...snapshot.projection, providerSessions: [] },
      });
      assert.equal(
        (yield* owner
          .respond({ ...input, decision: "decline", submissionId: "lost-connection" })
          .pipe(Effect.result))._tag,
        "Failure",
      );
    }),
  );
}

it.effect("answers a Runtime approval without a provider session", () =>
  Effect.gen(function* () {
    const fixture = setup();
    const owner = yield* fixture.owner;
    const launched = yield* owner.launch(launch);
    const current = fixture.snapshots.get(launched.threadId)!;
    fixture.snapshots.set(launched.threadId, {
      ...current,
      projection: {
        ...current.projection,
        nodes: [
          { id: "approval-node", threadId: launched.threadId, runId: "approval-run" },
        ] as never,
        providerSessions: [],
        runtimeRequests: [
          {
            id: "approval",
            kind: "command",
            nodeId: "approval-node",
            status: "pending",
            responseCapability: { type: "runtime", attemptId: "approval-attempt" },
          },
        ] as never,
        turnItems: [
          {
            id: "approval-item",
            type: "approval_request",
            requestId: "approval",
            options: [
              { decision: "accept", label: "Approve once" },
              { decision: "decline", label: "Decline" },
            ],
          },
        ] as never,
      },
    });
    const input = { sessionId: launched.sessionId, requestId: "approval", runId: "approval-run" };
    const withFeedback = yield* owner
      .respond({ ...input, decision: "decline", feedback: "Please use a different approach" })
      .pipe(Effect.result);
    assert.equal(withFeedback._tag, "Failure");
    yield* owner.respond({ ...input, decision: "accept" });
    assert.deepInclude([...fixture.commands.values()].at(-1), {
      type: "runtime-request.respond",
      threadId: launched.threadId,
      requestId: input.requestId,
      decision: "accept",
    });
  }),
);

it.effect("retains the caller ceiling when the target broadens during resource preparation", () =>
  Effect.gen(function* () {
    let f: ReturnType<typeof setup>;
    f = setup({}, [], (input) =>
      Effect.sync(() => {
        const current = f.snapshots.get(input.threadId)!;
        f.snapshots.set(input.threadId, {
          ...current,
          projection: {
            ...current.projection,
            thread: { ...current.projection.thread, runtimeMode: "full-access" },
          },
        });
        return { attachments: [] };
      }),
    );
    const owner = yield* f.owner;
    const launched = yield* owner.launch({ ...launch, runtimeMode: "approval-required" });
    const error = yield* owner
      .sendMessage({
        sessionId: launched.sessionId,
        mode: "auto",
        modeLimit: { runtimeMode: "approval-required", interactionMode: "default" },
        resources: [
          {
            name: "evidence.txt",
            mimeType: "text/plain",
            sizeBytes: 1,
            source: "/authorized/evidence.txt",
          },
        ],
        message: { messageId: "racing-mode", text: "Continue" },
      })
      .pipe(Effect.flip);
    assert.equal(error.message, "runtime_mode_escalation_denied");
  }),
);

it.effect(
  "reads the Profile default at launch while preserving already materialized Thread modes",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.acquireRelease(
        Effect.promise(() => mkdtemp(join(tmpdir(), "nodex-runtime-default-"))),
        (directory) => Effect.promise(() => rm(directory, { recursive: true, force: true })),
      );
      const settings = yield* makeApplicationSettings({
        environment: {},
        hostHomeDirectory: home,
        settingsPath: join(home, "config.toml"),
      });
      const f = setup();
      const owner = yield* f.owner.pipe(Effect.provideService(ApplicationSettings, settings));
      const first = yield* owner.launch(launch);
      assert.equal(
        f.snapshots.get(first.threadId)!.projection.thread.runtimeMode,
        DEFAULT_RUNTIME_MODE,
      );
      yield* settings.update({
        type: "update-agent-runtime",
        input: { defaultRuntimeMode: "approval-required" },
      });
      const second = yield* owner.launch({
        ...launch,
        launchId: "launch:changed-default",
        sessionId: "session:changed-default",
        message: { ...launch.message, messageId: "message:changed-default" },
      });
      assert.equal(
        f.snapshots.get(second.threadId)!.projection.thread.runtimeMode,
        "approval-required",
      );
      assert.equal(
        (yield* owner.read({ sessionId: first.sessionId })).snapshot.projection.thread.runtimeMode,
        DEFAULT_RUNTIME_MODE,
      );
    }),
);

it.effect("automatic launches carry the Automation identity and server authorship", () =>
  Effect.gen(function* () {
    const f = setup();
    const owner = yield* f.owner;
    yield* owner.launch({
      ...launch,
      messageOrigin: "automation",
      automationExecution: {
        automationId: "automation:definition",
        runId: "automation:run",
        leaseId: "automation:lease",
        dispatchId: "automation:dispatch",
      },
    });
    const initial = [...f.commands.values()].find((command) => command.type === "message.dispatch");
    assert.deepInclude(initial, {
      createdBy: "system",
      creationSource: "server",
      scheduledTaskId: "automation:definition",
    });
  }),
);

it.effect.each(["existing", "missing", "archived"])(
  "adopts unbound conversations with %s Projects",
  (kind) =>
    Effect.gen(function* () {
      const f = setup();
      const owner = yield* f.owner;
      const root = snapshot("retained-conversation");
      f.snapshots.set(root.projection.thread.id, {
        ...root,
        projection: {
          ...root.projection,
          thread: { ...root.projection.thread, title: "Retained conversation" },
        },
      });
      if (kind === "missing") f.state.missingProjects.add("project");
      if (kind === "archived") f.state.lifecycle = "archived";
      yield* owner.reconcileStore(f.connection(), "profile:restored-epoch");
      const binding = [...f.bindings.values()][0]!;
      assert.equal(binding.project_id, kind === "existing" ? "project" : null);
      assert.equal(binding.runtime_thread_id, "retained-conversation");
      const admission = f.applied.find(
        (operation) => operation.intent.kind === "create_agent_runtime_session",
      )!;
      assert.equal(admission.intent.kind, "create_agent_runtime_session");
      if (admission.intent.kind !== "create_agent_runtime_session")
        return assert.fail("Expected Session adoption");
      assert.equal(admission.intent.title, "Retained conversation");
      assert.deepEqual(admission.intent.initial_page_ids, []);
      assert.equal(f.state.storeCoordinate, "profile:restored-epoch");
      assert.isFalse([...f.commands.values()].some((command) => command.type === "thread.create"));
    }),
);

it.effect("retires Sessions for deleted roots without deleting the conversation again", () =>
  Effect.gen(function* () {
    const f = setup();
    const owner = yield* f.owner;
    const created = yield* owner.launch(launch);
    const current = f.snapshots.get(created.threadId)!;
    f.snapshots.set(created.threadId, {
      ...current,
      projection: {
        ...current.projection,
        thread: { ...current.projection.thread, deletedAt: "2026-11-01T00:00:00Z" },
      },
    });
    yield* owner.reconcileStore(f.connection(), "profile:restored");
    assert.isFalse(f.bindings.has(created.sessionId));
    assert.equal(f.cleanups.size, 0);
    assert.isTrue(f.order.includes("core.delete"));
    assert.isFalse([...f.commands.values()].some((command) => command.type === "thread.delete"));
    assert.equal(f.state.storeCoordinate, "profile:restored");
  }),
);

it.effect(
  "retries a failed reconciliation before recording the coordinate, without duplicate adoption",
  () =>
    Effect.gen(function* () {
      const f = setup();
      const owner = yield* f.owner;
      f.snapshots.set("unbound", snapshot("unbound"));
      f.state.failCoreAcknowledgment = true;
      f.state.failEngineArchive = true;
      f.state.archived = true;
      yield* owner.reconcileStore(f.connection(), "profile:new").pipe(Effect.flip);
      assert.isNull(f.state.storeCoordinate);
      assert.equal(f.bindings.size, 1);
      const first = [...f.bindings.values()][0]!;
      f.state.failCoreAcknowledgment = false;
      f.state.failEngineArchive = false;
      yield* owner.reconcileStore(f.connection(), "profile:new");
      assert.equal(f.bindings.size, 1);
      assert.deepEqual([...f.bindings.values()][0], first);
      assert.equal(f.state.storeCoordinate, "profile:new");
      assert.equal(
        f.applied.filter((input) => input.intent.kind === "create_agent_runtime_session").length,
        1,
      );
    }),
);

it.effect("does no full pass for a matching coordinate and pages all roots after a change", () =>
  Effect.gen(function* () {
    const f = setup();
    const owner = yield* f.owner;
    f.state.storeCoordinate = "profile:same";
    yield* owner.reconcileStore(f.connection(), "profile:same");
    assert.deepEqual(
      f.calls.map((call) => call.method),
      ["store.coordinate.read"],
    );
    for (let index = 0; index < 205; index += 1) {
      const id = `root:${String(index).padStart(3, "0")}`;
      f.snapshots.set(id, snapshot(id));
    }
    f.snapshots.set("delegated-child", snapshot("delegated-child", "root:000"));
    yield* owner.reconcileStore(f.connection(), "profile:changed");
    assert.equal(f.bindings.size, 205);
    assert.equal(f.calls.filter((call) => call.method === "execution.roots").length, 2);
    assert.equal(f.state.storeCoordinate, "profile:changed");
  }),
);

it.effect("does not re-adopt a root whose Core deletion is pending", () =>
  Effect.gen(function* () {
    const f = setup();
    const owner = yield* f.owner;
    f.snapshots.set("deleted-session-root", snapshot("deleted-session-root"));
    f.cleanups.set("deleted", {
      cleanup_id: "deleted",
      session_id: "deleted",
      project_id: "project",
      runtime_id: "engine",
      runtime_thread_id: "deleted-session-root",
      created_at: "2026-11-01T00:00:00Z",
    });
    yield* owner.reconcileStore(f.connection(), "profile:new");
    assert.equal(f.bindings.size, 0);
    assert.equal(f.cleanups.size, 0);
    assert.isNotNull(f.snapshots.get("deleted-session-root")!.projection.thread.deletedAt);
  }),
);

it.effect("stops running replies with the ordinary interrupt and waits for settlement", () =>
  Effect.gen(function* () {
    const f = setup();
    const owner = yield* f.owner;
    const current = snapshot("reply");
    f.snapshots.set("reply", {
      ...current,
      projection: {
        ...current.projection,
        runs: [{ id: "running", status: "running" } as never],
      },
    });
    const stopping = yield* owner.stopRunningReplies().pipe(Effect.forkScoped);
    yield* TestClock.adjust(100);
    yield* Fiber.join(stopping);
    assert.deepEqual(
      [...f.commands.values()].map(({ commandId: _id, ...command }) => command),
      [{ type: "run.interrupt", threadId: "reply", runId: "running", holdQueue: true }],
    );
    assert.equal(f.calls.filter((call) => call.method === "execution.activity").length, 2);
  }),
);

it.effect(
  "bounds restore reply settlement, then lets restore proceed without reissuing interrupts",
  () =>
    Effect.gen(function* () {
      const f = setup();
      const owner = yield* f.owner;
      f.state.stopSettles = false;
      const current = snapshot("reply");
      f.snapshots.set("reply", {
        ...current,
        projection: {
          ...current.projection,
          runs: [{ id: "running", status: "running" } as never],
        },
      });
      const stopping = yield* owner.stopRunningReplies().pipe(Effect.result, Effect.forkScoped);
      yield* TestClock.adjust("30 seconds");
      assert.equal((yield* Fiber.join(stopping))._tag, "Success");
      assert.equal(f.commands.size, 1);
    }),
);

it.effect("aligns inactive bound roots with restored Session placement and archive", () =>
  Effect.gen(function* () {
    const f = setup();
    const owner = yield* f.owner;
    const opened = yield* owner.launch(launch);
    f.bindings.set(opened.sessionId, {
      ...f.bindings.get(opened.sessionId)!,
      project_id: "restored-project",
    });
    f.state.archived = true;
    yield* owner.reconcileStore(f.connection(), "profile:restored-placement");
    const thread = f.snapshots.get(opened.threadId)!.projection.thread;
    assert.equal(thread.projectId, "restored-project");
    assert.isNotNull(thread.archivedAt);
    assert.equal(f.state.storeCoordinate, "profile:restored-placement");
  }),
);

it.effect("host input keeps server authorship and can replay its receipt", () =>
  Effect.gen(function* () {
    const f = setup();
    const owner = yield* f.owner;
    const started = yield* owner.launch({ ...launch, messageOrigin: "host" });
    const initial = [...f.commands.values()].find((command) => command.type === "message.dispatch");
    assert.deepInclude(initial, { createdBy: "system", creationSource: "server" });
    const host = {
      sessionId: started.sessionId,
      mode: "queue" as const,
      origin: "host" as const,
      messageFingerprint: "host-fingerprint",
      message: { messageId: "host-update", text: "Work updates" },
    };
    yield* owner.sendMessage(host);
    const sent = f.calls.find((call) => call.method === "thread.send");
    assert.deepInclude(sent?.input, { createdBy: "system" });
    f.state.messageReplay = {
      delivery: "queued",
      messageId: "host-update",
      runId: "run:host",
      turnItemId: null,
    } as never;
    yield* owner.sendMessage(host);
    assert.equal(
      (yield* owner.sendMessage(host).pipe(
        Effect.provideService(CoreApplicationAgent, {
          profile_id: "profile",
          authority: {
            thread_id: "source",
            turn_id: "turn",
            root_thread_id: "source",
            actor_project_id: "project",
            library_id: "library",
            store_epoch: "epoch",
          },
        }),
        Effect.result,
      ))._tag,
      "Failure",
    );
  }),
);

it.effect(
  "observes Session metadata without repairing missing roots or starting an absent Runtime",
  () =>
    Effect.gen(function* () {
      const fixture = setup();
      const owner = yield* fixture.owner;
      const started = yield* owner.launch(launch);
      const commandCount = fixture.commands.size;
      fixture.calls.length = 0;
      assert.isNotNull(yield* owner.observeSessionMetadata({ sessionId: started.sessionId }));
      assert.deepEqual(
        fixture.calls.map((call) => call.method),
        ["sessions.metadata", "thread.execution", "thread.read-details", "execution.activity"],
      );
      assert.deepInclude(fixture.calls.at(-2)?.input, { runLimit: 1 });
      assert.deepEqual(fixture.calls.at(-1)?.input, { rootThreadIds: [started.threadId] });
      fixture.snapshots.delete(started.threadId);
      fixture.calls.length = 0;
      assert.isNull(yield* owner.observeSessionMetadata({ sessionId: started.sessionId }));
      assert.deepEqual(
        fixture.calls.map((call) => call.method),
        ["sessions.metadata"],
      );
      assert.equal(fixture.commands.size, commandCount);
      const cold = setup({ runtimeExists: Effect.succeed(false) });
      assert.isNull(yield* (yield* cold.owner).observeSessionMetadata({ sessionId: "chat" }));
      assert.deepEqual(cold.calls, []);
    }),
);

it.effect.each(["work", "inbox", "page", "active-chat"] as const)(
  "joins the %s Page Workspace at admission and prepares its checkout behind the first Run",
  (source) =>
    Effect.scoped(
      Effect.gen(function* () {
        const created = yield* Deferred.make<void>();
        const fixture = setup({
          prepareWorkspace: () => Effect.die("A Page chat never gets a worktree of its own"),
          pageWorkspaces: {
            claim: (input) =>
              Effect.sync(() => {
                assert.isTrue(fixture.bindings.has(input.sessionId));
                assert.equal(input.workPage.pageId, "page:work");
                fixture.order.push("workspace.claim");
                return { workspace: pageWorkspace, lease: null };
              }),
            prepare: () =>
              Deferred.await(created).pipe(
                Effect.tap(() => Effect.sync(() => fixture.order.push("workspace.prepare"))),
                Effect.as(pageCheckout),
              ),
          },
        });
        if (source === "work") fixture.state.workLaunchPage = "page:work";
        if (source === "active-chat") {
          fixture.state.sessionWorkPage = "page:work";
          fixture.state.workLaunchPage = "page:older-launch";
        }
        const owner = yield* fixture.owner;
        const result = yield* owner.launch({
          ...launch,
          ...(source === "work" || source === "active-chat"
            ? {}
            : { workPage: { pageId: "page:work", onlyIfAgentWork: source === "page" } }),
        });
        // The launch returned without waiting on Git: the prompt is durable and its Run waits.
        const waiting = fixture.snapshots.get(result.threadId)!.projection;
        assert.equal(waiting.thread.worktreePath, "/workspace");
        assert.equal(waiting.runs[0]?.status, "preparing");
        assert.isFalse(fixture.order.includes("workspace.prepare"));
        for (const [earlier, later] of [
          ["core.bind", "workspace.claim"],
          ["workspace.claim", "engine.thread.create"],
          ["engine.thread.create", "engine.message.dispatch"],
        ] as const)
          assert.isBelow(fixture.order.indexOf(earlier), fixture.order.indexOf(later));
        const dispatched = [...fixture.commands.values()].find(
          (command) => command.type === "message.dispatch",
        );
        assert.deepEqual(dispatched?.type === "message.dispatch" && dispatched.dispatchMode, {
          type: "defer_start",
          workspaceStrategy: {
            type: "worktree",
            baseRef: pageWorkspace.base_commit_oid,
            branch: pageWorkspace.branch_name,
          },
        });
        yield* Deferred.succeed(created, undefined);
        yield* awaitCommand(fixture, "prepared-run.release");
        const thread = fixture.snapshots.get(result.threadId)!.projection.thread;
        assert.equal(thread.worktreePath, "/page-workspace");
        assert.equal(thread.branch, "nodex-12-work");
        assert.deepEqual(thread.executionLocation, {
          hostId: "local",
          projectId: launch.projectId,
          ...pageCheckout.location,
        });
      }),
    ),
);

it.effect("a Page chat starts at once in the checkout its Page already has", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fixture = setup({
        pageWorkspaces: {
          claim: () => Effect.succeed({ workspace: pageWorkspace, lease: pageCheckout }),
          prepare: () => Effect.die("An existing checkout needs no preparation"),
        },
      });
      const owner = yield* fixture.owner;
      const result = yield* owner.launch({ ...launch, workPage: { pageId: "page:work" } });
      const commands = [...fixture.commands.values()];
      assert.deepEqual(
        commands.map((command) => command.type),
        ["thread.create", "message.dispatch"],
      );
      const dispatched = commands[1] as Extract<AgentCommand, { type: "message.dispatch" }>;
      assert.equal(dispatched.dispatchMode.type, "start_immediately");
      const thread = fixture.snapshots.get(result.threadId)!.projection.thread;
      assert.equal(thread.worktreePath, "/page-workspace");
      assert.equal(thread.branch, "nodex-12-work");
      assert.deepEqual(yield* owner.worktreeChats.location(thread.id), {
        hostId: "local",
        projectId: launch.projectId,
        ...pageCheckout.location,
      });
    }),
  ),
);

it.effect("a Page that cannot have a checkout fails its chat's preparation, never its launch", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const workPage = { pageId: "page:work" };
      let repaired = false;
      const fixture = setup({
        prepareWorkspace: () => Effect.die("A Page chat never gets a worktree of its own"),
        pageWorkspaces: {
          claim: () => Effect.succeed({ workspace: null, lease: null }),
          prepare: (input) =>
            Effect.suspend(() => {
              assert.deepEqual(input.workPage, workPage);
              return repaired
                ? Effect.succeed(pageCheckout)
                : Effect.fail(
                    new PageCheckoutError({
                      cause: new Error("This repository has no commits yet"),
                    }),
                  );
            }),
        },
      });
      const owner = yield* fixture.owner;
      const result = yield* owner.launch({ ...launch, workPage });
      const failed = yield* awaitCommand(fixture, "prepared-run.fail");
      if (failed.type !== "prepared-run.fail") return yield* Effect.die("Missing failure");
      assert.deepInclude(failed.failure, {
        message: "This repository has no commits yet",
        retryable: true,
      });
      repaired = true;
      yield* owner.retryPreparation({
        sessionId: result.sessionId,
        runId: failed.runId,
        requestId: "retry:repaired",
        workLocally: false,
      });
      yield* awaitCommand(fixture, "prepared-run.release");
      const thread = fixture.snapshots.get(result.threadId)!.projection.thread;
      assert.equal(thread.worktreePath, "/page-workspace");
    }),
  ),
);

it.effect("a Page chat kept out of its Page's workspace runs in the Project's checkout", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fixture = setup({
        pageWorkspaces: {
          claim: () =>
            Effect.die("A chat that keeps its checkout never joins the Page's workspace"),
          prepare: () => Effect.die("A chat that keeps its checkout never prepares a worktree"),
        },
      });
      const owner = yield* fixture.owner;
      const result = yield* owner.launch({
        ...launch,
        workPage: { pageId: "page:work", joinsWorkspace: false },
      });
      const thread = fixture.snapshots.get(result.threadId)!.projection.thread;
      assert.notEqual(thread.worktreePath, "/page-workspace");
    }),
  ),
);

it.effect("requires linked Git evidence for existing legacy Runtime checkouts", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const run = promisify(execFile);
      const git = (cwd: string, ...args: string[]) =>
        Effect.tryPromise(() => run("git", args, { cwd }));
      const fs = yield* FileSystem.FileSystem;
      const classify = yield* makeLegacyRuntimeWorktree;
      const temporary = yield* fs.makeTempDirectoryScoped({
        prefix: "nodex-legacy-worktree-test-",
      });
      const home = yield* fs.realPath(temporary);
      const source = join(home, "source");
      const ordinary = join(home, "beef", "other-repo");
      const managed = join(home, "old-root", "abcd", "source");
      const currentRoot = join(source, "current-root");
      const current = join(currentRoot, "old-name");
      const external = join(home, "external");
      for (const directory of [source, ordinary, dirname(managed), currentRoot])
        yield* fs.makeDirectory(directory, { recursive: true });
      for (const repository of [source, ordinary]) {
        yield* git(repository, "init");
        yield* git(
          repository,
          "-c",
          "user.name=Nodex Test",
          "-c",
          "user.email=test@example.test",
          "commit",
          "--allow-empty",
          "-m",
          "base",
        );
      }
      for (const checkout of [managed, current, external])
        yield* git(source, "worktree", "add", "--detach", checkout, "HEAD");
      const nested = join(managed, "beef", "package");
      const missing = join(home, "previous-root", "defa", "source");
      yield* fs.makeDirectory(nested, { recursive: true });
      for (const [cwd, expected] of [
        [source, null],
        [ordinary, null],
        [external, null],
        [current, current],
        [managed, managed],
        [nested, managed],
        [join(missing, "beef", "package"), missing],
      ] as const) {
        const classified = yield* classify(cwd, [source], Effect.succeed(currentRoot));
        assert.equal(classified === null ? null : normalize(classified), expected, cwd);
      }
    }),
  ).pipe(
    Effect.provideService(CodexGitProbe, makeGitProbe({ environment: process.env })),
    Effect.provide(NodeServices.layer),
  ),
);

it.effect("opening a chat while it launches waits for the launch's own Thread", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const admitting = yield* Deferred.make<void>();
      const admitted = yield* Deferred.make<void>();
      const fixture = setup({
        pageWorkspaces: {
          claim: () =>
            Deferred.succeed(admitting, undefined).pipe(
              Effect.andThen(Deferred.await(admitted)),
              Effect.as({ workspace: pageWorkspace, lease: pageCheckout }),
            ),
          prepare: () => Effect.die("An existing checkout needs no preparation"),
        },
      });
      const owner = yield* fixture.owner;
      const launching = yield* owner
        .launch({ ...launch, workPage: { pageId: "page:work" } })
        .pipe(Effect.forkChild);
      yield* Deferred.await(admitting);
      // Core has bound the Session and its Thread does not exist yet: the moment a chat opens.
      assert.isTrue(fixture.bindings.has(launch.sessionId));
      const opening = yield* owner.read({ sessionId: launch.sessionId }).pipe(Effect.forkChild);
      for (let turn = 0; turn < 50; turn += 1) yield* Effect.yieldNow;
      assert.lengthOf(
        [...fixture.commands.values()].filter((command) => command.type === "thread.create"),
        0,
        "A read never creates a Thread while the launch that owns it is admitting",
      );
      yield* Deferred.succeed(admitted, undefined);
      const started = yield* Fiber.join(launching);
      const opened = yield* Fiber.join(opening);
      assert.equal(opened.threadId, started.threadId);
      const creations = [...fixture.commands.values()].filter(
        (command) => command.type === "thread.create",
      );
      assert.lengthOf(creations, 1);
      assert.deepInclude(creations[0], {
        modelSelection: launch.modelSelection,
        worktreePath: "/page-workspace",
        branch: "nodex-12-work",
      });
    }),
  ),
);

it.effect("a Thread repaired in the source checkout moves to its Page's before the first Run", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fixture = setup({
        pageWorkspaces: {
          claim: () => Effect.succeed({ workspace: pageWorkspace, lease: pageCheckout }),
          prepare: () => Effect.succeed(pageCheckout),
        },
      });
      const owner = yield* fixture.owner;
      const input = { ...launch, workPage: { pageId: "page:work" } };
      fixture.state.failThreadCreate = true;
      assert.equal((yield* owner.launch(input).pipe(Effect.result))._tag, "Failure");
      // Opening the chat repairs its missing Thread where the Project's work runs.
      const opened = yield* owner.read({ sessionId: launch.sessionId });
      assert.equal(
        fixture.snapshots.get(opened.threadId)!.projection.thread.worktreePath,
        "/workspace",
      );
      yield* owner.launch(input);
      yield* awaitCommand(fixture, "prepared-run.release");
      const types = [...fixture.commands.values()].map((command) => command.type);
      assert.isBelow(
        types.indexOf("thread.metadata.update"),
        types.indexOf("prepared-run.release"),
      );
      assert.lengthOf(
        types.filter((type) => type === "thread.create"),
        1,
      );
      const thread = fixture.snapshots.get(opened.threadId)!.projection.thread;
      assert.equal(thread.worktreePath, "/page-workspace");
      assert.equal(thread.branch, "nodex-12-work");
    }),
  ),
);

it.effect("a failed Page checkout says why and Retry prepares the same Workspace again", () =>
  Effect.scoped(
    Effect.gen(function* () {
      let attempts = 0;
      const fixture = setup({
        prepareWorkspace: () => Effect.die("A Page chat never gets a worktree of its own"),
        pageWorkspaces: {
          claim: () => Effect.succeed({ workspace: pageWorkspace, lease: null }),
          prepare: () =>
            Effect.suspend(() =>
              (attempts += 1) === 1
                ? Effect.fail(
                    new PageWorkspaceError({
                      cause: new Error("Branch nodex-12-work is checked out elsewhere"),
                    }),
                  )
                : Effect.succeed(pageCheckout),
            ),
        },
      });
      const owner = yield* fixture.owner;
      const result = yield* owner.launch({ ...launch, workPage: { pageId: "page:work" } });
      const failed = (yield* awaitCommand(fixture, "prepared-run.fail")) as Extract<
        AgentCommand,
        { type: "prepared-run.fail" }
      >;
      // The reason sits in the tagged error's cause; the chat still shows it.
      assert.equal(failed.failure.message, "Branch nodex-12-work is checked out elsewhere");
      yield* owner.retryPreparation({
        sessionId: result.sessionId,
        requestId: "retry-page",
        runId: failed.runId,
        workLocally: false,
      });
      yield* awaitCommand(fixture, "prepared-run.release");
      assert.equal(attempts, 2);
      assert.equal(
        fixture.snapshots.get(result.threadId)!.projection.thread.worktreePath,
        "/page-workspace",
      );
    }),
  ),
);

it.effect("a Page checkout interrupted by a restart resumes from Core's record of the claim", () =>
  Effect.scoped(
    Effect.gen(function* () {
      let attempts = 0;
      const fixture = setup({
        pageWorkspaces: {
          claim: () => Effect.succeed({ workspace: pageWorkspace, lease: null }),
          prepare: () =>
            Effect.suspend(() =>
              (attempts += 1) === 1 ? Effect.never : Effect.succeed(pageCheckout),
            ),
        },
      });
      const owner = yield* fixture.owner;
      const result = yield* owner.launch({ ...launch, workPage: { pageId: "page:work" } });
      fixture.state.joinedPageWorkspace = true;
      // A fresh Main process has no live preparation for the waiting Run.
      const restarted = yield* fixture.owner;
      yield* restarted.reconcileLiveExecutions();
      yield* awaitCommand(fixture, "prepared-run.release");
      assert.isFalse(
        [...fixture.commands.values()].some((command) => command.type === "prepared-run.fail"),
      );
      assert.equal(
        fixture.snapshots.get(result.threadId)!.projection.thread.worktreePath,
        "/page-workspace",
      );
    }),
  ),
);

it.effect("enumerates every chat sharing a Page worktree", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const ids: string[] = [];
      const fixture = setup({ pageWorkspaceThreads: () => Effect.succeed(ids) });
      const owner = yield* fixture.owner;
      const first = yield* owner.launch(launch);
      const second = yield* owner.launch({
        ...launch,
        launchId: "second",
        sessionId: "second",
        message: { messageId: "second", text: "Follow up" },
      });
      ids.push(first.threadId, second.threadId);
      const consumers = yield* owner.worktreeChats.consumers([
        { hostId: "local", worktreeGitRoot: "/shared-worktree", ownerThreadId: first.threadId },
      ]);
      assert.deepEqual(
        consumers.map((consumer) => consumer.threadId).sort(),
        [first.threadId, second.threadId].sort(),
      );
    }),
  ),
);

it.effect("reconciles durable parent holds after Main restart and blocks Composer input", () =>
  Effect.gen(function* () {
    const f = setup();
    const owner = yield* f.owner;
    const created = yield* owner.launch(launch);
    const parent: import("../../shared/work-application").ExecutionHold = {
      scope: { kind: "project", project_id: "project" },
      actor: "person",
      revision: 2,
      paused_at: "today",
    };
    const prewarmInput = { sessionId: created.sessionId, interactionMode: "plan" as const };
    yield* owner.prewarm(prewarmInput);
    f.state.executionHolds = [
      { ...parent, scope: { kind: "page", page_id: "page" }, revision: 1 },
      parent,
    ];
    yield* owner.prewarm(prewarmInput);
    assert.deepEqual(
      f.calls.filter((call) => call.method === "thread.prewarm").map((call) => call.input),
      [{ rootThreadId: created.threadId, threadId: created.threadId, interactionMode: "plan" }],
    );
    assert.deepEqual(yield* owner.reconcileExecutionHolds({ kind: "all" }), [created.sessionId]);
    const send = yield* owner
      .sendMessage({
        sessionId: created.sessionId,
        mode: "queue",
        message: { messageId: "held-person-message", text: "Follow up", agentConfigs: [] },
      })
      .pipe(Effect.result);
    assert.equal(send._tag, "Failure");
    if (send._tag === "Failure") assert.include(send.failure.message, "Resume work");
    f.state.executionHolds = [parent];
    f.state.pauseRequested = false;
    const restarted = yield* f.owner;
    assert.isEmpty(yield* restarted.reconcileExecutionHolds({ kind: "all" }));
    assert.equal(f.calls.filter((call) => call.method === "thread.resume").length, 0);
    const pauses = f.calls.filter((call) => call.method === "thread.pause");
    assert.isAtLeast(pauses.length, 2);
    assert.deepInclude(pauses.at(-1)!.input, { threadId: created.threadId, revision: "2" });
    f.state.executionHolds = [];
    yield* restarted.reconcileExecutionHolds({
      kind: "sessions",
      session_ids: [created.sessionId],
    });
    assert.equal(f.calls.filter((call) => call.method === "thread.resume").length, 1);
  }),
);

it.effect("a withdrawn Automation cannot dispatch after a blocked Workspace admission", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const fixture = setup({
        pageWorkspaces: {
          claim: () =>
            Deferred.succeed(entered, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
              Effect.as({ workspace: pageWorkspace, lease: pageCheckout }),
            ),
          prepare: () => Effect.die("An existing checkout needs no preparation"),
        },
      });
      const owner = yield* fixture.owner;
      const fiber = yield* owner
        .launch({
          ...launch,
          workPage: { pageId: "page:automation" },
          automationExecution: {
            automationId: "automation:definition",
            runId: "automation:run",
            leaseId: "automation:lease",
            dispatchId: "automation:dispatch",
          },
        })
        .pipe(Effect.exit, Effect.forkChild);
      yield* Deferred.await(entered);
      fixture.state.automationExecutionValid = false;
      yield* Deferred.succeed(release, undefined);
      assert.isTrue(Exit.isFailure(yield* Fiber.join(fiber)));
      assert.equal(
        [...fixture.commands.values()].filter((command) => command.type === "message.dispatch")
          .length,
        0,
      );
    }),
  ),
);

it.effect("an event Automation grant is rechecked after Workspace admission", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const fixture = setup({
        pageWorkspaces: {
          claim: () =>
            Deferred.succeed(entered, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
              Effect.as({ workspace: pageWorkspace, lease: pageCheckout }),
            ),
          prepare: () => Effect.die("An existing checkout needs no preparation"),
        },
      });
      fixture.state.workLaunchPage = "page:automation";
      fixture.state.automationAssessmentDecisionId = "decision:event";
      const owner = yield* fixture.owner;
      const fiber = yield* owner
        .launch({
          ...launch,
          workPage: { pageId: "page:automation" },
          messageOrigin: "host",
        })
        .pipe(Effect.exit, Effect.forkChild);
      yield* Deferred.await(entered);
      fixture.state.automationAssessmentValid = false;
      yield* Deferred.succeed(release, undefined);
      assert.isTrue(Exit.isFailure(yield* Fiber.join(fiber)));
      assert.equal(
        [...fixture.commands.values()].filter((command) => command.type === "message.dispatch")
          .length,
        0,
      );
    }),
  ),
);

it.effect("a withdrawn heartbeat claim cannot queue its native message", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fixture = setup();
      const owner = yield* fixture.owner;
      yield* owner.launch(launch);
      const before = fixture.commands.size;
      fixture.state.automationExecutionValid = false;
      const result = yield* owner
        .queueMessage({
          sessionId: launch.sessionId,
          message: { messageId: "automation:heartbeat", text: "Continue this Automation" },
          automationExecution: {
            automationId: "automation:definition",
            runId: "automation:run",
            leaseId: "automation:lease",
            dispatchId: "automation:dispatch",
          },
        })
        .pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(result));
      assert.equal(fixture.commands.size, before);
    }),
  ),
);

it.effect(
  "rewrites persist replacement images before rollback and leave history intact on preparation failure",
  () =>
    Effect.gen(function* () {
      const f = setup({
        subscribeExecutionChanges: Effect.succeed(Stream.succeed(undefined)),
      });
      const owner = yield* f.owner;
      const opened = yield* owner.launch({
        ...launch,
        modelSelection: { instanceId: "codex", model: "model-a" },
      });
      const current = f.snapshots.get(opened.threadId)!;
      f.snapshots.set(opened.threadId, {
        ...current,
        projection: {
          ...current.projection,
          runs: [
            {
              id: "run:edit",
              threadId: opened.threadId,
              userMessageId: "original-message",
              ordinal: 1,
              status: "completed",
            } as never,
          ],
        },
      });
      const original = f.snapshots.get(opened.threadId);
      const input = {
        sessionId: opened.sessionId,
        runId: "run:edit",
        requestId: "rewrite",
        message: { messageId: "replacement", text: "" },
        resources: [
          {
            name: "replacement.png",
            mimeType: "image/png",
            sizeBytes: 5,
            source: "data:image/png;base64,aW1hZ2U=",
          },
        ],
      };
      const failed = yield* owner
        .rewriteMessage({
          ...input,
          resources: [{ ...input.resources[0]!, source: "/missing/image.png" }],
        })
        .pipe(Effect.result);
      assert.strictEqual(failed._tag, "Failure");
      assert.isFalse(f.calls.some((call) => call.method === "thread.rollback"));
      assert.strictEqual(f.snapshots.get(opened.threadId), original);
      f.state.rejectAttachmentImport = true;
      assert.strictEqual((yield* owner.rewriteMessage(input).pipe(Effect.result))._tag, "Failure");
      assert.isFalse(f.calls.some((call) => call.method === "thread.rollback"));
      assert.strictEqual(f.snapshots.get(opened.threadId), original);
      f.state.rejectAttachmentImport = false;
      const before = f.calls.length;
      yield* owner.rewriteMessage(input);
      const calls = f.calls.slice(before);
      const persisted = calls.findIndex((call) => call.method === "attachments.import");
      const rollback = calls.findIndex((call) => call.method === "thread.rollback");
      const dispatch = calls.findIndex((call) => call.method === "command.dispatch");
      assert.isAtLeast(persisted, 0);
      assert.isAbove(rollback, persisted);
      assert.isAbove(dispatch, rollback);
      const replacement = [...f.commands.values()].find(
        (command) => command.type === "message.dispatch" && command.messageId === "replacement",
      );
      assert.deepEqual(
        replacement?.type === "message.dispatch" && replacement.attachments.map(({ name }) => name),
        ["replacement.png"],
      );
    }),
);

it.effect("heartbeat provenance is independent of queued message authorship", () =>
  Effect.gen(function* () {
    const f = setup();
    const owner = yield* f.owner;
    yield* owner.launch(launch);
    yield* owner.queueMessage({
      sessionId: launch.sessionId,
      message: { messageId: "heartbeat", text: "Continue" },
      automationExecution: {
        automationId: "automation:definition",
        runId: "automation:run",
        leaseId: "automation:lease",
        dispatchId: "automation:dispatch",
      },
    });
    yield* owner.queueMessage({
      sessionId: launch.sessionId,
      message: { messageId: "person-followup", text: "Also review the tests" },
    });
    const admissions = [...f.commands.values()].filter(
      (command) => command.type === "message.dispatch",
    );
    assert.equal(
      admissions.find((command) => command.messageId === "heartbeat")?.createdBy,
      "user",
    );
    assert.equal(
      admissions.find((command) => command.messageId === "person-followup")?.createdBy,
      "user",
    );
    assert.equal(
      admissions.find((command) => command.messageId === "heartbeat")?.scheduledTaskId,
      "automation:definition",
    );
    assert.equal(
      admissions.find((command) => command.messageId === "person-followup")?.scheduledTaskId,
      undefined,
    );
  }),
);

it.effect(
  "Automation message admission retains scheduled provenance without changing authorship",
  () =>
    Effect.gen(function* () {
      const f = setup();
      const owner = yield* f.owner;
      yield* owner.launch(launch);
      yield* owner.message({
        sessionId: launch.sessionId,
        automationExecution: {
          automationId: "automation:definition",
          runId: "automation:run",
          leaseId: "automation:lease",
          dispatchId: "automation:dispatch",
        },
        message: { messageId: "automation:message", text: "Continue the saved work" },
      });
      const command = [...f.commands.values()].find(
        (command) =>
          command.type === "message.dispatch" && command.messageId === "automation:message",
      );
      assert.equal(
        command?.type === "message.dispatch" && command.scheduledTaskId,
        "automation:definition",
      );
      assert.equal(command?.type === "message.dispatch" && command.createdBy, "user");
    }),
);

it.effect("asks to sign in to an Antigravity profile that offers no models yet", () =>
  Effect.gen(function* () {
    const instanceConfigId = "signed-out";
    const instanceId = instanceConfigId;
    const home = "/native/.gemini";
    const fixture = setup({}, [
      {
        instanceId,
        driver: "antigravity",
        displayName: "Antigravity",
        enabled: true,
        // A profile Nodex has never checked reads as unknown until its first sign-in.
        auth: { status: "unknown" },
        models: [],
      },
    ] as unknown as AgentRuntimeOperations["providers.read"]["output"]);
    fixture.state.nativeImportSourceHome = home;
    const owner = yield* fixture.owner;
    const outcome = yield* submitFixtureNativeImport(
      owner,
      {
        ...codexImport,
        backendKind: "antigravity",
        instanceConfigId,
        expectedHome: home,
        nativeSessionId: "13947d2e-5d5d-4ea8-8507-5d092b7c7e08",
      },
      Effect.succeed({ title: "Chat", model: null, cwd: "/verified/source", updatedAt: 1 }),
    );
    assert.deepEqual(outcome, {
      kind: "not_admitted",
      message: "Sign in to Antigravity in Settings > Agents, then try again.",
    });
    assert.equal(fixture.imports.size, 0);
  }),
);

it.effect.each([true, false])(
  "imports Antigravity history using the destination profile's current default (choice on: %s)",
  (defaultOn) =>
    Effect.gen(function* () {
      const instanceConfigId = "my-antigravity";
      const instanceId = instanceConfigId;
      const provider = { instanceId, driver: "antigravity" };
      const home = "/native/.gemini";
      const fixture = setup({}, [
        {
          ...provider,
          enabled: true,
          models: [
            { slug: "alternate" },
            { slug: "default-model", isDefault: true },
            { slug: "chosen-model" },
          ],
        },
      ] as unknown as AgentRuntimeOperations["providers.read"]["output"]);
      const chosen = setDefaultModel(DEFAULT_MODEL_POLICY, provider, "chosen-model");
      const modelPolicy = setModelOn(chosen, provider, "chosen-model", defaultOn);
      const settings = makeTestApplicationSettings();
      fixture.state.nativeImportSourceHome = home;
      const owner = yield* fixture.owner.pipe(
        Effect.provideService(ApplicationSettings, {
          ...settings,
          snapshot: () =>
            settings.snapshot().pipe(
              Effect.map((snapshot) => ({
                ...snapshot,
                modelPolicy,
                agentRuntime: DEFAULT_AGENT_RUNTIME_SETTINGS,
              })),
            ),
        }),
      );
      const input = {
        ...codexImport,
        backendKind: "antigravity" as const,
        instanceConfigId,
        expectedHome: home,
        nativeSessionId: "13947d2e-5d5d-4ea8-8507-5d092b7c7e08",
      };
      const prepared = Effect.succeed({
        title: "Original Antigravity chat",
        model: "ignored",
        cwd: "/verified/source",
        updatedAt: 123_456,
      });
      const rejected = yield* submitFixtureNativeImport(
        owner,
        { ...input, expectedHome: "/previous/home" },
        prepared,
      );
      assert.equal(rejected.kind, "not_admitted");
      assert.equal(fixture.imports.size, 0);
      const admitted = yield* submitFixtureNativeImport(owner, input, prepared);
      assert.equal(admitted.kind, "imported");
      const copied = [...fixture.imports.values()][0];
      assert.equal(copied?.sourceNativeThreadId, input.nativeSessionId);
      assert.equal(copied?.sourceHome, home);
      assert.equal(copied?.backendKind === "antigravity" && copied.sourceCwd, "/verified/source");
      assert.equal(copied?.backendKind === "antigravity" && copied.sourceUpdatedAt, 123_456);
      assert.equal(copied?.cwd, input.cwd);
      assert.deepEqual(copied?.modelSelection, {
        instanceId,
        model: defaultOn ? "chosen-model" : "default-model",
      });

      const message =
        "Antigravity didn't return this conversation's history, so it can't be copied.";
      const replayFailure = new AgentRuntimeProcessError({
        reason: "rejected",
        engineTag: "AntigravityHistoryError",
        message,
      });
      fixture.state.antigravityVerifyRejection = replayFailure;
      const legacy = { ...input, requestId: "12947d2e-5d5d-4ea8-8507-5d092b7c7e08" };
      const query = { home, sessionId: legacy.nativeSessionId, sourceCwd: "/verified/source" };
      assert.deepEqual(
        yield* submitFixtureNativeImport(
          owner,
          legacy,
          owner
            .verifyAntigravityHistory({ ...query, instanceConfigId })
            .pipe(Effect.andThen(prepared)),
        ),
        { kind: "not_admitted", message },
      );
      assert.deepEqual(
        fixture.calls.find(({ method }) => method === "antigravity.history.verify")?.input,
        {
          instanceId,
          ...query,
        },
      );
      assert.isFalse(fixture.bindings.has(legacy.requestId));

      fixture.state.nativeImportRejection = replayFailure;
      const rejectedReplay = yield* submitFixtureNativeImport(
        owner,
        {
          ...input,
          requestId: "019d0000-0000-7000-8000-000000000003",
        },
        prepared,
      ).pipe(Effect.flip);
      assert.equal((rejectedReplay as Error).message, message);
      assert.equal(fixture.imports.size, 1);
    }),
);

it.effect("reads chat replies as row text through one Core read and one execution read", () =>
  Effect.gen(function* () {
    const coreReads: ProjectWorkspaceRead[] = [];
    const runtimeCalls: Array<{ method: AgentRuntimeMethod; input: unknown }> = [];
    const task = (id: string, execution: { runtime_id: string; thread_id: string } | null) => ({
      task: { session: { id, execution_ref: execution } },
    });
    const workspace = {
      read: (input: ProjectWorkspaceRead) =>
        Effect.sync(() => {
          coreReads.push(input);
          return {
            value: {
              kind: "session_window",
              sessions: {
                // Core names only the chats this reader may see; session:hidden is not one.
                items: [
                  task("session:answered", { runtime_id: "engine", thread_id: "thread:answered" }),
                  task("session:quiet", { runtime_id: "engine", thread_id: "thread:quiet" }),
                  task("session:elsewhere", { runtime_id: "other", thread_id: "thread:other" }),
                  task("session:native", null),
                ],
                next_cursor: null,
              },
            },
          };
        }),
      apply: () => Effect.die("unused apply"),
    } as unknown as CoreModules["Service"]["workspace"];
    const f = setup(
      {
        connect: Effect.sync(() => ({
          ...f.connection(),
          request: <M extends AgentRuntimeMethod>(method: M, input: unknown) =>
            Effect.sync(() => {
              runtimeCalls.push({ method, input });
              return [
                {
                  threadId: "thread:answered",
                  runId: "run:1",
                  text: "## Done\n\n**Fixed** it",
                  completedAt: null,
                },
              ] as AgentRuntimeOperations[M]["output"];
            }),
        })),
      },
      [],
      undefined,
      workspace,
    );
    const owner = yield* f.owner;
    const sessionIds = [
      "session:answered",
      "session:quiet",
      "session:elsewhere",
      "session:native",
      "session:hidden",
    ];

    assert.deepEqual(yield* owner.replyPreviews({ sessionIds }), [
      { sessionId: "session:answered", text: "Done Fixed it" },
    ]);
    assert.deepEqual(
      coreReads.map((read) => (read.kind === "session_window" ? read.session_ids : read.kind)),
      [sessionIds],
    );
    // Only the chats this execution owner runs are asked about, in one request.
    assert.deepEqual(runtimeCalls, [
      {
        method: "threads.latest-replies",
        input: { threadIds: ["thread:answered", "thread:quiet"] },
      },
    ]);
    const tooMany = Array.from({ length: 101 }, (_, index) => `session:${index}`);
    assert.equal(
      (yield* owner.replyPreviews({ sessionIds: tooMany }).pipe(Effect.flip))._tag,
      "AgentRuntimeApplicationError",
    );
  }),
);
