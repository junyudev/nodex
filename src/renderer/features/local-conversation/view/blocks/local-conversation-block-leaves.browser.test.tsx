import { act, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";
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

const originalApi = window.api;
afterEach(() => {
  window.api = originalApi;
});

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

test("a message Mods changed keeps the person's words and opens the ones the Agent read", async () => {
  const keepOut = { modId: "keep-out", name: "Keep Out" };
  const translate = { modId: "translate", name: "Translate" };
  const view = renderWithMaitai(
    <NodexTooltipProvider>
      <UserMessageBubble
        block={{
          ...block,
          entry: {
            ...block.entry,
            markdownText: "用 [API key hidden] 部署",
            messageMods: {
              messageId: "message",
              text: "Deploy with [API key hidden]",
              notes: [{ name: "Translate", text: "Answer in Chinese." }],
              changes: [
                { kind: "hid", ...keepOut, hidden: [{ label: "API key", count: 1 }] },
                { kind: "rewrote", ...translate },
                // The check after the rewrite hid one more.
                { kind: "hid", ...keepOut, hidden: [{ label: "API key", count: 1 }] },
              ],
            },
          },
        }}
        isLatestTurn
        isStreamingTurn={false}
      />
    </NodexTooltipProvider>,
    { wrapper: TestQueryProvider },
  );
  expect(view.getByText("用 [API key hidden] 部署")).toBeTruthy();
  await act(async () => {
    await userEvent.click(
      view.getByRole("button", { name: "API key ×2 hidden by Keep Out · Rewritten by Translate" }),
    );
  });
  const words = await view.findByRole("dialog", { name: "What the Agent reads" });
  expect(words.textContent).toContain("Deploy with [API key hidden]");
  expect(words.querySelector("mark")?.textContent).toBe("[API key hidden]");
  expect(words.textContent).toContain("Note from TranslateAnswer in Chinese.");
});

test("a message can go without the Mod that is rewriting it", async () => {
  let accept = false;
  const skipped = vi.fn();
  window.api = {
    on: () => () => {},
    invoke: async (channel, input) => {
      if (channel !== "agent-plugins:message-skip-rewrite") return null;
      skipped(input);
      return accept ? { ok: true, value: null } : { ok: false, error: { message: "Offline" } };
    },
  };
  const message = (isStreamingTurn: boolean) => (
    <NodexTooltipProvider>
      <UserMessageBubble
        block={{
          ...block,
          entry: {
            ...block.entry,
            messageMods: {
              messageId: "message",
              text: "Original request",
              notes: [],
              changes: [],
              rewriting: [{ modId: "translate", name: "Translate" }],
            },
          },
        }}
        isLatestTurn
        isStreamingTurn={isStreamingTurn}
      />
    </NodexTooltipProvider>
  );
  const view = renderWithMaitai(message(true), { wrapper: TestQueryProvider });
  const skip = async () =>
    act(async () => {
      await userEvent.click(view.getByRole("button", { name: "Send without it" }));
    });
  expect(view.getByRole("status").textContent).toBe("Translate is rewriting…");
  await skip();
  // A refused request leaves the choice with the person.
  await view.findByRole("button", { name: "Send without it" });
  accept = true;
  await skip();
  await waitFor(() => expect(view.queryByRole("button", { name: "Send without it" })).toBeNull());
  expect(skipped.mock.calls).toEqual([["message"], ["message"]]);
  // After Stop nobody rewrites it any more.
  view.rerender(message(false));
  expect(view.queryByRole("status")).toBeNull();
});
