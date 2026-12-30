import type { BrowserWindow, Dialog, OpenDialogOptions, SaveDialogOptions } from "electron";

export interface ElectronFilePanels {
  /** The files or folders someone chose, none when they left without choosing. */
  readonly chooseFiles: (
    owner: BrowserWindow | null,
    options: OpenDialogOptions,
  ) => Promise<readonly string[]>;
  /** Where someone wants a file saved, or null when they left without saving. */
  readonly chooseDestination: (
    owner: BrowserWindow | null,
    options: SaveDialogOptions,
  ) => Promise<string | null>;
}

/**
 * macOS puts a panel away when its window closes or hides, and Electron then answers as if someone
 * had pressed the panel's button: a file would be saved under the suggested name, in place of one
 * that is already there. An answer counts only while the window that asked is still open.
 */
async function whileOpen<A>(owner: BrowserWindow | null, panel: Promise<A>): Promise<A | null> {
  if (!owner) return await panel;
  let closing = false;
  const close = () => {
    closing = true;
  };
  owner.on("close", close);
  try {
    const answer = await panel;
    return closing || owner.isDestroyed() || !owner.isVisible() ? null : answer;
  } finally {
    owner.removeListener("close", close);
  }
}

export const makeElectronFilePanels = (
  dialog: Pick<Dialog, "showOpenDialog" | "showSaveDialog">,
): ElectronFilePanels => ({
  chooseFiles: async (owner, options) => {
    const answer = await whileOpen(
      owner,
      owner ? dialog.showOpenDialog(owner, options) : dialog.showOpenDialog(options),
    );
    return answer && !answer.canceled ? answer.filePaths : [];
  },
  chooseDestination: async (owner, options) => {
    const answer = await whileOpen(
      owner,
      owner ? dialog.showSaveDialog(owner, options) : dialog.showSaveDialog(options),
    );
    return answer && !answer.canceled && answer.filePath ? answer.filePath : null;
  },
});
