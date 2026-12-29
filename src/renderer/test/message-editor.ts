import { act, fireEvent } from "@testing-library/react";

/*
 * Works a message editor from outside, as a person does: through its keys, its clipboard and the
 * document's selection. Its text is the Markdown it would copy.
 */

function selectAll(editor: HTMLElement): void {
  const apple = /Mac|iP(?:hone|ad|od)/u.test(navigator.platform);
  fireEvent.keyDown(editor, { key: "a", code: "KeyA", ctrlKey: !apple, metaKey: apple });
}

function dispatchClipboard(editor: HTMLElement, type: string, data: Map<string, string>): void {
  const event = new Event(type, { bubbles: true, cancelable: true });
  // Neither jsdom nor Chromium lets a script fill a real transfer for these events.
  Object.defineProperty(event, "clipboardData", {
    value: {
      files: [],
      items: [],
      types: [...data.keys()],
      getData: (format: string) => data.get(format) ?? "",
      setData: (format: string, value: string) => void data.set(format, value),
      clearData: () => data.clear(),
    },
  });
  fireEvent(editor, event);
}

/** Pastes at the selection. */
export async function pasteIntoMessage(
  editor: HTMLElement,
  data: Readonly<Record<string, string>>,
): Promise<void> {
  await act(async () => {
    dispatchClipboard(editor, "paste", new Map(Object.entries(data)));
    await Promise.resolve();
  });
}

/** Replaces everything the message says. */
export async function writeMessage(editor: HTMLElement, text: string): Promise<void> {
  selectAll(editor);
  if (text) return pasteIntoMessage(editor, { "text/plain": text });
  await act(async () => {
    fireEvent.keyDown(editor, { key: "Backspace", code: "Backspace", keyCode: 8 });
    await Promise.resolve();
  });
}

/** What the message says now. Leaves all of it selected. */
export function readMessage(editor: HTMLElement): string {
  const data = new Map<string, string>();
  selectAll(editor);
  dispatchClipboard(editor, "copy", data);
  return data.get("text/plain") ?? "";
}

/** Selects words the message shows on one line. */
export function selectInMessage(editor: HTMLElement, words: string, backward = false): void {
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const from = node.textContent!.indexOf(words);
    if (from < 0) continue;
    const to = from + words.length;
    const [anchor, focus] = backward ? [to, from] : [from, to];
    document.getSelection()!.setBaseAndExtent(node, anchor, node, focus);
    // The browser reports this a task later. Shortly after gaining focus an editor puts back any
    // selection it has not heard of, which a script is quick enough to run into.
    document.dispatchEvent(new Event("selectionchange"));
    return;
  }
  throw new Error(`The message does not show “${words}”`);
}
