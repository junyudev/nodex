import { constants, type Stats } from "node:fs";
import * as fs from "node:fs/promises";
import path from "node:path";
import {
  MAX_INSTRUCTION_FILE_BYTES,
  type InstructionFileDocument,
  type InstructionFileResult,
  type InstructionFileSaveResult,
} from "../../../shared/instruction-files";
import { syncDirectory } from "./filesystem-durability";
import {
  fileIdentity,
  publishRegularFile,
  readBoundedRegularFile,
  statIfPresent,
  type RegularFilePublication,
} from "./ScopedFilesNode";
import { canonicalBase, canWrite, checkDirectory } from "./SkillFilesNode";

export { canonicalBase };

type InstructionFileFailure = Extract<InstructionFileResult<never>, { status: "failed" }>;

export class InstructionFileError extends Error {
  constructor(
    readonly code: InstructionFileFailure["code"],
    message: string,
  ) {
    super(message);
  }
}

export const instructionFileFailure = (cause: unknown): InstructionFileFailure => ({
  status: "failed",
  code: cause instanceof InstructionFileError ? cause.code : "io",
  message:
    cause instanceof InstructionFileError
      ? cause.message
      : "The instruction file operation could not be completed.",
});

const redirected = () => new InstructionFileError("unsafe", "The instruction path was redirected.");
const notRegular = () =>
  new InstructionFileError("unsafe", "The instruction path is not a regular file.");
const tooManyLinks = () =>
  new InstructionFileError("unsafe", "The instruction path has a link loop or too many links.");
const tooLarge = () =>
  new InstructionFileError("too_large", "The instruction file exceeds 512 KiB.");
const decode = (bytes: Buffer) =>
  new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
const fileMissing = () =>
  new InstructionFileError("unavailable", "The instruction file disappeared.");

export interface InstructionFileTarget {
  readonly path: string;
  readonly readOnly?: boolean;
  readonly resolutionError?: InstructionFileError;
  /** The account-home owner can install a missing alias once the source exists. */
  readonly linkAfterPublish?: () => void;
}

export const instructionFileId = ({ path }: InstructionFileTarget) =>
  fileIdentity("instruction-file", path);

type WatchPath = (file: string, recursive?: boolean) => void;
const maxLinkHops = 40;

function pathParts(file: string) {
  const { root } = path.parse(file);
  const parts = file.slice(root.length).split(path.sep === "\\" ? /[\\/]+/u : /\/+/u);
  // A trailing separator requires a directory, just as a final "." would.
  if (parts.at(-1) === "") parts[parts.length - 1] = ".";
  return { root, parts };
}

/** Resolve each component so dangling targets and intermediate link watches survive. */
export async function resolveInstructionPath(
  file: string,
  watch: WatchPath,
): Promise<{ path: string; info: Stats | null }> {
  const start = pathParts(path.resolve(file));
  let directory = start.root;
  let pending = start.parts.reverse();
  let hops = 0;
  while (pending.length) {
    const name = pending.pop()!;
    if (name === ".") continue;
    if (name === "..") {
      directory = path.dirname(directory);
      continue;
    }
    const next = path.join(directory, name);
    const info = await statIfPresent(next);
    if (!info) {
      // Traversal cannot reach ".." or a final "." through a missing directory.
      if (pending.includes("..") || pending[0] === ".") throw fileMissing();
      return { path: path.join(await fs.realpath(directory), name, ...pending.reverse()), info };
    }
    if (info.isSymbolicLink()) {
      watch(next);
      if (++hops > maxLinkHops) throw tooManyLinks();
      const destination = pathParts(await fs.readlink(next));
      if (destination.root) directory = path.resolve(directory, destination.root);
      pending = pending.concat(destination.parts.reverse());
      continue;
    }
    if (!pending.length) return { path: await fs.realpath(next), info };
    if (!info.isDirectory()) throw notRegular();
    directory = next;
  }
  return { path: await fs.realpath(directory), info: await fs.stat(directory) };
}

async function checkedDirectory(directory: string, create = false) {
  try {
    return await checkDirectory(directory, create);
  } catch (cause) {
    if ((await canonicalBase(directory).catch(() => null)) !== directory) throw redirected();
    throw cause;
  }
}

async function writable(target: InstructionFileTarget, exists: boolean) {
  if (target.readOnly || !(await canWrite(path.dirname(target.path)))) return false;
  if (!exists) return true;
  try {
    await fs.access(target.path, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

async function read(target: InstructionFileTarget) {
  if (target.resolutionError) throw target.resolutionError;
  const file = target.path;
  const directory = path.dirname(file);
  // Check the canonical parent even when part of it does not exist yet.
  if ((await canonicalBase(directory).catch(() => null)) !== directory) throw redirected();
  const exists = await statIfPresent(file);
  if (!exists)
    return {
      file: null,
      markdown: "",
      revision: null,
      writable: await writable(target, false),
      mode: 0o600,
    };

  const observed = await readBoundedRegularFile(file, MAX_INSTRUCTION_FILE_BYTES, (reason) => {
    switch (reason) {
      case "missing":
        return fileMissing();
      case "not_regular":
        return notRegular();
      case "replaced":
        return redirected();
      case "too_large":
        return tooLarge();
      case "changed":
        return new InstructionFileError("io", "The instruction file changed during the read.");
    }
  });
  if (!(await checkedDirectory(directory))) throw fileMissing();
  let markdown: string;
  try {
    markdown = decode(observed.bytes);
  } catch {
    throw new InstructionFileError("unsafe", "The instruction file must be valid UTF-8.");
  }
  return {
    file: observed,
    markdown,
    revision: observed.revision,
    writable: await writable(target, true),
    mode: observed.mode,
  };
}

export async function inspectInstructionFile(target: InstructionFileTarget) {
  try {
    const { markdown, revision, writable } = await read(target);
    return {
      exists: revision !== null,
      characters: revision === null ? null : markdown.length,
      hasContent: markdown.trim().length > 0,
      writable,
      readError: null,
    };
  } catch (cause) {
    const entry = await statIfPresent(target.path).catch(() => null);
    return {
      exists: entry !== null,
      characters: null,
      hasContent: false,
      writable: false,
      readError: instructionFileFailure(cause).message,
    };
  }
}

export async function readInstructionDocument(
  target: InstructionFileTarget,
): Promise<InstructionFileDocument> {
  return toDocument(target, await read(target));
}

function toDocument(
  target: InstructionFileTarget,
  { markdown, revision, writable }: Awaited<ReturnType<typeof read>>,
): InstructionFileDocument {
  return { fileId: instructionFileId(target), markdown, revision, writable };
}

export async function writeInstructionDocument(
  target: InstructionFileTarget,
  baseRevision: string | null,
  markdown: string,
): Promise<InstructionFileSaveResult> {
  const bytes = Buffer.from(markdown);
  if (bytes.length > MAX_INSTRUCTION_FILE_BYTES) throw tooLarge();
  if (decode(bytes) !== markdown)
    throw new InstructionFileError("invalid_input", "Enter valid UTF-8 text.");

  const current = await read(target);
  const conflict = async () => ({
    status: "conflict" as const,
    document: await readInstructionDocument(target),
  });
  if (current.revision !== baseRevision) return conflict();
  if (!current.writable)
    throw new InstructionFileError("read_only", "The instruction file is read-only.");

  const directory = path.dirname(target.path);
  await checkedDirectory(directory, baseRevision === null);
  let published: RegularFilePublication | null;
  try {
    published = await publishRegularFile(
      target.path,
      bytes,
      current.mode,
      async () => {
        return (await read(target)).revision === baseRevision;
      },
      baseRevision === null,
      checkedDirectory,
      fileMissing,
    );
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException)?.code === "EEXIST" && baseRevision === null)
      return conflict();
    throw cause;
  }
  if (!published) return conflict();
  target.linkAfterPublish?.();
  await syncDirectory(directory);
  const saved = await read(target.linkAfterPublish ? { ...target, readOnly: true } : target);
  const document = toDocument(target, saved);
  return published.matches(saved.file)
    ? { status: "ok", value: document }
    : { status: "conflict", document };
}

/** Account overlays also share missing files and Windows hard links. */
export async function sharedInstructionTarget(
  native: InstructionFileTarget,
  shared: InstructionFileTarget,
  linkIfMissing?: () => void,
) {
  const info = await statIfPresent(native.path);
  if (!info) return linkIfMissing ? { ...shared, linkAfterPublish: linkIfMissing } : shared;
  if (info.isFile() && info.nlink > 1) {
    const other = await statIfPresent(shared.path);
    if (other?.isFile() && other.dev === info.dev && other.ino === info.ino)
      return { ...shared, readOnly: true };
  }
  return native;
}

export async function listRuleFiles(
  directory: string,
  recursive: boolean,
  watch: WatchPath,
): Promise<string[]> {
  const resolve = (file: string) => resolveInstructionPath(file, watch).catch(() => null);
  const root = await resolve(directory);
  if (!root) return [];
  watch(root.path, true);
  if (!root.info?.isDirectory()) return [];

  const pending = [{ directory: root.path, name: "", ancestors: [root.path] }];
  const names: string[] = [];
  let count = 0;
  while (pending.length) {
    const current = pending.pop()!;
    if (!(await checkedDirectory(current.directory).catch(() => false))) continue;
    const entries = await fs.opendir(current.directory).catch(() => null);
    if (!entries) continue;
    for await (const entry of entries) {
      if (++count > 4096) return names.toSorted();
      const name = path.join(current.name, entry.name);
      const linked = entry.isSymbolicLink();
      if ((entry.isFile() || linked) && entry.name.endsWith(".md")) names.push(name);
      if (!recursive || current.ancestors.length > 16 || !(entry.isDirectory() || linked)) continue;
      const file = path.join(current.directory, entry.name);
      const resolved = linked ? await resolve(file) : null;
      const subdirectory = resolved?.path ?? file;
      if (current.ancestors.includes(subdirectory)) continue;
      if (linked && resolved && (!resolved.info || resolved.info.isDirectory()))
        watch(subdirectory, true);
      if (linked && !resolved?.info?.isDirectory()) continue;
      pending.push({
        directory: subdirectory,
        name,
        ancestors: [...current.ancestors, subdirectory],
      });
    }
  }
  return names.toSorted();
}
