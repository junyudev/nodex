import { execFile } from "node:child_process";
import { watch, type FSWatcher } from "node:fs";
import { symlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import type { ModGitCommand } from "../../../host/mods/ModGit";
import type { ModRegistryPlatform } from "../../../host/mods/ModRegistry";

const exec = promisify(execFile);

/** Git runs without inherited hooks, filters, helpers or transport rewrites. */
const systemModGit =
  (environment: NodeJS.ProcessEnv, platform: string): ModGitCommand =>
  async (cwd, args, signal) => {
    const { stdout } = await exec(
      "git",
      [
        "-c",
        "core.hooksPath=" + (platform === "win32" ? "NUL" : "/dev/null"),
        "-c",
        "protocol.allow=never",
        "-c",
        "protocol.https.allow=always",
        "-c",
        "protocol.ssh.allow=always",
        "-c",
        "submodule.recurse=false",
        ...args,
      ],
      {
        cwd,
        env: {
          ...environment,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: platform === "win32" ? "NUL" : "/dev/null",
          GIT_TERMINAL_PROMPT: "0",
          GIT_SSH_COMMAND: "ssh -o BatchMode=yes",
        },
        signal,
        timeout: 120_000,
        windowsHide: true,
      },
    );
    return stdout.trim();
  };

function folderChanges(root: string) {
  return Stream.callback<void>(
    (queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const announce = () => {
            Queue.offerUnsafe(queue, undefined);
          };
          let subtree: FSWatcher | undefined;
          const subscribe = (
            path: string,
            recursive: boolean,
            listener: (name: string | null) => void,
          ) => {
            try {
              const watcher = watch(path, { recursive }, (_event, name) => listener(name));
              watcher.on("error", () => {
                watcher.close();
                announce();
              });
              return watcher;
            } catch {
              return undefined;
            }
          };
          const reopen = () => {
            subtree?.close();
            subtree = subscribe(root, true, announce);
          };
          const parent = subscribe(dirname(root), false, (name) => {
            if (name !== null && name !== basename(root)) return;
            reopen();
            announce();
          });
          reopen();
          announce();
          return () => {
            parent?.close();
            subtree?.close();
          };
        }),
        (close) => Effect.sync(close),
      ),
    { bufferSize: 1, strategy: "sliding" },
  );
}

export function resolveBundledModRoots(config: {
  readonly isPackaged: boolean;
  readonly resourcesPath: string;
  readonly projectRootPath: string;
}): readonly string[] {
  return [
    config.isPackaged
      ? join(config.resourcesPath, "mods", "insights")
      : join(config.projectRootPath, "packages", "insights", "dist", "mod"),
  ];
}

export function makeModRegistryNode(
  environment: NodeJS.ProcessEnv,
  platform: string,
  bundledModRoots: readonly string[] = [],
): ModRegistryPlatform {
  const gitEnvironment = Object.fromEntries(
    Object.entries(environment).filter(([key]) => !/^GIT_/iu.test(key)),
  );
  return {
    bundledModRoots,
    folderChanges,
    git: systemModGit(gitEnvironment, platform),
    linkDirectory: (source, link) =>
      symlink(source, link, platform === "win32" ? "junction" : "dir"),
  };
}
