import { BlockNoteEditor } from "@blocknote/core";
import { BlockNoteViewRaw } from "@blocknote/react";
import { act, fireEvent, render, screen, waitFor, cleanup } from "@testing-library/react";
import { useMemo, useLayoutEffect, useRef, type ReactNode } from "react";
import { afterEach, expect, test } from "vite-plus/test";
import {
  ContentSearchProvider,
  useContentSearch,
  useRegisterContentSearchSource,
  type ContentSearchController,
  type ContentSearchLocalSource,
} from "@/features/content-search/content-search-context";
import { ContentSearchSurface } from "@/features/content-search/content-search-surface";
import { handleWorkbenchShortcut } from "@/lib/use-workbench-shortcuts";
import { beginWorkbenchFocus } from "@/lib/workbench-focus-landing";
import { embedPage, enterEmbeddedPage, leaveEmbeddedPage } from "@/test/embedded-page";
import { nfmSchema } from "./nfm-schema";
import { nfmSearchExtension, getNfmSearchState } from "./search-extension";
import { createPageContentSearchSource } from "./page-content-search-source";
import "../../../globals.css";

const editors: BlockNoteEditor<any, any, any>[] = [];
let find: ContentSearchController;
afterEach(() => {
  cleanup();
  for (const editor of editors.splice(0)) editor._tiptapEditor.destroy();
});

function useFindSource(source: ContentSearchLocalSource) {
  useRegisterContentSearchSource(source);
  const controller = useContentSearch();
  useLayoutEffect(() => {
    find = controller;
  }, [controller]);
}

/** A chat as Find knows it: messages to search, above the composer that is written in. */
function Chat({ name }: { readonly name: string }) {
  const messages = useRef<HTMLDivElement>(null);
  const source = useMemo<ContentSearchLocalSource>(
    () => ({
      domain: "conversation",
      contextId: name,
      root: () => messages.current,
      search: (query) => ({
        query,
        matches: [{ id: name, contextId: name, domain: "conversation", ordinal: 0 }],
        totalMatches: 1,
        capped: false,
      }),
      activate: () => {},
      returnFocus: () => messages.current?.focus(),
      clear: () => {},
    }),
    [name],
  );
  useFindSource(source);
  return (
    <>
      <div ref={messages} tabIndex={-1} data-testid={`${name} messages`}>
        Hello from {name}
      </div>
      <textarea aria-label={`Message ${name}`} />
    </>
  );
}

function ChatsBesideEachOther({ children }: { readonly children?: ReactNode }) {
  return (
    <ContentSearchProvider>
      <ContentSearchSurface />
      <section data-workbench-primary-hidden="false">
        <Chat name="main" />
      </section>
      <aside data-app-shell-focus-area="right-panel">
        <div data-panel-group-leaf-id="group">
          <Chat name="side" />
        </div>
      </aside>
      {children}
    </ContentSearchProvider>
  );
}

function Editor({
  editor,
  contextId,
  children,
}: {
  editor: BlockNoteEditor<any, any, any>;
  contextId: string;
  children?: ReactNode;
}) {
  const source = useMemo(
    () => createPageContentSearchSource(editor, contextId),
    [editor, contextId],
  );
  useFindSource(source);
  return (
    <div className="nfm-editor">
      <BlockNoteViewRaw
        editor={editor}
        formattingToolbar={false}
        linkToolbar={false}
        slashMenu={false}
        sideMenu={false}
        tableHandles={false}
      />
      {children}
    </div>
  );
}

function makeEditor(suffix: string) {
  const editor = BlockNoteEditor.create({
    schema: nfmSchema,
    extensions: [nfmSearchExtension()],
    initialContent: [
      {
        id: `first-${suffix}`,
        type: "paragraph",
        content: [
          { type: "text", text: "ｍｉ", styles: {} },
          { type: "text", text: "grá", styles: { bold: true } },
          { type: "text", text: "tion", styles: {} },
        ],
      },
      {
        id: `toggle-${suffix}`,
        type: "toggleListItem",
        content: "Details",
        children: [{ id: `second-${suffix}`, type: "paragraph", content: "migration" }],
      },
    ],
  });
  editors.push(editor);
  return editor;
}

async function open(editor: BlockNoteEditor<any, any, any>) {
  await act(async () => {
    editor.focus();
    find.requestOpen();
  });
  const input = await screen.findByRole("textbox", { name: "Search Page" });
  await act(async () => {
    fireEvent.change(input, { target: { value: "migration" } });
  });
  await waitFor(() => expect(getNfmSearchState(editor).totalMatches).toBe(2));
  await waitFor(() => expect(getNfmSearchState(editor).activeIndex).toBe(0));
  return input;
}

async function shortcut(platform: "macOS" | "windows", shiftKey: boolean) {
  await act(async () => {
    expect(
      handleWorkbenchShortcut(
        {
          key: "g",
          code: "KeyG",
          ctrlKey: platform === "windows",
          metaKey: platform === "macOS",
          altKey: false,
          shiftKey,
          target: document.activeElement,
        },
        { projectOrder: [], switchToProjectIndex: () => undefined },
        platform === "macOS",
      ),
    ).toBe(true);
  });
}

test("Page Find matches across formatting, reveals toggles, navigates with Enter and both platform shortcuts, and replaces", async () => {
  const editor = makeEditor("page");
  const view = render(
    <ContentSearchProvider>
      <ContentSearchSurface />
      <Editor editor={editor} contextId="page" />
    </ContentSearchProvider>,
  );
  const input = await open(editor);
  await waitFor(() => expect(input).toHaveFocus());
  expect(view.container.querySelectorAll(".nfm-search-match").length).toBeGreaterThan(1);
  const toggle = view.container.querySelector<HTMLElement>(".bn-toggle-wrapper")!;
  if (toggle.dataset.showChildren === "true")
    fireEvent.click(toggle.querySelector(".bn-toggle-button")!);
  expect(toggle.dataset.showChildren).toBe("false");
  await act(async () => {
    fireEvent.keyDown(input, { key: "Enter" });
  });
  await waitFor(() => expect(getNfmSearchState(editor).activeIndex).toBe(1));
  await waitFor(() => expect(toggle.dataset.showChildren).toBe("true"));
  await act(async () => {
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
  });
  await waitFor(() => expect(getNfmSearchState(editor).activeIndex).toBe(0));
  expect(input).toHaveFocus();
  for (const platform of ["macOS", "windows"] as const) {
    await shortcut(platform, false);
    await waitFor(() => expect(getNfmSearchState(editor).activeIndex).toBe(1));
    await shortcut(platform, true);
    await waitFor(() => expect(getNfmSearchState(editor).activeIndex).toBe(0));
  }
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Show replace controls" }));
  });
  await act(async () => {
    fireEvent.change(screen.getByRole("textbox", { name: "Replace text" }), {
      target: { value: "moved" },
    });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Replace current match" }));
  });
  await waitFor(() => expect(getNfmSearchState(editor).totalMatches).toBe(1));
  expect(editor.prosemirrorState.doc.textContent).toContain("moved");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Replace all matches" })).not.toBeDisabled(),
  );
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Replace all matches" }));
  });
  await waitFor(() => expect(editor.prosemirrorState.doc.textContent).toBe("movedDetailsmoved"));
  await waitFor(() => expect(find.resultLabel).toBe("No results"));
});

test("Page Find highlights without taking the caret, follows edits, and hands its match over on Escape", async () => {
  const editor = makeEditor("caret");
  render(
    <ContentSearchProvider>
      <ContentSearchSurface />
      <Editor editor={editor} contextId="caret" />
    </ContentSearchProvider>,
  );
  const input = await open(editor);
  await act(async () => {
    fireEvent.keyDown(input, { key: "Enter" });
  });
  await waitFor(() => expect(find.resultLabel).toBe("2 / 2 results"));
  const second = getNfmSearchState(editor).activeMatch!;
  expect(editor.prosemirrorState.selection.empty).toBe(true);

  // The person clicks into another Block and types an earlier occurrence of the query.
  await act(async () => {
    editor.setTextCursorPosition("toggle-caret", "end");
    editor.focus();
    editor.transact((tr) => tr.insertText(" migration"));
  });
  const caret = editor.prosemirrorState.selection.from;
  await waitFor(() => expect(find.resultLabel).toBe("3 / 3 results"));
  const { activeMatch } = getNfmSearchState(editor);
  expect(activeMatch?.from).toBe(second.from + " migration".length);
  expect(editor.prosemirrorState.selection.empty).toBe(true);
  expect(editor.prosemirrorState.selection.from).toBe(caret);

  await act(async () => {
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Search Page" }), { key: "Escape" });
  });
  expect(editor.prosemirrorView?.hasFocus()).toBe(true);
  const { from, to } = editor.prosemirrorState.selection;
  expect({ from, to }).toEqual({ from: activeMatch!.from, to: activeMatch!.to });
  expect(getNfmSearchState(editor).query).toBe("");
});

test("Page Find leaves the caret on the toggle when its match has been folded away", async () => {
  const editor = makeEditor("folded");
  const view = render(
    <ContentSearchProvider>
      <ContentSearchSurface />
      <Editor editor={editor} contextId="folded" />
    </ContentSearchProvider>,
  );
  const input = await open(editor);
  await act(async () => {
    fireEvent.keyDown(input, { key: "Enter" });
  });
  await waitFor(() => expect(getNfmSearchState(editor).activeIndex).toBe(1));
  const toggle = view.container.querySelector<HTMLElement>(".bn-toggle-wrapper")!;
  await waitFor(() => expect(toggle.dataset.showChildren).toBe("true"));
  await act(async () => {
    fireEvent.click(toggle.querySelector(".bn-toggle-button")!);
  });
  await act(async () => {
    fireEvent.keyDown(input, { key: "Escape" });
  });
  expect(editor.prosemirrorView?.hasFocus()).toBe(true);
  expect(toggle.dataset.showChildren).toBe("false");
  const { selection } = editor.prosemirrorState;
  expect(selection.empty).toBe(true);
  expect(selection.$from.parent.textContent).toBe("Details");
  expect(selection.$from.parentOffset).toBe("Details".length);
});

test("Page reveal activates the addressed Block and focused child editors retain one Find", async () => {
  const parent = makeEditor("parent");
  const child = makeEditor("child");
  render(
    <ContentSearchProvider>
      <ContentSearchSurface />
      <Editor editor={parent} contextId="parent">
        <Editor editor={child} contextId="child" />
      </Editor>
    </ContentSearchProvider>,
  );
  await open(parent);
  await open(child);
  await act(async () => {
    find.requestOpen({
      preferredDomain: "page",
      contextId: "child",
      query: "migration",
      pageReveal: {
        kind: "page-search",
        place: "text",
        blockId: "second-child",
        text: "migration",
      },
    });
  });
  await waitFor(() => expect(getNfmSearchState(child).activeIndex).toBe(1));
  await waitFor(() => expect(getNfmSearchState(parent).totalMatches).toBe(0));
  expect(screen.getAllByRole("textbox", { name: "Search Page" })).toHaveLength(1);
  await act(async () => {
    child.updateBlock("second-child", { content: "Changed" });
    find.requestOpen({
      preferredDomain: "page",
      contextId: "child",
      query: "migration",
      pageReveal: {
        kind: "page-search",
        place: "text",
        blockId: "second-child",
        text: "migration",
      },
    });
  });
  await waitFor(() => expect(find.state.loadingDomain).toBeNull());
  await waitFor(() => expect(find.state.activeIndexByDomain.page).toBe(-1));
  expect(getNfmSearchState(child).activeMatch).toBeNull();
  await shortcut("macOS", false);
  await waitFor(() => expect(getNfmSearchState(child).activeIndex).toBe(0));
  await act(async () => {
    find.close();
  });
  await open(parent);
  expect(getNfmSearchState(child).totalMatches).toBe(0);
});

test("Find stays inside a dialog's Page editor and read-only Pages omit Replace", async () => {
  const editor = makeEditor("dialog");
  editor.isEditable = false;
  const view = render(
    <ContentSearchProvider>
      <ContentSearchSurface />
      <div data-slot="codex-dialog-overlay" />
      <div role="dialog" aria-label="Page">
        <Editor editor={editor} contextId="dialog" />
      </div>
    </ContentSearchProvider>,
  );
  await act(async () => {
    find.requestOpen({ preferredDomain: "page", contextId: "dialog", query: "migration" });
  });
  const input = await screen.findByRole("textbox", { name: "Search Page" });
  await waitFor(() => expect(getNfmSearchState(editor).totalMatches).toBe(2));
  expect(input.closest('[role="dialog"]')).toBe(view.getByRole("dialog", { name: "Page" }));
  expect(screen.queryByRole("button", { name: "Show replace controls" })).toBeNull();

  // Repeating the shortcut has nowhere else to go, and what the dialog showed leaves with it.
  await act(async () => find.requestOpen());
  expect(find.state.domain).toBe("page");
  expect(input).toHaveFocus();
  await act(async () => {
    view.rerender(
      <ContentSearchProvider>
        <ContentSearchSurface />
      </ContentSearchProvider>,
    );
  });
  await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
});

test("Find searches the chat with the keyboard and gives the keyboard back", async () => {
  render(<ChatsBesideEachOther />);
  for (const name of ["main", "side", "main"]) {
    const composer = screen.getByRole("textbox", { name: `Message ${name}` });
    await act(async () => {
      composer.focus();
      find.requestOpen({ query: "Hello" });
    });
    const field = screen.getByPlaceholderText("Search chat…");
    expect(field).toHaveFocus();
    await waitFor(() =>
      expect(find.state.resultByDomain.conversation?.matches[0]?.contextId).toBe(name),
    );
    // A search leaves the reader at what it found.
    await act(async () => fireEvent.keyDown(field, { key: "Escape" }));
    expect(screen.getByTestId(`${name} messages`)).toHaveFocus();

    // Without one, Find leaves no trace.
    await act(async () => {
      composer.focus();
      find.requestOpen();
      find.setQuery("");
    });
    await act(async () =>
      fireEvent.keyDown(screen.getByPlaceholderText("Search chat…"), { key: "Escape" }),
    );
    await waitFor(() => expect(composer).toHaveFocus());
  }
});

test.each(["a message", "an embedded page"])(
  "Find chosen in a dialog over %s is for what lies behind it, and waits for it to close",
  async (place) => {
    // The window follows the keyboard from its start on.
    beginWorkbenchFocus();
    const view = render(<ChatsBesideEachOther />);
    const composer = screen.getByRole("textbox", { name: "Message main" });
    const page = embedPage(composer.parentElement!, 1);
    await act(async () => (place === "a message" ? composer.focus() : enterEmbeddedPage(page)));
    view.rerender(
      <ChatsBesideEachOther>
        <div data-slot="codex-dialog-overlay" />
        <div role="dialog" aria-label="Commands">
          <input aria-label="Command" />
        </div>
      </ChatsBesideEachOther>,
    );
    await act(async () => {
      leaveEmbeddedPage(page);
      screen.getByRole("textbox", { name: "Command" }).focus();
      find.requestOpen({ query: "Hello" });
    });
    expect(screen.queryByPlaceholderText("Search chat…")).toBeNull();
    await act(async () => {
      // Closing takes a dialog a few frames.
      for (let frame = 0; frame < 3; frame += 1)
        await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    await act(async () => view.rerender(<ChatsBesideEachOther />));
    await waitFor(() => expect(screen.getByPlaceholderText("Search chat…")).toHaveFocus());
    await waitFor(() =>
      expect(find.state.resultByDomain.conversation?.matches[0]?.contextId).toBe("main"),
    );
  },
);
