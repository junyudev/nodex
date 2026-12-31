import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { app, nativeImage } from "electron";
import { join } from "node:path";
import { MainConfig } from "../app/MainConfig";

export interface ApplicationHostNativePort {
  readonly setDevelopmentDockIcon: (path: string) => void;
  readonly setDefaultProtocolClient: (scheme: string) => void;
}

export class ApplicationHostRuntimeError extends Schema.TaggedError<ApplicationHostRuntimeError>()(
  "ApplicationHostRuntimeError",
  { operation: Schema.String, cause: Schema.Defect() },
) {}

const electronNative = (): ApplicationHostNativePort => ({
  setDevelopmentDockIcon: (path) => {
    const icon = nativeImage.createFromPath(path);
    if (!icon.isEmpty()) app.dock?.setIcon(icon);
  },
  setDefaultProtocolClient: (scheme) => {
    app.setAsDefaultProtocolClient(scheme);
  },
});

/** Makes this process the application the operating system knows as Nodex. */
export const live = (
  nativeOverride?: ApplicationHostNativePort,
): Layer.Layer<never, ApplicationHostRuntimeError, MainConfig> =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const config = yield* MainConfig;
      const native = nativeOverride ?? electronNative();

      yield* Effect.try({
        try: () => {
          // Links go to the installed Nodex. A development or test instance would take them from it,
          // and macOS knows that instance only as Electron, so links could even open another
          // application that contains Electron. On Windows the installer claims the scheme.
          if (config.isPackaged && config.platform !== "win32")
            native.setDefaultProtocolClient("nodex");

          if (config.platform === "darwin" && !config.isPackaged) {
            native.setDevelopmentDockIcon(join(config.projectRootPath, "resources/icon.png"));
          }
        },
        catch: (cause) => new ApplicationHostRuntimeError({ operation: "configure-host", cause }),
      });
    }),
  );
