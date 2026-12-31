// Updates a published Windows Nightly to the one the live feed serves, as a person would:
// installed with the published installer, started from its installation directory like the
// Start menu shortcut, updated and restarted by the app itself. It proves that Components
// whose pins changed are prepared before the update and installed afterwards with their
// download sources unreachable, that Desktop Tools' browser registration follows the Component,
// and that Computer Use asks before it controls an app and then types into it.
import { execFile, execFileSync } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { _electron, type ElectronApplication, type Page } from "playwright";
import { appComponentStoreRoot } from "../../src/main/app-components/AppComponentStore";
import { startComputerUseModel, verifyComputerUse } from "./windows-computer-use-check";
import { windowsUpdateFeedUrls } from "../../src/main/windows-app-update-config";
import { selectWindowsUpdate } from "../../src/main/windows-update-appcast";
import {
  appComponentManifestName,
  appComponentManifestSchema,
} from "../../src/shared/app-component-manifest";
import type { AppComponentId, AppComponentsState } from "../../src/shared/app-components";
import { appBuildOrdinal } from "../../src/shared/app-version";
import { runtimeMirrorUrl } from "../../src/shared/release-download";
import { CHROME_NATIVE_HOST_NAME } from "../../src/shared/browser-runtime-metadata";
import type { AppUpdateStatus } from "../../src/shared/types";

type AppComponentManifest = ReturnType<typeof appComponentManifestSchema.parse>;
const repository = process.env.GITHUB_REPOSITORY ?? "junyudev/nodex";
const delay = (ms: number) => new Promise<void>((resolveDelay) => setTimeout(resolveDelay, ms));
const runInstaller = promisify(execFile);
const installerTimeoutMs = 300_000;
// Cold Component downloads, verification and activation share one queue.
const componentTimeoutMs = 20 * 60_000;

interface Release {
  readonly tag: string;
  readonly version: string;
  readonly ordinal: number;
  readonly installerUrl: string;
  readonly manifestUrl: string;
}

const nightlyTag = /^v(\d+\.\d+\.\d+)-nightly\.\d{8}\.(\d+)$/u;

async function fetchOk(url: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response;
}

async function readManifest(url: string): Promise<AppComponentManifest> {
  return appComponentManifestSchema.parse(await (await fetchOk(url)).json());
}

async function nightlyReleases(): Promise<Release[]> {
  const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
  const response = await fetchOk(
    `https://api.github.com/repos/${repository}/releases?per_page=60`,
    {
      headers: {
        accept: "application/vnd.github+json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
    },
  );
  const releases = (await response.json()) as {
    tag_name: string;
    assets: { name: string; browser_download_url: string }[];
  }[];
  return releases.flatMap(({ tag_name: tag, assets }) => {
    const match = nightlyTag.exec(tag);
    if (!match) return [];
    const version = match[1]!;
    const asset = (name: string) => assets.find((entry) => entry.name === name);
    const installer = asset(`Nodex-${version}-windows-x64.exe`);
    const manifest = asset(appComponentManifestName(version, "win32-x64"));
    if (!installer || !manifest) return [];
    return [
      {
        tag,
        version,
        ordinal: Number(match[2]),
        installerUrl: installer.browser_download_url,
        manifestUrl: manifest.browser_download_url,
      },
    ];
  });
}

const changedPins = (from: AppComponentManifest, to: AppComponentManifest) =>
  to.components.filter(
    (next) =>
      from.components.some(({ id }) => id === next.id) &&
      !from.components.some(({ archive }) => archive.sha256 === next.archive.sha256),
  );

async function main(): Promise<void> {
  const options = new Map<string, string>();
  const args = process.argv.slice(2);
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index];
    const value = args[index + 1];
    if (!key || !["--artifacts", "--from"].includes(key) || !value)
      throw new Error("Usage: windows-update-canary.ts --artifacts <directory> [--from <tag>]");
    options.set(key, value);
  }
  if (process.platform !== "win32" || process.arch !== "x64")
    throw new Error("The Windows update canary runs on native Windows x64");
  const artifacts = resolve(options.get("--artifacts") ?? ".generated/windows-update-canary");
  if (existsSync(artifacts)) throw new Error(`The canary needs a fresh directory: ${artifacts}`);
  mkdirSync(artifacts, { recursive: true });
  const localAppData = process.env.LOCALAPPDATA;
  if (!localAppData) throw new Error("LOCALAPPDATA is required");
  const installRoot = join(localAppData, "Programs", "nodex");
  if (existsSync(installRoot)) throw new Error("The canary refuses to replace an installation");
  const maintenanceLog = join(localAppData, "Nodex", "installer-maintenance.log");

  // The feed names the update; the previous Nightly with different pins exercises preparation.
  const feedUrl = windowsUpdateFeedUrls("x64").nightly;
  const feed = await (await fetchOk(feedUrl)).text();
  const latest = selectWindowsUpdate(feed, "x64", "1.0.1");
  if (!latest) throw new Error("The Nightly feed offers no Windows update");
  const toManifest = await readManifest(
    new URL(appComponentManifestName(latest.version, "win32-x64"), latest.url).href,
  );
  if (toManifest.buildVersion !== latest.buildVersion)
    throw new Error("The feed's Component manifest belongs to another build");
  const toOrdinal = appBuildOrdinal(latest.buildVersion)!;
  const candidates = (await nightlyReleases()).filter(({ ordinal }) => ordinal < toOrdinal);
  const requested = options.get("--from");
  let from: Release | undefined;
  let fromManifest: AppComponentManifest | undefined;
  for (const candidate of requested
    ? candidates.filter(({ tag }) => tag === requested)
    : candidates.slice(0, 12)) {
    const manifest = await readManifest(candidate.manifestUrl);
    if (requested || changedPins(manifest, toManifest).length > 0) {
      from = candidate;
      fromManifest = manifest;
      break;
    }
  }
  if (!from && !requested && candidates[0]) {
    from = candidates[0];
    fromManifest = await readManifest(from.manifestUrl);
  }
  if (!from || !fromManifest)
    throw new Error(
      `No published Windows Nightly to update from${requested ? `: ${requested}` : ""}`,
    );
  const expected = changedPins(fromManifest, toManifest);
  const evidence: Record<string, unknown> = {
    from: { tag: from.tag, buildVersion: fromManifest.buildVersion },
    to: { url: latest.url, buildVersion: latest.buildVersion },
    prepared: expected.map(({ id, archive }) => ({ id, sha256: archive.sha256 })),
  };
  const writeEvidence = () =>
    writeFileSync(join(artifacts, "result.json"), `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(
    `Updating ${from.tag} to ${latest.version} (${latest.buildVersion}); prepared: ${
      expected.map(({ id }) => id).join(", ") || "none"
    }`,
  );

  const installer = join(
    mkdtempSync(join(tmpdir(), "nodex-update-canary-installer-")),
    "setup.exe",
  );
  await pipeline(
    Readable.fromWeb((await fetchOk(from.installerUrl)).body as never),
    createWriteStream(installer),
  );

  // A person's default Profile: only it registers the browser extension's native host.
  const profile = join(homedir(), ".nodex");
  if (existsSync(profile)) throw new Error("The canary refuses to reuse an existing Profile");
  mkdirSync(profile);
  // Releases are channel-agnostic bytes: someone following Nightly has chosen it in Settings.
  writeFileSync(join(profile, "config.toml"), '[server]\napp_updates_channel = "nightly"\n');
  const store = appComponentStoreRoot(profile);
  const environment: Record<string, string> = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined &&
        entry[0] !== "NODE_OPTIONS" &&
        entry[0] !== "ELECTRON_RUN_AS_NODE" &&
        entry[0] !== "NODEX_HOME",
    ),
  );
  Object.assign(environment, {
    NODEX_LOG_FILE: "true",
    NODEX_LOG_LEVEL: "debug",
    NODEX_SENTRY_ENABLED: "false",
    NODEX_TELEMETRY_ENABLED: "false",
  });
  const executable = join(installRoot, "Nodex.exe");
  // The installer replaces these files during an update; absence means it has not finished.
  const installedBuildVersion = (): string | null => {
    try {
      return (
        JSON.parse(readFileSync(join(installRoot, "resources/native/app-update.json"), "utf8")) as {
          buildVersion: string;
        }
      ).buildVersion;
    } catch {
      return null;
    }
  };

  let application: ElectronApplication | undefined;
  let computerUseModel: Awaited<ReturnType<typeof startComputerUseModel>> | undefined;
  let hostPid: number | undefined;
  const launch = async (extra: Record<string, string> = {}): Promise<Page> => {
    // A Start menu shortcut starts Nodex in its installation directory.
    application = await _electron.launch({
      executablePath: executable,
      cwd: installRoot,
      env: { ...environment, ...extra },
      timeout: 120_000,
    });
    hostPid = await application.evaluate(() => process.pid);
    const page = await application.firstWindow({ timeout: 120_000 });
    await page.waitForFunction(() => Boolean(window.api), undefined, { timeout: 120_000 });
    return page;
  };
  // End only Main, as a crash would: an orderly quit would install a downloaded update.
  const stopDesktop = async (): Promise<void> => {
    const pid = hostPid;
    application = undefined;
    hostPid = undefined;
    if (pid === undefined) return;
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      return;
    }
    const deadline = Date.now() + 15_000;
    while (isRunning(pid) && Date.now() < deadline) await delay(100);
  };
  // Main registers its handlers while it starts; the first window can load before them.
  const invoke = async <T>(page: Page, channel: string, ...args: unknown[]): Promise<T> => {
    const deadline = Date.now() + 120_000;
    for (;;) {
      try {
        return (await page.evaluate(
          ([name, values]) => window.api!.invoke(name as never, ...(values as never[])),
          [channel, args] as const,
        )) as T;
      } catch (error) {
        if (!String(error).includes("No handler registered") || Date.now() >= deadline) throw error;
        await delay(500);
      }
    }
  };
  const readComponents = (page: Page) => invoke<AppComponentsState>(page, "app-components:read");
  const readUpdate = (page: Page) => invoke<AppUpdateStatus>(page, "app:update:status");
  const waitForComponents = async (
    page: Page,
    pins: AppComponentManifest["components"],
  ): Promise<AppComponentsState> => {
    const deadline = Date.now() + componentTimeoutMs;
    for (;;) {
      const state = await readComponents(page);
      if (
        pins.every(({ id, archive }) =>
          state.components.some(
            (component) =>
              component.id === id &&
              component.downloadBytes === archive.size &&
              component.installation.status === "installed",
          ),
        )
      )
        return state;
      if (Date.now() >= deadline)
        throw new Error(`Components did not install: ${JSON.stringify(state.components)}`);
      await delay(1_000);
    }
  };
  const preparedRoot = (id: AppComponentId, sha256: string) => join(store, id, sha256);

  try {
    await runInstaller(installer, ["/S", "/currentuser"], { timeout: installerTimeoutMs });
    if (installedBuildVersion() !== fromManifest.buildVersion)
      throw new Error("The installed Nightly differs from its Component manifest");

    // First start: install every Component this Nightly offers.
    let page = await launch();
    for (const id of ["codex", "claude-code"] as const)
      await invoke(page, "app-components:request", id);
    await waitForComponents(page, fromManifest.components);
    await stopDesktop();

    // Second start: with every Component installed, the startup check prepares the update.
    page = await launch();
    const updateDeadline = Date.now() + componentTimeoutMs;
    for (;;) {
      const status = await readUpdate(page);
      if (status.channel !== "nightly") throw new Error(`Nightly follows ${status.channel}`);
      if (status.status === "downloaded") {
        if (!status.availableVersion?.includes(latest.version))
          throw new Error(`Downloaded ${status.availableVersion}, not ${latest.version}`);
        break;
      }
      if (status.status === "error") throw new Error(`Update failed: ${status.message}`);
      if (status.status === "idle" || status.status === "upToDate")
        await invoke(page, "app:update:check");
      if (Date.now() >= updateDeadline)
        throw new Error(`Update stalled: ${JSON.stringify(status)}`);
      await delay(1_000);
    }
    // Codex keeps its verified archive for the next build to finish; others install complete.
    const isPrepared = ({ id, archive }: (typeof expected)[number]): boolean =>
      id === "codex"
        ? existsSync(join(store, "downloads", `${archive.sha256}.part`)) &&
          statSync(join(store, "downloads", `${archive.sha256}.part`)).size === archive.size
        : existsSync(join(preparedRoot(id, archive.sha256), ".installed-size"));
    for (;;) {
      if (expected.every(isPrepared)) break;
      if (Date.now() >= updateDeadline)
        throw new Error(
          `Prepared ${
            expected
              .filter(isPrepared)
              .map(({ id }) => id)
              .join(", ") || "nothing"
          } before the update`,
        );
      await delay(1_000);
    }
    const next = join(store, "next.json");
    const record = existsSync(next)
      ? (JSON.parse(readFileSync(next, "utf8")) as { buildVersion: string; components: unknown[] })
      : null;
    if (
      expected.length > 0 &&
      (record?.buildVersion !== latest.buildVersion || record.components.length !== expected.length)
    )
      throw new Error(`The next-build record does not name the update: ${JSON.stringify(record)}`);
    evidence.next = record;

    // Every Component source is unreachable from here on: what the update needs, it prepared.
    blockHosts(componentHosts(expected));

    // The app's own Restart to Update hands over to the installer and relaunches.
    rmSync(maintenanceLog, { force: true });
    const updateStarted = Date.now();
    await invoke(page, "app:update:install");
    const previousHost = hostPid!;
    application = undefined;
    hostPid = undefined;
    const handoffDeadline = Date.now() + installerTimeoutMs;
    while (
      (isRunning(previousHost) ||
        installedBuildVersion() !== latest.buildVersion ||
        installedHosts(installRoot).length === 0) &&
      Date.now() < handoffDeadline
    )
      await delay(500);
    if (existsSync(maintenanceLog))
      writeFileSync(join(artifacts, "maintenance-update.log"), readFileSync(maintenanceLog));
    if (installedBuildVersion() !== latest.buildVersion || installedHosts(installRoot).length !== 1)
      throw new Error("The update did not install and relaunch exactly one updated Desktop");
    evidence.handoff = { elapsedMs: Date.now() - updateStarted };
    for (const pid of installedHosts(installRoot)) process.kill(pid, "SIGKILL");
    await delay(2_000);

    // The updated build installs what was prepared, with the Component sources unreachable.
    const model = await startComputerUseModel(`NODEX_CANARY_${latest.buildVersion}`);
    computerUseModel = model;
    page = await launch(model.environment);
    const after = await waitForComponents(page, toManifest.components);
    const partials = existsSync(join(store, "downloads"))
      ? readdirSync(join(store, "downloads")).filter((name) => name.endsWith(".part"))
      : [];
    if (partials.length)
      throw new Error(`Downloads remain after the update: ${partials.join(", ")}`);
    evidence.components = after.components.map(({ id, installation }) => ({
      id,
      status: installation.status,
    }));

    // Desktop Tools registers the browser extension's native host for Chrome and Edge from the
    // updated Component, withdraws it when turned off and registers it again when turned on.
    const awaitRegistration = async (present: boolean): Promise<(string | null)[]> => {
      const deadline = Date.now() + 120_000;
      for (;;) {
        const hosts = nativeHosts();
        if (hosts.every((host) => (host !== null) === present)) return hosts;
        if (Date.now() >= deadline)
          throw new Error(
            `Browser native hosts are ${JSON.stringify(hosts)}, expected ${present ? "registered" : "withdrawn"}`,
          );
        await delay(1_000);
      }
    };
    const registered = await awaitRegistration(true);
    await invoke(page, "app-components:set-enabled", { id: "desktop-tools", enabled: false });
    await awaitRegistration(false);
    await invoke(page, "app-components:set-enabled", { id: "desktop-tools", enabled: true });
    evidence.nativeHosts = { registered, restored: await awaitRegistration(true) };
    evidence.computerUse = await verifyComputerUse({
      page,
      invoke,
      model,
      artifacts,
    });
    evidence.completed = true;
    await stopDesktop();
  } catch (error) {
    evidence.failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
    throw error;
  } finally {
    restoreHosts();
    await stopDesktop().catch(() => undefined);
    await computerUseModel?.close();
    writeEvidence();
    const uninstaller = join(installRoot, "Uninstall Nodex.exe");
    if (existsSync(uninstaller))
      await runInstaller(uninstaller, ["/S", "/currentuser"], {
        timeout: installerTimeoutMs,
      }).catch((error: unknown) => console.error(error));
    const logs = join(profile, "logs");
    if (existsSync(logs))
      for (const name of readdirSync(logs).filter((entry) => entry.endsWith(".log")))
        // Core outlives a crashed desktop and locks the log it writes, which Windows then
        // refuses to read. The update's own result stands without that file.
        try {
          writeFileSync(join(artifacts, name), readFileSync(join(logs, name)));
        } catch (error) {
          console.error(`Left out ${name}:`, error);
        }
  }
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const hostsFile = join(
  process.env.SystemRoot ?? "C:\\Windows",
  "System32",
  "drivers",
  "etc",
  "hosts",
);
const blockMarker = "# nodex-update-canary";
let originalHosts: string | undefined;

/** Hosts that serve these Components' archives, including GitHub's download redirects. */
function componentHosts(components: readonly { archive: { url: string } }[]): string[] {
  const hosts = new Set<string>();
  for (const { archive } of components) {
    hosts.add(new URL(archive.url).host);
    const mirror = runtimeMirrorUrl(archive.url);
    if (mirror) hosts.add(new URL(mirror).host);
  }
  if (hosts.has("github.com"))
    for (const host of ["objects.githubusercontent.com", "release-assets.githubusercontent.com"])
      hosts.add(host);
  return [...hosts];
}

function blockHosts(hosts: readonly string[]): void {
  if (!hosts.length) return;
  originalHosts ??= readFileSync(hostsFile, "utf8");
  writeFileSync(
    hostsFile,
    `${originalHosts}\n${hosts.map((host) => `0.0.0.0 ${host} ${blockMarker}`).join("\n")}\n`,
  );
  execFileSync("ipconfig.exe", ["/flushdns"], { stdio: "ignore", windowsHide: true });
}

function restoreHosts(): void {
  if (originalHosts === undefined) return;
  writeFileSync(hostsFile, originalHosts);
  originalHosts = undefined;
  execFileSync("ipconfig.exe", ["/flushdns"], { stdio: "ignore", windowsHide: true });
}

/** The native host executable each browser would start for the extension, if registered. */
function nativeHosts(): (string | null)[] {
  return ["Google\\Chrome", "Microsoft\\Edge"].map((browser) => {
    let output: string;
    try {
      output = execFileSync(
        "reg.exe",
        [
          "query",
          `HKCU\\Software\\${browser}\\NativeMessagingHosts\\${CHROME_NATIVE_HOST_NAME}`,
          "/ve",
          "/reg:32",
        ],
        { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
      );
    } catch {
      return null;
    }
    const manifest = /REG_(?:EXPAND_)?SZ\s+(.+)$/mu.exec(output)?.[1]?.trim();
    if (!manifest || !existsSync(manifest)) return null;
    const host = (JSON.parse(readFileSync(manifest, "utf8")) as { path?: string }).path;
    return host && existsSync(host) ? host : null;
  });
}

/** Desktop hosts started from the installation, excluding Chromium helpers. */
function installedHosts(installRoot: string): number[] {
  const output = execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      'Get-CimInstance Win32_Process -Filter "Name = \'Nodex.exe\'" | ForEach-Object { "$($_.ProcessId)`t$($_.ExecutablePath)`t$($_.CommandLine)" }',
    ],
    { encoding: "utf8", timeout: 60_000, windowsHide: true },
  );
  const executable = join(installRoot, "Nodex.exe").toLowerCase();
  return output
    .split(/\r?\n/u)
    .map((line) => line.split("\t"))
    .filter(
      ([pid, path, command]) =>
        pid && path?.toLowerCase() === executable && !/--type=/u.test(command ?? ""),
    )
    .map(([pid]) => Number(pid));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  void main()
    .catch((error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
      process.exitCode = 1;
    })
    // The scripted model and Playwright can leave handles that would keep the job running.
    .finally(() => process.exit());
