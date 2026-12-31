import { expect, type Locator, type Page } from "@playwright/test";

/**
 * Opens the steps the last reply folded away when it ended, and the group they may be gathered in.
 * The fold can come after the reply's last words, so wait for it: a step a test finds before that
 * is taken off the page while the test reaches for it.
 */
export async function openFinishedWork(scope: Page | Locator): Promise<void> {
  // The title bar can cover these rows once a reply has scrolled; the keyboard does not care.
  const open = async (toggle: Locator) => {
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.press("Enter");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
  };
  const work = scope.getByRole("button", { name: /^Worked for/u }).last();
  await expect(work).toBeVisible();
  await open(work);
  const group = scope.getByTestId("agent-activity-group-toggle").last();
  if ((await group.count()) > 0) await open(group);
}
