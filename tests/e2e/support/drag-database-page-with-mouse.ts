import { expect, type Locator, type Page } from "@playwright/test";

interface Point {
  readonly x: number;
  readonly y: number;
}

const requireBox = async (locator: Locator, label: string) => {
  const box = await locator.boundingBox();
  if (!box) throw new Error(`${label} has no layout box`);
  return box;
};

/**
 * Drags a Page from a Database view with the real pointer: press, cross Chromium's drag threshold,
 * travel in steps, then move twice inside the target because the first move may emit only
 * `dragenter`. `source` is the element that carries the drag.
 */
const dragDatabasePageWithMouse = async (input: {
  readonly page: Page;
  readonly source: Locator;
  readonly grip: Point;
  readonly drop: Point;
  readonly beforeRelease: () => Promise<void>;
}): Promise<void> => {
  const { page, source, grip, drop } = input;
  let released = false;
  try {
    await page.mouse.move(grip.x, grip.y);
    await page.mouse.down();
    await page.mouse.move(grip.x + 12, grip.y, { steps: 4 });
    await expect(source).toHaveAttribute("data-database-view-page-drag-active", "true");
    await page.mouse.move(drop.x, drop.y, { steps: 30 });
    await page.mouse.move(drop.x + 1, drop.y + 1);
    await page.mouse.move(drop.x + 2, drop.y + 2);
    await input.beforeRelease();
    await page.mouse.up();
    released = true;
  } finally {
    // Deliberately do not retry: a failed gesture may already have committed.
    if (!released) await page.mouse.up().catch(() => undefined);
  }
};

/** Drops a Board card just after another. `changesGroup` says whether the drop sets a Property. */
export const dragBoardCardAfterWithMouse = async ({
  page,
  source,
  target,
  changesGroup,
}: {
  readonly page: Page;
  readonly source: Locator;
  readonly target: Locator;
  readonly changesGroup: boolean;
}): Promise<void> => {
  const sourceBox = await requireBox(source, "Board card");
  const targetBox = await requireBox(target, "Board drop target");
  const position = page.locator('[data-board-drop-indicator="true"]');
  const propertyChange = page.locator('[data-board-property-change-indicator="true"]');
  await dragDatabasePageWithMouse({
    page,
    source,
    grip: { x: sourceBox.x + 3, y: sourceBox.y + sourceBox.height / 2 },
    drop: {
      x: targetBox.x + targetBox.width / 2,
      y: targetBox.y + Math.max(24, targetBox.height - 18),
    },
    beforeRelease: async () => {
      await expect(position).toBeVisible();
      await expect(propertyChange).toHaveCount(changesGroup ? 1 : 0);
    },
  });
  await expect(position).toHaveCount(0);
  await expect(propertyChange).toHaveCount(0);
};

/** Drops a Board card or List row into a Page's body, near its start. */
export const dragDatabasePageToEditorWithMouse = async ({
  page,
  source,
  editor,
}: {
  readonly page: Page;
  readonly source: Locator;
  readonly editor: Locator;
}): Promise<void> => {
  const surface = editor.locator('.ProseMirror[contenteditable="true"]').first();
  await source.scrollIntoViewIfNeeded();
  await surface.scrollIntoViewIfNeeded();
  const sourceBox = await requireBox(source, "Database Page");
  const surfaceBox = await requireBox(surface, "Page body");
  const viewport = await page.evaluate(() => ({ height: innerHeight, width: innerWidth }));
  const left = Math.max(surfaceBox.x, 0) + 16;
  const top = Math.max(surfaceBox.y, 0) + 16;
  const right = Math.min(surfaceBox.x + surfaceBox.width, viewport.width) - 16;
  const bottom = Math.min(surfaceBox.y + surfaceBox.height, viewport.height) - 16;
  if (right <= left || bottom <= top) throw new Error("The Page body has no visible drop surface");
  await dragDatabasePageWithMouse({
    page,
    source,
    grip: {
      x: sourceBox.x + Math.min(12, sourceBox.width / 2),
      y: sourceBox.y + sourceBox.height / 2,
    },
    drop: { x: Math.min(left + 160, right), y: Math.min(top + 64, bottom) },
    beforeRelease: () =>
      expect(editor.locator("[data-block-transfer-drop-indicator]")).toBeVisible(),
  });
};
