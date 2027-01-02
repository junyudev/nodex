import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";

import { withElectronScenario } from "../../scripts/scenarios/harness/electron-e2e-harness";
import { installScriptedAgentPeer } from "../../scripts/scenarios/runtime/scripted-agent-peer";
import { writeClaudeCodeChats } from "./support/claude-code-chats";
import { invokeIpc } from "./support/editor-scenario";

test("finds, reads and continues Claude Code chats once the person allows it", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "nodex-claude-chats-"));
  const claudeHome = path.join(root, "claude");
  const folder = path.join(root, "app");
  try {
    await mkdir(folder, { recursive: true });
    const chats = await writeClaudeCodeChats({
      claudeHome,
      folder,
      missingFolder: path.join(root, "invoices"),
      nowMs: Date.now(),
    });
    await withElectronScenario(
      {
        label: "chats-outside-nodex",
        scenarioId: null,
        isolateHostDirectories: true,
        environment: { CLAUDE_CONFIG_DIR: claudeHome },
      },
      async ({ page, profile }) => {
        const storeFiles = async () =>
          (await readdir(path.join(profile.nodexHome, "agent-runtime"))).filter((name) =>
            name.startsWith("external-history"),
          );
        const palette = page.getByRole("dialog", { name: "Command palette", exact: true });
        const search = palette.getByRole("combobox", { name: "Command palette search" });
        const find = async (query: string) => {
          await page.keyboard.press("ControlOrMeta+k");
          await expect(search).toBeVisible();
          await search.fill(query);
        };
        const offer = palette.getByRole("option", { name: /^Also search chats from Claude Code/ });
        const uploads = palette.getByRole("option", { name: /Large uploads fail/ });
        const reader = page.getByRole("dialog").filter({
          has: page.locator("[data-external-conversation]"),
        });

        await test.step("search offers the chats, and declining reads nothing", async () => {
          await find("presigned");
          await expect(uploads).toBeHidden();
          await offer.click();
          const consent = page.getByRole("dialog", { name: "Search your Claude Code chats?" });
          await expect(consent).toBeVisible();
          expect(await storeFiles()).toEqual([]);
          await consent.getByRole("button", { name: "Close", exact: true }).click();
          await expect(consent).toBeHidden();
          expect(await storeFiles()).toEqual([]);
        });

        await test.step("allowing it returns to the same query with its result", async () => {
          await find("presigned");
          await offer.click();
          await page.getByRole("button", { name: "Search my chats", exact: true }).click();
          await expect(search).toHaveValue("presigned");
          await expect(uploads).toContainText("Claude Code");
        });

        await test.step("a result can be read before Claude Code is set up in Nodex", async () => {
          await uploads.click();
          await expect(reader.locator("[data-external-conversation]")).toContainText(
            "The presigned URL expires before a slow upload starts its last part.",
          );
          await reader.getByRole("button", { name: "Agent settings", exact: true }).click();
          await expect(reader).toBeHidden();
          await expect(page.getByRole("heading", { name: "Agents", exact: true })).toBeVisible();
        });

        await test.step("it continues at the same message in a copy", async () => {
          const binaryPath = path.join(profile.runRoot, "claude-peer");
          installScriptedAgentPeer(binaryPath, "scripted-claude-agent.mjs");
          await invokeIpc(page, "settings:agent-profiles:update", {
            driver: "claudeAgent",
            instances: [
              {
                driver: "claudeAgent",
                settings: { configDirectory: claudeHome, customModels: [] },
                id: "terminal",
                displayName: "Claude Code",
                binaryPath,
                enabled: true,
                environment: [],
              },
            ],
          });
          await find("presigned");
          await uploads.click();
          await reader.getByRole("button", { name: "Continue in Nodex", exact: true }).click();
          await expect(reader).toBeHidden();
          await expect(
            page.getByText("The presigned URL expires before", { exact: false }),
          ).toBeVisible();

          await find("presigned");
          await expect(uploads).toHaveCount(1);
          await expect(uploads).not.toContainText("Claude Code");
        });

        await test.step("a chat Claude Code deleted stays readable", async () => {
          await rm(chats.removed.file);
          await search.fill("s3:GetObject");
          const removed = palette.getByRole("option", { name: /nightly backup/ });
          await expect(removed).toBeVisible();
          await removed.click();
          await expect(reader).toContainText("fixes it.");
          await expect(reader).toContainText("Claude Code no longer has the original");
          await expect(reader.getByRole("button", { name: "Continue in Nodex" })).toBeHidden();
          await page.keyboard.press("Escape");
        });

        await test.step("withdrawing deletes everything that was read", async () => {
          expect(await storeFiles()).not.toEqual([]);
          await page.keyboard.press("ControlOrMeta+,");
          await page.getByRole("switch", { name: "Search Claude Code chats" }).click();
          await page.getByRole("button", { name: "Stop and delete", exact: true }).click();
          await expect(
            page.getByRole("switch", { name: "Search Claude Code chats" }),
          ).not.toBeChecked();
          expect(await storeFiles()).toEqual([]);
        });
      },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
