import path from "node:path";
import type { AgentInstanceHome } from "../../agent-instance-home";
import type {
  InstructionFileEntry,
  InstructionFileReader,
} from "../../../shared/instruction-files";
import {
  canonicalBase,
  inspectInstructionFile,
  InstructionFileError,
  instructionFileFailure,
  instructionFileId,
  listRuleFiles,
  resolveInstructionPath,
  sharedInstructionTarget,
  type InstructionFileTarget,
} from "./InstructionFilesNode";
import { fileIdentity, isContained } from "./ScopedFilesNode";
import { agentDefinition } from "../../../shared/agents/registry";

export interface InstructionFilesScope {
  readonly binding: string;
  readonly home: string;
  /** In Agent settings order, with each Agent's profiles and connections together. */
  readonly instances: readonly AgentInstanceHome[];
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
type ReadPath = { readonly file: Candidate; readonly via: string | null };

const existsOrUnreadable = ({ file: { info } }: ReadPath) => info.exists || info.readError !== null;

export async function discoverInstructionFiles(scope: InstructionFilesScope) {
  const configuredHome = path.resolve(scope.home);
  const home = (await canonicalBase(configuredHome).catch(() => null)) ?? configuredHome;
  const displayPath = (file: string) => {
    const base = isContained(home, file) ? home : configuredHome;
    return isContained(base, file) ? ["~", path.relative(base, file)].join(path.sep) : file;
  };
  const candidates = new Map<string, Candidate>();
  const watches = new Map<string, boolean>();
  const watch = (file: string, recursive = false) =>
    watches.set(file, recursive || watches.get(file) === true);
  const watchLocation = async (directory: string, name = "") => {
    const resolved = await resolveInstructionPath(directory, watch).catch(() => null);
    if (resolved) watch(path.join(resolved.path, name));
  };

  const candidate = async (
    source: InstructionFileTarget,
    root: string | null,
    readerPath = source.path,
  ): Promise<ReadPath> => {
    const target = await resolveInstructionPath(source.path, watch).then(
      ({ path }) => ({ ...source, path }),
      (cause: unknown) => {
        const { code, message } = instructionFileFailure(cause);
        return { ...source, resolutionError: new InstructionFileError(code, message) };
      },
    );
    const via = readerPath === target.path ? null : displayPath(readerPath);
    const before = candidates.get(target.path);
    if (before) {
      if (target.readOnly && !before.target.readOnly) {
        before.target = { ...before.target, readOnly: true };
        before.info = { ...before.info, writable: false };
      }
      if (target.linkAfterPublish)
        before.target = { ...before.target, linkAfterPublish: target.linkAfterPublish };
      return { file: before, via };
    }
    const info = await inspectInstructionFile(target);
    const added: Candidate = { target, root, info, readers: new Map(), visible: false };
    candidates.set(target.path, added);
    watch(target.path);
    return { file: added, via };
  };
  const addReader = (
    { file, via }: ReadPath,
    { agent, instanceId }: AgentInstanceHome,
    readsInstead: InstructionFileReader["readsInstead"] = null,
  ) => {
    file.visible = true;
    file.readers.set(JSON.stringify([agent, instanceId, via]), {
      agent,
      instanceId,
      readsInstead,
      via,
    });
  };

  const collect = async (
    instance: AgentInstanceHome,
    directory: string,
    root: string | null,
    sharedHome?: string,
  ) => {
    const conventions = agentDefinition(instance.agent).instructionFiles;
    if (!conventions) return;
    const layout = root === null ? conventions.home : conventions.project;
    const shared = async (native: InstructionFileTarget, name: string) => {
      if (!sharedHome || sharedHome === directory) return native;
      const source = { path: path.join(sharedHome, name) };
      await watchLocation(path.dirname(native.path), path.basename(native.path));
      await watchLocation(path.dirname(source.path), path.basename(source.path));
      return sharedInstructionTarget(native, source, instance.linkSharedFile).catch(() => native);
    };
    const file = async (name: string, useShared = false) => {
      const native = { path: path.join(directory, name) };
      const target = useShared ? await shared(native, name) : native;
      return candidate(target, root, native.path);
    };

    const primaryFiles = [];
    for (const entry of layout.files) {
      primaryFiles.push({ entry, found: await file(entry.path, entry.shared) });
    }
    let layoutFallbackId: InstructionFileReader["readsInstead"] = null;
    if (!primaryFiles.some(({ found }) => existsOrUnreadable(found))) {
      for (const name of layout.fallback ?? []) {
        const fallback = await file(name);
        if (!existsOrUnreadable(fallback)) continue;
        addReader(fallback, instance);
        layoutFallbackId ??= instructionFileId(fallback.file.target);
      }
    }

    for (const { entry, found } of primaryFiles) {
      if (entry.overriddenBy !== undefined) {
        const alternate = await file(entry.overriddenBy);
        // An empty override supplies no instructions. Keep the file visible so it can be edited.
        const { info, target } = alternate.file;
        if (existsOrUnreadable(alternate)) alternate.file.visible = true;
        const overrides = info.hasContent || (info.exists && info.readError !== null);
        if (overrides) {
          addReader(
            found,
            instance,
            alternate.file !== found.file ? instructionFileId(target) : null,
          );
          addReader(alternate, instance);
          continue;
        }
      }
      const exists = existsOrUnreadable(found);
      let readsInstead = layoutFallbackId;
      if (!exists && entry.fallback && instance.compatibility.instructions) {
        const fromUserHome = entry.fallback.base === "user";
        const base = fromUserHome
          ? instance.userHome
          : path.dirname(path.join(directory, entry.path));
        const fallback = await candidate(
          { path: path.join(base, entry.fallback.path) },
          fromUserHome ? null : root,
        );
        if (existsOrUnreadable(fallback)) {
          addReader(fallback, instance);
          readsInstead = instructionFileId(fallback.file.target);
        }
      }
      if (entry.listed || entry.overriddenBy !== undefined || exists) {
        addReader(found, instance, readsInstead);
      }
    }
    for (const { folder, recursive = false } of layout.rules ?? []) {
      const rules = path.join(directory, folder);
      for (const name of await listRuleFiles(rules, recursive, watch)) {
        const found = await file(path.join(folder, name));
        if (existsOrUnreadable(found)) addReader(found, instance);
      }
    }
  };

  for (const instance of scope.instances) {
    if (!instance.home) continue;
    await watchLocation(instance.home);
    await collect(instance, instance.home, null, instance.sharedHome);
  }
  for (const root of scope.projectRoots) {
    await watchLocation(root);
    for (const instance of scope.instances) {
      if (instance.projectFiles !== false) await collect(instance, root, root);
    }
  }

  const files: InstructionFileEntry[] = [...candidates.values()].flatMap((file) =>
    file.visible
      ? [
          {
            id: instructionFileId(file.target),
            path: file.target.path,
            displayPath: displayPath(file.target.path),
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
