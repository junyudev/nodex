import { expect, type Locator, type Page } from "@playwright/test";
import { invokeIpc } from "./editor-scenario";

/** Durable creation precedes navigation. Input must target the new Session's rendered Scene. */
export async function waitForDraftScene(page: Page, sessionId: string): Promise<Locator> {
  const scene = page.locator(`[data-workbench-scene-owner="session:${sessionId}"]`);
  await expect(scene).toBeVisible();
  return scene;
}

/** Open the named Project's draft, defaulting to the first Project in a fresh Profile. */
export async function openNewChatDraft(
  page: Page,
  target?: { id: string; name: string },
): Promise<Locator> {
  const project = target ?? (await invokeIpc(page, "projects:list")).items[0];
  if (!project) throw new Error("The Profile has no Project to start a chat in");
  await page
    .getByRole("button", { name: `Start new chat in ${project.name}`, exact: true })
    .click();
  let sessionId: string | null = null;
  await expect
    .poll(
      async () => {
        const tasks = await invokeIpc(page, "workspace:tasks:list", project.id, { first: 50 });
        // A draft has neither a native Thread nor an Agent execution binding.
        const drafts = tasks.items.filter(
          (task) => task.thread == null && task.executionRef == null,
        );
        sessionId = drafts.length === 1 ? drafts[0]!.id : null;
        return sessionId;
      },
      { timeout: 30_000 },
    )
    .not.toBeNull();
  if (!sessionId) throw new Error("New chat did not create one draft Session");
  return waitForDraftScene(page, sessionId);
}
