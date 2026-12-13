// Computer Use on Windows without a model account: a scripted Codex turn asks the Desktop Tools
// JavaScript session to type into Notepad. In Ask for approval, which needs Codex's Windows
// sandbox, the chat must ask "Allow Nodex to use Notepad?" and, once approved, the helper's real
// keyboard input must reach Notepad.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright";
import { createBoundedOperationId } from "../../src/shared/operation-identity";
import { createUuidV7 } from "../../src/shared/uuid-v7";
import {
  ScriptedModelServer,
  responses,
  standardCodexBackgroundExchanges,
} from "../scenarios/runtime/scripted-model-server";

const delay = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const API_KEY = "nodex-scripted-model-test-key";
const PROMPT = "Type the canary marker into Notepad";

export type Invoke = <T>(page: Page, channel: string, ...args: unknown[]) => Promise<T>;

/** The JavaScript a model would write: find Notepad's window, read it, then type into it. */
function computerUseCall(marker: string): string {
  const script = [
    'const { sky } = await import("@oai/sky");',
    "const windows = await sky.list_windows();",
    "const notepad = windows.find((window) => /\\\\notepad\\.exe$/i.test(String(window.app)));",
    'if (!notepad) throw new Error("Notepad has no window");',
    "await sky.get_window_state({ window: notepad, include_screenshot: false, include_text: true });",
    `await sky.type_text({ window: notepad, text: ${JSON.stringify(marker)} });`,
    'nodeRepl.write("TYPED");',
  ].join("\n");
  return [
    '// @exec: {"yield_time_ms": 170000}',
    "const repl = ALL_TOOLS.map((tool) => tool.name).find((name) => /node_repl.*js$/i.test(name));",
    'if (!repl) { text("NO_JAVASCRIPT_SESSION"); exit(); }',
    `text(JSON.stringify(await tools[repl]({ title: "Type into Notepad", timeout_ms: 160000, code: ${JSON.stringify(script)} })));`,
  ].join("\n");
}

/** Points Codex at a scripted model before Nodex starts, as an API-key connection would. */
export async function startComputerUseModel(marker: string) {
  let output: string | null = null;
  const server = await ScriptedModelServer.start({
    backgroundExchanges: standardCodexBackgroundExchanges(),
    exchanges: [
      {
        name: "type into Notepad",
        maximumCalls: 2,
        match: (request) => request.hasUserInputText(PROMPT),
        respond: (request, index) => {
          if (index === 0)
            return responses.stream([
              responses.created("computer-use"),
              responses.customToolCall(
                "computer-use-call",
                "exec",
                computerUseCall(marker),
                "functions",
              ),
              responses.completed("computer-use"),
            ]);
          output = JSON.stringify(request.toolCallOutput("computer-use-call"));
          return responses.stream([
            responses.created("computer-use-done"),
            responses.assistantMessage(
              "computer-use-answer",
              "Typed into Notepad.",
              "final_answer",
            ),
            responses.completed("computer-use-done", true),
          ]);
        },
      },
    ],
  });
  const codexHome = join(homedir(), ".codex");
  mkdirSync(codexHome, { recursive: true });
  writeFileSync(
    join(codexHome, "config.toml"),
    `model_provider = "openai"\nopenai_base_url = ${JSON.stringify(`${server.baseUrl}/v1`)}\nrequest_max_retries = 0\nstream_max_retries = 0\n[features]\nrespect_system_proxy = false\n`,
  );
  return {
    environment: { ...server.loopbackEnvironment(), OPENAI_API_KEY: API_KEY },
    output: () => output,
    close: () => Promise.race([server.close().catch(() => undefined), delay(10_000)]),
  };
}

// First run offers agent connections; Codex is already connected.
async function dismissOnboarding(page: Page): Promise<void> {
  const dialog = page.locator('[role="dialog"]');
  for (let attempt = 0; attempt < 5 && (await dialog.count()) > 0; attempt++) {
    const skip = dialog.getByRole("button", { name: "Skip", exact: true });
    if ((await skip.count()) > 0) await skip.first().dispatchEvent("click");
    else await page.keyboard.press("Escape");
    await delay(1_000);
  }
}

function notepadTitle(pid: number): string {
  return execFileSync(
    "powershell.exe",
    ["-NoProfile", "-Command", `(Get-Process -Id ${pid}).MainWindowTitle`],
    { encoding: "utf8", timeout: 30_000, windowsHide: true },
  ).trim();
}

export async function verifyComputerUse(input: {
  readonly page: Page;
  readonly invoke: Invoke;
  readonly model: Awaited<ReturnType<typeof startComputerUseModel>>;
  readonly artifacts: string;
}) {
  const { page, invoke, model, artifacts } = input;
  const notepad = spawn("notepad.exe", [], { detached: true, stdio: "ignore" });
  try {
    // Desktop Tools may still be activating after it was turned back on.
    const availableDeadline = Date.now() + 120_000;
    while (!(await invoke<{ available: boolean }>(page, "computer-use-settings-get")).available) {
      if (Date.now() >= availableDeadline) throw new Error("Computer Use is unavailable");
      await delay(1_000);
    }
    await invoke(page, "codex:account:login:start", { type: "apiKey", apiKey: API_KEY });
    const loginDeadline = Date.now() + 60_000;
    for (;;) {
      const [account, connection] = await Promise.all([
        invoke<{ account?: { type?: string } }>(page, "codex:account:read"),
        invoke<{ status?: string }>(page, "codex:connection:status"),
      ]);
      if (account.account?.type === "apiKey" && connection.status === "connected") break;
      if (Date.now() >= loginDeadline) throw new Error("Codex did not sign in with the API key");
      await delay(500);
    }

    const name = "Computer Use canary";
    await invoke(page, "projects:create", {
      operationId: createBoundedOperationId("canary.computer-use.project"),
      payload: {
        projectId: createUuidV7(),
        input: { name, sources: [mkdtempSync(join(tmpdir(), "nodex-computer-use-"))] },
      },
    });
    await page.reload();
    await page.waitForFunction(() => Boolean(window.api), undefined, { timeout: 120_000 });
    await dismissOnboarding(page);
    // The Project row reveals New chat on hover.
    const start = page.getByRole("button", { name: `Start new chat in ${name}`, exact: true });
    await start.waitFor({ state: "attached", timeout: 60_000 });
    await start.dispatchEvent("click");
    const composer = page.locator('[data-codex-composer="true"][aria-label="Do anything"]');
    await composer.waitFor({ state: "visible", timeout: 60_000 });
    // The new chat can still settle, and first-run onboarding can open over it.
    await delay(2_000);
    await dismissOnboarding(page);

    const permissions = page.getByRole("button", { name: /^Permissions/ }).first();
    const askForApproval = page
      .getByRole("menuitemradio", { name: /Ask for approval/ })
      .or(page.getByRole("option", { name: /Ask for approval/ }))
      .or(page.getByText("Ask for approval", { exact: true }))
      .first();
    for (let attempt = 0; attempt < 3 && !(await askForApproval.isVisible()); attempt++) {
      await permissions.click({ force: true });
      await delay(1_000);
    }
    await askForApproval.click({ force: true, timeout: 10_000 });
    await delay(1_000);
    const mode = await permissions.getAttribute("aria-label");
    if (mode !== "Permissions: Ask for approval")
      throw new Error(`The chat did not switch to Ask for approval: ${mode}`);
    // Ask for approval runs in Codex's Windows sandbox; runners allow its elevated setup.
    const setup = page.getByText(
      /Codex(’|')s Windows setup|Codex needs a one-time Windows setup|Setting up Codex for Windows/,
    );
    await delay(10_000);
    const setupDeadline = Date.now() + 600_000;
    while ((await setup.count()) > 0) {
      if (Date.now() >= setupDeadline)
        throw new Error("Codex's Windows sandbox setup did not finish");
      const action = page.getByRole("button", {
        name: /^(Set up|Set up without admin|Try again)$/,
      });
      if ((await action.count()) > 0) await action.last().click({ force: true });
      await delay(5_000);
    }

    const before = notepadTitle(notepad.pid!);
    await composer.fill(PROMPT);
    await page.getByRole("button", { name: "Send prompt" }).click();
    const request = page.getByText("Allow Nodex to use Notepad?", { exact: true });
    const approve = page.getByRole("button", { name: "Approve", exact: true });
    let asked = false;
    const deadline = Date.now() + 300_000;
    while (model.output() === null) {
      if (Date.now() >= deadline) throw new Error("The Computer Use turn did not finish");
      if ((await approve.count()) > 0) {
        if ((await request.count()) > 0 && !asked) {
          asked = true;
          await page.screenshot({ path: join(artifacts, "computer-use-approval.png") });
        }
        await approve.first().click({ force: true });
        await delay(2_000);
      }
      await delay(1_000);
    }
    const output = model.output()!;
    const after = notepadTitle(notepad.pid!);
    if (!asked) throw new Error("Computer Use controlled Notepad without asking");
    if (!output.includes("TYPED")) throw new Error(`Computer Use did not type: ${output}`);
    // Notepad marks its title once its text changes: the helper's keystrokes arrived.
    if (before.startsWith("*") || !after.startsWith("*"))
      throw new Error(`Notepad did not receive the text: "${before}" -> "${after}"`);
    return { asked, before, after };
  } catch (error) {
    await page.screenshot({ path: join(artifacts, "computer-use-failure.png") }).catch(() => {});
    throw error;
  } finally {
    try {
      process.kill(notepad.pid!, "SIGKILL");
    } catch {}
  }
}
