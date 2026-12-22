import { BlockNoteEditor, type PartialBlock } from "@blocknote/core";
import { BlockNoteViewRaw } from "@blocknote/react";
import { act, fireEvent, waitFor } from "@testing-library/react";
import { describe, expect, test, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "../../../globals.css";
import { renderWithQuery as render } from "@/test/query";
import { installCommandKeymapFixture } from "@/test/command-keymap";
import { NodexTooltipProvider } from "@/components/ui/tooltip";
import { ACTIVE_EDITOR_SELECTION_SURFACE_ATTRIBUTE } from "@/lib/editor-selection-presentation";
import {
  NfmSideMenuOpenProvider,
  NfmSideMenuShortcutController,
  useNfmSideMenuOpenController,
} from "./nfm-side-menu";
import { NfmSideMenuRuntimeProvider } from "./nfm-side-menu-runtime";
import {
  BLOCK_ACTION_SELECTION_PRESENTATION_ATTRIBUTE,
  selectedBlockDecorationsExtension,
} from "./selected-block-decorations";

installCommandKeymapFixture();

const settleFloatingSurface = async (): Promise<void> => {
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  await Promise.resolve();
};

function SideMenuTrigger({
  editor,
  left,
  top,
}: {
  readonly editor: BlockNoteEditor;
  readonly left: number;
  readonly top: number;
}) {
  const controller = useNfmSideMenuOpenController();
  return (
    <button
      type="button"
      style={{ position: "fixed", left, top, width: 24, height: 24 }}
      onClick={(event) => {
        const block = editor.getBlock("block-1");
        if (!block) throw new Error("Expected the side menu's block.");
        controller.openForBlock({
          block,
          reference: { element: event.currentTarget },
          returnFocusElement: event.currentTarget,
          outsidePressIgnoreElement: event.currentTarget,
        });
      }}
    >
      Block actions
    </button>
  );
}

async function openSideMenu({
  width = 800,
  height = 700,
  left,
  top = 200,
  initialBlock = { id: "block-1", type: "paragraph", content: "A block" },
  onAddBlocksToComposer,
}: {
  readonly width?: number;
  readonly height?: number;
  readonly left: number;
  readonly top?: number;
  readonly initialBlock?: PartialBlock;
  readonly onAddBlocksToComposer?: () => void;
}) {
  await page.viewport(width, height);
  const editor = BlockNoteEditor.create({
    initialContent: [initialBlock],
    extensions: [selectedBlockDecorationsExtension()],
  });
  const deleteBlocks = vi.fn(() => true);
  const view = render(
    <NodexTooltipProvider>
      <NfmSideMenuRuntimeProvider
        value={{
          getSnapshot: () => ({
            canSendBlocks: false,
            onAddBlocksToComposer,
            sourceProjectId: null,
            sourcePageId: null,
            onMoveBlocksToDestination: () => undefined,
            onBlockDragStart: () => undefined,
            onBlockDragEnd: () => undefined,
            onDuplicateBlocks: () => false,
            onDeleteBlocks: deleteBlocks,
            onTurnBlocksInto: () => false,
          }),
        }}
      >
        <BlockNoteViewRaw
          editor={editor}
          formattingToolbar={false}
          linkToolbar={false}
          slashMenu={false}
          sideMenu={false}
          tableHandles={false}
        >
          <NfmSideMenuOpenProvider>
            <NfmSideMenuShortcutController />
            <SideMenuTrigger editor={editor} left={left} top={top} />
          </NfmSideMenuOpenProvider>
        </BlockNoteViewRaw>
      </NfmSideMenuRuntimeProvider>
    </NodexTooltipProvider>,
  );
  try {
    await act(settleFloatingSurface);
    const trigger = view.getByRole("button", { name: "Block actions" });
    await act(async () => {
      await userEvent.click(trigger);
      await settleFloatingSurface();
    });
    const dialog = await view.findByRole("dialog", { name: "Block actions" });
    const popup = dialog.closest<HTMLElement>("[data-nfm-side-menu-popup]");
    if (!popup) throw new Error("Expected the floating side menu.");
    await waitFor(() => {
      expect(popup.dataset.state).toBe("open");
      expect(["none", "matrix(1, 0, 0, 1, 0, 0)"]).toContain(getComputedStyle(popup).transform);
    });
    return {
      view,
      trigger,
      dialog,
      popup,
      editor,
      deleteBlocks,
      close: () => {
        view.unmount();
        editor._tiptapEditor.destroy();
      },
    };
  } catch (error) {
    view.unmount();
    editor._tiptapEditor.destroy();
    throw error;
  }
}

function expectInsideViewport(element: HTMLElement, margin = 12) {
  const rect = element.getBoundingClientRect();
  expect(rect.width).toBeGreaterThan(0);
  expect(rect.height).toBeGreaterThan(0);
  expect(rect.left).toBeGreaterThanOrEqual(margin - 1);
  expect(rect.top).toBeGreaterThanOrEqual(margin - 1);
  expect(rect.right).toBeLessThanOrEqual(window.innerWidth - margin + 1);
  expect(rect.bottom).toBeLessThanOrEqual(window.innerHeight - margin + 1);
}

function requireScrollContainer(element: HTMLElement): HTMLElement {
  let parent = element.parentElement;
  while (parent) {
    if (getComputedStyle(parent).overflowY === "auto" && parent.scrollHeight > parent.clientHeight)
      return parent;
    parent = parent.parentElement;
  }
  throw new Error("Expected a scroll container for overflowing menu actions.");
}

test("fits a table to its block width and restores content sizing", async () => {
  const fixture = await openSideMenu({
    left: 600,
    initialBlock: {
      id: "block-1",
      type: "table",
      content: { type: "tableContent", rows: [{ cells: [["Name"], ["Some longer text"]] }] },
    },
  });
  const getColumnWidths = () => {
    const block = fixture.editor.getBlock("block-1");
    if (block?.type !== "table") throw new Error("Expected the table Block");
    return block.content.columnWidths;
  };

  try {
    const tableBlock = fixture.editor.domElement?.querySelector<HTMLElement>(
      '.bn-block-content[data-content-type="table"]',
    );
    // ProseMirror re-renders the Block container when the menu selects it, so narrow the editor's
    // own container and read the width the Block takes from it.
    const editorContainer = fixture.editor.domElement?.parentElement;
    if (!tableBlock?.parentElement || !editorContainer)
      throw new Error("Expected the mounted table");
    editorContainer.style.width = "520px";
    const availableWidth = tableBlock.parentElement.clientWidth;
    expect(availableWidth).toBeLessThanOrEqual(520);

    const fitToPage = fixture.view.getByRole("option", { name: "Fit to page width" });
    await act(async () => {
      await userEvent.click(fitToPage);
      await settleFloatingSurface();
    });
    const widths = getColumnWidths();
    expect(widths.every((width) => width !== undefined && width >= 35)).toBe(true);
    // The table, frame included, spans the Block container without overflowing it. The fit
    // rebuilds the table view, so read the mounted table each time.
    await waitFor(() => {
      const tableWidth =
        fixture.editor.domElement
          ?.querySelector('.bn-block-content[data-content-type="table"] table')
          ?.getBoundingClientRect().width ?? 0;
      expect(tableWidth).toBeLessThanOrEqual(availableWidth);
      expect(tableWidth).toBeGreaterThan(availableWidth - 1);
    });

    await waitFor(() => expect(fixture.dialog.isConnected).toBe(false));
    await act(async () => {
      await userEvent.click(fixture.trigger);
      await settleFloatingSurface();
    });
    const fitToContent = await fixture.view.findByRole("option", {
      name: "Fit columns to content",
    });
    await act(async () => {
      await userEvent.click(fitToContent);
      await settleFloatingSurface();
    });
    expect(getColumnWidths()).toEqual([undefined, undefined]);
  } finally {
    fixture.close();
  }
});

test("the shortcuts beside Duplicate and Delete work in the menu, and Duplicate in the text too", async () => {
  const duplicateChord = "{ControlOrMeta>}d{/ControlOrMeta}";
  const fixture = await openSideMenu({ left: 300 });
  const texts = () => fixture.editor.document.map((block) => JSON.stringify(block.content));
  const press = (keys: string) =>
    act(async () => {
      await userEvent.keyboard(keys);
      await settleFloatingSurface();
    });
  try {
    const [original] = texts();
    await waitFor(() => expect(document.activeElement).toBe(fixture.view.getByRole("combobox")));
    await press(duplicateChord);
    expect(texts().slice(0, 2)).toEqual([original, original]);
    await waitFor(() => expect(fixture.dialog.isConnected).toBe(false));

    await act(async () => {
      fixture.editor.setTextCursorPosition("block-1", "end");
      fixture.editor.focus();
      await settleFloatingSurface();
    });
    await press(duplicateChord);
    expect(texts().slice(0, 3)).toEqual([original, original, original]);
    expect(fixture.editor.getTextCursorPosition().block.id).toBe("block-1");

    await act(async () => {
      await userEvent.click(fixture.trigger);
      await settleFloatingSurface();
    });
    await waitFor(() => expect(document.activeElement).toBe(fixture.view.getByRole("combobox")));
    await press("dup{Delete}");
    expect(fixture.deleteBlocks).not.toHaveBeenCalled();
    await press("{Backspace}{Backspace}{Backspace}{Delete}");
    expect(fixture.deleteBlocks).toHaveBeenCalledExactlyOnceWith(["block-1"]);
  } finally {
    fixture.close();
  }
});

test("adding a Block to the chat leaves focus in its composer", async () => {
  const destination = document.createElement("textarea");
  document.body.append(destination);
  const fixture = await openSideMenu({
    left: 300,
    onAddBlocksToComposer: () => destination.focus(),
  });
  try {
    await act(async () => {
      await userEvent.click(fixture.view.getByRole("option", { name: "Add to composer" }));
    });
    await waitFor(() => expect(fixture.dialog.isConnected).toBe(false));
    expect(document.activeElement).toBe(destination);
  } finally {
    fixture.close();
    destination.remove();
  }
});

describe("NFM side menu viewport collisions in Chromium", () => {
  test("keeps its Block target visible across menu focus and releases it when dismissed", async () => {
    const fixture = await openSideMenu({ left: 600 });
    try {
      await waitFor(() => expect(document.activeElement).toBe(fixture.view.getByRole("combobox")));
      const editorDom = fixture.editor.prosemirrorView?.dom;
      if (!editorDom) throw new Error("Expected a mounted editor view");
      const blockContent = editorDom.querySelector<HTMLElement>(
        '.bn-block-outer[data-id="block-1"] .bn-block-content',
      );
      if (!blockContent) throw new Error("Expected the menu's selected Block");

      expect(editorDom.hasAttribute(ACTIVE_EDITOR_SELECTION_SURFACE_ATTRIBUTE)).toBe(false);
      expect(getComputedStyle(blockContent, "::after").opacity).toBe("1");

      await act(async () => {
        await userEvent.click(fixture.view.getByRole("option", { name: /^Turn into/ }));
        await settleFloatingSurface();
      });
      await fixture.view.findByRole("dialog", { name: "Turn into" });
      expect(getComputedStyle(blockContent, "::after").opacity).toBe("1");

      await act(async () => {
        fireEvent.pointerDown(document.body);
        await settleFloatingSurface();
      });
      expect(editorDom.hasAttribute(BLOCK_ACTION_SELECTION_PRESENTATION_ATTRIBUTE)).toBe(false);
      expect(getComputedStyle(blockContent, "::after").opacity).toBe("0");
      expect(fixture.editor.prosemirrorState.selection.empty).toBe(false);
      await waitFor(() => expect(fixture.dialog.isConnected).toBe(false));
    } finally {
      fixture.close();
    }
  });

  test("keeps the menu on the preferred left side when it fits", async () => {
    const fixture = await openSideMenu({ left: 600 });
    try {
      await waitFor(() => {
        expectInsideViewport(fixture.dialog);
        expect(fixture.dialog.getBoundingClientRect().right).toBeLessThan(
          fixture.trigger.getBoundingClientRect().left,
        );
      });
    } finally {
      fixture.close();
    }
  });

  test("opens to the right when the trigger is near the left viewport edge", async () => {
    const fixture = await openSideMenu({ left: 12 });
    try {
      await waitFor(() => {
        expectInsideViewport(fixture.dialog);
        expect(fixture.dialog.getBoundingClientRect().left).toBeGreaterThan(
          fixture.trigger.getBoundingClientRect().right,
        );
      });
    } finally {
      fixture.close();
    }
  });

  test.each([
    { width: 480, left: 228 },
    { width: 240, left: 108 },
  ])("keeps every action inside a $width px viewport when neither side fits", async (position) => {
    const fixture = await openSideMenu(position);
    try {
      await waitFor(() => {
        expectInsideViewport(fixture.popup);
        expectInsideViewport(fixture.dialog);
      });
      expect(fixture.dialog.getBoundingClientRect().width).toBeLessThanOrEqual(position.width - 24);
      if (position.width !== 240) return;

      const narrowWidth = fixture.dialog.getBoundingClientRect().width;
      await act(async () => {
        await page.viewport(800, 700);
        await settleFloatingSurface();
      });
      await waitFor(() => {
        expectInsideViewport(fixture.popup);
        expectInsideViewport(fixture.dialog);
        expect(fixture.dialog.getBoundingClientRect().width).toBeGreaterThan(narrowWidth);
        expect(fixture.dialog.getBoundingClientRect().left).toBeGreaterThan(
          fixture.trigger.getBoundingClientRect().right,
        );
      });
    } finally {
      fixture.close();
    }
  });

  test("keeps the search visible and lets a short viewport scroll to Delete", async () => {
    const fixture = await openSideMenu({ left: 600, height: 180, top: 140 });
    try {
      await waitFor(() => expectInsideViewport(fixture.dialog));
      const search = fixture.view.getByRole("combobox");
      const deleteAction = fixture.view.getByRole("option", { name: /^Delete/ });
      const scroller = requireScrollContainer(deleteAction);
      await act(async () => {
        scroller.scrollTop +=
          deleteAction.getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom;
        fireEvent.scroll(scroller);
        await settleFloatingSurface();
      });
      await waitFor(() => {
        const actionRect = deleteAction.getBoundingClientRect();
        const scrollerRect = scroller.getBoundingClientRect();
        expect(actionRect.top).toBeGreaterThanOrEqual(scrollerRect.top);
        expect(actionRect.bottom).toBeLessThanOrEqual(scrollerRect.bottom);
      });
      expectInsideViewport(search);
      await act(async () => {
        await userEvent.click(deleteAction);
        await settleFloatingSurface();
      });
      expect(fixture.deleteBlocks).toHaveBeenCalledExactlyOnceWith(["block-1"]);
    } finally {
      fixture.close();
    }
  });

  test("keeps the color submenu visible at the right and bottom viewport edges", async () => {
    const fixture = await openSideMenu({ left: 760, height: 360, top: 320 });
    try {
      const colorAction = fixture.view.getByRole("option", { name: /^Color/ });
      await act(async () => {
        await userEvent.click(colorAction);
        await settleFloatingSurface();
      });
      const menu = await fixture.view.findByRole("menu", { name: "Color" });
      const submenu = menu.closest<HTMLElement>("[data-nfm-side-menu-submenu]");
      if (!submenu) throw new Error("Expected the floating color submenu.");
      await waitFor(() => expectInsideViewport(submenu, 6));
      expect(submenu.getBoundingClientRect().right).toBeLessThan(
        colorAction.getBoundingClientRect().left,
      );
      const lastColor = fixture.view.getAllByRole("menuitem").at(-1);
      if (!lastColor) throw new Error("Expected color choices.");
      const scroller = requireScrollContainer(lastColor);
      await act(async () => {
        scroller.scrollTop = scroller.scrollHeight;
        fireEvent.scroll(scroller);
        await settleFloatingSurface();
      });
      const lastRect = lastColor.getBoundingClientRect();
      const scrollerRect = scroller.getBoundingClientRect();
      expect(lastRect.top).toBeGreaterThanOrEqual(scrollerRect.top);
      expect(lastRect.bottom).toBeLessThanOrEqual(scrollerRect.bottom);
    } finally {
      fixture.close();
    }
  });
});
