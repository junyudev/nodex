import {
  createCommandKeymapState,
  matchesKeyboardEventToAccelerator,
  type KeyboardShortcutEventLike,
} from "../../shared/command-keybindings";
import { resolveCodexRendererCommandPlatform } from "@/lib/codex-window-runtime";

const NAMED_KEYS: Readonly<Record<string, readonly [key: string, code: string, keyCode: number]>> =
  {
    Up: ["ArrowUp", "ArrowUp", 38],
    Down: ["ArrowDown", "ArrowDown", 40],
    Left: ["ArrowLeft", "ArrowLeft", 37],
    Right: ["ArrowRight", "ArrowRight", 39],
    Enter: ["Enter", "Enter", 13],
    Tab: ["Tab", "Tab", 9],
    "[": ["[", "BracketLeft", 219],
    "]": ["]", "BracketRight", 221],
    ",": [",", "Comma", 188],
    ".": [".", "Period", 190],
    "/": ["/", "Slash", 191],
    "\\": ["\\", "Backslash", 220],
    "-": ["-", "Minus", 189],
    "=": ["=", "Equal", 187],
    "`": ["`", "Backquote", 192],
  };

/** The keydown a keyboard sends for a chord such as `CmdOrCtrl+Shift+B` on this computer. */
export function keydownForChord(
  chord: string,
  platform = resolveCodexRendererCommandPlatform(),
): KeyboardEventInit & KeyboardShortcutEventLike {
  const parts = chord.split("+");
  const name = parts.pop() ?? "";
  const shiftKey = parts.includes("Shift");
  const [key, code, keyCode] =
    NAMED_KEYS[name] ??
    (/^\d$/u.test(name)
      ? [name, `Digit${name}`, name.charCodeAt(0)]
      : [shiftKey ? name : name.toLowerCase(), `Key${name}`, name.charCodeAt(0)]);
  const init = {
    key,
    code,
    keyCode,
    shiftKey,
    altKey: parts.includes("Alt"),
    metaKey: platform === "macOS" && parts.includes("CmdOrCtrl"),
    ctrlKey: parts.includes("Ctrl") || (platform !== "macOS" && parts.includes("CmdOrCtrl")),
    bubbles: true,
    cancelable: true,
  };
  if (!matchesKeyboardEventToAccelerator(init, chord, platform)) {
    throw new Error(`No keydown is known for ${chord}`);
  }
  return init;
}

/**
 * Presses every chord the workbench answers to by default, and returns the ones the surface kept
 * for itself. `prepare` runs before each, because a chord the surface keeps can change it.
 */
export function pressWorkbenchChords(surface: HTMLElement, prepare: () => void): string[] {
  const chords = createCommandKeymapState({}, resolveCodexRendererCommandPlatform())
    .entries.filter((entry) => !entry.keyboardActionPolicy.onlyInPage)
    .flatMap((entry) => entry.keybindings.map((binding) => binding.key ?? ""))
    .filter((key) => /^(?:\w+\+)+(?!Mouse)\S+$/u.test(key) && !/^F\d/u.test(key));
  return [...new Set(chords)].filter((chord) => {
    prepare();
    return !surface.dispatchEvent(new KeyboardEvent("keydown", keydownForChord(chord)));
  });
}
