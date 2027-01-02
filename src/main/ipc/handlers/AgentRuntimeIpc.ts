import { WebContentsDestructionSubscriptions } from "../../platform/electron/WebContentsDestructionSubscriptions";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import type { IpcMainInvokeEvent } from "electron";
import type { z } from "zod";
import { agentRuntimeAttachmentPath } from "../../../shared/agent-runtime-attachments";
import type {
  AgentRuntimeResponseInput,
  AgentRuntimeSessionEvent,
} from "../../../shared/agent-runtime-api";
import * as Inputs from "../../../shared/schemas/agent-runtime-api";
import {
  AgentRuntimeApplication,
  AgentRuntimeApplicationError,
} from "../../agent-runtime/AgentRuntimeApplication";
import { getMainIntl } from "../../i18n/main-intl";
import { AgentMessageOutbox } from "../../agent-runtime/AgentMessageOutbox";
import { AgentRuntimeSessionActivity } from "../../agent-runtime/AgentRuntimeSessionActivity";
import { AgentRuntimeSupervisor } from "../../agent-runtime/AgentRuntimeSupervisor";
import { MainConfig } from "../../app/MainConfig";
import { ScopedCallbackRuntime } from "../../app/ScopedCallbackRuntime";
import {
  safeBroadcastToPersonalWindows,
  safeBroadcastToWindows,
  safeSendToWebContents,
} from "../../ipc-safe-send";
import { resolveLaunch, SystemPrompts } from "../../system-prompts/SystemPrompts";
import { ElectronIpc } from "../../platform/electron/ElectronIpc";
import {
  isTrustedAppRendererIpcSender,
  trustedAppRendererOrigin,
} from "../../app-renderer-ipc-authorization";
import * as ReaderGrants from "../../agent-runtime/AgentRuntimeReaderGrants";
import { WindowRuntime } from "../../window-runtime/WindowRuntime";
import {
  AgentRuntimeWorkId,
  AgentRuntimeWorkLedger,
  windowRuntimeWorkId,
} from "../../agent-runtime/AgentRuntimeWork";
import { approximateJsonPayloadBytes } from "../../dev-runtime-metrics";

export class AgentRuntimeIpcError extends Schema.TaggedError<AgentRuntimeIpcError>()(
  "AgentRuntimeIpcError",
  {
    operation: Schema.String,
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {}

function localizeAgentRuntimeFailure(cause: unknown): unknown {
  if (!(cause instanceof AgentRuntimeApplicationError) || !cause.displayMessageId) return cause;
  return new AgentRuntimeApplicationError({
    operation: cause.operation,
    ...(cause.admissionRejected ? { admissionRejected: true } : {}),
    message: getMainIntl().formatMessage({
      id: cause.displayMessageId,
      defaultMessage: cause.message,
    }),
  });
}

/** Renderer observation owns delivery only; the engine owns execution and replay. */
export const live = Layer.effectDiscard(
  Effect.gen(function* () {
    const rendererDestruction = yield* WebContentsDestructionSubscriptions;
    const application = yield* AgentRuntimeApplication;
    const supervisor = yield* AgentRuntimeSupervisor;
    const activity = yield* AgentRuntimeSessionActivity;
    const ipc = yield* ElectronIpc;
    const config = yield* MainConfig;
    const windows = yield* WindowRuntime;
    const callbacks = yield* ScopedCallbackRuntime;
    const ownerScope = yield* Effect.scope;
    const ledger = yield* AgentRuntimeWorkLedger;
    const readers = yield* ReaderGrants.make;
    const outbox = yield* AgentMessageOutbox;
    const prompts = yield* SystemPrompts;
    const watchers = new Map<
      string,
      { readonly sender: IpcMainInvokeEvent["sender"]; readonly scope: Scope.Closeable }
    >();
    const senderDisposals = new Map<number, { releaseDestruction: () => void }>();
    const keyOf = (senderId: number, subscriptionId: string) =>
      JSON.stringify([senderId, subscriptionId]);
    const release = Effect.fn("AgentRuntimeIpc.release")(function* (key: string) {
      const watcher = watchers.get(key);
      if (!watcher) return;
      watchers.delete(key);
      const senderId = watcher.sender.id;
      if (![...watchers.values()].some((entry) => entry.sender.id === senderId)) {
        const disposal = senderDisposals.get(senderId);
        disposal?.releaseDestruction();
        senderDisposals.delete(senderId);
      }
      yield* Scope.close(watcher.scope, Exit.void);
    });
    // Mini reads only the catalog, so its composer names the models a chat it starts can use.
    const authorize = (event: IpcMainInvokeEvent, allowMini = false) =>
      Effect.try({
        try: () => {
          if (
            !isTrustedAppRendererIpcSender({
              developmentOrigin: config.rendererUrl,
              hasOwnerWindow: allowMini
                ? windows.hasAppRenderer(event.sender.id)
                : windows.has(event.sender.id),
              senderType: event.sender.getType(),
              senderUrl: event.senderFrame?.url ?? "",
              isMainFrame: event.senderFrame === event.sender.mainFrame,
            })
          )
            throw new Error("Agent Runtime requires an active Nodex window");
        },
        catch: (cause) => new AgentRuntimeIpcError({ operation: "authorize", cause }),
      });
    const handle = <A, B>(
      event: IpcMainInvokeEvent,
      schema: z.ZodType<A>,
      value: unknown,
      operation: (input: A) => Effect.Effect<B, unknown>,
      allowMini = false,
    ) =>
      authorize(event, allowMini).pipe(
        Effect.andThen(
          Effect.try({
            try: () => schema.parse(value),
            catch: (cause) => new AgentRuntimeIpcError({ operation: "input", cause }),
          }),
        ),
        Effect.flatMap((input) => {
          const workId =
            ledger && typeof input === "object" && input !== null && "workId" in input
              ? input.workId
              : undefined;
          return typeof workId === "string"
            ? operation(input).pipe(
                Effect.provideService(
                  AgentRuntimeWorkId,
                  windowRuntimeWorkId(event.sender.id, workId),
                ),
              )
            : operation(input);
        }),
        Effect.mapError(localizeAgentRuntimeFailure),
      );
    yield* Effect.addFinalizer(() =>
      Effect.forEach([...watchers.keys()], release, { discard: true }),
    );
    // One Main projection serves every window; renderers re-read the snapshot after `reset`.
    yield* activity.activityChanges.pipe(
      Stream.runForEach((change) =>
        Effect.sync(() =>
          safeBroadcastToPersonalWindows(windows.all(), "agent-runtime:activity-changed", [change]),
        ),
      ),
      Effect.forkScoped,
    );
    yield* activity.connectionChanges.pipe(
      Stream.runForEach((state) =>
        Effect.sync(() =>
          safeBroadcastToPersonalWindows(windows.all(), "agent-runtime:connection-changed", [
            state,
          ]),
        ),
      ),
      Effect.forkScoped,
    );
    yield* outbox.settlements.pipe(
      Stream.runForEach((settlement) =>
        Effect.sync(() =>
          safeBroadcastToPersonalWindows(windows.all(), "agent-runtime:outgoing:settled", [
            settlement,
          ]),
        ),
      ),
      Effect.forkScoped,
    );
    yield* application.predictionChanges.pipe(
      Stream.runForEach((threadId) =>
        Effect.sync(() =>
          safeBroadcastToWindows(windows.all(), "composer-prediction-changed", [threadId]),
        ),
      ),
      Effect.forkScoped,
    );
    yield* application.catalogInvalidations.pipe(
      Stream.runForEach(() =>
        Effect.sync(() =>
          safeBroadcastToWindows(windows.all(), "agent-runtime:providers:changed", [undefined]),
        ),
      ),
      Effect.forkScoped,
    );
    yield* ipc.handleQuery("agent-runtime:models:running-credit", (event) =>
      authorize(event).pipe(Effect.andThen(application.runningCreditModels())),
    );
    yield* ipc.handleQuery("agent-runtime:activity:read", (event) =>
      authorize(event).pipe(Effect.andThen(activity.read)),
    );
    yield* ipc.handleControl("agent-runtime:restart", (event, value) =>
      handle(event, Inputs.AgentRuntimeRestartSchema, value, (input) =>
        supervisor.restart(input.generation),
      ),
    );
    yield* ipc.handleQuery("agent-runtime:connection:read", (event) =>
      authorize(event).pipe(Effect.andThen(activity.connection)),
    );
    // Space routing reaches this only from personal Space windows; a team Space's Host has none.
    yield* ipc.handleQuery("agent-runtime:reader:grant", (event) =>
      authorize(event).pipe(
        Effect.andThen(
          Effect.gen(function* () {
            const origin = trustedAppRendererOrigin(
              event.senderFrame?.url ?? "",
              config.rendererUrl,
            );
            // The outgoing document must not reacquire a grant while its replacement loads.
            if (origin === null || windows.resolveRendererGeneration(event.sender.id) === null)
              return yield* new AgentRuntimeIpcError({ operation: "reader-origin" });
            return yield* readers.grant(event.sender, origin);
          }),
        ),
      ),
    );
    yield* ipc.handleControl("agent-runtime:reader:waiting", (event, value) =>
      handle(event, Inputs.AgentRuntimeReaderWaitingSchema, value, ({ reads }) =>
        readers.waiting(event.sender, reads),
      ),
    );
    yield* ipc.handlePlainCommand("agent-runtime:session:launch", (event, value) =>
      handle(event, Inputs.AgentRuntimeLaunchRequestSchema, value, (request) =>
        resolveLaunch(prompts)(request).pipe(Effect.flatMap(outbox.launch)),
      ),
    );
    yield* ipc.handleQuery("agent-runtime:session:read", (event, value) =>
      handle(event, Inputs.AgentRuntimeTargetSchema, value, application.read),
    );
    yield* ipc.handleQuery("agent-runtime:session:control", (event, value) =>
      handle(event, Inputs.AgentRuntimeControlSchema, value, application.control),
    );
    yield* ipc.handleQuery("agent-runtime:session:inspect", (event, value) =>
      handle(event, Inputs.AgentRuntimeTargetSchema, value, application.inspect),
    );
    yield* ipc.handleQuery("agent-runtime:thread:now", (event, value) =>
      handle(event, Inputs.AgentRuntimeThreadIdentitySchema, value, (input) =>
        application.threadNow(input.threadId),
      ),
    );
    yield* ipc.handleQuery("agent-runtime:thread:identity", (event, value) =>
      handle(event, Inputs.AgentRuntimeThreadIdentitySchema, value, (input) =>
        application.identify(input.threadId),
      ),
    );
    yield* ipc.handleQuery("agent-runtime:session:overview", (event, value) =>
      handle(event, Inputs.AgentRuntimeOverviewSchema, value, application.overview),
    );
    yield* ipc.handleQuery("agent-runtime:session:usage", (event, value) =>
      handle(event, Inputs.AgentRuntimeUsageSchema, value, application.usage),
    );
    yield* ipc.handleQuery("agent-runtime:session:delegation", (event, value) =>
      handle(event, Inputs.AgentRuntimeTargetSchema, value, application.delegation),
    );
    yield* ipc.handleControl("agent-runtime:session:prewarm", (event, value) =>
      handle(event, Inputs.AgentRuntimePrewarmInputSchema, value, application.prewarm),
    );
    yield* ipc.handlePlainCommand("agent-runtime:session:message", (event, value) =>
      handle(event, Inputs.AgentRuntimeMessageInputSchema, value, outbox.message),
    );
    yield* ipc.handlePlainCommand("agent-runtime:session:queue-message", (event, value) =>
      handle(event, Inputs.AgentRuntimeMessageInputSchema, value, outbox.queueMessage),
    );
    yield* ipc.handleQuery("agent-runtime:outgoing:read", (event) =>
      authorize(event).pipe(Effect.andThen(outbox.read)),
    );
    yield* ipc.handlePlainCommand("agent-runtime:outgoing:withdraw", (event, value) =>
      handle(event, Inputs.AgentRuntimeWithdrawSchema, value, outbox.withdraw),
    );
    yield* ipc.handlePlainCommand("agent-runtime:outgoing:resend", (event, value) =>
      handle(event, Inputs.AgentRuntimeResendSchema, value, outbox.resend),
    );
    yield* ipc.handlePlainCommand("agent-runtime:outgoing:discard", (event, value) =>
      handle(event, Inputs.AgentRuntimeDiscardSchema, value, ({ messageId }) =>
        outbox.discard(messageId),
      ),
    );
    yield* ipc.handlePlainCommand("agent-runtime:session:queue", (event, value) =>
      handle(event, Inputs.AgentRuntimeQueueSchema, value, (input) =>
        application
          .queue(input)
          .pipe(
            Effect.tap(() =>
              input.action === "edit" ? outbox.releaseFiles(input.message) : Effect.void,
            ),
          ),
      ),
    );
    yield* ipc.handlePlainCommand("agent-runtime:session:create-side-chat", (event, value) =>
      handle(event, Inputs.AgentRuntimeSideChatCreateSchema, value, application.createSideChat),
    );
    yield* ipc.handlePlainCommand("agent-runtime:session:delete-side-chat", (event, value) =>
      handle(event, Inputs.AgentRuntimeSideChatDeleteSchema, value, application.deleteSideChat),
    );
    yield* ipc.handlePlainCommand("agent-runtime:session:promote-side-chat", (event, value) =>
      handle(event, Inputs.AgentRuntimeSideChatPromoteSchema, value, application.promoteSideChat),
    );
    yield* ipc.handlePlainCommand("agent-runtime:session:fork", (event, value) =>
      handle(event, Inputs.AgentRuntimeForkSchema, value, application.fork),
    );
    yield* ipc.handlePlainCommand("agent-runtime:session:merge-back", (event, value) =>
      handle(event, Inputs.AgentRuntimeMergeBackSchema, value, application.mergeBack),
    );
    yield* ipc.handlePlainCommand("agent-runtime:session:goal", (event, value) =>
      handle(event, Inputs.AgentRuntimeGoalSchema, value, application.goal),
    );
    yield* ipc.handlePlainCommand("agent-runtime:session:stop", (event, value) =>
      handle(event, Inputs.AgentRuntimeStopSchema, value, application.stop),
    );
    yield* ipc.handlePlainCommand("agent-runtime:session:continue-now", (event, value) =>
      handle(event, Inputs.AgentRuntimeContinueNowSchema, value, application.continueNow),
    );
    yield* ipc.handlePlainCommand("agent-runtime:session:respond", (event, value) =>
      handle(
        event,
        Inputs.AgentRuntimeResponseSchema as z.ZodType<AgentRuntimeResponseInput>,
        value,
        application.respond,
      ),
    );
    yield* ipc.handlePlainCommand("agent-runtime:session:set-modes", (event, value) =>
      handle(event, Inputs.AgentRuntimeModesSchema, value, application.setModes),
    );
    yield* ipc.handlePlainCommand("agent-runtime:session:set-subagent-delegation", (event, value) =>
      handle(
        event,
        Inputs.AgentRuntimeSubagentDelegationSchema,
        value,
        application.setSubagentDelegation,
      ),
    );
    yield* ipc.handlePlainCommand("agent-runtime:session:compact", (event, value) =>
      handle(event, Inputs.AgentRuntimeCompactSchema, value, application.compact),
    );
    yield* ipc.handlePlainCommand("agent-runtime:session:clear-context", (event, value) =>
      handle(event, Inputs.AgentRuntimeClearContextSchema, value, application.clearContext),
    );
    yield* ipc.handlePlainCommand("agent-runtime:session:rewrite-message", (event, value) =>
      handle(event, Inputs.AgentRuntimeRewriteMessageSchema, value, (input) =>
        application
          .rewriteMessage(input)
          .pipe(Effect.tap(() => outbox.releaseFiles(input.message))),
      ),
    );
    yield* ipc.handlePlainCommand("agent-runtime:session:retry-preparation", (event, value) =>
      handle(event, Inputs.AgentRuntimePreparationRetrySchema, value, application.retryPreparation),
    );
    yield* ipc.handlePlainCommand(
      "agent-runtime:session:retry-workspace-missing-run",
      (event, value) =>
        handle(
          event,
          Inputs.AgentRuntimeThreadIdentitySchema,
          value,
          application.retryWorkspaceMissingRun,
        ),
    );
    yield* ipc.handlePlainCommand("agent-runtime:session:stop-task", (event, value) =>
      handle(event, Inputs.AgentRuntimeTaskStopSchema, value, application.stopTask),
    );
    yield* ipc.handlePlainCommand("agent-runtime:session:stop-background", (event, value) =>
      handle(event, Inputs.AgentRuntimeBackgroundStopSchema, value, application.stopBackground),
    );
    yield* ipc.handleQuery("agent-runtime:session:background-output", (event, value) =>
      handle(event, Inputs.AgentRuntimeBackgroundOutputSchema, value, application.backgroundOutput),
    );
    yield* ipc.handlePlainCommand("agent-runtime:session:cancel-task", (event, value) =>
      handle(event, Inputs.AgentRuntimeTaskCancelSchema, value, application.cancelTask),
    );
    yield* ipc.handlePlainCommand("agent-runtime:session:move", (event, value) =>
      handle(event, Inputs.AgentRuntimeSessionMoveSchema, value, application.moveSession),
    );
    yield* ipc.handleQuery("agent-runtime:session:workflow-run", (event, value) =>
      handle(event, Inputs.AgentRuntimeWorkflowRunSchema, value, application.workflowRun),
    );
    yield* ipc.handleQuery("agent-runtime:session:native-child-work", (event, value) =>
      handle(event, Inputs.AgentRuntimeNativeChildWorkSchema, value, application.nativeChildWork),
    );
    yield* ipc.handleQuery("agent-runtime:session:history", (event, value) =>
      handle(event, Inputs.AgentRuntimeHistorySchema, value, application.history),
    );
    yield* ipc.handleQuery("agent-runtime:session:prompt-turns", (event, value) =>
      handle(event, Inputs.AgentRuntimePromptTurnsSchema, value, application.promptTurns),
    );
    yield* ipc.handleQuery("agent-runtime:session:prompt-index", (event, value) =>
      handle(event, Inputs.AgentRuntimeTargetSchema, value, application.promptIndex),
    );
    yield* ipc.handleQuery("agent-runtime:session:queue-read", (event, value) =>
      handle(event, Inputs.AgentRuntimeQueueReadSchema, value, application.readQueuePage),
    );
    yield* ipc.handleQuery("agent-runtime:session:queued-preview", (event, value) =>
      handle(event, Inputs.AgentRuntimeRunSchema, value, application.readQueuedPreview),
    );
    yield* ipc.handleQuery("agent-runtime:session:reply-previews", (event, value) =>
      handle(event, Inputs.AgentRuntimeReplyPreviewsSchema, value, application.replyPreviews),
    );
    yield* ipc.handleQuery("agent-runtime:session:run-message", (event, value) =>
      handle(event, Inputs.AgentRuntimeRunSchema, value, application.readRunMessage),
    );
    yield* ipc.handleQuery("agent-runtime:session:item", (event, value) =>
      handle(event, Inputs.AgentRuntimeItemSchema, value, application.item),
    );
    yield* ipc.handleQuery("agent-runtime:session:attachment", (event, value) =>
      handle(event, Inputs.AgentRuntimeAttachmentSchema, value, ({ variant, ...reference }) =>
        application.attachment(reference).pipe(
          Effect.map((resource) =>
            resource && "path" in resource
              ? {
                  path: agentRuntimeAttachmentPath(resource, variant),
                  attachment: resource.attachment,
                }
              : resource,
          ),
        ),
      ),
    );
    yield* ipc.handleQuery("agent-runtime:providers:read", (event, value) =>
      handle(event, Inputs.AgentRuntimeCatalogSchema, value ?? {}, application.catalog, true),
    );
    yield* ipc.handleQuery("agent-runtime:providers:composer-skills", (event, value) =>
      handle(event, Inputs.AgentRuntimeComposerSkillsSchema, value, (input) =>
        application.skillsForWorkspace({ ...input, composer: true }),
      ),
    );
    yield* ipc.handleQuery("agent-runtime:windows-sandbox:read", (event, value) =>
      handle(event, Inputs.AgentWindowsSandboxReadSchema, value, application.readWindowsSandbox),
    );
    yield* ipc.handleControl("agent-runtime:windows-sandbox:setup", (event, value) =>
      handle(event, Inputs.AgentWindowsSandboxSetupSchema, value, application.setupWindowsSandbox),
    );
    yield* ipc.handleControl("agent-runtime:windows-sandbox:cancel", (event, value) =>
      handle(
        event,
        Inputs.AgentWindowsSandboxCancelSchema,
        value,
        application.cancelWindowsSandbox,
      ),
    );
    yield* ipc.handlePlainCommand("agent-runtime:providers:update", (event, value) =>
      handle(event, Inputs.AgentRuntimeProviderUpdateSchema, value, application.updateProvider),
    );
    yield* ipc.handleQuery("agent-runtime:providers:known", (event) =>
      authorize(event).pipe(Effect.andThen(application.knownCatalog())),
    );
    yield* ipc.handleControl("agent-runtime:session:unobserve", (event, value) =>
      handle(event, Inputs.AgentRuntimeUnobserveSchema, value, (input) =>
        release(keyOf(event.sender.id, input.subscriptionId)).pipe(
          Effect.as({ unobserved: true as const }),
        ),
      ),
    );
    yield* ipc.handleControl("agent-runtime:session:observe", (event, value) =>
      handle(event, Inputs.AgentRuntimeObserveSchema, value, (input) =>
        Effect.gen(function* () {
          const target = yield* application.resolveTarget(input);
          const connection = yield* supervisor.get();
          if (connection.identity.runtimeId !== target.runtimeId)
            return yield* new AgentRuntimeIpcError({ operation: "runtime-identity" });
          const key = keyOf(event.sender.id, input.subscriptionId);
          if (watchers.has(key)) return { observed: true as const };
          if (
            watchers.size >= 256 ||
            [...watchers.values()].filter((entry) => entry.sender.id === event.sender.id).length >=
              64
          )
            return yield* new AgentRuntimeIpcError({ operation: "observation-capacity" });
          const scope = yield* Scope.fork(ownerScope);
          const watcher = { sender: event.sender, scope };
          watchers.set(key, watcher);
          if (!senderDisposals.has(event.sender.id)) {
            const dispose = () =>
              callbacks.fork(
                Effect.forEach(
                  [...watchers.entries()].filter(
                    ([, entry]) => entry.sender.id === event.sender.id,
                  ),
                  ([key]) => release(key),
                  { discard: true },
                ),
              );
            const disposal = { releaseDestruction: () => {} };
            senderDisposals.set(event.sender.id, disposal);
            disposal.releaseDestruction = rendererDestruction.subscribe(event.sender, dispose);
          }
          const work = ledger ? yield* AgentRuntimeWorkId : null;
          const send = (message: AgentRuntimeSessionEvent) =>
            Effect.sync(() => {
              if (watchers.get(key) !== watcher) return;
              const delivered = { ...message, subscriptionId: input.subscriptionId };
              if (
                !safeSendToWebContents(event.sender, "agent-runtime:session-event", [delivered])
              ) {
                callbacks.fork(release(key));
                return;
              }
              if (ledger && work !== null)
                ledger.record(
                  work,
                  `renderer.delivery:${message.type}`,
                  approximateJsonPayloadBytes(delivered) ?? 0,
                );
            });
          const reset = (
            reason: Extract<
              AgentRuntimeSessionEvent,
              { readonly type: "reset-required" }
            >["reason"],
          ) =>
            send({
              type: "reset-required",
              sessionId: target.sessionId,
              threadId: target.threadId,
              reason,
            });
          yield* Effect.gen(function* () {
            // Subscribe before requesting replay so events emitted before its acknowledgement survive.
            const notifications = yield* connection.subscribeNotifications;
            const admitted = yield* connection.request("events.observe", {
              threadId: target.threadId,
              afterSequence: input.afterSequence,
              eventTypes: input.eventTypes,
              subagentTree: input.subagentTree,
              ...(input.delivery === undefined ? {} : { delivery: input.delivery }),
            });
            yield* Effect.addFinalizer(() =>
              connection
                .request("events.unobserve", { subscriptionId: admitted.subscriptionId })
                .pipe(Effect.timeout("2 seconds"), Effect.ignoreCause),
            );
            let previousDelivery: number | undefined;
            const delivery = notifications.pipe(
              Stream.runForEach(({ delivery, notification }) =>
                Effect.gen(function* () {
                  if (previousDelivery !== undefined && delivery !== previousDelivery + 1)
                    yield* reset("delivery-gap");
                  previousDelivery = delivery;
                  if (
                    notification.type === "event" &&
                    notification.subscriptionId === admitted.subscriptionId
                  )
                    yield* send({
                      type: "event",
                      sessionId: target.sessionId,
                      threadId: target.threadId,
                      event: notification.event,
                    });
                  if (
                    notification.type === "event.resume" &&
                    notification.subscriptionId === admitted.subscriptionId
                  )
                    yield* send({
                      type: "resume",
                      sessionId: target.sessionId,
                      threadId: target.threadId,
                      resume: notification.resume,
                    });
                  if (
                    notification.type === "event.item-patch" &&
                    notification.subscriptionId === admitted.subscriptionId
                  )
                    yield* send({
                      type: "item-patch",
                      sessionId: target.sessionId,
                      threadId: target.threadId,
                      sequence: notification.sequence,
                      patch: notification.patch,
                    });
                  if (
                    notification.type === "event.error" &&
                    notification.subscriptionId === admitted.subscriptionId
                  )
                    yield* reset("stream-failed");
                }),
              ),
            );
            yield* Effect.raceFirst(
              delivery,
              connection.terminated.pipe(Effect.andThen(reset("runtime-restarted"))),
            ).pipe(
              Effect.catchCause(() => reset("stream-failed")),
              Effect.forkIn(scope, { startImmediately: true }),
            );
          }).pipe(
            Effect.provideService(Scope.Scope, scope),
            Effect.onError(() => release(key)),
          );
          return { observed: true as const };
        }),
      ),
    );
  }),
).pipe(Layer.provide(WebContentsDestructionSubscriptions.live));
