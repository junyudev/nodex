import { randomUUID } from "node:crypto";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type { IpcMainInvokeEvent } from "electron";
import type { ZodType } from "zod";
import { instructionFilesInput } from "../../../shared/instruction-files";
import { MainConfig } from "../../app/MainConfig";
import { InstructionFiles } from "../../host-runtime/InstructionFiles";
import { safeSendToWebContents } from "../../ipc-safe-send";
import { ElectronIpc } from "../../platform/electron/ElectronIpc";
import { requireTrustedAppRendererSender } from "../../platform/electron/TrustedRendererSender";
import { WebContentsDestructionSubscriptions } from "../../platform/electron/WebContentsDestructionSubscriptions";
import {
  InstructionFileError,
  instructionFileFailure,
} from "../../platform/node/InstructionFilesNode";
import { WindowRuntime } from "../../window-runtime/WindowRuntime";

export const live = Layer.effectDiscard(
  Effect.gen(function* () {
    const ipc = yield* ElectronIpc;
    const files = yield* InstructionFiles;
    const config = yield* MainConfig;
    const windows = yield* WindowRuntime;
    const destruction = yield* WebContentsDestructionSubscriptions;
    const subscriptions = yield* FiberMap.make<string>();
    const handle =
      <Input, Result>(
        schema: ZodType<Input>,
        operation: (
          input: Input,
          event: IpcMainInvokeEvent,
        ) => Effect.Effect<Result, InstructionFileError>,
      ) =>
      (event: IpcMainInvokeEvent, raw: unknown) =>
        Effect.gen(function* () {
          yield* Effect.try({
            try: () => {
              requireTrustedAppRendererSender(event, "Instruction files", config.rendererUrl);
              if (!windows.has(event.sender.id)) throw new Error("Unregistered window");
            },
            catch: () =>
              new InstructionFileError(
                "unavailable",
                "Instructions require a registered Nodex window.",
              ),
          });
          const parsed = schema.safeParse(raw);
          if (!parsed.success)
            return yield* Effect.fail(
              new InstructionFileError("invalid_input", "Invalid instruction file request."),
            );
          return yield* operation(parsed.data, event);
        }).pipe(Effect.catch((cause) => Effect.succeed(instructionFileFailure(cause))));

    yield* ipc.handleQuery(
      "instructions:inventory:list",
      handle(instructionFilesInput.list, files.list),
    );
    yield* ipc.handleQuery(
      "instructions:document:read",
      handle(instructionFilesInput.readDocument, files.readDocument),
    );
    yield* ipc.handlePlainCommand(
      "instructions:document:write",
      handle(instructionFilesInput.writeDocument, files.writeDocument),
    );
    yield* ipc.handleControl(
      "instructions:watch:start",
      handle(instructionFilesInput.watchStart, (input, { sender }) =>
        Effect.gen(function* () {
          const subscriptionId = randomUUID();
          const ready = yield* Deferred.make<void, InstructionFileError>();
          const lifecycle = files.watch(input).pipe(
            Stream.runForEach((event) =>
              event === "ready"
                ? Deferred.succeed(ready, undefined)
                : Effect.sync(() =>
                    safeSendToWebContents(sender, "instructions:changed", [{ subscriptionId }]),
                  ),
            ),
            Effect.raceFirst(destruction.wait(sender)),
            Effect.catch((cause) => Deferred.fail(ready, cause)),
            Effect.ensuring(
              Deferred.fail(
                ready,
                new InstructionFileError("unavailable", "The instruction file watch closed."),
              ),
            ),
          );
          yield* FiberMap.run(subscriptions, `${sender.id}:${subscriptionId}`, lifecycle, {
            startImmediately: true,
          });
          yield* Deferred.await(ready);
          return { status: "ok", value: { subscriptionId } } as const;
        }),
      ),
    );
    yield* ipc.handleControl(
      "instructions:watch:stop",
      handle(instructionFilesInput.watchStop, ({ subscriptionId }, { sender }) =>
        FiberMap.remove(subscriptions, `${sender.id}:${subscriptionId}`).pipe(
          Effect.as({ status: "ok", value: undefined } as const),
        ),
      ),
    );
  }),
).pipe(Layer.provide(WebContentsDestructionSubscriptions.live));
