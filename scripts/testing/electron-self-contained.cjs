/**
 * Keeps what a test app does inside it. Whoever is using this computer knows nothing of the test:
 * a link would open in their browser, a question from macOS would come up in front of everything,
 * and a global shortcut would take its keys from the app they are typing in. A test of one of these
 * functions replaces it and checks what Nodex asked for.
 */
const { app, globalShortcut, Notification, shell, systemPreferences } = require("electron");

const refuse = (name) => () => {
  throw new Error(`A test app reaches nothing outside itself. Replace ${name} to answer it.`);
};
shell.showItemInFolder = refuse("shell.showItemInFolder");
for (const name of ["openExternal", "openPath", "trashItem"]) {
  const answer = refuse(`shell.${name}`);
  shell[name] = async () => answer();
}
if (process.platform === "darwin") {
  const answer = refuse("systemPreferences.askForMediaAccess");
  systemPreferences.askForMediaAccess = async () => answer();
}
Notification.isSupported = () => false;
// Electron creates the object behind this one when it is first used, which it can be from then on.
void app.whenReady().then(() => {
  globalShortcut.register = () => false;
  globalShortcut.registerAll = () => {};
});
