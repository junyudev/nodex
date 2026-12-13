/* @effect-diagnostics asyncFunction:off newPromise:off -- Native filesystem permissions are a Node Adapter boundary. */
import { execFile } from "./child-stdio-errors";
import { chmod } from "node:fs/promises";

interface PrivatePath {
  readonly path: string;
  readonly directory: boolean;
}

// Starting Core's executable can take seconds while a scanner inspects it or the disk is busy,
// as when a Component unpacks. The deadline only ends a command that hangs.
const NATIVE_COMMAND_TIMEOUT_MS = 30_000;

/** Core's one-shot platform command runs without a daemon, Store or shell. */
const nativePrivatePaths = (coreExecutable: string, request: object): Promise<void> =>
  new Promise((resolve, reject) => {
    const child = execFile(
      coreExecutable,
      ["--private-filesystem"],
      { windowsHide: true, timeout: NATIVE_COMMAND_TIMEOUT_MS, maxBuffer: 4096 },
      (error, _stdout, stderr) => {
        if (!error) return resolve();
        const detail = stderr.trim();
        reject(
          new Error(
            error.killed
              ? `Core's private filesystem command did not finish within ${NATIVE_COMMAND_TIMEOUT_MS / 1000} seconds`
              : `Core's private filesystem command failed${detail ? `: ${detail}` : ` with exit code ${String(error.code)}`}`,
            { cause: error },
          ),
        );
      },
    );
    child.stdin!.end(JSON.stringify(request));
  });

/** Secure private files and inheritable directories with the native permission model. */
export const makePrivatePaths = async (
  entries: readonly PrivatePath[],
  coreExecutable: string,
): Promise<void> => {
  if (process.platform === "win32")
    return nativePrivatePaths(coreExecutable, { verify: false, entries });
  await Promise.all(entries.map((entry) => chmod(entry.path, entry.directory ? 0o700 : 0o600)));
};

/** Read the actual native owner and permissions without changing them. */
export const verifyPrivatePaths = (
  entries: readonly PrivatePath[],
  coreExecutable: string,
): Promise<void> => nativePrivatePaths(coreExecutable, { verify: true, entries });

/** Create or validate a private store from a trusted Profile directory on Windows. */
export const ensurePrivateDirectoryBoundary = (
  coreExecutable: string,
  profile: string,
  directory: string,
) => nativePrivatePaths(coreExecutable, { boundary: profile, directory, verifyDescendant: false });

export const verifyPrivateDirectoryDescendant = (
  coreExecutable: string,
  boundary: string,
  directory: string,
) => nativePrivatePaths(coreExecutable, { boundary, directory, verifyDescendant: true });
