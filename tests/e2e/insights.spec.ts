import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createIntl } from "@formatjs/intl";
import { compactNumber } from "@nodex/insights-cards";
import { expect, test, type FrameLocator } from "@playwright/test";

import { withElectronScenario } from "../../scripts/scenarios/harness/electron-e2e-harness";
import { MCP_APP_LOCAL_SANDBOX_SCHEME } from "../../src/shared/mcp-app/mcp-app-schemes";
import { insightsTestRates, writeInsightsTranscripts } from "./support/insights-transcripts";

const intl = createIntl({ locale: "en-US", defaultLocale: "en-US" });

const tab = (app: FrameLocator, list: string, name: string) =>
  app.getByRole("tablist", { name: list }).getByRole("tab", { name, exact: true });

test("reads agent history into the Insights Mod and shares its cards", async () => {
  const claudeHome = await mkdtemp(path.join(tmpdir(), "nodex-insights-claude-"));
  try {
    await withElectronScenario(
      {
        label: "insights",
        scenarioId: null,
        isolateHostDirectories: true,
        environment: { CLAUDE_CONFIG_DIR: claudeHome },
      },
      async ({ application, page, profile }) => {
        const nowMs = Date.now();
        const totals = await writeInsightsTranscripts({
          claudeHome,
          codexHome: profile.codexHome,
          nowMs,
        });
        const stateDirectory = path.join(profile.nodexHome, "agent-runtime", "userdata");
        await mkdir(stateDirectory, { recursive: true });
        await writeFile(
          path.join(stateDirectory, "usage-model-rates.json"),
          JSON.stringify({ ...insightsTestRates, fetchedAtMs: nowMs }),
        );

        const railEntry = page
          .locator("[data-app-navigation-rail]")
          .getByRole("button", { name: "Insights", exact: true });
        const [guest] = await Promise.all([
          application
            .context()
            .waitForEvent("page", (candidate) =>
              candidate.url().startsWith(`${MCP_APP_LOCAL_SANDBOX_SCHEME}://`),
            ),
          railEntry.click(),
        ]);
        const app = guest.frameLocator('iframe[title="MCP App"]');
        const onboarding = app.getByRole("heading", {
          name: "See everything your agents have done",
          exact: true,
        });
        const readHistory = app.getByRole("button", { name: "Read my agent history", exact: true });
        const tokensLabel = app.getByText("Tokens processed", { exact: true });
        const tokens = tokensLabel.locator("xpath=following-sibling::div[1]");
        const allTokens = compactNumber(totals.tokens, intl);
        const grant = page.getByRole("dialog", { name: "Read your agent history?", exact: true });

        await test.step("declining keeps history behind consent", async () => {
          await expect(onboarding).toBeVisible();
          await expect(tokensLabel).toBeHidden();
          await readHistory.click();
          await expect(grant).toBeVisible();
          await grant.getByRole("button", { name: "Not now", exact: true }).click();
          await expect(grant).toBeHidden();
          await expect(readHistory).toBeEnabled();
          await expect(onboarding).toBeVisible();
          await expect(tokensLabel).toBeHidden();
        });

        await test.step("granting loads history and enables period and scope filtering", async () => {
          await readHistory.click();
          await expect(grant).toBeVisible();
          await grant.getByRole("button", { name: "Read my history", exact: true }).click();
          await expect(tokens).toHaveText(allTokens);

          await tab(app, "Period", "7 days").click();
          await expect(tokens).toBeVisible();
          await expect(tokens).not.toHaveText(allTokens);
          await tab(app, "Period", "All time").click();
          await expect(tokens).toHaveText(allTokens);

          // The Profile's own Codex home counts as Nodex activity. The Claude home is external.
          await tab(app, "Agents", "Nodex only").click();
          await expect(tokens).toHaveText(compactNumber(totals.codexTokens, intl));
          await tab(app, "Agents", "All agents").click();
          await expect(tokens).toHaveText(allTokens);
          await tab(app, "Period", "12 months").click();
          await expect(tokens).toHaveText(allTokens);
        });

        await test.step("copying Skyline writes the full-size PNG to the system clipboard", async () => {
          const skyline = app.getByRole("figure", { name: "Skyline", exact: true });
          await skyline.hover();
          await skyline.getByRole("button", { name: "Copy image", exact: true }).click();
          await expect(app.getByText("Image copied", { exact: true })).toBeVisible();
          const size = await application.evaluate(async ({ clipboard, nativeImage }) => {
            const png = (await clipboard.read()).find((item) => item.types.includes("image/png"));
            if (!png) return null;
            const blob = await png.getType("image/png");
            return nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer())).getSize();
          });
          expect(size).toEqual({ width: 2160, height: 2700 });
        });

        await test.step("the command palette offers Go to Insights", async () => {
          // A synthetic key that the view leaves unused never reaches the application menu.
          await railEntry.focus();
          await page.keyboard.press("ControlOrMeta+k");
          const palette = page.getByRole("dialog", { name: "Command palette", exact: true });
          const search = palette.getByRole("combobox", { name: "Command palette search" });
          await expect(search).toBeVisible();
          await search.fill("Insights");
          await expect(
            palette.getByRole("option", { name: "Go to Insights", exact: true }),
          ).toBeVisible();
          await search.press("Escape");
          await expect(palette).toBeHidden();
        });

        await test.step("withdrawing access returns Insights to onboarding", async () => {
          await app.getByRole("button", { name: "Stop reading history", exact: true }).click();
          const withdraw = page.getByRole("dialog", { name: "Stop reading history?", exact: true });
          await expect(withdraw).toBeVisible();
          await withdraw.getByRole("button", { name: "Stop and forget", exact: true }).click();
          await expect(onboarding).toBeVisible();
          await expect(readHistory).toBeEnabled();
          await expect(tokensLabel).toBeHidden();
        });

        await test.step("uninstalling offers Undo, which brings Insights back", async () => {
          await page
            .getByRole("navigation", { name: "App navigation" })
            .getByRole("button", { name: "Customize", exact: true })
            .click();
          const installed = page
            .getByRole("navigation", { name: "Customize" })
            .getByRole("button", { name: "Insights", exact: true });
          await installed.click();
          const header = page
            .locator("header")
            .filter({ has: page.getByRole("heading", { name: /^Insights/u, level: 1 }) });
          await header.getByRole("button", { name: "More actions", exact: true }).click();
          await page.getByRole("menuitem", { name: "Uninstall" }).click();
          await expect(railEntry).toBeHidden();
          await expect(header).toBeHidden();
          await page.getByRole("button", { name: "Undo", exact: true }).click();
          await expect(railEntry).toBeVisible();
          await expect(installed).toBeVisible();
        });
      },
    );
  } finally {
    await rm(claudeHome, { recursive: true, force: true });
  }
});
