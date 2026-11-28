import {
  constants,
  closeSync,
  fstatSync,
  lstatSync,
  linkSync,
  mkdirSync,
  openSync,
  opendirSync,
  readlinkSync,
  realpathSync,
  statSync,
  symlinkSync,
  type BigIntStats,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

// State directories include the native writer locks: two accounts cannot become
// independent writers of the same session merely because their credentials differ.
const SHARED_DIRECTORIES = [
  "sessions",
  "archived_sessions",
  "thread-writer-locks",
  "shell_snapshots",
  "worktrees",
  "skills",
  "plugins",
  "cache",
  "agents",
  "attachments",
  "automations",
  "node_repl",
  "rules",
  "prompts",
  "marketplaces",
  "memories",
  "memories-v2",
] as const;
const SHARED_INSTRUCTIONS = "AGENTS.md";
const SHARED_FILES = [
  "config.toml",
  "managed_config.toml",
  "requirements.toml",
  "hooks.json",
  "history.jsonl",
  SHARED_INSTRUCTIONS,
] as const;
const MAX_AUTH_FILE_BYTES = 1024 * 1024;
const MAX_HOME_ENTRIES = 1024;

export interface CodexAccountHome {
  readonly mode: "direct" | "overlay";
  readonly sharedHome: string;
  readonly effectiveHome: string;
  readonly directoryIdentity: { readonly device: bigint; readonly inode: bigint } | null;
  readonly sharedDirectoryIdentity: { readonly device: bigint; readonly inode: bigint } | null;
  readonly sharedEntryNames: readonly string[];
  /** A prepared Windows overlay can link instructions after their first save. */
  readonly linkSharedInstructions?: () => void;
}

function statIfPresent(file: string): BigIntStats | null {
  try {
    return lstatSync(file, { bigint: true });
  } catch (cause) {
    if (typeof cause === "object" && cause !== null && "code" in cause && cause.code === "ENOENT")
      return null;
    throw cause;
  }
}

function canonicalDirectory(directory: string): string {
  if (!isAbsolute(directory)) throw new Error("Codex account directories must be absolute paths.");
  const entry = statIfPresent(directory);
  if (entry === null) {
    const suffix: string[] = [];
    let ancestor = resolve(directory);
    while (statIfPresent(ancestor) === null) {
      suffix.unshift(basename(ancestor));
      ancestor = dirname(ancestor);
    }
    if (!statSync(ancestor).isDirectory()) throw new Error(`Not a directory: ${ancestor}`);
    return join(realpathSync(ancestor), ...suffix);
  }
  if (!statSync(directory).isDirectory()) throw new Error(`Not a directory: ${directory}`);
  return realpathSync(directory);
}

function contains(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return path === "" || (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path));
}

function assertPrivateFile(file: string, bound?: number): void {
  const entry = statIfPresent(file);
  if (entry === null) return;
  if (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1n)
    throw new Error(`Codex account file must be a private regular file: ${file}`);
  const descriptor = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const opened = fstatSync(descriptor, { bigint: true });
    if (
      !opened.isFile() ||
      opened.ino !== entry.ino ||
      opened.dev !== entry.dev ||
      opened.nlink !== 1n
    )
      throw new Error(`Codex account file changed while it was validated: ${file}`);
    if (bound !== undefined && opened.size > BigInt(bound))
      throw new Error(`Codex account file exceeds ${bound} bytes: ${file}`);
  } finally {
    closeSync(descriptor);
  }
}

function sharedEntries(sharedHome: string): ReadonlySet<string> {
  const entries = new Set<string>([...SHARED_DIRECTORIES, ...SHARED_FILES]);
  if (statIfPresent(sharedHome) === null) return entries;
  // Share the pinned runtime's state/config resources, never unknown account
  // credentials, cloud caches, installation identity or individual SQLite files.
  for (const entry of homeEntries(sharedHome))
    if (entry.endsWith(".config.toml")) entries.add(entry);
  return entries;
}

function homeEntries(home: string): readonly string[] {
  const entries: string[] = [];
  const directory = opendirSync(home);
  try {
    let entry = directory.readSync();
    while (entry !== null) {
      if (entries.length === MAX_HOME_ENTRIES)
        throw new Error(
          `Codex home contains more than ${MAX_HOME_ENTRIES} top-level entries: ${home}`,
        );
      entries.push(entry.name);
      entry = directory.readSync();
    }
    return entries;
  } finally {
    directory.closeSync();
  }
}

function assertSharedEntry(
  sharedHome: string,
  accountHome: string,
  entry: string,
  platform?: string,
): boolean {
  const link = join(accountHome, entry);
  const existing = statIfPresent(link);
  if (existing === null) return false;
  const target = join(sharedHome, entry);
  const shared = statIfPresent(target);
  if (
    platform === "win32" &&
    existing.isFile() &&
    shared?.isFile() &&
    existing.dev === shared.dev &&
    existing.ino === shared.ino
  )
    return true;
  if (platform === "win32" && existing.isSymbolicLink() && shared) {
    const actual = statSync(link, { bigint: true });
    const expected = statSync(target, { bigint: true });
    if (actual.dev === expected.dev && actual.ino === expected.ino) return true;
  }
  if (!existing.isSymbolicLink())
    throw new Error(
      `Codex account directory contains its own ${entry}. Choose a fresh account directory.`,
    );
  if (resolve(dirname(link), readlinkSync(link)) !== join(sharedHome, entry))
    throw new Error(`Codex account directory is linked to a different shared home: ${link}`);
  return true;
}

/** Detect the selected home's file-backed login without reading credentials. */
export function hasCodexAccountFile(home: CodexAccountHome): boolean {
  const file = statIfPresent(join(home.effectiveHome, "auth.json"));
  return Boolean(file?.isFile() && file.size > 0);
}

/** Validate the selected account without changing either directory or reading credentials. */
export function inspectCodexAccountHome(input: {
  readonly sharedHome: string;
  readonly accountHome: string | null;
  readonly platform: string;
}): CodexAccountHome {
  const sharedHome = canonicalDirectory(input.sharedHome);
  if (input.accountHome === null)
    return {
      mode: "direct",
      sharedHome,
      effectiveHome: sharedHome,
      directoryIdentity: null,
      sharedDirectoryIdentity: null,
      sharedEntryNames: [],
    };
  const original = statIfPresent(input.accountHome);
  if (original?.isSymbolicLink())
    throw new Error("Codex account directory must be a real directory, not a symbolic link.");
  const effectiveHome = canonicalDirectory(input.accountHome);
  if (contains(sharedHome, effectiveHome) || contains(effectiveHome, sharedHome))
    throw new Error(
      "Codex account and shared directories must be separate and cannot contain one another.",
    );
  assertPrivateFile(join(effectiveHome, "auth.json"), MAX_AUTH_FILE_BYTES);
  assertPrivateFile(join(effectiveHome, "models_cache.json"));
  // Native index removal replaces this file with rename(). It must stay private;
  // complete paginated history and authoritative names live in shared SQLite.
  assertPrivateFile(join(effectiveHome, "session_index.jsonl"));
  if (statIfPresent(effectiveHome) !== null) {
    const entries = homeEntries(effectiveHome);
    if (entries.some((entry) => /^state_\d+\.sqlite(?:-(?:wal|shm))?$/.test(entry)))
      throw new Error(
        "Codex account directory contains its own conversation database. Choose a fresh account directory.",
      );
    for (const entry of entries)
      if (entry.endsWith(".config.toml"))
        assertSharedEntry(sharedHome, effectiveHome, entry, input.platform);
  }
  for (const entry of sharedEntries(sharedHome))
    assertSharedEntry(sharedHome, effectiveHome, entry, input.platform);
  return {
    mode: "overlay",
    sharedHome,
    effectiveHome,
    directoryIdentity: null,
    sharedDirectoryIdentity: null,
    sharedEntryNames: [],
  };
}

/** Apply an explicit account selection. Never replace files, links, credentials or history. */
export function prepareCodexAccountHome(
  input: Parameters<typeof inspectCodexAccountHome>[0],
): CodexAccountHome {
  const home = inspectCodexAccountHome(input);
  if (input.accountHome === null) return home;
  mkdirSync(home.sharedHome, { recursive: true, mode: 0o700 });
  mkdirSync(home.effectiveHome, { recursive: true, mode: 0o700 });
  if (
    input.platform === "win32" &&
    statSync(home.sharedHome, { bigint: true }).dev !==
      statSync(home.effectiveHome, { bigint: true }).dev
  )
    throw new Error("Codex account and shared directories must be on the same Windows volume.");
  for (const entry of SHARED_DIRECTORIES)
    mkdirSync(join(home.sharedHome, entry), { recursive: true, mode: 0o700 });
  const allEntries = sharedEntries(home.sharedHome);
  // Complete preflight precedes the first link, so an existing conflict cannot
  // partially redirect an independently used account's native state.
  for (const entry of allEntries)
    assertSharedEntry(home.sharedHome, home.effectiveHome, entry, input.platform);
  const entries = [...allEntries].filter(
    (entry) => input.platform !== "win32" || statIfPresent(join(home.sharedHome, entry)) !== null,
  );
  for (const entry of entries) {
    const link = join(home.effectiveHome, entry);
    if (statIfPresent(link) !== null) continue;
    const target = join(home.sharedHome, entry);
    if (input.platform !== "win32") {
      symlinkSync(target, link);
      continue;
    }
    // Junctions need no Developer Mode or symlink privilege. Shared config uses
    // same-volume file links; identity checks refuse diverged/replaced files.
    if (statSync(target, { bigint: true }).isDirectory()) symlinkSync(target, link, "junction");
    else linkSync(target, link);
  }
  const directory = statSync(home.effectiveHome, { bigint: true });
  const sharedDirectory = statSync(home.sharedHome, { bigint: true });
  const prepared: CodexAccountHome = {
    ...home,
    directoryIdentity: { device: directory.dev, inode: directory.ino },
    sharedDirectoryIdentity: { device: sharedDirectory.dev, inode: sharedDirectory.ino },
    sharedEntryNames: entries,
    ...(input.platform === "win32"
      ? {
          linkSharedInstructions: () => {
            linkCodexAccountInstructions(prepared);
            if (!entries.includes(SHARED_INSTRUCTIONS)) entries.push(SHARED_INSTRUCTIONS);
          },
        }
      : {}),
  };
  return prepared;
}

/** Install the late-created file without replacing account-local content. */
function linkCodexAccountInstructions(home: CodexAccountHome): void {
  assertCodexAccountHomeIdentity(home, "win32");
  const source = join(home.sharedHome, SHARED_INSTRUCTIONS);
  const destination = join(home.effectiveHome, SHARED_INSTRUCTIONS);
  if (!statIfPresent(source)?.isFile())
    throw new Error("Shared Codex instructions are unavailable.");
  try {
    linkSync(source, destination);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException)?.code !== "EEXIST") throw cause;
  }
  if (!assertSharedEntry(home.sharedHome, home.effectiveHome, SHARED_INSTRUCTIONS, "win32"))
    throw new Error("The Codex account lost its shared instructions before the save completed.");
}

/** Fence process restarts against an account path that was replaced after startup. */
export function assertCodexAccountHomeIdentity(home: CodexAccountHome, platform: string): void {
  if (home.directoryIdentity === null || home.sharedDirectoryIdentity === null) return;
  const checked = inspectCodexAccountHome({
    sharedHome: home.sharedHome,
    accountHome: home.effectiveHome,
    platform,
  });
  const account = statSync(checked.effectiveHome, { bigint: true });
  const shared = statSync(checked.sharedHome, { bigint: true });
  if (
    account.dev !== home.directoryIdentity.device ||
    account.ino !== home.directoryIdentity.inode ||
    shared.dev !== home.sharedDirectoryIdentity.device ||
    shared.ino !== home.sharedDirectoryIdentity.inode
  )
    throw new Error(
      "Codex account or shared directory changed after startup. Restart Nodex to select it again.",
    );
  for (const entry of home.sharedEntryNames) {
    if (!assertSharedEntry(home.sharedHome, home.effectiveHome, entry, platform))
      throw new Error(
        `Codex account directory lost its shared ${entry}. Restart Nodex to prepare it again.`,
      );
  }
}

/**
 * Explicit native config retains precedence over this fallback; the shared CLI and every
 * selected account therefore use the same native history store.
 */
export function codexAccountHistoryEnvironment(
  home: CodexAccountHome,
  environment: Readonly<NodeJS.ProcessEnv>,
): { readonly CODEX_SQLITE_HOME?: string } {
  if (home.mode === "direct") return {};
  return { CODEX_SQLITE_HOME: environment.CODEX_SQLITE_HOME?.trim() || home.sharedHome };
}

export function codexAccountHomeEnvironment(
  home: CodexAccountHome,
  environment: Readonly<NodeJS.ProcessEnv>,
): NodeJS.ProcessEnv {
  return {
    ...environment,
    CODEX_HOME: home.effectiveHome,
    ...codexAccountHistoryEnvironment(home, environment),
  };
}

export function codexAccountHomeLaunchArgs(home: CodexAccountHome): readonly string[] {
  return home.mode === "direct" ? [] : ["-c", 'cli_auth_credentials_store="file"'];
}
