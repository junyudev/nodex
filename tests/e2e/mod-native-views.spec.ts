import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";

import { withElectronScenario } from "../../scripts/scenarios/harness/electron-e2e-harness";
import {
  MODS_PAGE_TOOLS_DEVELOPING_MOD,
  MODS_PAGE_TOOLS_SCENARIO_ID,
  modsPageToolsFolder,
} from "../../scripts/scenarios/scenarios/mods-page-tools";
import { seededSourceFolder } from "../../scripts/scenarios/seed/source-folder";

test("a Mod's native view works in Home and the rail and follows its source", async () => {
  await withElectronScenario(
    {
      label: "mod-native-views",
      scenarioId: MODS_PAGE_TOOLS_SCENARIO_ID,
      seedThrough: "core",
    },
    async ({ page, profile }) => {
      const workspace = await seededSourceFolder(
        path.dirname(profile.nodexHome),
        MODS_PAGE_TOOLS_SCENARIO_ID,
      );
      const source = path.join(
        modsPageToolsFolder(workspace, MODS_PAGE_TOOLS_DEVELOPING_MOD),
        "ui/today.tsx",
      );
      const original = await readFile(source, "utf8");
      const section = page.locator('[data-app-action-sidebar-section-heading="Focus"]');
      const task = section.getByRole("textbox", { name: "Add a task" });

      await test.step("a task added in Home is in the rail view too", async () => {
        await task.fill("Write the guide");
        await task.press("Enter");
        await expect(task).toHaveValue("");
        await expect(section.getByText("Write the guide", { exact: true })).toBeVisible();

        await page
          .locator("[data-app-navigation-rail]")
          .getByRole("button", { name: "Focus", exact: true })
          .click();
        const view = page.getByRole("main");
        await expect(view.getByText("Write the guide", { exact: true })).toBeVisible();
        await view.getByRole("checkbox", { name: "Write the guide" }).click();
        await expect(section.getByRole("checkbox", { name: "Write the guide" })).toBeChecked();
      });

      await test.step("the open section follows an edit and names a mistake", async () => {
        await writeFile(
          source,
          original.replaceAll("placeholder={words.add}", 'placeholder="Next"'),
        );
        await expect(section.getByPlaceholder("Next")).toBeVisible();

        await writeFile(
          source,
          original.replace("const focus = useFocus();", 'throw new Error("No tasks file");'),
        );
        await expect(section.getByText(/ui\/today\.tsx:\d+ No tasks file/u)).toBeVisible();
        await section.getByRole("button", { name: "Open in Mods" }).click();
        await expect(page.getByText("Nodex couldn’t use these parts")).toBeVisible();
        await writeFile(source, original);
        await expect(page.getByText("Nodex couldn’t use these parts")).toBeHidden();
      });

      await test.step("the Mod's page hides the section and shows it again", async () => {
        const shown = page.getByRole("switch", { name: "Show in Home" });
        const home = page
          .locator("[data-app-navigation-rail]")
          .getByRole("button", { name: "Home", exact: true });
        await shown.click();
        await home.click();
        await expect(page.getByRole("button", { name: "New chat", exact: true })).toBeVisible();
        await expect(section).toBeHidden();
        await page.getByRole("button", { name: "Back", exact: true }).click();
        await shown.click();
        await home.click();
        await expect(section.getByText("Write the guide", { exact: true })).toBeVisible();
      });
    },
  );
});
