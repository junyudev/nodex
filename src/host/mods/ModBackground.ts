import type { EngineCall } from "@nodex/mod/protocol";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type { PluginProjectScope } from "../../shared/agent-plugins/session-plugins";
import type { AgentPluginPackage } from "../../shared/agent-plugins/types";
import { resolveModLocalization } from "../../shared/mods/localize";
import type { ModManifest, ModMessageSender } from "../../shared/mods/manifest";
import type { ModModules } from "../../shared/mods/module-loader";
import { isModNodexTool, type ModNodexToolName } from "../../shared/mods/nodex-tools";
import { MOD_PLACES, type ModPlace, type ModPlaceResult } from "../../shared/mods/places";
import type { ModDiagnosticMessage } from "../../shared/mods/registry";
import type { ModStoredValues } from "../../shared/mods/storage";
import { packageFilesNode } from "../agent-plugins/PackageFilesNode";
import { ALL_PROJECTS, includesProject } from "../agent-plugins/PluginCatalog";
import { ModCodeError, ModEngine } from "./ModEngine";
import type { ModRegistry, RegisteredMod } from "./ModRegistry";
import { ModStorage, type ModStorageScope } from "./ModStorage";
import { compileModMain } from "./ModUiBundle";

/** An enabled Mod with a background module. */
export interface BackgroundMod {
  readonly id: string;
  /** Its name in Nodex's display language. */
  readonly name: string;
  readonly digest: string;
  readonly root: string;
  readonly package: AgentPluginPackage;
  readonly manifest: ModManifest & { readonly main: string };
}

export interface AppliedMods {
  /** By name. */
  readonly mods: readonly BackgroundMod[];
  /** Mods that check messages and whose check Nodex cannot run now. */
  readonly unreadable: readonly (Pick<BackgroundMod, "id" | "name"> & {
    /** Whose messages it checks beside the person's. */
    readonly senders: readonly ModMessageSender[];
  })[];
}

/** Why a module runs, for what it asks of Nodex. */
export interface ModCaller {
  readonly mod: BackgroundMod;
  readonly projectId: string | null;
  /** The person started it, or Nodex did because something happened. */
  readonly cause: "person" | "event";
}

interface Refusal {
  readonly message: string;
}

/** What background modules can reach through Nodex. Each call is checked against the manifest. */
export interface ModReach {
  readonly callNodex: (
    caller: ModCaller,
    tool: ModNodexToolName,
    args: Record<string, unknown>,
  ) => Effect.Effect<unknown, Refusal>;
  readonly callServer: (
    caller: ModCaller,
    server: string,
    tool: string,
    args: Record<string, unknown>,
  ) => Effect.Effect<unknown, Refusal>;
}

/**
 * A run that keeps nothing and shares nothing with the Mod's real work, not even its variables.
 * What it does and what goes wrong is for whoever tries it.
 */
export interface ModTrialRun {
  /** Stands in for what the Mod stored. */
  readonly stored?: ModStoredValues;
  readonly language?: string;
  readonly store?: (key: string, value: unknown) => void;
  readonly log?: (line: string) => void;
  readonly problem?: (problem: ModDiagnosticMessage) => void;
}

export interface ModRunOptions {
  readonly projectId: string | null;
  readonly cause: ModCaller["cause"];
  readonly trial?: ModTrialRun;
}

/**
 * Runs the background modules of installed Mods: knows which apply, compiles them, and gives each
 * function what its place allows.
 */
export class ModBackground extends Context.Service<
  ModBackground,
  {
    /** The enabled Mods with a module that apply to a Project. */
    readonly modsFor: (projectId: string | null) => Effect.Effect<AppliedMods, ModCodeError>;
    /** Every enabled Mod with a module, whatever Projects it is limited to. */
    readonly all: Effect.Effect<readonly BackgroundMod[], ModCodeError>;
    /** Runs a function and checks what it returned. */
    readonly run: <Place extends ModPlace>(
      mod: BackgroundMod,
      place: Place,
      input: unknown,
      options: ModRunOptions,
    ) => Effect.Effect<ModPlaceResult<Place>, ModCodeError>;
    /** Lets modules reach Nodex once the parts that answer them run. */
    readonly connect: (reach: ModReach) => Effect.Effect<void>;
    /** Emits when the installed Mods, or what they are limited to, changed. */
    readonly changes: Stream.Stream<void>;
  }
>()("nodex/host/mods/ModBackground") {
  static readonly live = (options: ModBackgroundOptions) =>
    Layer.effect(ModBackground, make(options));
}

export interface ModBackgroundOptions {
  readonly registry: Pick<ModRegistry["Service"], "readCatalog" | "changes" | "reportProblem">;
  readonly scopes: Effect.Effect<Readonly<Record<string, PluginProjectScope>>, unknown>;
  /** The Space this Host's Mods keep things in. */
  readonly spaceId: string;
  readonly language: () => string;
}

/** A check answers for each part of the message, with labels that the person approved. */
const guardMistake = (
  { manifest }: BackgroundMod,
  parts: readonly string[],
  found: ModPlaceResult<"guard">,
) => {
  if (found.length !== parts.length) return "It skipped a part.";
  const labels = manifest.message?.guard ?? [];
  const other = found
    .flatMap(({ hide }) => hide)
    .map(([, , label]) => label)
    .find((label) => !labels.includes(label));
  return other === undefined ? undefined : `mod.json does not declare the label "${other}".`;
};

const mainOf = ({ manifest }: BackgroundMod) => manifest.main.replace(/^\.\//u, "");

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** It checked messages, and what Nodex can read of it now does not say how. */
const lostGuard = ({ record: { guards }, package: pkg }: RegisteredMod) =>
  guards !== undefined && !(pkg?.mod?.main && pkg.mod.message?.guard);

const unreadable = () => new ModCodeError({ message: "Nodex could not read the Mods." });

const make = Effect.fnUntraced(function* ({
  registry,
  scopes,
  spaceId,
  language,
}: ModBackgroundOptions) {
  const engine = yield* ModEngine;
  const storage = yield* ModStorage;
  let reach: ModReach | null = null;
  let observed: Effect.Success<typeof registry.readCatalog> | null = null;
  const programs = new Map<string, ModModules>();

  const enabled = Effect.gen(function* () {
    if (!observed || !(yield* observed.isCurrent)) {
      observed = yield* registry.readCatalog;
      const current = new Set(observed.mods.map(({ record: { id, digest } }) => `${id}@${digest}`));
      for (const key of programs.keys()) if (!current.has(key)) programs.delete(key);
      yield* engine.retain((instance) => current.has(instance.replace(/#.*$/u, "")));
    }
    return observed.mods;
  });

  const modName = ({ record: { name }, package: pkg }: RegisteredMod) =>
    resolveModLocalization(pkg?.mod?.localizations, language(), (entry) => entry.displayName) ??
    pkg?.presentation?.displayName ??
    pkg?.mod?.displayName ??
    name;

  const backgroundMod = (mod: RegisteredMod): BackgroundMod | null => {
    const { record, root, package: pkg } = mod;
    const manifest = pkg?.mod;
    if (!pkg || !manifest?.main) return null;
    const { main } = manifest;
    const { id, digest } = record;
    return { id, name: modName(mod), digest, root, package: pkg, manifest: { ...manifest, main } };
  };

  const modsFor = Effect.fn("ModBackground.modsFor")(function* (projectId: string | null) {
    const candidates = (yield* enabled).filter(
      (mod) => mod.package?.mod?.main !== undefined || lostGuard(mod),
    );
    if (candidates.length === 0) return { mods: [], unreadable: [] };
    const limits = yield* scopes;
    const applied = candidates.flatMap((mod) => {
      const { id } = mod.record;
      const scope = Object.hasOwn(limits, id) ? limits[id]! : ALL_PROJECTS;
      return includesProject(scope, projectId) ? [mod] : [];
    });
    return {
      mods: applied.flatMap((mod) => backgroundMod(mod) ?? []),
      unreadable: applied.flatMap((mod) =>
        lostGuard(mod)
          ? [{ id: mod.record.id, name: modName(mod), senders: mod.record.guards ?? [] }]
          : [],
      ),
    };
  }, Effect.mapError(unreadable));

  const all = enabled.pipe(
    Effect.map((mods) => mods.flatMap((mod) => backgroundMod(mod) ?? [])),
    Effect.mapError(unreadable),
  );

  const compile = Effect.fnUntraced(
    function* (root: string, digest: string, main: string) {
      const files = yield* packageFilesNode.open(root);
      // A developing Mod can change on disk before the registry observes its new generation.
      if ((yield* files.digest) !== digest)
        return yield* new ModCodeError({ message: "The Mod is changing. Try again." });
      return yield* compileModMain(files, main);
    },
    Effect.mapError((error) => new ModCodeError({ message: error.message })),
  );

  const programOf = Effect.fnUntraced(function* (
    key: string,
    { root, digest, manifest }: Pick<BackgroundMod, "root" | "digest" | "manifest">,
  ) {
    const known = programs.get(key);
    if (known) return known;
    const { modules, problems } = yield* compile(root, digest, manifest.main);
    const [problem] = problems;
    if (problem) return yield* new ModCodeError(problem);
    programs.set(key, modules);
    return modules;
  });

  const ask = (caller: ModCaller, request: EngineCall): Effect.Effect<unknown, Refusal> => {
    const { manifest } = caller.mod;
    const { tool } = request;
    const args = record(request.args);
    if (!reach) return Effect.fail({ message: "Nodex is still starting." });
    if (request.kind === "server") return reach.callServer(caller, request.server, tool, args);
    return isModNodexTool(tool) && manifest.nodex?.includes(tool)
      ? reach.callNodex(caller, tool, args)
      : Effect.fail({ message: `The Mod did not declare the Nodex tool "${tool}".` });
  };

  const run: ModBackground["Service"]["run"] = Effect.fn("ModBackground.run")(
    function* (mod, place, input, { projectId, cause, trial }) {
      const key = `${mod.id}@${mod.digest}`;
      const { way, budgetMs, deadlineMs, returns } = MOD_PLACES[place];
      const urgent = way === "guard" && !trial;
      const scope: ModStorageScope = { modId: mod.id, spaceId };
      // Only what the person runs may begin without values that Nodex cannot read.
      const now = storage[way === "run" ? "readForPerson" : "read"](scope).pipe(
        Effect.mapError(({ message }) => new ModCodeError({ message })),
      );
      const sample = trial?.stored ? { values: trial.stored, revision: 0 } : trial && (yield* now);
      const store = (name: string, value: unknown) =>
        trial
          ? Effect.sync(() => trial.store?.(name, value))
          : storage
              .write(scope, name, value, key)
              .pipe(
                Effect.catch(({ message }) =>
                  registry.reportProblem(mod.id, mod.digest, { path: mainOf(mod), message }),
                ),
              );
      const value = yield* engine.run({
        // What a guard reads stays in an instance that cannot ask Nodex for anything.
        instance: trial ? `${key}#try` : way === "guard" ? `${key}#guard` : key,
        once: trial !== undefined,
        urgent,
        program: yield* programOf(key, mod),
        fn: place,
        input,
        stored: sample ? Effect.succeed(sample) : now,
        language: trial?.language ?? language(),
        budgetMs,
        deadlineMs,
        ...(trial?.log && { log: trial.log }),
        ...(way !== "guard" && {
          host: { ask: (request) => ask({ mod, projectId, cause }, request), store },
        }),
      });
      const read = returns.safeParse(value);
      const [issue] = read.error?.issues ?? [];
      const mistake = issue
        ? `${issue.path.length ? `${issue.path.join(".")}: ` : ""}${issue.message}`
        : place === "guard"
          ? guardMistake(mod, input as readonly string[], read.data as ModPlaceResult<"guard">)
          : undefined;
      // The table pairs each place with what it returns.
      if (!mistake) return read.data as ModPlaceResult<typeof place>;
      return yield* new ModCodeError({
        message: `${MOD_PLACES[place].handler} returned something Nodex cannot use. ${mistake}`,
        thrown: true,
      });
    },
    (effect, mod, place, _input, { trial }) =>
      effect.pipe(
        // A check can put the message it read into what it throws, so that goes no further.
        Effect.mapError((error) =>
          error.thrown && !trial && MOD_PLACES[place].way === "guard"
            ? new ModCodeError({
                message: `${MOD_PLACES[place].handler} failed. Try it with a sample message to see why.`,
                path: error.path,
                thrown: true,
              })
            : error,
        ),
        Effect.tapError(({ message, path = mainOf(mod) }) =>
          trial
            ? Effect.sync(() => trial.problem?.({ path, message }))
            : registry.reportProblem(mod.id, mod.digest, { path, message }),
        ),
      ),
  );

  return ModBackground.of({
    modsFor,
    all,
    run,
    connect: (next) =>
      Effect.sync(() => {
        reach = next;
      }),
    changes: registry.changes,
  });
});
