import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type { IpcMainInvokeEvent } from "electron";
import { z } from "zod";

import { MainConfig } from "../../app/MainConfig";
import { ElectronIpc } from "../../platform/electron/ElectronIpc";
import { requireTrustedAppRendererSender } from "../../platform/electron/TrustedRendererSender";
import { UsageHistory } from "../../usage-history/UsageHistory";
import { WindowRuntime } from "../../window-runtime/WindowRuntime";

class UsageHistoryIpcError extends Schema.TaggedError<UsageHistoryIpcError>()(
  "UsageHistoryIpcError",
  { message: Schema.String, cause: Schema.Defect() },
) {}

const UsageInput = z.strictObject({
  timeZone: z.string().min(1).max(128),
  origin: z.enum(["all", "nodex"]),
});
const AccessInput = z.strictObject({ granted: z.boolean() });

export const live = Layer.effectDiscard(
  Effect.gen(function* () {
    const usageHistory = yield* UsageHistory;
    const ipc = yield* ElectronIpc;
    const config = yield* MainConfig;
    const windows = yield* WindowRuntime;
    const authorize = (event: IpcMainInvokeEvent) =>
      Effect.try({
        try: () => {
          requireTrustedAppRendererSender(event, "Usage history", config.rendererUrl);
          if (!windows.has(event.sender.id) || event.sender.isDestroyed())
            throw new Error("Usage history requires an active Nodex window");
        },
        catch: (cause) =>
          new UsageHistoryIpcError({
            message: "Usage history is unavailable in this window",
            cause,
          }),
      });
    const parse = <A>(read: () => A) =>
      Effect.try({
        try: read,
        catch: (cause) =>
          new UsageHistoryIpcError({ message: "Invalid usage history request", cause }),
      });

    yield* ipc.handleQuery("usage-history:read", (event, input) =>
      authorize(event).pipe(
        Effect.andThen(parse(() => UsageInput.parse(input))),
        Effect.flatMap(usageHistory.read),
      ),
    );
    yield* ipc.handleQuery("usage-history:access:get", (event) =>
      authorize(event).pipe(Effect.andThen(usageHistory.readAccess)),
    );
    yield* ipc.handlePlainCommand("usage-history:access", (event, input) =>
      authorize(event).pipe(
        Effect.andThen(parse(() => AccessInput.parse(input))),
        Effect.flatMap(({ granted }) => usageHistory.setAccess(granted)),
      ),
    );
  }),
);
