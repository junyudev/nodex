import { createHash, randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { z } from "zod";
import { modNameFromId } from "../../shared/mods/registry";
import type { ModStoredChange, ModStoredState } from "../../shared/mods/storage";
import { ModRegistry } from "./ModRegistry";

/** One Mod's storage in one Space. Its background module and its native views share it. */
export interface ModStorageScope {
  readonly modId: string;
  readonly spaceId: string;
}

export interface ModStorageChange extends ModStorageScope, ModStoredChange {
  /** The view or module that wrote it, which already has the value. */
  readonly writer: string | null;
}

/** The value is not JSON, the Mod keeps too much, or Nodex cannot reach what it keeps. */
export class ModStorageRefused extends Data.TaggedError("ModStorageRefused")<{
  readonly message: string;
}> {}

export const MOD_STORAGE_LIMITS = { bytes: 1024 * 1024, keyLength: 200 } as const;

interface Kept {
  readonly path: string;
  readonly values: Map<string, { readonly value: unknown; readonly json: string }>;
  bytes: number;
  /** The last change these values include. */
  revision: number;
  /**
   * The file holds something else than values. It stays `damaged`, also after a restart, until the
   * Mod stores again. Those values then take its place, with a copy of it beside them.
   */
  file: "sound" | "damaged" | "replaced";
}

const refuse = (message: string) => Effect.fail(new ModStorageRefused({ message }));
const missing = (cause: unknown) =>
  cause instanceof Error && "code" in cause && cause.code === "ENOENT";
const storedFile = z.record(z.string(), z.unknown());
/** Space ids come from Core, so a name of our own keeps the path portable. */
const digest = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 32);
const entryBytes = (key: string, json: string) =>
  Buffer.byteLength(JSON.stringify(key)) + Buffer.byteLength(json);

/** The value's JSON, `undefined` for a removal, and `null` for what JSON cannot hold. */
function toJson(value: unknown): string | undefined | null {
  if (value === undefined) return undefined;
  try {
    return JSON.stringify(value) ?? null;
  } catch {
    return null;
  }
}

async function readKept(path: string, revision: number): Promise<Kept> {
  const kept: Kept = { path, values: new Map(), bytes: 0, revision, file: "sound" };
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (cause) {
    if (missing(cause)) return kept;
    throw cause;
  }
  let values: z.output<typeof storedFile>;
  try {
    values = storedFile.parse(JSON.parse(text));
  } catch {
    return { ...kept, file: "damaged" };
  }
  for (const [key, value] of Object.entries(values)) {
    const json = JSON.stringify(value);
    kept.values.set(key, { value, json });
    kept.bytes += entryBytes(key, json);
  }
  return kept;
}

async function saveKept(kept: Kept): Promise<void> {
  const { path, values } = kept;
  const temporary = `${path}.${randomUUID()}`;
  const text = [...values].map(([key, { json }]) => `${JSON.stringify(key)}:${json}`).join(",\n");
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  try {
    await writeFile(temporary, `{${text}}\n`, { mode: 0o600, flag: "wx", flush: true });
    if (kept.file === "replaced") await copyFile(path, `${path}.unreadable-${Date.now()}`);
    await rename(temporary, path);
    kept.file = "sound";
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined);
  }
}

/**
 * Keeps each Mod's values in memory once something reads them, so a view or module never waits for
 * the disk. Saving follows in the background, and several changes in a row share one save.
 */
export const makeModStorage = Effect.fn("ModStorage.make")(function* (
  registry: Pick<ModRegistry["Service"], "root" | "list" | "removals">,
) {
  const root = join(registry.root, "storage");
  const opened = new Map<string, Kept>();
  const unsaved = new Set<Kept>();
  const files = (yield* Semaphore.make(1)).withPermits(1);
  const changes = yield* PubSub.bounded<ModStorageChange>(64);
  const saves = yield* Queue.sliding<void>(1);
  let revision = 0;

  const folderOf = (modId: string) => join(root, modNameFromId(modId) ?? digest(modId));
  const pathOf = ({ modId, spaceId }: ModStorageScope) =>
    join(folderOf(modId), `${digest(spaceId)}.json`);

  const open = Effect.fnUntraced(function* (scope: ModStorageScope) {
    const path = pathOf(scope);
    const existing = opened.get(path);
    if (existing) return existing;
    return yield* files(
      Effect.suspend(() => {
        const ready = opened.get(path);
        if (ready) return Effect.succeed(ready);
        return Effect.tryPromise(() => readKept(path, revision)).pipe(
          Effect.tap((kept) => Effect.sync(() => opened.set(path, kept))),
          Effect.tap(({ file }) =>
            file === "damaged"
              ? Effect.logWarning("What a Mod stored is damaged", scope.modId, path)
              : Effect.void,
          ),
          Effect.tapError((error) =>
            Effect.logWarning("Could not read what a Mod stored", scope.modId, error),
          ),
        );
      }),
    );
  });

  const save = files(
    Effect.suspend(() => {
      const pending = [...unsaved];
      // A change during the save leaves its values unsaved again.
      unsaved.clear();
      return Effect.forEach(
        pending,
        (kept) =>
          Effect.tryPromise(() => saveKept(kept)).pipe(
            Effect.catch((error) => {
              // The next change, or closing Nodex, tries again.
              unsaved.add(kept);
              return Effect.logWarning("Could not save what a Mod stored", kept.path, error);
            }),
          ),
        { discard: true },
      );
    }),
  ).pipe(Effect.uninterruptible);

  const clear = Effect.fnUntraced(function* (modId: string) {
    const folder = folderOf(modId);
    yield* files(
      Effect.suspend(() => {
        for (const [path, kept] of opened)
          if (dirname(path) === folder) {
            opened.delete(path);
            unsaved.delete(kept);
          }
        return Effect.tryPromise(() => rm(folder, { recursive: true, force: true }));
      }),
    ).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not clear what a removed Mod stored", modId, error),
      ),
    );
  });

  const unreadable = () => refuse("Nodex could not read what the Mod stored.");
  const readForPerson = (scope: ModStorageScope) =>
    open(scope).pipe(
      Effect.map(({ values, revision }): ModStoredState => ({
        values: Object.fromEntries([...values].map(([key, { value }]) => [key, value])),
        revision,
      })),
      Effect.catch(unreadable),
    );
  const read = (scope: ModStorageScope) =>
    open(scope).pipe(
      Effect.catch(unreadable),
      Effect.flatMap(({ file }) => (file === "damaged" ? unreadable() : readForPerson(scope))),
    );

  const write = Effect.fnUntraced(function* (
    scope: ModStorageScope,
    key: string,
    value: unknown,
    writer: string | null = null,
  ): Effect.fn.Return<number, ModStorageRefused> {
    if (!key || key.length > MOD_STORAGE_LIMITS.keyLength)
      return yield* refuse(
        `A key to store under has 1 to ${MOD_STORAGE_LIMITS.keyLength} characters.`,
      );
    const json = toJson(value);
    if (json === null)
      return yield* refuse(`The value for "${key}" is not JSON, so it was not stored.`);
    const kept = yield* open(scope).pipe(
      Effect.catch(() => refuse("Nodex could not read what the Mod stored before.")),
    );
    // A view or module can outlive its Mod by a moment, after its values were cleared.
    if (!(yield* registry.list).some(({ id }) => id === scope.modId))
      return yield* refuse("The Mod is no longer installed.");
    const before = kept.values.get(key);
    if (before?.json === json) return revision;
    const bytes =
      kept.bytes -
      (before ? entryBytes(key, before.json) : 0) +
      (json === undefined ? 0 : entryBytes(key, json));
    if (bytes > MOD_STORAGE_LIMITS.bytes && bytes > kept.bytes)
      return yield* refuse(
        `A Mod can store 1 MB in all. "${key}" was not stored, because it would make that ${(bytes / MOD_STORAGE_LIMITS.bytes).toFixed(1)} MB.`,
      );
    // Nothing else can hold on to the value and change it later.
    const stored = json === undefined ? undefined : { value: JSON.parse(json) as unknown, json };
    if (stored) kept.values.set(key, stored);
    else kept.values.delete(key);
    kept.bytes = bytes;
    kept.revision = revision += 1;
    if (kept.file === "damaged") kept.file = "replaced";
    const change = { ...scope, key, ...(stored && { value: stored.value }), revision, writer };
    unsaved.add(kept);
    yield* Queue.offer(saves, undefined);
    yield* PubSub.publish(changes, change);
    return change.revision;
  }, Effect.uninterruptible);

  yield* Effect.addFinalizer(() => PubSub.shutdown(changes).pipe(Effect.andThen(save)));
  yield* Queue.take(saves).pipe(Effect.andThen(save), Effect.forever, Effect.forkScoped);
  yield* registry.removals.pipe(
    Stream.runForEach(clear),
    Effect.forkScoped({ startImmediately: true }),
  );
  return ModStorage.of({ read, readForPerson, write, changes: Stream.fromPubSub(changes) });
});

/** What a Mod keeps on this computer, until the Mod is removed. */
export class ModStorage extends Context.Service<
  ModStorage,
  {
    /** Fails rather than saying that nothing is stored, because a guard may depend on it. */
    readonly read: (scope: ModStorageScope) => Effect.Effect<ModStoredState, ModStorageRefused>;
    /**
     * The same for a view or command, where damaged values count as none. What the person stores
     * there starts the Mod's storage over.
     */
    readonly readForPerson: (
      scope: ModStorageScope,
    ) => Effect.Effect<ModStoredState, ModStorageRefused>;
    /** Stores a JSON value, or removes the key when `value` is undefined. Returns its revision. */
    readonly write: (
      scope: ModStorageScope,
      key: string,
      value: unknown,
      writer?: string | null,
    ) => Effect.Effect<number, ModStorageRefused>;
    readonly changes: Stream.Stream<ModStorageChange>;
  }
>()("nodex/host/mods/ModStorage") {
  static readonly live = Layer.effect(ModStorage, Effect.flatMap(ModRegistry, makeModStorage));
}
