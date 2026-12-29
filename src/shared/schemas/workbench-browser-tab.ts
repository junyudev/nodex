import { z } from "zod";
import { BrowserDeviceToolbarSchema } from "../browser/browser-schemas";
import {
  clampBrowserPageSize,
  DEFAULT_BROWSER_DEVICE_TOOLBAR,
  RESPONSIVE_PRESET_ID,
  type BrowserDeviceToolbar,
} from "../browser/browser-page-viewport";

const LegacySizeSchema = z.object({ width: z.number().finite(), height: z.number().finite() });
const LegacyDeviceToolbarStateSchema = z.object({
  responsiveViewportSize: LegacySizeSchema.nullable(),
  toolbarState: LegacySizeSchema.extend({
    isEnabled: z.boolean(),
    presetId: z.string().min(1).max(512),
  }),
});

function readLegacyDeviceToolbar(visible: unknown, state: unknown): BrowserDeviceToolbar {
  const { data } = LegacyDeviceToolbarStateSchema.safeParse(state);
  if (!data) return { ...DEFAULT_BROWSER_DEVICE_TOOLBAR, visible: visible === true };
  const { isEnabled, presetId, ...size } = data.toolbarState;
  return {
    visible: isEnabled,
    presetId,
    size: clampBrowserPageSize(
      (presetId === RESPONSIVE_PRESET_ID && data.responsiveViewportSize) || size,
    ),
  };
}

function migrateDeviceToolbar(value: unknown): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
  if (!("deviceToolbarVisible" in value) && !("deviceToolbarState" in value)) return value;
  const { deviceToolbarVisible, deviceToolbarState, ...config } = value as Record<string, unknown>;
  return {
    deviceToolbar: readLegacyDeviceToolbar(deviceToolbarVisible, deviceToolbarState),
    ...config,
  };
}

/** What a stored Browser tab keeps of its page. Every layout version stores tabs through this. */
export const storedBrowserTabConfigSchema = <Shape extends z.ZodRawShape>(shape: Shape) =>
  z.preprocess(
    migrateDeviceToolbar,
    z.object({ ...shape, deviceToolbar: BrowserDeviceToolbarSchema.optional() }).strict(),
  );
