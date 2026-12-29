import { defineMessages, type MessageDescriptor } from "../i18n/messages";

/** A page's layout size, in the pixels the page itself counts at 100 % zoom. */
export interface BrowserPageSize {
  readonly width: number;
  readonly height: number;
}

/** The size a page is held at, whatever room its panel has for it. */
export interface BrowserPageViewport extends BrowserPageSize {
  /** The page behaves as on a phone or tablet: a touch screen and a mobile viewport. */
  readonly mobile: boolean;
}

/** The size a person tries a page at. */
export interface BrowserDeviceToolbar {
  readonly visible: boolean;
  /** The device the size belongs to, or `RESPONSIVE_PRESET_ID` for a size of the person's own. */
  readonly presetId: string;
  /** Null fills the panel. */
  readonly size: BrowserPageSize | null;
}

export interface BrowserDevicePreset extends BrowserPageSize {
  readonly id: string;
  readonly label: string;
  readonly mobile?: true;
}

export const BROWSER_PAGE_MIN_WIDTH = 240;
export const BROWSER_PAGE_MIN_HEIGHT = 160;
export const BROWSER_PAGE_MAX_DIMENSION = 4_096;

/** The size of a page that no place has shown yet, such as one an Agent opens in the background. */
export const DEFAULT_BROWSER_PAGE_SIZE: BrowserPageSize = { width: 1_280, height: 720 };

export const RESPONSIVE_PRESET_ID = "responsive";

export const DEFAULT_BROWSER_DEVICE_TOOLBAR: BrowserDeviceToolbar = {
  visible: false,
  presetId: RESPONSIVE_PRESET_ID,
  size: { width: 390, height: 844 },
};

export const BROWSER_DEVICE_PRESETS: readonly BrowserDevicePreset[] = [
  { id: "4k", label: "4K", width: 2560, height: 1440 },
  { id: "laptop-l", label: "Laptop L", width: 1440, height: 900 },
  { id: "laptop", label: "Laptop", width: 1024, height: 768 },
  { id: "surface-pro-7", label: "Surface Pro 7", width: 912, height: 1368, mobile: true },
  { id: "ipad-air", label: "iPad Air", width: 820, height: 1180, mobile: true },
  { id: "ipad-mini", label: "iPad Mini", width: 768, height: 1024, mobile: true },
  { id: "surface-duo", label: "Surface Duo", width: 540, height: 720, mobile: true },
  { id: "iphone-15-pro-max", label: "iPhone 15 Pro Max", width: 430, height: 932, mobile: true },
  { id: "pixel-8", label: "Pixel 8", width: 412, height: 915, mobile: true },
  { id: "iphone-15-pro", label: "iPhone 15 Pro", width: 393, height: 852, mobile: true },
  {
    id: "samsung-galaxy-s24-ultra",
    label: "Samsung Galaxy S24 Ultra",
    width: 384,
    height: 824,
    mobile: true,
  },
  { id: "iphone-se", label: "iPhone SE", width: 375, height: 667, mobile: true },
];

export const BROWSER_DEVICE_LABEL_MESSAGES: Readonly<Partial<Record<string, MessageDescriptor>>> =
  defineMessages({
    responsive: {
      id: "shared.browserSidebar.responsive",
      defaultMessage: "Responsive",
      description: "Device preview whose size the person sets, by typing it or dragging its edges",
    },
    "laptop-l": { id: "shared.browserSidebar.laptopLarge", defaultMessage: "Laptop L" },
    laptop: { id: "shared.browserSidebar.laptop", defaultMessage: "Laptop" },
  });

const clamp = (value: number, minimum: number): number =>
  Math.min(BROWSER_PAGE_MAX_DIMENSION, Math.max(minimum, Math.round(value)));

/** The nearest size a page can be held at. */
export function clampBrowserPageSize({ width, height }: BrowserPageSize): BrowserPageSize {
  return {
    width: clamp(width, BROWSER_PAGE_MIN_WIDTH),
    height: clamp(height, BROWSER_PAGE_MIN_HEIGHT),
  };
}

/**
 * What sizes a page now: its person's device toolbar, or a size its Agent asked for. The Agent's
 * shows in the toolbar like any other, and ends when the Agent lets go of the page.
 */
export function effectiveBrowserDeviceToolbar(
  own: BrowserDeviceToolbar,
  agentSize: BrowserPageSize | null | undefined,
): BrowserDeviceToolbar {
  return agentSize ? { visible: true, presetId: RESPONSIVE_PRESET_ID, size: agentSize } : own;
}

/** The size a page is held at, or null while it takes the size of the place it is shown in. */
export function resolveBrowserPageViewport(
  deviceToolbar: BrowserDeviceToolbar,
): BrowserPageViewport | null {
  if (!deviceToolbar.visible || !deviceToolbar.size) return null;
  const preset = BROWSER_DEVICE_PRESETS.find(({ id }) => id === deviceToolbar.presetId);
  return { ...deviceToolbar.size, mobile: preset?.mobile === true };
}
