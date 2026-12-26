import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { ElectronScenarioHarness } from "../../scripts/scenarios/harness/electron-e2e-harness";
import {
  dayAxis,
  DEFAULT_DAY,
  topOf,
} from "../../src/renderer/features/schedule/calendar/day-axis";
import type { PageSchedule, ScheduleReadResult } from "../../src/shared/page-schedule";
import {
  createConvergenceBoardPage,
  createConvergenceProject,
  invokeIpc,
  requireIpcValue,
} from "./support/editor-scenario";

const readSchedule = async (page: Page, pageId: string): Promise<PageSchedule | null> => {
  const { value } = requireIpcValue<ScheduleReadResult>(
    await invokeIpc(page, "schedule:read", {
      kind: "page_schedule",
      page_id: pageId,
      zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    }),
    "Read a schedule",
  );
  if (value.kind !== "page_schedule") throw new Error("Expected a Page's schedule");
  return value.value ?? null;
};

const startsOf = async (page: Page, pageId: string): Promise<readonly string[]> =>
  (await readSchedule(page, pageId))?.occurrences.map(({ slot }) => slot.start.slice(11)) ?? [];

/** Moves the pointer the way a hand does, so every zone on the way sees the drag. */
const drag = async (
  page: Page,
  source: Locator,
  target: { readonly x: number; readonly y: number },
): Promise<void> => {
  const box = await source.boundingBox();
  if (!box) throw new Error("The dragged item has no box");
  await page.mouse.move(box.x + box.width / 2, box.y + Math.min(box.height / 2, 10));
  await page.mouse.down();
  try {
    await page.mouse.move(target.x, target.y, { steps: 12 });
  } finally {
    await page.mouse.up();
  }
};

test("plans a Page by dragging it, takes that back, and writes in its card", async () => {
  // oxlint-disable-next-line nodex/no-explicit-test-timeout -- One scenario seeds a store, starts the application and waits for Core after every step.
  test.setTimeout(180_000);
  const harness = await ElectronScenarioHarness.create({ label: "calendar" });
  try {
    const page = await harness.launch();
    const workspace = path.join(harness.profile.runRoot, "launch");
    mkdirSync(workspace);
    const project = await createConvergenceProject(page, "Launch", workspace);
    const { pageId } = await createConvergenceBoardPage(
      page,
      project,
      "Write the launch post",
      "",
      "plan",
    );

    await page.getByRole("button", { name: "Calendar", exact: true }).click();
    await expect(page.locator("[data-calendar-root]")).toBeFocused();
    await page.keyboard.press("d");
    const waiting = page.locator(`[data-calendar-item="tray:${pageId}"]`);
    await expect(waiting).toBeVisible();

    const hours = page.locator('[data-calendar-zone="time"]');
    const axis = dayAxis(DEFAULT_DAY);
    /** Where an hour of the shown day is on screen, with its night folded away. */
    const at = async (hour: number) => {
      const box = await hours.boundingBox();
      if (!box) throw new Error("The day has no box");
      return { x: box.x + box.width / 2, y: box.y + topOf(axis, hour * 60) };
    };
    await page.locator("[data-calendar-hours]").evaluate(
      (element, top) => {
        element.scrollTop = top;
      },
      topOf(axis, 9 * 60),
    );

    await drag(page, waiting, await at(11));
    await expect.poll(() => startsOf(page, pageId)).toEqual(["11:00"]);
    await expect(waiting).toHaveCount(0);

    const planned = hours.locator("[data-calendar-item]", { hasText: "Write the launch post" });
    await drag(page, planned, { x: (await at(14)).x, y: (await at(14)).y + 10 });
    await expect.poll(() => startsOf(page, pageId)).toEqual(["14:00"]);

    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => startsOf(page, pageId)).toEqual(["11:00"]);
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => startsOf(page, pageId)).toEqual([]);
    await expect(waiting).toBeVisible();

    // The card edits the Page itself, so closing it at once loses nothing.
    const body = page.locator("[data-page-card] .bn-editor");
    await waiting.click();
    await body.click();
    await page.keyboard.type("Ask support for the top questions");
    await page.keyboard.press("Escape");
    await expect(body).toHaveCount(0);
    await expect(waiting).toBeFocused();
    await page.reload();
    await waiting.click();
    await expect(body).toContainText("Ask support for the top questions");
  } finally {
    await harness.close();
  }
});
