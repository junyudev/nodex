import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  withElectronScenario,
  type ElectronScenarioContext,
} from "../../scripts/scenarios/harness/electron-e2e-harness";
import { terminalInput, terminalSurface, toggleTerminal } from "./support/terminal";

const composer = (page: Page): Locator => page.locator("[data-codex-composer='true']:visible");
const panelTabs = (page: Page): Locator =>
  page.locator("[data-panel-tab-row]:visible").getByRole("tab");

function withChat(label: string, run: (context: ElectronScenarioContext) => Promise<void>) {
  return withElectronScenario(
    { label, scenarioId: null, windows: "background" },
    async (context) => {
      await context.page.getByRole("button", { name: "New chat", exact: true }).first().click();
      await composer(context.page).click();
      await run(context);
    },
  );
}

async function typeIntoTerminal(page: Page, command: string): Promise<void> {
  await page.keyboard.insertText(command);
  await page.keyboard.press("Enter");
}

test.describe("Terminal keyboard focus", () => {
  test("goes from the chat to a working shell and back", async () => {
    await withChat("terminal-focus-toggle", async ({ application, page }) => {
      await toggleTerminal({ application, page });
      await expect(terminalInput(page)).toBeFocused();

      // The first keystrokes after the shortcut reach the shell without a click.
      await typeIntoTerminal(page, "echo typed-without-a-click");
      await expect(terminalSurface(page).locator(".xterm-rows")).toContainText(
        "typed-without-a-click",
      );

      // The key leaves the Terminal unconsumed, so the accelerator can still reach the menu.
      await page.evaluate(() => {
        window.addEventListener("keydown", (event) => {
          if (event.key.toLowerCase() === "j") {
            document.documentElement.dataset.toggleKeyConsumed = String(event.defaultPrevented);
          }
        });
      });
      await page.keyboard.press("ControlOrMeta+j");
      await expect(page.locator("html")).toHaveAttribute("data-toggle-key-consumed", "false");

      // The panel opened for the Terminal, so it closes with it.
      await toggleTerminal({ application, page });
      await expect(terminalSurface(page)).toHaveCount(0);
      await expect(panelTabs(page)).toHaveCount(0);
      await expect(composer(page)).toBeFocused();
      await page.keyboard.insertText("back in the composer");
      await expect(composer(page)).toContainText("back in the composer");

      // The command palette reaches the same shell again.
      await page.keyboard.press("ControlOrMeta+k");
      await page.getByRole("combobox").fill("Toggle terminal");
      await page.keyboard.press("Enter");
      await expect(terminalInput(page)).toBeFocused();
      await expect(terminalSurface(page).locator(".xterm-rows")).toContainText(
        "typed-without-a-click",
      );
      await expect(panelTabs(page)).toHaveCount(1);
    });
  });

  test("covers the tab beside the chat and brings it back", async () => {
    await withChat("terminal-focus-cover", async ({ application, page }) => {
      await page.getByRole("button", { name: "New tab", exact: true }).click();
      await page
        .getByRole("tabpanel", { name: "New tab", exact: true })
        .getByRole("button", { name: /^Files/u })
        .click();
      const files = page.getByRole("tab", { name: "Files", exact: true });
      await expect(files).toHaveAttribute("aria-selected", "true");
      await composer(page).click();

      await toggleTerminal({ application, page });
      await expect(terminalInput(page)).toBeFocused();
      await expect(files).toHaveAttribute("aria-selected", "false");

      await toggleTerminal({ application, page });
      await expect(files).toHaveAttribute("aria-selected", "true");
      await expect(composer(page)).toBeFocused();
      await expect(panelTabs(page)).toHaveCount(2);
    });
  });

  test("follows Terminal tabs as they open, are chosen and exit", async () => {
    await withChat("terminal-focus-tabs", async ({ application, page }) => {
      await toggleTerminal({ application, page });
      await expect(terminalInput(page)).toBeFocused();
      const firstId = (await terminalSurface(page).getAttribute("id")) ?? "";

      await page.keyboard.press("Meta+t");
      await expect(panelTabs(page)).toHaveCount(2);
      await expect(terminalSurface(page)).not.toHaveAttribute("id", firstId);
      await expect(terminalInput(page)).toBeFocused();
      const secondId = (await terminalSurface(page).getAttribute("id")) ?? "";

      await panelTabs(page).first().click();
      await expect(terminalSurface(page)).toHaveAttribute("id", firstId);
      await expect(terminalInput(page)).toBeFocused();

      await typeIntoTerminal(page, "exit");
      await expect(panelTabs(page)).toHaveCount(1);
      await expect(terminalSurface(page)).toHaveAttribute("id", secondId);
      await expect(terminalInput(page)).toBeFocused();

      await typeIntoTerminal(page, "exit");
      await expect(terminalSurface(page)).toHaveCount(0);
      await expect(composer(page)).toBeFocused();
    });
  });

  test("covers a Project's Inbox, and a Terminal that merely mounts leaves the cursor alone", async () => {
    await withElectronScenario(
      { label: "terminal-focus-project", scenarioId: null, windows: "background" },
      async ({ application, page }) => {
        const openProject = page
          .getByRole("navigation", { name: "Home", exact: true })
          .getByRole("button", { name: "Open My Project", exact: true });
        const inbox = page.locator('[data-inbox-scope="project"]:visible');
        await openProject.click();
        await expect(inbox).toBeVisible();

        await toggleTerminal({ application, page });
        await expect(terminalInput(page)).toBeFocused();
        await expect(inbox).toHaveCount(0);
        await toggleTerminal({ application, page });
        await expect(terminalSurface(page)).toHaveCount(0);
        await expect(inbox).toBeVisible();
        await toggleTerminal({ application, page });
        await expect(terminalInput(page)).toBeFocused();

        // Coming back to the Scene mounts its Terminal again without anyone asking for it.
        await page.getByRole("button", { name: "New chat", exact: true }).first().click();
        await expect(terminalSurface(page)).toHaveCount(0);
        await openProject.click();
        await expect(terminalSurface(page).locator(".xterm-screen")).toBeVisible();
        await expect(terminalInput(page)).not.toBeFocused();
      },
    );
  });
});
