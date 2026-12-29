import { act, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import "@/globals.css";
import { NodexTooltipProvider } from "@/components/ui/tooltip";
import { writeMessage } from "@/test/message-editor";
import { TestQueryProvider } from "@/test/query";
import { installRendererThemeFixture } from "@/test/renderer-theme";
import { renderWithMaitai } from "@/test/thread-maitai";
import type { ThreadTranscriptBlockModel } from "../../thread-stage-types";
import { UserMessageBubble } from "./local-conversation-block-leaves";

installRendererThemeFixture();

const block: ThreadTranscriptBlockModel = {
  id: "message",
  turnId: "turn",
  createdAt: 1,
  updatedAt: 1,
  searchableText: "Original request",
  type: "userMessage",
  userMessageActions: { canEdit: true, sentAtMs: null },
  entry: {
    threadId: "thread",
    turnId: "turn",
    itemId: "message",
    type: "user_message",
    kind: "userMessage",
    semanticKind: "userMessage",
    role: "user",
    markdownText: "Original request",
    createdAt: 1,
    updatedAt: 1,
  },
};

test("editing focuses at the end, grows between two and six lines, and sends what it says", async () => {
  const onEditUserTurn = vi.fn(async () => {});
  const view = renderWithMaitai(
    <NodexTooltipProvider>
      <div style={{ width: 640 }}>
        <UserMessageBubble
          block={block}
          isLatestTurn
          isStreamingTurn={false}
          onEditUserTurn={onEditUserTurn}
        />
      </div>
    </NodexTooltipProvider>,
    { wrapper: TestQueryProvider },
  );
  await act(async () => {
    await userEvent.click(view.getByRole("button", { name: "Edit message" }));
  });
  const editor = await view.findByRole("textbox", { name: "Edit message" });
  // The message is its own scroller, within the form.
  const scroller = editor.parentElement!;
  const height = () => scroller.getBoundingClientRect().height;
  expect(document.activeElement).toBe(editor);
  const caret = document.getSelection()!;
  expect(caret.isCollapsed && caret.anchorOffset === caret.anchorNode!.textContent!.length).toBe(
    true,
  );
  expect(height()).toBe(40);

  await writeMessage(editor, "First\nSecond\nThird\nFourth");
  expect(height()).toBe(80);
  expect(scroller.scrollHeight).toBe(scroller.clientHeight);

  await writeMessage(
    editor,
    Array.from({ length: 30 }, (_, index) => `Line ${index + 1}`).join("\n"),
  );
  expect(height()).toBe(120);
  expect(scroller.scrollHeight).toBeGreaterThan(scroller.clientHeight);
  expect(getComputedStyle(scroller).overflowY).toBe("auto");
  scroller.scrollTop = scroller.scrollHeight;
  expect(scroller.scrollTop).toBeGreaterThan(0);

  await writeMessage(editor, "Revised request");
  expect(height()).toBe(40);
  await act(async () => {
    await userEvent.click(view.getByRole("button", { name: "Send" }));
  });
  await waitFor(() => expect(view.queryByRole("textbox", { name: "Edit message" })).toBeNull());
  expect(onEditUserTurn).toHaveBeenCalledExactlyOnceWith({
    threadId: "thread",
    turnId: "turn",
    message: "Revised request",
    images: [],
    recordings: [],
    pastedTexts: [],
  });
});
