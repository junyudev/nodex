import { expect, test } from "@playwright/test";
import { AGENT_RUNTIME_CODEX_THREAD_SOURCE } from "@nodex/agent-runtime/contracts";
import { randomUUID } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { materializeDevelopmentSeed } from "../../scripts/scenarios/harness/development-seed";
import { ElectronScenarioHarness } from "../../scripts/scenarios/harness/electron-e2e-harness";
import {
  responses,
  standardCodexBackgroundExchanges,
  type ScriptedModelRequest,
  withScriptedModelServer,
} from "../../scripts/scenarios/runtime/scripted-model-server";
import {
  MODS_EXAMPLES_PROJECT,
  MODS_EXAMPLES_SCENARIO_ID,
} from "../../scripts/scenarios/scenarios/mods-examples";
import { setAgentExecutionProfile, waitForFinalMarker } from "./support/agent-smoke-harness";

const reply = (name: string, text: string) =>
  responses.stream([
    responses.created(`response_${name}`),
    responses.assistantMessage(`message_${name}`, text, "final_answer"),
    responses.completed(`response_${name}`, true),
  ]);

const isChat = (request: ScriptedModelRequest) =>
  request.isGenerationRequest() && request.isThreadSource(AGENT_RUNTIME_CODEX_THREAD_SOURCE);

/** The files under a folder whose bytes contain the text. */
const filesWith = async (folder: string, text: string) => {
  const needle = Buffer.from(text);
  const found: string[] = [];
  for (const entry of await readdir(folder, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    const bytes = await readFile(file).catch(() => null);
    if (bytes?.includes(needle)) found.push(path.relative(folder, file));
  }
  return found;
};

test("Mods keep a secret out, rewrite a message and hold one back", async ({}, testInfo) => {
  // oxlint-disable-next-line nodex/no-explicit-test-timeout -- One scenario seeds a Profile, runs two Turns and searches every file they left.
  test.setTimeout(180_000);
  const secret = `sk-live-${randomUUID()}`;
  const english = "Fix the login. The key is [API key hidden].";
  const privateKey = "-----BEGIN PRIVATE KEY-----";
  const requests: string[] = [];
  const seen = (match: (request: ScriptedModelRequest) => boolean) => {
    return (request: ScriptedModelRequest) => {
      requests.push(JSON.stringify(request.body));
      return match(request);
    };
  };

  await withScriptedModelServer(
    {
      exchanges: [
        {
          name: "the small model translates the checked words",
          match: seen(
            (request) =>
              !isChat(request) && request.hasUserInputText("Translate this message") === true,
          ),
          respond: reply("translation", JSON.stringify({ text: english })),
        },
        {
          name: "the Agent reads the translation",
          match: seen((request) => isChat(request) && request.hasUserInputText("Fix the login")),
          respond: (request) =>
            request.hasUserInputText(privateKey)
              ? reply("allowed", "Read the private key")
              : reply("login", "Login fixed"),
          expectedCalls: 2,
        },
        ...standardCodexBackgroundExchanges(),
      ],
    },
    async (modelServer) => {
      const harness = await ElectronScenarioHarness.create({
        label: "mods-in-messages",
        cwd: process.cwd(),
        prepareAgentRuntime: false,
        retention: process.env.NODEX_KEEP_SCENARIO_PROFILES === "1" ? "keep" : "dispose",
        environment: {
          ...modelServer.loopbackEnvironment(),
          NODEX_LOG_CONSOLE: "0",
          NODEX_LOG_FILE: "1",
          OPENAI_API_KEY: "nodex-scripted-model-test-key",
        },
      });
      await writeFile(
        path.join(harness.profile.codexHome, "config.toml"),
        `model_provider = "openai"
openai_base_url = ${JSON.stringify(`${modelServer.baseUrl}/v1`)}
request_max_retries = 0
stream_max_retries = 0

[features]
respect_system_proxy = false
`,
        { encoding: "utf8", mode: 0o600 },
      );
      await materializeDevelopmentSeed({
        scenarioId: MODS_EXAMPLES_SCENARIO_ID,
        nodexHome: harness.profile.nodexHome,
      });
      try {
        const page = await harness.launch();
        const newChat = page.getByRole("button", {
          name: `Start new chat in ${MODS_EXAMPLES_PROJECT}`,
          exact: true,
        });
        await newChat.hover();
        await newChat.click();
        await setAgentExecutionProfile(page, { preferredModelId: "gpt-5.5" });
        const composer = page.locator("[data-codex-composer='true']").first();
        const bubbles = page.locator("[data-user-message-bubble='true']");

        await test.step("the Agent reads English without the key, the person their own words", async () => {
          await expect(
            page.getByRole("button", { name: "Mods in your messages: In English, Keep Out" }),
          ).toBeVisible();
          await composer.fill(`帮我修好登录，key 是 ${secret}`);
          await composer.evaluate(
            (element, log) => {
              const clipboardData = new DataTransfer();
              clipboardData.setData("text/plain", log);
              element.dispatchEvent(
                new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
              );
            },
            `${"Signed in as staging.\n".repeat(400)}Authorization: ${secret}`,
          );
          await expect(
            page.getByRole("button", { name: /^Open pasted text: Signed in/ }),
          ).toBeVisible();
          await composer.press("Enter");
          await waitForFinalMarker(page, "Login fixed");
          await expect(bubbles).toHaveText(["帮我修好登录，key 是 [API key hidden]"]);

          await page
            .getByRole("button", {
              name: "API key ×2 hidden by Keep Out · Rewritten by In English",
            })
            .click();
          const words = page.getByRole("dialog", { name: "What the Agent reads" });
          await expect(words.getByText("Fix the login. The key is")).toBeVisible();
          await page.screenshot({ path: testInfo.outputPath("agent-words.png") });
          await page.keyboard.press("Escape");
        });

        await test.step("a held message waits with the person until they leave the Mod out", async () => {
          await composer.fill(privateKey);
          await composer.press("Enter");
          await expect(
            page.getByText("Not sent · Keep Out: There is a private key file in it."),
          ).toBeVisible();
          await page.screenshot({ path: testInfo.outputPath("held.png") });
          await page.getByRole("button", { name: "Send without Keep Out" }).click();
          await waitForFinalMarker(page, "Read the private key");
          await expect(bubbles).toHaveText(["帮我修好登录，key 是 [API key hidden]", privateKey]);
        });

        await test.step("a Mod that watches chats has noticed both replies", async () => {
          const doneToday = page.locator('[data-app-action-sidebar-section-heading="Done Today"]');
          await expect(doneToday.getByRole("button")).not.toHaveCount(0);
          await page.screenshot({ path: testInfo.outputPath("done-today.png") });
        });

        await test.step("the key left no trace with a model or in any file", async () => {
          expect(requests.filter((body) => body.includes(secret))).toEqual([]);
          await harness.stopCoreForOfflineFixture();
          expect(await filesWith(harness.profile.runRoot, secret)).toEqual([]);
          const pasted = "Authorization: [API key hidden]";
          expect(await filesWith(harness.profile.runRoot, pasted)).toHaveLength(1);
        });
      } finally {
        await harness.close();
      }
    },
  );
});
