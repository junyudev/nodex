import { expect, test } from "@playwright/test";
import { openProjectBoard } from "../../scripts/scenarios/harness/project-board-ui";
import { ElectronScenarioHarness } from "../../scripts/scenarios/harness/electron-e2e-harness";
import { placeCaretAtLineEnd } from "./support/caret";
import { dragBlockFromEditorWithMouse } from "./support/drag-block-with-mouse";
import { dragDatabasePageToEditorWithMouse } from "./support/drag-database-page-with-mouse";
import {
  createConvergenceBoardPage,
  createConvergenceProject,
  createConvergenceSubpage,
  invokeIpc,
  requireIpcValue,
  requireString,
  seedConvergenceDocument,
} from "./support/editor-scenario";
import { openBoardPageFromCard } from "./support/open-board-page";
import { selectEditorBlockRange } from "./support/select-editor-block-range";

test("undoes later typing before a native Subpage cut and restores the same owned Document @automatic", async () => {
  test.setTimeout(180_000);
  const harness = await ElectronScenarioHarness.create({ label: "chronological-editor-history" });
  const mod = process.platform === "darwin" ? "Meta" : "Control";
  try {
    const page = await harness.launch();
    const menuLabel = (direction: "undo" | "redo") =>
      harness.application.evaluate(
        ({ Menu }, command) => Menu.getApplicationMenu()?.getMenuItemById(`edit.${command}`)?.label,
        direction,
      );
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const project = await createConvergenceProject(
      page,
      "Chronological history",
      harness.profile.projectsDirectory,
    );
    const source = await createConvergenceBoardPage(
      page,
      project,
      "History source",
      "History fixture",
    );
    const seeded = await seedConvergenceDocument(
      page,
      project,
      source,
      "before\n\nafter\n\nsurvivor",
    );
    const child = await createConvergenceSubpage(
      page,
      project,
      source,
      "History child",
      seeded.blockIds[1],
    );
    await seedConvergenceDocument(page, project, child, "owned content\n\nowned tail");
    await page.getByRole("button", { name: "Open Chronological history", exact: true }).click();
    await openProjectBoard(page);
    const board = page.locator('[data-board-column-root][data-board-column-id="triage"]');
    await openBoardPageFromCard({
      page,
      card: board.locator(`[data-board-uuid-v7="${source.pageId}"]`),
      tabName: "History source",
    });
    const editor = page
      .getByRole("tabpanel", { name: /History source$/ })
      .locator('.nfm-editor .ProseMirror[contenteditable="true"]');
    const block = (id: string) => editor.locator(`.bn-block[data-id="${id}"]`);
    const owner = block(child.pageId);
    await expect(owner).toBeVisible();
    await selectEditorBlockRange({
      page,
      editor,
      firstBlock: block(seeded.blockIds[0]),
      lastBlock: block(seeded.blockIds[1]),
    });
    await page.keyboard.press(`${mod}+X`);
    await expect(owner).toHaveCount(0);
    const survivor = block(seeded.blockIds[2]).locator(
      ":scope > .bn-block-content .bn-inline-content",
    );
    await placeCaretAtLineEnd(survivor);
    await page.keyboard.type(" B-later");
    await expect(survivor).toHaveText("survivor B-later");
    await expect.poll(() => menuLabel("undo")).toBe("Undo Edit Text");
    await page.keyboard.press(`${mod}+Z`);
    await expect(survivor).toHaveText("survivor");
    await expect(owner).toHaveCount(0);
    await expect.poll(() => menuLabel("undo")).toBe("Undo Cut Blocks");
    await page.keyboard.press(`${mod}+Z`);
    await expect(owner).toBeVisible();
    await expect.poll(() => menuLabel("redo")).toBe("Redo Cut Blocks");
    const restored = requireIpcValue<{ documentId: string }>(
      await invokeIpc(page, "block-document:owned:prepare", project.projectId, child.pageId),
      "Restored child",
    );
    expect(restored.documentId).toBe(child.documentId);
    await page.keyboard.press(`${mod}+Shift+Z`);
    await expect(owner).toHaveCount(0);
    await page.keyboard.press(`${mod}+Shift+Z`);
    await expect(survivor).toHaveText("survivor B-later");
    // Chromium Undo and the explicit application-menu Redo both reach the
    // focused owner without relying on a DOM keydown.
    await survivor.click();
    const window = await harness.application.browserWindow(page);
    await window.evaluate((nativeWindow) => nativeWindow.webContents.undo());
    await expect(survivor).toHaveText("survivor");
    await harness.application.evaluate(({ Menu, BrowserWindow }) => {
      const command = Menu.getApplicationMenu()?.getMenuItemById("edit.redo");
      if (!command) throw new Error("The native Redo command is missing");
      command.click(command, BrowserWindow.getFocusedWindow() ?? undefined, {});
    });
    await expect(survivor).toHaveText("survivor B-later");
    expect(errors).toEqual([]);
  } finally {
    await harness.close();
  }
});

test("undoes a Block dropped on a Board at once and in the order of the edits around it @automatic", async () => {
  const harness = await ElectronScenarioHarness.create({ label: "drop-in-editor-history" });
  const mod = process.platform === "darwin" ? "Meta" : "Control";
  try {
    const page = await harness.launch();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const project = await createConvergenceProject(
      page,
      "Interaction history",
      harness.profile.projectsDirectory,
    );
    const target = await createConvergenceBoardPage(page, project, "Drop anchor", "Anchor Page");
    const source = await createConvergenceBoardPage(page, project, "History source", "Source Page");
    const seeded = await seedConvergenceDocument(
      page,
      project,
      source,
      "Promoted block\n\nIndependent text",
    );
    await page.getByRole("button", { name: "Open Interaction history", exact: true }).click();
    await openProjectBoard(page);
    const triage = page.locator('[data-board-column-root][data-board-column-id="triage"]');
    await openBoardPageFromCard({
      page,
      card: triage.locator(`[data-board-uuid-v7="${source.pageId}"]`),
      tabName: "History source",
    });
    const editor = page.getByRole("tabpanel", { name: /History source$/ }).locator(".nfm-editor");
    const surface = editor.locator('.ProseMirror[contenteditable="true"]');
    const dropped = surface.locator(`.bn-block[data-id="${seeded.blockIds[0]}"]`);
    const independentText = surface
      .locator(`.bn-block[data-id="${seeded.blockIds[1]}"]`)
      .locator(":scope > .bn-block-content .bn-inline-content");
    const created = triage.getByRole("article", { name: "Drag Promoted block", exact: true });
    const drop = async () => {
      await dragBlockFromEditorWithMouse({
        page,
        sourceBlock: dropped,
        sourceEditor: editor,
        target: triage.locator(`[data-board-uuid-v7="${target.pageId}"]`),
        expectedFeedback: page.locator('[data-board-drop-indicator="true"]'),
      });
      await expect(created).toHaveCount(1);
      await expect(dropped).toHaveCount(0);
    };
    const append = async (text: string) => {
      await placeCaretAtLineEnd(independentText);
      await page.keyboard.type(text);
    };
    const undo = () => page.keyboard.press(`${mod}+Z`);
    const redo = () => page.keyboard.press(`${mod}+Shift+Z`);

    // The drop takes the Block, and the keyboard with it. The committed projection is the only
    // wait: no pointer, focus or selection repair may choose who gets the next Undo.
    await drop();
    await undo();
    await expect(dropped).toBeVisible();
    await expect(created).toHaveCount(0);

    await append(" older");
    await expect(independentText).toHaveText("Independent text older");
    await drop();
    const promotedPageId = requireString(
      await created.getAttribute("data-board-uuid-v7"),
      "Promoted Page id",
    );
    const promoted = triage.locator(`[data-board-uuid-v7="${promotedPageId}"]`);
    await undo();
    await expect(dropped).toBeVisible();
    await expect(promoted).toHaveCount(0);
    await expect(independentText).toHaveText("Independent text older");
    await redo();
    await expect(promoted).toBeVisible();
    await expect(dropped).toHaveCount(0);

    await append(" newer");
    await expect(independentText).toHaveText("Independent text older newer");
    await undo();
    await expect(independentText).toHaveText("Independent text older");
    await expect(promoted).toBeVisible();
    await undo();
    await expect(dropped).toBeVisible();
    await expect(promoted).toHaveCount(0);
    await expect(independentText).toHaveText("Independent text older");
    await undo();
    await expect(independentText).toHaveText("Independent text");

    await redo();
    await expect(independentText).toHaveText("Independent text older");
    await redo();
    await expect(promoted).toBeVisible();
    await expect(dropped).toHaveCount(0);
    await redo();
    await expect(independentText).toHaveText("Independent text older newer");
    await expect(promoted).toHaveCount(1);

    // A card dropped in the opposite direction becomes a Subpage. Undo and Redo
    // must reach the same gesture immediately, without a click to restore focus.
    const card = triage.locator(`[data-board-uuid-v7="${target.pageId}"]`);
    const subpage = surface.locator(`.bn-block[data-id="${target.pageId}"]`);
    await dragDatabasePageToEditorWithMouse({ page, source: card, editor });
    await expect(subpage).toBeVisible();
    await expect(card).toHaveCount(0);
    await undo();
    await expect(card).toBeVisible();
    await expect(subpage).toHaveCount(0);
    await redo();
    await expect(subpage).toBeVisible();
    await expect(card).toHaveCount(0);

    await dragBlockFromEditorWithMouse({
      page,
      sourceBlock: subpage,
      sourceEditor: editor,
      target: promoted,
      expectedFeedback: page.locator('[data-board-drop-indicator="true"]'),
    });
    await expect(card).toBeVisible();
    await expect(subpage).toHaveCount(0);
    await undo();
    await expect(subpage).toBeVisible();
    await expect(card).toHaveCount(0);
    await undo();
    await expect(card).toBeVisible();
    await expect(subpage).toHaveCount(0);
    await expect(independentText).toHaveText("Independent text older newer");
    expect(errors).toEqual([]);
  } finally {
    await harness.close();
  }
});
