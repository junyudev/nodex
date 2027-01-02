import { expect, type Locator, type Page } from "@playwright/test";
import type { ElectronApplication } from "playwright";

interface TerminalHost {
  readonly application: ElectronApplication;
  readonly page: Page;
}

export const terminalSurface = (page: Page): Locator =>
  page.locator('[data-codex-terminal="true"]');
export const terminalInput = (page: Page): Locator =>
  page.getByRole("textbox", { name: "Terminal input" });

/**
 * Goes to the Terminal or, from inside it, back to what was there before. The shortcut belongs to
 * this application-menu item, which a key press sent to the page does not reach.
 */
export async function toggleTerminal({ application, page }: TerminalHost): Promise<void> {
  await application.evaluate(({ BrowserWindow, Menu }, url) => {
    const target = BrowserWindow.getAllWindows().find(
      (window) => window.webContents.getURL() === url,
    );
    if (!target) throw new Error("The test window is unavailable");
    const item = Menu.getApplicationMenu()?.getMenuItemById("view.toggleTerminal");
    if (!item) throw new Error("The Toggle Terminal menu item is unavailable");
    item.click({ triggeredByAccelerator: true }, target, target.webContents);
  }, page.url());
}

/** Puts the Terminal away and mounts a fresh renderer for the same shell. */
export async function reopenTerminal(host: TerminalHost): Promise<void> {
  const { page } = host;
  await expect(terminalInput(page)).toBeFocused();
  await toggleTerminal(host);
  await expect(terminalSurface(page)).toHaveCount(0);
  await toggleTerminal(host);
  await expect(terminalInput(page)).toBeFocused();
}
