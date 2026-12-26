/* @effect-diagnostics asyncFunction:off -- SessionStore is the SDK's Promise-based persistence boundary. */
import type { SessionKey, SessionStore, SessionStoreEntry } from "@anthropic-ai/claude-agent-sdk";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { openClaudeTranscriptCopy, type ClaudeTranscriptCopy } from "./ClaudeTranscriptCopy.ts";

const MAX_SESSION_BYTES = 128 * 1024 * 1024;
const MAX_RECORDS = 250_000;
const MAX_PROJECTS = 10_000;
const segment = /^[A-Za-z0-9_-]{1,256}$/;
const absent = (cause: unknown) =>
  typeof cause === "object" && cause !== null && "code" in cause && cause.code === "ENOENT";
const validateSegment = (value: string) => {
  if (!segment.test(value)) throw new Error("Invalid Claude history key.");
  return value;
};
const suffix = (key: SessionKey) => {
  validateSegment(key.projectKey);
  validateSegment(key.sessionId);
  if (key.subpath === undefined) return [`${key.sessionId}.jsonl`];
  const parts = key.subpath.split("/").map(validateSegment);
  if (parts.length > 32) throw new Error("Claude subagent history exceeds its path bound.");
  return [key.sessionId, ...parts.slice(0, -1), `${parts.at(-1)!}.jsonl`];
};

async function syncDirectory(directory: string) {
  const handle = await fs.open(directory, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function directory(
  root: string,
  parts: readonly string[],
  { create = false, personal = false } = {},
): Promise<string | null> {
  let selected = root;
  for (const part of ["", ...parts]) {
    selected = path.join(selected, part);
    if (create) {
      const created = await fs
        .mkdir(selected, { mode: 0o700 })
        .then(() => true)
        .catch((cause: unknown) => {
          if (
            typeof cause !== "object" ||
            cause === null ||
            !("code" in cause) ||
            cause.code !== "EEXIST"
          )
            throw cause;
          return false;
        });
      if (created) await syncDirectory(path.dirname(selected));
    }
    const stat = await (personal ? fs.stat : fs.lstat)(selected).catch((cause: unknown) => {
      if (absent(cause)) return null;
      throw cause;
    });
    if (stat === null) return null;
    if (!stat.isDirectory() || stat.isSymbolicLink())
      throw new Error("Claude history must use real directories.");
  }
  return selected;
}

async function read(
  file: string,
): Promise<{ entries: SessionStoreEntry[]; bytes: number; stamp: string } | null> {
  const handle = await fs
    .open(file, constants.O_RDONLY | constants.O_NOFOLLOW)
    .catch((cause: unknown) => {
      if (absent(cause)) return null;
      throw cause;
    });
  if (handle === null) return null;
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_SESSION_BYTES)
      throw new Error("Claude transcript exceeds its safe native resume boundary.");
    const text = await handle.readFile({ encoding: "utf8" });
    const entries: SessionStoreEntry[] = [];
    for (const line of text.split("\n")) {
      if (line.length === 0) continue;
      const entry: unknown = JSON.parse(line);
      if (
        typeof entry !== "object" ||
        entry === null ||
        !("type" in entry) ||
        typeof entry.type !== "string" ||
        ("uuid" in entry && entry.uuid !== undefined && typeof entry.uuid !== "string")
      )
        throw new Error("Claude transcript contains an invalid native entry.");
      entries.push(entry as SessionStoreEntry);
      if (entries.length > MAX_RECORDS)
        throw new Error("Claude transcript exceeds its native record boundary.");
    }
    return {
      entries,
      bytes: stat.size,
      stamp: `${stat.dev}:${stat.ino}:${stat.mtimeMs}:${stat.size}`,
    };
  } finally {
    await handle.close();
  }
}

/** Instance-scoped native history for standalone SDK operations. */
interface OwnedClaudeSessionStore extends SessionStore {
  readonly loadRoot: (
    key: Omit<SessionKey, "subpath">,
  ) => Promise<{ readonly file: string; readonly entries: SessionStoreEntry[] } | null>;
  /** Gives one SDK fork a store that leaves images and documents on disk. */
  readonly fork: <A>(
    run: (store: SessionStore) => Promise<A>,
    options?: {
      /**
       * The home is the person's own, not one Nodex manages. Its history may be linked from
       * elsewhere, and Claude Code named its project folders, so a fork stays beside its source.
       */
      readonly personal?: boolean;
    },
  ) => Promise<A>;
}

export function createClaudeSessionStores() {
  const stores = new Map<string, OwnedClaudeSessionStore>();
  const lanes = new Map<string, Promise<void>>();
  const retiredSessions = new Set<string>();
  const indices = new Map<string, { stamp: string; records: number; uuids: Map<string, string> }>();
  const hash = (entry: SessionStoreEntry) =>
    createHash("sha256").update(JSON.stringify(entry)).digest("hex");
  return (home: string): OwnedClaudeSessionStore => {
    if (!path.isAbsolute(home) || path.normalize(home) !== home)
      throw new Error("Claude history requires an absolute managed path.");
    const cached = stores.get(home);
    if (cached !== undefined) return cached;
    if (stores.size >= 256)
      throw new Error("Claude history configuration exceeds its instance boundary.");
    const locate = async (key: SessionKey, { create = false, personal = false } = {}) => {
      const tail = suffix(key);
      const project = await directory(home, ["projects", key.projectKey], { create, personal });
      const direct = project === null ? null : path.join(project, ...tail);
      if (create) {
        await directory(home, ["projects", key.projectKey, ...tail.slice(0, -1)], { create });
        return direct;
      }
      if (
        direct !== null &&
        (await fs.lstat(direct).then(
          () => true,
          (cause: unknown) => {
            if (absent(cause)) return false;
            throw cause;
          },
        ))
      ) {
        await directory(home, ["projects", key.projectKey, ...tail.slice(0, -1)], { personal });
        return direct;
      }
      // A managed workspace can move between Profiles. UUID identity selects one captured project.
      const projects = await directory(home, ["projects"], { personal });
      if (projects === null) return null;
      let selected: string | null = null;
      let count = 0;
      const listed = await fs.opendir(projects);
      for await (const entry of listed) {
        if (++count > MAX_PROJECTS)
          throw new Error("Claude project lookup exceeds its metadata boundary.");
        if (!entry.isDirectory()) continue;
        if (personal && !segment.test(entry.name)) continue;
        validateSegment(entry.name);
        const folder = await directory(home, ["projects", entry.name, ...tail.slice(0, -1)], {
          personal,
        });
        if (folder === null) continue;
        const candidate = path.join(folder, tail.at(-1)!);
        const exists = await fs.lstat(candidate).then(
          () => true,
          (cause: unknown) => {
            if (absent(cause)) return false;
            throw cause;
          },
        );
        if (!exists) continue;
        if (selected !== null) throw new Error("Claude session has ambiguous project ownership.");
        selected = candidate;
      }
      return selected;
    };
    // Mirroring and deletion share one session lane, including every child transcript.
    const inSessionLane = (key: SessionKey, run: () => Promise<void>) => {
      validateSegment(key.sessionId);
      const laneKey = JSON.stringify([home, key.sessionId]);
      const previous = lanes.get(laneKey) ?? Promise.resolve();
      const next = previous.catch(() => undefined).then(run);
      lanes.set(laneKey, next);
      return next.finally(() => {
        if (lanes.get(laneKey) === next) lanes.delete(laneKey);
      });
    };
    const store: OwnedClaudeSessionStore = {
      fork: async (run, options) => {
        const personal = options?.personal ?? false;
        let source: { readonly file: string; readonly copy: ClaudeTranscriptCopy } | undefined;
        try {
          return await run({
            load: async (key) => {
              const file = await locate(key, { personal });
              if (file === null) return null;
              const copy = await openClaudeTranscriptCopy(file, { followLinks: personal });
              source = { file, copy };
              return copy.load();
            },
            append: (key, entries) =>
              inSessionLane(key, async () => {
                if (source === undefined) throw new Error("Claude fork has no source transcript.");
                const file = personal
                  ? path.join(path.dirname(source.file), ...suffix(key))
                  : await locate(key, { create: true });
                if (file === null)
                  throw new Error("Claude history could not create its project directory.");
                await source.copy.write(file, entries);
                await syncDirectory(await fs.realpath(path.dirname(file)));
              }),
          });
        } finally {
          await source?.copy.close();
        }
      },
      loadRoot: async (key) => {
        const file = await locate({ projectKey: key.projectKey, sessionId: key.sessionId });
        if (file === null) return null;
        const result = await read(file);
        return result === null ? null : { file, entries: result.entries };
      },
      load: async (key) => {
        const file = await locate(key);
        if (file === null) return null;
        const result = await read(file);
        if (result === null) return null;
        if (
          key.subpath === undefined ||
          result.entries.some((entry) => entry.type === "agent_metadata")
        )
          return result.entries;
        const metadataFile = file.slice(0, -".jsonl".length) + ".meta.json";
        const metadata = await fs
          .open(metadataFile, constants.O_RDONLY | constants.O_NOFOLLOW)
          .catch((cause: unknown) => {
            if (absent(cause)) return null;
            throw cause;
          });
        if (metadata === null) return result.entries;
        try {
          const stat = await metadata.stat();
          if (!stat.isFile() || stat.nlink !== 1 || stat.size > 64 * 1024)
            throw new Error("Claude subagent metadata is invalid.");
          const value: unknown = JSON.parse(await metadata.readFile({ encoding: "utf8" }));
          if (typeof value !== "object" || value === null || Array.isArray(value))
            throw new Error("Claude subagent metadata is invalid.");
          return [...result.entries, { ...value, type: "agent_metadata" }];
        } finally {
          await metadata.close();
        }
      },
      listSubkeys: async (key) => {
        const primary = await locate(key);
        if (primary === null) return [];
        const relative = path.relative(home, primary).split(path.sep).slice(0, -1);
        const session = await directory(home, [...relative, validateSegment(key.sessionId)]);
        if (session === null) return [];
        const pending = [session];
        const keys: string[] = [];
        let inspected = 0;
        while (pending.length > 0) {
          const current = pending.pop()!;
          const listed = await fs.opendir(current);
          for await (const entry of listed) {
            if (++inspected > MAX_RECORDS)
              throw new Error("Claude subagent roster exceeds its metadata boundary.");
            if (entry.isSymbolicLink())
              throw new Error("Claude subagent history must not contain symbolic links.");
            const file = path.join(current, entry.name);
            if (entry.isDirectory()) {
              pending.push(file);
              continue;
            }
            if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
            const subpath = path
              .relative(session, file)
              .slice(0, -".jsonl".length)
              .split(path.sep)
              .join("/");
            suffix({ ...key, subpath });
            keys.push(subpath);
          }
        }
        return keys;
      },
      delete: (key) =>
        inSessionLane(key, async () => {
          if (key.subpath !== undefined)
            throw new Error("Claude session deletion requires a root transcript.");
          const file = await locate(key);
          if (file === null) {
            retiredSessions.add(JSON.stringify([home, key.sessionId]));
            return;
          }
          const stat = await fs.lstat(file);
          if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)
            throw new Error("Claude session deletion requires an owned transcript.");
          const relative = path.relative(home, path.dirname(file)).split(path.sep);
          const children = await directory(home, [...relative, key.sessionId]);
          if (children !== null) await fs.rm(children, { recursive: true });
          await fs.unlink(file);
          await syncDirectory(path.dirname(file));
          indices.delete(file);
          retiredSessions.add(JSON.stringify([home, key.sessionId]));
        }),
      append: (key, entries) =>
        inSessionLane(key, async () => {
          if (retiredSessions.has(JSON.stringify([home, key.sessionId])))
            throw new Error("Claude temporary session has been discarded.");
          const file = (await locate(key)) ?? (await locate(key, { create: true }));
          if (file === null)
            throw new Error("Claude history could not create its project directory.");
          const stat = await fs.lstat(file).catch((cause: unknown) => {
            if (absent(cause)) return null;
            throw cause;
          });
          const stamp = stat === null ? "" : `${stat.dev}:${stat.ino}:${stat.mtimeMs}:${stat.size}`;
          let index = indices.get(file);
          if (index?.stamp !== stamp) {
            const existing = await read(file);
            index = {
              stamp,
              records: existing?.entries.length ?? 0,
              uuids: new Map(
                existing?.entries.flatMap((entry) =>
                  entry.uuid === undefined ? [] : [[entry.uuid, hash(entry)]],
                ),
              ),
            };
          }
          // Failed persistence cannot poison the retry dedupe evidence.
          index = { ...index, uuids: new Map(index.uuids) };
          const accepted: string[] = [];
          for (const entry of entries) {
            if (
              typeof entry.type !== "string" ||
              (entry.uuid !== undefined && typeof entry.uuid !== "string")
            )
              throw new Error("Claude mirror supplied an invalid transcript entry.");
            const digest = hash(entry);
            if (entry.uuid !== undefined && index.uuids.get(entry.uuid) === digest) continue;
            accepted.push(JSON.stringify(entry) + "\n");
            if (entry.uuid !== undefined) index.uuids.set(entry.uuid, digest);
          }
          if (accepted.length === 0) return;
          const handle = await fs.open(
            file,
            constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW,
            0o600,
          );
          try {
            const opened = await handle.stat();
            const bytes = accepted.reduce((total, value) => total + Buffer.byteLength(value), 0);
            if (
              !opened.isFile() ||
              opened.nlink !== 1 ||
              opened.size + bytes > MAX_SESSION_BYTES ||
              index.records + accepted.length > MAX_RECORDS
            )
              throw new Error("Claude mirrored history exceeds its native persistence boundary.");
            try {
              for (const text of accepted) await handle.writeFile(text);
              await handle.sync();
              if (stat === null) await syncDirectory(path.dirname(file));
            } catch (cause) {
              await handle.truncate(opened.size);
              await handle.sync();
              throw cause;
            }
            const saved = await handle.stat();
            index.stamp = `${saved.dev}:${saved.ino}:${saved.mtimeMs}:${saved.size}`;
            index.records += accepted.length;
            indices.delete(file);
            if (indices.size >= 4) indices.delete(indices.keys().next().value!);
            indices.set(file, index);
          } finally {
            await handle.close();
          }
        }),
    };
    stores.set(home, store);
    return store;
  };
}
