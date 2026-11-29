import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type { IpcMainInvokeEvent } from "electron";
import { z } from "zod";
import {
  MINI_LOOKS,
  MINI_PET_FILE_EXTENSION,
  MINI_PET_LIBRARY_CHANNEL,
} from "../../../shared/mini-pet";
import { MiniPetIdSchema } from "../../../shared/mini-pet-validation";
import { MainConfig } from "../../app/MainConfig";
import { getMainIntl } from "../../i18n/main-intl";
import { safeBroadcastToWindows } from "../../ipc-safe-send";
import { MiniPetError } from "../../mini/MiniPetError";
import { MiniPetLibrary } from "../../mini/MiniPetLibrary";
import { ElectronDesktop } from "../../platform/electron/ElectronDesktop";
import { ElectronIpc } from "../../platform/electron/ElectronIpc";
import { requireTrustedAppRendererSender } from "../../platform/electron/TrustedRendererSender";
import { WindowRuntime } from "../../window-runtime/WindowRuntime";

const MiniLook = z.enum(MINI_LOOKS);

export const live = Layer.effectDiscard(
  Effect.gen(function* () {
    const config = yield* MainConfig;
    const ipc = yield* ElectronIpc;
    const desktop = yield* ElectronDesktop;
    const windows = yield* WindowRuntime;
    const pets = yield* MiniPetLibrary;

    const fromSettings = <A>(event: IpcMainInvokeEvent, parse: () => A) =>
      Effect.try({
        try: () => {
          requireTrustedAppRendererSender(event, "Mini Pet library", config.rendererUrl);
          const owner = windows.getRegisteredWindow(event.sender.id);
          if (!owner || !windows.has(event.sender.id)) {
            throw new Error("The Pet library requires a Workbench window.");
          }
          return { owner, value: parse() };
        },
        catch: (cause) =>
          new MiniPetError({
            message: cause instanceof Error ? cause.message : "Invalid Pet request.",
          }),
      });

    yield* ipc.handleQuery("mini:pet:get", (event) =>
      fromSettings(event, () => undefined).pipe(Effect.andThen(pets.read)),
    );
    yield* ipc.handlePlainCommand("mini:pet:install", (event, id) =>
      fromSettings(event, () => MiniPetIdSchema.parse(id)).pipe(
        Effect.flatMap(({ value }) => pets.install(value)),
      ),
    );
    yield* ipc.handlePlainCommand("mini:pet:install-file", (event) =>
      fromSettings(event, () => undefined).pipe(
        Effect.flatMap(({ owner }) =>
          Effect.tryPromise({
            try: () =>
              desktop.dialog.showOpenDialog(owner, {
                properties: ["openFile"],
                filters: [
                  {
                    name: getMainIntl().formatMessage({
                      id: "main.filePicker.miniPet.filter",
                      defaultMessage: "Mini Pets",
                    }),
                    extensions: [MINI_PET_FILE_EXTENSION],
                  },
                ],
              }),
            catch: (cause) =>
              new MiniPetError({ message: "Could not open the Pet file picker.", cause }),
          }),
        ),
        Effect.flatMap(({ canceled, filePaths: [path] }) =>
          canceled || !path ? Effect.void : pets.installFromFile(path),
        ),
      ),
    );
    yield* ipc.handlePlainCommand("mini:pet:cancel-install", (event) =>
      fromSettings(event, () => undefined).pipe(Effect.andThen(pets.cancelInstall)),
    );
    yield* ipc.handlePlainCommand("mini:pet:remove", (event, id) =>
      fromSettings(event, () => MiniPetIdSchema.parse(id)).pipe(
        Effect.flatMap(({ value }) => pets.remove(value)),
      ),
    );
    yield* ipc.handlePlainCommand("mini:pet:choose", (event, id) =>
      fromSettings(event, () => MiniPetIdSchema.nullable().parse(id)).pipe(
        Effect.flatMap(({ value }) => pets.changeSettings({ petId: value })),
        Effect.asVoid,
      ),
    );
    yield* ipc.handlePlainCommand("mini:pet:set-look", (event, look) =>
      fromSettings(event, () => MiniLook.parse(look)).pipe(
        Effect.flatMap(({ value }) => pets.changeSettings({ look: value })),
        Effect.asVoid,
      ),
    );
    yield* pets.changes.pipe(
      Stream.runForEach((snapshot) =>
        Effect.sync(() =>
          safeBroadcastToWindows(windows.all(), MINI_PET_LIBRARY_CHANNEL, [snapshot]),
        ),
      ),
      Effect.forkScoped({ startImmediately: true }),
    );
  }),
);
