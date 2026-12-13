import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  AGENT_RUNTIME_STARTUP_PROBE_ENV,
  AGENT_RUNTIME_STARTUP_EVIDENCE_FILE,
  parseAgentRuntimeStartupEvidence,
} from "../../src/shared/agent-runtime-startup-evidence";
import { ISOLATED_RUN_ID_ENV } from "../../src/main/core-client/isolated-run-ownership";
import {
  ElectronScenarioHarness,
  launchNodexElectronApplication,
  stopNodexElectronApplication,
  waitForNodexFirstWindow,
  withElectronScenario,
} from "../../scripts/scenarios/harness/electron-e2e-harness";
import { withIsolatedProfile } from "../../scripts/scenarios/profile/isolated-profile";

function readMacApplicationType(processId: number): string | null {
  if (process.platform !== "darwin") return null;
  const appInfo = execFileSync("/usr/bin/lsappinfo", [
    "info",
    "-all",
    "-pid",
    String(processId),
  ]).toString();
  const processBlock = appInfo
    .split(/\n\s*\n/u)
    .find((block) => new RegExp(`\\bpid\\s*=\\s*${processId}\\b`, "u").test(block));
  if (!processBlock) return null;
  return (
    processBlock.match(/\btype="([^"]+)"/u)?.[1] ??
    processBlock.match(/"ApplicationType"="([^"]+)"/u)?.[1] ??
    null
  );
}

async function expectCanonicalStartup(harness: ElectronScenarioHarness): Promise<void> {
  try {
    const page = await harness.launch({ phase: "first-window" });
    const rendererErrors: string[] = [];
    page.on("pageerror", (error) => rendererErrors.push(error.message));
    await page.locator(".nodex-startup-logo-base").waitFor({ state: "visible" });
    const firstIdentity = await harness.application.evaluate(({ BrowserWindow }) => {
      const windows = BrowserWindow.getAllWindows().filter((window) => !window.isDestroyed());
      const window = windows[0];
      if (!window) throw new Error("Canonical startup window is unavailable");
      return {
        browserWindowId: window.id,
        webContentsId: window.webContents.id,
        windowCount: windows.length,
      };
    });
    const firstFrame = await page.evaluate(() => {
      const logo = document.querySelector<SVGElement>(".nodex-startup-logo-base");
      if (!logo) throw new Error("Parser-time Nodex logo is unavailable");
      return {
        color: getComputedStyle(logo).color,
        phase: document.querySelector<HTMLElement>(".nodex-startup-shell")?.dataset.startupPhase,
      };
    });

    expect(firstIdentity.windowCount).toBe(1);
    expect(firstFrame.phase).toBeTruthy();
    expect(firstFrame.phase).not.toBe("failed");
    expect(firstFrame.color).not.toBe("rgba(0, 0, 0, 0)");
    await harness.waitForApplicationReady();
    await expect(page.locator(".nodex-startup-shell")).toHaveCount(0, { timeout: 30_000 });
    const readyIdentity = await harness.application.evaluate(({ BrowserWindow }) => {
      const windows = BrowserWindow.getAllWindows().filter((window) => !window.isDestroyed());
      const window = windows[0];
      if (!window) throw new Error("Ready application window is unavailable");
      return {
        browserWindowId: window.id,
        webContentsId: window.webContents.id,
        windowCount: windows.length,
      };
    });

    expect(readyIdentity).toEqual({
      browserWindowId: firstIdentity.browserWindowId,
      webContentsId: firstIdentity.webContentsId,
      windowCount: 1,
    });
    expect(rendererErrors).toEqual([]);
    const processId = harness.application.process().pid;
    if (processId !== undefined && process.platform === "darwin") {
      expect(readMacApplicationType(processId)).toBe("Foreground");
    }
  } finally {
    await harness.waitForApplicationReady().catch(() => undefined);
    await harness.close();
  }
}

test("keeps one canonical window from branded frame through Workbench", async () => {
  // The app's Dock presence is under test, so its window is a real foreground window.
  const harness = await ElectronScenarioHarness.create({
    label: "canonical-startup-window",
    windows: "foreground",
  });
  await expectCanonicalStartup(harness);
});

test("keeps the packaged window identity through startup", async () => {
  const executablePath = process.env.NODEX_E2E_PACKAGED_EXECUTABLE;
  test.skip(!executablePath, "NODEX_E2E_PACKAGED_EXECUTABLE is not configured");
  const harness = await ElectronScenarioHarness.create({
    executablePath,
    label: "packaged-canonical-startup-window",
    prepareAgentRuntime: false,
    windows: "foreground",
  });
  await expectCanonicalStartup(harness);
});

test("publishes execution readiness for its isolated host after scrubbing the run token", async () => {
  await withElectronScenario(
    {
      scenarioId: null,
      label: "execution-startup-evidence",
      prepareAgentRuntime: false,
      environment: {
        [AGENT_RUNTIME_STARTUP_PROBE_ENV]: "1",
        NODEX_LOG_CONSOLE: "true",
        NODEX_LOG_FILE: "true",
      },
      onFailure: async ({ readRuntimeLogs }) => {
        console.error(await readRuntimeLogs());
      },
    },
    async ({ harness }) => {
      const file = join(harness.profile.nodexHome, "run", AGENT_RUNTIME_STARTUP_EVIDENCE_FILE);
      await expect.poll(() => existsSync(file), { timeout: 30_000 }).toBe(true);
      const hostPid = harness.application.process().pid!;
      expect(
        parseAgentRuntimeStartupEvidence(JSON.parse(readFileSync(file, "utf8")), {
          runId: harness.profile.runId,
          hostPid,
        }),
      ).toMatchObject({ hostPid, runId: harness.profile.runId });
      expect(
        await harness.application.evaluate((_, key) => process.env[key], ISOLATED_RUN_ID_ENV),
      ).toBeUndefined();
    },
  );
});

test("retains queryable startup evidence without Core or verbose logs", async () => {
  // No authority lease: this case intentionally never starts a Core generation.
  await withIsolatedProfile({ label: "core-unavailable-startup-evidence" }, async (profile) => {
    // Only Core is missing: the Profile's Host lease helper ships beside it and still runs.
    const executable = (name: string) => (process.platform === "win32" ? `${name}.exe` : name);
    const built = process.env.NODEX_CORE_EXECUTABLE
      ? dirname(process.env.NODEX_CORE_EXECUTABLE)
      : resolve(__dirname, "../../target/debug");
    const binaries = join(tmpdir(), `nodex-missing-core-${randomUUID()}`);
    mkdirSync(binaries);
    copyFileSync(join(built, executable("nodex")), join(binaries, executable("nodex")));
    try {
      const application = await launchNodexElectronApplication({
        cwd: profile.runRoot,
        nodexHome: profile.nodexHome,
        projectsDirectory: profile.projectsDirectory,
        codexHome: profile.codexHome,
        claudeConfigHome: profile.claudeConfigHome,
        environment: {
          NODEX_CORE_EXECUTABLE: join(binaries, executable("nodex-core")),
          NODEX_LOG_CONSOLE: "false",
          NODEX_LOG_FILE: "false",
        },
      });
      try {
        const page = await waitForNodexFirstWindow(application);
        await expect(page.getByRole("button", { name: "Restart Nodex" })).toBeVisible();
        const evidence = await page.evaluate(() => window.api!.getStartupFailureEvidence!());
        expect(evidence?.recordPath).toBeTruthy();
        const directory = process.platform === "win32" ? "startup" : "fatal";
        expect(
          evidence!.recordPath!.startsWith(join(profile.nodexHome, "diagnostics", directory)),
        ).toBe(true);
        const record = JSON.parse(readFileSync(evidence!.recordPath!, "utf8"));
        expect(record.id).toBe(evidence!.incidentId);
        if (process.platform === "win32") {
          expect(record).toMatchObject({
            reason: "core-startup-failed",
            executable: "nodex-core.exe",
            spawnCode: "ENOENT",
          });
        } else {
          expect(record.causes).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                name: "CoreStartupError",
                executable: "nodex-core",
                spawnCode: "ENOENT",
              }),
            ]),
          );
        }
        expect(JSON.stringify(record)).not.toContain(profile.nodexHome);
      } finally {
        await stopNodexElectronApplication(application);
      }
    } finally {
      rmSync(binaries, { recursive: true, force: true });
    }
  });
});
