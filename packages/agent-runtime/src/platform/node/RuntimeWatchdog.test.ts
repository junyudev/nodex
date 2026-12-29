import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  duringRuntimeStep,
  startRuntimeWatchdog,
  type RuntimeWatchdog,
} from "./RuntimeWatchdog.ts";

let directory: string;
let watchdog: RuntimeWatchdog | undefined;
afterEach(() => {
  watchdog?.stop();
  watchdog = undefined;
  NodeFS.rmSync(directory, { recursive: true, force: true });
});

const lines = (file: string) =>
  NodeFS.existsSync(file)
    ? NodeFS.readFileSync(file, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>)
    : [];

it("reports a blocked control loop while it is blocked and records the stall afterwards", async () => {
  directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "nodex-watchdog-"));
  const healthPath = NodePath.join(directory, "health.jsonl");
  const stallLogPath = NodePath.join(directory, "logs", "event-loop-stalls.log");
  const healthFd = NodeFS.openSync(healthPath, "w");
  try {
    watchdog = startRuntimeWatchdog({
      healthFd,
      intervalMs: 100,
      stallLogPath,
      endWithinMs: 60_000,
    });
    watchdog.queue(3, 1);
    // The first report precedes everything else, so the Host can judge silence from the start.
    await vi.waitFor(() => expect(lines(healthPath).length).toBeGreaterThan(0));

    // Block this thread the way a long synchronous step would.
    duringRuntimeStep("chat.project", () => {
      const until = performance.now() + 2_500;
      while (performance.now() < until) {
        /* The watchdog thread keeps reporting meanwhile. */
      }
    });
    watchdog.queue(0, 0);
    await vi.waitFor(() =>
      expect(
        lines(healthPath).some(
          (report) => report.type === "health" && Number(report.lagMs) >= 2_000,
        ),
      ).toBe(true),
    );
    await vi.waitFor(() =>
      expect(lines(stallLogPath)).toContainEqual(
        expect.objectContaining({ phase: "ended", active: 3, waiting: 1 }),
      ),
    );
    const [stall] = lines(stallLogPath);
    expect(Number(stall!.gapMs)).toBeGreaterThanOrEqual(2_000);
    expect(stall?.stepAtDetection).toBe("chat.project");
    expect(Number(stall?.controlCpuMs)).toBeGreaterThan(0);
    expect(Number(stall?.cpuMs)).toBeGreaterThan(0);
    expect(stall).toHaveProperty("majorFaults");
  } finally {
    NodeFS.closeSync(healthFd);
  }
});

const STUCK_END_WITHIN_MS = 500;
/** Arguments for a process that starts the watchdog and then no longer runs its control loop. */
const stuckProcess = (options: { readonly healthFd: number | null; readonly ending: boolean }) => [
  "--eval",
  `import(${JSON.stringify(new URL("./RuntimeWatchdog.ts", import.meta.url).href)}).then((module) => {
    const watchdog = module.startRuntimeWatchdog(${JSON.stringify({
      healthFd: options.healthFd,
      intervalMs: 50,
      stallLogPath: NodePath.join(directory, "stalls.log"),
      endWithinMs: STUCK_END_WITHIN_MS,
    })});
    ${options.ending ? "watchdog.ending();" : ""}
    // Not forever, or a failing test would leave it running.
    for (const until = Date.now() + 60_000; Date.now() < until; );
  });`,
];

it("kills a process that began to end and cannot", async () => {
  directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "nodex-watchdog-"));
  const child = NodeChildProcess.spawn(
    process.execPath,
    stuckProcess({ healthFd: null, ending: true }),
    { stdio: "inherit" },
  );
  try {
    await vi.waitFor(() => expect(child.signalCode).toBe("SIGKILL"));
    const killed = lines(NodePath.join(directory, "stalls.log")).at(-1);
    expect(killed).toMatchObject({ phase: "killed" });
    expect(Number(killed?.endingMs)).toBeGreaterThanOrEqual(STUCK_END_WITHIN_MS);
  } finally {
    child.kill("SIGKILL");
  }
});

it("leaves a stuck process to its Host, and kills it once that Host is gone", async () => {
  directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "nodex-watchdog-"));
  // The Host reads the health reports and names its process once the first one arrived.
  const host = NodeChildProcess.spawn(
    process.execPath,
    [
      "--eval",
      `const child = require("node:child_process").spawn(
        process.execPath,
        ${JSON.stringify(stuckProcess({ healthFd: 3, ending: false }))},
        { detached: true, stdio: ["ignore", "ignore", "inherit", "pipe"] },
      );
      child.stdio[3].once("data", () => process.stdout.write(String(child.pid))).resume();`,
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  let pid = 0;
  host.stdout.once("data", (reported) => {
    pid = Number(reported);
  });
  const isRunning = () => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  try {
    await vi.waitFor(() => expect(pid).toBeGreaterThan(0));
    // oxlint-disable-next-line nodex/no-real-time-wait-in-tests -- Proves another process is left alone past its limit; that has no event to await.
    await new Promise((resolve) => setTimeout(resolve, STUCK_END_WITHIN_MS * 2));
    expect(isRunning()).toBe(true);

    host.kill("SIGKILL");
    await vi.waitFor(() => expect(isRunning()).toBe(false));
    expect(lines(NodePath.join(directory, "stalls.log")).at(-1)).toMatchObject({ phase: "killed" });
  } finally {
    host.kill("SIGKILL");
    if (pid > 0 && isRunning()) process.kill(pid, "SIGKILL");
  }
});
