import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { z } from "zod";
import type { AgentPluginPackage } from "../../shared/agent-plugins/types";
import type {
  FolderPluginPreviewResult,
  ModPackagePreview,
  ModUpdateResult,
} from "../../shared/codex-plugin-management";
import { MOD_MANIFEST_PATH, modMessageSenders, type ModManifest } from "../../shared/mods/manifest";
import type { ModModules } from "../../shared/mods/module-loader";
import {
  MODS_MARKETPLACE,
  MODS_MARKETPLACE_DISPLAY_NAME,
  modId,
  type ModDiagnosticMessage,
  type ModDiagnostics,
  type ModGitInput,
  type ModRecord,
  type ModSourceKind,
  type ReviewedModSource,
} from "../../shared/mods/registry";
import {
  describeAgentSupport,
  hasAgentParts,
  isNodexOnly,
  pluginPathComponent,
  pluginReader,
} from "../agent-plugins/PluginCatalog";
import {
  canonicalPackageRoot,
  copyPackageSubtrees,
  packageFilesNode,
} from "../agent-plugins/PackageFilesNode";
import { compileModMain, compileModUi } from "./ModUiBundle";
import { checkoutModGit, modGitSubdirectory, type ModGitCommand } from "./ModGit";

export class ModRegistryError extends Data.TaggedError("ModRegistryError")<{
  readonly code:
    | "invalid_input"
    | "not_found"
    | "policy_denied"
    | "unsupported"
    | "service_unavailable";
  readonly message: string;
  readonly cause?: unknown;
}> {}

export interface ModRegistryPlatform {
  readonly bundledModRoots: readonly string[];
  readonly git: ModGitCommand;
  readonly folderChanges: (root: string) => Stream.Stream<void>;
  readonly linkDirectory: (source: string, link: string) => Promise<void>;
  /** Starts a compiled background module to see whether it has what its manifest declares. */
  readonly inspectMain?: (
    digest: string,
    program: ModModules,
    manifest: ModManifest,
  ) => Effect.Effect<readonly ModDiagnosticMessage[]>;
}

export interface RegisteredMod {
  readonly record: ModRecord;
  readonly root: string;
  readonly package: AgentPluginPackage | null;
  readonly diagnostics: ModDiagnostics | null;
}

type Stage = {
  readonly name: string;
  readonly digest: string;
  readonly source: ReviewedModSource;
  readonly folderDigest: string | null;
  readonly expected?: ModRecord;
};
export type AuthorizeLogo = (path: string) => string | null;

/** One Mod name read from one folder: what the person approves when a folder loads in place. */
export interface DevelopIdentity {
  readonly name: string;
  /** Canonical folder path. */
  readonly path: string;
}
export interface DevelopCandidate extends DevelopIdentity {
  readonly package: AgentPluginPackage;
  /** Whether the registry already reads this Mod from this folder. */
  readonly loaded: boolean;
}
export interface ModDevelopment {
  readonly id: string;
  readonly diagnostics: ModDiagnostics;
}

const sha256 = z.string().regex(/^[a-f0-9]{64}$/u);
const absolute = z.string().refine((path) => isAbsolute(path) && !path.includes("\0"));
const modName = z.string().refine(pluginPathComponent);
const records = z
  .array(
    z.object({
      id: z.string(),
      name: modName,
      version: z.string().nullable(),
      digest: sha256,
      source: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("folder"), path: absolute }),
        z.object({ kind: z.literal("develop"), path: absolute }),
        z.object({ kind: z.literal("bundled") }),
        z.object({
          kind: z.literal("git"),
          url: z.string(),
          ref: z.string().nullable(),
          commit: z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/u),
          subdirectory: z.string().nullable(),
        }),
      ]),
      enabled: z.boolean(),
      guards: modMessageSenders.optional(),
      installedAt: z.iso.datetime(),
      updatedAt: z.iso.datetime(),
    }),
  )
  .refine(
    (rows) =>
      rows.every(({ name, id }) => id === modId(name)) &&
      new Set(rows.map(({ name, source }) => `${source.kind === "bundled"}:${name.toLowerCase()}`))
        .size === rows.length,
  );
const registryState = z.union([
  z.object({ entries: records, removedBundled: z.array(modName) }),
  records.transform((entries) => ({ entries, removedBundled: [] })),
]);
const emptyRegistry = { entries: [], removedBundled: [] } satisfies z.output<typeof registryState>;
/** How many things that went wrong in one generation of a Mod Nodex remembers. */
const MAX_PROBLEMS = 20;
const NAME_TAKEN = "Another Mod already uses this name.";
const registryError = (message: string, code: ModRegistryError["code"] = "invalid_input") =>
  new ModRegistryError({ code, message });
const missing = (cause: unknown) =>
  cause instanceof Error && "code" in cause && cause.code === "ENOENT";
const message = (cause: unknown) =>
  cause && typeof cause === "object" && "message" in cause
    ? String(cause.message)
    : "Could not read the package.";
const io = <A>(operation: (signal: AbortSignal) => Promise<A>) =>
  Effect.tryPromise({
    try: operation,
    catch: (cause) =>
      new ModRegistryError({ code: "service_unavailable", message: message(cause), cause }),
  });
const packageError = (cause: unknown) => registryError(message(cause));
const within = (parent: string, child: string) => {
  const path = relative(parent, child);
  return path !== ".." && !path.startsWith(".." + sep) && !isAbsolute(path);
};
const packageDigest = (root: string) =>
  packageFilesNode.open(root).pipe(
    Effect.flatMap(({ digest }) => digest),
    Effect.mapError(packageError),
  );

async function atomicJson(path: string, data: unknown) {
  const temp = path + "." + randomUUID();
  try {
    await writeFile(temp, JSON.stringify(data, null, 2) + "\n", {
      mode: 0o600,
      flag: "wx",
      flush: true,
    });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true }).catch(() => undefined);
  }
}

/** Mistakes in the Mod's code, so its author sees them without opening or running each part. */
const codeProblems = Effect.fnUntraced(function* (
  root: string,
  { mod, digest }: AgentPluginPackage,
  inspectMain: ModRegistryPlatform["inspectMain"],
) {
  const views = new Set(mod?.views.flatMap((view) => ("ui" in view ? [view.ui] : [])));
  if (!mod || (views.size === 0 && mod.main === undefined)) return [];
  const files = yield* packageFilesNode.open(root).pipe(Effect.mapError(packageError));
  const compiled = yield* Effect.forEach(views, (source) =>
    compileModUi(files, source).pipe(Effect.mapError(packageError)),
  );
  const problems = compiled.flatMap((view) => view.problems);
  if (mod.main !== undefined) {
    const main = yield* compileModMain(files, mod.main).pipe(Effect.mapError(packageError));
    problems.push(...main.problems);
    if (main.problems.length === 0 && inspectMain)
      problems.push(...(yield* inspectMain(digest, main.modules, mod)));
  }
  // Views share files, and one mistake in a shared file is one message.
  return [...new Map(problems.map((problem) => [JSON.stringify(problem), problem])).values()];
});

const readDevelopFolder = Effect.fnUntraced(function* (
  inspectMain: ModRegistryPlatform["inspectMain"],
  path: string,
  name?: string,
) {
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  const current = yield* io(() => realpath(path)).pipe(Effect.orElseSucceed(() => null));
  if (current !== path)
    return {
      package: null,
      checkedAt,
      rejected: true,
      messages: [{ path: ".", message: "The developing folder is missing or has moved." }],
    };
  const result = yield* pluginReader.read(path);
  if (result.status === "rejected")
    return {
      package: null,
      checkedAt,
      rejected: true,
      messages: result.reasons.map(({ path, message }) => ({ path: path ?? ".", message })),
    };
  const pkg = result.package;
  if ((name !== undefined && pkg.identity.name !== name) || !pluginPathComponent(pkg.identity.name))
    return {
      package: null,
      checkedAt,
      rejected: true,
      messages: [{ path: ".", message: "The package must keep its registered Mod name." }],
    };
  return {
    package: pkg,
    checkedAt,
    rejected: pkg.mod === null && pkg.diagnostics.some(({ path }) => path === MOD_MANIFEST_PATH),
    messages: [
      ...pkg.diagnostics.map(({ code, path, message, field }): ModDiagnosticMessage => ({
        path: field ? path + "#" + field : path,
        message,
        ...(code === "unknown-mod-part" || code === "unknown-manifest-field"
          ? { unknown: true }
          : {}),
      })),
      ...(yield* codeProblems(path, pkg, inspectMain)),
    ],
  };
});

const readBundledMod = Effect.fnUntraced(function* (folder: string) {
  const root = yield* io(() => realpath(folder)).pipe(
    Effect.catchIf(
      ({ cause }) => missing(cause),
      () => Effect.succeed(null),
    ),
  );
  if (!root) return null;
  const result = yield* pluginReader.read(root);
  if (result.status !== "loaded" || !pluginPathComponent(result.package.identity.name)) {
    yield* Effect.logWarning("Could not read bundled Mod", root, result);
    return null;
  }
  const pkg = result.package;
  const nativeAgentContent = () =>
    packageFilesNode.open(root).pipe(
      Effect.map((files) => ["agents", "commands"].some((path) => files.children(path).length > 0)),
      Effect.orElseSucceed(() => false),
    );
  const publishToCodex = hasAgentParts(pkg) || (!isNodexOnly(pkg) && (yield* nativeAgentContent()));
  return { root, package: pkg, publishToCodex };
});

type BundledMod = NonNullable<Effect.Success<ReturnType<typeof readBundledMod>>>;
export type AvailableBundledMod = Pick<BundledMod, "root" | "package"> & {
  readonly availability: "removed" | "shadowed";
};

/** Whether a mistake keeps the package from saying that it checks messages. */
const guardUnknown = ({ diagnostics }: AgentPluginPackage) =>
  diagnostics.some(
    ({ path, field }) =>
      path === MOD_MANIFEST_PATH && (!field || /^(?:main|message)\b/u.test(field)),
  );

/**
 * What the registry remembers of a package beside where it came from. A mistake in a later
 * generation does not end a check that the one before made.
 */
const packageRecord = (pkg: AgentPluginPackage, previous?: ModRecord) => {
  const message = pkg.mod?.message;
  const guards = message?.guard ? message.from : guardUnknown(pkg) ? previous?.guards : undefined;
  return {
    id: modId(pkg.identity.name),
    name: pkg.identity.name,
    digest: pkg.digest,
    version: pkg.identity.version ?? null,
    ...(guards && { guards }),
  };
};

function bundledRecord({ package: pkg }: BundledMod, now: string, previous?: ModRecord): ModRecord {
  return {
    ...packageRecord(pkg),
    source: { kind: "bundled" },
    enabled: previous?.enabled ?? true,
    installedAt: previous?.installedAt ?? now,
    updatedAt: previous?.digest === pkg.digest ? previous.updatedAt : now,
  };
}

const isBundled = ({ source }: ModRecord) => source.kind === "bundled";
const isReviewed = ({ source }: ModRecord) => source.kind === "folder" || source.kind === "git";
const byName = (left: ModRecord, right: ModRecord) =>
  left.name.localeCompare(right.name) || Number(isBundled(left)) - Number(isBundled(right));

/** The Profile's installed package shadows a bundled package of the same name. */
function activeMods(records: readonly ModRecord[]): ModRecord[] {
  const installed = records.filter((record) => !isBundled(record));
  const names = new Set(installed.map(({ name }) => name.toLowerCase()));
  return [
    ...installed,
    ...records.filter((record) => isBundled(record) && !names.has(record.name.toLowerCase())),
  ].sort(byName);
}

export const makeModRegistry = Effect.fn("ModRegistry.make")(function* (
  home: string,
  platform: ModRegistryPlatform,
) {
  const readDevelop = (path: string, name?: string) =>
    readDevelopFolder(platform.inspectMain, path, name);
  yield* io(() => mkdir(home, { recursive: true, mode: 0o700 }));
  const root = join(yield* io(() => realpath(home)), "mods");
  const staging = join(root, "staging");
  const packages = join(root, "packages");
  const developRoot = join(root, "develop");
  const bundledRoot = join(root, "bundled");
  const catalogPath = join(root, ".agents", "plugins", "marketplace.json");
  const registryPath = join(root, "registry.json");
  const stages = new Map<string, Stage>();
  const developing = new Map<string, DevelopObservation>();
  /** What went wrong while the current generation of each Mod ran, until Nodex closes. */
  const problems = new Map<
    string,
    { readonly digest: string; readonly messages: readonly ModDiagnosticMessage[] }
  >();
  const watchers = new Map<string, Scope.Closeable>();
  // A Session may keep any root published by its catalog for the lifetime of this Host.
  const referenced = new Set<string>();
  const owner = yield* Effect.scope;
  const lane = yield* Semaphore.make(1);
  const serialize = lane.withPermits(1);
  const events = yield* PubSub.sliding<void>(1);
  // People remove Mods one at a time, far below this window; past it the oldest notices give way.
  const removals = yield* PubSub.sliding<string>(256);
  yield* Effect.addFinalizer(() => PubSub.shutdown(events));
  yield* Effect.addFinalizer(() => PubSub.shutdown(removals));
  const emit = PubSub.publish(events, undefined);
  let revision = 0;
  const saved = yield* io(async () => {
    await rm(staging, { recursive: true, force: true });
    await Promise.all(
      [staging, dirname(catalogPath), packages].map((directory) =>
        mkdir(directory, { recursive: true, mode: 0o700 }),
      ),
    );
    let text: string;
    try {
      text = await readFile(registryPath, "utf8");
    } catch (cause) {
      if (!missing(cause)) throw cause;
      await atomicJson(registryPath, emptyRegistry);
      return emptyRegistry;
    }
    const parsed = registryState.safeParse(
      (() => {
        try {
          return JSON.parse(text);
        } catch {
          return undefined;
        }
      })(),
    );
    if (parsed.success) return parsed.data;
    // Keep an unreadable registry for recovery and restore the bundled defaults.
    // The reviewed packages stay in place, so reinstalling a Mod finds its files again.
    await rename(registryPath, `${registryPath}.unreadable-${Date.now()}`);
    await atomicJson(registryPath, emptyRegistry);
    return emptyRegistry;
  });
  let removedBundled = new Set(saved.removedBundled.map((name) => name.toLowerCase()));
  const save = (entries: readonly ModRecord[], removed: ReadonlySet<string>) =>
    atomicJson(registryPath, { entries, removedBundled: [...removed].sort() });
  const bundled = new Map<string, BundledMod>();
  const bundledNames = new Set<string>();
  const packaged = yield* Effect.forEach(platform.bundledModRoots, readBundledMod, {
    concurrency: 4,
  });
  const bundledRecords: ModRecord[] = [];
  for (const mod of packaged) {
    if (!mod) continue;
    const { name } = mod.package.identity;
    if (bundledNames.has(name.toLowerCase())) continue;
    bundledNames.add(name.toLowerCase());
    const id = modId(name);
    bundled.set(id, mod);
    if (removedBundled.has(name.toLowerCase())) continue;
    const previous = saved.entries.find((record) => isBundled(record) && record.id === id);
    const now = DateTime.formatIso(yield* DateTime.now);
    bundledRecords.push(bundledRecord(mod, now, previous));
  }
  let entries = [...saved.entries.filter((record) => !isBundled(record)), ...bundledRecords].sort(
    byName,
  );
  if (JSON.stringify(entries) !== JSON.stringify(saved.entries))
    yield* io(() => save(entries, removedBundled));
  let active = activeMods(entries);

  const generation = ({ name, digest }: ModRecord) => join(packages, name, digest);
  // Keep intentional person-installed entries compatible with native plugin layouts.
  const publishToCodex = (record: ModRecord) =>
    !isBundled(record) || bundled.get(record.id)?.publishToCodex === true;
  const writeCatalog = (next: readonly ModRecord[]) =>
    atomicJson(catalogPath, {
      name: MODS_MARKETPLACE,
      interface: { displayName: MODS_MARKETPLACE_DISPLAY_NAME },
      plugins: next.filter(publishToCodex).map((record) => ({
        name: record.name,
        source: {
          source: "local",
          path: isReviewed(record)
            ? `./packages/${record.name}/${record.digest}`
            : `./${record.source.kind}/${record.name}`,
        },
        policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" },
        category: "Productivity",
      })),
    });
  const linkDevelop = (record: ModRecord) =>
    io(async () => {
      if (record.source.kind !== "develop") return;
      const link = join(developRoot, record.name);
      await mkdir(developRoot, { recursive: true, mode: 0o700 });
      await rm(link, { force: true });
      await platform.linkDirectory(record.source.path, link);
    });
  const collect = Effect.fnUntraced(function* () {
    const keep = new Set(
      [...referenced, ...entries.filter(isReviewed).map(generation)].map((path) =>
        path.toLowerCase(),
      ),
    );
    yield* io(async () => {
      for (const name of await readdir(packages, { withFileTypes: true })) {
        if (!name.isDirectory() || !pluginPathComponent(name.name)) continue;
        const parent = join(packages, name.name);
        for (const digest of await readdir(parent)) {
          const path = join(parent, digest);
          if (sha256.safeParse(digest).success && !keep.has(path.toLowerCase()))
            await rm(path, { recursive: true, force: true });
        }
      }
    }).pipe(
      Effect.catch((error) => Effect.logWarning("Could not collect old Mod generations", error)),
    );
  });
  const write = Effect.fnUntraced(function* (
    next: readonly ModRecord[],
    nextRemoved = removedBundled,
  ) {
    const sorted = next.toSorted(byName);
    const nextActive = activeMods(sorted);
    yield* io(() => writeCatalog(nextActive));
    // The registry is authoritative. Rebuild its derived marketplace after a failed commit or restart.
    yield* io(() => save(sorted, nextRemoved)).pipe(
      Effect.onError(() => io(() => writeCatalog(active)).pipe(Effect.ignore)),
    );
    const nextIds = new Set(nextActive.map(({ id }) => id));
    const removedIds = active.flatMap(({ id }) => (nextIds.has(id) ? [] : [id]));
    entries = sorted;
    removedBundled = nextRemoved;
    active = nextActive;
    revision++;
    // Storage cleanup needs each removal, even when a Mod is immediately added back.
    if (removedIds.length) yield* PubSub.publishAll(removals, removedIds);
    yield* emit;
    yield* collect();
  });
  const replace = (record: ModRecord) =>
    write([
      ...entries.filter(
        (entry) => entry.id !== record.id || isBundled(entry) !== isBundled(record),
      ),
      record,
    ]);
  const lookup = (id: string) => active.find((entry) => entry.id === id);
  const installedNamed = (name: string) =>
    entries.find((entry) => !isBundled(entry) && entry.name.toLowerCase() === name.toLowerCase());
  const availableBundled = serialize(
    Effect.sync(() =>
      [...bundled.values()]
        .flatMap(({ root, package: pkg }): AvailableBundledMod[] => {
          const { name } = pkg.identity;
          if (installedNamed(name)) return [{ root, package: pkg, availability: "shadowed" }];
          if (removedBundled.has(name.toLowerCase()))
            return [{ root, package: pkg, availability: "removed" }];
          return [];
        })
        .sort((left, right) =>
          left.package.identity.name.localeCompare(right.package.identity.name),
        ),
    ),
  );
  /** Mod names differ by more than case, because they also name directories. */
  const nameTaken = (name: string) => {
    const installed = installedNamed(name);
    return installed !== undefined && installed.name !== name;
  };
  const preview = (
    pkg: AgentPluginPackage,
    root: string,
    folder: string,
    authorizeLogo?: AuthorizeLogo,
  ): ModPackagePreview => {
    const { name, version, description, author } = pkg.identity;
    return {
      folder,
      mod: pkg.mod,
      name,
      version: version ?? null,
      description: description ?? pkg.presentation?.shortDescription ?? null,
      displayName: pkg.presentation?.displayName ?? null,
      developer: pkg.presentation?.developerName ?? author?.name ?? null,
      logoUrl: pkg.presentation?.logo
        ? (authorizeLogo?.(join(root, pkg.presentation.logo)) ?? null)
        : null,
      skills: pkg.skills
        .filter(({ valid }) => valid)
        .map(({ name, description }) => ({ name, description })),
      mcpServers: pkg.mcpServers.map(({ key, transport }) => ({
        key,
        launch:
          transport.type === "stdio"
            ? [transport.command, ...transport.args]
                .map((arg) => (/^[\w./-]+$/u.test(arg) ? arg : JSON.stringify(arg)))
                .join(" ")
            : transport.url.replace(/[?#].*$/u, ""),
      })),
      hookCount: pkg.hooks.reduce(
        (count, hooks) =>
          count + hooks.events.reduce((total, event) => total + event.commands.length, 0),
        0,
      ),
      connectedAppCount: pkg.apps.length,
      agentSupport: describeAgentSupport(pkg),
      ...(isNodexOnly(pkg) && { nodexOnly: true }),
      replacesPluginId: lookup(modId(name)) ? modId(name) : null,
      warnings: pkg.diagnostics.map(({ message }) => message),
    };
  };
  const sourceFolder = Effect.fnUntraced(function* (folder: string) {
    if (!isAbsolute(folder)) return yield* registryError("Choose an absolute folder path.");
    const path = yield* canonicalPackageRoot(folder).pipe(Effect.mapError(packageError));
    if (within(root, path) || within(path, root))
      return yield* registryError("Choose a folder outside the Mod registry.");
    return path;
  });
  const removeStage = Effect.fn("ModRegistry.discard")(function* (id: string) {
    if (!z.uuid().safeParse(id).success) return;
    stages.delete(id);
    yield* io(() => rm(join(staging, id), { recursive: true, force: true }));
  });
  const prepare = Effect.fnUntraced(function* (
    label: string,
    materialize: (
      directory: string,
    ) => Effect.Effect<
      { source: ReviewedModSource; folderDigest: string | null },
      ModRegistryError
    >,
    authorizeLogo?: AuthorizeLogo,
    expected?: ModRecord,
  ) {
    const id = randomUUID();
    const destination = join(staging, id);
    const reviewed = join(destination, "package");
    const reject = (reasons: readonly string[]): FolderPluginPreviewResult => ({
      status: "rejected",
      folder: label,
      reasons,
    });
    return yield* Effect.gen(function* (): Effect.fn.Return<
      FolderPluginPreviewResult,
      ModRegistryError
    > {
      yield* io(() => mkdir(destination, { mode: 0o700 }));
      const { source, folderDigest } = yield* materialize(destination);
      const staged = yield* pluginReader.read(reviewed);
      if (staged.status === "rejected") return reject(staged.reasons.map(({ message }) => message));
      const pkg = staged.package;
      const { name } = pkg.identity;
      if (!pluginPathComponent(name)) return reject(["The package name cannot be used for a Mod."]);
      if (expected && name !== expected.name)
        return reject(["The source now declares a different Mod name."]);
      if (nameTaken(name)) return reject([NAME_TAKEN]);
      stages.set(id, {
        name,
        source,
        digest: pkg.digest,
        folderDigest,
        ...(expected ? { expected } : {}),
      });
      return {
        status: "ready",
        preview: {
          ...preview(pkg, reviewed, label, authorizeLogo),
          stagingId: id,
          source,
          digest: pkg.digest,
        },
      };
    }).pipe(
      Effect.catch((error) => Effect.succeed(reject([error.message]))),
      Effect.ensuring(
        Effect.suspend(() => (stages.has(id) ? Effect.void : removeStage(id).pipe(Effect.ignore))),
      ),
    );
  });
  const stageFolder = (folder: string, authorizeLogo?: AuthorizeLogo, expected?: ModRecord) =>
    prepare(
      folder,
      Effect.fnUntraced(function* (directory) {
        const path = yield* sourceFolder(folder);
        const folderDigest = yield* packageDigest(path);
        yield* copyPackageSubtrees(path, [
          { source: ".", target: join(directory, "package") },
        ]).pipe(Effect.mapError(packageError));
        return { source: { kind: "folder", path }, folderDigest };
      }),
      authorizeLogo,
      expected,
    );
  const stageGit = (input: ModGitInput, authorizeLogo?: AuthorizeLogo, expected?: ModRecord) =>
    prepare(
      input.url,
      Effect.fnUntraced(function* (directory) {
        const { url, ref } = input;
        const checkout = join(directory, "checkout");
        const subdirectory = yield* Effect.try({
          try: () => modGitSubdirectory(input.subdirectory),
          catch: packageError,
        });
        const commit = yield* io((signal) => checkoutModGit(platform.git, checkout, input, signal));
        const path = join(checkout, subdirectory ?? ".");
        if ((yield* io(() => realpath(path))) !== path)
          return yield* registryError("Choose a real package directory inside the Git repository.");
        yield* copyPackageSubtrees(path, [
          { source: ".", target: join(directory, "package") },
        ]).pipe(Effect.mapError(packageError));
        yield* io(() => rm(checkout, { recursive: true, force: true }));
        return {
          source: { kind: "git", url, ref: ref ?? null, commit, subdirectory },
          folderDigest: null,
        };
      }),
      authorizeLogo,
      expected,
    );

  const closeDevelop = Effect.fnUntraced(function* (id: string) {
    const scope = watchers.get(id);
    watchers.delete(id);
    developing.delete(id);
    problems.delete(id);
    // The watcher may be waiting for this same mutation lane.
    if (scope) yield* Scope.close(scope, Exit.void).pipe(Effect.forkIn(owner));
  });
  const observeDevelop = Effect.fnUntraced(function* (record: ModRecord) {
    if (record.source.kind !== "develop") return;
    const path = record.source.path;
    const scope = yield* Scope.fork(owner);
    watchers.set(record.id, scope);
    yield* platform.folderChanges(path).pipe(
      Stream.debounce("150 millis"),
      Stream.runForEach(() =>
        Effect.gen(function* () {
          const result = yield* readDevelop(path, record.name);
          yield* serialize(
            Effect.gen(function* () {
              if (watchers.get(record.id) !== scope) return;
              const current = lookup(record.id);
              if (!current) return;
              const prior = developing.get(record.id);
              const observation = developObservation(record.id, result);
              developing.set(record.id, observation);
              if (result.package && result.package.digest !== current.digest) {
                const { enabled, installedAt, source } = current;
                yield* replace({
                  ...packageRecord(result.package, current),
                  enabled,
                  installedAt,
                  source,
                  updatedAt: result.checkedAt,
                });
              } else if (
                prior?.package?.digest !== result.package?.digest ||
                JSON.stringify(prior?.diagnostics.messages) !==
                  JSON.stringify(observation.diagnostics.messages)
              ) {
                revision++;
                yield* emit;
              }
            }).pipe(Effect.uninterruptible),
          );
        }).pipe(
          Effect.catch((error) => Effect.logWarning("Could not refresh developing Mod", error)),
        ),
      ),
      Effect.forkIn(scope, { uninterruptible: false, startImmediately: true }),
    );
  });
  const readCandidate = Effect.fnUntraced(function* (folder: string) {
    const path = yield* sourceFolder(folder);
    const result = yield* readDevelop(path);
    if (!result.package)
      return yield* registryError(result.messages.map(({ message }) => message).join(" "));
    const { package: pkg } = result;
    if (nameTaken(pkg.identity.name)) return yield* registryError(NAME_TAKEN);
    return { path, pkg, result };
  });
  /** Reads a folder without loading it. */
  const inspectDevelop = Effect.fn("ModRegistry.inspectDevelop")(function* (
    folder: string,
  ): Effect.fn.Return<DevelopCandidate, ModRegistryError> {
    const { path, pkg } = yield* readCandidate(folder);
    const { name } = pkg.identity;
    const source = lookup(modId(name))?.source;
    return {
      path,
      name,
      package: pkg,
      loaded: source?.kind === "develop" && source.path === path,
    };
  });
  const develop = Effect.fn("ModRegistry.develop")(function* (
    folder: string,
    /** What the person approved. A folder that became something else since does not load. */
    approved?: DevelopIdentity,
  ): Effect.fn.Return<ModDevelopment, ModRegistryError> {
    const { path, pkg, result } = yield* readCandidate(folder);
    const { checkedAt } = result;
    const name = pkg.identity.name;
    if (approved && (approved.name !== name || approved.path !== path))
      return yield* registryError("The folder changed after the review. Load it again.");
    const id = modId(name);
    return yield* serialize(
      Effect.gen(function* () {
        if (nameTaken(name)) return yield* registryError(NAME_TAKEN);
        const previous = installedNamed(name);
        const record: ModRecord = {
          ...packageRecord(pkg, previous),
          enabled: previous?.enabled ?? true,
          installedAt: previous?.installedAt ?? checkedAt,
          updatedAt: checkedAt,
          source: { kind: "develop", path },
        };
        yield* linkDevelop(record);
        yield* replace(record).pipe(
          Effect.onError(() =>
            previous ? linkDevelop(previous).pipe(Effect.ignore) : Effect.void,
          ),
        );
        yield* closeDevelop(id);
        const observation = developObservation(id, result);
        developing.set(id, observation);
        yield* observeDevelop(record);
        return { id, diagnostics: observation.diagnostics };
      }).pipe(Effect.uninterruptible),
    );
  });
  const reportProblem = Effect.fn("ModRegistry.reportProblem")(function* (
    id: string,
    digest: string,
    { path, message }: ModDiagnosticMessage,
  ) {
    if (lookup(id)?.digest !== digest) return;
    const earlier = problems.get(id);
    const messages = earlier?.digest === digest ? earlier.messages : [];
    const known = messages.some((other) => other.path === path && other.message === message);
    if (known || messages.length >= MAX_PROBLEMS) return;
    problems.set(id, { digest, messages: [...messages, { path, message, ran: true }] });
    yield* emit;
  });
  const commit = Effect.fn("ModRegistry.commit")(function* (id: string) {
    return yield* serialize(
      Effect.gen(function* () {
        const stage = stages.get(id);
        if (!stage) return yield* registryError("This Mod review has expired.");
        const pluginId = modId(stage.name);
        const previous = installedNamed(stage.name);
        if (nameTaken(stage.name)) return yield* registryError(NAME_TAKEN);
        if (
          stage.expected &&
          (!previous ||
            previous.digest !== stage.expected.digest ||
            JSON.stringify(previous.source) !== JSON.stringify(stage.expected.source))
        )
          return yield* registryError("The installed Mod changed. Prepare the update again.");
        const reviewed = join(staging, id, "package");
        const confirmed = yield* pluginReader.read(reviewed);
        if (confirmed.status !== "loaded" || confirmed.package.digest !== stage.digest)
          return yield* registryError("The reviewed package changed. Prepare it again.");
        if (stage.source.kind === "folder") {
          const current = yield* packageDigest(stage.source.path).pipe(
            Effect.orElseSucceed(() => null),
          );
          if (current !== stage.folderDigest)
            return yield* registryError(
              "The source folder changed after review. Prepare it again.",
            );
        }
        const now = DateTime.formatIso(yield* DateTime.now);
        const record: ModRecord = {
          ...packageRecord(confirmed.package),
          source: stage.source,
          enabled: previous?.enabled ?? true,
          installedAt: previous?.installedAt ?? now,
          updatedAt: now,
        };
        const target = generation(record);
        const existing = yield* packageDigest(target).pipe(Effect.orElseSucceed(() => null));
        const moved = existing !== stage.digest;
        if (moved)
          yield* io(async () => {
            await mkdir(dirname(target), { recursive: true, mode: 0o700 });
            await rename(reviewed, target);
          });
        yield* replace(record).pipe(
          Effect.onError(() =>
            moved ? io(() => rename(target, reviewed)).pipe(Effect.ignore) : Effect.void,
          ),
        );
        yield* closeDevelop(pluginId);
        if (previous?.source.kind === "develop")
          yield* io(() => rm(join(developRoot, previous.name), { force: true })).pipe(
            Effect.ignore,
          );
        yield* removeStage(id).pipe(Effect.ignore);
        return record;
      }).pipe(Effect.uninterruptible),
    );
  });
  const update = Effect.fn("ModRegistry.update")(function* (
    id: string,
    authorizeLogo?: AuthorizeLogo,
  ) {
    const current = lookup(id);
    if (!current) return yield* registryError("The Mod was not found.", "not_found");
    if (current.source.kind === "bundled")
      return yield* registryError("Bundled Mods update with Nodex.", "unsupported");
    if (current.source.kind === "develop") return { status: "current" } satisfies ModUpdateResult;
    const source = current.source;
    const review = yield* source.kind === "folder"
      ? stageFolder(source.path, authorizeLogo, current)
      : stageGit(
          {
            url: source.url,
            ...(source.ref !== null ? { ref: source.ref } : {}),
            ...(source.subdirectory !== null ? { subdirectory: source.subdirectory } : {}),
          },
          authorizeLogo,
          current,
        );
    if (review.status === "rejected" || review.preview.digest !== current.digest) return review;
    yield* removeStage(review.preview.stagingId).pipe(Effect.ignore);
    return { status: "current" } satisfies ModUpdateResult;
  });
  const uninstall = Effect.fn("ModRegistry.uninstall")(function* (
    id: string,
    expectedSource?: ModSourceKind,
  ) {
    return yield* serialize(
      Effect.gen(function* () {
        const record = lookup(id);
        if (!record || (expectedSource !== undefined && record.source.kind !== expectedSource))
          return false;
        const nextRemoved = isBundled(record)
          ? new Set([...removedBundled, record.name.toLowerCase()])
          : removedBundled;
        yield* write(
          entries.filter((entry) => entry !== record),
          nextRemoved,
        );
        yield* closeDevelop(id);
        if (record.source.kind === "develop")
          yield* io(() => rm(join(developRoot, record.name), { force: true })).pipe(Effect.ignore);
        return true;
      }).pipe(Effect.uninterruptible),
    );
  });
  const installBundled = Effect.fn("ModRegistry.installBundled")(function* (id: string) {
    return yield* serialize(
      Effect.gen(function* () {
        const mod = bundled.get(id);
        if (!mod) return yield* registryError("The Mod is not available from Nodex.", "not_found");
        const { name } = mod.package.identity;
        if (installedNamed(name))
          return yield* registryError(
            "A Mod with this name is already installed.",
            "policy_denied",
          );
        const current = lookup(id);
        if (current) return current;
        const record = bundledRecord(mod, DateTime.formatIso(yield* DateTime.now));
        const nextRemoved = new Set(removedBundled);
        nextRemoved.delete(name.toLowerCase());
        yield* write([...entries, record], nextRemoved);
        return record;
      }).pipe(Effect.uninterruptible),
    );
  });
  const setEnabled = Effect.fn("ModRegistry.setEnabled")(function* (id: string, enabled: boolean) {
    yield* serialize(
      Effect.gen(function* () {
        const record = lookup(id);
        if (!record) return yield* registryError("The Mod was not found.", "not_found");
        if (record.enabled === enabled) return;
        yield* replace({ ...record, enabled });
      }).pipe(Effect.uninterruptible),
    );
  });

  /** Adds what went wrong while this generation ran to what Nodex found reading it. */
  const withProblems = (
    { id, updatedAt }: ModRecord,
    pkg: AgentPluginPackage | null,
    read: ModDiagnostics | null = null,
  ): ModDiagnostics | null => {
    const ran = problems.get(id);
    if (!ran || ran.digest !== pkg?.digest) return read;
    return {
      ...(read ?? { id, checkedAt: updatedAt, status: "loaded" }),
      messages: [...(read?.messages ?? []), ...ran.messages],
    };
  };
  const read = Effect.fnUntraced(function* (record: ModRecord): Effect.fn.Return<RegisteredMod> {
    if (record.source.kind === "bundled") {
      const { root, package: pkg } = bundled.get(record.id)!;
      return { record, root, package: pkg, diagnostics: withProblems(record, pkg) };
    }
    if (record.source.kind === "develop") {
      const { package: pkg = null, diagnostics } = developing.get(record.id) ?? {};
      return {
        record,
        root: record.source.path,
        package: pkg,
        diagnostics: withProblems(record, pkg, diagnostics),
      };
    }
    const root = generation(record);
    const read = yield* pluginReader.read(root);
    const pkg =
      read.status === "loaded" && read.package.digest === record.digest ? read.package : null;
    return { record, root, package: pkg, diagnostics: withProblems(record, pkg) };
  });
  const readPackage = (id: string) =>
    serialize(
      Effect.suspend(() => {
        const record = lookup(id);
        return record ? read(record) : Effect.succeed(null);
      }),
    );
  const inventory = serialize(
    Effect.suspend(() => Effect.forEach(active, read, { concurrency: 4 })),
  );
  const codexInventory = serialize(
    Effect.suspend(() => Effect.forEach(active.filter(publishToCodex), read, { concurrency: 4 })),
  );
  const readCatalog = serialize(
    Effect.gen(function* () {
      const observation = revision;
      const mods = yield* Effect.forEach(
        active.filter(({ enabled }) => enabled),
        read,
        { concurrency: 4 },
      );
      for (const { record, root, package: pkg } of mods)
        if (pkg && isReviewed(record)) referenced.add(root);
      return { mods, isCurrent: Effect.sync(() => revision === observation) };
    }),
  );

  yield* io(() => rm(developRoot, { recursive: true, force: true }));
  yield* io(async () => {
    await rm(bundledRoot, { recursive: true, force: true });
    for (const { package: pkg, root, publishToCodex } of bundled.values()) {
      if (!publishToCodex) continue;
      await mkdir(bundledRoot, { recursive: true, mode: 0o700 });
      await platform.linkDirectory(root, join(bundledRoot, pkg.identity.name));
    }
  });
  const developingRecords = entries.filter(({ source }) => source.kind === "develop");
  for (const record of developingRecords) {
    if (record.source.kind !== "develop") continue;
    const result = yield* readDevelop(record.source.path, record.name);
    developing.set(record.id, developObservation(record.id, result));
    yield* linkDevelop(record);
  }
  yield* io(() => writeCatalog(active));
  yield* collect();
  for (const record of developingRecords) yield* observeDevelop(record);
  return {
    root,
    catalogPath,
    list: Effect.sync(() => active),
    readPackage,
    inventory,
    availableBundled,
    codexInventory,
    readCatalog,
    prepareFolder: (folder: string, authorizeLogo?: AuthorizeLogo) =>
      stageFolder(folder, authorizeLogo),
    prepareGit: (input: ModGitInput, authorizeLogo?: AuthorizeLogo) =>
      stageGit(input, authorizeLogo),
    commit,
    discard: (id: string) => serialize(removeStage(id)),
    update,
    preview,
    inspectDevelop,
    develop,
    /** Remembers what went wrong in an open view or the background module of this generation. */
    reportProblem,
    uninstall,
    installBundled,
    setEnabled,
    changes: Stream.fromPubSub(events),
    removals: Stream.fromPubSub(removals),
  };
});

interface DevelopObservation {
  readonly package: AgentPluginPackage | null;
  readonly diagnostics: ModDiagnostics;
}

function developObservation(
  id: string,
  result: Effect.Success<ReturnType<typeof readDevelopFolder>>,
): DevelopObservation {
  return {
    package: result.package,
    diagnostics: {
      id,
      checkedAt: result.checkedAt,
      status: result.rejected ? "rejected" : "loaded",
      messages: result.messages,
    },
  };
}

export class ModRegistry extends Context.Service<
  ModRegistry,
  Effect.Success<ReturnType<typeof makeModRegistry>>
>()("nodex/host/mods/ModRegistry") {
  static readonly live = (home: string, platform: ModRegistryPlatform) =>
    Layer.effect(ModRegistry, makeModRegistry(home, platform));
}
