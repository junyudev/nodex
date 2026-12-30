const { app, BrowserWindow } = require("electron");
const path = require("node:path");

app.setPath("userData", process.argv[process.argv.indexOf("--home") + 1]);
app.clipboardBridge = require(
  path.resolve(".generated/clipboard-runtime", process.arch, "nodex-clipboard.node"),
);
void app.whenReady().then(() => {
  const window = new BrowserWindow({
    width: 640,
    height: 400,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  void window.loadFile(path.join(__dirname, "index.html"));
});
app.on("window-all-closed", () => app.quit());
