import { BlockNoteEditor } from "@blocknote/core";
import { BlockNoteViewRaw } from "@blocknote/react";
import { act, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import "../../../globals.css";
import { NodexTooltipProvider } from "@/components/ui/tooltip";
import { renderWithQuery as render } from "@/test/query";
import { NfmLinkToolbar } from "./nfm-link-toolbar";
import { NfmLinkToolbarController } from "./nfm-link-toolbar-controller";
import { nfmSchema } from "./nfm-schema";

const OLD_URL = "https://example.com/old";
const NEW_URL = "https://example.com/new";

const createEditor = () =>
  BlockNoteEditor.create({
    schema: nfmSchema,
    initialContent: [
      // Above the link, because the toolbar opens below it.
      { id: "plain", type: "paragraph", content: "No link here" },
      {
        id: "linked",
        type: "paragraph",
        content: ["Read ", { type: "link", href: OLD_URL, content: "the notes" }, " first"],
      },
    ],
  });

describe("link toolbar", () => {
  let editor: ReturnType<typeof createEditor>;
  let view: ReturnType<typeof render>;

  const linkUrls = () =>
    [...(editor.domElement?.querySelectorAll("a[href]") ?? [])].map((link) =>
      link.getAttribute("href"),
    );
  const perform = async (gesture: () => Promise<unknown>) => {
    await act(async () => {
      await gesture();
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
  };
  const hoverLink = async () => {
    const link = view.getByText("the notes");
    await perform(() => userEvent.hover(view.getByText("No link here")));
    // A pointer keeps moving once it is over the link.
    await perform(() => userEvent.hover(link, { position: { x: 4, y: 4 } }));
    await perform(() => userEvent.hover(link, { position: { x: 8, y: 6 } }));
    return await view.findByRole("toolbar", { name: "Link actions" });
  };

  beforeEach(() => {
    editor = createEditor();
    view = render(
      <NodexTooltipProvider>
        <BlockNoteViewRaw
          editor={editor}
          formattingToolbar={false}
          linkToolbar={false}
          slashMenu={false}
          sideMenu={false}
          tableHandles={false}
          emojiPicker={false}
        >
          <NfmLinkToolbarController linkToolbar={NfmLinkToolbar} />
        </BlockNoteViewRaw>
      </NodexTooltipProvider>,
    );
  });

  afterEach(() => {
    view.unmount();
    editor._tiptapEditor.destroy();
  });

  test("edits a hovered link in place, and stays while the pointer is elsewhere", async () => {
    await hoverLink();
    await perform(() => userEvent.click(view.getByRole("button", { name: "Edit" })));
    const url = view.getByRole("textbox", { name: "Type or paste a link" });
    await perform(() => userEvent.hover(view.getByText("No link here")));
    await perform(() => userEvent.fill(url, NEW_URL));
    expect(url.isConnected).toBe(true);
    await perform(() => userEvent.type(url, "{Enter}"));

    await waitFor(() => expect(view.queryByRole("toolbar")).toBeNull());
    expect(linkUrls()).toEqual([NEW_URL]);
    expect(editor.prosemirrorState.doc.textContent).toBe("No link hereRead the notes first");
  });

  test("clears a hovered link and keeps its text", async () => {
    await hoverLink();
    await perform(() => userEvent.click(view.getByRole("button", { name: "Clear" })));

    await waitFor(() => expect(view.queryByRole("toolbar")).toBeNull());
    expect(linkUrls()).toEqual([]);
    expect(editor.prosemirrorState.doc.textContent).toBe("No link hereRead the notes first");
  });
});
