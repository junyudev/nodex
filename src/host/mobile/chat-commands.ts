import { firstMessageChatTitle } from "../../shared/session-title";
import { CodexThreadReadState } from "../../main/codex-application/CodexThreadReadState";
import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import type { AgentTurnItem } from "@nodex/agent-runtime/contracts";
import {
  AgentRuntimeApplication,
  AgentRuntimeApplicationError,
} from "../../main/agent-runtime/AgentRuntimeApplication";
import { CoreRuntimeError } from "../../main/core-runtime/CoreRuntimeError";
import type { RpcError } from "@nodex/mobile-protocol";
import { createOperationId } from "../../main/core-runtime/operation-identity";
import { resolveInboxModel } from "../inbox-application/InboxRuntimeSelection";
import { makeSetSessionUnreadWithNative } from "../../main/project-application/SessionUnread";
import { ProjectSessionCommands } from "../../main/project-application/ProjectSessionCommands";
import { MemberMessageRefusal, MemberMessages } from "../MemberMessages";
import { hostLocalCommit } from "../host-local-commit";
import { mobileAgentChoice, mobileOperationId } from "./inbox";
import {
  ProjectWorkspace,
  type ProjectWorkspaceCommandResult,
} from "../../main/project-application/ProjectWorkspace";
import {
  applyAgentRuntimeOptionIntent,
  readAgentRuntimeServiceTier,
} from "../../shared/agent-runtime-provider";
import {
  agentRuntimeAgentSwitchRefusal,
  agentRuntimeSelectionRefusal,
} from "../../shared/agent-runtime-agent-switch";
import { mobileAgentModel, mobileModelEffort } from "./agent-model";
import { isUuidV7 } from "../../shared/uuid-v7";
import { approvalOptions, snapshotTurnItems } from "./transcript-projection";
import type { makeMobileCatalog } from "./catalog";
import { invalid, missing, rpcError, unavailable, type MobileHandlers } from "./rpc";

type PhoneAgent = NonNullable<Parameters<MobileHandlers["chat.send"]>[0]["agent"]>;

const refusal = (error: MemberMessageRefusal) =>
  error.reason === "missing" ? missing(error.message) : rpcError("rejected", error.message);
/** A phone sees a product sentence; the Runtime's own reason stays in the Host's log. */
const runtimeError = (error: { readonly admissionRejected?: boolean; readonly message: string }) =>
  error.admissionRejected
    ? Effect.succeed(rpcError("rejected", error.message))
    : Effect.logWarning(`Mobile chat command failed: ${error.message}`).pipe(
        Effect.as(unavailable("The Agent Runtime could not complete this request.")),
      );
const memberCommandError = (
  error: MemberMessageRefusal | AgentRuntimeApplicationError | CoreRuntimeError | RpcError,
) => {
  if (error instanceof MemberMessageRefusal) return Effect.fail(refusal(error));
  if (error instanceof AgentRuntimeApplicationError || error instanceof CoreRuntimeError)
    return Effect.flatMap(runtimeError(error), Effect.fail);
  return Effect.fail(error);
};

const updateChat = <E>(task: Effect.Effect<ProjectWorkspaceCommandResult<unknown>, E>) =>
  hostLocalCommit(task).pipe(
    Effect.mapError(() => unavailable("The chat could not be updated.")),
    Effect.flatMap((result) =>
      result.ok ? Effect.succeed({}) : Effect.fail(rpcError("rejected", result.error.message)),
    ),
  );

export const makeMobileChatCommands = Effect.fn("MobileChatCommands.make")(function* (
  catalog: Pick<Effect.Success<typeof makeMobileCatalog>, "agentChoice">,
) {
  const runtime = yield* AgentRuntimeApplication;
  const messages = yield* MemberMessages;
  const workspace = yield* ProjectWorkspace;
  const commands = yield* Effect.serviceOption(ProjectSessionCommands);
  const nativeUnread = yield* Effect.serviceOption(CodexThreadReadState);
  const setUnread = yield* makeSetSessionUnreadWithNative(Option.getOrNull(nativeUnread));
  const session = (sessionId: string) =>
    messages.session(sessionId).pipe(Effect.catch(memberCommandError));
  const writable = (sessionId: string) =>
    messages.writable(sessionId).pipe(Effect.catch(memberCommandError));

  // A phone starts a chat as a desktop does, through the host's one owner of Members' chats.
  const start: MobileHandlers["chats.start"] = (input) =>
    Effect.gen(function* () {
      const { sessionId, launchId, messageId, text, projectId, location } = input;
      if (
        !isUuidV7(launchId) ||
        !sessionId ||
        !messageId ||
        (!text.trim() && !input.fileRefs.length)
      )
        return yield* Effect.fail(invalid("The chat launch is invalid."));
      if (location === "worktree" && !projectId)
        return yield* Effect.fail(invalid("Choose a Project for this worktree."));
      const agent = input.agent;
      const started = yield* messages
        .start({
          sessionId,
          launchId,
          acceptedAt: Number.parseInt(launchId.slice(0, 8) + launchId.slice(9, 13), 16),
          projectId,
          title: firstMessageChatTitle(text),
          modelSelection: {
            requested: JSON.stringify(
              agent && [agent.providerInstanceId, agent.model, agent.reasoningEffort],
            ),
            resolve: catalog
              .agentChoice(agent)
              .pipe(
                Effect.flatMap((choice) =>
                  resolveInboxModel(runtime, choice).pipe(
                    Effect.mapError(() =>
                      unavailable("The selected Agent or model is unavailable."),
                    ),
                  ),
                ),
              ),
          },
          interactionMode: "default",
          runInTarget: location === "worktree" ? "newWorktree" : "localProject",
          message: {
            messageId,
            text,
            ...(input.fileRefs.length ? { fileRefs: [...input.fileRefs] } : {}),
          },
        })
        .pipe(Effect.catch(memberCommandError));
      return { sessionId: started.sessionId };
    });
  const readSelection = (target: { sessionId: string; threadId: string }) =>
    Effect.all([runtime.read(target), runtime.catalog()]).pipe(
      Effect.map(([{ snapshot }, providers]) => ({ projection: snapshot.projection, providers })),
      Effect.catch((error) => Effect.flatMap(runtimeError(error), Effect.fail)),
    );
  const resolveEffort = Effect.fn("MobileChatCommands.resolveEffort")(function* (
    target: { sessionId: string; threadId: string },
    requested: string,
  ) {
    const { projection, providers } = yield* readSelection(target);
    const selection = projection.thread.modelSelection;
    const model = mobileAgentModel(providers, selection.instanceId, selection.model);
    const { efforts, reasoningEffort } = mobileModelEffort(model, selection.options);
    if (
      !model ||
      requested === reasoningEffort ||
      !efforts.some((effort) => effort.id === requested)
    )
      return undefined;
    // Only the effort changes; other saved options also survive a partial catalog.
    const options = new Map((selection.options ?? []).map((option) => [option.id, option]));
    for (const option of applyAgentRuntimeOptionIntent(
      model.capabilities?.optionDescriptors ?? [],
      undefined,
      {
        reasoningEffort: requested,
      },
    ))
      options.set(option.id, option);
    return { ...selection, options: [...options.values()] };
  });
  /** The model a message moves its chat to, by the rules a desktop's model menu follows. */
  const resolveAgent = Effect.fn("MobileChatCommands.resolveAgent")(function* (
    target: { sessionId: string; threadId: string },
    requested: PhoneAgent,
  ) {
    const next = { instanceId: requested.providerInstanceId, model: requested.model };
    const { projection, providers } = yield* readSelection(target);
    const current = projection.thread.modelSelection;
    const sameAgent = current.instanceId === next.instanceId;
    // A desktop, or an earlier message, already moved the chat there.
    if (sameAgent && current.model === next.model)
      return requested.reasoningEffort
        ? yield* resolveEffort(target, requested.reasoningEffort)
        : undefined;
    const refused = agentRuntimeSelectionRefusal({
      chat: projection.thread,
      next,
      agentSwitchRefusal: agentRuntimeAgentSwitchRefusal(projection),
      providers,
    });
    if (refused) return yield* Effect.fail(rpcError("rejected", refused.defaultMessage));
    const selection = yield* resolveInboxModel(runtime, mobileAgentChoice(requested)).pipe(
      Effect.mapError(({ message, retryable }) =>
        retryable ? unavailable(message) : rpcError("rejected", message),
      ),
    );
    // Resolving may have waited for the Agent to load what its model offers.
    const { providers: loaded } = yield* readSelection(target);
    const model = mobileAgentModel(loaded, selection.instanceId, selection.model);
    // Another Agent starts from its own defaults. The same one keeps the options this model also
    // offers, and a speed it lacks falls to the nearest one below, or an explicit Standard.
    const serviceTier = readAgentRuntimeServiceTier(current.options);
    const options = sameAgent
      ? applyAgentRuntimeOptionIntent(
          model?.capabilities?.optionDescriptors ?? [],
          [...(current.options ?? []), ...(selection.options ?? [])],
          serviceTier === undefined ? {} : { serviceTier },
        )
      : (selection.options ?? []);
    return {
      instanceId: selection.instanceId,
      model: selection.model,
      ...(options.length ? { options } : {}),
      // Its rate is within what the person allowed when they turned the model on.
      ...(model?.creditMultiplier ? { maxCreditMultiplier: model.creditMultiplier } : {}),
    };
  });
  /** What a message asks to change about its chat's Agent; undefined leaves it as it is. */
  const requestedSelection = ({
    agent,
    reasoningEffort,
  }: Pick<Parameters<MobileHandlers["chat.send"]>[0], "agent" | "reasoningEffort">) => {
    if (agent)
      return {
        requested: JSON.stringify([agent.providerInstanceId, agent.model, agent.reasoningEffort]),
        resolve: (target: { sessionId: string; threadId: string }) => resolveAgent(target, agent),
      };
    if (typeof reasoningEffort === "string")
      return {
        requested: reasoningEffort,
        resolve: (target: { sessionId: string; threadId: string }) =>
          resolveEffort(target, reasoningEffort),
      };
    return undefined;
  };
  const send: MobileHandlers["chat.send"] = (input) =>
    Effect.gen(function* () {
      const { sessionId, text, fileRefs, messageId, delivery } = input;
      if (!text.trim() && !fileRefs.length)
        return yield* Effect.fail(invalid("Write a message or attach a file."));
      yield* messages
        .send(
          {
            sessionId,
            message: {
              messageId,
              text,
              ...(fileRefs.length ? { fileRefs: [...fileRefs] } : {}),
            },
            delivery,
          },
          requestedSelection(input),
        )
        .pipe(Effect.catch(memberCommandError));
      return {};
    });
  const respond: MobileHandlers["chat.respond"] = (input) =>
    Effect.gen(function* () {
      const { requestId, runId, submissionId, response } = input;
      const target = yield* writable(input.sessionId);
      const { snapshot } = yield* runtime
        .read(target)
        .pipe(Effect.catch((error) => Effect.flatMap(runtimeError(error), Effect.fail)));
      const item = snapshotTurnItems(snapshot.projection).find(
        (
          item,
        ): item is Extract<AgentTurnItem, { type: "approval_request" | "user_input_request" }> =>
          (item.type === "approval_request" || item.type === "user_input_request") &&
          item.requestId === requestId &&
          item.runId === runId,
      );
      if (!item)
        return yield* Effect.fail(rpcError("conflict", "This request is no longer available."));
      const base = { ...target, requestId, runId, submissionId };
      if (response.kind === "option" && item.type === "approval_request") {
        const option = approvalOptions(item).find(({ id }) => id === response.optionId);
        if (!option) return yield* Effect.fail(invalid("This approval choice is unavailable."));
        yield* runtime
          .respond({
            ...base,
            decision: option.decision,
            ...(option.optionId === undefined ? {} : { optionId: option.optionId }),
            ...(response.feedback === null ? {} : { feedback: response.feedback }),
          })
          .pipe(Effect.catch((error) => Effect.flatMap(runtimeError(error), Effect.fail)));
      } else if (response.kind === "answers" && item.type === "user_input_request") {
        if (item.questions.some((question) => question.isSecret))
          return yield* Effect.fail(rpcError("rejected", "Answer this question on your desktop."));
        const questions = new Map(item.questions.map((question) => [question.id, question]));
        for (const [id, answers] of Object.entries(response.answers)) {
          const question = questions.get(id);
          if (
            !question ||
            (!question.multiSelect && answers.length > 1) ||
            (question.allowCustomAnswer === false &&
              answers.some(
                (answer) =>
                  !question.options.some((option) => (option.value ?? option.label) === answer),
              ))
          )
            return yield* Effect.fail(invalid("An answer does not match the question."));
        }
        yield* runtime
          .respond({ ...base, answers: response.answers })
          .pipe(Effect.catch((error) => Effect.flatMap(runtimeError(error), Effect.fail)));
      } else {
        return yield* Effect.fail(invalid("This response does not match the request."));
      }
      return {};
    });

  return {
    session,
    handlers: {
      "chats.start": start,
      "chat.send": send,
      "chat.respond": respond,
      "chat.stop": ({ sessionId, runId }) =>
        writable(sessionId).pipe(
          Effect.flatMap((target) =>
            runtime
              .stop({ ...target, runId })
              .pipe(Effect.catch((error) => Effect.flatMap(runtimeError(error), Effect.fail))),
          ),
          Effect.as({}),
        ),
      "chat.markRead": ({ sessionId }) =>
        session(sessionId).pipe(
          Effect.flatMap((row) =>
            setUnread(row, false, createOperationId("mobile.chat.mark-read")),
          ),
          Effect.mapError(() => unavailable("The chat could not be marked read.")),
          Effect.as({}),
        ),
      "chat.setSettled": ({ sessionId, settled, operationId, restoreUnread }) =>
        Effect.gen(function* () {
          const identity = mobileOperationId("mobile.chat.settled", operationId);
          if (!identity) return yield* Effect.fail(invalid("The decision identity is invalid."));
          const row = yield* session(sessionId);
          if (row.archived)
            return yield* Effect.fail(rpcError("conflict", "This chat is archived."));
          // Core's unread mark also reopens the chat, in the same write. If it has already
          // returned on its own, leave the Member's more recent read state alone.
          if (!settled && restoreUnread) {
            if (row.settledAt == null) return {};
            return yield* updateChat(
              workspace.markProjectSessionUnread({
                operationId: identity,
                payload: { sessionId, unread: true },
              }),
            );
          }
          return yield* updateChat(
            workspace.setProjectSessionSettled({
              operationId: identity,
              payload: { sessionIds: [sessionId], settled },
            }),
          );
        }),
      "chat.snooze": ({ sessionId, until, operationId }) =>
        Effect.gen(function* () {
          const identity = mobileOperationId("mobile.chat.snooze", operationId);
          if (!identity) return yield* Effect.fail(invalid("The decision identity is invalid."));
          yield* session(sessionId);
          return yield* updateChat(
            workspace.setProjectSessionSnooze({
              operationId: identity,
              payload: { sessionId, snooze: { until } },
            }),
          );
        }),
      // A desktop also releases its browser views and Sections; a host has only the Runtime's
      // lifecycle. Core admits either from the chat's owner or a Space Owner.
      "chat.setArchived": ({ sessionId, archived }) =>
        session(sessionId).pipe(
          Effect.flatMap((row) => {
            if (row.archived === archived) return Effect.void;
            const command = {
              operationId: createOperationId("mobile.chat.archive"),
              payload: { sessionId },
            };
            const settle = <E>(task: Effect.Effect<ProjectWorkspaceCommandResult<unknown>, E>) =>
              hostLocalCommit(task).pipe(
                Effect.mapError(() => unavailable("The chat could not be moved.")),
                Effect.flatMap((result) =>
                  result.ok ? Effect.void : Effect.fail(rpcError("rejected", result.error.message)),
                ),
              );
            return Option.isSome(commands)
              ? settle(
                  archived ? commands.value.archive(command) : commands.value.unarchive(command),
                )
              : settle(
                  archived ? runtime.archiveSession(command) : runtime.unarchiveSession(command),
                );
          }),
          Effect.as({}),
        ),
    } satisfies Pick<
      MobileHandlers,
      | "chats.start"
      | "chat.send"
      | "chat.stop"
      | "chat.respond"
      | "chat.markRead"
      | "chat.setSettled"
      | "chat.snooze"
      | "chat.setArchived"
    >,
  };
});
