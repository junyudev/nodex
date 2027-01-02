import { expect, test, describe, vi } from "vite-plus/test";
import {
  captureCommandPaletteFocus,
  readCommandPaletteSelectionQuery,
} from "./command-palette-focus";
import { act, render, fireEvent, waitFor } from "@testing-library/react";
import { createElement, createRef, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { userEvent } from "vite-plus/test/browser";
import {
  dispatchFocusedHistory,
  readFocusedHistory,
  registerFocusedHistory,
  retainPendingHistoryInput,
} from "./focused-history";
import { createSurfaceHistory } from "./surface-history/owner";
import { ComposerPromptEditor } from "@/features/local-conversation/view/composer/composer-prompt-editor";
import { KeyboardShortcutHelpDialog } from "@/components/workbench/keyboard-shortcut-help-dialog";
import { isComposerDictationShortcut } from "@/features/local-conversation/view/composer/use-composer-dictation";
import {
  createCommandKeymapState,
  type CommandKeymapState,
} from "../../shared/command-keybindings";
import { useWorkbenchShortcuts, type WorkbenchShortcutActions } from "./use-workbench-shortcuts";
import { NodexDropdownItem, NodexDropdownMenu } from "@/components/ui/dropdown";
import { NodexPopover, NodexPopoverContent, NodexPopoverTrigger } from "@/components/ui/popover";
import { SidebarHomeScopeList } from "@/components/workbench/sidebar-home-scope";
import { ALL_HOME_SCOPE } from "../../shared/home-scope";
import { browserPagePlaceMarks, markBrowserPageLayer } from "./browser-page-place";
import { listenForAppShortcuts, matchesKeyboardActionCommand } from "./keyboard-action-runtime";
import { resolveCodexRendererCommandPlatform } from "./codex-window-runtime";
import {
  createWorkbenchSceneSurface,
  activateWorkbenchSceneSurface,
  makeWorkbenchSceneKey,
  materializeInitialWorkbenchScene,
  patchWorkbenchScenePanel,
  splitWorkbenchSceneLeaf,
  type WorkbenchSceneOwner,
  type WorkbenchSceneSnapshot,
} from "../../shared/workbench-scene";
import { createDefaultWorkbenchLayoutSnapshot } from "../../shared/workbench-layout";
import {
  createMaitaiStore,
  createScopeHandle,
  disposeMaitaiStore,
  getMaitaiRootView,
} from "./maitai/maitai-store";
import { readWorkbenchAgentContext } from "./workbench-agent-context";
import { beginWorkbenchFocus, mayTakeWorkbenchFocus } from "./workbench-focus-landing";
import { createWorkbenchSceneCommands } from "./workbench-scene-commands";
import { registerTerminalFocusTarget } from "./terminal-focus";
import type { ExecuteWorkbenchUiCommand } from "./use-workbench-scene-commands";
import { useWorkbenchTerminalToggle } from "./use-workbench-terminal-toggle";
import { getWorkbenchWindowOwner } from "./workbench-window-owner";
import { embedPage, enterEmbeddedPage, hearEmbeddedPages } from "../test/embedded-page";
import "../globals.css";

describe("command palette focus", () => {
  test("restores the editor's directional selection without scrolling its owner", () => {
    const scroller = document.createElement("div");
    scroller.style.cssText = "height: 100px; overflow: auto";
    const spacer = document.createElement("div");
    spacer.style.height = "500px";
    const editor = document.createElement("div");
    editor.contentEditable = "true";
    const start = document.createTextNode("First paragraph");
    const end = document.createTextNode("Second paragraph");
    editor.append(start, document.createElement("br"), end);
    scroller.append(spacer, editor);
    const search = document.createElement("input");
    document.body.append(scroller, search);
    editor.focus();
    const selection = document.getSelection();
    if (!selection) throw new Error("Expected Chromium document selection");
    selection.setBaseAndExtent(end, 6, start, 2);
    const snapshot = captureCommandPaletteFocus();
    search.focus();
    selection.removeAllRanges();
    scroller.scrollTop = 0;

    snapshot.restore();

    expect(document.activeElement).toBe(editor);
    expect(scroller.scrollTop).toBe(0);
    expect(selection.anchorNode).toBe(end);
    expect(selection.anchorOffset).toBe(6);
    expect(selection.focusNode).toBe(start);
    expect(selection.focusOffset).toBe(2);
  });

  test("restores the deepest shadow input and its native selection", () => {
    const outer = document.createElement("div");
    const inner = document.createElement("div");
    outer.attachShadow({ mode: "open" }).append(inner);
    const input = document.createElement("input");
    input.value = "Search this phrase";
    inner.attachShadow({ mode: "open" }).append(input);
    const search = document.createElement("input");
    document.body.append(outer, search);
    input.focus();
    input.setSelectionRange(2, 9, "backward");
    const snapshot = captureCommandPaletteFocus();
    expect(snapshot.originElement).toBe(input);
    search.focus();
    input.setSelectionRange(0, 0);

    snapshot.restore();

    expect(document.activeElement).toBe(outer);
    expect(inner.shadowRoot?.activeElement).toBe(input);
    expect(input.selectionStart).toBe(2);
    expect(input.selectionEnd).toBe(9);
    expect(input.selectionDirection).toBe("backward");
  });

  test("restores the directional selection inside a shadow editor", () => {
    const host = document.createElement("div");
    const root = host.attachShadow({ mode: "open" }) as ShadowRoot & {
      getSelection: () => Selection | null;
    };
    const editor = document.createElement("div");
    editor.contentEditable = "true";
    const text = document.createTextNode("An embedded editor");
    editor.append(text);
    root.append(editor);
    const search = document.createElement("input");
    document.body.append(host, search);
    editor.focus();
    const selection = root.getSelection();
    if (!selection) throw new Error("Expected Chromium shadow selection");
    selection.setBaseAndExtent(text, 15, text, 3);
    expect(readCommandPaletteSelectionQuery()).toBe("embedded edi");
    const snapshot = captureCommandPaletteFocus();
    search.focus();
    selection.removeAllRanges();

    snapshot.restore();

    expect(root.activeElement).toBe(editor);
    expect(selection.anchorNode).toBe(text);
    expect(selection.anchorOffset).toBe(15);
    expect(selection.focusNode).toBe(text);
    expect(selection.focusOffset).toBe(3);
  });

  test("seeds only a bounded single-line selection and never reads password contents", () => {
    const input = document.createElement("textarea");
    document.body.append(input);
    input.focus();
    const select = (text: string) => {
      input.value = text;
      input.select();
      return readCommandPaletteSelectionQuery();
    };
    expect(select("  chosen phrase  ")).toBe("chosen phrase");
    expect(select("x".repeat(256))).toHaveLength(256);
    expect(select("x".repeat(257))).toBeUndefined();
    expect(select("first\nsecond")).toBeUndefined();
    expect(select("first\0second")).toBeUndefined();
    expect(select(" \t ")).toBeUndefined();
    const password = document.createElement("input");
    password.type = "password";
    password.value = "private";
    document.body.append(password);
    password.focus();
    password.select();
    expect(readCommandPaletteSelectionQuery()).toBeUndefined();
  });

  test("leaves replacement surfaces alone after the original focus owner is removed", () => {
    const origin = document.createElement("button");
    const replacement = document.createElement("input");
    document.body.append(origin, replacement);
    origin.focus();
    const snapshot = captureCommandPaletteFocus();
    origin.remove();
    replacement.focus();

    snapshot.restore();

    expect(document.activeElement).toBe(replacement);
  });

  test("restores focus without reviving detached or shortened selection endpoints", () => {
    const editor = document.createElement("div");
    editor.contentEditable = "true";
    const text = document.createTextNode("Original paragraph");
    editor.append(text);
    const search = document.createElement("input");
    document.body.append(editor, search);
    editor.focus();
    document.getSelection()?.setBaseAndExtent(text, 3, text, 14);
    const snapshot = captureCommandPaletteFocus();
    search.focus();
    text.data = "New";

    expect(() => snapshot.restore()).not.toThrow();
    expect(document.activeElement).toBe(editor);
    search.focus();
    text.remove();
    expect(() => snapshot.restore()).not.toThrow();
    expect(document.activeElement).toBe(editor);
  });
});

describe("focused history", () => {
  function Prompt() {
    const [value, setValue] = useState("");
    return createElement(ComposerPromptEditor, {
      value,
      placeholder: "Prompt",
      disabled: false,
      onChange: setValue,
      onKeyDown: () => false,
    });
  }

  const history = () =>
    createSurfaceHistory({
      adapter: {
        describe: () => "Edit",
        prepare: async () => ({ kind: "complete", receipt: "noop" }),
        prepareInverse: async () => ({ kind: "complete", receipt: "noop" }),
        submit: async () => ({ kind: "committed", receipt: "noop" }),
        interpret: () => ({ kind: "noop" }),
      },
    });

  test("capabilities follow the nearest surface without claiming embedded or native input history", async () => {
    const editorHistory = history();
    const viewHistory = history();
    const editor = document.createElement("div");
    editor.contentEditable = "true";
    editor.tabIndex = 0;
    const view = document.createElement("section");
    view.contentEditable = "false";
    const row = document.createElement("button");
    row.textContent = "Page";
    const input = document.createElement("input");
    view.append(row, input);
    editor.append(view);
    document.body.append(editor);
    const releaseEditor = registerFocusedHistory(editor, {
      controls: editorHistory,
      contentEditableRoot: () => editor,
    });
    const releaseView = registerFocusedHistory(view, { controls: viewHistory });
    try {
      await act(async () => {
        editor.focus();
        await Promise.resolve();
      });
      expect(readFocusedHistory()?.ownerId).toBe(editorHistory.snapshot().ownerId);
      await act(async () => {
        row.focus();
        await Promise.resolve();
      });
      expect(readFocusedHistory()?.ownerId).toBe(viewHistory.snapshot().ownerId);
      await act(async () => {
        input.focus();
        await Promise.resolve();
      });
      expect(readFocusedHistory()).toBeNull();
      releaseView();
      await act(async () => {
        row.focus();
        await Promise.resolve();
      });
      expect(readFocusedHistory()).toBeNull();
    } finally {
      releaseView();
      releaseEditor();
      editorHistory.close();
      viewHistory.close();
      editor.remove();
    }
  });

  test("history shortcuts on nested controls use the nearest registered surface owner", () => {
    const editorHistory = history();
    const editor = document.createElement("div");
    editor.contentEditable = "true";
    const boundary = document.createElement("section");
    boundary.setAttribute("data-embedded-surface-input", "page-title");
    const expand = document.createElement("button");
    boundary.append(expand);
    editor.append(boundary);
    document.body.append(editor);
    const request = vi.fn(editorHistory.request);
    const release = registerFocusedHistory(editor, {
      controls: { ...editorHistory, request },
      contentEditableRoot: () => editor,
    });
    try {
      expand.focus();
      const undo = new KeyboardEvent("keydown", {
        key: "z",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      });
      expect(expand.dispatchEvent(undo)).toBe(false);
      expect(request).toHaveBeenCalledExactlyOnceWith("undo");

      dispatchFocusedHistory("redo");
      expect(request).toHaveBeenLastCalledWith("redo");
    } finally {
      release();
      editorHistory.close();
      editor.remove();
    }
  });

  test("menu history follows the Composer focus, not the previously active Page", async () => {
    const page = document.createElement("div");
    page.className = "nfm-editor";
    page.tabIndex = 0;
    document.body.append(page);
    const pageHistory = vi.fn();
    page.addEventListener("beforeinput", pageHistory, true);
    page.focus();
    const view = render(createElement(Prompt));
    const composer = view.container.querySelector<HTMLElement>("[contenteditable=true]")!;
    const composerHistory = vi.fn();
    composer.addEventListener("beforeinput", (event) => {
      if (event.inputType !== "historyUndo" && event.inputType !== "historyRedo") return;
      composerHistory(event.inputType);
      // This checks routing ownership, independently of Composer's editing engine.
      event.preventDefault();
    });
    try {
      await act(async () => {
        composer.focus();
        dispatchFocusedHistory("undo");
        dispatchFocusedHistory("redo");
        await Promise.resolve();
      });
      expect(composerHistory.mock.calls).toEqual([["historyUndo"], ["historyRedo"]]);
      expect(pageHistory).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      page.remove();
    }
  });

  test("native menu intents preserve ordinary input undo and redo", async () => {
    const input = document.createElement("input");
    document.body.append(input);
    try {
      await act(async () => {
        input.focus();
        await userEvent.keyboard("native text");
      });
      expect(input.value).toBe("native text");
      await act(async () => {
        dispatchFocusedHistory("undo");
        await Promise.resolve();
      });
      expect(input.value).toBe("");
      await act(async () => {
        dispatchFocusedHistory("redo");
        await Promise.resolve();
      });
      expect(input.value).toBe("native text");
    } finally {
      input.remove();
    }
  });

  test.each(["pointer", "focus", "nested input", "typing", "window", "detach"] as const)(
    "pending history gives up input after %s changes the target",
    async (interaction) => {
      const pageHistory = history();
      const request = vi.fn();
      const controls = { ...pageHistory, request };
      const editor = document.createElement("div");
      editor.contentEditable = "true";
      const other = document.createElement("input");
      document.body.append(editor, other);
      editor.focus();
      const previous = retainPendingHistoryInput(editor, controls);
      const pending = retainPendingHistoryInput(editor, controls);
      try {
        await act(async () => {
          editor.blur();
          previous.release();
          expect(readFocusedHistory()?.ownerId).toBe(controls.snapshot().ownerId);
          dispatchFocusedHistory("undo");
        });
        expect(request.mock.calls).toEqual([["undo"]]);
        await act(async () => {
          if (interaction === "pointer")
            document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
          if (interaction === "focus") {
            other.focus();
            other.blur();
          }
          if (interaction === "nested input") {
            editor.append(other);
            other.focus();
            other.blur();
          }
          if (interaction === "typing") await userEvent.keyboard("x");
          if (interaction === "window") window.dispatchEvent(new Event("blur"));
          if (interaction === "detach") editor.remove();
          await Promise.resolve();
        });
        expect(pending.isCurrent()).toBe(false);
        expect(readFocusedHistory()).toBeNull();
        await act(async () => {
          dispatchFocusedHistory("redo");
          await Promise.resolve();
        });
        expect(request.mock.calls).toEqual([["undo"]]);
      } finally {
        pending.release();
        previous.release();
        pageHistory.close();
        editor.remove();
        other.remove();
      }
    },
  );
});

describe("renderer command keymap", () => {
  test("pending shortcut help mounts without Node globals and adopts the loaded keymap", async () => {
    expect(typeof process).toBe("undefined");
    const props = { open: true, onOpenChange: vi.fn(), onCustomize: vi.fn() };
    const view = render(<KeyboardShortcutHelpDialog {...props} commandKeymapState={null} />);
    await view.findByRole("dialog", { name: "Keyboard shortcuts" });
    const search = view.getByRole("textbox", { name: "Search keyboard shortcuts" });
    await act(async () => {
      fireEvent.change(search, { target: { value: "Open settings" } });
    });
    expect(view.getByText("Settings")).toBeVisible();
    view.rerender(
      <KeyboardShortcutHelpDialog
        {...props}
        commandKeymapState={createCommandKeymapState({ settings: ["Ctrl+Alt+Y"] }, "linux")}
      />,
    );
    expect(await view.findByText("Ctrl+Alt+Y")).toBeVisible();
    expect(view.getByRole("textbox", { name: "Search keyboard shortcuts" })).toBe(search);
  });

  function MouseBindings({
    state,
    back,
    forward,
  }: {
    readonly state: CommandKeymapState | null;
    readonly back: NonNullable<WorkbenchShortcutActions["navigateBack"]>;
    readonly forward: NonNullable<WorkbenchShortcutActions["navigateForward"]>;
  }) {
    useWorkbenchShortcuts({
      projectOrder: [],
      switchToProjectIndex: () => {},
      commandKeymapState: state,
      navigateBack: back,
      navigateForward: forward,
    });
    return null;
  }

  test("pending mouse navigation uses browser-safe defaults until loaded bindings take ownership", async () => {
    expect(typeof process).toBe("undefined");
    const back = vi.fn();
    const forward = vi.fn();
    const view = render(<MouseBindings state={null} back={back} forward={forward} />);
    const dispatch = async (button: number) => {
      const event = new MouseEvent("mouseup", { button, bubbles: true, cancelable: true });
      await act(async () => {
        document.dispatchEvent(event);
      });
      return event.defaultPrevented;
    };
    expect(await dispatch(3)).toBe(true);
    expect(back).toHaveBeenCalledExactlyOnceWith("mouse_back");
    expect(await dispatch(4)).toBe(true);
    expect(forward).toHaveBeenCalledExactlyOnceWith("mouse_forward");
    view.rerender(
      <MouseBindings
        state={createCommandKeymapState({ navigateBack: [], navigateForward: [] }, "linux")}
        back={back}
        forward={forward}
      />,
    );
    expect(await dispatch(3)).toBe(false);
    expect(await dispatch(4)).toBe(false);
    view.unmount();
    expect(await dispatch(3)).toBe(false);
    expect(back).toHaveBeenCalledOnce();
    expect(forward).toHaveBeenCalledOnce();
  });

  test("pending composer shortcut recognition is browser-safe without acquiring microphone authority", () => {
    expect(typeof process).toBe("undefined");
    const event = new KeyboardEvent("keydown", { key: "m", ctrlKey: true });
    expect(isComposerDictationShortcut(event, undefined)).toBe(true);
    const loaded = createCommandKeymapState({ composerDictationHold: [] }, "linux");
    expect(isComposerDictationShortcut(event, loaded)).toBe(false);
  });
});

/** Opens a menu or popover, which takes the keyboard a moment after it has appeared. */
async function openPopup(button: HTMLElement, find: () => HTMLElement | null) {
  await act(async () => userEvent.click(button));
  await waitFor(() =>
    expect(find()?.closest("[role=menu], [role=dialog]")).toContain(document.activeElement),
  );
}

/** One that has gone hands the keyboard back a moment later as well. */
const settleFocus = () => act(async () => new Promise(requestAnimationFrame));

describe("closing menus", () => {
  test("leave the keyboard in the field that was clicked, and give it back otherwise", async () => {
    const title = createRef<HTMLButtonElement>();
    // A menu names its own button, or something else, as what gets the keyboard back.
    const view = render(
      <main>
        <input aria-label="Message" />
        <p>Plain words</p>
        <button type="button" ref={title}>
          Title
        </button>
        <NodexDropdownMenu
          finalFocus={() => true}
          triggerButton={<button type="button">Own button</button>}
        >
          <NodexDropdownItem>Rename</NodexDropdownItem>
        </NodexDropdownMenu>
        <NodexDropdownMenu
          finalFocus={() => title.current}
          triggerButton={<button type="button">Beside a title</button>}
        >
          <NodexDropdownItem>Rename</NodexDropdownItem>
        </NodexDropdownMenu>
      </main>,
    );
    const field = view.getByRole("textbox", { name: "Message" });
    const item = () => view.queryByRole("menuitem", { name: "Rename" });
    try {
      for (const [name, owner] of [
        ["Own button", view.getByRole("button", { name: "Own button" })],
        ["Beside a title", title.current],
      ] as const) {
        for (const [close, home] of [
          [() => userEvent.click(field), field],
          [() => userEvent.click(view.getByText("Plain words")), owner],
          [() => userEvent.keyboard("{Escape}"), owner],
        ] as const) {
          await openPopup(view.getByRole("button", { name }), item);

          await act(async () => close());

          await waitFor(() => expect(item()).toBeNull());
          await waitFor(() => expect(document.activeElement, name).toBe(home));
          await settleFocus();
          expect(document.activeElement, name).toBe(home);
        }
      }
    } finally {
      view.unmount();
    }
  });

  test("the list of projects gives the keyboard back to where it was opened from", async () => {
    function ProjectList() {
      const [open, setOpen] = useState(false);
      const [heading, setHeading] = useState<HTMLElement | null>(null);
      return (
        <main
          onKeyDown={(event) => {
            if (event.key === "F2") setOpen(true);
          }}
        >
          <button type="button" ref={setHeading}>
            Projects
          </button>
          <input aria-label="Message" />
          <SidebarHomeScopeList
            scope={ALL_HOME_SCOPE}
            soloMute={false}
            places={[
              { member: "web", name: "Web", appearance: null, status: null, openCount: null },
            ]}
            recent={[]}
            anchor={heading}
            open={open}
            onOpenChange={setOpen}
            onScopeChange={() => {}}
            onRememberScope={() => {}}
          />
        </main>
      );
    }
    const view = render(<ProjectList />);
    const search = () => view.queryByRole("combobox");
    try {
      for (const origin of [
        view.getByRole("textbox", { name: "Message" }),
        view.getByRole("button", { name: "Projects" }),
      ]) {
        await act(async () => origin.focus());
        await act(async () => userEvent.keyboard("{F2}"));
        await waitFor(() => expect(document.activeElement).toBe(search()));

        await act(async () => userEvent.keyboard("{Escape}"));

        await waitFor(() => expect(search()).toBeNull());
        await waitFor(() => expect(document.activeElement).toBe(origin));
      }
    } finally {
      view.unmount();
    }
  });
});

describe("changing tabs", () => {
  /** The field of a tab. That of a New tab takes the keyboard on its own when it appears. */
  function TabField({ name }: { readonly name: string }) {
    const field = useRef<HTMLInputElement>(null);
    useEffect(() => {
      if (name === "In new" && field.current && mayTakeWorkbenchFocus(field.current))
        field.current.focus();
    }, [name]);
    return <input ref={field} aria-label={name} />;
  }

  function TerminalField({ id }: { readonly id: string }) {
    const field = useRef<HTMLInputElement>(null);
    useEffect(() => registerTerminalFocusTarget(id, () => field.current?.focus()), [id]);
    return (
      <div data-codex-terminal>
        <input ref={field} aria-label={`In ${id}`} />
      </div>
    );
  }

  /** A Scene whose tabs each show one field, as the panel groups of the Workbench lay them out. */
  function createTabs(
    tabIds: readonly string[],
    sceneOwner: Extract<WorkbenchSceneOwner, { kind: "library" | "session" }> = { kind: "library" },
  ) {
    const sceneKey = makeWorkbenchSceneKey(sceneOwner);
    const store = createMaitaiStore();
    const scene = tabIds.reduce<WorkbenchSceneSnapshot>(
      (current, id) =>
        createWorkbenchSceneSurface(current, {
          surface: {
            id,
            titleSnapshot: id,
            state: null,
            stateKey: 0,
            ...(id === "terminal"
              ? {
                  kind: "terminal",
                  config: {
                    terminalSessionId: id,
                    context: { kind: "session", sessionId: "chat" },
                  },
                }
              : { kind: "page_stage", config: { pageId: id } }),
          },
        }),
      materializeInitialWorkbenchScene(sceneOwner),
    );
    const owner = getWorkbenchWindowOwner(createScopeHandle(getMaitaiRootView(store)), {
      ...createDefaultWorkbenchLayoutSnapshot(),
      location:
        sceneOwner.kind === "session" ? { ...sceneOwner, projectContextId: null } : sceneOwner,
      scenesByOwnerKey: { [sceneKey]: scene },
    });
    owner.initialize();
    function Tabs() {
      const state = useSyncExternalStore(owner.subscribe, owner.read);
      return (
        <main data-workbench-scene-owner={sceneKey}>
          <input aria-label="Message" />
          {readWorkbenchAgentContext(state, sceneOwner)
            ?.groups.filter((group) => group.visible)
            .map(({ groupId, tabIds, selectedTabId }) => (
              <aside key={groupId} data-app-shell-focus-area="right-panel">
                <div data-panel-tab-row={groupId}>
                  {tabIds.map((id) => (
                    <span key={id} data-panel-tab-owner={sceneKey} data-panel-tab-id={id}>
                      <button
                        type="button"
                        role="tab"
                        aria-controls={`panel-${id}`}
                        aria-selected={id === selectedTabId}
                      >
                        {id}
                      </button>
                    </span>
                  ))}
                </div>
                <div
                  role="tabpanel"
                  key={selectedTabId}
                  id={`panel-${selectedTabId}`}
                  data-panel-tab-owner={sceneKey}
                >
                  {selectedTabId === "terminal" ? (
                    <TerminalField id={selectedTabId} />
                  ) : (
                    <TabField name={`In ${selectedTabId}`} />
                  )}
                </div>
              </aside>
            ))}
        </main>
      );
    }
    const change = (update: (scene: WorkbenchSceneSnapshot, leafId: string) => typeof scene) =>
      act(() =>
        owner.keepKeyboardInSight(sceneOwner, async () => {
          owner.setScene(sceneOwner, (current = scene) =>
            update(current, current.panel.layout.activeLeafId),
          );
        }),
      );
    return { Tabs, owner, sceneOwner, change, dispose: () => disposeMaitaiStore(store) };
  }

  test("keeps the keyboard with what someone sees", async () => {
    const { Tabs, change, dispose } = createTabs(["notes", "plan"]);
    const view = render(<Tabs />);
    const show = (tabId: string) =>
      change((scene, leafId) => activateWorkbenchSceneSurface(scene, leafId, tabId));
    const enter = (name: string) => act(() => view.getByRole("textbox", { name }).focus());
    const tab = (name: string) => view.getByRole("tab", { name });
    try {
      enter("In plan");
      const opened = beginWorkbenchFocus();
      await show("notes");
      await waitFor(() => expect(document.activeElement).toBe(tab("notes")));
      // What the same action opened may be ready only now, and still takes the keyboard.
      expect(opened.moved()).toBe(false);

      // Its own group takes a tab along with what someone types in it.
      enter("In notes");
      await change((scene, leafId) =>
        splitWorkbenchSceneLeaf(scene, {
          leafId,
          side: "right",
          surfaceId: "notes",
        }),
      );
      await waitFor(() => expect(document.activeElement).toBe(tab("notes")));
      expect(view.getByRole("textbox", { name: "In plan" })).toBeVisible();

      enter("Message");
      await show("notes");
      await settleFocus();
      expect(document.activeElement).toBe(view.getByRole("textbox", { name: "Message" }));
    } finally {
      view.unmount();
      dispose();
    }
  });

  test("a New tab takes the keyboard when it is opened, not from a tab that moves away", async () => {
    const { Tabs, change, dispose } = createTabs(["new", "plan"]);
    const view = render(<Tabs />);
    const show = (tabId: string) =>
      change((scene, leafId) => activateWorkbenchSceneSurface(scene, leafId, tabId));
    const tab = (name: string) => view.getByRole("tab", { name });
    try {
      act(() => view.getByRole("textbox", { name: "In plan" }).focus());
      await show("new");
      await settleFocus();
      expect(document.activeElement).toBe(view.getByRole("textbox", { name: "In new" }));

      await show("plan");
      act(() => tab("plan").focus());
      await change((scene, leafId) =>
        splitWorkbenchSceneLeaf(scene, {
          leafId,
          side: "right",
          surfaceId: "plan",
        }),
      );
      await waitFor(() => expect(document.activeElement).toBe(tab("plan")));
      expect(view.getByRole("textbox", { name: "In new" })).toBeVisible();
    } finally {
      view.unmount();
      dispose();
    }
  });

  test("the Terminal shortcut takes the keyboard to the Terminal and back", async () => {
    const { Tabs, owner, sceneOwner, change, dispose } = createTabs(["terminal", "notes"], {
      kind: "session",
      sessionId: "chat",
    });
    const release = owner.registerPersistenceCommit(async (snapshot) => ({
      ...snapshot,
      sessionId: "window",
      layoutRevision: 1,
    }));
    const executor = createWorkbenchSceneCommands(owner, {
      prepareClose: async () => true,
      close: async () => undefined,
    });
    let operation = 0;
    const executeSceneCommand: ExecuteWorkbenchUiCommand = (commandOwner, command) =>
      owner.keepKeyboardInSight(commandOwner, () =>
        executor.execute({
          sceneOwner: commandOwner,
          command,
          operationId: `operation-${++operation}`,
          expectedPresentationRevision: owner.read().presentationRevision,
        }),
      );
    let press = async () => {};
    function Workbench() {
      press = useWorkbenchTerminalToggle({
        sceneOwner,
        windowOwner: owner,
        executeSceneCommand,
        openTerminal: async () => undefined,
        keepPreview: () => undefined,
      });
      return <Tabs />;
    }
    await change((scene) => patchWorkbenchScenePanel(scene, { collapsed: true }));
    const view = render(<Workbench />);
    const field = (name: string) => view.queryByRole("textbox", { name });
    const focused = (element: () => HTMLElement | null) =>
      waitFor(() => {
        expect(element()).not.toBeNull();
        expect(document.activeElement).toBe(element());
      });
    try {
      // The panel opens for the Terminal and closes with it.
      act(() => field("Message")!.focus());
      await act(() => press());
      await focused(() => field("In terminal"));
      await act(() => press());
      await focused(() => field("Message"));
      expect(field("In terminal")).toBeNull();

      // Over a Page, the Page comes back in its place.
      await change((scene, leafId) =>
        patchWorkbenchScenePanel(activateWorkbenchSceneSurface(scene, leafId, "notes"), {
          collapsed: false,
        }),
      );
      act(() => field("In notes")!.focus());
      await act(() => press());
      await focused(() => field("In terminal"));
      await act(() => press());
      await focused(() => view.getByRole("tab", { name: "notes" }));
      expect(field("In notes")).toBeVisible();

      // In a split of its own it stays, and only the keyboard moves.
      await change((scene, leafId) =>
        splitWorkbenchSceneLeaf(scene, { leafId, side: "down", surfaceId: "terminal" }),
      );
      act(() => field("Message")!.focus());
      await act(() => press());
      await focused(() => field("In terminal"));
      await act(() => press());
      await focused(() => field("Message"));
      expect(field("In terminal")).toBeVisible();
    } finally {
      view.unmount();
      release();
      dispose();
    }
  });
});

describe("embedded pages", () => {
  const tab = {
    browserConversationId: "chat",
    browserViewScopeId: "window",
    browserTabId: "tab",
  };

  /** A Browser page above the group that shows it, and an HTML file in a group of its own. */
  function PagesBesideSurfaces({ onPress, onClick }: Record<"onPress" | "onClick", () => void>) {
    return (
      <main>
        <section data-testid="group" onPointerDownCapture={onPress} onClick={onClick}>
          <div {...browserPagePlaceMarks(tab)} style={{ width: 200, height: 100 }} />
        </section>
        <section data-testid="file" onPointerDownCapture={onPress} onClick={onClick} />
        <NodexPopover modal={false}>
          <NodexPopoverTrigger>
            <button type="button">Open popover</button>
          </NodexPopoverTrigger>
          <NodexPopoverContent>
            <input aria-label="Search" />
          </NodexPopoverContent>
        </NodexPopover>
        <NodexDropdownMenu
          finalFocus={() => true}
          triggerButton={<button type="button">Open menu</button>}
        >
          <NodexDropdownItem>Rename</NodexDropdownItem>
        </NodexDropdownMenu>
      </main>
    );
  }

  test("a press in one closes what is open and counts where the page shows", async () => {
    const onPress = vi.fn();
    const onClick = vi.fn();
    const view = render(<PagesBesideSurfaces onPress={onPress} onClick={onClick} />);
    const layer = document.createElement("div");
    markBrowserPageLayer(layer, tab);
    document.body.append(layer);
    const pages = [embedPage(layer, 7), embedPage(view.getByTestId("file"), 8)];
    const main = hearEmbeddedPages();
    const surfaces = [
      ["Open popover", () => view.queryByRole("textbox", { name: "Search" })],
      ["Open menu", () => view.queryByRole("menuitem", { name: "Rename" })],
    ] as const;
    try {
      for (const [index, page] of pages.entries()) {
        for (const [name, find] of surfaces) {
          await openPopup(view.getByRole("button", { name }), find);
          onPress.mockClear();

          // The keyboard goes to the page, and then the press is reported.
          await act(async () => enterEmbeddedPage(page));
          await act(async () => main.report("guest-pressed", { webContentsId: 7 + index }));

          await waitFor(() => expect(find(), `${name} beside page ${index}`).toBeNull());
          expect(onPress).toHaveBeenCalledOnce();
          await settleFocus();
          expect(document.activeElement, `${name} beside page ${index}`).toBe(page);
        }
      }
      expect(onClick).not.toHaveBeenCalled();
    } finally {
      main.stop();
      layer.remove();
      view.unmount();
    }
  });

  test("a shortcut one has no use for reaches the app from where the page shows", () => {
    const view = render(<PagesBesideSurfaces onPress={() => {}} onClick={() => {}} />);
    const layer = document.createElement("div");
    markBrowserPageLayer(layer, tab);
    document.body.append(layer);
    embedPage(layer, 7);
    const main = hearEmbeddedPages();
    const keymap = createCommandKeymapState({}, resolveCodexRendererCommandPlatform());
    const heard: Array<EventTarget | null> = [];
    const stop = listenForAppShortcuts(keymap.platform, (event) => {
      if (matchesKeyboardActionCommand(event, keymap, "toggleFileTreePanel")) {
        heard.push(event.target);
      }
    });
    try {
      main.report("guest-shortcut-unused", { webContentsId: 7, shortcut: "CmdOrCtrl+Shift+E" });
      main.report("guest-shortcut-unused", { webContentsId: 9, shortcut: "CmdOrCtrl+Shift+E" });
      expect(heard).toEqual([view.getByTestId("group").firstElementChild]);
    } finally {
      stop();
      main.stop();
      layer.remove();
      view.unmount();
    }
  });
});
