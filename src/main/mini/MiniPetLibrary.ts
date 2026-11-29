import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FiberHandle from "effect/FiberHandle";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { MiniSettings } from "../../shared/mini";
import {
  MINI_PET_MAX_BYTES,
  type MiniBase,
  type MiniPetCatalogEntry,
  type MiniPetInstall,
  type MiniPetFile,
  type MiniPetLibrary as LibrarySnapshot,
  type MiniPetSummary,
} from "../../shared/mini-pet";
import {
  isMiniPetDownloadUrl,
  MINI_PET_CATALOG_MAX_BYTES,
  parseMiniPetCatalog,
  validateMiniPetFile,
} from "../../shared/mini-pet-validation";
import { MainConfig } from "../app/MainConfig";
import { ElectronNet } from "../platform/electron/ElectronNet";
import {
  miniPetFiles,
  readMiniPetFile,
  resolveMiniPetCatalogUrl,
  sha256MiniPet,
} from "../platform/node/MiniPetFiles";
import {
  ApplicationSettings,
  type ApplicationSettingsConflictError,
  type ApplicationSettingsError,
} from "../settings/ApplicationSettings";
import { MiniPetError } from "./MiniPetError";

export const DEFAULT_MINI_PET_CATALOG_URL = "https://nodex.jyu.app/mini-pets/catalog.json";
const dock: MiniBase = { look: "dock" };
type SettingsError = ApplicationSettingsError | ApplicationSettingsConflictError;
type PreferenceChanges = Partial<MiniSettings>;

interface LibraryState {
  readonly installed: readonly MiniPetSummary[];
  readonly catalog: readonly MiniPetCatalogEntry[] | null;
  readonly catalogError: string | null;
  readonly install: MiniPetInstall | null;
}

interface MiniPetLibraryService {
  readonly read: Effect.Effect<LibrarySnapshot, ApplicationSettingsError>;
  readonly changes: Stream.Stream<LibrarySnapshot>;
  readonly baseChanges: Stream.Stream<MiniBase>;
  readonly install: (id: string) => Effect.Effect<void>;
  readonly installFromFile: (path: string) => Effect.Effect<void>;
  readonly cancelInstall: Effect.Effect<void>;
  readonly remove: (id: string) => Effect.Effect<void, MiniPetError | SettingsError>;
  readonly changeSettings: (
    change: PreferenceChanges,
  ) => Effect.Effect<MiniSettings, MiniPetError | SettingsError>;
}

export class MiniPetLibrary extends Context.Service<MiniPetLibrary, MiniPetLibraryService>()(
  "nodex/main/mini/MiniPetLibrary",
) {}

function project(mini: MiniSettings, state: LibraryState): LibrarySnapshot {
  const installed = new Map(state.installed.map((pet) => [pet.id, pet.version]));
  const catalog = new Map(state.catalog?.map((pet) => [pet.id, pet]));
  return {
    look: mini.look,
    petId: mini.petId,
    installed: state.installed.map((pet) => {
      const entry = catalog.get(pet.id);
      return entry?.version === pet.version && entry.preview
        ? { ...pet, preview: entry.preview }
        : pet;
    }),
    available: (state.catalog ?? []).filter(
      (entry) => (installed.get(entry.id) ?? -1) < entry.version,
    ),
    catalogError: state.catalogError,
    install: state.install,
  };
}

function summarizePet({ id, name, version, credit }: MiniPetFile, bytes: number): MiniPetSummary {
  return { id, name, version, credit, bytes };
}

function readBytes(
  stream: Stream.Stream<Uint8Array, MiniPetError>,
  maxBytes: number,
  progress?: (received: number) => Effect.Effect<void>,
) {
  return stream.pipe(
    Stream.runFoldEffect(
      () => ({ chunks: new Array<Uint8Array>(), received: 0, reported: 0 }),
      (state, chunk) => {
        const received = state.received + chunk.byteLength;
        if (received > maxBytes)
          return Effect.fail(new MiniPetError({ message: "The file exceeds the size limit." }));
        state.chunks.push(chunk);
        if (!progress || received - state.reported < 64 * 1024) {
          return Effect.succeed({ ...state, received });
        }
        return progress(received).pipe(Effect.as({ ...state, received, reported: received }));
      },
    ),
    Effect.map(({ chunks, received }) => Buffer.concat(chunks, received)),
  );
}

export const makeMiniPetLibrary = Effect.fn("MiniPetLibrary.make")(function* ({
  profileHome,
  catalogOverride,
  fetch,
  settings,
}: {
  profileHome: string;
  catalogOverride?: string;
  fetch: ElectronNet["Service"]["fetch"];
  settings: ApplicationSettings["Service"];
}) {
  const files = miniPetFiles(profileHome);
  const installed = yield* SubscriptionRef.make<readonly MiniPetSummary[]>([]);
  const loadInstalled = (id: string) =>
    readBytes(files.read(id), MINI_PET_MAX_BYTES).pipe(
      Effect.flatMap((bytes) =>
        Effect.try({
          try: () => {
            const pet = validateMiniPetFile(bytes);
            if (pet.id !== id) throw new Error("The Pet id does not match its file name.");
            return { pet, bytes: bytes.length };
          },
          catch: () => new MiniPetError({ message: "The installed Pet could not be validated." }),
        }),
      ),
      Effect.orElseSucceed(() => null),
    );
  const ids = yield* files.list.pipe(
    Effect.tapError((error) => Effect.logWarning(error.message)),
    Effect.orElseSucceed(() => []),
  );
  const loaded = yield* Effect.forEach(ids, (id) =>
    loadInstalled(id).pipe(
      Effect.map((item) => (item ? [summarizePet(item.pet, item.bytes)] : [])),
    ),
  );
  yield* SubscriptionRef.set(installed, loaded.flat());

  const catalog = yield* SubscriptionRef.make<Pick<LibraryState, "catalog" | "catalogError">>({
    catalog: null,
    catalogError: null,
  });
  const status = yield* SubscriptionRef.make<MiniPetInstall | null>(null);
  const catalogTask = yield* FiberHandle.make<void>();
  const installTask = yield* FiberHandle.make<void>();
  const writes = yield* Semaphore.make(1);
  const allowFile = Boolean(catalogOverride);
  const download = (
    url: URL,
    maxBytes: number,
    progress?: (received: number) => Effect.Effect<void>,
  ) =>
    Effect.gen(function* () {
      if (!isMiniPetDownloadUrl(url, allowFile)) {
        return yield* Effect.fail(
          new MiniPetError({ message: "The download URL is unsupported." }),
        );
      }
      if (url.protocol === "file:")
        return yield* readBytes(readMiniPetFile(url), maxBytes, progress);
      const response = yield* fetch(url.href, {
        credentials: "omit",
        redirect: "error",
        referrerPolicy: "no-referrer",
      }).pipe(
        Effect.mapError(
          () => new MiniPetError({ message: "Could not connect to the download server." }),
        ),
      );
      const body = response.body;
      if (response.status !== 200) {
        if (body) yield* Effect.promise(() => body.cancel().catch(() => undefined));
        return yield* Effect.fail(
          new MiniPetError({ message: `The server returned HTTP ${response.status}.` }),
        );
      }
      if (!body)
        return yield* Effect.fail(
          new MiniPetError({ message: "The server returned an empty response." }),
        );
      return yield* readBytes(
        Stream.fromReadableStream({
          evaluate: () => body,
          onError: () => new MiniPetError({ message: "The download was interrupted." }),
        }),
        maxBytes,
        progress,
      );
    });
  const fetchCatalog = Effect.gen(function* () {
    const url = yield* Effect.try({
      try: () =>
        catalogOverride
          ? resolveMiniPetCatalogUrl(catalogOverride)
          : new URL(DEFAULT_MINI_PET_CATALOG_URL),
      catch: () => new MiniPetError({ message: "The catalog address is invalid." }),
    });
    const bytes = yield* download(url, MINI_PET_CATALOG_MAX_BYTES);
    const entries = yield* Effect.try({
      try: () => parseMiniPetCatalog(bytes, url, allowFile),
      catch: () => new MiniPetError({ message: "The Pet catalog is malformed." }),
    });
    yield* SubscriptionRef.set(catalog, { catalog: entries, catalogError: null });
  }).pipe(
    Effect.timeoutOrElse({
      duration: "15 seconds",
      orElse: () =>
        Effect.fail(new MiniPetError({ message: "The Pet catalog request timed out." })),
    }),
    Effect.catch((error) =>
      SubscriptionRef.set(catalog, { catalog: null, catalogError: error.message }),
    ),
  );

  const save = (bytes: Uint8Array, expected?: MiniPetCatalogEntry) =>
    Effect.gen(function* () {
      const pet = yield* Effect.try({
        try: () => {
          if (expected && sha256MiniPet(bytes) !== expected.sha256) {
            throw new Error("The Pet download did not match its SHA-256 checksum.");
          }
          const file = validateMiniPetFile(bytes);
          if (expected && (file.id !== expected.id || file.version !== expected.version)) {
            throw new Error("The downloaded Pet does not match the catalog entry.");
          }
          return file;
        },
        catch: (cause) =>
          new MiniPetError({
            message: cause instanceof Error ? cause.message : "The Pet file is invalid.",
          }),
      });
      const next = summarizePet(pet, bytes.byteLength);
      // Cancellation releases a staged file. The final rename and publication complete together.
      yield* writes.withPermit(
        Effect.scoped(
          Effect.gen(function* () {
            const commit = yield* files.stage(pet.id, bytes);
            yield* commit.pipe(
              Effect.andThen(
                SubscriptionRef.update(installed, (current) =>
                  [...current.filter((item) => item.id !== pet.id), next].sort((a, b) =>
                    a.id.localeCompare(b.id),
                  ),
                ),
              ),
              Effect.andThen(SubscriptionRef.set(status, null)),
              Effect.uninterruptible,
            );
          }),
        ),
      );
    });
  const runInstall = (id: string | null, work: Effect.Effect<void, MiniPetError>) =>
    Effect.gen(function* () {
      const job = yield* FiberHandle.run(
        installTask,
        work.pipe(
          Effect.interruptible,
          Effect.onInterrupt(() => SubscriptionRef.set(status, null)),
          Effect.catch((error) =>
            SubscriptionRef.set(status, { kind: "failed", id, reason: error.message }),
          ),
        ),
        { onlyIfMissing: true },
      );
      yield* Fiber.await(job);
    });

  return MiniPetLibrary.of({
    read: Effect.gen(function* () {
      const { mini } = yield* settings.snapshot();
      const currentCatalog = yield* SubscriptionRef.get(catalog);
      if (currentCatalog.catalog === null) {
        yield* FiberHandle.run(catalogTask, fetchCatalog, { onlyIfMissing: true });
      }
      return project(mini, {
        installed: yield* SubscriptionRef.get(installed),
        install: yield* SubscriptionRef.get(status),
        ...(yield* SubscriptionRef.get(catalog)),
      });
    }),
    changes: Stream.zipLatestAll(
      settings.miniSettingsChanges,
      SubscriptionRef.changes(installed),
      SubscriptionRef.changes(catalog),
      SubscriptionRef.changes(status),
    ).pipe(
      Stream.map(([mini, installed, catalog, install]) =>
        project(mini, { installed, install, ...catalog }),
      ),
    ),
    baseChanges: Stream.zipLatest(
      settings.miniSettingsChanges,
      SubscriptionRef.changes(installed),
    ).pipe(
      Stream.map(([{ look, petId }, pets]) => ({
        look,
        petId,
        installed: look === "pet" ? pets.find((pet) => pet.id === petId) : undefined,
      })),
      Stream.changesWith(
        (previous, next) =>
          previous.look === next.look &&
          previous.petId === next.petId &&
          previous.installed === next.installed,
      ),
      Stream.mapEffect(({ look, petId }) =>
        look === "pet" && petId
          ? loadInstalled(petId).pipe(
              Effect.map((item): MiniBase => (item ? { look: "pet", pet: item.pet } : dock)),
            )
          : Effect.succeed(dock),
      ),
    ),
    install: (id) =>
      runInstall(
        id,
        Effect.gen(function* () {
          const entry = (yield* SubscriptionRef.get(catalog)).catalog?.find((pet) => pet.id === id);
          if (!entry)
            return yield* Effect.fail(
              new MiniPetError({ message: "This Pet is unavailable in the catalog." }),
            );
          const report = (received: number) =>
            SubscriptionRef.set(status, {
              kind: "downloading",
              id,
              received,
              total: Math.max(entry.bytes, received),
            });
          let lastReportTime = yield* Clock.currentTimeMillis;
          const progress = (received: number) =>
            Effect.gen(function* () {
              const now = yield* Clock.currentTimeMillis;
              if (now - lastReportTime < 250) return;
              lastReportTime = now;
              yield* report(received);
            });
          yield* report(0);
          const bytes = yield* download(new URL(entry.url), MINI_PET_MAX_BYTES, progress).pipe(
            Effect.timeoutOrElse({
              duration: "2 minutes",
              orElse: () =>
                Effect.fail(new MiniPetError({ message: "The Pet download timed out." })),
            }),
          );
          yield* report(bytes.byteLength);
          yield* save(bytes, entry);
        }),
      ),
    installFromFile: (path) =>
      runInstall(
        null,
        readBytes(readMiniPetFile(path), MINI_PET_MAX_BYTES).pipe(
          Effect.flatMap((bytes) => save(bytes)),
        ),
      ),
    cancelInstall: FiberHandle.clear(installTask),
    remove: (id) =>
      writes.withPermit(
        Effect.gen(function* () {
          const { mini } = yield* settings.snapshot();
          if (mini.petId === id) {
            yield* settings.update({ type: "update-mini", input: { petId: null } });
          }
          yield* files.remove(id);
          yield* SubscriptionRef.update(installed, (current) =>
            current.filter((pet) => pet.id !== id),
          );
        }).pipe(Effect.uninterruptible),
      ),
    changeSettings: (change) =>
      writes.withPermit(
        Effect.gen(function* () {
          if (change.petId && !(yield* loadInstalled(change.petId))) {
            return yield* Effect.fail(new MiniPetError({ message: "Choose an installed Pet." }));
          }
          return (yield* settings.update({ type: "update-mini", input: change })).mini;
        }).pipe(Effect.uninterruptible),
      ),
  });
});

export const live = Layer.effect(
  MiniPetLibrary,
  Effect.gen(function* () {
    const config = yield* MainConfig;
    const net = yield* ElectronNet;
    const settings = yield* ApplicationSettings;
    return yield* makeMiniPetLibrary({
      profileHome: config.nodexHome,
      // Only a development build may point at another catalog, as with What's new.
      catalogOverride: config.isPackaged
        ? undefined
        : config.environment.NODEX_MINI_PET_CATALOG_URL?.trim() || undefined,
      fetch: net.fetch,
      settings,
    });
  }),
);
