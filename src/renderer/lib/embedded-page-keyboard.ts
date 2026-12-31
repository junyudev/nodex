import type { IpcEvents } from "../../shared/ipc-api";
import { embeddedPageId } from "./embedded-page-input";

type PageElement = Electron.WebviewTag & { readonly contentWindow?: Window | null };

/**
 * Has the pages embedded in a window take and leave the keyboard like any other element of it.
 *
 * Two elements show such a page: Electron's `webview`, and within it a frame of Chromium's. Both
 * can be focused, and neither does it well. Focusing the `webview` raises no event, and does
 * nothing while another page has the keyboard. The frame is what Base UI remembers and focuses
 * when a menu closes, but then stays the `activeElement` of the document even once the person has
 * clicked in another page, which would not get the keyboard back from the next menu. So there is
 * one way for both.
 *
 * `settle` is called when the window has moved the keyboard, to the page with an id or away from all
 * of them, with the last press in a page that the window had heard of. It answers once Chromium has
 * nothing more to say about the move.
 */
export function installEmbeddedPageKeyboard(
  view: Window & typeof globalThis,
  settle: (heardPress: number, to?: number) => Promise<void>,
): void {
  const { document, HTMLElement, HTMLIFrameElement } = view;
  const Page = view.customElements.get("webview");
  if (!Page) return;
  const { blur, focus } = HTMLElement.prototype;
  const tell = (page: PageElement, type: string, relatedTarget: Element | null = null) =>
    page.dispatchEvent(new view.FocusEvent(type, { bubbles: true, composed: true, relatedTarget }));

  let heardPress: IpcEvents["embedded-page:pressed"] = 0;
  view.api?.on("embedded-page:pressed", (press) => (heardPress = press as typeof heardPress));

  /** The last page that was given the keyboard, and what has asked for it since. */
  let given: { readonly page: PageElement; next?: HTMLElement | null } | null = null;
  const give = async (page: PageElement) => {
    const before = document.activeElement;
    if (before === page || !canBeFocused(page)) return;
    if (before instanceof Page) (before as PageElement).blur();
    page.contentWindow?.focus();
    if (document.activeElement !== page) return;
    const giving: typeof given = { page };
    given = giving;
    tell(page, "focusin", before);
    await settle(heardPress, embeddedPageId(page));
    if (given !== giving) return;
    returnToNext();
    given = null;
  };
  /**
   * Chromium confirms that the page has the keyboard, and that takes it from whatever has it by then.
   * A menu that closes over a page and gives it the keyboard back would leave none for the dialog
   * its command opens. The one who asked last gets it again, before the next key goes nowhere.
   */
  const returnToNext = () => {
    if (!given || given.next === undefined || document.activeElement !== given.page) return;
    const { next, page } = given;
    next?.focus({ preventScroll: true });
    if (document.activeElement === page) blur.call(page);
  };
  // The confirmation takes the focus from the window as well, but it is not over by this event.
  view.addEventListener("blur", () => setTimeout(returnToNext));
  document.addEventListener("keydown", returnToNext, true);
  document.addEventListener(
    "focusin",
    ({ target }) => {
      if (given && target !== given.page) given.next = target as HTMLElement;
    },
    true,
  );
  // While a page has the keyboard, nothing in the window that asks for it raises an event.
  HTMLElement.prototype.focus = function (options) {
    focus.call(this, options);
    const { activeElement } = this.getRootNode() as Document | ShadowRoot;
    if (given && activeElement === this && this !== given.page) given.next = this;
  };
  view.addEventListener("focus", () => void settle(heardPress));

  view.api?.on("embedded-page:keyboard-lost", (id) => {
    const page = document.activeElement as PageElement | null;
    // It may be on its way there already.
    if (given || !(page instanceof Page) || embeddedPageId(page) !== id || !canBeFocused(page))
      return;
    // Focusing what has the focus does nothing.
    blur.call(page);
    void give(page);
  });

  Object.assign(Page.prototype, {
    focus(this: PageElement) {
      void give(this);
    },
    blur(this: PageElement) {
      if (document.activeElement !== this) return;
      if (given?.page === this) given.next = null;
      blur.call(this);
      tell(this, "focusout");
    },
  });
  HTMLIFrameElement.prototype.focus = function (options) {
    const root = this.getRootNode();
    if (root instanceof view.ShadowRoot && root.host instanceof Page) root.host.focus();
    else HTMLElement.prototype.focus.call(this, options);
  };
}

const canBeFocused = (element: Element): boolean =>
  element.checkVisibility({ visibilityProperty: true }) && !element.closest("[inert]");
