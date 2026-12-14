import { renamePath } from "@nodex/agent-runtime/windows-file-holds";
import { createHash, randomUUID } from "node:crypto";
import { constants, type Stats } from "node:fs";
import * as fs from "node:fs/promises";
import path from "node:path";

const missing = (cause: unknown) => (cause as NodeJS.ErrnoException)?.code === "ENOENT";
export const statIfPresent = (file: string) =>
  fs.lstat(file).catch((cause: unknown) => {
    if (missing(cause)) return null;
    throw cause;
  });

export function isContained(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

export const fileIdentity = (...parts: readonly string[]): string =>
  createHash("sha256").update(JSON.stringify(parts)).digest("base64url");

interface RegularFileContents {
  readonly device: number;
  readonly inode: number;
  readonly bytes: Buffer;
}

export interface RegularFilePublication {
  readonly matches: (readback: RegularFileContents | null) => boolean;
}

export async function readBoundedRegularFile<Failure extends Error>(
  file: string,
  limit: number,
  fail: (reason: "missing" | "not_regular" | "replaced" | "too_large" | "changed") => Failure,
) {
  const before = await statIfPresent(file);
  if (!before) throw fail("missing");
  if (!before.isFile()) throw fail("not_regular");
  const handle = await fs.open(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.ino !== before.ino || info.dev !== before.dev)
      throw fail("replaced");
    if (info.size > limit) throw fail("too_large");
    const buffer = Buffer.alloc(info.size + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const after = await handle.stat();
    if (bytesRead !== info.size || info.mtimeMs !== after.mtimeMs || info.ctimeMs !== after.ctimeMs)
      throw fail("changed");
    const bytes = buffer.subarray(0, bytesRead);
    return {
      bytes,
      device: info.dev,
      inode: info.ino,
      mode: info.mode & 0o777,
      revision: fileIdentity(
        file,
        String(info.dev),
        String(info.ino),
        String(info.ctimeMs),
        createHash("sha256").update(bytes).digest("hex"),
      ),
    };
  } finally {
    await handle.close();
  }
}

/** Publish in the same directory and identify the file for the caller's readback. */
export async function publishRegularFile(
  file: string,
  bytes: Buffer,
  mode: number,
  beforePublish: () => Promise<boolean>,
  create: boolean,
  checkDirectory: (directory: string) => Promise<boolean>,
  directoryMissing: () => Error,
): Promise<RegularFilePublication | null> {
  const directory = path.dirname(file);
  if (!(await checkDirectory(directory))) throw directoryMissing();
  const temporary = path.join(directory, `.nodex-file-${randomUUID()}`);
  const handle = await fs.open(temporary, "wx", mode);
  try {
    let staged: Stats;
    try {
      await handle.writeFile(bytes);
      await handle.chmod(mode);
      await handle.sync();
      staged = await handle.stat();
    } finally {
      await handle.close();
    }
    if (!(await checkDirectory(directory)) || !(await beforePublish())) return null;
    if (create) await fs.link(temporary, file);
    else await renamePath(temporary, file);
    return {
      matches: (readback) =>
        readback !== null &&
        readback.device === staged.dev &&
        readback.inode === staged.ino &&
        readback.bytes.equals(bytes),
    };
  } finally {
    if (await checkDirectory(directory).catch(() => false)) await fs.rm(temporary, { force: true });
  }
}
