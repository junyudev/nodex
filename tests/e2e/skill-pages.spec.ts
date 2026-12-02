import { expect, test } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { withElectronScenario } from "../../scripts/scenarios/harness/electron-e2e-harness";
import {
  RELEASE_PARAGRAPH,
  RELEASE_SKILL,
  RELEASE_SKILL_PATH,
  SKILLS_PAGES_PROJECT,
  SKILLS_PAGES_SCENARIO_ID,
} from "../../scripts/scenarios/scenarios/skills-pages";
import { invokeIpc } from "./support/editor-scenario";

test("opens and edits skills in their Project folders", async ({}, testInfo) => {
  await withElectronScenario(
    {
      label: SKILLS_PAGES_SCENARIO_ID,
      scenarioId: SKILLS_PAGES_SCENARIO_ID,
      isolateHostDirectories: true,
      onFailure: async ({ readRuntimeLogs }) => {
        await testInfo.attach("runtime", {
          body: await readRuntimeLogs(),
          contentType: "text/plain",
        });
      },
    },
    async ({ page, profile }) => {
      const navigation = page.getByRole("navigation", { name: "App navigation" });
      const customize = page.getByRole("navigation", { name: "Customize" });
      const openSkillsList = () =>
        customize.getByRole("button", { name: "Skills", exact: true }).click();
      // Folder discovery needs a Claude instance, but the test never starts a conversation.
      await invokeIpc(page, "settings:agent-profiles:update", {
        driver: "claudeAgent",
        instances: [
          {
            driver: "claudeAgent",
            settings: { configDirectory: profile.claudeConfigHome, customModels: [] },
            id: "claude_DwwtN-gWKTuDgY0CipiA2mDkEAwUiZeUsBeQSfYr0Ks",
            displayName: "Claude Code",
            binaryPath: path.join(profile.runRoot, "unavailable-claude"),
            enabled: true,
            environment: [],
          },
        ],
      });
      const projectRoot = path.join(profile.projectsDirectory, "release-engineering");
      const skillPath = path.join(projectRoot, RELEASE_SKILL_PATH);
      await page.getByRole("button", { name: `Open ${SKILLS_PAGES_PROJECT}`, exact: true }).click();
      await navigation.getByRole("button", { name: "Customize", exact: true }).click();
      const links = process.platform !== "win32";
      if (links)
        // CLAUDE.md links to AGENTS.md, so the list shows the one file both Agents read.
        await expect(
          page.getByRole("img", { name: /^Linked from .*release-engineering\/CLAUDE\.md$/u }),
        ).toBeVisible();
      await openSkillsList();
      await expect(page.getByText(/\.agents\/skills$/u).first()).toBeVisible();
      await expect(page.getByText(/\.claude\/skills$/u).first()).toBeVisible();
      await expect(
        page.getByRole("img", { name: "Codex reads this folder" }).first(),
      ).toBeVisible();
      await expect(
        page.getByRole("img", { name: "Claude reads this folder" }).first(),
      ).toBeVisible();

      await page.getByRole("button", { name: /status-template/u }).click();
      await expect(page.getByText(/This file is edited as source/u)).toBeVisible();
      await expect(page.getByLabel("Source of status-template")).toBeVisible();
      await openSkillsList();

      const sharedSkills = page.getByRole("region", { name: /\.agents\/skills$/u });
      if (links)
        // Claude's folder links to the shared skill, which it lists as a link to its real folder.
        await expect(
          page
            .getByRole("region", { name: /\.claude\/skills$/u })
            .getByRole("img", { name: /^Links to .*\.agents\/skills\/release-checklist$/u }),
        ).toBeVisible();
      await sharedSkills.getByRole("button", { name: /release-checklist/u }).click();
      const title = page.getByRole("textbox", { name: "Skill name" });
      await expect(title).toHaveValue("release-checklist");
      const updatedParagraph = "Review the signed changes since the last release tag.";
      const paragraph = page.getByText(RELEASE_PARAGRAPH, { exact: true });
      await paragraph.click();
      await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowLeft" : "Home");
      await page.keyboard.press(
        process.platform === "darwin" ? "Meta+Shift+ArrowRight" : "Shift+End",
      );
      await expect
        .poll(() => page.evaluate(() => window.getSelection()?.toString()))
        .toBe(RELEASE_PARAGRAPH);
      await page.keyboard.insertText(updatedParagraph);
      const updated = RELEASE_SKILL.replace(RELEASE_PARAGRAPH, updatedParagraph);
      await expect.poll(() => readFile(skillPath, "utf8")).toBe(updated);

      const externalParagraph = "Review the release notes against the signed tag.";
      await writeFile(skillPath, updated.replace(updatedParagraph, externalParagraph));
      await expect(page.getByText(externalParagraph, { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Source", exact: true }).click();
      await expect(page.getByRole("button", { name: "Source", exact: true })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await expect(page.getByLabel("Source of release-checklist")).toBeVisible();

      await openSkillsList();
      await page
        .getByRole("button", { name: /New skill in .*release-engineering.*\.agents\/skills$/u })
        .click();
      await expect(title).toBeFocused();
      await title.fill("audit-release");
      await title.press("Tab");
      await expect(title).toHaveValue("audit-release");
      await expect
        .poll(() =>
          readFile(path.join(projectRoot, ".agents/skills/audit-release/SKILL.md"), "utf8").catch(
            () => "",
          ),
        )
        .toMatch(/^name: "?audit-release"?$/mu);

      await navigation.getByRole("button", { name: "Home", exact: true }).click();
      await page
        .getByRole("button", { name: `Start new chat in ${SKILLS_PAGES_PROJECT}`, exact: true })
        .click();
      const scene = page.locator('[data-workbench-scene-owner^="session:"]:visible');
      await expect(scene).toBeVisible();
      const homeSearch = page
        .getByRole("navigation", { name: "Home", exact: true })
        .getByRole("button", { name: "Search", exact: true });
      const openSkillResult = async (name: string) => {
        // Home's sidebar has a Search button; Customize's sidebar searches its plugins instead.
        if (await homeSearch.isVisible()) await homeSearch.click();
        else await page.keyboard.press("ControlOrMeta+k");
        const palette = page.getByRole("dialog", { name: "Command palette" });
        await palette.getByRole("tab", { name: "All", exact: true }).click();
        await palette.getByRole("combobox").fill(name);
        await palette
          .getByRole("group", { name: "Skills", exact: true })
          .getByRole("option", { name: new RegExp(`^${name}`, "u") })
          .click();
        await expect(palette).toBeHidden();
      };
      const tabIdOf = (tab: typeof title) =>
        tab.evaluate((element) =>
          element.closest("[data-panel-tab-id]")?.getAttribute("data-panel-tab-id"),
        );
      // From a chat, a skill result shows the Skills list in Customize with the skill beside it;
      // the new skill's tab is already there, so it is shown again rather than duplicated.
      await openSkillResult("audit-release");
      await expect(page.locator('[data-workbench-scene-owner="customize"]:visible')).toBeVisible();
      await expect(scene).toBeHidden();
      await expect(customize.getByRole("button", { name: "Skills", exact: true })).toHaveAttribute(
        "aria-current",
        "page",
      );
      const tab = page.getByRole("tab", { name: "audit-release", exact: true });
      await expect(tab).toHaveCount(1);
      await expect(title).toHaveValue("audit-release");
      const tabId = await tabIdOf(tab);
      expect(tabId).toBeTruthy();
      // Another result opens as a preview, which the next one replaces.
      await openSkillResult("incident-summary");
      await expect(title).toHaveValue("incident-summary");
      const preview = page.getByRole("tab", { name: "incident-summary", exact: true });
      await expect(preview).toBeVisible();
      await openSkillResult("status-template");
      await expect(page.getByRole("tab", { name: "status-template", exact: true })).toBeVisible();
      await expect(preview).toHaveCount(0);
      await openSkillResult("audit-release");
      await expect(tab).toHaveCount(1);
      await expect(title).toHaveValue("audit-release");
      // Renaming keeps the skill in its tab, which editing has kept.
      await title.fill("audit-signed-release");
      await title.press("Tab");
      const renamed = page.getByRole("tab", { name: "audit-signed-release", exact: true });
      await expect(renamed).toBeVisible();
      expect(await tabIdOf(renamed)).toBe(tabId);
    },
  );
});
