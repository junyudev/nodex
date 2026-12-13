import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

import { materializeDevelopmentSeed } from "../../scripts/scenarios/harness/development-seed";
import {
  ElectronScenarioHarness,
  readBoundedElectronRuntimeLogs,
} from "../../scripts/scenarios/harness/electron-e2e-harness";
import { scriptedRuntimeRoot } from "../../scripts/scenarios/runtime/scripted-claude";
import { CLAUDE_WORKFLOW_SCENARIO_ID } from "../../scripts/scenarios/scenarios/agent-claude-workflow-run";
import { waitForCodexRuntimeCatalog } from "./support/agent-runtime-catalog";
import { invokeIpc } from "./support/editor-scenario";
import { waitForDraftScene } from "./support/new-chat-draft";
import { selectSubagentsList } from "./support/subagents-panel";

async function startWorkflow(page: Page, sessionId: string, prompt: string, name: string) {
  await page.locator(`[data-app-action-sidebar-thread-id="${sessionId}"]`).click();
  const scene = await waitForDraftScene(page, sessionId);
  const composer = scene.locator('[data-codex-composer="true"]:visible');
  await composer.fill(prompt);
  await composer.press("Enter");

  const activity = scene.getByTestId("workflow-run-activity");
  await expect(activity).toHaveCount(1);
  await expect(scene.getByText(/^(?:Called |Calling )?Workflow$/u)).toHaveCount(0);
  await activity.getByRole("button", { name, exact: true }).click();
  return { scene, activity, run: page.locator("[data-workflow-run]:visible") };
}

test("a Claude workflow opens its plan and member transcript, completes, and can be stopped", async ({}, testInfo) => {
  const harness = await ElectronScenarioHarness.create({
    label: "agent-claude-workflow-run",
    prepareAgentRuntime: false,
    environment: { NODEX_TEST_AGENT_RUNTIME_PROJECT_ROOT: "./scripted-agent-runtime" },
  });
  const root = scriptedRuntimeRoot(harness.profile.nodexHome);
  const releaseGate = (name: string) => fs.writeFileSync(path.join(root, "gates", name), "release");

  let page: Page | undefined;
  let activeSessionId: string | undefined;
  try {
    const manifest = await materializeDevelopmentSeed({
      scenarioId: CLAUDE_WORKFLOW_SCENARIO_ID,
      nodexHome: harness.profile.nodexHome,
      runtimeClock: "manual",
    });
    const releaseSession = manifest.entityIdsByKey?.releaseSession;
    const docsSession = manifest.entityIdsByKey?.docsSession;
    if (!releaseSession || !docsSession) throw new Error("Lumen Session identities missing");
    page = await harness.launch();
    await page.setViewportSize({ width: 1440, height: 960 });
    await waitForCodexRuntimeCatalog(page);
    const project = page.locator(`[data-app-action-sidebar-project-id="${manifest.projectId}"]`);
    await project.hover();
    const expand = project.getByRole("button", { name: "Expand project", exact: true });
    if (await expand.count()) await expand.click();

    activeSessionId = releaseSession;
    const name = "Release readiness audit";
    const { scene, activity, run } = await startWorkflow(
      page,
      releaseSession,
      "Audit Lumen’s release readiness.",
      name,
    );
    const phases = run.locator("[data-workflow-phase]");
    await expect(phases).toHaveCount(4);
    await expect(phases).toHaveText([/^Survey/u, /^Verify/u, /^Fix/u, /^Report/u]);
    await expect(
      run.getByText("Map changed routes, release settings, and the rollback plan."),
    ).toBeVisible();
    await expect(run.locator("[data-workflow-agent]")).toHaveCount(0);

    await run.getByRole("button", { name: "Back to subagents" }).click();
    const overview = page.locator("[data-subagents-panel-overview]");
    const card = overview.getByRole("button", { name: `Open subagent ${name}`, exact: true });
    await expect(card).toHaveCount(1);
    await expect(overview.locator("[data-delegation-node]")).toHaveCount(1);
    await selectSubagentsList(page);
    await expect(card).toHaveCount(1);
    await card.click();

    releaseGate("release-readiness-audit-launch");
    const verify = phases.filter({ hasText: /^Verify/u });
    const rows = verify.locator("[data-workflow-agent]");
    await expect(rows.filter({ hasText: "verify:media-smoke" })).toContainText(
      "ffmpeg not found on PATH",
    );
    await expect(
      rows.filter({ hasText: "verify:cache-headers" }).getByRole("img", { name: "Attempt 2" }),
    ).toBeVisible();
    const auth = rows.filter({ hasText: "verify:auth-flow" });
    await expect(auth).toContainText(
      "Passkey and password sign-in both returned to the requested page.",
    );
    await auth.getByRole("button").click();

    const detail = page.locator("[data-subagents-side-panel-tab]:visible");
    const back = detail.getByRole("button", { name: `Back to ${name}`, exact: true });
    await expect(back).toBeVisible();
    await expect(detail.locator('[data-codex-composer="true"]')).toHaveCount(0);
    await expect(
      detail.getByText("Verify sign-in and the password fallback with staging fixtures.", {
        exact: true,
      }),
    ).toBeVisible();
    const memberWork = detail.locator("[data-agent-body-toggle]").first();
    await expect(memberWork).toBeVisible();
    if ((await memberWork.getAttribute("aria-expanded")) === "false") await memberWork.click();
    await expect(detail.getByText(/auth-flow\.spec\.ts/u).first()).toBeVisible();
    // The member's reads and command share one activity group; its steps show once it opens.
    const memberSteps = detail.getByTestId("agent-activity-group-toggle").first();
    if ((await memberSteps.getAttribute("aria-expanded")) !== "true") await memberSteps.click();
    await expect(
      detail.getByRole("button", { name: "pnpm test auth-flow", exact: true }),
    ).toBeVisible();
    await expect(
      detail.getByText("Passkey and password sign-in both returned to the requested page.", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(detail.getByText(/^Evidence:/u)).toBeVisible();
    await back.click();
    await expect(run).toBeVisible();

    releaseGate("release-readiness-audit-verify");
    await expect(run.getByRole("heading", { name: "Result", exact: true })).toBeVisible();
    await expect(
      run.getByRole("heading", { name: "Ready for staging", exact: true }),
    ).toBeVisible();
    await expect(run.getByRole("button", { name: /^Script/u })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    const leadWork = scene.locator("[data-agent-body-toggle]").first();
    if ((await leadWork.getAttribute("aria-expanded")) === "false") await leadWork.click();
    await expect(activity).toHaveCount(1);
    await expect(
      scene.getByTestId("workflow-run-report").getByRole("button", { name, exact: true }),
    ).toBeVisible();

    activeSessionId = docsSession;
    const quick = await startWorkflow(
      page,
      docsSession,
      "Refresh the onboarding docs.",
      "Docs refresh audit",
    );
    releaseGate("docs-refresh-audit-launch");
    await expect(quick.run.locator("[data-workflow-agent]")).toHaveCount(2);
    await quick.run.getByRole("button", { name: "Stop", exact: true }).click();
    await expect(quick.run.getByText("Workflow stopped before all checks finished.")).toBeVisible();
    const quickWork = quick.scene.locator("[data-agent-body-toggle]").first();
    if ((await quickWork.getAttribute("aria-expanded")) === "false") await quickWork.click();
    await expect(quick.activity).toHaveAttribute("aria-label", /Stopped/u);
    const review = quick.run.getByRole("button", { name: /^Review/u });
    if ((await review.getAttribute("aria-expanded")) === "false") await review.click();
    await expect(quick.run.locator("[data-workflow-agent]").getByText("Stopped")).toHaveCount(2);
  } catch (error) {
    if (page && !page.isClosed()) {
      const snapshot = await page.locator("body").ariaSnapshot().catch(String);
      await testInfo.attach("workbench", { body: snapshot, contentType: "text/plain" });
      const threadId = await page
        .locator("[data-workflow-run]:visible")
        .evaluateAll(([run]) => run?.getAttribute("data-workflow-run"));
      if (activeSessionId && threadId) {
        const projectedRun = await invokeIpc(page, "agent-runtime:session:workflow-run", {
          sessionId: activeSessionId,
          threadId,
        }).catch(String);
        await testInfo.attach("workflow-projection", {
          body: JSON.stringify(projectedRun, null, 2),
          contentType: "application/json",
        });
      }
    }
    await testInfo.attach("runtime-logs", {
      body: Buffer.from(await readBoundedElectronRuntimeLogs(harness.profile)),
      contentType: "text/plain",
    });
    const nativePeerLog = path.join(root, "native.jsonl");
    if (fs.existsSync(nativePeerLog)) {
      await testInfo.attach("native-peer", { path: nativePeerLog, contentType: "text/plain" });
    }
    throw error;
  } finally {
    await harness.close();
  }
});
