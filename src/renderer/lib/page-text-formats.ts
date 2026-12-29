import {
  matchesKeyboardEventToAccelerator,
  type KeyboardShortcutEventLike,
} from "../../shared/command-keybindings";
import type { RuntimePlatform } from "../../shared/runtime-platform";

/** The formats a Page's title and body share, each on the one chord it answers to in both. */
export const PAGE_TEXT_FORMAT_SHORTCUTS = {
  bold: "CmdOrCtrl+B",
  italic: "CmdOrCtrl+I",
  underline: "CmdOrCtrl+U",
  strike: "CmdOrCtrl+Shift+X",
  code: "CmdOrCtrl+E",
} as const;

/** Links the selected text in a Page's body. */
export const PAGE_LINK_SHORTCUT = "CmdOrCtrl+K";
export const PAGE_EQUATION_SHORTCUT = "CmdOrCtrl+Shift+E";

export type PageTextFormat = keyof typeof PAGE_TEXT_FORMAT_SHORTCUTS;

export const PAGE_TEXT_FORMATS = Object.keys(
  PAGE_TEXT_FORMAT_SHORTCUTS,
) as readonly PageTextFormat[];

/**
 * Whether this key asks for one of `formats`, and which. Only the exact chord counts: the same
 * letter with Shift or Option held belongs to the workbench.
 */
export function readPageTextFormat(
  event: KeyboardShortcutEventLike,
  platform: RuntimePlatform,
  formats: readonly PageTextFormat[] = PAGE_TEXT_FORMATS,
): PageTextFormat | null {
  if (!event.metaKey && !event.ctrlKey) return null;
  return (
    formats.find((format) =>
      matchesKeyboardEventToAccelerator(event, PAGE_TEXT_FORMAT_SHORTCUTS[format], platform),
    ) ?? null
  );
}
