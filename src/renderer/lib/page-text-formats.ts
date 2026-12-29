import {
  matchesKeyboardEventToAccelerator,
  type KeyboardShortcutEventLike,
} from "../../shared/command-keybindings";
import type { RuntimePlatform } from "../../shared/runtime-platform";

/** The formats text takes in a Page's title and body, each on the one chord it answers to. */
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

/** Those a message has too, on the same chords. Its Markdown says nothing for an underline. */
export const MESSAGE_TEXT_FORMATS = ["bold", "italic", "strike", "code"] as const;

/**
 * Whether this key asks for one of `formats`, and which. Only the exact chord counts: the same
 * letter with Shift or Option held belongs to the workbench.
 */
export function readPageTextFormat<Format extends PageTextFormat = PageTextFormat>(
  event: KeyboardShortcutEventLike,
  platform: RuntimePlatform,
  formats: readonly Format[] = PAGE_TEXT_FORMATS as readonly Format[],
): Format | null {
  if (!event.metaKey && !event.ctrlKey) return null;
  return (
    formats.find((format) =>
      matchesKeyboardEventToAccelerator(event, PAGE_TEXT_FORMAT_SHORTCUTS[format], platform),
    ) ?? null
  );
}
