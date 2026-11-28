import path from "node:path";
import type {
  InstructionFileEntry,
  InstructionFileReader,
} from "../../../shared/instruction-files";
import {
  canonicalBase,
  inspectInstructionFile,
  instructionFileId,
  listRuleFiles,
  sharedInstructionTarget,
  type InstructionFileTarget,
} from "./InstructionFilesNode";
import { fileIdentity, isContained } from "./ScopedFilesNode";
import { agentDefinition } from "../../../shared/agents/registry";

/** One Agent instance and where it reads; its Agent definition says which files it reads there. */
type Provider = Pick<InstructionFileReader, "agent" | "instanceId"> & {
  readonly home: string | null;
  /** A home the instance shares files with, such as the CLI home of an app that reads it too. */
  readonly sharedHome?: string;
  /** Links a missing shared file into the instance's home, where the platform cannot share it. */
  readonly linkSharedFile?: () => void;
  /** Where the instance's own fallback files are, such as OpenCode reading Claude's home. */
  readonly fallbackHome?: string;
  /** Whether the instance reads fallback files at all. */
  readonly fallback?: boolean;
  readonly projectFiles?: boolean;
};

export interface InstructionFilesScope {
  readonly binding: string;
  readonly home: string;
  /** In Agent settings order, with each Agent's profiles and connections together. */
  readonly providers: readonly Provider[];
  readonly projectRoots: readonly string[];
}

type FileInfo = Awaited<ReturnType<typeof inspectInstructionFile>>;
type Candidate = {
  target: InstructionFileTarget;
  readonly root: string | null;
  info: FileInfo;
  readonly readers: Map<string, InstructionFileReader>;
  visible: boolean;
};

export async function discoverInstructionFiles(scope: InstructionFilesScope) {
  const canonicalize = (directory: string) => canonicalBase(directory).catch(() => null);
  const home = (await canonicalize(scope.home)) ?? scope.home;
  const candidates = new Map<string, Candidate>();
  const watches = new Map<string, boolean>();
  const watch = (file: string, recursive = false) =>
    watches.set(file, recursive || watches.get(file) === true);
  const watchConfiguredBase = (configured: string, canonical: string) => {
    watch(canonical);
    if (path.resolve(configured) !== canonical) watch(configured);
  };

  const candidate = async (target: InstructionFileTarget, root: string | null) => {
    const before = candidates.get(target.path);
    if (before) {
      if (target.readOnly && !before.target.readOnly) {
        before.target = { ...before.target, readOnly: true };
        before.info = { ...before.info, writable: false };
      }
      if (target.linkAfterPublish)
        before.target = { ...before.target, linkAfterPublish: target.linkAfterPublish };
      return before;
    }
    const info = await inspectInstructionFile(target);
    const added: Candidate = { target, root, info, readers: new Map(), visible: false };
    candidates.set(target.path, added);
    watch(target.path);
    return added;
  };
  const addReader = (
    file: Candidate,
    { agent, instanceId }: Provider,
    readsInstead: InstructionFileReader["readsInstead"] = null,
  ) => {
    file.visible = true;
    file.readers.set(JSON.stringify([agent, instanceId]), { agent, instanceId, readsInstead });
  };

  const collect = async (
    provider: Provider,
    directory: string,
    root: string | null,
    sharedHome?: string,
  ) => {
    const conventions = agentDefinition(provider.agent).instructionFiles;
    if (!conventions) return;
    const layout = root === null ? conventions.home : conventions.project;
    const target = (name: string) => ({ path: path.join(directory, name) });
    const shared = async (name: string) => {
      const native = target(name);
      if (!sharedHome || sharedHome === directory) return native;
      watch(native.path);
      const source = { path: path.join(sharedHome, name) };
      watch(source.path);
      return sharedInstructionTarget(native, source, provider.linkSharedFile).catch(() => native);
    };
    const file = (name: string) => candidate(target(name), root);

    for (const entry of layout.files) {
      const found = entry.shared
        ? await candidate(await shared(entry.path), root)
        : await file(entry.path);
      if (entry.overriddenBy !== undefined) {
        const alternate = await file(entry.overriddenBy);
        // An empty override supplies no instructions. Keep the file visible so it can be edited.
        if (alternate.info.exists) alternate.visible = true;
        const readsInstead =
          alternate.info.hasContent || (alternate.info.exists && alternate.info.readError)
            ? instructionFileId(alternate.target)
            : null;
        addReader(found, provider, readsInstead);
        if (readsInstead !== null) addReader(alternate, provider);
        continue;
      }
      if (entry.listed || found.info.exists) addReader(found, provider);
      const fallbackHome = root === null ? provider.fallbackHome : directory;
      if (entry.fallback && !found.info.exists && provider.fallback && fallbackHome) {
        const fallback = await candidate({ path: path.join(fallbackHome, entry.fallback) }, root);
        if (fallback.info.exists) addReader(fallback, provider);
      }
    }
    for (const { folder, recursive = false } of layout.rules ?? []) {
      const rules = target(folder).path;
      watch(rules, true);
      for (const name of await listRuleFiles(rules, recursive)) {
        const found = await file(path.join(folder, name));
        if (found.info.exists) addReader(found, provider);
      }
    }
  };

  for (const provider of scope.providers) {
    if (!provider.home) continue;
    const base = await canonicalize(provider.home);
    if (!base) continue;
    watchConfiguredBase(provider.home, base);
    const sharedHome = provider.sharedHome ? await canonicalize(provider.sharedHome) : null;
    const fallbackHome = provider.fallbackHome ? await canonicalize(provider.fallbackHome) : null;
    await collect(
      { ...provider, fallbackHome: fallbackHome ?? undefined },
      base,
      null,
      sharedHome ?? undefined,
    );
  }
  for (const root of scope.projectRoots) {
    const base = await canonicalize(root);
    if (!base) continue;
    watchConfiguredBase(root, base);
    for (const provider of scope.providers) {
      if (provider.projectFiles !== false) await collect(provider, base, root);
    }
  }

  const files: InstructionFileEntry[] = [...candidates.values()].flatMap((file) =>
    file.visible
      ? [
          {
            id: instructionFileId(file.target),
            path: file.target.path,
            displayPath: isContained(home, file.target.path)
              ? ["~", path.relative(home, file.target.path)].join(path.sep)
              : file.target.path,
            scope: file.root === null ? "user" : "project",
            root: file.root,
            readers: [...file.readers.values()],
            exists: file.info.exists,
            characters: file.info.characters,
            writable: file.info.writable,
            readError: file.info.readError,
          },
        ]
      : [],
  );
  return {
    snapshot: { generation: fileIdentity(scope.binding, JSON.stringify(files)), files },
    targets: new Map(
      [...candidates.values()].map(({ target }) => [instructionFileId(target), target]),
    ),
    watched: [...watches].map(([path, recursive]) => ({ path, recursive })),
  };
}
