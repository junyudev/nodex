import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { expect, vi } from "vitest";
import { makeModRegistryNode } from "../../main/platform/node/ModRegistryNode";
import { PORTABLE_1_0_MANIFEST_SCHEMA } from "../../shared/agent-plugins/portable-1.0.0";
import { modId } from "../../shared/mods/registry";
import { makeModRegistry } from "./ModRegistry";
import { makeModStorage, type ModStorageChange } from "./ModStorage";

const home = Effect.acquireRelease(
  Effect.promise(async () => realpath(await mkdtemp(join(tmpdir(), "nodex-mod-storage-")))),
  (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
);

/** One run of Nodex over a home: its registry, its storage and a way to install a Mod. */
const openNodex = Effect.fnUntraced(function* (profile: string) {
  const registry = yield* makeModRegistry(
    profile,
    makeModRegistryNode(process.env, process.platform),
  );
  const install = Effect.fnUntraced(function* (name: string, description = "A Mod") {
    const folder = join(profile, "sources", name);
    yield* Effect.promise(async () => {
      await mkdir(folder, { recursive: true });
      await writeFile(
        join(folder, "plugin.json"),
        JSON.stringify({ $schema: PORTABLE_1_0_MANIFEST_SCHEMA, name, description }),
      );
    });
    const prepared = yield* registry.prepareFolder(folder);
    if (prepared.status === "rejected") throw new Error(prepared.reasons.join(" "));
    yield* registry.commit(prepared.preview.stagingId);
  });
  return { registry, install, storage: yield* makeModStorage(registry) };
});

const focus = { modId: modId("focus"), spaceId: "space/one" };
const elsewhere = { ...focus, spaceId: "space/two" };
const other = { ...focus, modId: modId("other") };
const folderOf = (profile: string, name: string) => join(profile, "mods", "storage", name);

it.live("keeps each Mod's values in each Space apart, privately, until the next start", () =>
  Effect.gen(function* () {
    const profile = yield* home;
    yield* Effect.scoped(
      Effect.gen(function* () {
        const { install, storage } = yield* openNodex(profile);
        yield* install("focus");
        yield* install("other");
        const heard = yield* storage.changes.pipe(
          Stream.take(4),
          Stream.runCollect,
          Effect.forkScoped({ startImmediately: true }),
        );
        const tasks = [{ title: "写报告" }];
        yield* storage.write(focus, "tasks", tasks, "view");
        tasks.push({ title: "Not stored" });
        yield* storage.write(focus, "tasks", [{ title: "写报告" }], "view");
        yield* storage.write(elsewhere, "tasks", null);
        yield* storage.write(focus, "gone", 1);
        yield* storage.write(focus, "gone", undefined);
        const changes: readonly ModStorageChange[] = [...(yield* Fiber.join(heard))];
        expect(changes.map(({ revision }) => revision)).toEqual([1, 2, 3, 4]);
        expect(changes[0]).toEqual({
          ...focus,
          key: "tasks",
          value: [{ title: "写报告" }],
          revision: 1,
          writer: "view",
        });
        expect(changes[3]).toEqual({ ...focus, key: "gone", revision: 4, writer: null });
      }),
    );
    yield* Effect.promise(async () => {
      const folder = folderOf(profile, "focus");
      const files = await readdir(folder);
      expect(files).toHaveLength(2);
      if (process.platform === "win32") return;
      expect((await stat(folder)).mode & 0o777).toBe(0o700);
      for (const file of files) expect((await stat(join(folder, file))).mode & 0o777).toBe(0o600);
    });
    const { storage } = yield* openNodex(profile);
    expect((yield* storage.read(focus)).values).toEqual({ tasks: [{ title: "写报告" }] });
    expect((yield* storage.read(elsewhere)).values).toEqual({ tasks: null });
    expect((yield* storage.read(other)).values).toEqual({});
  }),
);

it.live("refuses what a Mod cannot store and keeps what it had", () =>
  Effect.gen(function* () {
    const { install, storage } = yield* openNodex(yield* home);
    yield* install("focus");
    const half = "x".repeat(600_000);
    yield* storage.write(focus, "first", half);
    const refusal = (key: string, value: unknown, scope = focus) =>
      storage.write(scope, key, value).pipe(
        Effect.flip,
        Effect.map(({ message }) => message),
      );
    expect(yield* refusal("second", half)).toContain("A Mod can store 1 MB in all.");
    expect(yield* refusal("", 1)).toContain("1 to 200 characters");
    expect(yield* refusal("k".repeat(201), 1)).toContain("1 to 200 characters");
    expect(yield* refusal("call", () => 1)).toContain("not JSON");
    expect(yield* refusal("key", 1, other)).toBe("The Mod is no longer installed.");
    expect((yield* storage.read(focus)).values).toEqual({ first: half });
    // Replacing a value counts only what it is now, and another Space has room of its own.
    yield* storage.write(focus, "first", "small");
    yield* storage.write(focus, "second", half);
    yield* storage.write(elsewhere, "second", half);
  }),
);

it.live("says that values are damaged, after every start, until something is stored again", () =>
  Effect.gen(function* () {
    const profile = yield* home;
    yield* Effect.scoped(
      Effect.gen(function* () {
        const { install, storage } = yield* openNodex(profile);
        yield* install("focus");
        yield* storage.write(focus, "tasks", ["old"]);
      }),
    );
    const folder = folderOf(profile, "focus");
    const [file = ""] = yield* Effect.promise(() => readdir(folder));
    yield* Effect.promise(() => writeFile(join(folder, file), '{"tasks":["ol'));
    for (const starts of [1, 2, 3])
      yield* Effect.scoped(
        Effect.gen(function* () {
          const { storage } = yield* openNodex(profile);
          expect((yield* storage.read(focus).pipe(Effect.flip)).message).toBe(
            "Nodex could not read what the Mod stored.",
          );
          expect((yield* storage.readForPerson(focus)).values).toEqual({});
          expect(yield* Effect.promise(() => readdir(folder))).toEqual([file]);
          if (starts < 3) return;
          yield* storage.write(focus, "tasks", ["new"]);
          expect((yield* storage.read(focus)).values).toEqual({ tasks: ["new"] });
        }),
      );
    yield* Effect.promise(async () => {
      const aside = (await readdir(folder)).find((name) => name.includes(".unreadable-")) ?? "";
      expect(await readFile(join(folder, aside), "utf8")).toBe('{"tasks":["ol');
      expect(JSON.parse(await readFile(join(folder, file), "utf8"))).toEqual({ tasks: ["new"] });
    });
  }),
);

it.live("keeps a Mod's values through an update and removes them with the Mod", () =>
  Effect.gen(function* () {
    const profile = yield* home;
    const { registry, install, storage } = yield* openNodex(profile);
    yield* install("focus");
    yield* install("other");
    yield* storage.write(focus, "tasks", ["one"]);
    yield* storage.write(other, "tasks", ["two"]);
    yield* install("focus", "A newer version");
    yield* registry.setEnabled(focus.modId, false);
    expect((yield* storage.read(focus)).values).toEqual({ tasks: ["one"] });

    yield* registry.uninstall(focus.modId);
    yield* Effect.promise(() =>
      vi.waitFor(async () =>
        expect(await readdir(join(profile, "mods", "storage"))).toEqual(["other"]),
      ),
    );
    yield* install("focus");
    expect((yield* storage.read(focus)).values).toEqual({});
    expect((yield* storage.read(other)).values).toEqual({ tasks: ["two"] });
  }),
);
