import { expect, type Locator } from "@playwright/test";
import type { Editor } from "@tiptap/core";

/**
 * Clicks a line of an editor and puts the caret behind its last letter. The editor learns of native
 * caret movement a moment later, and keys sent before that can still write where the click was.
 */
export async function placeCaretAtLineEnd(line: Locator): Promise<void> {
  await line.click();
  await expect(async () => {
    await line.page().keyboard.press(process.platform === "darwin" ? "Meta+ArrowRight" : "End");
    const settled = await line.evaluate((element) => {
      // Tiptap leaves its editor on the element it edits.
      const { editor } = element.closest(".ProseMirror") as unknown as { editor: Editor };
      const { empty, $head } = editor.state.selection;
      return (
        empty &&
        $head.parentOffset === $head.parent.content.size &&
        element.contains(editor.view.domAtPos($head.pos).node)
      );
    });
    expect(settled).toBe(true);
  }).toPass();
}
