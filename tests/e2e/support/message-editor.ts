import type { Locator } from "@playwright/test";

/** Puts Markdown into a message as a paste does. `fill` types its marks as the characters they are. */
export const pasteIntoMessage = (field: Locator, markdown: string): Promise<void> =>
  field.evaluate((element, text) => {
    const transfer = new DataTransfer();
    transfer.setData("text/plain", text);
    element.focus();
    element.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }),
    );
  }, markdown);

/** Selects from one place to another in a message of a single line, backward when `to` is first. */
export const selectInMessage = (field: Locator, from: number, to: number): Promise<void> =>
  field.evaluate(
    (element, { from, to }) => {
      const text = element.querySelector("p")!.firstChild!;
      element.focus();
      element.ownerDocument.getSelection()!.setBaseAndExtent(text, from, text, to);
    },
    { from, to },
  );

/** Where the selection starts and ends, in the order it was made. */
export const selectedInMessage = (field: Locator): Promise<number[]> =>
  field.evaluate((element) => {
    const selection = element.ownerDocument.getSelection()!;
    return element.contains(selection.focusNode)
      ? [selection.anchorOffset, selection.focusOffset]
      : [];
  });
