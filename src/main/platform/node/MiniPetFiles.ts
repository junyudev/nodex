import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { isMiniPetId, MINI_PET_FILE_EXTENSION } from "../../../shared/mini-pet";
import { MiniPetError } from "../../mini/MiniPetError";
import { openRegularFile } from "./open-regular-file";

const extension = `.${MINI_PET_FILE_EXTENSION}`;

export const sha256MiniPet = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

export const resolveMiniPetCatalogUrl = (value: string): URL =>
  isAbsolute(value) || !/^[a-z][a-z\d+.-]*:/i.test(value) ? pathToFileURL(value) : new URL(value);

const isMissing = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

const removeTemporary = (path: string) => rm(path, { force: true }).catch(() => undefined);

const fileEffect = <A>(work: () => Promise<A>, message: string) =>
  Effect.tryPromise({ try: work, catch: (cause) => new MiniPetError({ message, cause }) });

export function readMiniPetFile(path: string | URL): Stream.Stream<Uint8Array, MiniPetError> {
  return Stream.unwrap(
    Effect.acquireRelease(
      fileEffect(
        () => openRegularFile(typeof path === "string" ? path : fileURLToPath(path)),
        "Could not open the Pet file.",
      ),
      (file) => Effect.promise(() => file.close().catch(() => undefined)),
    ).pipe(
      Effect.map((file) =>
        Stream.unfold(0, (position) =>
          fileEffect(
            () => file.read({ buffer: new Uint8Array(64 * 1024), position }),
            "Could not read the Pet file.",
          ).pipe(
            Effect.map(({ buffer, bytesRead }) =>
              bytesRead === 0
                ? undefined
                : ([buffer.subarray(0, bytesRead), position + bytesRead] as const),
            ),
          ),
        ),
      ),
    ),
  );
}

/** All installed Pet paths derive from the active Profile and a validated id. */
export function miniPetFiles(profileHome: string) {
  const directory = join(profileHome, "mini-pets");
  const pathFor = (id: string): string => {
    if (!isMiniPetId(id)) throw new Error("Invalid Pet id.");
    return join(directory, `${id}${extension}`);
  };
  const requireDirectory = async () => {
    const entry = await lstat(directory);
    if (!entry.isDirectory() || entry.isSymbolicLink()) {
      throw new Error("The Pet library must be a regular directory.");
    }
  };
  return {
    list: fileEffect(async () => {
      try {
        await requireDirectory();
      } catch (error) {
        if (isMissing(error)) return [];
        throw error;
      }
      const names = await readdir(directory, { withFileTypes: true });
      return names
        .flatMap((entry) => {
          const id = entry.name.slice(0, -extension.length);
          return entry.isFile() && entry.name.endsWith(extension) && isMiniPetId(id) ? [id] : [];
        })
        .sort();
    }, "Could not read the installed Pet library."),
    read: (id: string) =>
      Stream.unwrap(
        fileEffect(requireDirectory, "Could not open the installed Pet library.").pipe(
          Effect.map(() => readMiniPetFile(pathFor(id))),
        ),
      ),
    stage: (id: string, bytes: Uint8Array) =>
      Effect.acquireRelease(
        fileEffect(async () => {
          const target = pathFor(id);
          const temporary = join(directory, `.${randomUUID()}.tmp`);
          await mkdir(directory, { recursive: true, mode: 0o700 });
          await requireDirectory();
          try {
            await writeFile(temporary, bytes, { flag: "wx", mode: 0o600 });
            return { target, temporary };
          } catch (error) {
            await removeTemporary(temporary);
            throw error;
          }
        }, "Could not save the Pet to this Profile."),
        ({ temporary }) => Effect.promise(() => removeTemporary(temporary)),
      ).pipe(
        Effect.map(({ target, temporary }) =>
          fileEffect(() => rename(temporary, target), "Could not install the Pet in this Profile."),
        ),
      ),
    remove: (id: string) =>
      fileEffect(async () => {
        const target = pathFor(id);
        try {
          await requireDirectory();
          await rm(target, { force: true });
        } catch (error) {
          if (!isMissing(error)) throw error;
        }
      }, "Could not remove the Pet from this Profile."),
  };
}
