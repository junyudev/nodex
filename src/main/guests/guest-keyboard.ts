import { randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import {
  webContents,
  webFrameMain,
  type BrowserWindow,
  type WebContents,
  type WebFrameMain,
} from "electron";
import type { EmbeddedPageHandover, IpcEvents } from "../../shared/ipc-api";
import { safeSendToWindow } from "../ipc-safe-send";
import { hearOut, onGuestPress } from "./guest-press";

/**
 * Where the keyboard is in the pages that a window embeds, so that each gets it back there.
 *
 * A window can only hand the keyboard to a page as a whole. Chromium puts it in the page's main
 * document then, and a field in one of its frames that had it before loses it for good: what
 * someone types once they have closed a menu over the page would go nowhere. So Main remembers the
 * frame, the frame remembers its field, and Main takes the page back there.
 */
interface EmbeddedPage {
  readonly contents: WebContents;
  readonly window: BrowserWindow;
  /** Where the page has the keyboard, or gets it back. */
  place?: KeyboardPlace;
  /** Nobody has pressed or typed in the page since it lost the keyboard. */
  isAway: boolean;
  /** The number of the last press in the page. */
  press: number;
  /** Settles with the next press that Electron announces in the page. */
  nextPress: Promise<void>;
  /** The page is still being taken there. */
  move?: Promise<void>;
}

export interface KeyboardPlace {
  readonly frameId: number;
  /** Who has the frame keep its field before taking the keyboard back. */
  readonly keptBy?: Keeper;
}

/** What takes someone out of a field. Both can at once, so a document remembers it for each. */
type Keeper = "keyboard" | "search";

type PageKey = Pick<WebContents, "id">;

const pages = new WeakMap<PageKey, EmbeddedPage>();
/** The page that has the keyboard of a window, as of the last look. */
const holders = new WeakMap<BrowserWindow, EmbeddedPage>();

/**
 * Follows the keyboard through a window's own document and the pages it embeds. Nothing tells Main
 * when it moves, so Main looks where it is at every key and every movement of the mouse, and
 * again once the document that received a press has dealt with it.
 */
export function followKeyboard(window: BrowserWindow): void {
  const channel = "embedded-page:pressed" satisfies keyof IpcEvents;
  let presses = 0;
  const lookAtInputTo = (contents: WebContents, page?: EmbeddedPage) => {
    contents.on("before-input-event", (_event, { type }) =>
      look(window, type === "keyDown" ? page : undefined),
    );
    contents.on("before-mouse-event", () => look(window));
  };
  lookAtInputTo(window.webContents);
  window.webContents.on("did-attach-webview", (_event, contents) => {
    const nextPress = nextPressIn(contents);
    const page: EmbeddedPage = { contents, isAway: true, nextPress, press: 0, window };
    pages.set(contents, page);
    lookAtInputTo(contents, page);
    // A press supersedes a return to the previous field even before Chromium moves the focus.
    onGuestPress(contents, () => {
      page.isAway = false;
      page.place = undefined;
      page.press = ++presses;
      page.nextPress = nextPressIn(contents);
      safeSendToWindow(window, channel, [presses]);
    });
    keepKeyboardOnPage(page);
    followKeyboardInFrames(page);
  });
}

/** Keeps the keyboard in a page when the frame that has it goes away, alone or with the document. */
function keepKeyboardOnPage(page: EmbeddedPage): void {
  const { contents } = page;
  contents.on("did-navigate", () => {
    page.place = undefined;
    void contents.mainFrame.executeJavaScript(KEEP_KEYBOARD_ON_REMOVAL).catch(() => undefined);
    handOverAgain(page);
  });
}

/**
 * Has a page get the keyboard once more if Chromium has lost it. Chromium forgets which frame had it
 * once that is gone, and sends the keys to the window then. But the page and the window both still
 * believe that the page has it, so neither asks for it. Only the window can hand it over again, if
 * nothing else there has taken it meanwhile.
 */
function handOverAgain({ contents, window }: EmbeddedPage): void {
  if (window.isDestroyed() || window.webContents.focusedFrame) return;
  const channel = "embedded-page:keyboard-lost" satisfies keyof IpcEvents;
  safeSendToWindow(window, channel, [contents.id]);
}

/**
 * Follows presses in each new document and keeps the first one in the frame that received it.
 *
 * Every process that shows a part of a page has to know which document has its keyboard. One of
 * another site that does not know decides on the main document once the page gets the keyboard for
 * the first time, and takes it there from the field that was pressed. So each is told beforehand,
 * unless a frame has the focus of the page already and would lose it.
 */
function followKeyboardInFrames(page: EmbeddedPage): void {
  const { contents, window } = page;
  const tell = async (frame: WebFrameMain) => {
    const isInFrame = "!!document.activeElement?.contentWindow";
    if (await contents.mainFrame.executeJavaScript(isInFrame)) return;
    if (holders.get(window) !== page) await frame.executeJavaScript("top.focus()");
  };
  contents.on("did-frame-navigate", (_event, _url, _code, _status, isMainFrame, ...frameId) => {
    const frame = isMainFrame ? contents.mainFrame : webFrameMain.fromId(...frameId);
    if (!frame) return;
    void followPresses(page, frame).catch(() => undefined);
    if (frame.processId !== contents.mainFrame.processId) void tell(frame).catch(() => undefined);
  });
}

/**
 * Main can hear both halves of a tap while Chromium still names the previous frame. If the
 * window takes the keyboard then, even the next mouse movement leaves that old place intact.
 * The document's focus event also comes too early. By focusin, or mouseup if the field
 * already had focus, Chromium can confirm that this is the frame with the keyboard.
 */
async function followPresses(page: EmbeddedPage, frame: WebFrameMain): Promise<void> {
  const document = {};
  documents.set(frame, document);
  while (!frame.isDestroyed() && !frame.detached) {
    const { nextPress } = page;
    if ((await frame.executeJavaScript(PRESS_ARRIVED)) !== true) return;
    // A document can claim a press at any time. Main goes on once Electron has announced one.
    await nextPress;
    if (page.contents.isDestroyed() || documents.get(frame) !== document) return;
    if (page.contents.focusedFrame === frame) look(page.window, page);
  }
}

const nextPressIn = (contents: WebContents) =>
  new Promise<void>((resolve) => {
    const stop = onGuestPress(contents, () => {
      stop();
      resolve();
    });
  });

/** The document whose presses Main follows in each frame. */
const documents = new WeakMap<WebFrameMain, object>();

const PRESS_ARRIVED = `new Promise(resolve => {
  const stop = new AbortController();
  const options = { capture: true, signal: stop.signal };
  const done = event => {
    if (!event.isTrusted) return;
    stop.abort();
    resolve(event.type !== "pagehide");
  };
  addEventListener("pagehide", done, options);
  addEventListener("mousedown", event => {
    if (!event.isTrusted) return;
    addEventListener("focusin", done, options);
    addEventListener("mouseup", done, options);
  }, options);
})`;

/**
 * Notes where someone is in a page that asks them something, before the window takes the keyboard.
 * A button that was tapped asks at once, with no other key or movement of the mouse in between.
 */
export function noteKeyboardIn(key: PageKey): void {
  const page = pages.get(key);
  if (page) look(page.window);
}

/** Takes a page to where someone goes on in it, now or once it gets the keyboard. */
export async function takeKeyboardTo(key: PageKey, place: KeyboardPlace): Promise<void> {
  const page = pages.get(key);
  if (!page) return;
  page.place = place;
  await goToPlace(page);
}

/** Has a page get the keyboard in a place. Someone who is in the page already stays where they are. */
export function awaitKeyboardAt(key: PageKey, place: KeyboardPlace): void {
  const page = pages.get(key);
  if (!page) return;
  look(page.window);
  if (page.isAway) page.place = place;
}

/** Answers once a page is where it was being taken. */
export async function keyboardArrival(key: PageKey): Promise<void> {
  const move = pages.get(key)?.move;
  if (!move) return;
  await move;
  // Meanwhile it may have been asked to go on to somewhere else.
  await keyboardArrival(key);
}

/**
 * Called when a window takes the keyboard, and before and after it gives it to a page.
 * Answers once Chromium and the window agree on where it is.
 *
 * Main hears of it a moment after it happened. The window may have moved the keyboard on by then,
 * and someone may have pressed in a page, which is where they are. So the window says which press
 * it had heard of last. The time would not tell: on Windows the clocks of two processes can be 16 ms
 * apart.
 */
export async function settleKeyboard(
  window: BrowserWindow,
  heardPress: number,
  to?: EmbeddedPageHandover,
): Promise<void> {
  const isPressedSince = ({ press }: EmbeddedPage) => press > heardPress;
  const holder = holders.get(window);
  if (holder && !isPressedSince(holder)) hold(window, undefined);
  const contents = to === undefined ? undefined : webContents.fromId(to.pageId);
  const page = contents && pages.get(contents);
  // The frame still names its field until Chromium hands the page the keyboard. Main can
  // hear that the window took it only after that, and the page can change fields while away.
  if (to?.stage === "before") {
    if (page?.place?.keptBy === "keyboard" && !isPressedSince(page))
      await ask(page.contents, page.place, keepFieldBy("keyboard"));
    return;
  }
  const known = answered(hearOut(window));
  // Also if the window has taken it again. The page has lost its place then as well, and Find, for
  // which that may have been, would not know where someone was.
  if (page && !isPressedSince(page)) void goToPlace(page, known);
  await known;
  if (window.isDestroyed()) return;
  look(window);
  await answered(hearOut(window));
}

/**
 * Takes a page to its place, one time after the other. Frames of several sites that took the
 * keyboard at once could each be left to believe that another one has it.
 */
async function goToPlace(page: EmbeddedPage, handover?: Promise<unknown>): Promise<void> {
  const { contents, move: before, window } = page;
  const move = (async () => {
    await before;
    // Main can hear of it before Chromium does, which would then take the keyboard away again.
    await handover;
    const { place } = page;
    if (!place || contents.isDestroyed()) return;
    if (place.keptBy) return ask(contents, place, goBackToField(place.keptBy));
    // Handing the keyboard over may have taken it from a frame that Chromium still says has it, but
    // never from the main document.
    const { focusedFrame, mainFrame } = contents;
    if (focusedFrame !== mainFrame || !isAt(place, mainFrame))
      await ask(contents, place, "focus()");
  })();
  page.move = move;
  await move;
  if (page.move !== move) return;
  page.move = undefined;
  if (!window.isDestroyed()) look(window);
}

function look(window: BrowserWindow, inputTo?: EmbeddedPage): void {
  const { frame, page } = locate(window);
  const holder = holders.get(window);
  // That it is nowhere does not mean that someone has left the page.
  if (!frame && holder && !holder.contents.isDestroyed()) return handOverAgain(holder);
  hold(window, page);
  // A page that is being taken somewhere is not there yet.
  if (!page || !frame || page.move) return;
  // Nor is one that the window has only just handed the keyboard. Main may hear of that later.
  if (page.isAway && page !== inputTo) return;
  page.isAway = false;
  page.place = { frameId: frame.frameTreeNodeId };
}

function locate(window: BrowserWindow) {
  const frame = window.webContents.focusedFrame;
  const contents = frame && webContents.fromFrame(frame);
  return { frame, page: contents ? pages.get(contents) : undefined };
}

/** Notes which page has the keyboard. */
function hold(window: BrowserWindow, page: EmbeddedPage | undefined): void {
  const before = holders.get(window);
  if (before === page) return;
  if (page) holders.set(window, page);
  else holders.delete(window);
  if (before && !before.contents.isDestroyed()) leave(before);
}

/** While the keyboard is somewhere else, a field still has the focus of its own document. */
function leave(page: EmbeddedPage): void {
  const { contents, isAway, place } = page;
  page.isAway = true;
  // The main document does not lose its field.
  if (isAway || !place || isAt(place, contents.mainFrame)) return;
  page.place = { ...place, keptBy: "keyboard" };
}

const isAt = (place: KeyboardPlace, frame: WebFrameMain): boolean =>
  place.frameId === frame.frameTreeNodeId;

/** Runs a script in the frame of a place, unless that is gone. */
async function ask(contents: WebContents, place: KeyboardPlace, script: string): Promise<void> {
  const frame = contents.mainFrame.framesInSubtree.find((one) => isAt(place, one));
  if (frame) await answered(frame.executeJavaScript(script));
}

/** A document that is busy for longer is not waited for, and one that is gone never answers. */
const answered = (answer: Promise<unknown>) =>
  Promise.race([answer.catch(() => undefined), setTimeout(1_000)]);

/** The element of a document that has its focus, also one within components. */
export const FOCUSED_ELEMENT = `(function focusedIn({ activeElement }) {
  return activeElement?.shadowRoot?.activeElement
    ? focusedIn(activeElement.shadowRoot)
    : activeElement;
})(document)`;

/**
 * While a frame has the focus, the page can remove it, also after moving on to another frame
 * without the main document hearing of it. That leaves no focused document. A focus() within
 * the page then sets its own frame again, without asking the window for the keyboard.
 */
const KEEP_KEYBOARD_ON_REMOVAL = `(() => {
  const watch = new MutationObserver(() => {
    if (document.activeElement !== document.body || document.hasFocus()) return;
    watch.disconnect();
    focus();
  });
  addEventListener("focus", () => watch.disconnect());
  addEventListener("blur", () => {
    const frame = ${FOCUSED_ELEMENT};
    if (!frame?.contentWindow || !document.hasFocus()) return;
    for (let root = frame.getRootNode(); root; root = root instanceof ShadowRoot ? root.host.getRootNode() : null)
      watch.observe(root, { childList: true, subtree: true });
  });
})()`;

const secret = randomUUID();
const keptBy = (keeper: Keeper) => `globalThis[Symbol.for("${secret} ${keeper}")]`;
/** Has a document keep the field that someone is in, and where the cursor or the selection is. */
export const keepFieldBy = (keeper: Keeper): string => `(() => {
  const field = ${FOCUSED_ELEMENT} ?? document.documentElement;
  const { anchorNode, anchorOffset, focusNode, focusOffset } = field.getRootNode().getSelection();
  const nodes = [field, anchorNode, focusNode].map((node) => node && new WeakRef(node));
  ${keptBy(keeper)} = { nodes, offsets: [anchorOffset, focusOffset] };
})()`;
/** A text field has a cursor or a selection of its own, which comes back with the focus. */
const goBackToField = (keeper: Keeper) => `(() => {
  const { nodes, offsets } = ${keptBy(keeper)} ?? {};
  const [field, start, end] = nodes?.map((node) => node?.deref()) ?? [];
  const selection = field?.getRootNode().getSelection();
  try {
    if (selection?.rangeCount === 0)
      selection.setBaseAndExtent(start, offsets[0], end, offsets[1]);
  } catch {
    // Nothing was selected, or the page has changed the text since.
  }
  focus();
  field?.focus({ preventScroll: true });
})()`;
