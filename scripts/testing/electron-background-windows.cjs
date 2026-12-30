/** Keep test pages paintable and controllable through CDP without interrupting the desktop. */
const electron = require("electron");
const { app, BrowserWindow, dialog } = electron;

if (process.type !== "browser") throw new Error("Background test windows apply to Main only");

// macOS and Windows make the window transparent as a whole. On Linux Chromium fades what is inside
// it, does not draw what is fully transparent, and lets pages it does not draw paint only once a
// second. There the window keeps the faintest trace.
const OPACITY = process.platform === "linux" ? 1 / 255 : 0;

const conceal = (window) => {
  window.setOpacity(OPACITY);
  window.setIgnoreMouseEvents(true);
  window.setFocusable(false);
  // A concealed window can sit behind any other window, and Chromium throttles a covered page.
  // Tests drive these pages as if they were in front, so they keep animating and painting.
  window.webContents.setBackgroundThrottling(false);
  window.webContents.setBackgroundThrottling = () => {};
};
app.on("browser-window-created", (_event, window) => conceal(window));

const showInactive = BrowserWindow.prototype.showInactive;
BrowserWindow.prototype.showInactive = function () {
  conceal(this);
  showInactive.call(this);
};
BrowserWindow.prototype.show = BrowserWindow.prototype.showInactive;
BrowserWindow.prototype.focus = function () {
  if (!this.isVisible()) this.showInactive();
};
app.focus = () => {};
// Electron shows an error that nothing catches in an alert, in front of everything, and Main waits
// until someone closes it.
dialog.showErrorBox = (title, content) => {
  console.error(`${title}\n${content}`);
  app.exit(1);
};
// Any other native dialog would come up in front of whoever is using the computer as well, who
// knows nothing of the test. A test that opens one answers it itself.
for (const show of ["showMessageBox", "showOpenDialog", "showSaveDialog"]) {
  const refuse = () => {
    throw new Error(`A test app shows no native dialogs. Replace dialog.${show} to answer it.`);
  };
  dialog[show] = async () => refuse();
  dialog[`${show}Sync`] = refuse;
}

// Native construction with show:true calls AppKit directly, bypassing prototype.show.
// Always construct hidden, then reveal without activation after applying the policy.
const TestBrowserWindow = new Proxy(BrowserWindow, {
  construct(Target, [options = {}], newTarget) {
    const window = Reflect.construct(
      Target,
      [{ ...options, show: false, opacity: OPACITY, focusable: false }],
      newTarget,
    );
    if (options.show !== false) window.showInactive();
    return window;
  },
});
// Electron's API getters are non-configurable. Replace its test-process module facade,
// retaining lazy getters for every other API.
const { Module } = require("node:module");
const descriptors = Object.getOwnPropertyDescriptors(electron);
descriptors.BrowserWindow = { enumerable: true, value: TestBrowserWindow };
const facade = Object.defineProperties({}, descriptors);
for (const id of ["electron", "electron/main", "electron/common"]) {
  const module = new Module(id);
  module.filename = id;
  module.loaded = true;
  module.exports = facade;
  require.cache[id] = module;
}
if (require("electron").BrowserWindow !== TestBrowserWindow)
  throw new Error("Electron did not install the background test constructor");

if (process.platform === "darwin")
  void app.whenReady().then(() => app.setActivationPolicy("accessory"));
