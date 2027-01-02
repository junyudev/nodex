import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type { IpcMainInvokeEvent } from "electron";
import { z } from "zod";

import { MainConfig } from "../../app/MainConfig";
import { ExternalHistory } from "../../external-history/ExternalHistory";
import { ElectronIpc } from "../../platform/electron/ElectronIpc";
import { requireTrustedAppRendererSender } from "../../platform/electron/TrustedRendererSender";
import { WindowRuntime } from "../../window-runtime/WindowRuntime";

class ExternalHistoryIpcError extends Schema.TaggedError<ExternalHistoryIpcError>()(
  "ExternalHistoryIpcError",
  { message: Schema.String, cause: Schema.Defect() },
) {}

const AccessInput = z.strictObject({ granted: z.boolean() });
const position = z.number().int().nonnegative();
const ReadInput = z.strictObject({
  id: z.string().min(1).max(64),
  messagesOnly: z.boolean().optional(),
  from: z
    .union([
      z.strictObject({ around: z.string().min(1).max(256) }),
      z.strictObject({ before: position }),
      z.strictObject({ after: position }),
    ])
    .optional(),
  limit: z.number().int().min(1).max(200),
});

/** Only an app window may grant access or read a conversation held outside Nodex. */
export const live = Layer.effectDiscard(
  Effect.gen(function* () {
    const history = yield* ExternalHistory;
    const ipc = yield* ElectronIpc;
    const config = yield* MainConfig;
    const windows = yield* WindowRuntime;
    const authorize = (event: IpcMainInvokeEvent) =>
      Effect.try({
        try: () => {
          requireTrustedAppRendererSender(event, "Claude Code history", config.rendererUrl);
          if (!windows.has(event.sender.id) || event.sender.isDestroyed())
            throw new Error("Claude Code history requires an active Nodex window");
        },
        catch: (cause) =>
          new ExternalHistoryIpcError({
            message: "Claude Code history is unavailable in this window",
            cause,
          }),
      });
    const parse = <A>(read: () => A) =>
      Effect.try({
        try: read,
        catch: (cause) =>
          new ExternalHistoryIpcError({ message: "Invalid Claude Code history request", cause }),
      });

    yield* ipc.handleQuery("external-history:state", (event) =>
      authorize(event).pipe(Effect.andThen(history.state)),
    );
    yield* ipc.handlePlainCommand("external-history:access", (event, input) =>
      authorize(event).pipe(
        Effect.andThen(parse(() => AccessInput.parse(input))),
        Effect.flatMap(({ granted }) => history.setAccess(granted)),
      ),
    );
    yield* ipc.handleQuery("external-history:read", (event, input) =>
      authorize(event).pipe(
        Effect.andThen(parse(() => ReadInput.parse(input))),
        Effect.flatMap(history.read),
      ),
    );
  }),
);
