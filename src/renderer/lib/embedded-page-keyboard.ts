import type { EmbeddedPageHandover, IpcEvents } from "../../shared/ipc-api";
import { embeddedPageId } from "./embedded-page-input";

type PageElement = Electron.WebviewTag & { readonly contentWindow?: Window | null };

/**
 * Has the pages embedded in a window take and leave the keyboard like any other element of it.
 *
 * The window focuses Electron's `webview` while Main has the page keep its field. Then it
 * focuses Chromium's frame inside it. Base UI remembers that inner frame when a menu opens,
 * so focusing either element has to take the same route.
 *
 * The window tells Main when it takes the keyboard, and before and after giving it to a page,
 * with the last press in a page it has heard of.
 */
export function installEmbeddedPageKeyboard(
  view: Window & typeof globalThis,
  settle: (heardPress: number, to?: EmbeddedPageHandover) => Promise<void>,
): void {
  const { document, HTMLElement, HTMLIFrameElement } = view;
  const Page = view.customElements.get("webview");
  if (!Page) return;
  // A window opened in the background may get its first focus and a press in a page together.
  // Give Chromium the window's frame before mounting pages, or that first focus can take the
  // keyboard back from the field just pressed.
  if (!document.hasFocus() && document.activeElement === document.body) view.focus();
  const { blur, focus } = HTMLElement.prototype;

  let heardPress: IpcEvents["embedded-page:pressed"] = 0;
  view.api?.on("embedded-page:pressed", (press) => (heardPress = press as typeof heardPress));

  /** The last page that was given the keyboard, and what has asked for it since. */
  let given: { readonly page: PageElement; next?: HTMLElement | null } | null = null;
  const give = async (page: PageElement) => {
    const before = document.activeElement;
    if (before === page || !canBeFocused(page)) return;
    const pageId = embeddedPageId(page);
    if (pageId === undefined) return;
    if (before instanceof Page) (before as PageElement).blur();
    // The window needs to see the new focus at once. Moving into the inner frame would
    // already clear the field, so let the webview itself hold focus until Main is ready.
    letHostTakeFocus(page);
    focus.call(page, { preventScroll: true });
    if (document.activeElement !== page) return;
    const press = heardPress;
    await settle(press, { pageId, stage: "before" });
    // A click may already have taken the keyboard into this page or elsewhere.
    if (document.activeElement !== page || page.shadowRoot?.activeElement) return;
    if (!canBeFocused(page) || embeddedPageId(page) !== pageId) return;
    await handOver(page, pageId, press);
  };
  const handOver = async (page: PageElement, pageId: number, press: number) => {
    page.contentWindow?.focus();
    if (document.activeElement !== page) return;
    const giving: typeof given = { page };
    given = giving;
    await settle(press, { pageId, stage: "after" });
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
    if (given || !(page instanceof Page) || !canBeFocused(page)) return;
    const pageId = embeddedPageId(page);
    if (pageId === undefined || pageId !== id) return;
    // Focusing what has the focus does nothing. The frame that had the keyboard is gone, so there
    // is no field to keep, and someone may be typing already.
    blur.call(page);
    void handOver(page, pageId, heardPress);
  });

  Object.assign(Page.prototype, {
    focus(this: PageElement) {
      void give(this);
    },
    blur(this: PageElement) {
      if (document.activeElement !== this) return;
      if (given?.page === this) given.next = null;
      // A blur of the webview itself already raises focusout.
      const wasInside = this.shadowRoot?.activeElement;
      blur.call(this);
      if (wasInside)
        this.dispatchEvent(new view.FocusEvent("focusout", { bubbles: true, composed: true }));
    },
  });
  HTMLIFrameElement.prototype.focus = function (options) {
    const root = this.getRootNode();
    if (root instanceof view.ShadowRoot && root.host instanceof Page) root.host.focus();
    else HTMLElement.prototype.focus.call(this, options);
  };
}

/** A permanent negative tab index would make Tab skip the page itself on the next visit. */
function letHostTakeFocus(host: HTMLElement): void {
  if (host.hasAttribute("tabindex")) return;
  host.tabIndex = -1;
  host.addEventListener("blur", () => host.removeAttribute("tabindex"), { once: true });
}

const canBeFocused = (element: Element): boolean =>
  element.checkVisibility({ visibilityProperty: true }) && !element.closest("[inert]");
