import { AutomationRunNowError } from "../../platform/electron/electron-ipc-error";
import { AutomationExecutionError } from "../../../host/automation-application/AutomationExecutionError";
import * as Stream from "effect/Stream";
import { ApplicationSettings } from "../../settings/ApplicationSettings";
import { AgentRuntimeProviderConfiguration } from "../../agent-runtime/AgentRuntimeProviderConfiguration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type { IpcMainInvokeEvent } from "electron";
import type {
  AutomationRunsUpdatedEvent,
  AutomationCreateInput,
  AutomationUpdateInput,
  PageOccurrenceActionInput,
  PageOccurrenceCompleteInput,
  PageOccurrenceUpdateInput,
} from "../../../shared/types";
import { MainConfig } from "../../app/MainConfig";
import { AutomationApplication } from "../../../host/automation-application/AutomationApplication";
import { AutomationExecution } from "../../../host/automation-application/AutomationExecution";
import { AgentRuntimeApplication } from "../../agent-runtime/AgentRuntimeApplication";
import {
  AutomationHeartbeatTriggerInputSchema,
  AutomationTriggerInputSchema,
} from "../../../shared/schemas/automation";
import { RendererClientRuntime } from "../../host-runtime/RendererClientRuntime";
import { ClockAutomationRuntime } from "../../host-runtime/ClockAutomationRuntime";
import { safeBroadcastToPersonalWindows } from "../../ipc-safe-send";
import { createOperationId } from "../../core-runtime/operation-identity";
import { ElectronIpc, mapElectronIpcHandlers } from "../../platform/electron/ElectronIpc";
import { requireTrustedAppRendererSender } from "../../platform/electron/TrustedRendererSender";
import { WindowRuntime } from "../../window-runtime/WindowRuntime";

export class AutomationIpcError extends Schema.TaggedError<AutomationIpcError>()(
  "AutomationIpcError",
  { operation: Schema.String, cause: Schema.Defect() },
) {}

const validateTaskOptions = (input: AutomationCreateInput) =>
  Effect.try({
    try: () => {
      const triggerSchema =
        input.kind === "heartbeat"
          ? AutomationHeartbeatTriggerInputSchema
          : AutomationTriggerInputSchema;
      if (!triggerSchema.safeParse(input.trigger).success)
        throw new Error("Choose a valid trigger for this Automation.");
      if (input.mode !== undefined && !["dry_run", "ask_first", "run"].includes(input.mode))
        throw new Error("Choose Dry run, Ask first, or Run.");
      if (
        input.runbookPageId !== undefined &&
        input.runbookPageId !== null &&
        (typeof input.runbookPageId !== "string" ||
          !input.runbookPageId.trim() ||
          input.runbookPageId !== input.runbookPageId.trim() ||
          input.runbookPageId.length > 512)
      )
        throw new Error("Choose an available runbook Page.");
    },
    catch: (cause) => new AutomationIpcError({ operation: "validate-task-options", cause }),
  });

/** A reviewed proposal keeps its observed revision through preparation and the Core commit. */
export const updateAutomationFromRenderer = Effect.fn("AutomationIpc.updateDefinition")(function* (
  input: AutomationUpdateInput,
) {
  const automation = yield* AutomationApplication;
  const execution = yield* AutomationExecution;
  yield* validateTaskOptions(input);
  const { expectedRevision, ...definition } = input;
  if (
    expectedRevision !== undefined &&
    (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1)
  ) {
    return yield* new AutomationIpcError({
      operation: "automations:update",
      cause: new Error("Automation revision is invalid."),
    });
  }
  const current = yield* automation.automations.get(input.id);
  if (expectedRevision !== undefined && current?.automationRevision !== expectedRevision) {
    return yield* new AutomationIpcError({
      operation: "automations:update",
      cause: new Error(
        "This Automation changed after the proposal was created. Review a new proposal before saving.",
      ),
    });
  }
  const prepared = yield* execution.prepareDefinition(definition, current);
  return yield* automation.automations.update(
    prepared,
    expectedRevision === undefined
      ? undefined
      : {
          operationId: createOperationId("automation.reviewed-update"),
          expectedRevision,
        },
  );
});

const requireOccurrence = (input: PageOccurrenceActionInput): void => {
  if (
    typeof input?.operationId !== "string" ||
    input.operationId.length === 0 ||
    input.operationId.length > 512 ||
    input.operationId !== input.operationId.trim()
  ) {
    throw new Error("Missing or invalid occurrence operationId");
  }
  if (typeof input.pageId !== "string" || input.pageId.length === 0) {
    throw new Error("Missing or invalid occurrence pageId");
  }
  if (
    !(input.occurrenceStart instanceof Date) ||
    !Number.isFinite(input.occurrenceStart.getTime())
  ) {
    throw new Error("Missing or invalid occurrenceStart");
  }
  if (
    input.source !== "calendar" &&
    input.source !== "page-detail" &&
    input.source !== "notification" &&
    input.source !== "api"
  ) {
    throw new Error("Missing or invalid occurrence source");
  }
};

const requireCompleteOccurrence = (input: PageOccurrenceCompleteInput): void => {
  requireOccurrence(input);
  if (
    typeof input.createdPageId !== "string" ||
    input.createdPageId.length === 0 ||
    input.createdPageId !== input.createdPageId.trim()
  ) {
    throw new Error("Missing or invalid occurrence createdPageId");
  }
};

const requireUpdateOccurrence = (input: PageOccurrenceUpdateInput): void => {
  requireOccurrence(input);
  if (input.scope !== "this" && input.scope !== "this-and-future" && input.scope !== "all") {
    throw new Error("Missing or invalid occurrence scope");
  }
  if (input.scope === "all" && "createdPageId" in input) {
    throw new Error("Occurrence scope all must not include createdPageId");
  }
  if (
    input.scope !== "all" &&
    (typeof input.createdPageId !== "string" ||
      input.createdPageId.length === 0 ||
      input.createdPageId !== input.createdPageId.trim())
  ) {
    throw new Error("Missing or invalid occurrence createdPageId");
  }
  if (typeof input.updates !== "object" || input.updates === null || Array.isArray(input.updates)) {
    throw new Error("Missing or invalid occurrence updates");
  }
};

export const live: Layer.Layer<
  never,
  never,
  | AutomationApplication
  | AutomationExecution
  | AgentRuntimeApplication
  | ApplicationSettings
  | AgentRuntimeProviderConfiguration
  | ElectronIpc
  | MainConfig
  | RendererClientRuntime
  | ClockAutomationRuntime
  | WindowRuntime
> = Layer.effectDiscard(
  Effect.gen(function* () {
    const automation = yield* AutomationApplication;
    const execution = yield* AutomationExecution;
    const sessions = yield* AgentRuntimeApplication;
    const config = yield* MainConfig;
    const ipc = yield* ElectronIpc;
    const clockAutomations = yield* ClockAutomationRuntime;
    const windows = yield* WindowRuntime;
    const rendererClients = yield* RendererClientRuntime;
    const authorize = (event: IpcMainInvokeEvent) =>
      Effect.try({
        try: () => {
          requireTrustedAppRendererSender(event, "Automation", config.rendererUrl);
          if (!windows.has(event.sender.id)) {
            throw new Error("Automation access requires an active Nodex window");
          }
          return rendererClients.ensureClient(event.sender).clientId;
        },
        catch: (cause) => new AutomationIpcError({ operation: "authorize-renderer", cause }),
      });
    const run = <A, E>(operation: string, task: Effect.Effect<A, E>) =>
      task.pipe(
        Effect.mapError((cause) =>
          operation === "automations:run-now" && cause instanceof AutomationExecutionError
            ? new AutomationRunNowError(cause.message, cause.failure)
            : new AutomationIpcError({ operation, cause }),
        ),
      );
    const { handleControl, handlePlainCommand, handleQuery } = mapElectronIpcHandlers(
      ipc,
      (channel, handler) =>
        (event, ...args) =>
          authorize(event).pipe(Effect.andThen(run(channel, handler(event, ...args)))),
    );

    yield* handleQuery("calendar:occurrences", (_, projectId, start, end, query, after) =>
      automation.occurrences
        .list({ projectId, windowStart: start, windowEnd: end, searchQuery: query, after })
        .pipe(
          Effect.map((window) => ({
            occurrences: [...window.items],
            nextCursor: window.nextCursor,
          })),
        ),
    );
    yield* handlePlainCommand("page:occurrence:complete", (_, projectId, input) => {
      requireCompleteOccurrence(input);
      return automation.occurrences.complete(projectId ?? undefined, input);
    });
    yield* handlePlainCommand("page:occurrence:skip", (_, projectId, input) => {
      requireOccurrence(input);
      return automation.occurrences.skip(projectId ?? undefined, input);
    });
    yield* handlePlainCommand("page:occurrence:update", (_, projectId, input) => {
      requireUpdateOccurrence(input);
      return automation.occurrences.update(projectId, input);
    });

    const broadcastDefinitionChanged = (
      automationId: string,
      targetSessionId: string | null,
      reason: "upsert" | "delete",
    ) =>
      Effect.sync(() => {
        safeBroadcastToPersonalWindows(windows.all(), "automations:changed", [
          { automationId, sessionId: targetSessionId, reason },
        ]);
      });
    const broadcastRunsUpdated = (event: AutomationRunsUpdatedEvent) =>
      Effect.sync(() => {
        safeBroadcastToPersonalWindows(windows.all(), "automations:runs:updated", [event]);
      });
    const broadcastRunChanged = (event: AutomationRunsUpdatedEvent, refreshDefinition = true) =>
      broadcastRunsUpdated(event).pipe(
        Effect.andThen(
          refreshDefinition && event.automationId
            ? broadcastDefinitionChanged(event.automationId, null, "upsert")
            : Effect.void,
        ),
      );

    const settings = yield* ApplicationSettings;
    const providers = yield* AgentRuntimeProviderConfiguration;
    yield* sessions.catalogChanges.pipe(
      Stream.merge(settings.modelPolicyChanges),
      Stream.merge(providers.catalogChanges ?? Stream.never),
      Stream.debounce("100 millis"),
      Stream.runForEach(() =>
        automation.automations.list().pipe(
          Effect.flatMap((items) =>
            Effect.forEach(
              items,
              (item) => broadcastDefinitionChanged(item.id, item.targetSessionId, "upsert"),
              { discard: true },
            ),
          ),
          Effect.ignore,
        ),
      ),
      Effect.forkScoped({ startImmediately: true }),
    );
    yield* handleQuery("automations:list", () =>
      automation.automations.list().pipe(
        Effect.flatMap(execution.withReadiness),
        Effect.map((items) => ({ items })),
      ),
    );
    yield* handleQuery("automations:history", (_, input) => automation.automations.history(input));
    yield* handleQuery("automations:attention", () => automation.automations.attention);
    yield* handlePlainCommand("automations:create", (_, input) =>
      validateTaskOptions(input).pipe(
        Effect.andThen(execution.prepareDefinition(input)),
        Effect.flatMap(automation.automations.create),
        Effect.tap((item) => broadcastDefinitionChanged(item.id, item.targetSessionId, "upsert")),
        Effect.map((item) => ({ item })),
      ),
    );
    yield* handlePlainCommand("automations:update", (_, input) =>
      updateAutomationFromRenderer(input).pipe(
        Effect.provideService(AutomationApplication, automation),
        Effect.provideService(AutomationExecution, execution),
        Effect.flatMap((item) =>
          item
            ? broadcastDefinitionChanged(item.id, item.targetSessionId, "upsert").pipe(
                Effect.as({ item }),
              )
            : Effect.fail(
                new AutomationIpcError({
                  operation: "automations:update",
                  cause: new Error("Automation update failed."),
                }),
              ),
        ),
      ),
    );
    yield* handlePlainCommand("automations:delete", (_, input) =>
      automation.automations.delete(input.id).pipe(
        Effect.tap((result) =>
          result.success
            ? Effect.all(
                [
                  result.deletedRunCount > 0
                    ? broadcastRunsUpdated({
                        automationId: result.item?.id ?? input.id,
                        runId: null,
                        reason: "delete",
                      })
                    : Effect.void,
                  broadcastDefinitionChanged(
                    result.item?.id ?? input.id,
                    result.item?.targetSessionId ?? null,
                    "delete",
                  ),
                ],
                { discard: true },
              )
            : Effect.void,
        ),
        Effect.map((result) => ({
          item: result.item,
          success: result.success,
          status: result.status,
        })),
      ),
    );
    yield* handlePlainCommand("automations:run-now", (event, input) =>
      execution.runNow(input, rendererClients.ensureClient(event.sender).clientId),
    );
    yield* handleControl("automations:heartbeat-enabled-changed", (_, input) =>
      clockAutomations
        .setHeartbeatAutomationsEnabled(input.enabled)
        .pipe(Effect.as({ success: true })),
    );
    yield* handleControl("automations:heartbeat-thread-state-changed", (event, input) =>
      clockAutomations
        .setHeartbeatThreadRendererState({
          ...input,
          rendererClientId: rendererClients.ensureClient(event.sender).clientId,
        })
        .pipe(Effect.as({ success: true })),
    );
    const setArchived = (dispatchId: string, archived: boolean) =>
      automation.automations
        .setArchived(dispatchId, archived)
        .pipe(Effect.map((success) => ({ success })));
    yield* handlePlainCommand("automations:occurrences:archive", (_, input) =>
      setArchived(input.dispatchId, true),
    );
    yield* handlePlainCommand("automations:occurrences:unarchive", (_, input) =>
      setArchived(input.dispatchId, false),
    );
    yield* handlePlainCommand("automations:runs:set-read-state", (_, input) =>
      automation.runs.setReadState(input).pipe(
        Effect.tap((item) =>
          item
            ? broadcastRunChanged({
                automationId: item.automationId,
                runId: input.runId,
                reason: "read-state",
              })
            : Effect.void,
        ),
      ),
    );
  }),
);
