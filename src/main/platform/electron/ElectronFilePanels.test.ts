import { EventEmitter } from "node:events";
import type { BrowserWindow, Dialog } from "electron";
import { expect, test } from "vitest";
import { makeElectronFilePanels } from "./ElectronFilePanels";

/** Electron answers a panel that macOS put away like one that someone confirmed. */
const pressed = { canceled: false, filePath: "/notes/report.md", filePaths: ["/notes/report.md"] };

function asking(answer = pressed) {
  const state = { destroyed: false, visible: true };
  const window = Object.assign(new EventEmitter(), {
    isDestroyed: () => state.destroyed,
    isVisible: () => state.visible,
  });
  let settle!: (value: typeof answer) => void;
  const settled = new Promise<typeof answer>((resolve) => {
    settle = resolve;
  });
  const show = () => settled;
  const panels = makeElectronFilePanels({
    showOpenDialog: show,
    showSaveDialog: show,
  } as unknown as Pick<Dialog, "showOpenDialog" | "showSaveDialog">);
  const owner = window as unknown as BrowserWindow;
  const asked = Promise.all([panels.chooseFiles(owner, {}), panels.chooseDestination(owner, {})]);
  return {
    state,
    window,
    answered: async () => {
      settle(answer);
      const [files, destination] = await asked;
      expect(window.listenerCount("close")).toBe(0);
      return { files, destination };
    },
  };
}

test("returns what someone chose", async () => {
  expect(await asking().answered()).toEqual({
    files: ["/notes/report.md"],
    destination: "/notes/report.md",
  });
  expect(await asking({ canceled: true, filePath: "", filePaths: [] }).answered()).toEqual({
    files: [],
    destination: null,
  });
});

test("takes a panel that went away with its window for no choice", async () => {
  const nothing = { files: [], destination: null };
  // The window may stay open: its document is asked before it closes.
  const closing = asking();
  closing.window.emit("close");
  expect(await closing.answered()).toEqual(nothing);

  const hidden = asking();
  hidden.state.visible = false;
  expect(await hidden.answered()).toEqual(nothing);

  const destroyed = asking();
  destroyed.state.destroyed = true;
  expect(await destroyed.answered()).toEqual(nothing);
});
