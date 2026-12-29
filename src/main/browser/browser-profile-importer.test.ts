import { describe, vi, expect, test, afterEach } from "vite-plus/test";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import { assert, it } from "@effect/vitest";
import { makeBrowserCredentialRuntime } from "./browser-credential-service";
import { BrowserCredentialVault } from "./browser-credential-vault";
import {
  type BrowserProfileHelperRequest,
  BrowserProfileHelperPlatform,
  resolveBrowserProfileHelperExecutable,
} from "./browser-profile-helper-client";
import {
  makeBrowserProfileImportRuntime,
  type BrowserProfileImportRuntimeOptions,
} from "./browser-profile-importer";
import * as TestClock from "effect/testing/TestClock";
import * as BrowserProfileHelperNode from "../platform/node/BrowserProfileHelperNode";
import type { BrowserSidebarTabIdentity } from "../../shared/browser-sidebar";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  makeBrowserPageRuntime,
  type BrowserPageRuntime,
  type BrowserSerializedPage,
} from "./browser-page-store";
import { makeBrowserHistoryRuntime, type BrowserHistoryRuntime } from "./browser-history-store";

describe("browser-profile-importer", () => {
  describe("browser-profile-importer", () => {
    const makeSourceRoot = (source: "atlas" | "chrome") => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), `nodex-${source}-profile-`));
      const profilePath = path.join(root, "Default");
      fs.mkdirSync(profilePath);
      fs.writeFileSync(path.join(profilePath, "Cookies"), "fixture");
      fs.writeFileSync(path.join(profilePath, "Login Data"), "fixture");
      fs.writeFileSync(
        path.join(root, "Local State"),
        JSON.stringify({
          profile: {
            info_cache: {
              Default: {
                name: source === "atlas" ? "Your ChatGPT Atlas" : "Person 1",
                gaia_name: "Example Person",
                user_name: "person@example.com",
              },
            },
          },
        }),
      );
      return { root, profilePath: fs.realpathSync(profilePath) };
    };

    const makeVault = (root: string) =>
      new BrowserCredentialVault({
        filePath: path.join(root, "vault.json"),
        encryption: {
          isAvailable: () => true,
          encryptString: (value) => Buffer.from(`secure:${value}`),
          decryptString: (value) => value.toString().slice("secure:".length),
        },
      });

    const makeCredentials = (vault: BrowserCredentialVault) =>
      makeBrowserCredentialRuntime({
        vault,
        resolveGuest: () => null,
        resolveGuestIdentity: () => null,
        resolveGuestOwner: () => null,
      });

    const withRoots = <A, E, R>(
      run: (root: string) => Effect.Effect<A, E, R>,
    ): Effect.Effect<A, E, R> =>
      Effect.acquireUseRelease(
        Effect.sync(() => fs.mkdtempSync(path.join(os.tmpdir(), "nodex-profile-import-runtime-"))),
        run,
        (root) => Effect.sync(() => fs.rmSync(root, { recursive: true, force: true })),
      );

    it.effect("discovers only concrete Chrome and Atlas profiles with available data", () =>
      withRoots((root) =>
        Effect.scoped(
          Effect.gen(function* () {
            const chrome = makeSourceRoot("chrome");
            const atlas = makeSourceRoot("atlas");
            try {
              const credentials = yield* makeCredentials(makeVault(root));
              const runtime = yield* makeBrowserProfileImportRuntime({
                cookieStore: { get: async () => [], set: async () => undefined },
                credentials,
                helper: { readProfile: () => Effect.die("unused") },
                homeDirectory: root,
                platform: "darwin",
                sourceRoots: { chrome: chrome.root, atlas: atlas.root },
              });
              const profiles = yield* runtime.listProfiles;
              assert.lengthOf(profiles, 2);
              assert.deepInclude(profiles[0], {
                source: "atlas",
                profileName: "Your ChatGPT Atlas",
                profilePath: atlas.profilePath,
                hasCookies: true,
                hasPasswords: true,
              });
              assert.deepInclude(profiles[1], {
                source: "chrome",
                profileName: "Person 1",
                profilePath: chrome.profilePath,
                hasCookies: true,
                hasPasswords: true,
              });
            } finally {
              fs.rmSync(chrome.root, { recursive: true, force: true });
              fs.rmSync(atlas.root, { recursive: true, force: true });
            }
          }),
        ),
      ),
    );

    it.effect("imports cookies and passwords through their unique authorities", () =>
      withRoots((root) =>
        Effect.scoped(
          Effect.gen(function* () {
            const chrome = makeSourceRoot("chrome");
            try {
              const vault = makeVault(root);
              const credentials = yield* makeCredentials(vault);
              const setCookie = vi.fn(
                async (
                  _details: Parameters<BrowserProfileImportRuntimeOptions["cookieStore"]["set"]>[0],
                ) => undefined,
              );
              const readProfile = vi.fn((_request: BrowserProfileHelperRequest) =>
                Effect.succeed({
                  schemaVersion: 1 as const,
                  ok: true,
                  cookies: [
                    {
                      domain: ".example.com",
                      name: "session",
                      value: "cookie-secret",
                      path: "/",
                      secure: true,
                      httpOnly: true,
                      expirationDate: 2_000_000_000,
                      sameSite: "lax" as const,
                    },
                  ],
                  credentials: [
                    {
                      origin: "https://example.com",
                      username: "person",
                      password: "password-secret",
                    },
                  ],
                  cookieFailures: 0,
                  passwordFailures: 0,
                  errorCode: null,
                }),
              );
              const runtime = yield* makeBrowserProfileImportRuntime({
                cookieStore: { get: async () => [], set: setCookie },
                credentials,
                helper: { readProfile },
                homeDirectory: root,
                platform: "darwin",
                sourceRoots: { chrome: chrome.root, atlas: "/missing" },
                now: () => 1_800_000_000_000,
              });

              const result = yield* runtime.importProfile({
                source: "chrome",
                profilePath: chrome.profilePath,
                importCookies: true,
                importPasswords: true,
                cookieDomainAllowlist: ["example.com"],
              });
              assert.deepInclude(readProfile.mock.calls[0]?.[0], {
                cookieDomainAllowlist: ["example.com"],
              });
              assert.deepInclude(setCookie.mock.calls[0]?.[0], {
                url: "https://example.com/",
                value: "cookie-secret",
              });
              assert.lengthOf(vault.listForOrigin("https://example.com"), 1);
              assert.deepInclude(result.cookies, { imported: 1, status: "success" });
              assert.deepInclude(result.passwords, { imported: 1, status: "success" });
              assert.deepEqual(fs.readdirSync(chrome.root), ["Default", "Local State"]);
            } finally {
              fs.rmSync(chrome.root, { recursive: true, force: true });
            }
          }),
        ),
      ),
    );

    it.effect("serializes imports before starting the profile helper", () =>
      withRoots((root) =>
        Effect.scoped(
          Effect.gen(function* () {
            const chrome = makeSourceRoot("chrome");
            try {
              const firstEntered = yield* Deferred.make<void>();
              const releaseFirst = yield* Deferred.make<void>();
              const credentials = yield* makeCredentials(makeVault(root));
              let calls = 0;
              let active = 0;
              let maxActive = 0;
              const response = {
                schemaVersion: 1 as const,
                ok: true,
                cookies: [],
                credentials: [],
                cookieFailures: 0,
                passwordFailures: 0,
                errorCode: null,
              };
              const runtime = yield* makeBrowserProfileImportRuntime({
                cookieStore: { get: async () => [], set: async () => undefined },
                credentials,
                helper: {
                  readProfile: () =>
                    Effect.acquireUseRelease(
                      Effect.sync(() => {
                        calls += 1;
                        active += 1;
                        maxActive = Math.max(maxActive, active);
                        return calls;
                      }),
                      (call) =>
                        call === 1
                          ? Deferred.succeed(firstEntered, undefined).pipe(
                              Effect.andThen(Deferred.await(releaseFirst)),
                              Effect.as(response),
                            )
                          : Effect.succeed(response),
                      () => Effect.sync(() => void (active -= 1)),
                    ),
                },
                homeDirectory: root,
                platform: "darwin",
                sourceRoots: { chrome: chrome.root, atlas: "/missing" },
              });
              const input = {
                source: "chrome" as const,
                profilePath: chrome.profilePath,
                importCookies: true,
                importPasswords: false,
              };
              const first = yield* Effect.forkChild(runtime.importProfile(input), {
                startImmediately: true,
              });
              yield* Deferred.await(firstEntered);
              const second = yield* Effect.forkChild(runtime.importProfile(input), {
                startImmediately: true,
              });
              yield* Effect.yieldNow;
              assert.strictEqual(calls, 1);
              assert.strictEqual(maxActive, 1);

              yield* Deferred.succeed(releaseFirst, undefined);
              yield* Effect.all([Fiber.join(first), Fiber.join(second)]);
              assert.strictEqual(calls, 2);
              assert.strictEqual(maxActive, 1);
            } finally {
              fs.rmSync(chrome.root, { recursive: true, force: true });
            }
          }),
        ),
      ),
    );

    it.effect("refuses live or renderer-substituted profiles before invoking the helper", () =>
      withRoots((root) =>
        Effect.scoped(
          Effect.gen(function* () {
            const chrome = makeSourceRoot("chrome");
            try {
              fs.symlinkSync("host-42", path.join(chrome.root, "SingletonLock"));
              const credentials = yield* makeCredentials(makeVault(root));
              const readProfile = vi.fn((_request: BrowserProfileHelperRequest) =>
                Effect.die("unused"),
              );
              const runtime = yield* makeBrowserProfileImportRuntime({
                cookieStore: { get: async () => [], set: async () => undefined },
                credentials,
                helper: { readProfile },
                homeDirectory: root,
                platform: "darwin",
                sourceRoots: { chrome: chrome.root, atlas: "/missing" },
                isProcessAlive: (pid) => pid === 42,
              });

              const liveError = yield* runtime
                .importProfile({
                  source: "chrome",
                  profilePath: chrome.profilePath,
                  importCookies: true,
                  importPasswords: false,
                })
                .pipe(Effect.flip);
              assert.include(String(liveError.cause), "Close Google Chrome");

              fs.unlinkSync(path.join(chrome.root, "SingletonLock"));
              const pathError = yield* runtime
                .importProfile({
                  source: "chrome",
                  profilePath: path.join(chrome.root, "..", "other"),
                  importCookies: true,
                  importPasswords: false,
                })
                .pipe(Effect.flip);
              assert.include(String(pathError.cause), "no longer importable");
              assert.lengthOf(readProfile.mock.calls, 0);
            } finally {
              fs.rmSync(chrome.root, { recursive: true, force: true });
            }
          }),
        ),
      ),
    );
  });

  describe("browser-profile-helper-client", () => {
    describe("resolveBrowserProfileHelperExecutable", () => {
      test("resolves explicit, packaged, and development executables", () => {
        expect(
          resolveBrowserProfileHelperExecutable({
            environment: {
              NODEX_BROWSER_PROFILE_HELPER_EXECUTABLE: "/opt/nodex/bin/profile-helper",
            },
            isPackaged: false,
            repositoryRoot: "/work/nodex",
            resourcesPath: "/electron/resources",
          }),
        ).toBe(path.normalize("/opt/nodex/bin/profile-helper"));
        expect(
          resolveBrowserProfileHelperExecutable({
            environment: {},
            isPackaged: true,
            repositoryRoot: "/work/nodex",
            resourcesPath: "/Applications/Nodex.app/Contents/Resources",
          }),
        ).toBe(
          path.join(
            "/Applications/Nodex.app/Contents/Resources",
            "bin",
            "nodex-browser-profile-helper",
          ),
        );
        expect(
          resolveBrowserProfileHelperExecutable({
            environment: {},
            isPackaged: false,
            repositoryRoot: "/work/nodex",
            resourcesPath: "/electron/resources",
          }),
        ).toBe(path.join("/work/nodex", "target/debug/nodex-browser-profile-helper"));
      });

      test("rejects a relative executable override", () => {
        expect(() =>
          resolveBrowserProfileHelperExecutable({
            environment: {
              NODEX_BROWSER_PROFILE_HELPER_EXECUTABLE: "target/release/profile-helper",
            },
            isPackaged: false,
            repositoryRoot: "/work/nodex",
            resourcesPath: "/electron/resources",
          }),
        ).toThrow("NODEX_BROWSER_PROFILE_HELPER_EXECUTABLE must be absolute");
      });
    });

    it.layer(BrowserProfileHelperNode.nodeLive)("Browser Profile helper runtime", (it) => {
      // The shipped Browser Profile helper is macOS-only; Windows child lifetime is covered by NodeChildProcessSpawner.
      it.effect.skipIf(process.platform === "win32")(
        "kills the scoped helper child when its Effect deadline expires",
        () =>
          Effect.acquireUseRelease(
            Effect.sync(() => fs.mkdtempSync(path.join(os.tmpdir(), "nodex-profile-helper-test-"))),
            (root) =>
              Effect.gen(function* () {
                const pidPath = path.join(root, "helper.pid");
                const executablePath = path.join(root, "helper.mjs");
                fs.writeFileSync(
                  executablePath,
                  `#!/usr/bin/env node
import fs from "node:fs";
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => { input += chunk; });
process.stdin.on("end", () => {
  const request = JSON.parse(input);
  fs.writeFileSync(request.profilePath, String(process.pid));
  setInterval(() => undefined, 1_000);
});
`,
                  { mode: 0o700 },
                );
                const platform = yield* BrowserProfileHelperPlatform;
                const helper = platform.make({ executablePath, timeoutMs: 50 });
                const pending = yield* Effect.forkChild(
                  helper.readProfile({
                    source: "chrome",
                    profilePath: pidPath,
                    includeCookies: true,
                    includePasswords: false,
                  }),
                  { startImmediately: true },
                );
                yield* Effect.promise(() => expect.poll(() => fs.existsSync(pidPath)).toBe(true));
                const pid = Number.parseInt(fs.readFileSync(pidPath, "utf8"), 10);
                yield* TestClock.adjust("50 millis");
                const error = yield* Fiber.join(pending).pipe(Effect.flip);
                assert.strictEqual(error.operation, "timeout");
                assert.throws(() => process.kill(pid, 0));
              }),
            (root) => Effect.sync(() => fs.rmSync(root, { recursive: true, force: true })),
          ),
      );
    });
  });
});

describe("browser-credential-service", () => {
  describe("browser-credential-service", () => {
    const identity: BrowserSidebarTabIdentity = {
      browserConversationId: "conversation",
      browserViewScopeId: "scope",
      browserTabId: "tab",
    };
    const roots: string[] = [];

    afterEach(() => {
      for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
    });

    const makeVault = () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "nodex-credential-runtime-"));
      roots.push(root);
      return new BrowserCredentialVault({
        filePath: path.join(root, "vault.json"),
        encryption: {
          isAvailable: () => true,
          encryptString: (value) => Buffer.from(`secure:${value}`),
          decryptString: (value) => value.toString().slice("secure:".length),
        },
      });
    };

    const makeHarness = Effect.gen(function* () {
      const vault = makeVault();
      const send = vi.fn();
      let url = "https://example.com/login?private=1";
      const guest = { id: 42, getURL: () => url, isDestroyed: () => false, send };
      const runtime = yield* makeBrowserCredentialRuntime({
        vault,
        resolveGuest: (candidate) =>
          candidate.browserTabId === identity.browserTabId ? guest : null,
        resolveGuestIdentity: (guestId) => (guestId === 42 ? identity : null),
        resolveGuestOwner: (guestId) => (guestId === 42 ? 7 : null),
        now: () => 1_000,
      });
      return {
        runtime,
        send,
        setUrl: (value: string) => {
          url = value;
        },
        vault,
      };
    });

    it.effect("treats an unattached Browser page as having no site credentials", () =>
      Effect.gen(function* () {
        const vault = makeVault();
        vault.save({ origin: "https://example.com", username: "person", password: "top-secret" });
        const runtime = yield* makeBrowserCredentialRuntime({
          vault,
          resolveGuest: () => null,
          resolveGuestIdentity: () => null,
          resolveGuestOwner: () => null,
        });
        assert.deepEqual(yield* runtime.listForTab(identity), []);
      }),
    );

    it.effect(
      "keeps candidate plaintext out of renderer events and persists authorized saves",
      () =>
        Effect.gen(function* () {
          const { runtime } = yield* makeHarness;
          const candidate = yield* runtime.captureGuestCandidate(42, {
            username: "person@example.com",
            password: "top-secret",
          });
          assert.deepInclude(candidate, {
            ...identity,
            origin: "https://example.com",
            username: "person@example.com",
          });
          assert.notInclude(JSON.stringify(candidate), "top-secret");
          assert.deepEqual(
            yield* runtime.actOnCandidate(7, {
              candidateId: candidate!.candidateId,
              action: "save",
            }),
            { ok: true },
          );
          assert.lengthOf(yield* runtime.listForTab(identity), 1);
        }),
    );

    it.effect("sends decrypted fill data only to the exact guest origin", () =>
      Effect.gen(function* () {
        const { runtime, send, setUrl, vault } = yield* makeHarness;
        const summary = vault.save({
          origin: "https://example.com",
          username: "person",
          password: "top-secret",
        });
        assert.deepEqual(yield* runtime.fill({ ...identity, credentialId: summary.id }), {
          ok: true,
        });
        assert.deepEqual(send.mock.calls[0], [
          "browser-credential-fill",
          {
            origin: "https://example.com",
            username: "person",
            password: "top-secret",
            kind: "saved",
          },
        ]);
        setUrl("https://other.example");
        assert.isFalse((yield* runtime.fill({ ...identity, credentialId: summary.id })).ok);
        assert.lengthOf(send.mock.calls, 1);
      }),
    );

    it.effect("fills encrypted contact info directly into the exact guest", () =>
      Effect.gen(function* () {
        const { runtime, send } = yield* makeHarness;
        const contact = yield* runtime.saveContactInfo({
          label: "Home",
          fullName: "Example Person",
          email: "person@example.com",
          phone: "+86 123",
          addressLine1: "1 Private Street",
          addressLine2: "",
          city: "Shanghai",
          region: "Shanghai",
          postalCode: "200000",
          country: "China",
        });
        assert.deepEqual(
          yield* runtime.fillContactInfo({ ...identity, contactInfoId: contact.id }),
          {
            ok: true,
          },
        );
        assert.deepEqual(send.mock.calls[0], [
          "browser-contact-info-fill",
          {
            origin: "https://example.com",
            contactInfo: {
              addressLine1: "1 Private Street",
              addressLine2: "",
              city: "Shanghai",
              country: "China",
              email: "person@example.com",
              fullName: "Example Person",
              phone: "+86 123",
              postalCode: "200000",
              region: "Shanghai",
            },
          },
        ]);
      }),
    );

    it.effect(
      "rejects a candidate from another renderer owner and clears candidates on release",
      () =>
        Effect.gen(function* () {
          const { runtime } = yield* makeHarness;
          const candidate = yield* runtime.captureGuestCandidate(42, {
            username: "person",
            password: "top-secret",
          });
          assert.isFalse(
            (yield* runtime.actOnCandidate(8, {
              candidateId: candidate!.candidateId,
              action: "save",
            })).ok,
          );
          yield* runtime.releaseOwner(7);
          assert.isFalse(
            (yield* runtime.actOnCandidate(7, {
              candidateId: candidate!.candidateId,
              action: "save",
            })).ok,
          );
        }),
    );

    it.effect("does not prompt again when submitted credentials are unchanged", () =>
      Effect.gen(function* () {
        const { runtime, vault } = yield* makeHarness;
        vault.save({ origin: "https://example.com", username: "person", password: "top-secret" });
        assert.isNull(
          yield* runtime.captureGuestCandidate(42, {
            username: "person",
            password: "top-secret",
          }),
        );
      }),
    );
  });

  describe("browser-credential-vault", () => {
    const roots: string[] = [];

    afterEach(() => {
      for (const root of roots.splice(0)) {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });

    function createVault(available = true) {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "nodex-browser-vault-"));
      roots.push(root);
      return new BrowserCredentialVault({
        filePath: path.join(root, "secrets", "browser-credentials.v1.json"),
        encryption: {
          isAvailable: () => available,
          encryptString: (value) => Buffer.from(`encrypted:${value}`),
          decryptString: (value) => value.toString().slice("encrypted:".length),
        },
        now: () => new Date("2026-07-29T12:00:00.000Z"),
      });
    }

    describe("BrowserCredentialVault", () => {
      test("persists encrypted secrets while exposing summary-only listings", async () => {
        const vault = createVault();
        const summary = await vault.save({
          origin: "https://example.com/login?next=private",
          username: "person@example.com",
          password: "correct horse battery staple",
        });

        expect(await vault.listForOrigin("https://example.com/other")).toEqual([summary]);
        const raw = fs.readFileSync(
          path.join(roots[0]!, "secrets", "browser-credentials.v1.json"),
          "utf8",
        );
        expect(raw).not.toContain("correct horse battery staple");
        if (process.platform !== "win32") {
          expect(
            fs.statSync(path.join(roots[0]!, "secrets", "browser-credentials.v1.json")).mode &
              0o077,
          ).toBe(0);
        }
        expect((await vault.get(summary.id))?.password).toBe("correct horse battery staple");
      });

      test("uses origin and username as the idempotent credential key", async () => {
        const vault = createVault();
        const first = await vault.save({
          origin: "https://example.com",
          username: "person",
          password: "first-secret",
        });
        const second = await vault.save({
          origin: "https://example.com/settings",
          username: "person",
          password: "replacement-secret",
        });

        expect(second.id).toBe(first.id);
        expect(await vault.list()).toHaveLength(1);
        expect((await vault.get(first.id))?.password).toBe("replacement-secret");
        expect(
          await vault.matches({
            origin: "https://example.com",
            username: "person",
            password: "replacement-secret",
          }),
        ).toBe(true);
      });

      test("fails closed when secure storage is unavailable", async () => {
        const vault = createVault(false);
        expect(vault.capability()).toMatchObject({
          available: false,
          provider: "unavailable",
        });
        expect(() =>
          vault.save({
            origin: "https://example.com",
            username: "person",
            password: "secret",
          }),
        ).toThrow("unavailable");
      });

      test("generates passwords with every required character class", () => {
        const password = createVault().generate(32);
        expect(password).toHaveLength(32);
        expect(password).toMatch(/[a-z]/u);
        expect(password).toMatch(/[A-Z]/u);
        expect(password).toMatch(/[0-9]/u);
        expect(password).toMatch(/[!@#$%^&*()\-_=+]/u);
      });

      test("encrypts contact info and supports id-preserving edits", async () => {
        const vault = createVault();
        const first = await vault.saveContactInfo({
          label: "Home",
          fullName: "Example Person",
          email: "person@example.com",
          phone: "",
          addressLine1: "1 Private Street",
          addressLine2: "",
          city: "Shanghai",
          region: "",
          postalCode: "200000",
          country: "China",
        });
        const updated = await vault.saveContactInfo({
          id: first.id,
          label: "Primary",
          fullName: first.fullName,
          email: first.email,
          phone: first.phone,
          addressLine1: first.addressLine1,
          addressLine2: first.addressLine2,
          city: "Hangzhou",
          region: first.region,
          postalCode: first.postalCode,
          country: first.country,
        });

        expect(updated.id).toBe(first.id);
        expect(await vault.listContactInfo()).toEqual([updated]);
        const raw = fs.readFileSync(
          path.join(roots[0]!, "secrets", "browser-credentials.v1.json"),
          "utf8",
        );
        expect(raw).not.toContain("person@example.com");
        expect(raw).not.toContain("Private Street");
        await vault.removeContactInfo(updated.id);
        expect(await vault.listContactInfo()).toEqual([]);
      });
    });
  });
});

describe("browser-page-store", () => {
  const identity = {
    browserConversationId: "conversation-1",
    browserViewScopeId: "window-session-1",
    browserTabId: "browser-tab-1",
  } as const;

  const page = (
    browserStorageId: string,
    overrides: Partial<BrowserSerializedPage> = {},
  ): BrowserSerializedPage => ({
    schemaVersion: 1,
    runtime: "electron-webview",
    browserStorageId,
    identity,
    title: "Example",
    url: "https://example.com/",
    updatedAt: 1,
    navigation: {
      currentIndex: 0,
      entries: [{ title: "Example", url: "https://example.com/", pageState: "state" }],
    },
    ...overrides,
  });
  const at = (url: string): Partial<BrowserSerializedPage> => ({
    url,
    navigation: { currentIndex: 0, entries: [{ title: "Example", url }] },
  });
  /** Where the page of a tab is kept. */
  const fileOf = (browserStorageId: string) =>
    `${createHash("sha256").update(browserStorageId).digest("hex")}.json`;

  const makeProfile = Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    const profile = yield* files.makeTempDirectoryScoped({ prefix: "nodex-browser-pages-" });
    const directory = path.join(profile, "browser-pages");
    const saves: string[] = [];
    const recorded = FileSystem.FileSystem.of({
      ...files,
      rename: (from, to) =>
        files
          .rename(from, to)
          .pipe(Effect.tap(() => Effect.sync(() => void saves.push(path.basename(to))))),
    });
    return {
      directory,
      profile,
      saves,
      /** One run of Nodex on this Profile; the pages are on the disk once it has quit. */
      run: <A, E, R>(use: (pages: BrowserPageRuntime) => Effect.Effect<A, E, R>) =>
        Effect.scoped(Effect.flatMap(makeBrowserPageRuntime(directory), use)).pipe(
          Effect.provideService(FileSystem.FileSystem, recorded),
        ),
    };
  });

  it.layer(NodeServices.layer)("Browser page runtime", (it) => {
    it.effect("brings a tab's page back after a restart, whatever its addresses are", () =>
      Effect.gen(function* () {
        const { run } = yield* makeProfile;
        const url = `data:text/html,${"x".repeat(80_000)}`;
        const saved = page("browser:one", {
          url,
          navigation: {
            currentIndex: 2,
            entries: [
              { title: "Local", url: "file:///tmp/index.html" },
              { title: "Web", url: "https://user:secret@example.com/", pageState: "state" },
              { title: "Data", url },
            ],
          },
        });
        yield* run((pages) =>
          Effect.andThen(pages.set(saved), pages.setAudioMuted("browser:one", true)),
        );
        const [restored, unknown] = yield* run((pages) =>
          Effect.all([pages.get("browser:one"), pages.get("browser:two")]),
        );
        assert.deepEqual(restored, { ...saved, audioMuted: true });
        assert.isNull(unknown);
      }),
    );

    it.effect("saves a page that keeps changing its title once, and no other page with it", () =>
      Effect.gen(function* () {
        const { run, saves } = yield* makeProfile;
        yield* run((pages) =>
          Effect.gen(function* () {
            yield* pages.set(page("browser:one"));
            yield* pages.set(page("browser:two"));
          }),
        );
        assert.sameMembers(saves.splice(0), [fileOf("browser:one"), fileOf("browser:two")]);

        yield* run((pages) =>
          Effect.gen(function* () {
            for (let unread = 1; unread <= 500; unread += 1) {
              yield* pages.set(page("browser:one", { title: `(${unread}) Inbox` }));
              yield* TestClock.adjust("100 millis");
            }
          }),
        );
        assert.deepEqual(saves.splice(0), [fileOf("browser:one")]);

        const title = yield* run((pages) =>
          Effect.map(pages.get("browser:one"), (restored) => restored?.title),
        );
        assert.strictEqual(title, "(500) Inbox");
        assert.isEmpty(saves);
      }),
    );

    it.effect("saves where a tab went within seconds, long before Nodex quits", () =>
      Effect.gen(function* () {
        const { run, directory } = yield* makeProfile;
        yield* run((pages) =>
          Effect.gen(function* () {
            yield* pages.set(page("browser:one"));
            yield* TestClock.adjust("1 second");
            yield* pages.set(page("browser:one", at("https://example.com/next")));
            assert.isFalse(fs.existsSync(directory));
            yield* TestClock.adjust("1 second");
            yield* Effect.promise(() =>
              vi.waitFor(() =>
                assert.include(
                  fs.readFileSync(path.join(directory, fileOf("browser:one")), "utf8"),
                  "https://example.com/next",
                ),
              ),
            );
          }),
        );
      }),
    );

    it.effect("saves a page however long its titles and its own state are", () =>
      Effect.gen(function* () {
        const { run } = yield* makeProfile;
        const title = "t".repeat(4_096);
        const large = "s".repeat(1_024 * 1_024);
        const entry = (name: string, pageState: string) => ({
          title,
          url: `https://example.com/${name}`,
          pageState,
        });
        const saved = yield* run((pages) =>
          Effect.andThen(
            pages.set(
              page("browser:verbose", {
                title,
                navigation: {
                  currentIndex: 2,
                  entries: [
                    entry("far", large),
                    entry("back", large),
                    entry("current", large.slice(1)),
                    entry("forward", "f"),
                  ],
                },
              }),
            ),
            pages.get("browser:verbose"),
          ),
        );
        assert.strictEqual(saved?.title, "t".repeat(2_048));
        assert.deepEqual(
          saved?.navigation.entries.map((kept) => [kept.title.length, kept.pageState?.length]),
          [
            [2_048, undefined],
            [2_048, large.length],
            [2_048, large.length - 1],
            [2_048, 1],
          ],
        );
        assert.deepEqual(yield* run((pages) => pages.get("browser:verbose")), saved);
      }),
    );

    it.effect("starts without a page nobody can read, and keeps every other", () =>
      Effect.gen(function* () {
        const { directory, run } = yield* makeProfile;
        yield* run((pages) =>
          Effect.andThen(pages.set(page("browser:one")), pages.set(page("browser:two"))),
        );
        fs.writeFileSync(path.join(directory, fileOf("browser:one")), "{not-json");
        fs.writeFileSync(path.join(directory, `.${fileOf("browser:two")}.tmp`), "{cut off");
        yield* run((pages) =>
          Effect.gen(function* () {
            assert.isNull(yield* pages.get("browser:one"));
            assert.isNotNull(yield* pages.get("browser:two"));
          }),
        );
        assert.sameMembers(fs.readdirSync(directory), [
          `${fileOf("browser:one")}.corrupt`,
          fileOf("browser:two"),
        ]);
      }),
    );

    it.effect("lets go of the pages used longest ago once there are too many", () =>
      Effect.gen(function* () {
        const { directory, run } = yield* makeProfile;
        fs.mkdirSync(directory);
        for (let index = 0; index <= 500; index += 1) {
          const id = `browser:${index}`;
          fs.writeFileSync(
            path.join(directory, fileOf(id)),
            JSON.stringify(page(id, { updatedAt: index })),
          );
        }
        yield* run((pages) =>
          Effect.gen(function* () {
            assert.isNull(yield* pages.get("browser:0"));
            assert.isNotNull(yield* pages.get("browser:1"));
          }),
        );
        assert.lengthOf(fs.readdirSync(directory), 500);
      }),
    );

    it.effect("gives pages that shared one file a file each", () =>
      Effect.gen(function* () {
        const { directory, profile, run } = yield* makeProfile;
        const shared = path.join(profile, "browser-sidebar-page-states.json");
        fs.writeFileSync(
          shared,
          JSON.stringify({
            schemaVersion: 1,
            pages: {
              "browser:one": page("browser:one", { audioMuted: true }),
              "browser:odd": { schemaVersion: 1 },
            },
          }),
        );
        assert.deepEqual(
          yield* run((pages) => pages.get("browser:one")),
          page("browser:one", { audioMuted: true }),
        );
        assert.isFalse(fs.existsSync(shared));
        assert.deepEqual(fs.readdirSync(directory), [fileOf("browser:one")]);
      }),
    );

    it.effect("moves a page to another storage and forgets the page of a closed tab", () =>
      Effect.gen(function* () {
        const { directory, run } = yield* makeProfile;
        yield* run((pages) =>
          Effect.andThen(pages.set(page("browser:source")), pages.set(page("browser:closed"))),
        );
        yield* run((pages) =>
          Effect.gen(function* () {
            yield* pages.reassociate("browser:source", "browser:target");
            yield* pages.delete("browser:closed");
            assert.isNull(yield* pages.get("browser:source"));
            assert.isNull(yield* pages.get("browser:closed"));
          }),
        );
        assert.deepEqual(fs.readdirSync(directory), [fileOf("browser:target")]);
        assert.deepInclude(yield* run((pages) => pages.get("browser:target")), {
          browserStorageId: "browser:target",
          title: "Example",
        });
      }),
    );

    it.effect("leaves no trace of any page once the history is cleared", () =>
      Effect.gen(function* () {
        const { directory, run } = yield* makeProfile;
        yield* run((pages) =>
          Effect.andThen(pages.set(page("browser:one")), pages.set(page("browser:two"))),
        );
        fs.writeFileSync(path.join(directory, fileOf("browser:two")), "{not-json");
        yield* run((pages) =>
          Effect.gen(function* () {
            yield* pages.set(page("browser:three"));
            yield* pages.clear;
            assert.isFalse(fs.existsSync(directory));
            assert.isNull(yield* pages.get("browser:one"));
            // A page that is still open is kept again from there on.
            yield* pages.set(page("browser:three"));
          }),
        );
        assert.deepEqual(fs.readdirSync(directory), [fileOf("browser:three")]);
      }),
    );
  });
});

describe("browser-history-store", () => {
  const makeHistory = Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    const profile = yield* files.makeTempDirectoryScoped({ prefix: "nodex-browser-history-" });
    const filePath = path.join(profile, "browser-history.json");
    return {
      filePath,
      profile,
      /** One run of Nodex on this Profile. */
      run: <A, E, R>(use: (history: BrowserHistoryRuntime) => Effect.Effect<A, E, R>) =>
        Effect.scoped(Effect.flatMap(makeBrowserHistoryRuntime(filePath), use)),
    };
  });
  const urls = (history: BrowserHistoryRuntime, query?: string) =>
    Effect.map(history.list({ query }), ({ entries }) => entries.map(({ url }) => url));

  it.layer(NodeServices.layer)("Browser history runtime", (it) => {
    it.effect("lists every address once, the last visited first, also after a restart", () =>
      Effect.gen(function* () {
        const { run } = yield* makeHistory;
        yield* run((history) =>
          Effect.gen(function* () {
            yield* history.record({ url: "https://example.com/path?q=one", title: "Example" });
            yield* TestClock.adjust(1);
            yield* history.record({ url: "https://other.example/", title: "Other" });
            yield* TestClock.adjust(1);
            yield* history.record({ url: "https://example.com/path?q=one", title: "New title" });
            yield* history.record({ url: "about:blank", title: "New tab" });
          }),
        );
        yield* run((history) =>
          Effect.gen(function* () {
            const { entries } = yield* history.list();
            assert.deepEqual(
              entries.map(({ title, visitCount, lastVisitedAt }) => [
                title,
                visitCount,
                lastVisitedAt,
              ]),
              [
                ["New title", 2, 2],
                ["Other", 1, 1],
              ],
            );
            assert.deepEqual(yield* urls(history, "other"), ["https://other.example/"]);
          }),
        );
      }),
    );

    it.effect("records any address a page may have, except one that is a document in itself", () =>
      Effect.gen(function* () {
        const { run } = yield* makeHistory;
        yield* run((history) =>
          Effect.gen(function* () {
            yield* history.record({ url: "javascript:alert(1)", title: "unsafe" });
            yield* history.record({ url: "https://user:secret@example.com/", title: "credential" });
            yield* history.record({ url: "file:///tmp/index.html", title: "Local" });
            yield* history.record({ url: `data:text/html,${"x".repeat(20_000)}`, title: "Data" });
            yield* history.record({
              url: `data:text/html,${"x".repeat(9 * 1_024 * 1_024)}`,
              title: "Enormous",
            });
          }),
        );
        assert.lengthOf(yield* run((history) => urls(history)), 4);
      }),
    );

    it.effect("leaves no trace of what is deleted or cleared", () =>
      Effect.gen(function* () {
        const { filePath, profile, run } = yield* makeHistory;
        fs.writeFileSync(filePath, "{broken");
        yield* run((history) =>
          Effect.gen(function* () {
            assert.isEmpty(yield* urls(history));
            assert.deepEqual(fs.readdirSync(profile), ["browser-history.json.corrupt"]);
            yield* history.record({ url: "https://one.example/", title: "One" });
            yield* history.record({ url: "https://two.example/", title: "Two" });
            const [entry] = (yield* history.list({ query: "one" })).entries;
            yield* history.delete(entry!.id);
            assert.deepEqual(fs.readdirSync(profile), ["browser-history.json"]);
            assert.notInclude(fs.readFileSync(filePath, "utf8"), "one.example");
            assert.include(fs.readFileSync(filePath, "utf8"), "two.example");
            yield* history.clear;
            assert.notInclude(fs.readFileSync(filePath, "utf8"), "two.example");
          }),
        );
        assert.isEmpty(yield* run((history) => urls(history)));
      }),
    );
  });
});
