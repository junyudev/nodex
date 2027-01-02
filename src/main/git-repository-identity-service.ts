import path from "node:path";
import { stat } from "node:fs/promises";
import type { GitRepositoryIdentity } from "../shared/git-repository-identity";
import { parseGitRepositoryOwnerRepo } from "../shared/git-repository-identity";
import { isCodexNonGitRepositoryMessage, runCodexGitCommand } from "./codex/codex-git-command";

const GIT_COMMAND_TIMEOUT_MS = 5_000;

async function ensureDirectory(cwd: string, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  const normalizedCwd = cwd.trim();
  if (!normalizedCwd) {
    throw new Error("Working directory is required");
  }

  const entry = await stat(normalizedCwd).catch(() => null);
  signal?.throwIfAborted();
  if (!entry?.isDirectory()) {
    throw new Error(`Working directory not found: ${normalizedCwd}`);
  }

  return normalizedCwd;
}

const runGit = (args: string[], cwd: string, signal?: AbortSignal) =>
  runCodexGitCommand(args, cwd, { signal, timeoutMs: GIT_COMMAND_TIMEOUT_MS });

async function readRemoteUrl(repositoryRoot: string, signal?: AbortSignal): Promise<string | null> {
  const remoteList: string[] = await runGit(["remote"], repositoryRoot, signal)
    .then(({ stdout }) =>
      stdout
        .split(/\r?\n/)
        .map((remote) => remote.trim())
        .filter(Boolean),
    )
    .catch(() => {
      signal?.throwIfAborted();
      return [];
    });
  const remote = remoteList.includes("origin") ? "origin" : remoteList[0];
  if (!remote) return null;

  return runGit(["remote", "get-url", remote], repositoryRoot, signal)
    .then(({ stdout }) => stdout.trim() || null)
    .catch(() => {
      signal?.throwIfAborted();
      return null;
    });
}

export async function readGitRepositoryIdentity(
  cwd: string,
  signal?: AbortSignal,
): Promise<GitRepositoryIdentity | null> {
  const normalizedCwd = await ensureDirectory(cwd, signal);

  try {
    const repositoryRoot = await runGit(
      ["rev-parse", "--show-toplevel"],
      normalizedCwd,
      signal,
    ).then(({ stdout }) => (stdout.trim() ? path.normalize(stdout.trim()) : ""));
    if (!repositoryRoot) return null;

    const originUrl = await readRemoteUrl(repositoryRoot, signal);
    return {
      repositoryRoot,
      ownerRepo: parseGitRepositoryOwnerRepo(originUrl),
    };
  } catch (error) {
    if (isCodexNonGitRepositoryMessage(String(error))) return null;
    throw error;
  }
}
