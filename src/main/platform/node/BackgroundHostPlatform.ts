/* @effect-diagnostics asyncFunction:off -- launchd, signals and private files are a Node Adapter. */
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { hostCapabilities } from "../../../shared/host-capabilities";
import { MainConfig, type MainConfigValue } from "../../app/MainConfig";
import { HOST_TAKEOVER_BUDGET } from "../../host-runtime/HostHandover";
import { clearHostFailures } from "./HostServePlatform";

export class BackgroundHostError extends Schema.TaggedError<BackgroundHostError>()(
  "BackgroundHostError",
  {
    operation: Schema.Literals(["start", "stop", "retire"]),
    cause: Schema.Defect(),
  },
) {}

/**
 * Runs a personal Profile's background Host under the operating system's supervision: it starts
 * when Nodex quits, restarts if it crashes, stops when Nodex opens again, and never starts on its
 * own at login.
 */
export class BackgroundHostPlatform extends Context.Service<
  BackgroundHostPlatform,
  {
    /** Whether this computer can keep the Profile's Agents working after Nodex quits. */
    readonly supported: boolean;
    readonly start: Effect.Effect<void, BackgroundHostError>;
    /** Delivers a stop request; the Host hands the Profile back once its Agents have stopped. */
    readonly requestStop: (holder: {
      readonly pid: number;
    }) => Effect.Effect<void, BackgroundHostError>;
    /** Removes what started the last background Host, once the Profile is Desktop's again. */
    readonly retire: Effect.Effect<void, BackgroundHostError>;
  }
>()("nodex/main/platform/node/BackgroundHostPlatform") {}

const run = promisify(execFile);
const LAUNCHCTL = "/bin/launchctl";

/**
 * The job keeps the identity Nodex ran its Agents with: the account and locale, the build
 * selection, and where Agents keep their homes, which development and test Profiles isolate.
 * Values that may be secrets never reach the job's file; Agents load the person's login shell.
 */
const INHERITED = new Set([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TMPDIR",
  "LANG",
  "TZ",
  "NODE_ENV",
  "CODEX_HOME",
  "CLAUDE_CONFIG_DIR",
]);
const SECRET_NAME = /TOKEN|KEY|SECRET|PASSWORD|CREDENTIAL|AUTH/u;
export const backgroundHostEnvironment = (
  environment: Readonly<Record<string, string>>,
  nodexHome: string,
): Record<string, string> => ({
  ...Object.fromEntries(
    Object.entries(environment).filter(
      ([name]) =>
        INHERITED.has(name) ||
        name.startsWith("LC_") ||
        name.startsWith("XDG_") ||
        (name.startsWith("NODEX_") &&
          !name.startsWith("NODEX_INTERNAL_") &&
          !SECRET_NAME.test(name)),
    ),
  ),
  NODEX_HOME: nodexHome,
  ELECTRON_RUN_AS_NODE: "1",
  NODE_USE_ENV_PROXY: "1",
});

const xml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const string = (value: string) => `<string>${xml(value)}</string>`;

/**
 * A job bootstrapped from outside the LaunchAgents folders runs only for this login session, so the
 * background Host never starts at login. launchd restarts it after a crash; a clean exit, including
 * a stop for Nodex to take over, ends it.
 */
export const launchdJob = (input: {
  readonly label: string;
  readonly program: readonly string[];
  readonly environment: Readonly<Record<string, string>>;
  readonly workingDirectory: string;
  readonly log: string;
  readonly bundleIdentifier: string | null;
}) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key>${string(input.label)}
  <key>ProgramArguments</key><array>${input.program.map(string).join("")}</array>
  <key>EnvironmentVariables</key><dict>${Object.entries(input.environment)
    .map(([name, value]) => `<key>${xml(name)}</key>${string(value)}`)
    .join("")}</dict>
  <key>WorkingDirectory</key>${string(input.workingDirectory)}
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>ExitTimeOut</key><integer>${Math.ceil(Duration.toSeconds(HOST_TAKEOVER_BUDGET))}</integer>
  <key>ProcessType</key><string>Standard</string>
  <key>StandardOutPath</key>${string(input.log)}
  <key>StandardErrorPath</key>${string(input.log)}${
    input.bundleIdentifier
      ? `
  <key>AssociatedBundleIdentifiers</key><array>${string(input.bundleIdentifier)}</array>`
      : ""
  }
</dict></plist>
`;

const serveEntry = (config: MainConfigValue) =>
  config.isPackaged
    ? join(config.resourcesPath, "app.asar.unpacked", "out", "main", "serve.js")
    : join(config.projectRootPath, "out", "main", "serve.js");

const signal = (pid: number) =>
  Effect.try({
    try: () => process.kill(pid, "SIGTERM"),
    catch: (cause) => new BackgroundHostError({ operation: "stop", cause }),
  }).pipe(Effect.asVoid);

const launchd = (config: MainConfigValue) => {
  const uid = process.getuid?.() ?? 0;
  const label = `app.jyu.nodex.background-host.${createHash("sha256")
    .update(config.nodexHome)
    .digest("hex")
    .slice(0, 16)}`;
  const service = `gui/${uid}/${label}`;
  const job = join(config.nodexHome, "run", "background-host.plist");
  const launchctl = (args: readonly string[]) =>
    run(LAUNCHCTL, [...args], { timeout: Duration.toMillis(HOST_TAKEOVER_BUDGET) + 5_000 });
  // A job that is not loaded has nothing to stop; any other answer is the job's to report.
  const bootout = () => launchctl(["bootout", service]).catch(() => undefined);
  return BackgroundHostPlatform.of({
    supported: true,
    start: Effect.tryPromise({
      try: async () => {
        await bootout();
        await mkdir(join(config.nodexHome, "run"), { recursive: true, mode: 0o700 });
        await mkdir(join(config.nodexHome, "logs"), { recursive: true, mode: 0o700 });
        await clearHostFailures(config.nodexHome);
        const pending = `${job}.${randomUUID()}.pending`;
        try {
          await writeFile(
            pending,
            launchdJob({
              label,
              program: [
                config.runtimeBinaryPath,
                serveEntry(config),
                "--home",
                config.nodexHome,
                "--personal",
              ],
              environment: backgroundHostEnvironment(config.environment, config.nodexHome),
              // Paths Nodex was given relative to where it started keep their meaning.
              workingDirectory: process.cwd(),
              log: join(config.nodexHome, "logs", "background-host.log"),
              bundleIdentifier: config.isPackaged ? "app.jyu.nodex" : null,
            }),
            { flag: "wx", mode: 0o600 },
          );
          await rename(pending, job);
        } finally {
          await rm(pending, { force: true });
        }
        await launchctl(["bootstrap", `gui/${uid}`, job]);
      },
      catch: (cause) => new BackgroundHostError({ operation: "start", cause }),
    }),
    requestStop: (holder) =>
      Effect.tryPromise({
        try: () => launchctl(["kill", "SIGTERM", service]),
        catch: (cause) => new BackgroundHostError({ operation: "stop", cause }),
      }).pipe(
        // A Host started some other way still stops on the same signal.
        Effect.catch(() => signal(holder.pid)),
        Effect.asVoid,
      ),
    retire: Effect.tryPromise({
      try: async () => {
        if (!(await stat(job).catch(() => null))) return;
        await bootout();
        await rm(job, { force: true });
      },
      catch: (cause) => new BackgroundHostError({ operation: "retire", cause }),
    }),
  });
};

const unsupported = BackgroundHostPlatform.of({
  supported: false,
  start: Effect.fail(
    new BackgroundHostError({
      operation: "start",
      cause: new Error("This computer cannot keep Agents working after Nodex quits"),
    }),
  ),
  requestStop: (holder) => signal(holder.pid),
  retire: Effect.void,
});

export const live = Layer.effect(
  BackgroundHostPlatform,
  Effect.map(MainConfig, (config) =>
    hostCapabilities(config.platform).backgroundAgents ? launchd(config) : unsupported,
  ),
);
