import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import {
  isCodexNonGitRepositoryMessage,
  runCodexGitCommand,
  type CodexGitCommandResult,
} from "../codex/codex-git-command";

const GIT_PROBE_TIMEOUT_MS = 8_000;
const GIT_PROBE_MAX_OUTPUT_BYTES = 256 * 1_024;

type GitProbeCommand = (
  args: readonly string[],
  cwd: string,
  options: {
    readonly env: NodeJS.ProcessEnv;
    readonly maxOutputBytes: number;
    readonly signal: AbortSignal;
    readonly timeoutMs: number;
  },
) => Promise<CodexGitCommandResult>;

export interface CodexGitProbeOptions {
  readonly environment: NodeJS.ProcessEnv;
  readonly command?: GitProbeCommand;
  readonly remoteIsNonGitWorkspace?: (hostId: string, cwd: string) => Effect.Effect<boolean>;
}

/** Git gave no answer; the cause carries its own words. */
export class CodexGitProbeError extends Data.TaggedError("CodexGitProbeError")<{
  readonly cause: unknown;
}> {}

export class CodexGitProbe extends Context.Service<
  CodexGitProbe,
  {
    readonly readPath: (cwd: string, args: readonly string[]) => Effect.Effect<string | null>;
    /**
     * The root of the repository a local folder is in, or null outside any. Fails when Git cannot
     * tell, such as for a missing folder or a repository it refuses to read.
     */
    readonly repositoryRoot: (cwd: string) => Effect.Effect<string | null, CodexGitProbeError>;
    readonly isNonGitWorkspaceOnHost: (hostId: string, cwd: string) => Effect.Effect<boolean>;
  }
>()("nodex/main/codex-application/CodexGitProbe") {}

export const make = (options: CodexGitProbeOptions): CodexGitProbe["Service"] => {
  const command = options.command ?? runCodexGitCommand;
  const run = (cwd: string, args: readonly string[]) =>
    Effect.tryPromise({
      try: (signal) =>
        command(args, cwd, {
          env: options.environment,
          maxOutputBytes: GIT_PROBE_MAX_OUTPUT_BYTES,
          signal,
          timeoutMs: GIT_PROBE_TIMEOUT_MS,
        }),
      catch: (cause) => new CodexGitProbeError({ cause }),
    });

  const readPath = (cwd: string, args: readonly string[]): Effect.Effect<string | null> => {
    const normalizedCwd = cwd.trim();
    if (!normalizedCwd) return Effect.succeed(null);
    return run(normalizedCwd, args).pipe(
      Effect.map((result) => result.stdout.trim() || null),
      Effect.catch(() => Effect.succeed(null)),
    );
  };

  const repositoryRoot = (cwd: string): Effect.Effect<string | null, CodexGitProbeError> => {
    const normalizedCwd = cwd.trim();
    if (!normalizedCwd)
      return Effect.fail(new CodexGitProbeError({ cause: new Error("Folder is unavailable") }));
    return run(normalizedCwd, ["rev-parse", "--show-toplevel"]).pipe(
      Effect.map((result) => result.stdout.trim() || null),
      Effect.catch((error) =>
        isCodexNonGitRepositoryMessage(String(error.cause))
          ? Effect.succeed(null)
          : Effect.fail(error),
      ),
    );
  };

  const isNonGitWorkspaceOnHost = (hostId: string, cwd: string): Effect.Effect<boolean> => {
    if (hostId === "local")
      return repositoryRoot(cwd).pipe(
        Effect.map((root) => root === null),
        Effect.orElseSucceed(() => false),
      );
    if (!options.remoteIsNonGitWorkspace) return Effect.succeed(false);
    return options.remoteIsNonGitWorkspace(hostId, cwd);
  };

  return CodexGitProbe.of({ readPath, repositoryRoot, isNonGitWorkspaceOnHost });
};
