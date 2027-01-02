import {
  makeModRegistryNode,
  resolveBundledModRoots,
} from "../../main/platform/node/ModRegistryNode";
import { PORTABLE_1_0_MANIFEST_SCHEMA } from "../../shared/agent-plugins/portable-1.0.0";
import { execFile } from "node:child_process";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { it } from "@effect/vitest";
import { expect } from "vitest";
import type { FolderPluginPreviewResult } from "../../shared/codex-plugin-management";
import { MOD_MANIFEST_PATH } from "../../shared/mods/manifest";
import { modId } from "../../shared/mods/registry";
import { makeModRegistry } from "./ModRegistry";

const home = Effect.acquireRelease(
  Effect.promise(async () => realpath(await mkdtemp(join(tmpdir(), "nodex-mod-registry-")))),
  (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
);
const writePlugin = (directory: string, description: string, name = "example") =>
  Effect.promise(async () => {
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, "plugin.json"),
      JSON.stringify({ $schema: PORTABLE_1_0_MANIFEST_SCHEMA, name, description }),
    );
  });
const ready = (result: FolderPluginPreviewResult) => {
  if (result.status === "rejected") throw new Error(result.reasons.join(" "));
  return result.preview;
};
const id = modId("example");

const bundledName = "bundled-theme";
const bundledId = modId(bundledName);
const bundledFixture = fileURLToPath(new URL("./fixtures/bundled-theme/", import.meta.url));
const withBundled = (profile: string, ...folders: string[]) =>
  makeModRegistry(profile, makeModRegistryNode(process.env, process.platform, folders));

it("resolves bundled roots from the selected app environment", () => {
  const projectRootPath = join("checkout", "nodex");
  const resourcesPath = join("installed", "resources");
  expect(resolveBundledModRoots({ isPackaged: true, resourcesPath, projectRootPath })).toEqual([
    join(resourcesPath, "mods", "insights"),
  ]);
  expect(resolveBundledModRoots({ isPackaged: false, resourcesPath, projectRootPath })).toEqual([
    join(projectRootPath, "packages", "insights", "dist", "mod"),
  ]);
});

it.live("loads bundled contributions in place and persists enablement across app generations", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const profile = yield* home;
      const folder = join(profile, bundledName);
      yield* Effect.promise(() => cp(bundledFixture, folder, { recursive: true }));
      const initialDigest = yield* Effect.scoped(
        Effect.gen(function* () {
          const registry = yield* withBundled(profile, folder);
          const before = yield* registry.readCatalog;
          const [mod] = before.mods;
          expect(mod).toMatchObject({
            record: { id: bundledId, source: { kind: "bundled" }, enabled: true },
            root: folder,
            package: { mod: { themes: [{ id: "amber" }] } },
          });
          expect(yield* Effect.promise(() => readdir(join(registry.root, "packages")))).toEqual([]);
          const update = yield* registry.update(bundledId).pipe(Effect.flip);
          expect(update.code).toBe("unsupported");
          yield* registry.setEnabled(bundledId, false);
          expect(yield* before.isCurrent).toBe(false);
          expect((yield* registry.readCatalog).mods).toEqual([]);
          return mod!.record.digest;
        }),
      );
      yield* Effect.scoped(
        Effect.gen(function* () {
          const registry = yield* withBundled(profile, folder);
          expect(yield* registry.list).toMatchObject([{ enabled: false, digest: initialDigest }]);
        }),
      );
      yield* Effect.promise(() => writeFile(join(folder, "new-asset.txt"), "New generation"));
      yield* Effect.scoped(
        Effect.gen(function* () {
          const registry = yield* withBundled(profile, folder);
          const [reopened] = yield* registry.list;
          expect(reopened?.digest).not.toBe(initialDigest);
          expect(reopened?.enabled).toBe(false);
          yield* registry.setEnabled(bundledId, true);
          expect((yield* registry.readCatalog).mods[0]?.package?.digest).toBe(reopened?.digest);
        }),
      );
      yield* Effect.promise(() => rm(folder, { recursive: true }));
      const registry = yield* withBundled(profile, folder);
      expect(yield* registry.list).toEqual([]);
      expect(yield* registry.readPackage(bundledId)).toBeNull();
    }),
  ),
);

it.live("keeps a bundled Mod removed through app updates and reinstalls it enabled", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const profile = yield* home;
      const folder = join(profile, bundledName);
      const newFolder = join(profile, "new-mod");
      yield* Effect.promise(async () => {
        await cp(bundledFixture, folder, { recursive: true });
        await mkdir(join(folder, "skills", "guide"), { recursive: true });
        await writeFile(
          join(folder, "skills", "guide", "SKILL.md"),
          "---\nname: guide\ndescription: Guide for testing.\n---\nA bundled skill.\n",
        );
      });
      const firstDigest = yield* Effect.scoped(
        Effect.gen(function* () {
          const registry = yield* withBundled(profile, folder);
          const catalog = yield* registry.readCatalog;
          const [mod] = catalog.mods;
          expect((yield* registry.codexInventory).map(({ record }) => record.id)).toEqual([
            bundledId,
          ]);
          const removed = yield* registry.removals.pipe(
            Stream.take(1),
            Stream.runCollect,
            Effect.forkScoped({ startImmediately: true }),
          );
          yield* registry.setEnabled(bundledId, false);
          yield* registry.uninstall(bundledId);
          expect(yield* Fiber.join(removed)).toEqual([bundledId]);
          expect(yield* catalog.isCurrent).toBe(false);
          expect(yield* registry.list).toEqual([]);
          expect(yield* registry.readPackage(bundledId)).toBeNull();
          expect(yield* registry.codexInventory).toEqual([]);
          const marketplace = yield* Effect.promise(() => readFile(registry.catalogPath, "utf8"));
          expect(JSON.parse(marketplace).plugins).toEqual([]);
          expect(yield* registry.availableBundled).toMatchObject([
            { availability: "removed", root: folder, package: { digest: mod!.record.digest } },
          ]);
          return mod!.record.digest;
        }),
      );
      yield* Effect.scoped(
        Effect.gen(function* () {
          const registry = yield* withBundled(profile, folder);
          expect(yield* registry.list).toEqual([]);
          expect(yield* registry.availableBundled).toMatchObject([
            { availability: "removed", package: { digest: firstDigest } },
          ]);
        }),
      );
      yield* Effect.promise(() => writeFile(join(folder, "new-asset.txt"), "New generation"));
      yield* writePlugin(newFolder, "Newly shipped", "new-mod");
      yield* Effect.scoped(
        Effect.gen(function* () {
          const registry = yield* withBundled(profile, folder, newFolder);
          expect(yield* registry.list).toMatchObject([{ id: modId("new-mod"), enabled: true }]);
          const [available] = yield* registry.availableBundled;
          expect(available?.availability).toBe("removed");
          expect(available?.package.digest).not.toBe(firstDigest);
          const installed = yield* registry.installBundled(bundledId);
          expect(installed).toMatchObject({ enabled: true, digest: available?.package.digest });
          expect(yield* registry.availableBundled).toEqual([]);
        }),
      );
      const registry = yield* withBundled(profile, folder, newFolder);
      expect((yield* registry.readCatalog).mods.map(({ record }) => record.id)).toEqual([
        bundledId,
        modId("new-mod"),
      ]);
      expect((yield* registry.codexInventory).map(({ record }) => record.id)).toEqual([bundledId]);
    }),
  ),
);

it.live("keeps a same-name personal installation in front and respects prior bundled removal", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const profile = yield* home;
      const bundled = join(profile, bundledName);
      const installed = join(profile, "personal");
      yield* Effect.promise(() => cp(bundledFixture, bundled, { recursive: true }));
      yield* writePlugin(installed, "Same-name personal Mod", bundledName);
      yield* Effect.scoped(
        Effect.gen(function* () {
          const registry = yield* withBundled(profile, bundled);
          yield* registry.setEnabled(bundledId, false);
          const preview = ready(yield* registry.prepareFolder(installed));
          const record = yield* registry.commit(preview.stagingId);
          expect(yield* registry.list).toEqual([record]);
          expect((yield* registry.readCatalog).mods[0]?.root).not.toBe(bundled);
        }),
      );
      const registry = yield* withBundled(profile, bundled);
      expect(yield* registry.list).toMatchObject([{ source: { kind: "folder" }, enabled: true }]);
      expect(yield* registry.availableBundled).toMatchObject([{ availability: "shadowed" }]);
      expect((yield* registry.installBundled(bundledId).pipe(Effect.flip)).code).toBe(
        "policy_denied",
      );
      expect(yield* registry.uninstall(bundledId, "folder")).toBe(true);
      expect(yield* registry.uninstall(bundledId, "folder")).toBe(false);
      expect(yield* registry.list).toMatchObject([{ source: { kind: "bundled" }, enabled: false }]);
      expect((yield* registry.readPackage(bundledId))?.root).toBe(bundled);
      yield* registry.uninstall(bundledId);
      yield* registry.commit(ready(yield* registry.prepareFolder(installed)).stagingId);
      expect(yield* registry.availableBundled).toMatchObject([{ availability: "shadowed" }]);
      yield* registry.uninstall(bundledId);
      expect(yield* registry.list).toEqual([]);
      expect(yield* registry.availableBundled).toMatchObject([{ availability: "removed" }]);
    }),
  ),
);

it.live("requires a fresh review when either the folder or its staged copy changes", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const profile = yield* home;
      const folder = join(profile, "source");
      yield* writePlugin(folder, "Original");
      const registry = yield* makeModRegistry(
        profile,
        makeModRegistryNode(process.env, process.platform),
      );
      const first = ready(yield* registry.prepareFolder(folder));
      yield* writePlugin(folder, "Changed after approval");
      const folderError = yield* registry.commit(first.stagingId).pipe(Effect.flip);
      expect(folderError.message).toMatch(/source folder changed/i);
      const second = ready(yield* registry.prepareFolder(folder));
      yield* writePlugin(join(registry.root, "staging", second.stagingId, "package"), "Tampered");
      const stagedError = yield* registry.commit(second.stagingId).pipe(Effect.flip);
      expect(stagedError.message).toMatch(/reviewed package changed/i);
      const third = ready(yield* registry.prepareFolder(folder));
      yield* Effect.promise(() =>
        mkdir(join(registry.root, "staging", third.stagingId, "package", "extra-directory")),
      );
      expect((yield* registry.commit(third.stagingId).pipe(Effect.flip)).message).toMatch(
        /reviewed package changed/i,
      );
      expect(yield* registry.list).toEqual([]);
    }),
  ),
);

it.live(
  "persists committed generations, rolls back a failed replace, and collects unreferenced copies",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const profile = yield* home;
        const folder = join(profile, "source");
        yield* Effect.scoped(
          Effect.gen(function* () {
            const registry = yield* makeModRegistry(
              profile,
              makeModRegistryNode(process.env, process.platform),
            );
            yield* writePlugin(folder, "One");
            const original = yield* registry.commit(
              ready(yield* registry.prepareFolder(folder)).stagingId,
            );
            const observed = yield* registry.readCatalog;
            const originalPath = observed.mods[0]!.root;
            const problems = registry
              .readPackage(id)
              .pipe(Effect.map((mod) => mod?.diagnostics?.messages));
            const problem = { path: "main.ts:3", message: "No words" };
            yield* registry.reportProblem(id, original.digest, problem);
            yield* registry.reportProblem(id, original.digest, problem);
            expect(yield* problems).toEqual([{ ...problem, ran: true }]);

            yield* writePlugin(folder, "Two");
            const update = yield* registry.update(id);
            if (update.status === "current") throw new Error("Expected a review");
            const next = ready(update);
            expect((yield* registry.list)[0]?.digest).toBe(original.digest);

            const registryPath = join(registry.root, "registry.json");
            const backup = registryPath + ".backup";
            const catalogBefore = yield* Effect.promise(() =>
              readFile(registry.catalogPath, "utf8"),
            );
            yield* Effect.promise(async () => {
              await rename(registryPath, backup);
              await mkdir(registryPath);
            });
            yield* registry.commit(next.stagingId).pipe(Effect.flip);
            expect(yield* Effect.promise(() => readFile(registry.catalogPath, "utf8"))).toBe(
              catalogBefore,
            );
            expect(yield* registry.list).toEqual([original]);
            yield* Effect.promise(async () => {
              await rm(registryPath, { recursive: true });
              await rename(backup, registryPath);
            });
            const second = yield* registry.commit(next.stagingId);
            expect(second.digest).not.toBe(original.digest);
            expect(yield* problems).toBeUndefined();
            expect(JSON.parse(yield* Effect.promise(() => readFile(registryPath, "utf8")))).toEqual(
              {
                entries: [second],
                removedBundled: [],
              },
            );
            expect(yield* observed.isCurrent).toBe(false);
            expect(
              yield* Effect.promise(() => readFile(join(originalPath, "plugin.json"), "utf8")),
            ).toContain("One");

            yield* writePlugin(folder, "Three");
            const third = yield* registry.commit(
              ready(yield* registry.prepareFolder(folder)).stagingId,
            );
            const paths = yield* Effect.promise(() =>
              readdir(join(registry.root, "packages", "example")),
            );
            expect(new Set(paths)).toEqual(new Set([original.digest, third.digest]));
          }),
        );
        const reopened = yield* makeModRegistry(
          profile,
          makeModRegistryNode(process.env, process.platform),
        );
        expect((yield* reopened.readPackage(id))?.package?.identity.description).toBe("Three");
        expect(
          yield* Effect.promise(() => readdir(join(reopened.root, "packages", "example"))),
        ).toEqual([(yield* reopened.list)[0]!.digest]);
      }),
    ),
);

it.live("prepares a shallow checkout at a Git ref and reads only its package subdirectory", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const profile = yield* home;
      const repository = join(profile, "repository");
      const bare = join(profile, "bare");
      const url = "https://example.invalid/mod.git";
      const exec = promisify(execFile);
      const git = async (cwd: string, args: readonly string[], signal?: AbortSignal) =>
        (
          await exec("git", ["-c", "protocol.file.allow=always", ...args], { cwd, signal })
        ).stdout.trim();
      const commit = yield* Effect.promise(async () => {
        await mkdir(repository);
        await git(repository, ["init", "--initial-branch=main"]);
        await git(repository, ["config", "user.name", "Fixture"]);
        await git(repository, ["config", "user.email", "fixture@example.invalid"]);
        await mkdir(join(repository, "mods", "one"), { recursive: true });
        await writeFile(
          join(repository, "mods/one/plugin.json"),
          JSON.stringify({
            $schema: PORTABLE_1_0_MANIFEST_SCHEMA,
            name: "example",
            description: "Tagged",
          }),
        );
        await writeFile(join(repository, "unrelated.txt"), "Outside package");
        await git(repository, ["add", "."]);
        await git(repository, ["commit", "-m", "Tagged package"]);
        await git(repository, ["tag", "review"]);
        const commit = await git(repository, ["rev-parse", "HEAD"]);
        await writeFile(
          join(repository, "mods/one/plugin.json"),
          JSON.stringify({
            $schema: PORTABLE_1_0_MANIFEST_SCHEMA,
            name: "example",
            description: "Main",
          }),
        );
        await git(repository, ["commit", "-am", "Advance main"]);
        await git(profile, ["clone", "--bare", repository, bare]);
        return commit;
      });
      const registry = yield* makeModRegistry(profile, {
        ...makeModRegistryNode(process.env, process.platform),
        git: (cwd, args, signal) =>
          git(
            cwd,
            args.map((arg) => (arg === url ? "file://" + bare : arg)),
            signal,
          ),
      });
      const preview = ready(
        yield* registry.prepareGit({ url, ref: "refs/tags/review", subdirectory: "mods/one" }),
      );
      const record = yield* registry.commit(preview.stagingId);
      expect(record.source).toEqual({
        kind: "git",
        url,
        ref: "refs/tags/review",
        commit,
        subdirectory: "mods/one",
      });
      const mod = yield* registry.readPackage(id);
      expect(mod?.package?.identity.description).toBe("Tagged");
      expect(yield* Effect.promise(() => readdir(mod!.root))).toEqual(["plugin.json"]);
    }),
  ),
);

it.live("rereads a developing folder and reports an invalid Nodex manifest", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const profile = yield* home;
      const folder = join(profile, "source");
      const manifest = join(folder, MOD_MANIFEST_PATH);
      yield* writePlugin(folder, "Developing");
      yield* Effect.promise(async () => {
        await mkdir(join(folder, "app.jyu.nodex"));
        await writeFile(manifest, JSON.stringify({ version: 1 }));
      });
      const registry = yield* makeModRegistry(
        profile,
        makeModRegistryNode(process.env, process.platform),
      );
      expect((yield* registry.develop(folder)).diagnostics.status).toBe("loaded");
      const rejected = yield* registry.changes.pipe(
        Stream.mapEffect(() => registry.readPackage(id)),
        Stream.filter((mod) => mod?.diagnostics?.status === "rejected"),
        Stream.runHead,
        Effect.forkScoped({ startImmediately: true }),
      );
      yield* Effect.promise(() => writeFile(manifest, "{ malformed"));
      yield* Fiber.join(rejected);
      const current = yield* registry.readPackage(id);
      expect(current?.root).toBe(folder);
      expect(current?.package?.mod).toBeNull();
      expect(current?.diagnostics?.messages.map(({ path }) => path)).toContain(MOD_MANIFEST_PATH);
      expect(yield* Effect.promise(() => readdir(join(registry.root, "packages")))).toEqual([]);
    }),
  ),
);
