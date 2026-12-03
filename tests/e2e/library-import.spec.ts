import { expect, test } from "@playwright/test";
import { withElectronScenario } from "../../scripts/scenarios/harness/electron-e2e-harness";
import {
  LIBRARY_IMPORT_SCENARIO_ID,
  requireLibraryImportScenarioFacts,
} from "../../scripts/scenarios/scenarios/library-import";
import { openWorkbenchSettings } from "./support/workbench-settings";

test("imports an Obsidian vault with nested Pages, mentions and a Database @automatic", async () => {
  await withElectronScenario(
    {
      label: "library-import",
      scenarioId: LIBRARY_IMPORT_SCENARIO_ID,
      seedThrough: "core",
    },
    async ({ application, page, facts }) => {
      const { sources } = requireLibraryImportScenarioFacts(facts);
      await application.evaluate(({ dialog }, sourcePath) => {
        dialog.showOpenDialog = async () => ({
          canceled: false,
          filePaths: [sourcePath],
          bookmarks: [],
        });
      }, sources.obsidian);

      await openWorkbenchSettings(page);
      await page.getByRole("link", { name: "Import", exact: true }).click();
      await expect(page.getByRole("region", { name: "Recent imports" })).toContainText("Personal");
      await page
        .getByRole("region", { name: "Notes & documents" })
        .getByRole("button", { name: "Choose vault" })
        .click();

      const review = page.getByRole("dialog", { name: "Import Research Vault" });
      const tree = review.getByRole("tree", { name: "What to import" });
      const folder = (name: string) =>
        tree
          .getByRole("treeitem")
          .filter({ has: page.getByRole("checkbox", { name: `Import ${name}`, exact: true }) });
      const books = folder("Books");
      await expect(books.getByText("5 pages", { exact: true })).toBeVisible();
      await expect(
        folder("Fieldwork").getByText("2 pages · 3 files", { exact: true }),
      ).toBeVisible();
      const mode = books.getByRole("group", { name: "Import Books as" });
      await expect(mode.getByRole("button", { name: "Pages", exact: true })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      const database = mode.getByRole("button", { name: "Database", exact: true });
      await database.click();
      await expect(database).toHaveAttribute("aria-pressed", "true");
      await review.getByRole("button", { name: "Import", exact: true }).click();

      const report = page.getByRole("dialog", { name: "Imported Research Vault" });
      await expect(report).toBeVisible();
      await report.getByRole("button", { name: "Open", exact: true }).click();

      await expect(page.getByRole("textbox", { name: "Page title" })).toHaveText("Research Vault");
      await expect(page.getByRole("button", { name: "Open Fieldwork", exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Open Index", exact: true }).click();
      await expect(page.getByRole("textbox", { name: "Page title" })).toHaveText("Index");
      await expect(
        page.getByRole("link", { name: "Open Page Site 2", exact: true }).first(),
      ).toBeVisible();

      // Books keeps its folder Page: its note, then the Database, then its subfolder.
      await page.getByRole("tab", { name: "Research Vault", exact: true }).click();
      await page.getByRole("button", { name: "Open Books", exact: true }).click();
      await expect(page.getByRole("textbox", { name: "Page title" })).toHaveText("Books");
      await expect(page.getByRole("button", { name: "Open Archive", exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Books", exact: true }).click();
      const rows = page.getByRole("grid", { name: "Database List", exact: true });
      await expect(rows.getByText("Atlas 2", { exact: true })).toBeVisible();
      await expect(rows.getByText("Field Guide", { exact: true })).toBeVisible();
    },
  );
});
