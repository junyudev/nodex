import type { SystemPermission } from "../src/shared/browser/browser-permissions";
import type { AppLocale } from "../src/shared/i18n/locales";

/**
 * What macOS wants of the signed app before it asks a person for something of theirs: the right to
 * use it, and a purpose to show with the question. An app without them is refused as if its person
 * had said no, so everything of the kind that the Browser can give a page is listed with both.
 */
export const MAC_PRIVACY_RIGHTS = {
  camera: {
    entitlement: "com.apple.security.device.camera",
    purpose: "NSCameraUsageDescription",
  },
  microphone: {
    entitlement: "com.apple.security.device.audio-input",
    purpose: "NSMicrophoneUsageDescription",
  },
  geolocation: {
    entitlement: "com.apple.security.personal-information.location",
    purpose: "NSLocationUsageDescription",
  },
} as const satisfies Record<
  SystemPermission,
  { readonly entitlement: string; readonly purpose: string }
>;

/** The macOS languages in which people read each translation of Nodex, and of these purposes. */
export const MAC_LANGUAGES = {
  "zh-CN": ["zh_CN", "zh_TW"],
} as const satisfies Record<Exclude<AppLocale, "en-US">, readonly string[]>;
