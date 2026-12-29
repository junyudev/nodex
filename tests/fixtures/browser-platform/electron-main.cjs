const { app, BrowserWindow, session, dialog } = require("electron");
const path = require("node:path");
const { runFork, runPromise } = require("effect/Effect");
const { BrowserPageDevices } = require("../../../src/main/browser/browser-page-devices.ts");
const {
  installBrowserPageDialogAdapter,
} = require("../../../src/main/platform/electron/BrowserPageDialogAdapter.ts");
const {
  electronPictures,
} = require("../../../src/main/platform/electron/ElectronPictures.ts");

globalThis.browserPlatformPictures = electronPictures;

const pageDialogs = {
  requests: [],
  nativeBoxCalls: 0,
  accept: false,
  pending: null,
  disposalByGuestId: new Map(),
};
globalThis.browserPlatformPageDialogs = pageDialogs;
dialog.showMessageBox = async () => {
  pageDialogs.nativeBoxCalls += 1;
  return { response: 1, checkboxChecked: false };
};

const pageDevices = { inUse: [] };
globalThis.browserPlatformPageDevices = pageDevices;
const devices = new BrowserPageDevices(
  (effect) => void runFork(effect),
  (_webContentsId, inUse) => {
    pageDevices.inUse = inUse;
  },
);
app.commandLine.appendSwitch("use-fake-device-for-media-stream");

const browserPartition = "persist:nodex-browser-integration";

if (process.env.NODEX_BROWSER_INTEGRATION_USER_DATA) {
  app.setPath("userData", process.env.NODEX_BROWSER_INTEGRATION_USER_DATA);
}

void app.whenReady().then(async () => {
  const browserSession = session.fromPartition(browserPartition);
  const shouldGrantPermission = (permission, details) =>
    details.isMainFrame === true
    && permission === "clipboard-sanitized-write";
  browserSession.setPermissionCheckHandler(
    (_webContents, permission, _origin, details) =>
      permission === "media" || shouldGrantPermission(permission, details),
  );
  browserSession.setPermissionRequestHandler(
    (webContents, permission, callback, details) => {
      if (permission === "media") {
        const { origin } = new URL(details.requestingUrl);
        void runPromise(devices.follow(webContents, origin)).then(callback);
        return;
      }
      callback(shouldGrantPermission(permission, details));
    },
  );

  const window = new BrowserWindow({
    show: false,
    width: 900,
    height: 700,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
    },
  });
  window.webContents.on(
    "will-attach-webview",
    (_event, webPreferences, params) => {
      Object.assign(webPreferences, {
        allowRunningInsecureContent: false,
        contextIsolation: true,
        // Without this Chromium drops the request before the window-open handler.
        disablePopups: false,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        nodeIntegrationInWorker: false,
        partition: browserPartition,
        plugins: false,
        sandbox: true,
        webSecurity: true,
        webviewTag: false,
      });
      delete webPreferences.preload;
      delete webPreferences.preloadURL;
      params.partition = browserPartition;
      delete params.nodeintegration;
      delete params.preload;
      delete params.webpreferences;
    },
  );
  const windowOpenRequests = [];
  globalThis.browserPlatformWindowOpenRequests = windowOpenRequests;
  window.webContents.on("did-attach-webview", (_event, guest) => {
    const guestId = guest.id;
    const releaseDialogs = installBrowserPageDialogAdapter(
      guest,
      (info, callback) => {
        pageDialogs.requests.push({
          dialogType: info.dialogType,
          messageText: info.messageText,
          frameUrl: info.frame.url,
          mainFrame: info.frame === guest.mainFrame,
        });
        pageDialogs.pending = callback;
        if (typeof pageDialogs.accept !== "boolean") return;
        pageDialogs.pending = null;
        callback(pageDialogs.accept, "");
      },
      () => {
        pageDialogs.pending = null;
      },
    );
    guest.once("destroyed", () => {
      try {
        releaseDialogs();
        pageDialogs.disposalByGuestId.set(guestId, { released: true });
      } catch (error) {
        pageDialogs.disposalByGuestId.set(guestId, { released: false, error: String(error) });
      }
    });
    guest.setWindowOpenHandler(({ url, disposition }) => {
      windowOpenRequests.push({ url, disposition });
      return { action: "deny" };
    });
  });
  await window.loadFile(path.join(__dirname, "index.html"));
});

app.on("window-all-closed", () => app.quit());
