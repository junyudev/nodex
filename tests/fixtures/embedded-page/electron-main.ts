import { app, BrowserWindow } from "electron";
import path from "node:path";
import { reportGuestPresses } from "../../../src/main/guests/guest-press";

const argument = (name: string) => process.argv[process.argv.indexOf(name) + 1]!;
app.setPath("userData", path.join(argument("--home"), "user-data"));

/** A window that hears of what is done in the page it embeds, as the app's windows do. */
void app.whenReady().then(async () => {
  const window = new BrowserWindow({
    width: 640,
    height: 480,
    webPreferences: {
      contextIsolation: false,
      preload: path.join(__dirname, "preload.js"),
      webviewTag: true,
    },
  });
  window.webContents.on("did-attach-webview", (_event, guest) => reportGuestPresses(window, guest));
  await window.loadURL(argument("--url"));
});
