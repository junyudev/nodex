import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Hash from "effect/Hash";
import * as PubSub from "effect/PubSub";
import * as RcMap from "effect/RcMap";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import path from "node:path";
import type { SkillsListResponse } from "@nodex/codex-app-server-protocol/v2/SkillsListResponse";
import type { SkillMetadata } from "@nodex/codex-app-server-protocol/v2/SkillMetadata";
import { claudeAgent } from "../../shared/agents/claude";
import { CODEX_BINDING, codexAgent } from "../../shared/agents/codex";
import { agentDefinition } from "../../shared/agents/registry";
import type { AgentSkillFolder } from "../../shared/agents/definition";
import type {
  SkillAgentAvailability,
  SkillDocument,
  SkillInput,
  SkillInventoryContext,
  SkillInventoryEntry,
  SkillInventorySnapshot,
  SkillLocation,
  SkillReader,
  SkillResult,
  SkillSaveResult,
  SkillScope,
  SkillToggle,
  SkillTransferResult,
} from "../../shared/skill-inventory";
import type { AgentInstanceHome } from "../agent-instance-home";
import * as files from "../platform/node/SkillFilesNode";
import { localFileWatchHost, type FileWatchHost } from "../file-watch-host";
import { observeInventoryFiles } from "./InventoryFileWatch";

export type ClaudeSkillSettings = {
  readonly skillOverrides?: Readonly<Record<string, string>>;
  readonly skillOverrideSources?: readonly {
    readonly source: "user" | "project" | "local" | "managed" | "flag";
    readonly path?: string;
    readonly skillOverrides?: Readonly<Record<string, string>>;
    readonly hasPolicyHelper: boolean;
  }[];
};

export interface SkillInventoryScope {
  readonly binding: string;
  readonly projectRoots: readonly string[];
  readonly instances: readonly AgentInstanceHome[];
  readonly claudeConfigurations: ReadonlyMap<
    string,
    (cwd: string | null) => Effect.Effect<ClaudeSkillSettings, unknown>
  >;
}

interface SkillInventoryPorts {
  readonly hostId: string;
  readonly resolve: (
    context: SkillInventoryContext,
  ) => Effect.Effect<SkillInventoryScope, files.SkillFileError>;
  readonly codexList: (context: SkillInput<"list">) => Effect.Effect<SkillsListResponse, unknown>;
  readonly codexSetEnabled: (
    context: SkillInventoryContext,
    path: string,
    enabled: boolean,
  ) => Effect.Effect<void, files.SkillFileError>;
  readonly trashDirectory: (directory: string) => Effect.Effect<void, files.SkillFileError>;
  readonly refreshComposers: Effect.Effect<void>;
  readonly changes: Stream.Stream<unknown>;
  readonly watchHost?: FileWatchHost;
  readonly fileLane?: Semaphore.Semaphore;
  readonly runInProject?: <A, E>(
    projectId: string | null,
    effect: Effect.Effect<A, E>,
  ) => Effect.Effect<A, E>;
}

class InventoryRead implements Equal.Equal {
  private readonly key: string;

  constructor(
    readonly input: SkillInput<"list">,
    readonly scope: SkillInventoryScope,
    revision: number,
  ) {
    this.key = JSON.stringify([input.hostId, input.projectId, scope.binding, revision]);
  }

  [Equal.symbol](that: Equal.Equal): boolean {
    return that instanceof InventoryRead && this.key === that.key;
  }

  [Hash.symbol](): number {
    return Hash.string(this.key);
  }
}

interface RootReader {
  readonly reader: SkillReader;
  readonly folderOrder: number;
  readonly cwd?: string;
  readonly claudeHome?: string;
}

interface SkillObservation extends RootReader {
  readonly folderName: string;
  readonly link: string | null;
}

type Location = Omit<SkillLocation, "skills" | "links" | "readers"> & {
  readonly realDirectory: string;
  readonly entries: Map<string, string | null>;
  readers: RootReader[];
  writable: boolean;
  /** An Agent offers it for new skills, so it is listed while it holds none. */
  destination: boolean;
};

interface Candidate {
  readonly id: string;
  readonly directory: string;
  readonly locations: Set<Location>;
  readonly linkedFrom: Set<string>;
  readonly observations: Map<string, SkillObservation>;
  readonly native: SkillMetadata[];
  protected: boolean;
}

interface ClaudeToggleSettings {
  readonly file: string;
  readonly name: string;
  readonly policy: string;
  readonly expectedOverride: string | undefined;
}

interface Target {
  readonly row: SkillInventoryEntry;
  readonly codexPath: string | undefined;
  readonly claudeSettings: ReadonlyMap<string, ClaudeToggleSettings>;
}

const codex = { agent: codexAgent.driver, instanceId: CODEX_BINDING.instanceId } as const;
const nativeCodexReader = { reader: codex, folderOrder: Number.POSITIVE_INFINITY };
const readerKey = ({ agent, instanceId }: SkillReader) => `${agent}:${instanceId}`;
const skillGroupKey = (reader: string, name: string) => JSON.stringify([reader, name]);
const unavailable = (reason: string): SkillToggle => ({ status: "unavailable", reason });
const ok = <T>(value: T) => ({ status: "ok" as const, value });
const error = (code: files.SkillFileError["code"], message: string) =>
  new files.SkillFileError(code, message);
const io = <T>(operation: () => Promise<T>) =>
  Effect.tryPromise({
    try: operation,
    catch: (cause) =>
      cause instanceof files.SkillFileError
        ? cause
        : error("io", "The skill files could not be accessed."),
  });
const skillId = (host: string, directory: string) => files.skillIdentity("skill", host, directory);
const overrideFor = (overrides: Readonly<Record<string, string>> | undefined, name: string) =>
  overrides && Object.hasOwn(overrides, name) ? overrides[name] : undefined;

function summarizeCodex(candidate: Candidate, invocationName: string): SkillAgentAvailability {
  const first = candidate.native[0];
  const state =
    !first || !candidate.native.every((skill) => skill.enabled === first.enabled)
      ? "unknown"
      : first.enabled
        ? "enabled"
        : "disabled";
  return {
    ...codex,
    invocationName: first?.name ?? invocationName,
    state,
    discovery: first ? "available" : "unverified",
    toggle:
      first && state !== "unknown" && !candidate.protected
        ? { status: "available", scope: "user" }
        : unavailable(
            candidate.protected
              ? "This skill is managed by its source."
              : "Codex has not confirmed this skill.",
          ),
  };
}

function summarizeClaude(
  candidate: Candidate,
  observation: RootReader,
  name: string,
  settings: ClaudeSkillSettings | undefined,
  shadowed: boolean,
  ambiguous: boolean,
  valid: boolean,
): { availability: SkillAgentAvailability; settingsFile?: string } {
  const { reader, cwd, claudeHome } = observation;
  const userFile = claudeHome ? path.join(claudeHome, "settings.json") : null;
  const localFile = cwd ? path.join(cwd, ".claude", "settings.local.json") : null;
  const file = localFile ?? userFile;
  const sourceKind = localFile ? "local" : "user";
  const sources = settings?.skillOverrideSources;
  const effective = overrideFor(settings?.skillOverrides, name);
  const sourceMatches = sources?.filter((source) => source.source === sourceKind) ?? [];
  const known = sources && sourceMatches.every((source) => source.path === file);
  const covered =
    effective !== undefined &&
    sources?.some((source) => overrideFor(source.skillOverrides, name) !== undefined);
  const blocked = sources?.some(
    (source) =>
      source.hasPolicyHelper ||
      source.source === "managed" ||
      source.source === "flag" ||
      (source.source !== sourceKind && overrideFor(source.skillOverrides, name) !== undefined),
  );
  const allowed =
    valid &&
    !shadowed &&
    !ambiguous &&
    !candidate.protected &&
    file &&
    known &&
    !blocked &&
    (effective === undefined || covered);
  return {
    availability: {
      ...reader,
      invocationName: name,
      state: settings && valid ? (effective === "off" ? "disabled" : "enabled") : "unknown",
      discovery: shadowed ? "shadowed" : valid ? "available" : "unverified",
      toggle: allowed
        ? { status: "available", scope: localFile ? "project" : "user" }
        : unavailable(
            shadowed || ambiguous
              ? "Claude settings apply to every skill with this name."
              : "The effective Claude settings cannot be changed safely here.",
          ),
    },
    ...(allowed ? { settingsFile: file } : {}),
  };
}

export const makeSkillInventory = (ports: SkillInventoryPorts) =>
  Effect.gen(function* () {
    // One lane covers all aliases and both ends of a move, including concurrent windows.
    const mutations = ports.fileLane ?? (yield* Semaphore.make(1));
    const settingsMutations = yield* Semaphore.make(1);
    const inventoryRevision = yield* Ref.make(0);
    const changes = yield* PubSub.sliding<string>(32);
    const composerChanges = yield* PubSub.sliding<string>(1);
    yield* Effect.addFinalizer(() => PubSub.shutdown(changes));
    yield* Effect.addFinalizer(() => PubSub.shutdown(composerChanges));
    const refreshComposers = ports.refreshComposers.pipe(
      Effect.andThen(PubSub.publish(composerChanges, ports.hostId)),
      Effect.asVoid,
    );

    const resolveScope = (input: SkillInventoryContext) =>
      input.hostId === ports.hostId
        ? ports.resolve(input)
        : Effect.fail(error("unavailable", "Skills are available on the local host."));
    const buildInventory = Effect.fn("SkillInventory.inventory")(function* (
      input: SkillInput<"list">,
      scope: SkillInventoryScope,
    ) {
      const locations = new Map<string, Location>();
      const candidates = new Map<string, Candidate>();
      const skillGroups = new Map<string, { firstFolder: number; directories: Set<string> }>();
      const watchPaths = new Map<string, boolean>();
      const watchPath = (file: string, recursive = false) => {
        watchPaths.set(file, recursive || watchPaths.get(file) === true);
      };
      const health = new Map<string, SkillInventorySnapshot["sources"][number]>();
      const report = (reader: SkillReader, error: string | null) => {
        if (!health.has(readerKey(reader)) || error)
          health.set(readerKey(reader), { ...reader, error });
      };
      const locationFor = (
        directory: string,
        scope: SkillScope,
        exists: boolean,
        writable: boolean,
        realDirectory = directory,
      ) => {
        const previous = locations.get(realDirectory);
        if (previous) {
          if (scope === "plugin" || scope === "system") previous.writable = false;
          return previous;
        }
        const value: Location = {
          id: files.skillIdentity("location", input.hostId, realDirectory),
          directory,
          realDirectory,
          scope,
          exists,
          writable,
          readers: [],
          entries: new Map(),
          destination: false,
        };
        locations.set(realDirectory, value);
        return value;
      };
      const add = (
        location: Location,
        directory: string,
        observation: RootReader,
        link: string | null,
        native?: SkillMetadata,
      ) => {
        let candidate = candidates.get(directory);
        if (!candidate) {
          candidate = {
            id: skillId(input.hostId, directory),
            directory,
            locations: new Set(),
            linkedFrom: new Set(),
            observations: new Map(),
            native: [],
            protected: false,
          };
          candidates.set(directory, candidate);
        }
        candidate.locations.add(location);
        const previousLink = location.entries.get(candidate.id);
        if (previousLink === undefined || (link && (!previousLink || link < previousLink)))
          location.entries.set(candidate.id, link);
        if (link) candidate.linkedFrom.add(link);
        if (native) {
          candidate.native.push(native);
          candidate.protected = true;
        }

        const folderName = path.basename(link ?? directory);
        const key = readerKey(observation.reader);
        const previous = candidate.observations.get(key);
        const { folderOrder } = observation;
        // A reader gets one invocation per real skill. Within a folder, prefer a direct path.
        if (
          !previous ||
          folderOrder < previous.folderOrder ||
          (folderOrder === previous.folderOrder && previous.link && !link)
        )
          candidate.observations.set(key, { ...observation, folderName, link });
        if (agentDefinition(observation.reader.agent).skillFolders?.sameNameSkillsCoexist) return;
        const groupKey = skillGroupKey(key, folderName);
        const group = skillGroups.get(groupKey) ?? {
          firstFolder: folderOrder,
          directories: new Set(),
        };
        group.firstFolder = Math.min(group.firstFolder, folderOrder);
        group.directories.add(directory);
        skillGroups.set(groupKey, group);
      };
      const scan = Effect.fn("SkillInventory.scan")(function* (
        root: Awaited<ReturnType<typeof files.resolveSkillRoot>>,
        kind: "user" | "project",
        observation: RootReader,
        recursive: boolean,
        destination: boolean,
      ) {
        const { directory, realDirectory, exists, links } = root;
        for (const link of links) watchPath(link);
        if (!realDirectory)
          return yield* Effect.fail(error("unsafe", "The skill location is not a directory."));
        watchPath(realDirectory, true);
        const writable = yield* io(() => files.canWrite(realDirectory));
        const location = locationFor(directory, kind, exists, writable, realDirectory);
        location.readers.push(observation);
        location.destination ||= destination;
        if (!exists) return;
        const scanned = yield* io(() =>
          files.scanSkillDirectories(realDirectory, directory, recursive),
        );
        for (const [link, target] of scanned.links) {
          watchPath(link);
          if (target && target !== realDirectory && !files.isContained(realDirectory, target))
            watchPath(target, true);
        }
        for (const skill of scanned.skills) add(location, skill.directory, observation, skill.link);
      });
      const scanRoot = (
        base: string,
        relative: string,
        kind: "user" | "project",
        reader: RootReader,
        folder: Pick<AgentSkillFolder, "recursive" | "destination">,
      ) =>
        io(() => files.resolveSkillRoot(base, relative)).pipe(
          Effect.flatMap((root) =>
            scan(root, kind, reader, !!folder.recursive, !!folder.destination),
          ),
          Effect.catch(() =>
            Effect.sync(() => report(reader.reader, "A skill location could not be read safely.")),
          ),
        );

      const canonical = (root: string) =>
        io(() => files.canonicalBase(root)).pipe(Effect.orElseSucceed(() => null));
      const projectRoots = yield* Effect.forEach(scope.projectRoots, canonical);
      const cwds = [...new Set(projectRoots.filter((cwd) => cwd !== null))];
      const configurations = new Map<string, ClaudeSkillSettings>();
      const claudeProbes: Effect.Effect<void>[] = [];
      for (const instance of scope.instances) {
        const { agent, instanceId, home, userHome, sharedHome } = instance;
        const definition = agentDefinition(agent);
        const folders = definition.skillFolders?.folders;
        if (instance.connection || !folders) continue;
        const reader = { agent, instanceId };
        const claudeHome = agent === claudeAgent.driver && home ? yield* canonical(home) : null;
        report(
          reader,
          agent === claudeAgent.driver && !claudeHome
            ? "The Claude Profile directory could not be resolved."
            : null,
        );

        for (const [folderOrder, folder] of folders.entries()) {
          if (folder.compatibility && !instance.compatibility.skills) continue;
          const observation = { reader, folderOrder, claudeHome: claudeHome ?? undefined };
          if (folder.base === "project") {
            if (instance.projectFiles === false) continue;
            for (const cwd of cwds) {
              yield* scanRoot(cwd, folder.path, "project", { ...observation, cwd }, folder);
            }
            continue;
          }
          const base = folder.base === "home" ? home : userHome;
          if (!base) continue;
          yield* scanRoot(base, folder.path, "user", observation, folder);

          if (
            agent === codexAgent.driver &&
            folder.base === "home" &&
            sharedHome &&
            base !== sharedHome
          ) {
            // The account overlay points to the shared root, which can itself be retargeted.
            yield* io(() => files.resolveSkillRoot(sharedHome, folder.path)).pipe(
              Effect.tap(({ directory }) => Effect.sync(() => watchPath(directory))),
              Effect.ignore,
            );
          }
        }

        const configurationFor =
          claudeHome && agent === claudeAgent.driver
            ? scope.claudeConfigurations.get(instanceId)
            : undefined;
        if (!configurationFor) continue;
        const probeCwds = cwds.length ? cwds : [null];
        for (const cwd of probeCwds) {
          claudeProbes.push(
            configurationFor(cwd).pipe(
              Effect.match({
                onFailure: () =>
                  report(reader, "Claude's effective skill settings are unavailable."),
                onSuccess: (configuration) => {
                  configurations.set(JSON.stringify([reader.instanceId, cwd]), configuration);
                },
              }),
            ),
          );
        }
      }

      const codexProbe = ports.codexList(input).pipe(
        Effect.match({
          onFailure: () => {
            report(codex, "Codex skill availability is unavailable.");
            return [] as SkillMetadata[];
          },
          onSuccess: ({ data }) => {
            if (data.some((entry) => entry.errors.length))
              report(codex, "Codex reported incomplete skill discovery.");
            return data.flatMap((entry) => entry.skills);
          },
        }),
      );
      const [native] = yield* Effect.all(
        [codexProbe, Effect.all(claudeProbes, { concurrency: 3 })],
        { concurrency: 2 },
      );
      for (const skill of native) {
        if (skill.scope === "repo" && !scope.projectRoots.length) continue;
        if (!path.isAbsolute(skill.path) || path.basename(skill.path) !== "SKILL.md") continue;
        const directory = yield* io(() =>
          files.resolveSkillDirectory(path.dirname(skill.path)),
        ).pipe(Effect.orElseSucceed(() => null));
        if (!directory) continue;
        const candidate = candidates.get(directory);
        const protectedScope = skill.pluginId
          ? "plugin"
          : skill.scope === "admin" || skill.scope === "system"
            ? "system"
            : null;
        if (protectedScope) {
          const location = locationFor(path.dirname(directory), protectedScope, true, false);
          location.readers.push(nativeCodexReader);
          watchPath(location.realDirectory, true);
          add(location, directory, nativeCodexReader, null, skill);
        } else if (candidate?.observations.has(readerKey(codex))) {
          candidate.native.push(skill);
        }
      }

      const targets = new Map<string, Target>();
      for (const candidate of candidates.values()) {
        const { id, directory } = candidate;
        const name = path.basename(directory);
        const manifest = yield* io(() => files.readManifest(directory)).pipe(Effect.result);
        const metadata =
          manifest._tag === "Success"
            ? files.manifestMetadata(manifest.success.markdown, name)
            : { name, description: "", parseError: manifest.failure.message };
        const parent = path.dirname(directory);
        const direct = [...candidate.locations].some(
          (location) => location.writable && parent === location.realDirectory,
        );
        const writable =
          manifest._tag === "Success" &&
          !candidate.protected &&
          (direct ||
            (candidate.linkedFrom.size > 0 && (yield* io(() => files.canWrite(parent))))) &&
          (yield* io(() => files.canWrite(directory)));
        const claudeSettings = new Map<string, ClaudeToggleSettings>();
        const agents = [...candidate.observations.entries()].map(
          ([key, observation]): SkillAgentAvailability => {
            const name = observation.folderName;
            const { reader } = observation;
            if (reader.agent === codexAgent.driver)
              return summarizeCodex(candidate, observation.link ? name : metadata.name);
            const group = skillGroups.get(skillGroupKey(key, name));
            const shadowed = group !== undefined && group.firstFolder < observation.folderOrder;
            if (reader.agent !== claudeAgent.driver) {
              return {
                ...reader,
                invocationName: name,
                state: "unknown",
                discovery: shadowed ? "shadowed" : "available",
                toggle: unavailable(
                  `Turn this skill on or off in ${agentDefinition(reader.agent).label}`,
                ),
              };
            }
            const skillCwds = observation.cwd ? [observation.cwd] : cwds;
            const effectiveCwds = skillCwds.length ? skillCwds : [null];
            const policies = effectiveCwds.map((cwd) =>
              configurations.get(JSON.stringify([observation.reader.instanceId, cwd])),
            );
            const summaries = policies.map((settings) =>
              summarizeClaude(
                candidate,
                observation,
                name,
                settings,
                shadowed,
                (group?.directories.size ?? 0) > 1,
                metadata.parseError === null,
              ),
            );
            const primary = summaries[0];
            const sameState = summaries.every(
              ({ availability }) => availability.state === primary.availability.state,
            );
            const sameFile =
              primary.settingsFile &&
              summaries.every(({ settingsFile }) => settingsFile === primary.settingsFile);
            if (sameFile && primary.settingsFile)
              claudeSettings.set(key, {
                file: primary.settingsFile,
                name,
                policy: JSON.stringify(policies),
                expectedOverride: overrideFor(
                  policies[0]?.skillOverrideSources?.find(
                    ({ path }) => path === primary.settingsFile,
                  )?.skillOverrides,
                  name,
                ),
              });
            return {
              ...primary.availability,
              state: sameState ? primary.availability.state : ("unknown" as const),
              toggle: sameFile
                ? primary.availability.toggle
                : primary.availability.toggle.status === "available"
                  ? unavailable("Claude settings differ across the Project's source directories.")
                  : primary.availability.toggle,
            };
          },
        );
        const row = {
          id,
          directory,
          manifestPath: path.join(directory, "SKILL.md"),
          writable,
          agents,
          linkedFrom: [...candidate.linkedFrom].toSorted(),
          ...metadata,
        };
        targets.set(id, { row, codexPath: candidate.native[0]?.path, claudeSettings });
      }
      const snapshot: SkillInventorySnapshot = {
        generation: scope.binding,
        // A folder that holds no skill is listed only where an Agent offers it for new ones.
        locations: [...locations.values()]
          .filter(({ entries, destination }) => entries.size > 0 || destination)
          .map(({ id, directory, scope, exists, writable, readers, entries }) => ({
            id,
            directory,
            scope,
            exists,
            writable,
            readers: [
              ...new Map(readers.map(({ reader }) => [readerKey(reader), reader])).values(),
            ],
            skills: [...entries.keys()]
              .map((id) => targets.get(id)!.row)
              .toSorted((a, b) => a.directory.localeCompare(b.directory)),
            links: Object.fromEntries(
              [...entries].filter((entry): entry is [string, string] => entry[1] !== null),
            ),
          })),
        sources: [...health.values()],
      };
      return {
        snapshot,
        targets,
        locations: new Map([...locations.values()].map((root) => [root.id, root])),
        watchPaths,
        scope,
      };
    });

    const inventory = (input: SkillInput<"list">) =>
      resolveScope(input).pipe(Effect.flatMap((scope) => buildInventory(input, scope)));
    const inventoryReads = yield* RcMap.make({
      lookup: ({ input, scope }: InventoryRead) => buildInventory(input, scope),
      // List and watch attach through separate IPC calls and can arrive across completion.
      idleTimeToLive: "1 second",
    });
    const readInventory = Effect.fnUntraced(function* (input: SkillInput<"list">) {
      const scope = yield* resolveScope(input);
      const revision = yield* input.forceRefresh
        ? Ref.updateAndGet(inventoryRevision, (value) => value + 1)
        : Ref.get(inventoryRevision);
      return yield* Effect.scoped(
        RcMap.get(inventoryReads, new InventoryRead(input, scope, revision)),
      );
    });

    const target = (
      current: Effect.Success<ReturnType<typeof inventory>>,
      id: string,
      write = false,
    ) => {
      const value = current.targets.get(id);
      if (!value)
        return Effect.fail(error("unavailable", "The skill is no longer in this inventory."));
      if (write && !value.row.writable)
        return Effect.fail(error("read_only", "The skill is read-only."));
      return Effect.succeed(value);
    };
    const destination = (current: Effect.Success<ReturnType<typeof inventory>>, id: string) => {
      const value = current.locations.get(id);
      if (!value?.writable)
        return Effect.fail(error("read_only", "The skill location is unavailable or read-only."));
      return Effect.succeed(value);
    };
    const readDocument = ({
      directory,
      id,
      writable,
    }: Pick<SkillInventoryEntry, "directory" | "id" | "writable">) =>
      io(async () => {
        const manifest = await files.readManifest(directory);
        const listed = await files.listSkillFiles(directory);
        const document: SkillDocument = {
          skillId: id,
          markdown: manifest.markdown,
          revision: manifest.revision,
          writable,
          files: listed,
        };
        return { manifest, document };
      });
    const document = (entry: Parameters<typeof readDocument>[0]) =>
      readDocument(entry).pipe(Effect.map(({ document }) => document));
    const asResult = <T>(
      effect: Effect.Effect<T, files.SkillFileError>,
    ): Effect.Effect<SkillResult<T>> =>
      effect.pipe(Effect.match({ onSuccess: ok, onFailure: files.skillFailure }));
    const mutate = <A>(
      input: SkillInventoryContext,
      operation: Effect.Effect<A, files.SkillFileError>,
      lane = mutations,
    ) => {
      const serialized = lane.withPermits(1)(Effect.uninterruptible(operation));
      return (ports.runInProject?.(input.projectId, serialized) ?? serialized).pipe(
        Effect.ensuring(
          Ref.update(inventoryRevision, (value) => value + 1).pipe(
            Effect.andThen(PubSub.publish(changes, input.hostId)),
            Effect.andThen(refreshComposers),
          ),
        ),
        Effect.catch((cause) => Effect.succeed(files.skillFailure(cause))),
      );
    };
    const recheck = (input: SkillInventoryContext, binding: string) =>
      ports
        .resolve(input)
        .pipe(
          Effect.flatMap((latest) =>
            latest.binding === binding
              ? Effect.void
              : Effect.fail(error("unavailable", "The skill inventory scope changed.")),
          ),
        );
    const staged = <A>(
      root: Location,
      slug: string,
      operation: (stage: files.StagedSkill) => Effect.Effect<A, files.SkillFileError>,
    ) =>
      Effect.acquireUseRelease(
        io(() => files.stageSkill(root.realDirectory, slug)),
        operation,
        (stage) => io(() => files.discardSkillStage(stage)).pipe(Effect.ignore),
      );
    const conflict = (entry: SkillInventoryEntry) =>
      document(entry).pipe(Effect.map((document) => ({ status: "conflict" as const, document })));

    return {
      composerChanges: Stream.fromPubSub(composerChanges),
      list: (input: SkillInput<"list">) =>
        asResult(readInventory(input).pipe(Effect.map(({ snapshot }) => snapshot))),
      readDocument: (input: SkillInput<"readDocument">) =>
        asResult(
          Effect.gen(function* () {
            const entry = yield* target(yield* inventory(input), input.skillId);
            return yield* document(entry.row);
          }),
        ),
      writeDocument: (input: SkillInput<"writeDocument">): Effect.Effect<SkillSaveResult> =>
        mutate(
          input,
          Effect.gen(function* () {
            const current = yield* inventory(input);
            const { row } = yield* target(current, input.skillId, true);
            const before = yield* io(() => files.readManifest(row.directory));
            if (before.revision !== input.baseRevision) return yield* conflict(row);
            yield* recheck(input, current.scope.binding);
            const saved = yield* io(() =>
              files.replaceFile(
                row.manifestPath,
                files.manifestBytes(input.markdown),
                before.mode,
                async () =>
                  (await files.readManifest(row.directory)).revision === input.baseRevision,
              ),
            );
            if (!saved) return yield* conflict(row);
            const latest = yield* readDocument(row);
            return saved.matches(latest.manifest)
              ? ok(latest.document)
              : { status: "conflict" as const, document: latest.document };
          }),
        ),
      createBlank: (input: SkillInput<"createBlank">) =>
        mutate(
          input,
          Effect.gen(function* () {
            const current = yield* inventory(input);
            const root = yield* destination(current, input.locationId);
            yield* recheck(input, current.scope.binding);
            const directory = yield* staged(root, input.slug, (stage) =>
              io(() => files.blankSkill(stage.directory, input.slug)).pipe(
                Effect.andThen(recheck(input, current.scope.binding)),
                Effect.andThen(io(() => files.publishSkill(stage))),
              ),
            );
            const id = skillId(input.hostId, directory);
            return ok(
              yield* document({
                id,
                directory,
                writable: true,
              }),
            );
          }),
        ),
      // Rename, move, and trash affect the real folder and leave inbound symlinks dangling.
      rename: (input: SkillInput<"rename">): Effect.Effect<SkillSaveResult> =>
        mutate(
          input,
          Effect.gen(function* () {
            const current = yield* inventory(input);
            const { row } = yield* target(current, input.skillId, true);
            yield* recheck(input, current.scope.binding);
            const directory = yield* io(() =>
              files.renameSkillDirectory(row.directory, input.slug, input.baseRevision),
            );
            if (!directory) return yield* conflict(row);
            return ok(yield* document({ ...row, directory, id: skillId(input.hostId, directory) }));
          }),
        ),
      transfer: (input: SkillInput<"transfer">): Effect.Effect<SkillTransferResult> =>
        mutate(
          input,
          Effect.gen(function* () {
            const current = yield* inventory(input);
            const { row } = yield* target(current, input.skillId, input.mode === "move");
            const root = yield* destination(current, input.locationId);
            yield* recheck(input, current.scope.binding);
            if (
              root.realDirectory === row.directory ||
              files.isContained(row.directory, root.realDirectory)
            )
              return yield* Effect.fail(
                error("unsafe", "A skill cannot be transferred inside itself."),
              );
            const copied = yield* staged(root, input.slug, (stage) =>
              Effect.gen(function* () {
                const original = yield* io(() => files.readManifest(row.directory));
                const verify = yield* io(async () => {
                  const replacement =
                    input.slug === path.basename(row.directory)
                      ? undefined
                      : files.manifestBytes(files.renameManifest(original.markdown, input.slug));
                  return files.copySkillTree(row.directory, stage.directory, replacement);
                });
                yield* recheck(input, current.scope.binding);
                if (!(yield* io(verify)))
                  return yield* Effect.fail(
                    error("io", "The source changed while the skill was being copied."),
                  );
                const directory = yield* io(() => files.publishSkill(stage));
                return { directory, verify };
              }),
            );
            const id = skillId(input.hostId, copied.directory);
            if (input.mode === "copy") return ok({ skillId: id, sourceRetained: true });
            const removal = yield* recheck(input, current.scope.binding).pipe(
              Effect.andThen(io(() => files.readManifest(copied.directory))),
              Effect.andThen(io(copied.verify)),
              Effect.flatMap((same) =>
                same
                  ? ports.trashDirectory(row.directory)
                  : Effect.fail(error("io", "The source changed during the move.")),
              ),
              Effect.result,
            );
            return removal._tag === "Success"
              ? ok({ skillId: id, sourceRetained: false })
              : ok({ skillId: id, sourceRetained: true, warning: removal.failure.message });
          }),
        ),
      trash: (input: SkillInput<"trash">) =>
        mutate(
          input,
          Effect.gen(function* () {
            const current = yield* inventory(input);
            const { row } = yield* target(current, input.skillId, true);
            yield* recheck(input, current.scope.binding);
            yield* io(() => files.readManifest(row.directory));
            yield* ports.trashDirectory(row.directory);
            return ok(undefined);
          }),
        ),
      setEnabled: (input: SkillInput<"setEnabled">) =>
        mutate(
          input,
          Effect.gen(function* () {
            const current = yield* inventory({ ...input, forceRefresh: true });
            const entry = yield* target(current, input.skillId);
            const key = readerKey(input.reader);
            const agent = entry.row.agents.find((agent) => readerKey(agent) === key);
            if (agent?.toggle.status !== "available" || input.scope !== agent.toggle.scope)
              return yield* Effect.fail(
                error("read_only", "The skill cannot be toggled in this Agent's settings."),
              );
            if (agent.state === (input.enabled ? "enabled" : "disabled")) return ok(undefined);
            yield* recheck(input, current.scope.binding);
            if (input.reader.agent === codexAgent.driver && entry.codexPath) {
              yield* ports.codexSetEnabled(input, entry.codexPath, input.enabled);
              return ok(undefined);
            }
            const settings = entry.claudeSettings.get(key);
            if (!settings)
              return yield* Effect.fail(
                error("read_only", "The Claude settings file is unavailable."),
              );
            const latest = yield* inventory({ ...input, forceRefresh: true });
            const latestEntry = yield* target(latest, input.skillId);
            const verified = latestEntry.claudeSettings.get(key);
            if (
              verified?.file !== settings.file ||
              verified.name !== settings.name ||
              verified.policy !== settings.policy
            )
              return yield* Effect.fail(error("unavailable", "The Claude settings changed."));
            yield* recheck(input, current.scope.binding);
            yield* io(() =>
              files.writeClaudeSkillOverride(
                settings.file,
                settings.name,
                input.enabled,
                settings.expectedOverride,
              ),
            );
            return ok(undefined);
          }),
          settingsMutations,
        ),
      watch: (input: SkillInput<"watchStart">) =>
        observeInventoryFiles(
          (forceRefresh) =>
            readInventory({ ...input, forceRefresh }).pipe(
              Effect.map(({ locations, targets, watchPaths }) => {
                const watched = new Map(watchPaths);
                for (const location of locations.values()) {
                  for (const { reader, cwd, claudeHome } of location.readers) {
                    if (reader.agent !== claudeAgent.driver) continue;
                    if (claudeHome) watched.set(path.join(claudeHome, "settings.json"), false);
                    if (cwd) {
                      watched.set(path.join(cwd, ".claude", "settings.json"), false);
                      watched.set(path.join(cwd, ".claude", "settings.local.json"), false);
                    }
                  }
                }
                const open = input.skillId ? targets.get(input.skillId) : undefined;
                if (open) watched.set(open.row.directory, true);
                return [...watched].map(([path, recursive]) => ({ path, recursive }));
              }),
            ),
          Stream.merge(
            ports.changes,
            Stream.fromPubSub(changes).pipe(Stream.filter((hostId) => hostId === input.hostId)),
          ),
          ports.watchHost ?? localFileWatchHost,
          refreshComposers,
        ),
    };
  });

export class SkillInventory extends Context.Service<
  SkillInventory,
  Effect.Success<ReturnType<typeof makeSkillInventory>>
>()("nodex/main/host-runtime/SkillInventory") {}
