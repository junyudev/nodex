import { MicIcon } from "@/components/shared/icons";
import { MediaVolumeIcon, MediaVolumeMutedIcon } from "@/components/shared/icons/file-viewer-icons";
import { Video } from "@/components/shared/icons/generic-icons";
import { defineMessages, type IntlShape } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { BrowserSidebarTabSnapshot } from "../../../shared/browser-sidebar";
import { BROWSER_PAGE_DEVICES } from "../../../shared/browser/browser-permissions";
import { invokeBrowserSidebarCommand } from "./browser-sidebar-commands";

/** What a page does that reaches its person: it can be heard, or sees or hears them. */
export type BrowserPageActivity = Pick<
  BrowserSidebarTabSnapshot,
  "audible" | "audioMuted" | "devicesInUse"
>;

const messages = defineMessages({
  camera: { id: "browser.pageActivity.camera", defaultMessage: "Using the camera" },
  microphone: { id: "browser.pageActivity.microphone", defaultMessage: "Using the microphone" },
  cameraAndMicrophone: {
    id: "browser.pageActivity.cameraAndMicrophone",
    defaultMessage: "Using the camera and microphone",
  },
  playing: { id: "browser.pageActivity.playing", defaultMessage: "Playing audio" },
  muted: { id: "browser.pageActivity.muted", defaultMessage: "Muted" },
  mute: { id: "browser.pageActivity.mute", defaultMessage: "Mute tab" },
  unmute: { id: "browser.pageActivity.unmute", defaultMessage: "Unmute tab" },
});

export function describeBrowserPageDevices(
  { devicesInUse = [] }: BrowserPageActivity,
  intl: IntlShape,
): string | null {
  const [device, ...others] = devicesInUse;
  if (!device) return null;
  return intl.formatMessage(others.length > 0 ? messages.cameraAndMicrophone : messages[device]);
}

/** Everything the page does, or null while it does nothing its person needs to know. */
export function describeBrowserPageActivity(
  page: BrowserPageActivity,
  intl: IntlShape,
): string | null {
  const sound = page.audioMuted ? messages.muted : page.audible ? messages.playing : null;
  return (
    [describeBrowserPageDevices(page, intl), sound && intl.formatMessage(sound)]
      .filter(Boolean)
      .join(" · ") || null
  );
}

/** What several pages do together, for the one mark that stands for them all. */
export function combineBrowserPageActivity(
  pages: readonly BrowserPageActivity[],
): BrowserPageActivity {
  const audible = pages.some((page) => page.audible);
  return {
    audible,
    audioMuted: !audible && pages.some((page) => page.audioMuted),
    devicesInUse: BROWSER_PAGE_DEVICES.filter((device) =>
      pages.some((page) => page.devicesInUse?.includes(device)),
    ),
  };
}

/** One glyph for all of it: a page that sees or hears its person outweighs one they can hear. */
export function BrowserPageActivityIcon({
  page,
  className,
}: {
  readonly page: BrowserPageActivity;
  readonly className?: string;
}) {
  const device = page.devicesInUse?.[0];
  if (device) {
    const DeviceIcon = device === "camera" ? Video : MicIcon;
    // The brighter red: that of text looks brown on a glyph in the light appearance.
    return <DeviceIcon className={cn(className, "text-(--color-text-danger-ghost)")} />;
  }
  const SoundIcon = page.audioMuted ? MediaVolumeMutedIcon : MediaVolumeIcon;
  return <SoundIcon className={className} />;
}

/** The switch of a page's sound, named for what it does next. */
export function browserPageMuteAction(
  page: BrowserSidebarTabSnapshot | undefined,
  intl: IntlShape,
) {
  const muted = page?.audioMuted === true;
  return {
    label: intl.formatMessage(muted ? messages.unmute : messages.mute),
    onSelect: () => {
      if (!page) return;
      const { browserConversationId, browserViewScopeId, browserTabId } = page;
      void invokeBrowserSidebarCommand({
        type: "set-audio-muted",
        browserConversationId,
        browserViewScopeId,
        browserTabId,
        muted: !muted,
      });
    },
  };
}
