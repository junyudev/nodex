import {
  BrowserWindow,
  dialog,
  Menu,
  session,
  shell,
  webContents,
  type MenuItemConstructorOptions,
  type NativeImage,
  type WebContents,
  type WebFrameMain,
} from "electron";
import type * as Effect from "effect/Effect";
import { getMainIntl } from "../../i18n/main-intl";
import type { BrowserPageEmulationTarget } from "../../browser/browser-page-emulation";
import type { ElectronHiddenPageError } from "./ElectronHiddenPage";
import { electronPictures, type ElectronPictures } from "./ElectronPictures";
import { decodeWebImage } from "./ElectronWebImages";

export type BrowserPageFrame = Pick<
  WebFrameMain,
  "executeJavaScript" | "frameTreeNodeId" | "origin"
> & {
  readonly frames: readonly BrowserPageFrame[];
};

export type BrowserWebContentsLike = Pick<
  WebContents,
  | "id"
  | "canGoBack"
  | "canGoForward"
  | "capturePage"
  | "copyImageAt"
  | "downloadURL"
  | "focusedFrame"
  | "getTitle"
  | "getURL"
  | "getZoomFactor"
  | "goBack"
  | "goForward"
  | "insertCSS"
  | "isDestroyed"
  | "isLoading"
  | "inspectElement"
  | "loadURL"
  | "reload"
  | "reloadIgnoringCache"
  | "removeInsertedCSS"
  | "send"
  | "setImageAnimationPolicy"
  | "setWindowOpenHandler"
  | "setZoomFactor"
  | "stop"
  | "session"
> & {
  debugger?: BrowserPageEmulationTarget["debugger"] & {
    detach?(): void;
    on?(eventName: string, listener: (...args: unknown[]) => void): unknown;
    removeListener?(eventName: string, listener: (...args: unknown[]) => void): unknown;
  };
  /**
   * Searches a page, which answers with `found-in-page`. `findNext` begins a new search when it is
   * true, whatever its name says, and has to be given: left out, Electron takes it for true.
   */
  findInPage?: (text: string, options: { findNext: boolean; forward?: boolean }) => number;
  /**
   * Where scripts run in a page. `WebContents.executeJavaScript` is left out on purpose: it waits
   * until the page has loaded completely, which one picture that never arrives puts off forever.
   */
  readonly mainFrame: BrowserPageFrame & {
    readonly framesInSubtree: readonly BrowserPageFrame[];
  };
  isCurrentlyAudible?: () => boolean;
  setAudioMuted?: (muted: boolean) => void;
  setBackgroundThrottling: WebContents["setBackgroundThrottling"];
  isCrashed?: () => boolean;
  navigationHistory?: {
    clear?(): void;
    getActiveIndex(): number;
    getAllEntries(): Array<{
      pageState?: string;
      title: string;
      url: string;
    }>;
    restore(options: {
      entries: Array<{
        pageState?: string;
        title: string;
        url: string;
      }>;
      index?: number;
    }): Promise<void>;
  };
  print?: (
    options: { printBackground: boolean },
    callback: (success: boolean, failureReason: string) => void,
  ) => void;
  on(eventName: string, listener: (...args: unknown[]) => void): BrowserWebContentsLike;
  once(eventName: string, listener: (...args: unknown[]) => void): BrowserWebContentsLike;
  removeAllListeners(eventName: string): BrowserWebContentsLike;
  removeListener(eventName: string, listener: (...args: unknown[]) => void): BrowserWebContentsLike;
  stopFindInPage?: (action: "clearSelection" | "keepSelection" | "activateSelection") => void;
};

/** Stateless Electron adapter for the Browser aggregate's physical operations. */
export interface BrowserElectronPlatform {
  readonly confirmLeavePage: (ownerWebContentsId: number) => boolean;
  readonly decodeImage: (image: {
    readonly bytes: Uint8Array;
    readonly mimeType: string;
  }) => Effect.Effect<NativeImage, ElectronHiddenPageError>;
  readonly sessionFromPartition: typeof session.fromPartition;
  readonly openExternal: typeof shell.openExternal;
  readonly pictures: ElectronPictures;
  readonly presentContextMenu: (
    template: MenuItemConstructorOptions[],
    ownerWebContentsId: number,
  ) => void;
  readonly webContentsFromId: (id: number) => BrowserWebContentsLike | null;
}

export const browserElectronPlatform: BrowserElectronPlatform = {
  confirmLeavePage: (ownerWebContentsId) => {
    const owner = webContents.fromId(ownerWebContentsId);
    const window = owner && !owner.isDestroyed() ? BrowserWindow.fromWebContents(owner) : null;
    if (!window || window.isDestroyed()) return false;
    return (
      dialog.showMessageBoxSync(window, {
        message: getMainIntl().formatMessage({
          id: "main.dialog.leaveSite.message",
          defaultMessage: "Leave site?",
        }),
        detail: getMainIntl().formatMessage({
          id: "main.dialog.leaveSite.detail",
          defaultMessage: "Changes you made may not be saved.",
        }),
        buttons: [
          getMainIntl().formatMessage({
            id: "main.dialog.leaveSite.leave",
            defaultMessage: "Leave",
          }),
          getMainIntl().formatMessage({ id: "main.dialog.leaveSite.stay", defaultMessage: "Stay" }),
        ],
        defaultId: 0,
        cancelId: 1,
      }) === 0
    );
  },
  decodeImage: decodeWebImage,
  sessionFromPartition: (partition) => session.fromPartition(partition),
  openExternal: (url, options) => shell.openExternal(url, options),
  pictures: electronPictures,
  presentContextMenu: (template, ownerWebContentsId) => {
    const owner = webContents.fromId(ownerWebContentsId);
    const window = owner ? BrowserWindow.fromWebContents(owner) : null;
    Menu.buildFromTemplate(template).popup(window ? { window } : {});
  },
  webContentsFromId: (id) => webContents.fromId(id) ?? null,
};
