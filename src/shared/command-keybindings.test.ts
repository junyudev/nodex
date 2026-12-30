import { describe, expect, test } from "vite-plus/test";
import {
  applyCommandKeybindingUpdate,
  CODEX_COMMAND_REGISTRY,
  commandDescriptionMessage,
  commandTitleMessage,
  compileMacNativeHotkey,
  validateGlobalDictationShortcut,
  createKeyboardLayoutSnapshot,
  createCommandKeymapState,
  findCommandKeybindingConflict,
  formatAcceleratorAriaKeyShortcut,
  formatAcceleratorLabel,
  formatCommandShortcutLabel,
  getPrimaryCommandAccelerator,
  keyboardEventToAccelerator,
  keyPressForAccelerator,
  matchKeyboardShortcutSequence,
  matchesKeyboardEventToCommand,
  matchesKeyboardEventToAccelerator,
  matchesMouseEventToCommand,
  normalizeAccelerator,
  normalizeCommandKeybindingOverrides,
  NEXT_PANEL_TAB_COMMAND_ID,
  PREVIOUS_PANEL_TAB_COMMAND_ID,
  resolveCommandShortcutPresentation,
  toElectronAccelerator,
  type KeyboardShortcutEventLike,
} from "./command-keybindings";
import { resolveRuntimePlatform } from "./runtime-platform";

import { TOGGLE_FULL_VIEW_COMMAND_ID } from "./workbench-commands";

function keyboardEvent(
  key: string,
  overrides: Partial<KeyboardShortcutEventLike> = {},
): KeyboardShortcutEventLike {
  return {
    key,
    code: overrides.code ?? "",
    metaKey: overrides.metaKey ?? false,
    ctrlKey: overrides.ctrlKey ?? false,
    altKey: overrides.altKey ?? false,
    shiftKey: overrides.shiftKey ?? false,
  };
}

describe("command keybindings", () => {
  test.each(CODEX_COMMAND_REGISTRY)("has matching display messages for $id", (entry) => {
    // Pass different fallback copy so a missing descriptor cannot pass the test.
    expect(commandTitleMessage({ id: entry.id, title: "" })).toMatchObject({
      id: `command.${entry.id}.title`,
      defaultMessage: entry.title,
    });
    expect(commandDescriptionMessage({ id: entry.id, description: "" })).toMatchObject({
      id: `command.${entry.id}.description`,
      defaultMessage: entry.description,
    });
  });

  test.each(["macOS", "windows", "linux"] as const)(
    "the press each %s shortcut stands for is recognized as that shortcut",
    (platform) => {
      const shortcuts = [
        ...createCommandKeymapState({}, platform).entries.flatMap((entry) =>
          entry.keybindings.map((binding) => binding.key ?? ""),
        ),
        "CmdOrCtrl+Plus",
      ].filter((key) => key && !key.includes(" ") && !key.startsWith("Mouse"));
      expect(shortcuts.length).toBeGreaterThan(50);
      for (const shortcut of shortcuts) {
        const press = keyPressForAccelerator(shortcut, platform);
        expect(press, shortcut).not.toBeNull();
        expect(matchesKeyboardEventToAccelerator(press!, shortcut, platform), shortcut).toBe(true);
      }
      expect(keyPressForAccelerator("G P", platform)).toBeNull();
    },
  );

  test("formats the fixed block activation shortcut for each platform", () => {
    expect(formatAcceleratorLabel("CmdOrCtrl+Enter", "macOS")).toBe("⌘⏎");
    expect(formatAcceleratorLabel("CmdOrCtrl+Enter", "windows")).toBe("Ctrl+Enter");
    expect(formatAcceleratorLabel("CmdOrCtrl+Enter", "linux")).toBe("Ctrl+Enter");
  });

  test("preserves Windows global modifier spelling through admission and storage", () => {
    for (const key of ["Meta+K", "CommandOrControl+K", "Super+K"]) {
      expect(() =>
        applyCommandKeybindingUpdate(
          {},
          "globalDictationHold",
          { type: "set", keybinding: { key } },
          "windows",
        ),
      ).toThrow();
      expect(
        normalizeCommandKeybindingOverrides({ globalDictationHold: [key] }, "windows"),
      ).toEqual({});
    }
    const updated = applyCommandKeybindingUpdate(
      {},
      "globalDictationHold",
      { type: "set", keybinding: { key: "Super+Shift+K" } },
      "windows",
    );
    const restored = normalizeCommandKeybindingOverrides(updated, "windows");
    expect(restored.globalDictationHold).toEqual(["Super+Shift+K"]);
    expect(
      createCommandKeymapState(restored, "windows").entries.find(
        (entry) => entry.id === "globalDictationHold",
      )?.keybindings,
    ).toEqual([{ key: "Super+Shift+K" }]);
    expect(
      applyCommandKeybindingUpdate(
        {},
        "toggleSidebar",
        { type: "set", keybinding: { key: "Meta+K" } },
        "windows",
      ).toggleSidebar,
    ).toEqual(["Command+K"]);
  });

  test("formats platform labels and normalizes CmdOrCtrl accelerators", () => {
    expect(normalizeAccelerator("CommandOrControl+Alt+r")).toBe("CmdOrCtrl+Alt+R");
    expect(formatAcceleratorLabel("CmdOrCtrl+Alt+R", "macOS")).toBe("⌥⌘R");
    expect(formatAcceleratorLabel("CmdOrCtrl+Alt+R", "windows")).toBe("Ctrl+Alt+R");
    expect(formatAcceleratorAriaKeyShortcut("CmdOrCtrl+Alt+R", "macOS")).toBe("Meta+Alt+R");
    expect(formatAcceleratorAriaKeyShortcut("Ctrl+Shift+M", "macOS")).toBe("Control+Shift+M");
    expect(formatAcceleratorLabel("LeftControl", "macOS")).toBe("Left ⌃");
    expect(formatAcceleratorLabel("DoubleOption", "macOS")).toBe("⌥ + ⌥");
    expect(formatAcceleratorLabel("RightCommand", "windows")).toBe("Right Win");
  });

  test.each([
    ["CmdOrCtrl+Alt+R", "⌥⌘R"],
    ["Alt+CmdOrCtrl+R", "⌥⌘R"],
    ["CmdOrCtrl+Shift+A", "⇧⌘A"],
    ["CmdOrCtrl+Shift+F", "⇧⌘F"],
    ["Command+Ctrl+L", "⌃⌘L"],
    ["Shift+Alt+F", "⌥⇧F"],
    ["Command+Shift+Alt+Ctrl+F", "⌃⌥⇧⌘F"],
    ["Shift+Option+Control+Meta+F", "⌃⌥⇧⌘F"],
    ["Ctrl+Alt+Shift+CmdOrCtrl+F", "⌃⌥⇧⌘F"],
    ["Shift+Command", "⇧⌘"],
    ["CmdOrCtrl+Shift+Left", "⇧⌘←"],
    ["CmdOrCtrl+Alt+K CmdOrCtrl+Shift+F", "⌥⌘K ⇧⌘F"],
  ])("formats %s with canonical macOS modifier order", (accelerator, label) => {
    expect(formatAcceleratorLabel(accelerator, "macOS")).toBe(label);
  });

  test.each([
    ["CmdOrCtrl+Shift+F", "Ctrl+Shift+F"],
    ["Shift+Ctrl+F", "Ctrl+Shift+F"],
    ["CmdOrCtrl+Alt+R", "Ctrl+Alt+R"],
    ["Command+Shift+Alt+Ctrl+F", "Win+Ctrl+Alt+Shift+F"],
  ])("preserves non-mac modifier labels for %s", (accelerator, label) => {
    expect(formatAcceleratorLabel(accelerator, "windows")).toBe(label);
    expect(formatAcceleratorLabel(accelerator, "linux")).toBe(label.replace("Win", "Meta"));
  });

  test("projects command shortcuts for visible and assistive labels", () => {
    const defaultState = createCommandKeymapState({}, "macOS");
    const customState = createCommandKeymapState(
      {
        openModelPicker: ["CmdOrCtrl+Alt+M"],
      },
      "macOS",
    );
    const unassignedState = createCommandKeymapState(
      {
        openModelPicker: [],
      },
      "macOS",
    );

    expect(resolveCommandShortcutPresentation(defaultState, "openModelPicker")).toEqual({
      label: "⌃⇧M",
      ariaKeyShortcuts: "Control+Shift+M",
    });
    expect(resolveCommandShortcutPresentation(customState, "openModelPicker")).toEqual({
      label: "⌥⌘M",
      ariaKeyShortcuts: "Meta+Alt+M",
    });
    expect(resolveCommandShortcutPresentation(unassignedState, "openModelPicker")).toBeNull();
  });

  test.each(["macOS", "windows", "linux"] as const)(
    "reserves a conflict-free full-view default on %s",
    (platform) => {
      const state = createCommandKeymapState({}, platform);
      expect(getPrimaryCommandAccelerator(state, TOGGLE_FULL_VIEW_COMMAND_ID)).toBe(
        "CmdOrCtrl+Shift+F",
      );
      expect(
        findCommandKeybindingConflict(state, TOGGLE_FULL_VIEW_COMMAND_ID, "CmdOrCtrl+Shift+F"),
      ).toBeNull();
      expect(
        matchesKeyboardEventToCommand(
          keyboardEvent("F", {
            code: "KeyF",
            metaKey: platform === "macOS",
            ctrlKey: platform !== "macOS",
            shiftKey: true,
          }),
          state,
          TOGGLE_FULL_VIEW_COMMAND_ID,
        ),
      ).toBe(true);
      expect(
        findCommandKeybindingConflict(state, "findInThread", "CmdOrCtrl+Shift+F")?.commandId,
      ).toBe(TOGGLE_FULL_VIEW_COMMAND_ID);
      expect(() =>
        applyCommandKeybindingUpdate(
          {},
          "findInThread",
          { type: "set", keybinding: { key: "CmdOrCtrl+Shift+F" } },
          platform,
        ),
      ).toThrow();
    },
  );

  test("matches CmdOrCtrl keyboard events by platform", () => {
    const macState = createCommandKeymapState({}, "macOS");
    const windowsState = createCommandKeymapState({}, "windows");

    expect(
      matchesKeyboardEventToCommand(
        keyboardEvent("b", { metaKey: true }),
        macState,
        "toggleSidebar",
      ),
    ).toBe(true);
    expect(
      matchesKeyboardEventToCommand(
        keyboardEvent("b", { ctrlKey: true }),
        windowsState,
        "toggleSidebar",
      ),
    ).toBe(true);
    expect(
      matchesKeyboardEventToCommand(
        keyboardEvent("b", { ctrlKey: true }),
        macState,
        "toggleSidebar",
      ),
    ).toBe(false);
  });

  test("matches physical Control literals on every platform", () => {
    const controlM = keyboardEvent("m", { ctrlKey: true });

    for (const platform of ["macOS", "windows", "linux"] as const) {
      expect(
        matchesKeyboardEventToCommand(
          controlM,
          createCommandKeymapState({}, platform),
          "composerDictationHold",
        ),
      ).toBe(true);
    }

    expect(
      matchesKeyboardEventToCommand(
        keyboardEvent("m", { metaKey: true }),
        createCommandKeymapState({}, "macOS"),
        "composerDictationHold",
      ),
    ).toBe(false);
  });

  test("does not restore fallback labels for explicitly unassigned commands", () => {
    const state = createCommandKeymapState({ toggleBottomPanel: [] }, "macOS");
    const runtimeFallback = resolveRuntimePlatform() === "macOS" ? "⌘J" : "Ctrl+J";

    expect(formatCommandShortcutLabel(state, "toggleBottomPanel", "CmdOrCtrl+J")).toBeUndefined();
    expect(formatCommandShortcutLabel(undefined, "toggleBottomPanel", "CmdOrCtrl+J")).toBe(
      runtimeFallback,
    );
  });

  test("keeps close-tab and close-window defaults distinct", () => {
    const macState = createCommandKeymapState({}, "macOS");

    expect(getPrimaryCommandAccelerator(macState, PREVIOUS_PANEL_TAB_COMMAND_ID)).toBe(
      "CmdOrCtrl+Shift+[",
    );
    expect(getPrimaryCommandAccelerator(macState, NEXT_PANEL_TAB_COMMAND_ID)).toBe(
      "CmdOrCtrl+Shift+]",
    );
    expect(
      toElectronAccelerator(getPrimaryCommandAccelerator(macState, NEXT_PANEL_TAB_COMMAND_ID)),
    ).toBe("CommandOrControl+Shift+]");
    expect(getPrimaryCommandAccelerator(macState, "closeTab")).toBe("CmdOrCtrl+W");
    expect(getPrimaryCommandAccelerator(macState, "closeWindow")).toBe("CmdOrCtrl+Shift+W");
    expect(toElectronAccelerator(getPrimaryCommandAccelerator(macState, "closeWindow"))).toBe(
      "CommandOrControl+Shift+W",
    );
    expect(formatAcceleratorLabel("CmdOrCtrl+Shift+W", "macOS")).toBe("⇧⌘W");
    expect(
      matchesKeyboardEventToCommand(keyboardEvent("w", { metaKey: true }), macState, "closeWindow"),
    ).toBe(false);
    expect(
      matchesKeyboardEventToCommand(
        keyboardEvent("w", { metaKey: true, shiftKey: true }),
        macState,
        "closeWindow",
      ),
    ).toBe(true);
  });

  test("captures keyboard events and mouse navigation bindings", () => {
    expect(
      keyboardEventToAccelerator(keyboardEvent("A", { metaKey: true, shiftKey: true }), "macOS"),
    ).toBe("CmdOrCtrl+Shift+A");
    expect(keyboardEventToAccelerator(keyboardEvent("+", { shiftKey: true }), "macOS")).toBe(
      "Shift+Plus",
    );
    expect(formatAcceleratorLabel("Shift+Plus", "macOS")).toBe("⇧+");

    const state = createCommandKeymapState({}, "macOS");
    expect(matchesMouseEventToCommand({ button: 3 }, state, "navigateBack")).toBe(true);
    expect(matchesMouseEventToCommand({ button: 4 }, state, "navigateForward")).toBe(true);
  });

  test("captures Alt chords from their physical code instead of the Option-produced character", () => {
    expect(
      keyboardEventToAccelerator(keyboardEvent("¥", { altKey: true, code: "KeyY" }), "macOS"),
    ).toBe("Alt+Y");
    expect(
      keyboardEventToAccelerator(keyboardEvent("å", { altKey: true, code: "KeyA" }), "macOS"),
    ).toBe("Alt+A");

    const dvorak = createKeyboardLayoutSnapshot(4, { KeyY: "f", KeyA: "a" });
    expect(
      keyboardEventToAccelerator(keyboardEvent("ƒ", { altKey: true, code: "KeyY" }), "macOS", {
        keyboardLayout: dvorak,
      }),
    ).toBe("Alt+F");
  });

  test("answers to the letter a layout types, or to its place on a layout in another script", () => {
    const typed = (key: string, code: string, shiftKey = false) =>
      keyboardEventToAccelerator(keyboardEvent(key, { ctrlKey: true, shiftKey, code }), "windows");
    // AZERTY swaps A and Q.
    expect(typed("a", "KeyQ")).toBe("CmdOrCtrl+A");
    expect(typed("A", "KeyQ", true)).toBe("CmdOrCtrl+Shift+A");
    expect(typed("и", "KeyB")).toBe("CmdOrCtrl+B");
    expect(typed("ㄖ", "KeyB")).toBe("CmdOrCtrl+B");
  });

  test("matches project-number shortcuts on the physical Option-layer digit", () => {
    const secondDigit = keyboardEvent("™", { code: "Digit2", metaKey: true, altKey: true });
    expect(matchesKeyboardEventToAccelerator(secondDigit, "CmdOrCtrl+Alt+2", "macOS")).toBe(true);
    expect(matchesKeyboardEventToAccelerator(secondDigit, "CmdOrCtrl+Alt+3", "macOS")).toBe(false);
    expect(
      matchesKeyboardEventToAccelerator(
        { ...secondDigit, shiftKey: true },
        "CmdOrCtrl+Alt+2",
        "macOS",
      ),
    ).toBe(false);
  });

  test("applies set append remove and reset update shapes", () => {
    const setOverrides = applyCommandKeybindingUpdate(
      {},
      "openThreadInNewWindow",
      {
        type: "set",
        keybinding: { key: "CmdOrCtrl+Alt+W" },
      },
      "macOS",
    );
    expect(JSON.stringify(setOverrides)).toBe(
      JSON.stringify({ openThreadInNewWindow: ["CmdOrCtrl+Alt+W"] }),
    );

    const appendOverrides = applyCommandKeybindingUpdate(
      {},
      "newThread",
      {
        type: "append",
        keybinding: { key: "CmdOrCtrl+Alt+Shift+N" },
      },
      "macOS",
    );
    expect(JSON.stringify(appendOverrides.newThread)).toBe(
      JSON.stringify(["CmdOrCtrl+N", "CmdOrCtrl+Shift+O", "CmdOrCtrl+Alt+Shift+N"]),
    );

    const removeOverrides = applyCommandKeybindingUpdate(
      appendOverrides,
      "newThread",
      {
        type: "remove",
        keybinding: { key: "CmdOrCtrl+N" },
      },
      "macOS",
    );
    expect(JSON.stringify(removeOverrides.newThread)).toBe(
      JSON.stringify(["CmdOrCtrl+Shift+O", "CmdOrCtrl+Alt+Shift+N"]),
    );

    const resetOverrides = applyCommandKeybindingUpdate(
      removeOverrides,
      "newThread",
      { type: "reset" },
      "macOS",
    );
    expect(Object.prototype.hasOwnProperty.call(resetOverrides, "newThread")).toBe(false);
  });

  test("detects conflicts and rejects invalid accelerators", () => {
    const state = createCommandKeymapState({}, "macOS");
    const conflict = findCommandKeybindingConflict(state, "renameThread", "CmdOrCtrl+B");
    expect(conflict?.commandId).toBe("toggleSidebar");

    let threw = false;
    try {
      applyCommandKeybindingUpdate(
        {},
        "renameThread",
        {
          type: "set",
          keybinding: { key: "CmdOrCtrl+B" },
        },
        "macOS",
      );
    } catch {
      threw = true;
    }
    expect(threw).toBe(true);
  });

  test.each([
    ["globalDictationHold", "globalDictationToggle"],
    ["globalDictationToggle", "globalDictationHold"],
  ])("rejects assigning %s's shortcut to %s", (configured, edited) => {
    const overrides = { [configured]: ["Fn"] };
    expect(
      findCommandKeybindingConflict(createCommandKeymapState(overrides, "macOS"), edited, "Fn")
        ?.commandId,
    ).toBe(configured);
    expect(() =>
      applyCommandKeybindingUpdate(
        overrides,
        edited,
        { type: "set", keybinding: { key: "Fn" } },
        "macOS",
      ),
    ).toThrow();
  });

  test("allows independent primary and single-tap dictation shortcuts", () => {
    expect(
      applyCommandKeybindingUpdate(
        { globalDictationHold: ["Fn"] },
        "globalDictationToggle",
        { type: "set", keybinding: { key: "Ctrl+Space" } },
        "macOS",
      ),
    ).toMatchObject({ globalDictationHold: ["Fn"], globalDictationToggle: ["Ctrl+Space"] });
  });

  test.each([
    { platform: "windows" as const, primary: "Ctrl+Alt+Space", single: "Alt+Ctrl+Space" },
    { platform: "windows" as const, primary: "CmdOrCtrl+Space", single: "Control+Space" },
    { platform: "macOS" as const, primary: "CmdOrCtrl+Space", single: "Command+Space" },
  ])(
    "rejects equivalent global shortcuts on $platform ($primary / $single)",
    ({ platform, primary, single }) => {
      const overrides = { globalDictationHold: [primary] };
      expect(
        findCommandKeybindingConflict(
          createCommandKeymapState(overrides, platform),
          "globalDictationToggle",
          single,
        )?.commandId,
      ).toBe("globalDictationHold");
      expect(() =>
        applyCommandKeybindingUpdate(
          overrides,
          "globalDictationToggle",
          { type: "set", keybinding: { key: single } },
          platform,
        ),
      ).toThrow();
    },
  );

  test("requires Cmd/Ctrl or Alt for ordinary global dictation shortcuts", () => {
    const setGlobalHold = (key: string) =>
      applyCommandKeybindingUpdate(
        {},
        "globalDictationHold",
        { type: "set", keybinding: { key } },
        "macOS",
      );

    expect(() => setGlobalHold("Y")).toThrow("Shortcut must include Cmd/Ctrl or Alt.");
    expect(() => setGlobalHold("Shift+Y")).toThrow("Shortcut must include Cmd/Ctrl or Alt.");
    expect(() => setGlobalHold("Ctrl")).toThrow("Shortcut must include a non-modifier key.");
    expect(() => setGlobalHold("Ctrl+Y+Z")).toThrow(
      "Shortcut must include exactly one non-modifier key.",
    );
    expect(setGlobalHold("Ctrl+Y").globalDictationHold).toEqual(["Ctrl+Y"]);
    expect(setGlobalHold("Alt+Y").globalDictationHold).toEqual(["Alt+Y"]);
    expect(() => setGlobalHold("Alt+¥")).toThrow("This shortcut key is not supported.");
  });

  test("compiles canonical global shortcuts through the current keyboard layout", () => {
    expect(
      compileMacNativeHotkey({
        accelerator: "Alt+Y",
        bindingId: "global-dictation-hold",
        mode: "hold",
      }),
    ).toEqual({
      type: "compiled",
      spec: {
        bindingId: "global-dictation-hold",
        mode: "hold",
        registrationAccelerator: "Alt+Y",
        modifiers: ["option"],
        keyCode: 16,
        bareModifierKeyCodes: null,
      },
    });

    const dvorak = createKeyboardLayoutSnapshot(5, {
      KeyF: "u",
      KeyK: "t",
      KeyU: "g",
      KeyY: "f",
    });
    expect(
      compileMacNativeHotkey({
        accelerator: "Alt+F",
        bindingId: "global-dictation-toggle",
        mode: "toggle",
        layout: dvorak,
      }),
    ).toMatchObject({
      type: "compiled",
      spec: { keyCode: 16, registrationAccelerator: "Alt+Y" },
    });
  });

  test("compiles modifier-family gestures independently of modifier side", () => {
    for (const [accelerator, modifiers] of [
      ["Ctrl+Alt", ["control", "option"]],
      ["Shift+Fn", ["shift", "function"]],
      ["Meta+Control+Option", ["control", "command", "option"]],
    ] as const) {
      expect(validateGlobalDictationShortcut(accelerator, "macOS")).toBeNull();
      expect(compileMacNativeHotkey({ accelerator, bindingId: "hold", mode: "hold" })).toEqual({
        type: "compiled",
        spec: {
          bindingId: "hold",
          mode: "hold",
          registrationAccelerator: null,
          modifiers,
          keyCode: null,
          bareModifierKeyCodes: null,
        },
      });
      expect(validateGlobalDictationShortcut(accelerator, "windows")).not.toBeNull();
    }
    expect(validateGlobalDictationShortcut("Ctrl+Control", "macOS")).not.toBeNull();
  });

  test("drops persisted global bindings outside the finite native key domain", () => {
    expect(
      normalizeCommandKeybindingOverrides(
        {
          globalDictationHold: ["Alt+¥"],
          globalDictationToggle: ["Alt+Y"],
          renameThread: ["CmdOrCtrl+Alt+Ω"],
        },
        "macOS",
      ),
    ).toEqual({
      globalDictationToggle: ["Alt+Y"],
      renameThread: ["CmdOrCtrl+Alt+Ω"],
    });
    const migrated = createCommandKeymapState(
      normalizeCommandKeybindingOverrides({ globalDictationHold: ["Alt+¥"] }, "macOS"),
      "macOS",
    );
    expect(migrated.entries.find((entry) => entry.id === "globalDictationHold")).toMatchObject({
      isCustom: false,
      keybindings: [],
    });
  });

  test("admits Windows global chords without exposing macOS bare modifiers", () => {
    const overrides = applyCommandKeybindingUpdate(
      {},
      "globalDictationHold",
      { type: "set", keybinding: { key: "Ctrl+Alt+D" } },
      "windows",
    );
    expect(
      createCommandKeymapState(overrides, "windows").entries.find(
        (entry) => entry.id === "globalDictationHold",
      ),
    ).toMatchObject({ available: true, keybindings: [{ key: "Ctrl+Alt+D" }] });
    expect(normalizeCommandKeybindingOverrides({ globalDictationHold: ["Fn"] }, "windows")).toEqual(
      {},
    );
    expect(
      createCommandKeymapState({}, "linux").entries.find(
        (entry) => entry.id === "globalDictationHold",
      )?.available,
    ).toBe(false);
  });

  test("accepts only supported macOS bare global modifiers", () => {
    const setGlobalHold = (key: string) =>
      applyCommandKeybindingUpdate(
        {},
        "globalDictationHold",
        { type: "set", keybinding: { key } },
        "macOS",
      );

    expect(setGlobalHold("Fn").globalDictationHold).toEqual(["Fn"]);
    expect(setGlobalHold("LeftControl").globalDictationHold).toEqual(["LeftControl"]);
    expect(setGlobalHold("RightOption").globalDictationHold).toEqual(["RightOption"]);
    expect(setGlobalHold("LeftAlt").globalDictationHold).toEqual(["LeftOption"]);
    expect(setGlobalHold("LeftOption+RightOption").globalDictationHold).toEqual(["DoubleOption"]);
    expect(() => setGlobalHold("RightControl")).toThrow("This shortcut key is not supported.");
    expect(() => setGlobalHold("LeftShift")).toThrow("This shortcut key is not supported.");
  });

  test("uses current command palette labels and hides unavailable shell commands", () => {
    const byId = new Map(CODEX_COMMAND_REGISTRY.map((entry) => [entry.id, entry]));

    expect(byId.get("searchPages")?.title).toBe("Search Pages");
    expect(byId.get("searchFiles")?.title).toBe("Search files");
    expect(byId.get("openCommandMenu")?.title).toBe("Open command palette");
    expect(byId.get("toggleTerminal")?.title).toBe("Open terminal tab");
    expect(byId.get("searchChats")?.available).toBe(true);
    expect(byId.get("searchFiles")?.available).toBe(true);
    expect(byId.get("toggleBrowserPanel")?.available).toBe(false);
  });

  test("offers bare C as the primary Capture to Inbox shortcut with a modifier fallback", () => {
    const state = createCommandKeymapState({}, "macOS");
    const entry = state.entries.find((candidate) => candidate.id === "captureToInbox");

    expect(entry?.keybindings).toEqual([{ key: "C" }, { key: "CmdOrCtrl+Shift+C" }]);
    expect(entry?.allowsMultiple).toBe(true);
    expect(getPrimaryCommandAccelerator(state, "captureToInbox")).toBe("C");
    expect(formatCommandShortcutLabel(state, "captureToInbox")).toBe("C");
  });

  test("matches configurable two-chord sequences without treating their prefix as a command", () => {
    const state = createCommandKeymapState({}, "macOS");
    const first = matchKeyboardShortcutSequence(
      keyboardEvent("g"),
      state,
      { prefix: [], expiresAt: 0 },
      { now: 100 },
    );
    expect(first.kind).toBe("pending");
    if (first.kind !== "pending") return;

    const second = matchKeyboardShortcutSequence(keyboardEvent("p"), state, first.state, {
      now: 200,
    });
    expect(second.kind).toBe("matched");
    expect(second.kind === "matched" ? second.commandId : null).toBe("goToPages");
  });

  test("expires sequences and displays question mark as one keycap", () => {
    const state = createCommandKeymapState({}, "macOS");
    const stale = matchKeyboardShortcutSequence(
      keyboardEvent("p"),
      state,
      { prefix: ["G"], expiresAt: 100 },
      { now: 101 },
    );
    expect(stale.kind).toBe("none");
    expect(formatAcceleratorLabel("Shift+/", "macOS")).toBe("?");
  });
});

test("Browser annotation toggle has a platform default and follows rebinding", () => {
  expect(
    matchesKeyboardEventToCommand(
      keyboardEvent(".", { metaKey: true, shiftKey: true }),
      createCommandKeymapState({}, "macOS"),
      "toggleBrowserAnnotation",
    ),
  ).toBe(true);
  const custom = createCommandKeymapState(
    { toggleBrowserAnnotation: ["CmdOrCtrl+Alt+A"] },
    "macOS",
  );
  expect(
    matchesKeyboardEventToCommand(
      keyboardEvent(".", { metaKey: true, shiftKey: true }),
      custom,
      "toggleBrowserAnnotation",
    ),
  ).toBe(false);
  expect(
    matchesKeyboardEventToCommand(
      keyboardEvent("a", { metaKey: true, altKey: true }),
      custom,
      "toggleBrowserAnnotation",
    ),
  ).toBe(true);
});

describe("Open Mini", () => {
  test.each(["macOS", "windows", "linux"] as const)(
    "shows the editable OS-wide default on supported platforms (%s)",
    (platform) => {
      const state = createCommandKeymapState({}, platform);
      const entry = state.entries.find(({ id }) => id === "openMini");
      expect(entry?.available).toBe(platform !== "linux");
      expect(entry?.shortcutScope).toBe("os-global");
      expect(getPrimaryCommandAccelerator(state, "openMini")).toBe("Alt+Shift+Space");
    },
  );

  test("uses Electron modifier aliases on Windows without admitting bare keys", () => {
    const set = (key: string) =>
      applyCommandKeybindingUpdate({}, "openMini", { type: "set", keybinding: { key } }, "windows");
    expect(set("CommandOrControl+Alt+Space")).toEqual({ openMini: ["CmdOrCtrl+Alt+Space"] });
    expect(() => set("Alt")).toThrow(/non-modifier/);
    expect(() => set("Space")).toThrow(/Cmd\/Ctrl or Alt/);
    expect(() => set("Alt+K Alt+L")).toThrow(/single keyboard shortcut/);
  });

  test("rejects Mini and Dictation collisions across aliases and when restoring defaults", () => {
    const overrides = { openMini: ["CmdOrCtrl+Shift+F8"] };
    expect(() =>
      applyCommandKeybindingUpdate(
        overrides,
        "globalDictationHold",
        {
          type: "set",
          keybinding: { key: "Command+Shift+F8" },
        },
        "macOS",
      ),
    ).toThrow(/Open Mini/);
    expect(() =>
      applyCommandKeybindingUpdate(
        { ...overrides, globalDictationToggle: ["Alt+Shift+Space"] },
        "openMini",
        { type: "reset" },
        "macOS",
      ),
    ).toThrow(/Single-tap shortcut/);
  });
});
