import {
  matchesKeyboardEventToAccelerator,
  type KeyboardShortcutEventLike,
} from "../../shared/command-keybindings";
import type { RuntimePlatform } from "../../shared/runtime-platform";
import { isModifierKey } from "./keyboard-action-runtime";

/** What a Canvas does whether or not something in it is selected. */
const CANVAS_CHORDS = [
  "CmdOrCtrl+A",
  "CmdOrCtrl+X",
  "CmdOrCtrl+V",
  "CmdOrCtrl+Shift+V",
  "CmdOrCtrl+Backspace",
  "CmdOrCtrl+Delete",
  "CmdOrCtrl+Z",
  "CmdOrCtrl+Shift+Z",
  "CmdOrCtrl+Y",
  "CmdOrCtrl+F",
  "CmdOrCtrl+S",
  "CmdOrCtrl+Shift+E",
  "CmdOrCtrl+=",
  "CmdOrCtrl+Shift+=",
  "CmdOrCtrl+-",
  "CmdOrCtrl+0",
  "CmdOrCtrl+'",
];

/** What it does to the selected shapes. */
const CANVAS_SELECTION_CHORDS = [
  "CmdOrCtrl+C",
  "CmdOrCtrl+D",
  "CmdOrCtrl+G",
  "CmdOrCtrl+Shift+G",
  "CmdOrCtrl+Alt+C",
  "CmdOrCtrl+Alt+V",
  "CmdOrCtrl+Shift+L",
  "CmdOrCtrl+Shift+,",
  "CmdOrCtrl+Shift+.",
  "CmdOrCtrl+[",
  "CmdOrCtrl+]",
  "CmdOrCtrl+Shift+[",
  "CmdOrCtrl+Shift+]",
  "CmdOrCtrl+Alt+[",
  "CmdOrCtrl+Alt+]",
  "CmdOrCtrl+Enter",
  ...["Up", "Down", "Left", "Right"].flatMap((key) => [
    `CmdOrCtrl+${key}`,
    `CmdOrCtrl+Shift+${key}`,
  ]),
];

/** What it does to a single selected shape: edit its link. */
const CANVAS_SINGLE_SHAPE_CHORDS = ["CmdOrCtrl+K"];

/**
 * Whether a Canvas has no use for a chord, so the app may take it. The drawing engine reads its
 * keys loosely: it swallows a link chord with nothing to link, and takes any chord with an arrow,
 * a zero or a Z in it. Keys without Command or Control pick its tools and always stay in it.
 */
export function canvasYieldsShortcut(
  event: KeyboardShortcutEventLike,
  platform: RuntimePlatform,
  selectedShapes: number,
): boolean {
  if ((!event.metaKey && !event.ctrlKey) || isModifierKey(event.key)) return false;
  const kept = [
    ...CANVAS_CHORDS,
    ...(selectedShapes > 0 ? CANVAS_SELECTION_CHORDS : []),
    ...(selectedShapes === 1 ? CANVAS_SINGLE_SHAPE_CHORDS : []),
  ];
  return !kept.some((chord) => matchesKeyboardEventToAccelerator(event, chord, platform));
}
