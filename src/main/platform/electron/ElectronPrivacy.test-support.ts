import type { BrowserPageDevice } from "../../../shared/browser/browser-permissions";
import { type DeviceAccess, make } from "./ElectronPrivacy";

type Access = Partial<Record<BrowserPageDevice, DeviceAccess>>;

/** The real device owner on a system whose person answers each question as told. */
export const makeTestPrivacy = ({
  access = {},
  answers = {},
  platform = "darwin",
}: {
  /** What the system holds before anyone is asked; a device not named here is granted. */
  readonly access?: Access;
  /** What it holds once its person has been asked. */
  readonly answers?: Access;
  readonly platform?: NodeJS.Platform;
} = {}) => {
  const held = { camera: "granted", microphone: "granted", ...access } satisfies Access;
  const asked: BrowserPageDevice[] = [];
  const openedSettings: string[] = [];
  const privacy = make({
    platform,
    openExternal: async (url) => void openedSettings.push(url),
    systemPreferences: {
      getMediaAccessStatus: (device) => (device === "screen" ? "unknown" : held[device]),
      askForMediaAccess: async (device) => {
        asked.push(device);
        held[device] = answers[device] ?? held[device];
        // The answer is what the system holds, so nothing may rely on this.
        return false;
      },
    },
  });
  return { asked, openedSettings, privacy };
};
