import { dialog, type BrowserWindow } from "electron";

export async function exportNotes(window: BrowserWindow): Promise<string | undefined> {
  await dialog.showOpenDialog(window, { properties: ["openDirectory"] });
  return (await dialog.showSaveDialog(window, { defaultPath: "notes.md" })).filePath;
}
