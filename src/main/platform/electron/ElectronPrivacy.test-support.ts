import type { SystemPermission } from "../../../shared/browser/browser-permissions";
import { make, type SystemAccess } from "./ElectronPrivacy";

type Access = Partial<Record<SystemPermission, Exclude<SystemAccess, "unknown">>>;

/** The real owner of system access, on a system whose person answers each question as told. */
export const makeTestPrivacy = ({
  access = {},
  answers = {},
  platform = "darwin",
}: {
  /** What the system holds before anyone is asked; a permission not named here is granted. */
  readonly access?: Access;
  /** What it holds once its person has been asked. */
  readonly answers?: Access;
  readonly platform?: NodeJS.Platform;
} = {}) => {
  const held = {
    camera: "granted",
    microphone: "granted",
    geolocation: "granted",
    ...access,
  } satisfies Access;
  const asked: SystemPermission[] = [];
  const openedSettings: string[] = [];
  const ask = (permission: SystemPermission) => {
    asked.push(permission);
    held[permission] = answers[permission] ?? held[permission];
  };
  const privacy = make({
    platform,
    openExternal: async (url) => void openedSettings.push(url),
    systemPreferences: {
      getMediaAccessStatus: (device) => (device === "screen" ? "unknown" : held[device]),
      askForMediaAccess: async (device) => {
        ask(device);
        // The answer is what the system holds, so nothing may rely on this.
        return false;
      },
    },
    loadLocation: () => ({
      authorizationStatus: () => held.geolocation,
      requestAuthorization: async () => ask("geolocation"),
    }),
  });
  return { asked, openedSettings, privacy };
};
