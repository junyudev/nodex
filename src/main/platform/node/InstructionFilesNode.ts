import { constants } from "node:fs";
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
const tooLarge = () =>
  new InstructionFileError("too_large", "The instruction file exceeds 512 KiB.");
const decode = (bytes: Buffer) =>
  new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
const fileMissing = () =>
  new InstructionFileError("unavailable", "The instruction file disappeared.");

export interface InstructionFileTarget {
  readonly path: string;
  readonly readOnly?: boolean;
  /** The account-home owner can install a missing alias once the source exists. */
  readonly linkAfterPublish?: () => void;
}

export const instructionFileId = ({ path }: InstructionFileTarget) =>
  fileIdentity("instruction-file", path);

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

/** Only the exact aliases declared by Nodex's launchers can lead outside a scoped directory. */
export async function sharedInstructionTarget(
  native: InstructionFileTarget,
  shared: InstructionFileTarget,
  linkIfMissing?: () => void,
) {
  const info = await statIfPresent(native.path);
  if (!info) return linkIfMissing ? { ...shared, linkAfterPublish: linkIfMissing } : shared;
  if (info.isSymbolicLink()) {
    const destination = path.resolve(path.dirname(native.path), await fs.readlink(native.path));
    return destination === shared.path ? shared : native;
  }
  if (info.isFile() && info.nlink > 1) {
    const other = await statIfPresent(shared.path);
    if (other?.isFile() && other.dev === info.dev && other.ino === info.ino)
      return { ...shared, readOnly: true };
  }
  return native;
}

export async function listRuleFiles(directory: string, recursive: boolean): Promise<string[]> {
  const pending = [{ directory, depth: 0 }];
  const names: string[] = [];
  let count = 0;
  while (pending.length) {
    const current = pending.pop()!;
    if (!(await checkedDirectory(current.directory).catch(() => false))) continue;
    const entries = await fs.opendir(current.directory).catch(() => null);
    if (!entries) continue;
    for await (const entry of entries) {
      if (++count > 4096) return names.toSorted();
      const file = path.join(current.directory, entry.name);
      if (entry.isFile() && entry.name.endsWith(".md")) names.push(path.relative(directory, file));
      if (recursive && entry.isDirectory() && current.depth < 16)
        pending.push({ directory: file, depth: current.depth + 1 });
    }
  }
  return names.toSorted();
}
