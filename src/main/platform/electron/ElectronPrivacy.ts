import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { shell, systemPreferences } from "electron";
import type { BrowserPageDevice } from "../../../shared/browser/browser-permissions";

/**
 * What the system lets Nodex do with the person's camera or microphone. Only macOS decides this
 * for each app; everywhere else it is "unknown", and the device answers for itself when it is used.
 */
export type DeviceAccess = ReturnType<typeof systemPreferences.getMediaAccessStatus>;

export const allowsDevice = (access: DeviceAccess): access is "granted" | "unknown" =>
  access === "granted" || access === "unknown";

export class ElectronPrivacyError extends Schema.TaggedError<ElectronPrivacyError>()(
  "ElectronPrivacyError",
  { operation: Schema.String, cause: Schema.Defect() },
) {}

/** The system's say over the person's devices, for every feature that uses one. */
export class ElectronPrivacy extends Context.Service<
  ElectronPrivacy,
  {
    readonly deviceAccess: (device: BrowserPageDevice) => DeviceAccess;
    /** Has the system ask the person when it never has, and answers with what it then allows. */
    readonly requestDeviceAccess: (device: BrowserPageDevice) => Effect.Effect<DeviceAccess>;
    /** Opens the system settings in which the person can change their answer. */
    readonly openDeviceSettings: (
      device: BrowserPageDevice,
    ) => Effect.Effect<void, ElectronPrivacyError>;
  }
>()("nodex/main/platform/electron/ElectronPrivacy") {}

const DEVICE_SETTINGS: Partial<Record<NodeJS.Platform, Record<BrowserPageDevice, string>>> = {
  darwin: {
    camera: "x-apple.systempreferences:com.apple.preference.security?Privacy_Camera",
    microphone: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
  },
  win32: {
    camera: "ms-settings:privacy-webcam",
    microphone: "ms-settings:privacy-microphone",
  },
};

export const make = (host: {
  readonly platform: NodeJS.Platform;
  readonly openExternal: (url: string) => Promise<void>;
  readonly systemPreferences: Pick<
    typeof systemPreferences,
    "askForMediaAccess" | "getMediaAccessStatus"
  >;
}): ElectronPrivacy["Service"] => {
  const deviceAccess = (device: BrowserPageDevice): DeviceAccess =>
    host.platform === "darwin" ? host.systemPreferences.getMediaAccessStatus(device) : "unknown";
  return ElectronPrivacy.of({
    deviceAccess,
    requestDeviceAccess: (device) =>
      Effect.gen(function* () {
        const access = deviceAccess(device);
        if (access !== "not-determined") return access;
        // What the system keeps is the answer: an app without the right to ask is told no, and
        // nothing is kept.
        yield* Effect.tryPromise(() => host.systemPreferences.askForMediaAccess(device)).pipe(
          Effect.ignore,
        );
        return deviceAccess(device);
      }),
    openDeviceSettings: (device) => {
      const settings = DEVICE_SETTINGS[host.platform]?.[device];
      if (!settings) return Effect.void;
      return Effect.tryPromise({
        try: () => host.openExternal(settings),
        catch: (cause) => new ElectronPrivacyError({ operation: "open-device-settings", cause }),
      });
    },
  });
};

export const live: Layer.Layer<ElectronPrivacy> = Layer.sync(ElectronPrivacy, () =>
  make({
    platform: process.platform,
    openExternal: (url) => shell.openExternal(url),
    systemPreferences,
  }),
);
