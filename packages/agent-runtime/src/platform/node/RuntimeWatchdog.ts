// @effect-diagnostics nodeBuiltinImport:off -- A Node platform adapter: a worker thread watching shared memory.
import { tracingChannel } from "node:diagnostics_channel";
import * as NodeWorkerThreads from "node:worker_threads";

/** How often the control loop proves it ran. */
const BEAT_MS = 250;

// All synchronous work in this isolate shares one stack. Only a fixed label crosses to the
// watchdog, never arguments, file names, or chat content. An uninstrumented step stays unknown.
const steps = [null, "chat.project", "chat.encode", "command.compress", "search.index"] as const;
const step = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));

export function duringRuntimeStep<T>(name: NonNullable<(typeof steps)[number]>, run: () => T): T {
  const previous = Atomics.exchange(step, 0, steps.indexOf(name));
  try {
    return run();
  } finally {
    Atomics.store(step, 0, previous);
  }
}

/**
 * Reports, from its own thread, how far this process's control loop has fallen behind, so the
 * Host can tell a busy process from a stuck one even while the loop itself cannot answer anything.
 *
 * The control loop increments a shared counter every quarter second. The watchdog notes when the
 * counter last moved: the gap is how long the loop has gone without running, measured as it
 * happens rather than after the loop recovers. At the interval the Host asks for, it writes one
 * `health` line to the Host's dedicated descriptor, independent of stdout and its backpressure.
 * Gaps of two seconds or more are appended to a small rotating log with what the process and the
 * computer were doing. These are observations, not a diagnosis of why a step stalled.
 *
 * It also makes sure the process ends. Once the process began to, or its Host is gone, what still
 * runs after `endWithinMs` is killed, even when the control loop never runs again. The Host is gone
 * when its end of the health descriptor is closed and it is no longer the parent: either alone can
 * happen under a Host that is still there.
 */
// Inline worker source also runs in bundles and single-executable builds without module files.
const watchdogSource = `
const { workerData } = require("node:worker_threads");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const shared = new Int32Array(workerData.shared);
const step = new Int32Array(workerData.step);
const FRAME_MS = workerData.intervalMs;
const CHECK_MS = Math.min(250, FRAME_MS);
const STALL_MS = 2000;
const ONGOING_STALL_MS = 60000;
const LOG_MAX_BYTES = 256 * 1024;
const parent = process.ppid;
let healthFd = workerData.healthFd;
let healthUnread = false;
let endingSince = null;
let beat = Atomics.load(shared, 0);
let progressedAt = performance.now();
let periodLag = 0;
let lastFrameAt = progressedAt;
let stall = null;
const usage = () => {
  const value = process.resourceUsage();
  return {
    cpuMs: Math.round((value.userCPUTime + value.systemCPUTime) / 1000),
    majorFaults: value.majorPageFault,
    involuntarySwitches: value.involuntaryContextSwitches,
  };
};
// Sample at the last beat so a two-second gap includes the first two seconds.
let lastUsage = usage();
let lastControlCpu = Atomics.load(shared, 3);
const queue = () => ({ active: Atomics.load(shared, 1), waiting: Atomics.load(shared, 2) });
const append = (record) => {
  const file = workerData.stallLogPath;
  if (!file) return;
  try {
    const line = JSON.stringify(record) + "\\n";
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    let size = 0;
    try { size = fs.statSync(file).size; } catch {}
    if (size + line.length > LOG_MAX_BYTES) fs.renameSync(file, file + ".1");
    fs.appendFileSync(file, line, { mode: 0o600 });
  } catch {}
};
const describe = (gapMs, phase) => {
  const now = usage();
  return {
    at: new Date(Date.now() - gapMs).toISOString(),
    phase,
    gapMs: Math.round(gapMs),
    stepAtDetection: stall.step,
    // Only a new beat can tell us how much CPU the control thread itself has used.
    controlCpuMs: phase === "ended" ? (Atomics.load(shared, 3) - lastControlCpu) >>> 0 : null,
    cpuMs: now.cpuMs - lastUsage.cpuMs,
    majorFaults: now.majorFaults - lastUsage.majorFaults,
    involuntarySwitches: now.involuntarySwitches - lastUsage.involuntarySwitches,
    rssBytes: process.memoryUsage.rss(),
    loadAverage: os.platform() === "win32" ? null : os.loadavg()[0],
    cpus: os.availableParallelism(),
    ...stall.queue,
  };
};
const report = (lagMs) => {
  if (healthFd === null) return;
  try {
    fs.writeSync(healthFd, JSON.stringify({ type: "health", lagMs: Math.round(lagMs), ...queue() }) + "\\n");
  } catch (error) {
    // A full pipe drops one report; a closed or missing descriptor ends reporting.
    if (error && error.code !== "EAGAIN") healthFd = null;
    if (error && (error.code === "EPIPE" || error.code === "EOF")) healthUnread = true;
  }
};
const parentGone = () => {
  // Windows keeps the ID of a parent that ended; elsewhere another process takes over.
  if (os.platform() !== "win32") return process.ppid !== parent;
  try {
    process.kill(parent, 0);
    return false;
  } catch (error) {
    return error.code === "ESRCH";
  }
};
// The first report precedes readiness, so the Host can judge silence from the first request on.
report(0);
setInterval(() => {
  const now = performance.now();
  const current = Atomics.load(shared, 0);
  if (current !== beat) {
    beat = current;
    if (stall !== null) {
      append(describe(now - progressedAt, "ended"));
      stall = null;
    }
    progressedAt = now;
    lastUsage = usage();
    lastControlCpu = Atomics.load(shared, 3);
  }
  const gap = now - progressedAt;
  periodLag = Math.max(periodLag, gap);
  if (gap >= STALL_MS && stall === null) {
    stall = {
      step: Atomics.load(shared, 4) ? "child_process.spawn" : workerData.steps[Atomics.load(step, 0)],
      queue: queue(),
      ongoingLogged: false,
    };
  }
  if (stall !== null && gap >= ONGOING_STALL_MS && !stall.ongoingLogged) {
    stall.ongoingLogged = true;
    append(describe(gap, "ongoing"));
  }
  if (now - lastFrameAt >= FRAME_MS) {
    lastFrameAt = now;
    report(periodLag);
    // A gap still open carries into the next report, so it keeps growing until the loop runs.
    periodLag = gap;
  }
  if (endingSince === null) {
    if (Atomics.load(shared, 5) || (healthUnread && parentGone())) endingSince = now;
  } else if (now - endingSince >= workerData.endWithinMs) {
    append({
      at: new Date().toISOString(),
      phase: "killed",
      gapMs: Math.round(gap),
      endingMs: Math.round(now - endingSince),
      ...queue(),
    });
    process.kill(process.pid, "SIGKILL");
  }
}, CHECK_MS);
`;

export interface RuntimeWatchdog {
  /** Records the request queue for health reports and stall records. */
  readonly queue: (active: number, waiting: number) => void;
  /** The process is about to end, and is killed if it does not in time. */
  readonly ending: () => void;
  readonly stop: () => void;
}

export const startRuntimeWatchdog = (options: {
  /** The Host's health descriptor; reports are written only where the Host asked for them. */
  readonly healthFd: number | null;
  /** How often the Host wants a report. */
  readonly intervalMs: number;
  readonly stallLogPath: string | null;
  /** How long the process may take to end once it began to, or once its Host is gone. */
  readonly endWithinMs: number;
}): RuntimeWatchdog => {
  // [beat, active requests, waiting requests, control CPU in ms, synchronous spawn in progress,
  // ending]
  const shared = new Int32Array(new SharedArrayBuffer(6 * Int32Array.BYTES_PER_ELEMENT));
  const pulse = () => {
    const { user, system } = process.threadCpuUsage();
    Atomics.store(shared, 3, Math.round((user + system) / 1000));
    Atomics.add(shared, 0, 1);
  };
  pulse();
  const beat = setInterval(pulse, BEAT_MS);
  beat.unref();
  const worker = new NodeWorkerThreads.Worker(watchdogSource, {
    eval: true,
    name: "runtime-watchdog",
    workerData: { shared: shared.buffer, step: step.buffer, steps, ...options },
  });
  // Node brackets the synchronous part of child creation, including third-party providers.
  const spawn = tracingChannel("child_process.spawn");
  const entering = () => Atomics.store(shared, 4, 1);
  const leaving = () => Atomics.store(shared, 4, 0);
  spawn.start.subscribe(entering);
  spawn.end.subscribe(leaving);
  spawn.error.subscribe(leaving);
  // The watchdog never keeps the process alive, and its failure costs only its reports.
  worker.unref();
  worker.on("error", (error) => {
    process.stderr.write(`Agent Runtime watchdog stopped: ${error.message}\n`);
  });
  return {
    queue: (active, waiting) => {
      Atomics.store(shared, 1, active);
      Atomics.store(shared, 2, waiting);
    },
    ending: () => {
      Atomics.store(shared, 5, 1);
    },
    stop: () => {
      clearInterval(beat);
      spawn.start.unsubscribe(entering);
      spawn.end.unsubscribe(leaving);
      spawn.error.unsubscribe(leaving);
      void worker.terminate();
    },
  };
};
