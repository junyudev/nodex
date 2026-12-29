import type { BrowserPageDevice } from "../src/shared/browser/browser-permissions";
import type { AppLocale } from "../src/shared/i18n/locales";

/**
 * What macOS wants of the signed app before it asks a person about a device: the right to use it,
 * and a purpose to show with the question. An app without them is refused as if its person had
 * said no, so every device the Browser can hand to a page is listed here with both.
 */
export const MAC_DEVICE_RIGHTS = {
  camera: {
    entitlement: "com.apple.security.device.camera",
    purpose: "NSCameraUsageDescription",
  },
  microphone: {
    entitlement: "com.apple.security.device.audio-input",
    purpose: "NSMicrophoneUsageDescription",
  },
} as const satisfies Record<
  BrowserPageDevice,
  { readonly entitlement: string; readonly purpose: string }
>;

/** The macOS languages in which people read each translation of Nodex, and of these purposes. */
export const MAC_LANGUAGES = {
  "zh-CN": ["zh_CN", "zh_TW"],
} as const satisfies Record<Exclude<AppLocale, "en-US">, readonly string[]>;
