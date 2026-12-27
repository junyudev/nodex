import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

/** One pending install per person: asking again replaces the one still waiting. */
const JOB_LABEL = "app.jyu.nodex.local-install";
const UPDATER_PATTERN =
  "Autoupdate app\\.jyu\\.nodex|app\\.jyu\\.nodex/org\\.sparkle-project\\.Sparkle/Launcher/";

/**
 * `-a` keeps ancestors in the result. Without it pgrep leaves out the very Nodex whose chat or
 * terminal runs this command, and the installer would replace a running app.
 */
export function findProcesses(...match: readonly string[]): readonly number[] {
  const result = spawnSync("/usr/bin/pgrep", ["-a", ...match], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.error) {
    throw new Error(`Could not check for a running Nodex process: ${result.error.message}`);
  }
  if (result.status !== 0 && result.status !== 1) {
    throw new Error(`Could not check for a running Nodex process: ${result.stderr.trim()}`);
  }
  return result.stdout.split("\n").filter(Boolean).map(Number);
}

export interface InstallGate {
  readonly appRunning: () => boolean;
  readonly helpersRunning: () => boolean;
  readonly pause: (milliseconds: number) => Promise<unknown>;
  readonly updaterRunning: () => boolean;
}

export const macInstallGate = (destination: string): InstallGate => {
  const contents = `${resolve(destination)}/Contents/`.replaceAll(/[.[\]()*+?^$|{}\\]/gu, "\\$&");
  return {
    appRunning: () => findProcesses("-x", "Nodex").length > 0,
    helpersRunning: () => findProcesses("-f", `^${contents}`).length > 0,
    pause: (milliseconds) => delay(milliseconds),
    updaterRunning: () => findProcesses("-f", UPDATER_PATTERN).length > 0,
  };
};

const POLL_MS = 1_000;
const UPDATER_ATTEMPTS = 300;
const HELPER_ATTEMPTS = 60;

const settles = async (
  running: () => boolean,
  attempts: number,
  pause: InstallGate["pause"],
): Promise<boolean> => {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (!running()) return true;
    await pause(POLL_MS);
  }
  return !running();
};

/**
 * An update Nodex has already downloaded installs itself on an ordinary quit, so the bundle is
 * not free to replace the moment the app is gone.
 */
export async function waitForUpdater(gate: InstallGate): Promise<void> {
  if (await settles(gate.updaterRunning, UPDATER_ATTEMPTS, gate.pause)) return;
  throw new Error("Nodex is still installing an update of its own. Try again once it finishes.");
}

export async function waitForQuit(gate: InstallGate): Promise<void> {
  do {
    while (gate.appRunning()) await gate.pause(POLL_MS);
    // Restart to update reopens the app here, which starts the wait over.
    await settles(() => gate.updaterRunning() && !gate.appRunning(), UPDATER_ATTEMPTS, gate.pause);
    // Core and the Agent Runtime finish their writes after the main process.
    await settles(() => gate.helpersRunning() && !gate.appRunning(), HELPER_ATTEMPTS, gate.pause);
    await gate.pause(2 * POLL_MS);
  } while (gate.appRunning());
}

const xml = (value: string): string =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export const launchAgentPlist = (input: {
  readonly command: readonly string[];
  readonly logPath: string;
  readonly path: string;
  readonly workingDirectory: string;
}): string => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${JOB_LABEL}</string>
<key>ProgramArguments</key><array>${input.command.map((part) => `<string>${xml(part)}</string>`).join("")}</array>
<key>WorkingDirectory</key><string>${xml(input.workingDirectory)}</string>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>${xml(input.path)}</string></dict>
<key>RunAtLoad</key><true/>
<key>StandardOutPath</key><string>${xml(input.logPath)}</string>
<key>StandardErrorPath</key><string>${xml(input.logPath)}</string>
</dict></plist>
`;

const guiDomain = (): string => `gui/${process.getuid?.() ?? 0}`;
const jobTarget = (): string => `${guiDomain()}/${JOB_LABEL}`;

/** launchd owns the wait, because everything Nodex started ends when Nodex quits. */
export async function scheduleInstallAfterQuit(input: {
  readonly installerArguments: readonly string[];
  readonly repositoryRoot: string;
}): Promise<void> {
  const root = resolve(input.repositoryRoot);
  const directory = join(root, ".generated", "local-install");
  const logPath = join(directory, "after-quit.log");
  const plistPath = join(directory, `${JOB_LABEL}.plist`);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  writeFileSync(logPath, "");
  writeFileSync(
    plistPath,
    launchAgentPlist({
      command: [
        process.execPath,
        join(root, "node_modules/tsx/dist/cli.mjs"),
        join(root, "scripts/install-local-macos.ts"),
        ...input.installerArguments,
      ],
      logPath,
      path: `${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`,
      workingDirectory: root,
    }),
  );
  const replaced = spawnSync("/bin/launchctl", ["bootout", jobTarget()]).status === 0;
  if (replaced) {
    const loaded = () => spawnSync("/bin/launchctl", ["print", jobTarget()]).status === 0;
    await settles(loaded, 10, delay);
  }
  execFileSync("/bin/launchctl", ["bootstrap", guiDomain(), plistPath], { stdio: "inherit" });
  process.stdout.write(
    [
      replaced ? "Replaced the install that was still waiting." : null,
      "Ready. Quit Nodex with Command-Q and this build installs, then Nodex reopens.",
      "Running chats, terminals and downloads stop when Nodex quits.",
      `Log: ${logPath}`,
      `Cancel: launchctl bootout ${jobTarget()}`,
      "",
    ]
      .filter((line) => line !== null)
      .join("\n"),
  );
}

/** Reports to the person, who has no terminal to look at, then removes the finished job. */
export function finishScheduledInstall(destination: string, message: string): void {
  spawnSync("/usr/bin/osascript", [
    "-e",
    "on run argv",
    "-e",
    'display notification (item 1 of argv) with title "Nodex local install"',
    "-e",
    "end run",
    message,
  ]);
  spawnSync("/usr/bin/open", [destination]);
  spawnSync("/bin/launchctl", ["bootout", jobTarget()]);
}
