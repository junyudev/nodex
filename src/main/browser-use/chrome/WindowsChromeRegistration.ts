import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type {
  NativeMessagingKey,
  RegistrationReceipt,
  RegistryValue,
} from "../../platform/node/WindowsDesktopTools";
import type { ChromeControlSettingsAction } from "../../../shared/chrome-control-settings";
import { writeJsonAtomically } from "./ChromeNativeHostInstaller";
import type { WindowsChromeFileSecurity } from "./WindowsChromeNativeHost";

const stateDirectory = "chrome-control/windows";
const journalFile = "registration-v1.json";
const manifestDirectory = "native-messaging";
const registryValue = z.object({
  kind: z.number().int().min(0).max(0xffffffff),
  dataHex: z
    .string()
    .max(131072)
    .regex(/^(?:[0-9a-f]{2})*$/u),
});
const receipt = z.object({
  key: z.object({ browser: z.enum(["chrome", "edge"]), view: z.literal("x86"), host: z.string() }),
  installed: registryValue,
  previous: registryValue.nullable(),
  createdKey: z.boolean(),
});
const journal = z.object({
  installationDirectory: z.string().optional(),
  enabled: z.boolean(),
  receipts: z.array(receipt).max(2),
});
const hostManifest = z.object({ name: z.string(), path: z.string() });
const maxManifestBytes = 16_384;

export interface WindowsChromeRegistryPort {
  readonly readRegistration: (key: NativeMessagingKey) => Promise<RegistryValue | null>;
  readonly writeRegistration: (
    key: NativeMessagingKey,
    expected: RegistryValue | null,
    manifest: string,
  ) => Promise<RegistrationReceipt>;
  readonly restoreRegistration: (
    key: NativeMessagingKey,
    receipt: RegistrationReceipt,
  ) => Promise<boolean>;
}

export type WindowsChromeRegistrationState =
  | { status: "usable"; canGiveBack: boolean }
  | { status: "disabled" }
  | {
      status: "registration-in-use";
      owner: "app" | "profile";
      manifestPaths: readonly string[];
      takeoverToken: string | null;
      canGiveBack: boolean;
    };

type ChromeRegistrationKey = z.infer<typeof receipt>["key"];

type RegistrationDecision = { readonly key: ChromeRegistrationKey } & (
  | { readonly kind: "claim"; readonly value: RegistryValue | null }
  | { readonly kind: "shared"; readonly hostPath: string }
  | { readonly kind: "blocked"; readonly value: RegistryValue; readonly manifest: string | null }
);

type BlockedRegistration = Extract<RegistrationDecision, { kind: "blocked" }>;

interface RegistrationInstall {
  readonly verifyForeignHost: (candidate: string) => Promise<void>;
  readonly prepare: (
    target: string,
    repair: boolean,
  ) => Promise<(sharedHostPaths: readonly string[]) => Promise<void>>;
}

export const windowsChromeStatePath = (runtimeStateHome: string) =>
  path.join(runtimeStateHome, stateDirectory);

const registryPathValue = (manifest: string): RegistryValue => ({
  kind: 1,
  dataHex: Buffer.from(`${manifest}\0`, "utf16le").toString("hex"),
});

const sameValue = (left: RegistryValue | null, right: RegistryValue | null) =>
  left === right || (left?.kind === right?.kind && left?.dataHex === right?.dataHex);

function manifestPath(value: RegistryValue): string | null {
  if ((value.kind !== 1 && value.kind !== 2) || value.dataHex.length % 4 !== 0) return null;
  const decoded = Buffer.from(value.dataHex, "hex").toString("utf16le").replace(/\0$/u, "");
  if (decoded.includes("\0") || !decoded || decoded.length > 1024) return null;
  return decoded;
}

const samePath = (left: string, right: string) =>
  path.win32.normalize(left).toLowerCase() === path.win32.normalize(right).toLowerCase();

async function statIfPresent(file: string) {
  try {
    return await fs.lstat(file);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
}

function isAbsoluteFilePath(file: string): boolean {
  return (
    !file.includes("\0") &&
    path.isAbsolute(file) &&
    (process.platform !== "win32" || /^(?:\\\\\?\\)?[a-z]:[\\/]/iu.test(file))
  );
}

async function readRegisteredHost(
  manifest: string,
  host: string,
  security: WindowsChromeFileSecurity,
): Promise<string | null> {
  const entry = await statIfPresent(manifest);
  if (!entry) return null;
  if (!entry.isFile() || entry.size > maxManifestBytes)
    throw new Error("Invalid browser native messaging manifest");
  await security.verify(manifest);
  const file = await fs.open(manifest, "r");
  try {
    const stats = await file.stat();
    if (!stats.isFile() || stats.size > maxManifestBytes)
      throw new Error("Invalid browser native messaging manifest");
    const bytes = Buffer.alloc(maxManifestBytes + 1);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== stats.size) throw new Error("Browser native messaging manifest changed");
    const parsed = hostManifest.parse(JSON.parse(bytes.toString("utf8", 0, bytesRead)));
    if (parsed.name !== host || !isAbsoluteFilePath(parsed.path))
      throw new Error("Invalid browser native messaging host");
    return parsed.path;
  } finally {
    await file.close();
  }
}

/** Chrome and Edge each expose one shared HKCU view. */
export function createWindowsChromeRegistration(options: {
  readonly statePath: string;
  readonly host: string;
  readonly installationDirectory?: string;
  readonly browsers: readonly ("chrome" | "edge")[];
  readonly security: WindowsChromeFileSecurity;
  readonly registry: WindowsChromeRegistryPort;
  readonly releaseResources?: () => Promise<void>;
}) {
  const { host, registry, security, statePath } = options;
  const target = path.join(statePath, manifestDirectory, `${host}.json`);
  const profileSuffix = path.win32.join(
    "chrome-control",
    "windows",
    manifestDirectory,
    `${host}.json`,
  );
  const installed = registryPathValue(target);
  const keys = [...new Set(options.browsers)]
    .sort()
    .map((browser) => ({ browser, view: "x86", host }) as const);
  const journalPath = path.join(statePath, journalFile);
  const save = async (state: z.infer<typeof journal>) => {
    await security.ensureDirectory(statePath);
    await writeJsonAtomically(
      journalPath,
      { ...state, installationDirectory: options.installationDirectory },
      0o600,
      true,
    );
  };
  let approved: { token: string; blocked: readonly BlockedRegistration[] } | null = null;

  const readState = async (): Promise<z.infer<typeof journal>> => {
    try {
      await fs.lstat(journalPath);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        return { enabled: true, receipts: [] };
      }
      throw error;
    }
    await security.verify(statePath);
    await security.verify(journalPath);
    const stats = await fs.stat(journalPath);
    if (!stats.isFile() || stats.size > 600_000)
      throw new Error("Invalid browser registration journal");
    const state = journal.parse(JSON.parse(await fs.readFile(journalPath, "utf8")));
    if (
      state.receipts.some(
        (entry) =>
          entry.key.host !== host ||
          !keys.some(({ browser }) => browser === entry.key.browser) ||
          !sameValue(entry.installed, installed),
      ) ||
      new Set(state.receipts.map(({ key }) => key.browser)).size !== state.receipts.length
    ) {
      throw new Error("Browser registration receipt belongs to a different Profile or host");
    }
    if (
      state.receipts.length > 0 &&
      state.installationDirectory !== undefined &&
      !samePath(state.installationDirectory, options.installationDirectory ?? "")
    ) {
      // Maintenance may have already given back every value. Only a still-live
      // receipt reserves this Profile for its original installation.
      const owned = await Promise.all(
        state.receipts.map(async (entry) =>
          sameValue(await registry.readRegistration(entry.key), entry.installed),
        ),
      );
      if (owned.some(Boolean))
        throw new Error("Browser registration receipts belong to a different installation");
      return { enabled: state.enabled, receipts: [] };
    }
    return state;
  };

  const classify = async (
    key: ChromeRegistrationKey,
    value: RegistryValue | null,
    verifyForeignHost: RegistrationInstall["verifyForeignHost"],
  ): Promise<RegistrationDecision> => {
    if (!value || sameValue(value, installed)) return { key, kind: "claim", value };
    const manifest = manifestPath(value);
    const blocked = { key, kind: "blocked", value, manifest } as const;
    if (!manifest || !isAbsoluteFilePath(manifest)) return blocked;
    if (value.kind === 2 && /%[^%]+%/u.test(manifest)) return blocked;

    try {
      const hostPath = await readRegisteredHost(manifest, host, security);
      const hostStats = hostPath && (await statIfPresent(hostPath));
      if (!hostPath || !hostStats) return { key, kind: "claim", value };
      if (!hostStats.isFile()) return blocked;
      await verifyForeignHost(hostPath);
      return { key, kind: "shared", hostPath };
    } catch {
      return blocked;
    }
  };

  const matchesApproval = (blocked: readonly BlockedRegistration[]) =>
    approved?.blocked.length === blocked.length &&
    approved.blocked.every(
      (entry, index) =>
        entry.key.browser === blocked[index]?.key.browser &&
        sameValue(entry.value, blocked[index]?.value ?? null),
    );

  const release = async (receipts: readonly RegistrationReceipt[], enabled: boolean) => {
    for (const entry of [...receipts].reverse()) {
      // The native compare-and-restore transaction skips a registration replaced elsewhere.
      await registry.restoreRegistration(entry.key, entry);
    }
    await options.releaseResources?.();
    if (receipts.length > 0) await save({ enabled, receipts: [] });
    approved = null;
  };

  const reconcileOnce = async (
    state: z.infer<typeof journal>,
    install: RegistrationInstall,
    action?: ChromeControlSettingsAction,
  ): Promise<WindowsChromeRegistrationState | null> => {
    const values = await Promise.all(keys.map(registry.readRegistration));
    const decisions = await Promise.all(
      keys.map((key, index) => classify(key, values[index] ?? null, install.verifyForeignHost)),
    );
    // A receipt for a value that was replaced must never restore a historical owner.
    let receipts = state.receipts.filter((entry) =>
      sameValue(
        values[keys.findIndex(({ browser }) => browser === entry.key.browser)] ?? null,
        installed,
      ),
    );
    if (receipts.length !== state.receipts.length) await save({ enabled: true, receipts });

    const blocked = decisions.filter((decision) => decision.kind === "blocked");
    const manifestPaths = [...new Set(blocked.flatMap(({ manifest }) => manifest ?? []))];
    const otherProfile = manifestPaths.some((candidate) =>
      path.win32.normalize(candidate).toLowerCase().endsWith(`\\${profileSuffix.toLowerCase()}`),
    );
    const matchingApproval = !otherProfile && matchesApproval(blocked) ? approved : null;
    const confirmed =
      !otherProfile && action?.kind === "takeover" && action.token === matchingApproval?.token;
    if (blocked.length > 0 && !confirmed) {
      approved = otherProfile ? null : (matchingApproval ?? { token: randomUUID(), blocked });
      return {
        status: "registration-in-use",
        owner: otherProfile ? "profile" : "app",
        manifestPaths,
        takeoverToken: approved?.token ?? null,
        canGiveBack: receipts.some(({ previous }) => previous !== null),
      };
    }

    const publish = await install.prepare(target, action?.kind === "repair");
    for (const decision of decisions) {
      if (decision.kind === "shared") continue;
      const { key, value: previous } = decision;
      if (sameValue(previous, installed)) {
        if (!receipts.some((entry) => entry.key.browser === key.browser)) {
          receipts.push({ key, installed, previous: null, createdKey: false });
          await save({ enabled: true, receipts });
        }
        continue;
      }

      // Write the undo data before entering the native transaction. If Main exits
      // before the native receipt returns, restoration can still undo the value.
      const pending = { key, installed, previous, createdKey: false };
      await save({ enabled: true, receipts: [...receipts, pending] });
      if (previous) {
        const latest = await classify(key, previous, install.verifyForeignHost);
        if (latest.kind !== decision.kind) return null;
      }
      const committed = await registry
        .writeRegistration(key, previous, target)
        .catch(async (error) => {
          // A concurrent claim may now be shareable. Reconcile the latest values.
          if (sameValue(await registry.readRegistration(key), previous)) throw error;
          return null;
        });
      if (!committed) return null;
      receipts = [...receipts, { ...pending, createdKey: committed.createdKey }];
      await save({ enabled: true, receipts });
    }
    const sharedHostPaths = decisions.flatMap((decision) =>
      decision.kind === "shared" ? [decision.hostPath] : [],
    );
    await publish(sharedHostPaths);
    approved = null;
    return { status: "usable", canGiveBack: receipts.some(({ previous }) => previous !== null) };
  };

  const reconcile = async (
    install: RegistrationInstall,
    action?: ChromeControlSettingsAction,
  ): Promise<WindowsChromeRegistrationState> => {
    const state = await readState();
    if (action?.kind === "disable" || (!state.enabled && action?.kind !== "enable")) {
      if (state.enabled) await save({ ...state, enabled: false });
      await release(state.receipts, false);
      return { status: "disabled" };
    }
    if (!state.enabled) await save({ ...state, enabled: true });

    let current = state;
    for (let attempt = 0; attempt <= keys.length; attempt += 1) {
      const reconciled = await reconcileOnce(current, install, action);
      if (reconciled) return reconciled;
      current = await readState();
    }
    throw new Error("Browser registration changed during installation");
  };

  return {
    reconcile,
    release: async () => {
      const { receipts, enabled } = await readState();
      await release(receipts, enabled);
    },
  };
}
