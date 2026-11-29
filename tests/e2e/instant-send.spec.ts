import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  ElectronScenarioHarness,
  readBoundedElectronRuntimeLogs,
} from "../../scripts/scenarios/harness/electron-e2e-harness";
import { RendererIpcSeedAdapter } from "../../scripts/scenarios/adapters/renderer-ipc-seed-adapter";
import { materializeScenario } from "../../scripts/scenarios/seed/scenario-seed";
import { AGENT_CLI_SCENARIO_ID } from "../../scripts/scenarios/scenarios/agent-cli-workflow";
import type { ProjectSession } from "../../src/shared/types";
import { createBoundedOperationId } from "../../src/shared/operation-identity";
import { createUuidV7 } from "../../src/shared/uuid-v7";
import { invokeIpc, waitForRuntimeCompletedAgentTurn } from "./support/agent-smoke-harness";
import { chooseComposerModel } from "./support/composer-model-picker";

const composerSelector = '[data-codex-composer="true"][contenteditable="true"]';
const bubbleSelector = '[data-user-message-bubble="true"]';
const outgoingSelector = "[data-outgoing-follow-up-row]";
const queuedSelector = "[data-queued-follow-up-row]";
const startingLine = "Starting Claude Code…";
const immediateSendBudgetMs = 500;
const agentStartingThresholdMs = 1_500;

const promptFor = (message: string) => `Verify handoff ${message}`;
const replyFor = (message: string) => `Native handoff verified: ${message}`;

interface Observation {
  type: "launch" | "prompt" | "response.held";
  sessionId?: string;
  resumed?: boolean;
  persistent?: boolean;
  content?: string;
  prompt?: string;
}

// Measure on the renderer clock from the actual Enter key, including states that last one frame.
const observeSend = (page: Page, scene: string, message: string) =>
  page.evaluateHandle(
    (input) => {
      const timings = {
        composerClearedMs: null as number | null,
        bubbleVisibleMs: null as number | null,
        thinkingVisibleMs: null as number | null,
        startingVisibleMs: null as number | null,
        sendingVisibleMs: null as number | null,
        replyStartedMs: null as number | null,
        outgoingVisibleMs: null as number | null,
        queuedVisibleMs: null as number | null,
        duplicateFollowUpMs: null as number | null,
      };
      const root = document.querySelector(input.scene);
      if (!root) throw new Error("The chat scene is missing");
      const isVisible = (element: Element) =>
        element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
      const hasLine = (element: Element, line: string | RegExp) => {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const parent = node.parentElement;
          const text = node.textContent?.trim() ?? "";
          if (
            (typeof line === "string" ? text === line : line.test(text)) &&
            parent &&
            isVisible(parent) &&
            !parent.closest('[aria-hidden="true"]')
          )
            return true;
        }
        return false;
      };
      const findVisible = (scope: ParentNode, selector: string, text: string) =>
        Array.from(scope.querySelectorAll(selector)).find(
          (element) => isVisible(element) && hasLine(element, text),
        );
      let frame = 0;
      const onEnter = (event: KeyboardEvent) => {
        if (event.key !== "Enter" || !(event.target instanceof Element)) return;
        if (!event.target.closest(input.composerSelector)) return;
        document.removeEventListener("keydown", onEnter, true);
        const started = performance.now();
        const sample = () => {
          const elapsed = Math.round(performance.now() - started);
          const composer = root.querySelector(input.composerSelector);
          const bubble = findVisible(root, input.bubbleSelector, input.prompt);
          const turn = bubble?.closest("[data-turn-key]");
          const outgoing = findVisible(document, input.outgoingSelector, input.prompt);
          const queued = findVisible(document, input.queuedSelector, input.prompt);
          if (composer?.textContent?.trim() === "") timings.composerClearedMs ??= elapsed;
          if (bubble) timings.bubbleVisibleMs ??= elapsed;
          if (turn) {
            if (hasLine(turn, "Thinking")) timings.thinkingVisibleMs ??= elapsed;
            if (hasLine(turn, input.startingLine)) timings.startingVisibleMs ??= elapsed;
            if (hasLine(turn, /^Sending(?:…|\.\.\.)?$/u)) timings.sendingVisibleMs ??= elapsed;
            if ((turn as HTMLElement).innerText.split("\n").includes(input.reply))
              timings.replyStartedMs ??= elapsed;
          }
          if (outgoing) timings.outgoingVisibleMs ??= elapsed;
          if (queued) timings.queuedVisibleMs ??= elapsed;
          if (outgoing && queued) timings.duplicateFollowUpMs ??= elapsed;
          frame = requestAnimationFrame(sample);
        };
        frame = requestAnimationFrame(sample);
      };
      document.addEventListener("keydown", onEnter, true);
      return {
        read: () => timings,
        stop: () => {
          document.removeEventListener("keydown", onEnter, true);
          cancelAnimationFrame(frame);
          return timings;
        },
      };
    },
    {
      scene,
      prompt: promptFor(message),
      reply: replyFor(message),
      composerSelector,
      bubbleSelector,
      outgoingSelector,
      queuedSelector,
      startingLine,
    },
  );

test("sends Claude Code messages immediately, prewarms on typing and hands follow-ups to the queue", async () => {
  // oxlint-disable-next-line nodex/no-explicit-test-timeout -- Three isolated launches each have their own readiness deadline.
  test.setTimeout(240_000);
  const gitDirectory = execFileSync(
    "git",
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    {
      encoding: "utf8",
    },
  ).trim();
  const evidenceDirectory = path.resolve(
    path.dirname(gitDirectory),
    "notes.local/artifacts/instant-send",
  );
  mkdirSync(evidenceDirectory, { recursive: true });
  const startupDelayMs = Number(process.env.NODEX_E2E_CLAUDE_START_DELAY_MS ?? 3_000);
  expect(Number.isSafeInteger(startupDelayMs)).toBe(true);
  expect(startupDelayMs).toBeGreaterThan(agentStartingThresholdMs + immediateSendBudgetMs);
  const harness = await ElectronScenarioHarness.create({
    label: "instant-send",
    environment: {
      NODEX_TEST_AGENT_RUNTIME_PROJECT_ROOT: path.resolve("."),
      NODEX_LOG_FILE: "1",
      NODEX_LOG_FILE_LEVEL: "debug",
    },
  });
  const binaryPath = path.join(harness.profile.runRoot, "claude");
  const claudeHome = path.join(harness.profile.runRoot, "claude-config");
  const observationPath = path.join(claudeHome, "observations.jsonl");
  const releaseFile = path.join(harness.profile.runRoot, "release-held-reply");
  const fixtureUrl = pathToFileURL(
    path.resolve("scripts/scenarios/runtime/scripted-claude-agent.mjs"),
  ).href;
  const sessionId = createUuidV7();
  const scene = `[data-workbench-scene-owner="session:${sessionId}"]`;
  const chatRevealMs: { cold?: number } = {};
  const evidence: Record<string, unknown> = {
    startupDelayMs,
    immediateSendBudgetMs,
    chatRevealMs,
  };
  const observations = (): Observation[] =>
    existsSync(observationPath)
      ? readFileSync(observationPath, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as Observation)
      : [];
  const persistentLaunches = () =>
    observations().filter(({ type, persistent }) => type === "launch" && persistent);
  const deliveredPrompts = () =>
    observations()
      .filter(({ type }) => type === "prompt")
      .map(({ content }) => content?.split("\n\nUser message:\n").at(-1));
  let page: Page | undefined;

  try {
    writeFileSync(
      binaryPath,
      [
        `#!${process.execPath}`,
        `process.env.NODEX_TEST_NATIVE_HOLD_PROMPT = ${JSON.stringify(promptFor("held reply"))};`,
        `process.env.NODEX_TEST_NATIVE_RELEASE_FILE = ${JSON.stringify(releaseFile)};`,
        'if (!process.argv.includes("--version") && !process.argv.includes("--no-session-persistence")) {',
        `  setTimeout(() => import(${JSON.stringify(fixtureUrl)}), ${startupDelayMs});`,
        "} else {",
        `  import(${JSON.stringify(fixtureUrl)});`,
        "}",
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    page = await harness.launch();
    const manifest = await materializeScenario(
      AGENT_CLI_SCENARIO_ID,
      new RendererIpcSeedAdapter(page),
      harness.profile.projectsDirectory,
    );
    await invokeIpc(page, "settings:agent-profiles:update", {
      driver: "claudeAgent",
      instances: [
        {
          driver: "claudeAgent",
          settings: { configDirectory: claudeHome, customModels: [] },
          id: "claude-instant-send",
          displayName: "Claude Code",
          binaryPath,
          enabled: true,
          environment: [],
        },
      ],
    });
    expect(
      await invokeIpc(page, "project-sessions:create", {
        operationId: createBoundedOperationId("e2e.claude.instant-send.create"),
        payload: {
          sessionId,
          input: {
            projectId: manifest.projectId,
            noThreadFallbackTitle: "Claude instant send",
            initialPageIds: [],
          },
        },
      }),
    ).toMatchObject({ ok: true });

    const chat = () => harness.page.locator(scene);
    const composer = () => chat().locator(`${composerSelector}:visible`);
    const bubble = (message: string) =>
      chat()
        .locator(bubbleSelector)
        .filter({ hasText: promptFor(message) });
    const reply = (message: string) => chat().getByText(replyFor(message), { exact: true });
    const screenshot = (name: string) =>
      harness.page.screenshot({ path: path.join(evidenceDirectory, name) });
    const stop = () => chat().getByRole("button", { name: "Stop", exact: true });
    const openChat = async (threadId = sessionId) => {
      if (!(await chat().isVisible())) {
        const project = harness.page.locator(
          `[data-app-action-sidebar-project-id="${manifest.projectId}"]`,
        );
        const row = harness.page.locator(`[data-app-action-sidebar-thread-id="${threadId}"]`);
        await expect(async () => {
          await project.hover();
          const expand = project.getByRole("button", { name: "Expand project", exact: true });
          if (await expand.count()) await expand.click({ timeout: 1_000 });
          // oxlint-disable-next-line nodex/no-explicit-test-timeout -- Retry sidebar expansion if the hover control remounts.
          await expect(row).toBeVisible({ timeout: 1_000 });
        }).toPass();
        await row.click();
      }
      await expect(composer()).toBeVisible();
    };

    await openChat();
    await chooseComposerModel(page, "Claude Opus 5", "Claude Opus 5");
    await page.keyboard.press("Escape");
    await composer().fill(promptFor("initial reply"));
    await chat().getByRole("button", { name: "Send prompt", exact: true }).click();
    await expect(reply("initial reply")).toBeVisible();
    const session = (await invokeIpc(page, "project-sessions:get", sessionId)) as ProjectSession;
    if (!session.executionRef) throw new Error("The Claude chat has no Runtime binding");
    const target = { sessionId, threadId: session.executionRef.threadId };
    await waitForRuntimeCompletedAgentTurn(page, target);
    const nativeSession = persistentLaunches().at(-1)?.sessionId;
    expect(nativeSession).toBeTruthy();

    await test.step("cold send displays a thinking turn before Claude starts", async () => {
      const launchCount = persistentLaunches().length;
      page = await harness.restart();
      await openChat(target.threadId);
      // Send into a chat the person can already read; opening it is not part of sending.
      const revealStartedAt = Date.now();
      await expect(reply("initial reply")).toBeVisible();
      chatRevealMs.cold = Date.now() - revealStartedAt;
      expect(persistentLaunches()).toHaveLength(launchCount);
      const monitor = await observeSend(page, scene, "cold send");
      try {
        await composer().fill(promptFor("cold send"));
        await composer().press("Enter");
        await expect(composer()).toHaveText("");
        await expect(chat().locator(bubbleSelector).last()).toHaveText(promptFor("cold send"));
        await expect(bubble("cold send")).toBeVisible();
        await expect(chat().getByText("Thinking", { exact: true })).toBeVisible();
        expect(deliveredPrompts()).toEqual([promptFor("initial reply")]);
        await screenshot("01-cold-enter-thinking.png");
        await expect(chat().getByText(startingLine, { exact: true })).toBeVisible();
        expect(deliveredPrompts()).toEqual([promptFor("initial reply")]);
        await screenshot("02-cold-starting-claude.png");
        await expect(reply("cold send")).toBeVisible();
        await expect(chat().getByText(startingLine, { exact: true })).toHaveCount(0);
        expect(persistentLaunches().slice(launchCount)).toEqual([
          expect.objectContaining({ sessionId: nativeSession, resumed: true }),
        ]);
        const times = await monitor.evaluate((observer) => observer.read());
        expect(times.composerClearedMs ?? Infinity).toBeLessThanOrEqual(immediateSendBudgetMs);
        expect(times.bubbleVisibleMs ?? Infinity).toBeLessThanOrEqual(immediateSendBudgetMs);
        expect(times.thinkingVisibleMs ?? Infinity).toBeLessThanOrEqual(immediateSendBudgetMs);
        expect(times.sendingVisibleMs).toBeNull();
        expect(times.startingVisibleMs).not.toBeNull();
        expect(times.replyStartedMs).not.toBeNull();
      } finally {
        evidence.cold = await monitor.evaluate((observer) => observer.stop());
        await monitor.dispose();
      }
      await waitForRuntimeCompletedAgentTurn(page, target);
    });

    await test.step("typing starts Claude before Enter and the reply skips the starting line", async () => {
      const launchCount = persistentLaunches().length;
      page = await harness.restart();
      await openChat(target.threadId);
      await expect(reply("cold send")).toBeVisible();
      expect(persistentLaunches()).toHaveLength(launchCount);
      const monitor = await observeSend(page, scene, "warm send");
      try {
        const typingStarted = performance.now();
        await composer().pressSequentially(promptFor("warm send"));
        await expect
          .poll(() => persistentLaunches().slice(launchCount))
          .toEqual([expect.objectContaining({ sessionId: nativeSession, resumed: true })]);
        evidence.typingToObservedPrewarmLaunchMs = Math.round(performance.now() - typingStarted);
        expect(deliveredPrompts()).toEqual([promptFor("initial reply"), promptFor("cold send")]);
        await expect(composer()).toHaveText(promptFor("warm send"));

        await composer().press("Enter");
        await expect(reply("warm send")).toBeVisible();
        await screenshot("03-prewarmed-send.png");
        const times = await monitor.evaluate((observer) => observer.read());
        expect(times.startingVisibleMs).toBeNull();
        expect(times.replyStartedMs ?? Infinity).toBeLessThan(agentStartingThresholdMs);
        const cold = evidence.cold as { replyStartedMs: number };
        expect(times.replyStartedMs ?? Infinity).toBeLessThan(cold.replyStartedMs);
        expect(persistentLaunches()).toHaveLength(launchCount + 1);
      } finally {
        evidence.warm = await monitor.evaluate((observer) => observer.stop());
        await monitor.dispose();
      }
      await waitForRuntimeCompletedAgentTurn(page, target);
    });

    await test.step("follow-ups leave the composer, hand off to the queue and run in order", async () => {
      await composer().fill(promptFor("held reply"));
      await composer().press("Enter");
      await expect(stop()).toBeEnabled();
      await expect
        .poll(() => observations().find(({ type }) => type === "response.held")?.prompt)
        .toBe(promptFor("held reply"));

      for (const message of ["first queued reply", "second queued reply"]) {
        const monitor = await observeSend(harness.page, scene, message);
        const outgoing = harness.page
          .locator(outgoingSelector)
          .filter({ hasText: promptFor(message) });
        const queued = harness.page.locator(queuedSelector).filter({ hasText: promptFor(message) });
        try {
          await composer().fill(promptFor(message));
          await composer().press("ControlOrMeta+Enter");
          await expect(composer()).toHaveText("");
          if (message === "first queued reply") {
            await expect(outgoing).toBeVisible();
            await screenshot("04-outgoing-follow-up.png");
          }
          await expect(queued).toBeVisible();
          await expect(outgoing).toHaveCount(0);
          await expect(queued).toHaveCount(1);
          const times = await monitor.evaluate((observer) => observer.read());
          expect(times.composerClearedMs ?? Infinity).toBeLessThanOrEqual(immediateSendBudgetMs);
          expect(times.outgoingVisibleMs ?? Infinity).toBeLessThanOrEqual(immediateSendBudgetMs);
          expect(times.queuedVisibleMs ?? -1).toBeGreaterThanOrEqual(
            times.outgoingVisibleMs ?? Infinity,
          );
          expect(times.duplicateFollowUpMs).toBeNull();
        } finally {
          evidence[message] = await monitor.evaluate((observer) => observer.stop());
          await monitor.dispose();
        }
      }
      expect(deliveredPrompts().at(-1)).toBe(promptFor("held reply"));
      writeFileSync(releaseFile, "");
      for (const message of ["held reply", "first queued reply", "second queued reply"]) {
        await expect(reply(message)).toBeVisible();
        await expect(bubble(message)).toHaveCount(1);
      }
      expect(deliveredPrompts().slice(-3)).toEqual(
        ["held reply", "first queued reply", "second queued reply"].map(promptFor),
      );
      await expect(harness.page.locator(`${outgoingSelector}, ${queuedSelector}`)).toHaveCount(0);
    });
  } catch (error) {
    if (page && !page.isClosed()) {
      await page.screenshot({ path: path.join(evidenceDirectory, "failure.png") }).catch(() => {});
    }
    const runtimeLogs = await readBoundedElectronRuntimeLogs(harness.profile);
    writeFileSync(path.join(evidenceDirectory, "runtime-failure.log"), runtimeLogs);
    throw error;
  } finally {
    writeFileSync(
      path.join(evidenceDirectory, "e2e-timings.json"),
      `${JSON.stringify(evidence, null, 2)}\n`,
    );
    if (existsSync(observationPath)) {
      writeFileSync(
        path.join(evidenceDirectory, "claude-observations.jsonl"),
        readFileSync(observationPath),
      );
    }
    await harness.close();
  }
});
