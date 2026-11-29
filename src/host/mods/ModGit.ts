import { mkdir, rm } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { ModGitInput } from "../../shared/mods/registry";

/** Only transports handled by Git itself. SCP-style SSH URLs also work. */
export function isModGitUrl(value: string): boolean {
  if (/^[\w.-]+@[\w.-]+:[^\s\0]+$/u.test(value)) return true;
  try {
    const url = new URL(value);
    return (
      (url.protocol === "https:" || url.protocol === "ssh:") &&
      !!url.hostname &&
      !url.password &&
      (url.protocol === "ssh:" || !url.username) &&
      !/[\s\0]/u.test(value)
    );
  } catch {
    return false;
  }
}

export function modGitSubdirectory(value: string | undefined): string | null {
  if (!value || value === ".") return null;
  const path = value.replace(/^\.\//u, "").replace(/\/$/u, "");
  if (
    !path ||
    isAbsolute(path) ||
    /[\\:\0]/u.test(path) ||
    path.split("/").some((part) => !part || [".", "..", ".git"].includes(part.toLowerCase()))
  )
    throw new Error("Choose a subdirectory inside the Git repository.");
  return path;
}

/** Runs Git with the checkout's configuration and without inherited hooks, filters or helpers. */
export type ModGitCommand = (
  cwd: string,
  args: readonly string[],
  signal: AbortSignal,
) => Promise<string>;

/** Fetch a shallow detached checkout, including when the requested ref is a commit. */
export async function checkoutModGit(
  git: ModGitCommand,
  directory: string,
  { url, ref }: ModGitInput,
  signal: AbortSignal,
): Promise<string> {
  if (!isModGitUrl(url)) throw new Error("Enter an HTTPS or SSH Git repository URL.");
  if (ref !== undefined && (!ref || /^[-+]|[\s\0:*^~?\[\\]/u.test(ref)))
    throw new Error("Enter a Git branch, tag or commit.");
  await mkdir(directory, { mode: 0o700 });
  try {
    await git(directory, ["init", "--quiet", "--template="], signal);
    await git(
      directory,
      ["fetch", "--quiet", "--depth=1", "--no-tags", "--", url, ref ?? "HEAD"],
      signal,
    );
    const commit = await git(directory, ["rev-parse", "--verify", "FETCH_HEAD^{commit}"], signal);
    await git(directory, ["checkout", "--quiet", "--detach", commit], signal);
    await rm(join(directory, ".git"), { recursive: true, force: true });
    return commit;
  } catch {
    throw new Error("Could not check out the Git repository at the requested ref.");
  }
}
