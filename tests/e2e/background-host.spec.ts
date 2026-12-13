import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { execFile } from "node:child_process";
import { copyFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { ElectronScenarioHarness } from "../../scripts/scenarios/harness/electron-e2e-harness";
import { materializeDevelopmentSeed } from "../../scripts/scenarios/harness/development-seed";
import { crossProviderRuntimeRoot } from "../../scripts/scenarios/runtime/cross-provider-delegation";
import { CROSS_PROVIDER_SCENARIO_ID } from "../../scripts/scenarios/scenarios/agent-cross-provider-delegation";
import { waitForDraftScene } from "./support/new-chat-draft";
import { openWorkbenchSettings } from "./support/workbench-settings";

const exec = promisify(execFile);

const invoke = (page: Page, channel: string, ...args: unknown[]) =>
  page.evaluate(
    async ({ channel, args }) => {
      const bridge = window.api as unknown as {
        invoke: (channel: string, ...args: unknown[]) => Promise<unknown>;
      };
      return await bridge.invoke(channel, ...args);
    },
    { channel, args },
  );

const cli = path.join(
  process.env.NODEX_CORE_EXECUTABLE
    ? path.dirname(process.env.NODEX_CORE_EXECUTABLE)
    : path.resolve("target/debug"),
  "nodex",
);

/**
 * What `nodex serve status` says about a Profile's Host, and the launchd job that runs it. Closing
 * turns the setting off first and unloads any job, so no Host outlives the test's Profile.
 */
const profileHost = (harness: ElectronScenarioHarness, testInfo: TestInfo) => {
  const home = harness.profile.nodexHome;
  const job = path.join(home, "run", "background-host.plist");
  let label: string | undefined;
  const retire = async () => {
    if (existsSync(job))
      label ??= /<key>Label<\/key><string>([^<]+)<\/string>/u.exec(readFileSync(job, "utf8"))?.[1];
    if (label)
      await exec("/bin/launchctl", ["bootout", `gui/${process.getuid!()}/${label}`]).catch(
        () => undefined,
      );
  };
  return {
    job,
    /** Remembers the job a quit started, so cleanup can unload it after its Profile is gone. */
    observeJob: () => {
      expect(existsSync(job)).toBe(true);
      label = /<key>Label<\/key><string>([^<]+)<\/string>/u.exec(readFileSync(job, "utf8"))?.[1];
    },
    status: async () =>
      JSON.parse(
        (await exec(cli, ["--json", "serve", "status", "--home", home], { timeout: 30_000 }))
          .stdout,
      ).result as { mode: string; state: string; running: boolean; pid: number | null },
    close: async () => {
      const log = path.join(home, "logs", "background-host.log");
      if (existsSync(log)) copyFileSync(log, testInfo.outputPath("background-host.log"));
      try {
        const page = (() => {
          try {
            return harness.page;
          } catch {
            return null;
          }
        })();
        if (page)
          await invoke(page, "settings:agent-runtime:update", {
            keepWorkingAfterQuit: false,
          }).catch(() => undefined);
        await retire();
      } finally {
        await harness.close();
        await retire();
      }
    },
  };
};

// Quitting with the setting on hands the Profile to a launchd job; opening Nodex takes it back.
test("keeps a Profile's Agents working after quit and takes them back on open", async ({}, testInfo) => {
  test.skip(process.platform !== "darwin", "The background Host is supervised by launchd");
  const harness = await ElectronScenarioHarness.create({
    label: "background-host",
    prepareAgentRuntime: false,
    environment: { NODEX_LOG_FILE: "1", NODEX_LOG_FILE_LEVEL: "info" },
  });
  const { job, observeJob, status, close } = profileHost(harness, testInfo);
  try {
    const page = await harness.launch();
    await openWorkbenchSettings(page);
    const setting = page.getByRole("switch", { name: "Keep Agents working after Nodex quits" });
    await setting.scrollIntoViewIfNeeded();
    await setting.click();
    await expect(setting).toHaveAttribute("aria-checked", "true");
    await page
      .locator("section#app")
      .screenshot({ path: testInfo.outputPath("general-settings-app.png") });
    await harness.stopElectron();

    // The background Host owns the Profile, Core included, with Nodex closed.
    // oxlint-disable-next-line nodex/no-explicit-test-timeout -- launchd starts a cold Host, Core and kernel.
    await expect
      .poll(status, { timeout: 60_000 })
      .toMatchObject({ mode: "personal", state: "ready", running: true });
    const background = (await status()).pid!;
    observeJob();

    await harness.launch();
    await harness.waitForApplicationReady();
    // Nodex stopped the background Host before its own Core started, and unloaded its job.
    expect(() => process.kill(background, 0)).toThrow();
    await expect.poll(() => existsSync(job)).toBe(false);
    expect(await status()).not.toMatchObject({ mode: "personal" });
    const logs = path.join(harness.profile.nodexHome, "logs");
    const desktopLogs = readdirSync(logs)
      .filter((entry) => entry.startsWith("backend-"))
      .map((entry) => readFileSync(path.join(logs, entry), "utf8"))
      .join("\n");
    expect(desktopLogs).toContain("Taking over from Agents working in the background");
    expect(desktopLogs).toContain("Agents working in the background handed the Profile back");
  } finally {
    await close();
  }
});

// Delegated work cut by quitting continues in the background Host while Nodex is closed.
test("continues delegated work while Nodex is closed", async ({}, testInfo) => {
  test.skip(process.platform !== "darwin", "The background Host is supervised by launchd");
  const harness = await ElectronScenarioHarness.create({
    label: "background-host-delegation",
    prepareAgentRuntime: false,
    environment: {
      NODEX_TEST_AGENT_RUNTIME_PROJECT_ROOT: "./scripted-agent-runtime",
      NODEX_LOG_FILE: "1",
      NODEX_LOG_FILE_LEVEL: "info",
    },
  });
  const { observeJob, status, close } = profileHost(harness, testInfo);
  const root = crossProviderRuntimeRoot(harness.profile.nodexHome);
  const nativePeerLog = path.join(root, "native.jsonl");
  const nativeEvents = (): { event: string; method?: string }[] =>
    existsSync(nativePeerLog)
      ? readFileSync(nativePeerLog, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line))
      : [];
  try {
    const manifest = await materializeDevelopmentSeed({
      scenarioId: CROSS_PROVIDER_SCENARIO_ID,
      nodexHome: harness.profile.nodexHome,
      runtimeClock: "manual",
    });
    const parentSession = manifest.entityIdsByKey!.parentSession!;
    const page = await harness.launch();
    await invoke(page, "settings:agent-runtime:update", { keepWorkingAfterQuit: true });
    const project = page.locator(`[data-app-action-sidebar-project-id="${manifest.projectId}"]`);
    await project.hover();
    const expand = project.getByRole("button", { name: "Expand project", exact: true });
    if (await expand.count()) await expand.click();
    await page.locator(`[data-app-action-sidebar-thread-id="${parentSession}"]`).click();
    const scene = await waitForDraftScene(page, parentSession);
    const composer = scene.locator('[data-codex-composer="true"]:visible');
    await composer.click();
    await composer.fill(
      "Build passkey sign-in for Lumen and delegate the routes, migration, docs, and tests.",
    );
    await composer.press("Enter");
    // Every subagent is running, held at its native Run, when Nodex quits.
    // oxlint-disable-next-line nodex/no-explicit-test-timeout -- Four scripted Agents start across three providers.
    await expect
      .poll(() => nativeEvents().filter((entry) => entry.event === "child.ready").length, {
        timeout: 60_000,
      })
      .toBe(4);
    const beforeQuit = nativeEvents().length;
    await harness.stopElectron();
    for (const key of ["webauthn", "credentials", "credentials-down", "docs", "tests"])
      writeFileSync(path.join(root, "gates", key), "release");

    // oxlint-disable-next-line nodex/no-explicit-test-timeout -- launchd starts a cold Host, Core and kernel.
    await expect
      .poll(status, { timeout: 60_000 })
      .toMatchObject({ mode: "personal", state: "ready", running: true });
    observeJob();
    // With no Nodex window, the background Host continues each cut subagent reply in its Agent.
    const continued = () =>
      nativeEvents()
        .slice(beforeQuit)
        .filter((entry) => entry.method === "turn/start").length;
    // oxlint-disable-next-line nodex/no-explicit-test-timeout -- The Host starts its Agent Runtime before continuing.
    await expect.poll(continued, { timeout: 90_000 }).toBeGreaterThanOrEqual(3);
    const background = (await status()).pid!;
    expect(() => process.kill(background, 0)).not.toThrow();
    writeFileSync(
      testInfo.outputPath("while-closed.json"),
      JSON.stringify({ backgroundHost: background, events: nativeEvents().slice(beforeQuit) }),
    );

    await harness.launch();
    await harness.waitForApplicationReady();
    expect(() => process.kill(background, 0)).toThrow();
  } finally {
    if (existsSync(nativePeerLog)) copyFileSync(nativePeerLog, testInfo.outputPath("native.jsonl"));
    await close();
  }
});
