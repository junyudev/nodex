// @effect-diagnostics nodeBuiltinImport:off -- owns the POSIX Desktop Tool process boundary
import { renamePath } from "@nodex/runtime-shared/windowsFileHolds";
import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const exec = promisify(execFile);
const psOptions = { encoding: "utf8", env: { LC_ALL: "C" }, timeout: 2_000 } as const;
const watchdogPrefix = "nodex-desktop-repl:";
const startPattern = /\S+\s+\S+\s+\d+\s+\d\d:\d\d:\d\d\s+\d{4}/u;
const processPattern = new RegExp(
  `^\\s*(\\d+)\\s+(\\d+)\\s+(\\S+)\\s+(${startPattern.source})\\s*(.*)$`,
  "u",
);
const missing = (error: unknown) =>
  error !== null && typeof error === "object" && "code" in error && error.code === "ENOENT";

// The watchdog leads a private process group, so it can signal its own group without
// looking up a PID. Its private IPC endpoint sees EOF even on Runtime SIGKILL.
// The signed launcher inherits only the three MCP stdio streams.
const watchdogSource = `
const { spawn } = require("node:child_process");
let stopping = false;
let child;
const killGroup = () => process.kill(-process.pid, "SIGKILL");
const stop = () => {
  if (stopping) return;
  stopping = true;
  if (!child?.pid) process.exit(0);
  process.kill(-process.pid, "SIGTERM");
  setTimeout(killGroup, 1000);
};
process.on("SIGTERM", stop);
process.once("disconnect", stop);
process.once("message", ({ command, args, cwd, env }) => {
  if (!process.connected || stopping) return;
  child = spawn(command, args, { cwd, env, stdio: [0, 1, 2] });
  child.once("error", stop);
  child.once("exit", killGroup);
});
`;

/** The identity Desktop Tools gives a chat. Other clients of the same Codex home use UUIDs. */
const chatSessionId = /^[a-f0-9]{64}$/u;

interface ReplRecord {
  readonly token: string;
  readonly group: number;
  readonly started: string;
  readonly codexHome?: string;
}

interface ProcessRow {
  readonly pid: number;
  readonly group: number;
  readonly started: string;
  readonly args: string;
}

function recordDirectory(home: string) {
  return join(home, "desktop-repl");
}

/** Derive the cleanup target from the validated receipt name, which owns exactly one directory. */
function scratchDirectory(home: string, token: string) {
  // The Runtime home is a trusted code root. Keep agent-writable scratch outside that subtree.
  return join(dirname(home), "host-desktop-repl-" + token);
}

function parseRecord(value: unknown, token: string): ReplRecord {
  if (typeof value !== "object" || value === null) throw new Error("Invalid Desktop Tool record");
  const record = value as Partial<ReplRecord>;
  if (
    record.token !== token ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(token) ||
    typeof record.group !== "number" ||
    !Number.isSafeInteger(record.group) ||
    record.group <= 1 ||
    typeof record.started !== "string" ||
    !startPattern.test(record.started) ||
    (record.codexHome !== undefined &&
      (typeof record.codexHome !== "string" || !isAbsolute(record.codexHome)))
  )
    throw new Error("Invalid Desktop Tool record");
  return record as ReplRecord;
}

async function processes(): Promise<ProcessRow[]> {
  const { stdout } = await exec("/bin/ps", ["-axww", "-o", "pid=,pgid=,stat=,lstart=,args="], {
    ...psOptions,
    maxBuffer: 8 * 1024 * 1024,
  });
  return stdout.split("\n").flatMap((line) => {
    const match = processPattern.exec(line);
    return match && !match[3]!.startsWith("Z")
      ? [{ pid: Number(match[1]), group: Number(match[2]), started: match[4]!, args: match[5]! }]
      : [];
  });
}

async function jsonFiles(directory: string) {
  try {
    return (await readdir(directory, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
      .map((entry) => entry.name);
  } catch (error) {
    if (missing(error)) return [];
    throw error;
  }
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (missing(error) || error instanceof SyntaxError) return undefined;
    throw error;
  }
}

/** The watchdog alone signals its group, whose identity it pins until the final SIGKILL.
 * Recovery waits for that kernel-initiated EOF cleanup and never signals a persisted PID. */
async function reapRecord(
  record: ReplRecord,
  path: string,
  scratchRoot: string | undefined,
  snapshot: () => Promise<readonly ProcessRow[]>,
) {
  const deadline = Date.now() + 5_000;
  let rows = await snapshot();
  for (;;) {
    const leader = rows.find(({ pid }) => pid === record.group);
    // ps can lose argv before it reports the leader as dead. Require a different
    // birth time before treating an unrecognized leader as a reused PID.
    if (
      leader &&
      leader.started !== record.started &&
      !leader.args.endsWith(" -- " + watchdogPrefix + record.token)
    )
      break;
    if (!rows.some(({ group }) => group === record.group)) break;
    if (Date.now() >= deadline)
      throw new Error("Previous Desktop Tool process group is still active");
    await delay(25);
    rows = await snapshot();
  }
  if (scratchRoot) await rm(scratchRoot, { recursive: true, force: true });
  if (record.codexHome) {
    const activeExecs = join(record.codexHome, "node_repl", "active_execs");
    const live = new Set(rows.map(({ pid }) => pid));
    for (const name of await jsonFiles(activeExecs)) {
      const file = join(activeExecs, name);
      const value = (await readJson(file)) as
        | { sessionId?: unknown; nodeReplPid?: unknown }
        | undefined;
      if (
        typeof value?.sessionId === "string" &&
        chatSessionId.test(value.sessionId) &&
        typeof value.nodeReplPid === "number" &&
        !live.has(value.nodeReplPid)
      )
        await rm(file, { force: true });
    }
  }
  await rm(path, { force: true });
}

/** Called under the Runtime home lease before opening the execution store or listener. */
export async function reapDesktopReplProcesses(
  home: string,
  snapshot: () => Promise<readonly ProcessRow[]> = processes,
) {
  if (process.platform === "win32") return;
  const directory = recordDirectory(home);
  // A writer killed during the atomic write could not have sent the launch message.
  try {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith(".json.tmp"))
        await rm(join(directory, entry.name), { force: true });
    }
  } catch (error) {
    if (!missing(error)) throw error;
  }
  const receipts = await jsonFiles(directory);
  if (receipts.length === 0) return;
  const scratchHome = process.platform === "darwin" ? await realpath(home) : undefined;
  for (const name of receipts) {
    const path = join(directory, name);
    const record = parseRecord(await readJson(path), name.slice(0, -5));
    const scratchRoot = scratchHome && scratchDirectory(scratchHome, record.token);
    await reapRecord(record, path, scratchRoot, snapshot);
  }
}

interface Launch {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string | undefined;
  readonly env: NodeJS.ProcessEnv;
}

/**
 * A launched Desktop Tool process. `spawned` and `exit` settle with the child's own events, which
 * may fire while the launch is still being recorded.
 */
interface LaunchedRepl {
  readonly child: ChildProcessWithoutNullStreams;
  readonly scratchRoot: string | undefined;
  readonly spawned: Promise<void>;
  readonly exit: Promise<void>;
  readonly stop: () => Promise<void>;
}

function childEvents(child: ChildProcessWithoutNullStreams) {
  const spawned = new Promise<void>((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", reject);
  });
  // A failed spawn is reported to whoever awaits it, never as an unhandled rejection.
  spawned.catch(() => {});
  const exit = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  return { spawned, exit };
}

/** Own the launcher transport and its physical lifetime at the same boundary. */
export async function spawnDesktopReplProcess(home: string, launch: Launch): Promise<LaunchedRepl> {
  const stdio = ["pipe", "pipe", "pipe"] as const;
  // The Windows launcher holds the only handle of a kill-on-close job, so the REPL and every
  // kernel end with it, and with this Runtime: the job also follows the launcher's parent.
  if (process.platform === "win32") {
    const child = spawn(launch.command, launch.args, {
      cwd: launch.cwd,
      env: launch.env,
      windowsHide: true,
      stdio: [...stdio],
    });
    const exited = new Promise<void>((resolve) => {
      child.once("close", () => resolve());
      child.once("error", () => resolve());
    });
    return {
      child,
      scratchRoot: undefined,
      ...childEvents(child),
      async stop() {
        child.kill();
        await exited;
      },
    };
  }

  const token = randomUUID();
  const directory = recordDirectory(home);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const scratchRoot =
    process.platform === "darwin" ? scratchDirectory(await realpath(home), token) : undefined;
  const child = spawn(process.execPath, ["-e", watchdogSource, "--", watchdogPrefix + token], {
    detached: true,
    env: {},
    stdio: [...stdio, "ipc"],
  }) as ChildProcessWithoutNullStreams; // The spawn overload cannot express a fourth IPC fd.
  const events = childEvents(child);
  const exited = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    child.once("error", () => resolve());
  });
  const path = join(directory, token + ".json");
  const codexHome = launch.env.CODEX_HOME;
  let record: ReplRecord | undefined;
  const stop = async () => {
    if (child.connected) child.disconnect();
    await exited;
    if (!record) return;
    // Keep evidence for the next startup if the process table or filesystem is unavailable.
    await reapRecord(record, path, scratchRoot, processes).catch(() => {});
  };
  if (child.pid) {
    try {
      // The watchdog can create a launcher only after the record is committed.
      const started = (
        await exec("/bin/ps", ["-p", String(child.pid), "-o", "lstart="], psOptions)
      ).stdout.trim();
      if (!startPattern.test(started)) throw new Error("Could not identify Desktop Tool watchdog");
      const receipt: ReplRecord = {
        token,
        group: child.pid,
        started,
        ...(codexHome && isAbsolute(codexHome) ? { codexHome } : {}),
      };
      await writeFile(path + ".tmp", JSON.stringify(receipt), { mode: 0o600 });
      await renamePath(path + ".tmp", path);
      record = receipt;
      // Commit the receipt first so a crash during provisioning can never orphan scratch.
      if (scratchRoot) await mkdir(scratchRoot, { mode: 0o700 });
      const env = scratchRoot ? { ...launch.env, TMPDIR: scratchRoot } : launch.env;
      child.send({ ...launch, env }, (error) => {
        if (error && child.connected) child.disconnect();
      });
    } catch (error) {
      // Closing the private IPC endpoint ends the idle watchdog and reaps any committed receipt.
      void stop();
      throw error;
    }
  }
  return { child, scratchRoot, ...events, stop };
}
