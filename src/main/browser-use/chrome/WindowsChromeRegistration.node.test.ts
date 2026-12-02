import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import type { RegistryValue } from "../../platform/node/WindowsDesktopTools";
import {
  createWindowsChromeRegistration,
  windowsChromeStatePath,
  type WindowsChromeRegistrationState,
} from "./WindowsChromeRegistration";
import { TEST_CHROME_HOST_NAME } from "./chrome-test-fixture";

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "nodex-browser-registration-"));
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

const value = (manifest: string): RegistryValue => ({
  kind: 1,
  dataHex: Buffer.from(manifest + "\0", "utf16le").toString("hex"),
});

async function writeManifest(manifest: string, image: string, name = TEST_CHROME_HOST_NAME) {
  await fs.mkdir(path.dirname(manifest), { recursive: true });
  await fs.writeFile(manifest, JSON.stringify({ name, path: image }));
}

function setup() {
  const values = new Map<string, RegistryValue>();
  const profile = (name: string) =>
    createWindowsChromeRegistration({
      statePath: windowsChromeStatePath(path.join(root, name)),
      host: TEST_CHROME_HOST_NAME,
      browsers: ["chrome", "edge"],
      security: {
        verify: async () => {},
        ensureDirectory: async (directory) => {
          await fs.mkdir(directory, { recursive: true });
        },
      },
      registry: {
        readRegistration: async ({ browser }) => values.get(browser) ?? null,
        writeRegistration: async (key, expected, target) => {
          if (JSON.stringify(values.get(key.browser) ?? null) !== JSON.stringify(expected)) {
            throw new Error("Registry changed");
          }
          const installed = value(target);
          values.set(key.browser, installed);
          return { key, installed, previous: expected, createdKey: expected === null };
        },
        restoreRegistration: async ({ browser }, receipt) => {
          if (values.get(browser)?.dataHex !== receipt.installed.dataHex) return false;
          if (receipt.previous) values.set(browser, receipt.previous);
          else values.delete(browser);
          return true;
        },
      },
    });
  return { profile, values };
}

const install = {
  verifyForeignHost: async (image: string) => {
    if ((await fs.readFile(image, "utf8")) !== "trusted") throw new Error("Unknown publisher");
  },
  prepare: async (target: string) => {
    const image = path.join(path.dirname(target), "extension-host.exe");
    await writeManifest(target, image);
    await fs.writeFile(image, "trusted");
    return async () => {};
  },
};

async function foreignManifest(name: string, signature: "trusted" | "untrusted") {
  const manifest = path.join(root, name, "manifest.json");
  const image = path.join(root, name, "foreign.exe");
  await writeManifest(manifest, image);
  await fs.writeFile(image, signature);
  return manifest;
}

function takeoverToken(state: WindowsChromeRegistrationState) {
  if (state.status === "registration-in-use" && state.takeoverToken) return state.takeoverToken;
  throw new Error("Missing takeover token");
}

test("scopes takeover to the displayed blocked keys and restores the previous owner across relaunch", async () => {
  const { profile, values } = setup();
  const first = await foreignManifest("first", "untrusted");
  const replacement = await foreignManifest("replacement", "untrusted");
  const shared = await foreignManifest("shared", "trusted");
  values.set("chrome", value(first));
  const nodex = profile("one");
  const observed = await nodex.reconcile(install);
  expect(observed).toMatchObject({
    status: "registration-in-use",
    owner: "app",
    manifestPaths: [first],
  });
  expect(values.get("chrome")).toEqual(value(first));
  expect(values.has("edge")).toBe(false);

  values.set("chrome", value(replacement));
  const changed = await nodex.reconcile(install, {
    kind: "takeover",
    token: takeoverToken(observed),
  });
  expect(changed).toMatchObject({ status: "registration-in-use", manifestPaths: [replacement] });

  // The free key became shared without changing the registration the user approved.
  values.set("edge", value(shared));
  const sharedBytes = await fs.readFile(shared);
  expect(
    await nodex.reconcile(install, { kind: "takeover", token: takeoverToken(changed) }),
  ).toEqual({ status: "usable", canGiveBack: true });
  expect(values.get("chrome")).not.toEqual(value(replacement));
  expect(values.get("edge")).toEqual(value(shared));
  expect(await profile("one").reconcile(install, { kind: "repair" })).toEqual({
    status: "usable",
    canGiveBack: true,
  });
  expect(await profile("one").reconcile(install, { kind: "disable" })).toEqual({
    status: "disabled",
  });
  expect(values.get("chrome")).toEqual(value(replacement));
  expect(values.get("edge")).toEqual(value(shared));
  expect(await fs.readFile(shared)).toEqual(sharedBytes);
  expect(await profile("one").reconcile(install)).toEqual({ status: "disabled" });
});

test("shares a trusted Chrome registration and claims a free Edge registration", async () => {
  const { profile, values } = setup();
  const shared = value(await foreignManifest("another app", "trusted"));
  values.set("chrome", shared);

  const nodex = profile("one");
  expect(await nodex.reconcile(install)).toEqual({ status: "usable", canGiveBack: false });
  expect(values.get("chrome")).toEqual(shared);
  expect(values.has("edge")).toBe(true);
  await nodex.release();
  expect(values.get("chrome")).toEqual(shared);
  expect(values.has("edge")).toBe(false);
});

test.each(["manifest", "host"])(
  "claims a dangling registration with a missing %s and gives it back",
  async (missing) => {
    const { profile, values } = setup();
    const manifest = path.join(root, "disappeared.json");
    if (missing === "host") await writeManifest(manifest, path.join(root, "disappeared.exe"));
    const previous = value(manifest);
    values.set("chrome", previous);

    expect(await profile("one").reconcile(install)).toEqual({
      status: "usable",
      canGiveBack: true,
    });
    expect(values.get("chrome")).not.toEqual(previous);
    await profile("one").release();
    expect(values.get("chrome")).toEqual(previous);
    expect(values.has("edge")).toBe(false);
  },
);

test("retains a blocked Profile registration when its manifest names a different native host", async () => {
  const { profile, values } = setup();
  const foreign = path.join(
    windowsChromeStatePath(path.join(root, "owner")),
    "native-messaging",
    TEST_CHROME_HOST_NAME + ".json",
  );
  await writeManifest(foreign, path.join(root, "missing.exe"), "another.host");
  values.set("chrome", value(foreign));
  const second = profile("second");
  expect(await second.reconcile(install)).toMatchObject({
    status: "registration-in-use",
    owner: "profile",
    manifestPaths: [foreign],
    takeoverToken: null,
  });
  expect(
    await second.reconcile(install, {
      kind: "takeover",
      token: "00000000-0000-4000-8000-000000000000",
    }),
  ).toMatchObject({
    status: "registration-in-use",
    owner: "profile",
    takeoverToken: null,
  });
  expect(values.get("chrome")).toEqual(value(foreign));
  expect(values.has("edge")).toBe(false);
});

test("shares another Profile's trusted registrations and skips receipts replaced elsewhere", async () => {
  const { profile, values } = setup();
  const owner = profile("owner");
  await owner.reconcile(install);
  const registered = new Map(values);
  const second = profile("second");
  expect(await second.reconcile(install)).toEqual({ status: "usable", canGiveBack: false });
  await second.release();
  expect(values).toEqual(registered);

  const laterOwner = value(await foreignManifest("later", "trusted"));
  values.set("chrome", laterOwner);
  await owner.reconcile(install, { kind: "disable" });
  expect(values.get("chrome")).toEqual(laterOwner);
  expect(values.has("edge")).toBe(false);
});

test("retries simultaneous first claims and makes both Profiles usable", async () => {
  const { profile, values } = setup();
  const first = profile("first");
  const second = profile("second");
  const results = await Promise.all([first.reconcile(install), second.reconcile(install)]);
  expect(results).toEqual([
    { status: "usable", canGiveBack: false },
    { status: "usable", canGiveBack: false },
  ]);
  expect(values.size).toBe(2);

  await first.release();
  await second.release();
  expect(values.size).toBe(0);
});

test("does not overwrite a dangling registration repaired while preparing an install", async () => {
  const { profile, values } = setup();
  const manifest = path.join(root, "recovered.json");
  const previous = value(manifest);
  values.set("chrome", previous);
  const image = path.join(root, "recovered.exe");
  const state = await profile("one").reconcile({
    ...install,
    prepare: async (target) => {
      await writeManifest(manifest, image);
      await fs.writeFile(image, "untrusted");
      return install.prepare(target);
    },
  });
  expect(state).toMatchObject({ status: "registration-in-use", manifestPaths: [manifest] });
  expect(values.get("chrome")).toEqual(previous);
  expect(values.has("edge")).toBe(false);
});

test("gives back a temporary takeover on exit", async () => {
  const { profile, values } = setup();
  const previous = value(await foreignManifest("previous", "untrusted"));
  values.set("chrome", previous);
  const owner = profile("dev");
  const conflict = await owner.reconcile(install);
  await owner.reconcile(install, { kind: "takeover", token: takeoverToken(conflict) });

  await owner.release();
  expect(values.get("chrome")).toEqual(previous);
  expect(values.has("edge")).toBe(false);
  expect(await profile("dev").reconcile(install)).toMatchObject({
    status: "registration-in-use",
    owner: "app",
  });
});
