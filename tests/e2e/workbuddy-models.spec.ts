import { test, expect, type Page, type TestInfo } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";

import { withElectronScenario } from "../../scripts/scenarios/harness/electron-e2e-harness";
import { createScriptedAcpRegistryFixture } from "../../scripts/scenarios/runtime/scripted-acp-registry-fixture";
import { AGENT_CLI_SCENARIO_ID } from "../../scripts/scenarios/scenarios/agent-cli-workflow";
import { openComposerModelPicker } from "./support/composer-model-picker";
import { openNewChatDraft } from "./support/new-chat-draft";
import { closeWorkbenchSettings, openWorkbenchSettings } from "./support/workbench-settings";

const deepseek = "deepseek-v4.1-flash";
const paidDeepseek = "deepseek-v4.1-flash-sg";
const hy3 = "hy3";
const deepseekName = "DeepSeek V4.1 Flash";

interface PeerObservation {
  readonly method: string;
  readonly configId?: string;
  readonly value?: string;
  readonly promptText?: readonly string[];
}

async function readObservations(path: string): Promise<readonly PeerObservation[]> {
  const contents = await readFile(path, "utf8").catch((cause: unknown) => {
    if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") return "";
    throw cause;
  });
  return contents
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as PeerObservation);
}

async function captureThemes(page: Page, testInfo: TestInfo, surface: string): Promise<void> {
  const document = page.locator("html");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(document).not.toHaveClass(/\bdark\b/u);
  await page.screenshot({ path: testInfo.outputPath(`${surface}-light.png`) });
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(document).toHaveClass(/\bdark\b/u);
  await page.screenshot({ path: testInfo.outputPath(`${surface}-dark.png`) });
  await page.emulateMedia({ colorScheme: "light" });
}

test("sets up free WorkBuddy models and checks the advertised rate when sending @automatic", async ({}, testInfo) => {
  test.skip(process.platform === "win32", "The scripted Registry executable needs a POSIX host.");
  const ratesPath = testInfo.outputPath("workbuddy-rates.json");
  const rates = { [deepseek]: "x0.00", [paidDeepseek]: "x0.03", [hy3]: "x0.00" };
  const fixture = await createScriptedAcpRegistryFixture(testInfo.outputPath("registry-fixture"), {
    agent: { id: "codebuddy-code", name: "CodeBuddy Code" },
    scenario: {
      appendObservations: true,
      workBuddyAccount: true,
      authMethodIds: ["external", "internal"],
      requireAuthenticationBeforeSession: true,
      authenticationStatePath: testInfo.outputPath("workbuddy-authenticated"),
      sessionConfig: {
        id: "model",
        category: "model",
        currentValue: paidDeepseek,
        values: [deepseek, paidDeepseek, hy3],
        names: {
          [deepseek]: deepseekName,
          [paidDeepseek]: deepseekName,
          [hy3]: "Hy3",
        },
        modelRatesPath: ratesPath,
      },
    },
  });
  await writeFile(ratesPath, JSON.stringify(rates));

  await withElectronScenario(
    {
      label: "workbuddy-models",
      scenarioId: AGENT_CLI_SCENARIO_ID,
      environment: fixture.environment,
      onFailure: async ({ page, readRuntimeLogs }) => {
        await testInfo.attach("runtime", {
          body: await readRuntimeLogs(),
          contentType: "text/plain",
        });
        await testInfo.attach("workbuddy-peer", {
          body: JSON.stringify(await readObservations(fixture.observationPath), null, 2),
          contentType: "application/json",
        });
        if (page)
          await testInfo.attach("page", {
            body: await page.screenshot(),
            contentType: "image/png",
          });
      },
    },
    async ({ page }) => {
      await page.emulateMedia({ colorScheme: "light" });
      const scene = await openNewChatDraft(page);
      const notice = page.getByRole("alert").filter({ hasText: "Global dictation is ready." });
      if (await notice.isVisible())
        await notice.getByRole("button", { name: "Dismiss notification" }).click();

      const search = await openComposerModelPicker(page);
      await search.fill("WorkBuddy");
      // Exercise the offer's local calendar without replacing timers or the monotonic clock
      // that timestamps sends to Core. Only this renderer needs to read the simulated date.
      const nativeDate = await page.evaluateHandle(() => window.Date);
      const setOfferDate = (date: { month: number; day: number } | null) =>
        nativeDate.evaluate((Date, date) => {
          window.Date = date
            ? new Proxy(Date, {
                construct(target, args, newTarget) {
                  return Reflect.construct(
                    target,
                    args.length === 0 ? [2026, date.month, date.day, 12] : args,
                    newTarget,
                  );
                },
              })
            : Date;
          window.dispatchEvent(new Event("pageshow"));
        }, date);
      await setOfferDate({ month: 10, day: 30 });
      await page.getByRole("button", { name: /^Connect WorkBuddy\b/u }).click();

      const dialog = page.getByRole("dialog", { name: /^WorkBuddy/u });
      await expect(dialog.getByRole("button", { name: "International" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      const offer = dialog.getByRole("link", { name: "Announcement", exact: true });
      await expect(offer).toHaveCount(0);
      await setOfferDate({ month: 11, day: 1 });
      await expect(offer).toBeVisible();
      await dialog.getByRole("button", { name: "China", exact: true }).click();
      await expect(offer).toHaveCount(0);
      await captureThemes(page, testInfo, "site-picker-china");
      await dialog.getByRole("button", { name: "International", exact: true }).click();
      await setOfferDate({ month: 11, day: 14 });
      await expect(offer).toHaveAttribute(
        "href",
        "https://x.com/WorkBuddy_AI/status/2127526120379892115",
      );
      await captureThemes(page, testInfo, "site-picker");
      await setOfferDate({ month: 11, day: 15 });
      await expect(offer).toHaveCount(0);
      await captureThemes(page, testInfo, "site-picker-expired");
      await setOfferDate(null);
      await nativeDate.dispose();
      await dialog.getByRole("button", { name: "Install and connect", exact: true }).click();
      await dialog.getByRole("button", { name: /Scripted authentication external/u }).click();
      await dialog.getByRole("button", { name: "Show models", exact: true }).click();

      await expect(search).toBeVisible();
      await search.clear();
      const models = page.getByRole("listbox");
      const deepseekChoice = models.getByRole("option", { name: /^DeepSeek V4\.1 Flash\b/u });
      await expect(deepseekChoice).toHaveCount(1);
      await expect(deepseekChoice).toContainText("Free");
      await expect(models.getByRole("option", { name: /^Hy3\b/u })).toBeVisible();
      await deepseekChoice.hover();
      await expect(page.getByRole("tooltip").getByText("Credit multiplier x0.00")).toBeVisible();
      await captureThemes(page, testInfo, "picker");
      await deepseekChoice.click();

      const composer = scene.locator(
        '[data-codex-composer="true"][contenteditable="true"]:visible',
      );
      const send = scene.getByRole("button", { name: "Send prompt", exact: true });
      await composer.fill("Run the free model");
      await send.click();
      await expect(scene.getByText(fixture.reply, { exact: true })).toBeVisible();

      const beforeChange = await readObservations(fixture.observationPath);
      const firstPrompt = beforeChange.findIndex(({ method }) => method === "session/prompt");
      expect(firstPrompt).toBeGreaterThan(0);
      expect(beforeChange.slice(0, firstPrompt)).toContainEqual({
        method: "session/set_config_option",
        configId: "model",
        value: deepseek,
      });
      expect(beforeChange[firstPrompt]?.promptText?.join("\n")).toContain("Run the free model");

      await openWorkbenchSettings(page);
      await page.getByRole("link", { name: "Agents", exact: true }).click();
      const workbuddy = page.getByRole("region", { name: "WorkBuddy", exact: true });

      await workbuddy.getByRole("button", { name: /^WorkBuddy\b/u, expanded: false }).click();
      await workbuddy.getByRole("button", { name: "Show Models", exact: true }).click();
      await expect(workbuddy.getByText("x0.00", { exact: true }).first()).toBeVisible();
      await expect(workbuddy.getByText("x0.03", { exact: true })).toBeVisible();
      await expect(workbuddy.getByText("160 credits", { exact: true }).last()).toBeVisible();
      const paid = workbuddy.locator("label").filter({ hasText: "x0.03" }).getByRole("switch");
      await expect(paid).not.toBeChecked();
      await paid.click();
      await expect(paid).toBeChecked();
      await captureThemes(page, testInfo, "settings");
      await closeWorkbenchSettings(page);
      const meter = page.locator('[data-usage-meter="workbuddy"]');
      await meter.hover();
      await expect(page.locator('[data-usage-card="workbuddy"]')).toContainText("160");
      await captureThemes(page, testInfo, "balance");

      // The previously selected ID now costs credits. The peer must never receive the next prompt.
      await writeFile(ratesPath, JSON.stringify({ ...rates, [deepseek]: "x0.03" }));
      await composer.fill("Keep this work from spending credits");
      await send.click();
      await expect(scene.getByText("WorkBuddy rate changed", { exact: true })).toBeVisible();
      await expect(scene.getByRole("button", { name: "Choose model", exact: true })).toBeVisible();
      expect(
        (await readObservations(fixture.observationPath)).filter(
          ({ method }) => method === "session/prompt",
        ),
      ).toHaveLength(1);
      await scene.getByRole("button", { name: "Choose model", exact: true }).click();
      const choices = page
        .getByRole("listbox")
        .getByRole("option", { name: /^DeepSeek V4\.1 Flash\b/u });
      await choices.filter({ hasNotText: "Off" }).last().click();
      await composer.fill("Use the enabled paid model");
      await send.click();
      await expect
        .poll(
          async () =>
            (await readObservations(fixture.observationPath)).filter(
              ({ method }) => method === "session/prompt",
            ).length,
        )
        .toBe(2);
      const sent = await readObservations(fixture.observationPath);
      expect(
        sent.filter(({ method }) => method === "session/set_config_option").at(-1)?.value,
      ).toBe(paidDeepseek);
      expect(
        sent
          .filter(({ method }) => method === "session/prompt")
          .at(-1)
          ?.promptText?.join("\n"),
      ).toContain("Use the enabled paid model");

      await openWorkbenchSettings(page);
      await page.getByRole("link", { name: "Agents", exact: true }).click();
      const closed = workbuddy.getByRole("button", { name: /^WorkBuddy/u, expanded: false });
      await closed.click();
      await workbuddy.getByRole("button", { name: "Add connection" }).click();
      await expect(dialog.getByText("China", { exact: true })).toBeVisible();
      await dialog.getByRole("button", { name: "Install and connect" }).click();
      await dialog.getByRole("button", { name: /Scripted authentication internal/u }).click();
      await dialog.getByRole("button", { name: "Done", exact: true }).click();
      const cn = workbuddy.getByRole("group", { name: "China", exact: true });
      const intl = workbuddy.getByRole("group", { name: "International", exact: true });
      await expect(cn.getByText("Unavailable", { exact: true })).toBeVisible();
      await expect(intl.getByText("160 credits", { exact: true })).toBeVisible();
      await expect(workbuddy.getByRole("button", { name: "Add connection" })).toHaveCount(0);
      await workbuddy.evaluate((section) => section.scrollIntoView({ block: "start" }));
      await captureThemes(page, testInfo, "both-sites");
      await cn.getByRole("button", { name: "Show Models", exact: true }).click();
      await expect(
        cn.locator("label").filter({ hasText: paidDeepseek }).getByRole("switch"),
      ).not.toBeChecked();
    },
  );
});
