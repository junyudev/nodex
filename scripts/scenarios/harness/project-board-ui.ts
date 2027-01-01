import type { Page } from "playwright";

/**
 * Selects the Project's Board, which is how scenario Projects show their Database. A Project opens
 * on its Inbox Home; the Database is an ordinary `Project tasks` tab beside it, opened from the Home's
 * Project tasks button when the Scene has none yet.
 */
export const openProjectBoard = async (page: Page): Promise<void> => {
  const tabs = page.locator("[data-panel-tab-row]");
  const home = tabs.getByRole("tab", { name: "Inbox", exact: true });
  const board = tabs.getByRole("tab", { name: "Project tasks", exact: true }).first();
  await home.waitFor();
  if ((await board.count()) === 0) {
    if ((await home.getAttribute("aria-selected")) !== "true") await home.click();
    await page.getByRole("button", { name: "Project tasks", exact: true }).click();
  } else if ((await board.getAttribute("aria-selected")) !== "true") {
    await board.click();
  }
  await board.and(page.locator('[aria-selected="true"]')).waitFor();
};
