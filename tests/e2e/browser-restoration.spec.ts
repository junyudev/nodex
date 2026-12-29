import { mkdir, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { expect, test } from "@playwright/test";
import { withElectronScenario } from "../../scripts/scenarios/harness/electron-e2e-harness";
import {
  browserPageHtml,
  browserTab,
  openBrowserPage,
  visibleBrowserGuest,
} from "./support/browser-page";

test("Browser restores both history directions and can retry a missing local page @automatic", async ({}, testInfo) => {
  await mkdir(testInfo.outputDir, { recursive: true });
  const file = (name: string) => testInfo.outputPath(name + ".html");
  const url = (name: string) => pathToFileURL(file(name)).href;
  const save = (name: string) => writeFile(file(name), browserPageHtml(name));
  await Promise.all(["First page", "Middle page", "Last page", "Side page"].map(save));
  await withElectronScenario(
    { label: "browser-restoration", scenarioId: null, prepareAgentRuntime: false },
    async ({ harness, page }) => {
      const visit = async (name: string) => {
        const address = page.getByRole("textbox", { name: "Search or enter a URL" });
        await address.fill(url(name));
        await address.press("Enter");
      };
      const move = async (direction: "Back" | "Forward", title: string) => {
        await page
          .getByRole("group", { name: "Navigation", exact: true })
          .getByRole("button", { name: direction, exact: true })
          .click();
        await expect(browserTab(page, title)).toBeVisible();
      };
      await openBrowserPage(page, url("First page"));
      await expect(browserTab(page, "First page")).toBeVisible();
      await visit("Middle page");
      await expect(browserTab(page, "Middle page")).toBeVisible();
      await visit("Last page");
      await expect(browserTab(page, "Last page")).toBeVisible();
      await move("Back", "Middle page");
      // Left before its page has loaded, a tab still comes back under that page's name.
      await openBrowserPage(page, url("Side page"));
      await browserTab(page, "Middle page").click();
      await expect(browserTab(page, "Side page")).toBeVisible();
      page = await harness.restart();
      await expect(browserTab(page, "Side page")).toBeVisible();
      await expect(browserTab(page, "Middle page")).toBeVisible();
      await expect(visibleBrowserGuest(page)).toBeVisible();
      await move("Back", "First page");
      await move("Forward", "Middle page");
      await move("Forward", "Last page");

      await visit("Recovered page");
      await expect(page.getByRole("heading", { name: "File not found" })).toBeVisible();
      await save("Recovered page");
      await page.getByRole("button", { name: "Try again", exact: true }).click();
      await expect(browserTab(page, "Recovered page")).toBeVisible();
      await expect(visibleBrowserGuest(page)).toBeVisible();
    },
  );
});
