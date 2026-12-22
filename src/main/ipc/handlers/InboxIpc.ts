import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type { IpcMainInvokeEvent } from "electron";
import type { IpcApi } from "../../../shared/ipc-api";
import type {
  CoreLocalCommitCommandChannel,
  IpcQueryChannel,
} from "../../../shared/ipc-endpoint-policy";
import { MainConfig } from "../../app/MainConfig";
import {
  InboxApplication,
  InboxApplicationError,
} from "../../../host/inbox-application/InboxApplication";
import { hostLocalCommit as committed } from "../../../host/host-local-commit";
import { ElectronIpc, mapElectronIpcHandlers } from "../../platform/electron/ElectronIpc";
import { requireTrustedAppRendererSender } from "../../platform/electron/TrustedRendererSender";
import { WindowRuntime } from "../../window-runtime/WindowRuntime";

export class InboxIpcError extends Schema.TaggedError<InboxIpcError>()("InboxIpcError", {
  operation: Schema.String,
  cause: Schema.Defect(),
}) {}

/** A Core rejection whose message is safe and useful to show, such as a changed suggestion. */
export class InboxCommandRejected extends Schema.TaggedError<InboxCommandRejected>()(
  "InboxCommandRejected",
  { message: Schema.String },
) {}

type Handler<Channel extends keyof IpcApi> = (
  event: IpcMainInvokeEvent,
  ...args: IpcApi[Channel]["args"]
) => Effect.Effect<IpcApi[Channel]["result"], unknown>;

export const miniInboxChannels: ReadonlySet<keyof IpcApi> = new Set([
  "inbox:summary",
  "inbox:send",
  "inbox:reply-destination",
]);

/** Trusted-window ingress for the Inbox application Interface. */
export const live: Layer.Layer<
  never,
  never,
  ElectronIpc | InboxApplication | MainConfig | WindowRuntime
> = Layer.effectDiscard(
  Effect.gen(function* () {
    const config = yield* MainConfig;
    const ipc = yield* ElectronIpc;
    const inbox = yield* InboxApplication;
    const windows = yield* WindowRuntime;
    const authorize = (event: IpcMainInvokeEvent, channel: keyof IpcApi) =>
      Effect.try({
        try: () => {
          requireTrustedAppRendererSender(event, "Inbox", config.rendererUrl);
          const id = event.sender.id;
          const admitted = miniInboxChannels.has(channel)
            ? windows.hasAppRenderer(id)
            : windows.has(id);
          if (!admitted) {
            throw new Error("Inbox access requires an active Nodex window");
          }
        },
        catch: (cause) => new InboxIpcError({ operation: "authorize-renderer", cause }),
      });
    const invokeIpc = mapElectronIpcHandlers(
      ipc,
      (channel, task) =>
        (event, ...args) =>
          authorize(event, channel).pipe(
            Effect.andThen(() =>
              task(event, ...args).pipe(
                // Preserve Core's user-facing reason, such as a changed suggestion.
                Effect.mapError((cause) =>
                  cause instanceof InboxApplicationError
                    ? new InboxCommandRejected({ message: cause.message })
                    : new InboxIpcError({ operation: channel, cause }),
                ),
              ),
            ),
          ),
    );
    const query = <Channel extends IpcQueryChannel>(channel: Channel, task: Handler<Channel>) =>
      invokeIpc.handleQuery(channel, task);
    const command = <Channel extends CoreLocalCommitCommandChannel>(
      channel: Channel,
      task: Handler<Channel>,
    ) => invokeIpc.handleLocalCommitCommand(channel, task);

    yield* query("inbox:reply-destination", (_, pageId, body) =>
      inbox.replyDestination(pageId, body),
    );
    yield* query("inbox:entry", (_, pageId) => inbox.entry(pageId));
    yield* query("inbox:summary", (_, input) => inbox.summary(input));
    yield* query("inbox:counts", () => inbox.counts);
    yield* query("inbox:session-follow-ups", (_, input) => inbox.sessionFollowUps(input));
    yield* query("inbox:activity", (_, input) => inbox.activity(input));
    yield* command("inbox:retry-problem", (_, input) => committed(inbox.retryProblem(input)));
    // A window reads only what still needs the user; handled messages are Activity's.
    yield* query("inbox:window", (_, input) =>
      inbox.window({ ...input, filter: input.filter ?? "inbox" }),
    );
    yield* query("inbox:skill-availability", (_, input) => inbox.skillAvailability(input));
    yield* query("inbox:prepare-confirmation", (_, input) => inbox.prepareConfirmation(input));
    yield* command("inbox:send", (_, input) => committed(inbox.send(input)));
    yield* command("inbox:edit", (_, input) => committed(inbox.edit(input)));
    yield* command("inbox:confirm", (_, input) => committed(inbox.confirm(input)));
    yield* command("inbox:dispatch", (_, input) => committed(inbox.dispatch(input)));
    yield* command("inbox:ensure-notes", (_, input) => committed(inbox.ensureNotes(input)));
    yield* command("inbox:snooze", (_, input) => committed(inbox.setSnooze(input)));
    yield* command("inbox:wake", (_, input) => committed(inbox.wake(input)));
    yield* command("inbox:keep", (_, input) => committed(inbox.keep(input)));
    yield* command("inbox:delete", (_, input) => committed(inbox.delete(input)));
    yield* command("inbox:mark-done", (_, input) => committed(inbox.markDone(input)));
    yield* command("inbox:return", (_, input) => committed(inbox.returnMessages(input)));
    yield* command("inbox:set-kind", (_, input) => committed(inbox.setKind(input)));
    yield* command("inbox:set-important", (_, input) => committed(inbox.setImportant(input)));
    yield* command("inbox:arrange-follow-ups", (_, input) =>
      committed(inbox.arrangeFollowUps(input)),
    );
    yield* command("inbox:rename-batch", (_, input) => committed(inbox.renameBatch(input)));
    yield* command("inbox:request-tidy", (_, input) => committed(inbox.requestTidy(input)));
    yield* command("inbox:decide-turn", (_, input) => committed(inbox.decideTurn(input)));
    yield* command("inbox:request-suggestion", (_, input) =>
      committed(inbox.requestSuggestion(input)),
    );
    yield* command("inbox:stop-suggestion", (_, input) => committed(inbox.stopSuggestion(input)));
    yield* command("inbox:retry-dispatch", (_, input) => committed(inbox.retryDispatch(input)));
    yield* command("inbox:undo", (_, input) => committed(inbox.undo(input)));
  }),
);
