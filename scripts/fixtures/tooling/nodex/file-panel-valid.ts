import { dialog, type BrowserWindow } from "electron";
import type { ElectronFilePanels } from "../../../../src/main/platform/electron/ElectronFilePanels";

export async function exportNotes(
  window: BrowserWindow,
  desktop: ElectronFilePanels,
): Promise<string | null> {
  await dialog.showMessageBox(window, { message: "Export these notes?" });
  return await desktop.chooseDestination(window, { defaultPath: "notes.md" });
}
