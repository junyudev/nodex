import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ElectronScenarioHarness } from "../../scripts/scenarios/harness/electron-e2e-harness";
import { prepareScenarioCodexAppServerRuntimeSync } from "../../scripts/scenarios/runtime/agent-runtime-fixture";
import type { AgentRuntimeConnectionState } from "../../src/shared/agent-runtime-api";
import type { IpcApi } from "../../src/shared/ipc-api";
import {
  readCodexAppServerReleaseLock,
  resolveCodexAppServerReleaseLockPath,
} from "../../scripts/agent-runtime-release-lock";
import { openNewChatDraft } from "./support/new-chat-draft";
import { readProcessTable } from "./support/process-table";

const repositoryRoot = process.cwd();
const NOTICE = "Agent execution isn't responding";
const OPENS_LATER = "Your computer is busy. This chat opens when Nodex catches up.";
const UPDATES_LATER = "Your computer is busy. They appear when Nodex catches up.";
const PROMPT = "Keep this conversation readable while the computer is busy";
const REPLY = "The task completed successfully.";

const invoke = <Channel extends keyof IpcApi>(
  page: Page,
  channel: Channel,
  ...args: IpcApi[Channel]["args"]
): Promise<IpcApi[Channel]["result"]> =>
  page.evaluate(
    async ({ channel, args }) => {
      const bridge = window.api as unknown as {
        invoke: (channel: string, ...args: unknown[]) => Promise<unknown>;
      };
      return await bridge.invoke(channel, ...args);
    },
    { channel, args: args as unknown as unknown[] },
  ) as Promise<IpcApi[Channel]["result"]>;

const connection = (page: Page): Promise<AgentRuntimeConnectionState> =>
  invoke(page, "agent-runtime:connection:read");
const messageOf = (page: Page) =>
  page.locator('[data-user-message-bubble="true"]', { hasText: PROMPT });
const noticeOf = (page: Page) => page.getByRole("status").filter({ hasText: NOTICE });
const replyOf = (page: Page) => page.getByText(REPLY, { exact: true }).first();

/** What the window has stored of its chats, to show at once when they are opened again. */
const CHAT_COPIES = "nodex-conversation-cache";
const storedChats = (page: Page) =>
  page.evaluate(async (copiesOf) => {
    const answer = <T>(request: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        request.addEventListener("success", () => resolve(request.result));
        request.addEventListener("error", () => reject(request.error));
      });
    const names = (await indexedDB.databases())
      .map(({ name }) => name!)
      .filter((name) => name.includes(copiesOf));
    const stored = await Promise.all(
      names.map(async (name) => {
        const database = await answer(indexedDB.open(name));
        const copies = await answer(
          database.transaction("snapshots").objectStore("snapshots").getAll(),
        );
        database.close();
        return copies;
      }),
    );
    return JSON.stringify(stored);
  }, CHAT_COPIES);
const forgetStoredChats = (page: Page) =>
  page.evaluate(async (copiesOf) => {
    for (const { name } of await indexedDB.databases())
      if (name?.includes(copiesOf))
        await new Promise((resolve) =>
          indexedDB.deleteDatabase(name).addEventListener("success", resolve),
        );
  }, CHAT_COPIES);

/** The exact execution child of this harness's own Electron process, never a name match. */
const executionPid = (electronPid: number): number => {
  const children = readProcessTable("pid=,ppid=,command=")
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/u.exec(line))
    .filter((match) => match !== null)
    .filter((match) => Number(match[2]) === electronPid && match[3]!.includes("--home"))
    .filter((match) => match[3]!.includes("--max-semi-space-size="));
  expect(children).toHaveLength(1);
  return Number(children[0]![1]);
};

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Launches a fresh Profile with one finished chat, using only owned fixture processes. */
const withFinishedChat = async (
  options: {
    readonly label: string;
    readonly environment?: (fixture: string) => Readonly<Record<string, string>>;
  },
  body: (input: {
    readonly fixture: string;
    readonly harness: ElectronScenarioHarness;
    readonly page: Page;
    readonly sessionId: string;
  }) => Promise<void>,
) => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "nodex-runtime-starvation-"));
  // The pinned Codex satisfies every model's minimum version, so the fixture never drifts behind
  // the model catalog and leaves Codex without a model.
  const version = readCodexAppServerReleaseLock(
    resolveCodexAppServerReleaseLockPath(repositoryRoot),
  ).appServerRuntimeVersion;
  const source = fs.readFileSync(
    path.join(repositoryRoot, "tests/e2e/fixtures/codex-queue-app-server.mjs"),
    "utf8",
  );
  const peer = path.join(fixture, "codex.mjs");
  fs.writeFileSync(
    peer,
    `#!/usr/bin/env node\nif (process.argv.includes("--version")) { console.log(${JSON.stringify(`codex-cli ${version}`)}); process.exit(0); }\n${source.replace(/^#![^\n]*\n/u, "")}`,
  );
  const harness = await ElectronScenarioHarness.create({
    label: options.label,
    prepareAgentRuntime: false,
    environment: {
      NODEX_TEST_AGENT_RUNTIME_PROJECT_ROOT: ".",
      NODEX_FAKE_CODEX_STATE_PATH: path.join(fixture, "native-state.json"),
      NODEX_FAKE_CODEX_LOG_PATH: path.join(fixture, "native.jsonl"),
      NODEX_FAKE_CODEX_AUTOMATIC_COMPLETION_DELAY_MS: "200",
      NODEX_FAKE_CODEX_AUTO_COMPLETE_FIRST_TURN: "1",
      NODEX_FAKE_CODEX_APP_SERVER_VERSION: version,
      ...options.environment?.(fixture),
    },
  });
  prepareScenarioCodexAppServerRuntimeSync(harness.profile.runRoot, peer, version);
  try {
    const page = await harness.launch({ phase: "first-window" });
    await harness.waitForApplicationReady();
    // A refresh answers with a provisional catalog; Codex's models arrive once it lists them.
    await invoke(page, "agent-runtime:providers:read", { refresh: true });
    await expect
      .poll(
        async () =>
          (await invoke(page, "agent-runtime:providers:read", {})).find(
            (provider) => provider.instanceId === "codex",
          )?.models.length ?? 0,
      )
      .toBeGreaterThan(0);
    const composer = (await openNewChatDraft(page)).locator('[data-codex-composer="true"]').first();
    await expect(composer).toBeVisible();
    const project = (await invoke(page, "projects:list")).items[0];
    if (!project) throw new Error("Fixture Project missing");
    const tasks = await invoke(page, "workspace:tasks:list", project.id, { first: 50 });
    const draft = tasks.items.find((value) => !value.executionRef && value.thread === null);
    if (!draft) throw new Error("Fixture draft missing");
    await composer.fill(PROMPT);
    await composer.press("Enter");
    await expect(messageOf(page)).toHaveCount(1, { timeout: 30_000 });
    await expect(replyOf(page)).toBeVisible({ timeout: 30_000 });
    // The window stores a chat a moment after its reply has ended.
    await expect.poll(() => storedChats(page)).toContain(REPLY);
    await body({ fixture, harness, page, sessionId: draft.id });
  } finally {
    await harness.close();
    fs.rmSync(fixture, { recursive: true, force: true });
  }
};

// Stops only the execution process this test started, in a fresh writable Profile. A stopped
// process is what whole-machine starvation looks like from Main: alive, silent, and late. For the
// first minute that is only busy, which the waiting chat explains; after that it is unresponsive.
test("a starved execution process delays a chat without failing it, and Restart replaces it", async ({}, testInfo) => {
  test.skip(process.platform === "win32", "Job control signals are POSIX-only.");
  test.setTimeout(330_000);
  let stopped: number | null = null;
  try {
    await withFinishedChat(
      { label: "agent-runtime-starvation" },
      async ({ harness, page, sessionId }) => {
        const message = messageOf(page);
        const notice = noticeOf(page);
        const failure = page.getByText("Thread could not be restored");
        const first = await connection(page);
        if (first.status !== "ready") throw new Error(`Execution is ${first.status}`);
        const electronPid = harness.application.process().pid!;
        const pid = executionPid(electronPid);

        // Reopening a chat the window has nothing of is the read that used to give up at thirty
        // seconds.
        process.kill(pid, "SIGSTOP");
        stopped = pid;
        await forgetStoredChats(page);
        await page.reload();
        const read = invoke(page, "agent-runtime:session:read", { sessionId }).then(
          (value) => ({ settled: "resolved" as const, value }),
          (cause: unknown) => ({ settled: "rejected" as const, cause }),
        );
        // Busy explains itself where something waits, and never across the window.
        // oxlint-disable-next-line nodex/no-explicit-test-timeout -- Busy follows two five-second liveness checks after the reconnect notice.
        await expect(page.getByText(OPENS_LATER)).toBeVisible({ timeout: 30_000 });
        expect(await connection(page)).toEqual({
          status: "ready",
          generation: first.generation,
          busy: true,
        });
        await expect(notice).toHaveCount(0);
        await page.screenshot({ path: testInfo.outputPath("busy.png") });
        await expect(notice).toBeVisible({ timeout: 90_000 });
        expect(await connection(page)).toEqual({
          status: "unresponsive",
          generation: first.generation,
        });
        await page.screenshot({ path: testInfo.outputPath("unresponsive.png") });
        await expect(failure).toHaveCount(0);

        process.kill(pid, "SIGCONT");
        stopped = null;
        await expect(notice).toBeHidden({ timeout: 30_000 });
        const answered = await read;
        expect(answered.settled).toBe("resolved");
        await expect(message).toHaveCount(1, { timeout: 30_000 });
        await expect(failure).toHaveCount(0);
        expect(await connection(page)).toEqual({ status: "ready", generation: first.generation });
        expect(executionPid(electronPid)).toBe(pid);
        await page.screenshot({ path: testInfo.outputPath("recovered.png") });

        // A process that never answers has one way out, and only the person takes it.
        process.kill(pid, "SIGSTOP");
        stopped = pid;
        const pendingRead = invoke(page, "agent-runtime:session:read", { sessionId }).then(
          () => "resolved",
          () => "rejected",
        );
        await expect(notice).toBeVisible({ timeout: 90_000 });
        await notice.getByRole("button", { name: "Restart" }).click();
        await expect
          .poll(
            async () => {
              const state = await connection(page);
              return state.status === "ready" && state.generation !== first.generation;
            },
            { timeout: 60_000 },
          )
          .toBe(true);
        await expect.poll(() => isAlive(pid), { timeout: 30_000 }).toBe(false);
        stopped = null;
        // The read that was waiting on the old process is answered by its replacement.
        expect(await pendingRead).toBe("resolved");
        await expect(notice).toBeHidden();
        await expect(message).toHaveCount(1, { timeout: 30_000 });
        await expect(failure).toHaveCount(0);
      },
    );
  } finally {
    if (stopped !== null && isAlive(stopped)) process.kill(stopped, "SIGCONT");
  }
});

/** The detached Core that owns this harness's own Profile. */
const corePid = (nodexHome: string): number => {
  const { pid } = JSON.parse(
    fs.readFileSync(path.join(nodexHome, "run/core/core.json"), "utf8"),
  ) as { pid?: unknown };
  if (typeof pid !== "number" || pid <= 0) throw new Error("Disposable Core descriptor is invalid");
  return pid;
};

// Every send is kept on this computer before a process has to answer for it, so a computer too
// busy to answer delays a message, and neither loses it nor sends it twice.
test("a message sent to a busy computer waits, can be taken back, and outlives a crash", async ({}, testInfo) => {
  test.skip(process.platform === "win32", "Job control signals are POSIX-only.");
  // oxlint-disable-next-line nodex/no-explicit-test-timeout -- One case freezes Core for 40 seconds and starts the application twice.
  test.setTimeout(300_000);
  const stopped = new Set<number>();
  const stop = (pid: number) => {
    process.kill(pid, "SIGSTOP");
    stopped.add(pid);
  };
  const resume = (pid: number) => {
    if (isAlive(pid)) process.kill(pid, "SIGCONT");
    stopped.delete(pid);
  };
  try {
    await withFinishedChat(
      { label: "agent-runtime-busy-send" },
      async ({ fixture, harness, page }) => {
        const composer = page.locator('[data-codex-composer="true"]').first();
        const bubble = (text: string) =>
          harness.page.locator('[data-user-message-bubble="true"]', { hasText: text });
        const sending = () => harness.page.getByRole("status").filter({ hasText: "Sending…" });
        const notSent = page.getByText("Message not sent");
        const turnsOf = (text: string) =>
          fs
            .readFileSync(path.join(fixture, "native.jsonl"), "utf8")
            .split("\n")
            .filter((line) => line.startsWith('{"method":"turn/start"') && line.includes(text))
            .length;
        const send = async (text: string) => {
          await composer.fill(text);
          await composer.press("Enter");
          await expect(bubble(text)).toHaveCount(1);
        };

        // Core answers nothing for longer than any of its requests may take.
        const core = corePid(harness.profile.nodexHome);
        stop(core);
        await send("Written while Core is busy");
        await expect(composer).toHaveText("");
        await expect(sending()).toBeVisible();
        await page.screenshot({ path: testInfo.outputPath("sending.png") });
        // oxlint-disable-next-line nodex/no-real-time-wait-in-tests -- Outlasts the longest Core request deadline, which runs on Core's own clock.
        await page.waitForTimeout(40_000);
        await expect(sending()).toBeVisible();
        await expect(notSent).toHaveCount(0);
        resume(core);
        // oxlint-disable-next-line nodex/no-explicit-test-timeout -- Retries back off by up to ten seconds, and the chat's Agent then starts.
        await expect.poll(() => turnsOf("Written while Core is busy"), { timeout: 60_000 }).toBe(1);
        await expect(sending()).toHaveCount(0);
        await expect(bubble("Written while Core is busy")).toHaveCount(1);
        // Nobody presses Retry for a Core that was only busy.
        await expect(page.getByText("Nodex Core is unavailable")).toHaveCount(0);

        // Taking a message back needs no answer from the process that is not answering.
        const electronPid = harness.application.process().pid!;
        const execution = executionPid(electronPid);
        stop(execution);
        await send("Taken back while Agents are busy");
        await expect(sending()).toBeVisible();
        await page.getByRole("button", { name: "Cancel sending" }).click();
        await expect(bubble("Taken back while Agents are busy")).toHaveCount(0);
        await expect(composer).toHaveText("Taken back while Agents are busy");
        await expect(notSent).toHaveCount(0);
        await page.screenshot({ path: testInfo.outputPath("taken-back.png") });

        // The application dies before its chat could receive the message.
        await send("Written just before the crash");
        await expect(sending()).toBeVisible();
        harness.application.process().kill("SIGKILL");
        process.kill(execution, "SIGKILL");
        stopped.delete(execution);
        const reopened = await harness.restart({ phase: "first-window" });
        await harness.waitForApplicationReady();
        // oxlint-disable-next-line nodex/no-explicit-test-timeout -- The Agent Runtime and the chat's Agent both start again first.
        await expect
          .poll(() => turnsOf("Written just before the crash"), { timeout: 60_000 })
          .toBe(1);
        await expect(bubble("Written just before the crash")).toHaveCount(1);
        await expect(sending()).toHaveCount(0);
        await reopened.screenshot({ path: testInfo.outputPath("after-crash.png") });
        expect(turnsOf("Written while Core is busy")).toBe(1);
        expect(turnsOf("Taken back while Agents are busy")).toBe(0);
      },
    );
  } finally {
    for (const pid of stopped) resume(pid);
  }
});

// The process keeps reporting progress, so only the read's own age can reveal it.
test("a read stuck while the process still answers shows the notice instead of a silent wait", async ({}, testInfo) => {
  test.skip(process.platform === "win32", "The held-read launcher is a POSIX shell script.");
  test.setTimeout(300_000);
  const flagOf = (fixture: string) => path.join(fixture, "hold-reads");
  await withFinishedChat(
    {
      label: "agent-runtime-stuck-read",
      environment: (fixture) => {
        const launcher = path.join(fixture, "node-runtime");
        const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
        fs.writeFileSync(
          launcher,
          `#!/bin/sh\nexec ${quote(process.execPath)} --require ${quote(path.join(repositoryRoot, "tests/e2e/fixtures/agent-runtime-held-reads.cjs"))} "$@"\n`,
          { mode: 0o755 },
        );
        return {
          NODEX_TEST_AGENT_RUNTIME_NODE_EXECUTABLE: launcher,
          NODEX_TEST_HELD_READS_FLAG: flagOf(fixture),
        };
      },
    },
    async ({ fixture, page }) => {
      const notice = noticeOf(page);
      const first = await connection(page);
      if (first.status !== "ready") throw new Error(`Execution is ${first.status}`);
      fs.writeFileSync(flagOf(fixture), "");
      await page.reload();
      // What the window has of the chat shows at once, and says that it may not be all.
      await expect(replyOf(page)).toBeVisible();

      // Under two minutes a slow read is only busy; the process is plainly alive.
      // oxlint-disable-next-line nodex/no-explicit-test-timeout -- Busy follows two five-second liveness checks after the notice of waiting.
      await expect(page.getByText(UPDATES_LATER)).toBeVisible({ timeout: 30_000 });
      await page.waitForTimeout(90_000);
      await expect(notice).toHaveCount(0);
      expect(await connection(page)).toEqual({ ...first, busy: true });

      await expect(notice).toBeVisible({ timeout: 60_000 });
      await page.screenshot({ path: testInfo.outputPath("stuck-read.png") });

      fs.rmSync(flagOf(fixture));
      await expect(notice).toBeHidden({ timeout: 30_000 });
      await expect(page.getByText(UPDATES_LATER)).toBeHidden();
      await expect(messageOf(page)).toHaveCount(1, { timeout: 30_000 });
      await expect(page.getByText("Thread could not be restored")).toHaveCount(0);
      expect(await connection(page)).toEqual(first);
    },
  );
});
