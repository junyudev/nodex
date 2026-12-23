import { agentReadinessGuidance } from "../agent-runtime/AgentReadinessGuidance";
import { agentDefinition, sameAgentDriver } from "../../shared/agents/registry";
import { readModelPolicyFailure } from "../../shared/model-policy";
import type { AutomationCreateInput } from "../../shared/types";
import {
  captureAppToolAuthority,
  readHostedAppToolSessionContext,
  type AppToolAuthorityCapture,
} from "./AppToolCaller";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import {
  automationSchema,
  type AutomationToolInput,
} from "../../shared/nodex-app-tools/automation-schema";
import {
  AutomationApplication,
  AutomationApplicationError,
} from "../../host/automation-application/AutomationApplication";
import { CodexTurnAuthority } from "../codex-application/CodexTurnAuthority";
import { toCoreAgentTurnProvenance } from "../core-client/core-agent-execution-authorization";
import { CoreModuleResponseError } from "../core-client/core-client";
import { CoreApplicationAgent } from "../core-runtime/CoreApplicationAgent";
import { CoreAuthority } from "../core-runtime/CoreAuthority";
import { CoreRuntimeError } from "../core-runtime/CoreRuntimeError";
import { make as makeAppToolOperation } from "./AppToolOperation";
import { ProjectWorkspace } from "../project-application/ProjectWorkspace";
import type { AppToolInvocation } from "./AppToolInvocationInbox";
import { parseAppToolArguments, toolFailure, toolSuccess } from "./app-tool-result";
import { AgentRuntimeApplication } from "../agent-runtime/AgentRuntimeApplication";
import { ApplicationSettings } from "../settings/ApplicationSettings";
import { resolveAppToolCallingSession } from "./AppToolCallingSession";
import {
  AgentBackendRegistryError,
  resolveAgentBackendBinding,
} from "../agent-backend/AgentBackendRegistry";

const AGENT_UNAVAILABLE = "automation_backend_unavailable";
const AGENT_UNAVAILABLE_MESSAGE =
  "The selected Agent is off, removed or not ready. Ask the user to check it in Settings, or choose another Agent.";
const TARGET_SESSION_AGENT_UNAVAILABLE_MESSAGE =
  "The target Session is unavailable or its Agent is off or removed. Ask the user to check that Agent in Settings, or target another Session.";

const definitionInput = (
  request: Extract<AutomationToolInput, { kind: "cron" | "heartbeat" }>,
): AutomationCreateInput => {
  if (request.operation === "update" || request.operation === "suggested_update") {
    const {
      operation: _mode,
      idempotencyKey: _idempotencyKey,
      id: _id,
      status: _status,
      expectedRevision: _revision,
      ...definition
    } = request;
    return definition;
  }
  const { operation: _mode, idempotencyKey: _idempotencyKey, ...definition } = request;
  return definition;
};

export const makeWithCapture = (capture: AppToolAuthorityCapture) =>
  Effect.gen(function* () {
    const admitOperation = yield* makeAppToolOperation;
    const application = yield* AutomationApplication;
    const workspace = yield* ProjectWorkspace;
    const identity = yield* CoreAuthority;
    const runtime = yield* Effect.serviceOption(AgentRuntimeApplication);
    const settings = yield* Effect.serviceOption(ApplicationSettings);
    const runtimeTarget = (sessionId: string, threadId?: string) =>
      Effect.gen(function* () {
        if (Option.isNone(runtime)) return null;
        const loaded = yield* runtime.value
          .inspect({ sessionId, ...(threadId ? { execution: { threadId } } : {}) })
          .pipe(
            Effect.mapError(
              (cause) => new AutomationApplicationError({ operation: "runtime-target", cause }),
            ),
          );
        return loaded.thread.providerDriver
          ? { driver: loaded.thread.providerDriver, instanceId: loaded.thread.providerInstanceId }
          : null;
      });

    const dispatch = Effect.fn("AutomationAppTools.dispatch")(function* (
      input: AppToolInvocation,
      request: AutomationToolInput,
      operationId: string,
    ) {
      if (request.operation === "list") {
        const { operation: _mode, targetSessionId, ...query } = request;
        // A chat's heartbeats are few and bounded by the active collection, so they need no page.
        const result = targetSessionId
          ? {
              items: (yield* application.automations.list()).filter(
                (item) => item.kind === "heartbeat" && item.targetSessionId === targetSessionId,
              ),
              nextCursor: null,
            }
          : yield* application.automations.listWindow(query);
        return input.caller.isActive() ? toolSuccess({ ...result }) : toolFailure("call_withdrawn");
      }
      if (request.operation === "view") {
        const item = yield* application.automations.get(request.id);
        return input.caller.isActive() ? toolSuccess({ item }) : toolFailure("call_withdrawn");
      }
      if (request.operation === "delete") {
        const result = yield* application.automations.delete(request.id, {
          operationId,
          expectedRevision: request.expectedRevision,
        });
        if (!input.caller.isActive())
          return toolFailure("call_withdrawn", undefined, { operationId, committed: true });
        return toolSuccess({ ...result, operationId });
      }
      const targetSessionId =
        request.kind === "heartbeat"
          ? (request.targetSessionId ??
            (yield* resolveAppToolCallingSession(input.caller, workspace))?.sessionId)
          : undefined;
      if (request.kind === "heartbeat" && !targetSessionId)
        return toolFailure("session_unavailable");
      if (!input.caller.isActive())
        return toolFailure("call_withdrawn", undefined, { operationId });
      const fields = definitionInput(request);
      const current =
        request.operation === "update" || request.operation === "suggested_update"
          ? yield* application.automations.get(request.id)
          : null;
      const hosted = readHostedAppToolSessionContext(input.caller);
      const runtimeBinding = hosted
        ? yield* runtimeTarget(
            targetSessionId ?? hosted.sessionId,
            request.kind === "cron" ? hosted.threadId : undefined,
          )
        : null;
      const target = hosted
        ? null
        : request.kind === "heartbeat" && targetSessionId
          ? (yield* workspace.getProjectSession(targetSessionId))?.thread
          : yield* workspace.getThread(input.caller.threadId);
      const backendBinding =
        fields.backendBinding ??
        current?.backendBinding ??
        runtimeBinding ??
        target?.backendBinding;
      if (!backendBinding)
        return toolFailure(
          AGENT_UNAVAILABLE,
          "No Agent is known for this task. Pass backendBinding from a task returned by view.",
        );
      if (request.kind === "heartbeat") {
        const sessionBinding = runtimeBinding ?? target?.backendBinding;
        if (!sessionBinding)
          return toolFailure(AGENT_UNAVAILABLE, TARGET_SESSION_AGENT_UNAVAILABLE_MESSAGE);
        // Update resolves an omitted backendBinding from the task, not from a new target Session.
        if (
          sessionBinding.instanceId !== backendBinding.instanceId ||
          !sameAgentDriver(sessionBinding.driver, backendBinding.driver)
        )
          return toolFailure(
            AGENT_UNAVAILABLE,
            request.operation === "update" || request.operation === "suggested_update"
              ? "A Heartbeat runs on its target Session's Agent, and update keeps the task's current backendBinding when it is omitted. Pass the backendBinding included here."
              : "A Heartbeat runs on its target Session's Agent. Omit backendBinding, or pass the one included here.",
            { backendBinding: sessionBinding },
          );
      }
      const requiresDiscovery =
        agentDefinition(backendBinding.driver).capabilities.automation?.modelSource === "discovery";
      if (requiresDiscovery) {
        const unavailableMessage =
          hosted && request.kind === "heartbeat"
            ? TARGET_SESSION_AGENT_UNAVAILABLE_MESSAGE
            : AGENT_UNAVAILABLE_MESSAGE;
        if (Option.isNone(settings) || Option.isNone(runtime))
          return toolFailure(AGENT_UNAVAILABLE, unavailableMessage);
        const configured = yield* settings.value
          .snapshot()
          .pipe(
            Effect.mapError(
              (cause) => new AutomationApplicationError({ operation: "validate-runtime", cause }),
            ),
          );
        if (
          resolveAgentBackendBinding(backendBinding, configured) instanceof
          AgentBackendRegistryError
        )
          return toolFailure(AGENT_UNAVAILABLE, unavailableMessage);
      }
      const definition =
        request.kind === "heartbeat"
          ? { ...fields, backendBinding, targetSessionId }
          : { ...fields, backendBinding };
      if (hosted || requiresDiscovery) {
        if (Option.isNone(runtime))
          return toolFailure(AGENT_UNAVAILABLE, AGENT_UNAVAILABLE_MESSAGE);
        const providers = yield* runtime.value
          .catalog()
          .pipe(
            Effect.mapError(
              (cause) => new AutomationApplicationError({ operation: "validate-runtime", cause }),
            ),
          );
        const provider = providers.find(
          (provider) =>
            provider.instanceId === backendBinding.instanceId &&
            sameAgentDriver(provider.driver, backendBinding.driver),
        );
        if (
          !provider?.enabled ||
          !provider.installed ||
          provider.status === "error" ||
          provider.availability === "unavailable"
        )
          return toolFailure(
            AGENT_UNAVAILABLE,
            agentReadinessGuidance(provider) ?? AGENT_UNAVAILABLE_MESSAGE,
          );
        const model = fields.model;
        if (model && !provider.models.some((candidate) => candidate.slug === model))
          return toolFailure(
            "automation_model_unavailable",
            "The selected Agent doesn't offer this model. Omit model to use the Agent's default.",
          );
      }
      const policyInstanceId = backendBinding.instanceId;
      const policyModel = fields.model;
      if (
        policyInstanceId &&
        Option.isSome(runtime) &&
        (policyModel || policyInstanceId.startsWith("nodex_"))
      ) {
        const origin = !policyModel ? "automatic" : "agent";
        const admitted = yield* Effect.result(
          runtime.value.assertModelPolicy(
            { instanceId: policyInstanceId, model: policyModel ?? "default" },
            origin,
            hosted ? { threadId: hosted.threadId, runId: hosted.runId } : undefined,
          ),
        );
        if (admitted._tag === "Failure") {
          const policy = readModelPolicyFailure(admitted.failure);
          return toolFailure(
            policy?.code ?? AGENT_UNAVAILABLE,
            policy?.message ?? AGENT_UNAVAILABLE_MESSAGE,
          );
        }
      }
      if (request.operation === "suggested_create" || request.operation === "suggested_update") {
        if (request.operation === "suggested_update") {
          const current = yield* application.automations.get(request.id);
          if (!current) return toolFailure("not_found");
          if (current.automationRevision !== request.expectedRevision)
            return toolFailure("conflict");
        }
        if (!input.caller.isActive()) return toolFailure("call_withdrawn");
        return toolSuccess({
          proposal: {
            ...definition,
            operation: request.operation,
            ...(request.operation === "suggested_update"
              ? {
                  id: request.id,
                  expectedRevision: request.expectedRevision,
                  status: request.status,
                }
              : {}),
          },
          committed: false,
        });
      }
      const item =
        request.operation === "create"
          ? yield* application.automations.create(definition, { operationId })
          : yield* application.automations.update(
              {
                // Core clears a standing Page its input leaves out; an Agent clears one with null.
                runbookPageId: current?.runbookPageId,
                maintainedPageId: current?.maintainedPageId,
                ...definition,
                id: request.id,
                status: request.status,
              },
              {
                operationId,
                expectedRevision: request.expectedRevision,
              },
            );
      if (!input.caller.isActive())
        return toolFailure("call_withdrawn", undefined, { operationId, committed: true });
      return toolSuccess({ item, operationId });
    });

    return Effect.fn("AutomationAppTools.execute")(function* (input: AppToolInvocation) {
      const parsed = parseAppToolArguments(automationSchema, input.arguments);
      if (!parsed.success) return parsed.result;
      if (!input.caller.isActive()) return toolFailure("call_withdrawn");
      const authority = yield* capture(input.caller);
      if (!authority) return toolFailure("authority_unavailable");
      const request = parsed.data;
      if (
        (request.operation === "create" || request.operation === "update") &&
        request.trigger.kind === "script"
      ) {
        const sessionId = authority.runtime?.sessionId;
        const inspected =
          sessionId && Option.isSome(runtime)
            ? yield* runtime.value
                .inspect({ sessionId })
                .pipe(Effect.catch(() => Effect.succeed(null)))
            : null;
        if (inspected?.thread.runtimeMode !== "full-access")
          return toolFailure(
            "full_access_required",
            "Scripts run unattended on the Host. Use Full access or propose the script for the Owner to apply.",
          );
      }

      if (!input.caller.isActive()) return toolFailure("call_withdrawn");
      const operation = yield* admitOperation(
        input,
        authority,
        identity.identity.profileId,
        request,
      );
      if (!operation.success) return operation.result;
      const { operationId } = operation;
      return yield* dispatch(input, request, operationId).pipe(
        Effect.provideService(
          CoreApplicationAgent,
          toCoreAgentTurnProvenance(identity.identity.profileId, authority),
        ),
        Effect.catch((error) => {
          const cause = error.cause instanceof CoreRuntimeError ? error.cause.cause : error.cause;
          return Effect.succeed(
            cause instanceof CoreModuleResponseError
              ? toolFailure(
                  cause.coreError.code,
                  cause.coreError.code === "unauthorized" &&
                    (request.operation === "create" || request.operation === "update")
                    ? `${cause.coreError.message} Return a ${request.operation === "create" ? "suggested_create" : "suggested_update"} change for the Automation Owner to review and apply.`
                    : cause.coreError.message,
                  { operationId },
                )
              : toolFailure("automation_command_failed", undefined, { operationId }),
          );
        }),
      );
    });
  });

export const make = Effect.gen(function* () {
  const turns = yield* CodexTurnAuthority;
  return yield* makeWithCapture((caller) => captureAppToolAuthority(caller, turns));
});
