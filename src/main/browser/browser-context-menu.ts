import type { ContextMenuParams, MenuItemConstructorOptions } from "electron";
import { getMainIntl } from "../i18n/main-intl";
import { isExternallyOpenableUrl, isHttpUrl } from "../../shared/browser-url-policy";
import { canFetchBrowserImage } from "./browser-image-attachment";
import { canCopyBrowserImage } from "./browser-page-media";

export type BrowserContextMenuParams = Pick<
  ContextMenuParams,
  | "editFlags"
  | "formControlType"
  | "frame"
  | "frameURL"
  | "hasImageContents"
  | "isEditable"
  | "linkURL"
  | "mediaFlags"
  | "mediaType"
  | "referrerPolicy"
  | "selectionText"
  | "srcURL"
  | "x"
  | "y"
>;

interface BrowserContextMenuActions {
  annotate(): void;
  attachImage(): void;
  back(): void;
  copyImage(): void;
  copyUrl(url: string): void;
  forward(): void;
  inspect(): void;
  openExternal(url: string): void;
  openLink(url: string): void;
  openWindow(url: string): void;
  reload(): void;
  saveMedia(): void;
}

interface BuildBrowserContextMenuInput {
  actions: BrowserContextMenuActions;
  canAnnotate: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  canReload: boolean;
  params: BrowserContextMenuParams;
}

type MenuItems = MenuItemConstructorOptions[];

function isPlainPageContext(params: BrowserContextMenuParams): boolean {
  return (
    !params.isEditable &&
    params.formControlType === "none" &&
    params.mediaType === "none" &&
    params.linkURL.length === 0 &&
    params.srcURL.length === 0 &&
    params.selectionText.length === 0
  );
}

function hasCopyableSelection(params: BrowserContextMenuParams): boolean {
  return !params.formControlType.endsWith("password") && params.selectionText.trim().length > 0;
}

function openItems({ linkURL }: BrowserContextMenuParams, actions: BrowserContextMenuActions) {
  const items: MenuItems = [];
  if (isHttpUrl(linkURL)) {
    items.push(
      {
        id: "open-in-tab",
        label: getMainIntl().formatMessage({
          id: "main.contextMenu.openInTab",
          defaultMessage: "Open in new tab",
        }),
        click: () => actions.openLink(linkURL),
      },
      {
        id: "open-in-window",
        label: getMainIntl().formatMessage({
          id: "main.contextMenu.openInWindow",
          defaultMessage: "Open in new window",
        }),
        click: () => actions.openWindow(linkURL),
      },
    );
  }
  if (isExternallyOpenableUrl(linkURL)) {
    items.push({
      id: "open-external",
      label: getMainIntl().formatMessage({
        id: "main.contextMenu.openExternal",
        defaultMessage: "Open in default browser",
      }),
      click: () => actions.openExternal(linkURL),
    });
  }
  return items;
}

function textItems(params: BrowserContextMenuParams, actions: BrowserContextMenuActions) {
  const items: MenuItems = [];
  if (params.linkURL.length > 0) {
    items.push({
      id: "copy-link",
      label: getMainIntl().formatMessage({
        id: "main.contextMenu.copyLink",
        defaultMessage: "Copy link",
      }),
      click: () => actions.copyUrl(params.linkURL),
    });
  }
  // A role on its own is named in English, whatever language the app is in.
  if (params.isEditable && params.editFlags.canCut) {
    items.push({
      id: "cut",
      role: "cut",
      label: getMainIntl().formatMessage({ id: "main.contextMenu.cut", defaultMessage: "Cut" }),
    });
  }
  if ((params.isEditable || hasCopyableSelection(params)) && params.editFlags.canCopy) {
    items.push({
      id: "copy",
      role: "copy",
      label: getMainIntl().formatMessage({ id: "main.contextMenu.copy", defaultMessage: "Copy" }),
    });
  }
  if (params.isEditable && params.editFlags.canPaste) {
    items.push({
      id: "paste",
      role: "paste",
      label: getMainIntl().formatMessage({
        id: "main.contextMenu.paste",
        defaultMessage: "Paste",
      }),
    });
  }
  return items;
}

/** What someone can take from a picture, a video or a sound that is on the page. */
function mediaItems(params: BrowserContextMenuParams, actions: BrowserContextMenuActions) {
  const { mediaType: kind, srcURL } = params;
  const items: MenuItems = [];
  // A canvas has a picture to copy, but no address and no file.
  const hasPicture = kind === "canvas" || (kind === "image" && params.hasImageContents);
  if (hasPicture && canCopyBrowserImage(params)) {
    items.push({
      id: "copy-image",
      label: getMainIntl().formatMessage({
        id: "main.contextMenu.copyImage",
        defaultMessage: "Copy image",
      }),
      click: actions.copyImage,
    });
  }
  if (kind !== "image" && kind !== "video" && kind !== "audio") return items;
  if (isHttpUrl(srcURL)) {
    items.push({
      id: "copy-media-link",
      label: getMainIntl().formatMessage(
        {
          id: "main.contextMenu.copyMediaLink",
          defaultMessage:
            "{kind, select, image {Copy image link} video {Copy video link} other {Copy audio link}}",
        },
        { kind },
      ),
      click: () => actions.copyUrl(srcURL),
    });
  }
  // Chromium answers for what it plays: a stream has no file. About images it says nothing.
  if (srcURL && (kind === "image" ? params.hasImageContents : params.mediaFlags.canSave)) {
    items.push({
      id: "save-media",
      label: getMainIntl().formatMessage(
        {
          id: "main.contextMenu.saveMedia",
          defaultMessage:
            "{kind, select, image {Save image} video {Save video} other {Save audio}}",
        },
        { kind },
      ),
      click: actions.saveMedia,
    });
  }
  return items;
}

function navigationItems(input: BuildBrowserContextMenuInput) {
  const { actions } = input;
  const items: MenuItems = [];
  if (!isPlainPageContext(input.params)) return items;
  if (input.canGoBack)
    items.push({
      id: "back",
      label: getMainIntl().formatMessage({ id: "main.contextMenu.back", defaultMessage: "Back" }),
      click: actions.back,
    });
  if (input.canGoForward)
    items.push({
      id: "forward",
      label: getMainIntl().formatMessage({
        id: "main.contextMenu.forward",
        defaultMessage: "Forward",
      }),
      click: actions.forward,
    });
  if (input.canReload)
    items.push({
      id: "reload",
      label: getMainIntl().formatMessage({
        id: "main.contextMenu.reload",
        defaultMessage: "Reload",
      }),
      click: actions.reload,
    });
  return items;
}

function chatItems({ actions, canAnnotate, params }: BuildBrowserContextMenuInput) {
  const items: MenuItems = [];
  if (
    params.mediaType === "image" &&
    params.hasImageContents &&
    canFetchBrowserImage(params.srcURL)
  ) {
    items.push({
      id: "attach-image",
      label: getMainIntl().formatMessage({
        id: "main.contextMenu.attachImage",
        defaultMessage: "Add to chat",
      }),
      click: actions.attachImage,
    });
  }
  if (canAnnotate) {
    items.push({
      id: "annotate",
      label: getMainIntl().formatMessage({
        id: "main.contextMenu.annotate",
        defaultMessage: "Annotate",
      }),
      click: actions.annotate,
    });
  }
  return items;
}

/**
 * What every browser offers for the clicked spot comes first, then what Nodex does with it.
 * An item that could do nothing here is left out.
 */
export function buildBrowserContextMenuTemplate(
  input: BuildBrowserContextMenuInput,
): MenuItemConstructorOptions[] {
  const { actions, params } = input;
  const groups: MenuItems[] = [
    openItems(params, actions),
    [...textItems(params, actions), ...mediaItems(params, actions)],
    navigationItems(input),
    chatItems(input),
    [
      {
        id: "inspect",
        label: getMainIntl().formatMessage({
          id: "main.contextMenu.inspect",
          defaultMessage: "Inspect",
        }),
        click: actions.inspect,
      },
    ],
  ];
  return groups
    .filter((items) => items.length > 0)
    .flatMap((items, index) => (index === 0 ? items : [{ type: "separator" as const }, ...items]));
}
