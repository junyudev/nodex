import { BlockNoteEditor } from "@blocknote/core";
import { BlockNoteView } from "@blocknote/shadcn";
import { TextSelection } from "@tiptap/pm/state";
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { NodexTooltipProvider } from "@/components/ui/tooltip";
import { showPageAnnotationView } from "@/features/local-conversation/page-annotation-views";
import { useThreadTextSelectionDraft } from "@/features/local-conversation/thread-text-selection-draft";
import { ThreadTextSelectionAttachments } from "@/features/local-conversation/view/thread-text-selection-attachments";
import { createMaitaiStore, MaitaiProvider } from "@/lib/maitai";
import { installCommandKeymapFixture } from "@/test/command-keymap";
import { renderWithQuery as render } from "@/test/query";
import "../../../globals.css";
import { NfmChatSendShortcutController } from "./nfm-chat-send-shortcut-controller";
import { createNfmEditorExtensions, NFM_DISABLED_EXTENSIONS } from "./nfm-editor-extensions";
import { NfmFormattingToolbar } from "./nfm-formatting-toolbar";
import { NfmFormattingToolbarController } from "./nfm-formatting-toolbar-controller";
import { nfmSchema } from "./nfm-schema";
import { NfmSideMenuOpenProvider, NfmSideMenuShortcutController } from "./nfm-side-menu";
import { NfmTextAnnotationProvider } from "./nfm-text-annotation";

installCommandKeymapFixture();

vi.mock("@/features/local-conversation/view/composer/use-composer-dictation", () => ({
  useComposerDictation: () => ({ isDictating: false, isStarting: false, isTranscribing: false }),
}));

const chat = { kind: "session", sessionId: "beside" } as const;
const pageId = "0199a1b2-c3d4-7e5f-8a6b-7c8d9e0f1a2b";
type PageEditor = typeof nfmSchema.BlockNoteEditor;

const editors: PageEditor[] = [];
afterEach(() => {
  cleanup();
  for (const editor of editors.splice(0)) editor._tiptapEditor.destroy();
});

function createEditor(): PageEditor {
  const editor = BlockNoteEditor.create({
    schema: nfmSchema,
    disableExtensions: [...NFM_DISABLED_EXTENSIONS],
    extensions: createNfmEditorExtensions(),
    initialContent: [
      { id: "alpha", type: "paragraph", content: "Launch ships on Friday at noon." },
      { id: "empty", type: "paragraph" },
    ],
  });
  editors.push(editor);
  return editor;
}

function Page({ editor }: { editor: PageEditor }) {
  return (
    <div className="nfm-editor" style={{ width: 520, height: 160, marginTop: 90 }}>
      <BlockNoteView
        editor={editor}
        formattingToolbar={false}
        linkToolbar={false}
        slashMenu={false}
        sideMenu={false}
        tableHandles={false}
      >
        <NfmTextAnnotationProvider
          chat={chat}
          pageId={pageId}
          pageTitle="Launch plan"
          active
          onAnnotate={() => {}}
        >
          <NfmSideMenuOpenProvider>
            <NfmChatSendShortcutController />
            <NfmSideMenuShortcutController />
            <NfmFormattingToolbarController formattingToolbar={NfmFormattingToolbar} />
          </NfmSideMenuOpenProvider>
        </NfmTextAnnotationProvider>
      </BlockNoteView>
    </div>
  );
}

function Composer() {
  const { draft, editAnnotation, removeAnnotation } = useThreadTextSelectionDraft(chat);
  return (
    <div data-testid="composer">
      <ThreadTextSelectionAttachments
        context={draft}
        onEditAnnotation={(id) => {
          showPageAnnotationView(chat, pageId);
          editAnnotation(id);
        }}
        onRemoveAnnotation={removeAnnotation}
      />
      <output>{draft.textAnnotations.map(({ text }) => text).join("|")}</output>
    </div>
  );
}

const settle = () =>
  act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await Promise.resolve();
  });

async function openPages(count = 1) {
  const pages = Array.from({ length: count }, createEditor);
  const view = render(
    <MaitaiProvider store={createMaitaiStore()}>
      <NodexTooltipProvider>
        <Composer />
        {pages.map((editor, index) => (
          <Page key={index} editor={editor} />
        ))}
      </NodexTooltipProvider>
    </MaitaiProvider>,
  );
  await settle();
  return { view, pages, composer: within(view.getByTestId("composer")) };
}

async function select(editor: PageEditor, text: string) {
  let from = -1;
  editor.prosemirrorState.doc.descendants((node, position) => {
    const index = node.isText ? node.text!.indexOf(text) : -1;
    if (index >= 0) from = position + index;
  });
  await act(async () => {
    editor.focus();
    editor.transact((transaction) =>
      transaction.setSelection(TextSelection.create(transaction.doc, from, from + text.length)),
    );
  });
  await settle();
}

async function pressModified(editor: PageEditor, key: KeyboardEventInit) {
  const mac = /Mac|iPhone|iPad|iPod/.test(navigator.platform);
  await act(async () => {
    fireEvent.keyDown(editor.domElement!, {
      ...key,
      metaKey: mac,
      ctrlKey: !mac,
    });
    await Promise.resolve();
  });
}

const pressAnnotate = (editor: PageEditor) =>
  pressModified(editor, { key: ".", code: "Period", shiftKey: true });

test("comments on a selection in place and keeps its quote current until it is sent", async () => {
  const { view, pages, composer } = await openPages();
  const editor = pages[0]!;
  await select(editor, "Friday");
  const annotate = await view.findByRole("button", { name: "Annotate" });
  await act(async () => {
    await userEvent.click(annotate);
  });

  const note = await view.findByRole("textbox", { name: "Note" });
  await waitFor(() => expect(document.activeElement).toBe(note));
  expect(view.queryByRole("toolbar", { name: "Text actions" })).toBeNull();
  await act(async () => {
    await userEvent.fill(note, "Move to Monday");
    await userEvent.keyboard("{Enter}");
  });
  const pin = await view.findByRole("button", { name: "Page annotation 1" });
  expect(view.queryByRole("textbox", { name: "Note" })).toBeNull();
  expect(composer.getByRole("status").textContent).toBe("Friday");

  const before = pin.getBoundingClientRect();
  await act(async () => {
    editor.transact((transaction) => transaction.insertText("The new ", 3));
  });
  await waitFor(() => expect(pin.getBoundingClientRect().left).toBeGreaterThan(before.left));
  await select(editor, "day");
  await act(async () => {
    editor.insertInlineContent("ay night, F");
  });
  await waitFor(() => expect(composer.getByRole("status").textContent).toMatch(/^Fri.+/u));

  await act(async () => {
    editor.removeBlocks(["alpha"]);
  });
  await waitFor(() => expect(view.queryByRole("button", { name: "Page annotation 1" })).toBeNull());
  // The words it was made on stay with the comment, which can still be edited or removed.
  expect(composer.getByRole("status").textContent).toMatch(/^Fri.+/u);
  await act(async () => {
    await userEvent.click(composer.getByRole("button", { name: "1 annotation" }));
  });
  const edit = await view.findByRole("button", { name: "Edit annotation 1" });
  await act(async () => {
    await userEvent.click(edit);
  });
  expect(((await view.findByRole("textbox", { name: "Note" })) as HTMLTextAreaElement).value).toBe(
    "Move to Monday",
  );
});

test("the shortcut annotates a caret's Block, and only the view in use shows the comment", async () => {
  const { view, pages, composer } = await openPages(2);
  const [first, second] = pages as [PageEditor, PageEditor];
  await act(async () => {
    first.setTextCursorPosition("empty");
    first.focus();
  });
  await pressAnnotate(first);
  expect(composer.getByRole("status").textContent).toBe("");

  await act(async () => {
    first.setTextCursorPosition("alpha", "end");
  });
  await pressAnnotate(first);
  await view.findByRole("textbox", { name: "Note" });
  expect(composer.getByRole("status").textContent).toBe("Launch ships on Friday at noon.");
  // Both views draw the pin; one comment editor cannot take focus from another.
  expect(view.getAllByRole("button", { name: "Page annotation 1" })).toHaveLength(2);
  expect(view.getAllByRole("textbox", { name: "Note" })).toHaveLength(1);
  expect(second.domElement?.isConnected).toBe(true);

  await act(async () => {
    await userEvent.keyboard("{Escape}");
  });
  await waitFor(() => expect(composer.getByRole("status").textContent).toBe(""));
});

test("annotating from the Block menu leaves focus in the comment as the menu closes", async () => {
  const { view, pages, composer } = await openPages();
  const editor = pages[0]!;
  await act(async () => {
    editor.setTextCursorPosition("alpha", "end");
    editor.focus();
  });
  await pressModified(editor, { key: "/", code: "Slash" });
  const menu = await view.findByRole("dialog", { name: "Block actions" });
  await act(async () => {
    await userEvent.click(within(menu).getByRole("option", { name: "Annotate" }));
  });
  await waitFor(() => expect(menu.isConnected).toBe(false));
  await settle();
  expect(document.activeElement).toBe(await view.findByRole("textbox", { name: "Note" }));
  expect(composer.getByRole("status").textContent).toBe("Launch ships on Friday at noon.");
});
