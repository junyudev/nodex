import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { shell, systemPreferences } from "electron";
import type {
  BrowserPageDevice,
  SystemPermission,
} from "../../../shared/browser/browser-permissions";
import { MainConfig } from "../../app/MainConfig";
import { loadNativeBridge } from "./native-bridge";

/**
 * What the system lets Nodex have of the person using it. Only macOS decides this for each app
 * beforehand; everywhere else it is "unknown", and the system answers once it is used.
 */
export type SystemAccess = ReturnType<typeof systemPreferences.getMediaAccessStatus>;

export const allowsAccess = (access: SystemAccess): access is "granted" | "unknown" =>
  access === "granted" || access === "unknown";

export class ElectronPrivacyError extends Schema.TaggedError<ElectronPrivacyError>()(
  "ElectronPrivacyError",
  { operation: Schema.String, cause: Schema.Defect() },
) {}

/** The system's say over the person's devices and location, for every feature that uses them. */
export class ElectronPrivacy extends Context.Service<
  ElectronPrivacy,
  {
    readonly access: (permission: SystemPermission) => SystemAccess;
    /** Has the system ask the person when it never has, and answers with what it then allows. */
    readonly requestAccess: (permission: SystemPermission) => Effect.Effect<SystemAccess>;
    /** Opens the system settings in which the person can change their answer. */
    readonly openSettings: (
      permission: SystemPermission,
    ) => Effect.Effect<void, ElectronPrivacyError>;
  }
>()("nodex/main/platform/electron/ElectronPrivacy") {}

/** Chromium finds the location by itself, but leaves having macOS ask for it to the app. */
export interface NativeLocation {
  readonly authorizationStatus: () => Exclude<SystemAccess, "unknown">;
  /** Settles once macOS holds an answer, and fails if it cannot ask. */
  readonly requestAuthorization: () => Promise<void>;
}

const PRIVACY_SETTINGS: Partial<Record<NodeJS.Platform, Record<SystemPermission, string>>> = {
  darwin: {
    camera: "x-apple.systempreferences:com.apple.preference.security?Privacy_Camera",
    microphone: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
    geolocation: "x-apple.systempreferences:com.apple.preference.security?Privacy_LocationServices",
  },
  win32: {
    camera: "ms-settings:privacy-webcam",
    microphone: "ms-settings:privacy-microphone",
    geolocation: "ms-settings:privacy-location",
  },
};

export const make = (host: {
  readonly platform: NodeJS.Platform;
  readonly openExternal: (url: string) => Promise<void>;
  readonly systemPreferences: Pick<
    typeof systemPreferences,
    "askForMediaAccess" | "getMediaAccessStatus"
  >;
  /** Loaded with the first page that asks for the location. */
  readonly loadLocation: () => NativeLocation;
}): ElectronPrivacy["Service"] => {
  const device = (name: BrowserPageDevice) => ({
    status: () => host.systemPreferences.getMediaAccessStatus(name),
    ask: (): Promise<unknown> => host.systemPreferences.askForMediaAccess(name),
  });
  const mac = {
    camera: device("camera"),
    microphone: device("microphone"),
    geolocation: {
      status: () => host.loadLocation().authorizationStatus(),
      ask: () => host.loadLocation().requestAuthorization(),
    },
  } satisfies Record<SystemPermission, ReturnType<typeof device>>;
  const access = (permission: SystemPermission): SystemAccess => {
    if (host.platform !== "darwin") return "unknown";
    try {
      return mac[permission].status();
    } catch {
      // Asking fails as well then, and says why.
      return "not-determined";
    }
  };
  return ElectronPrivacy.of({
    access,
    requestAccess: (permission) =>
      Effect.gen(function* () {
        const held = access(permission);
        if (held !== "not-determined") return held;
        // What the system keeps is the answer: an app without the right to ask is told no, and
        // nothing is kept.
        yield* Effect.tryPromise(() => mac[permission].ask()).pipe(
          Effect.catch(({ cause }) =>
            Effect.logWarning("The system could not ask its person", { permission, cause }),
          ),
        );
        return access(permission);
      }),
    openSettings: (permission) => {
      const settings = PRIVACY_SETTINGS[host.platform]?.[permission];
      if (!settings) return Effect.void;
      return Effect.tryPromise({
        try: () => host.openExternal(settings),
        catch: (cause) => new ElectronPrivacyError({ operation: "open-privacy-settings", cause }),
      });
    },
  });
};

export const live: Layer.Layer<ElectronPrivacy, never, MainConfig> = Layer.effect(
  ElectronPrivacy,
  Effect.gen(function* () {
    const config = yield* MainConfig;
    return make({
      platform: process.platform,
      openExternal: (url) => shell.openExternal(url),
      systemPreferences,
      loadLocation: () => loadNativeBridge<NativeLocation>("location", config),
    });
  }),
);
