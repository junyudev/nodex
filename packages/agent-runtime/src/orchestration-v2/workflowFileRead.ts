// @effect-diagnostics nodeBuiltinImport:off
/**
 * Contained reads of files the Claude harness persisted for a workflow run.
 *
 * Containment rules (lifted from the reviewed #3650 inspection service):
 * - the resolved realpath must live under the configured Claude projects
 *   directory (where the harness persists workflow scripts and transcripts) —
 *   realpath re-containment defeats symlink escapes, including a symlinked
 *   leaf file;
 * - only the caller's expected extension is served;
 * - reads are size-capped rather than failed, with a truncation marker.
 *
 * The client-supplied path is a hint from the workflow's runHandles; it is
 * never trusted beyond these checks.
 */
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { OrchestrationWorkflowFileError } from "@nodex/runtime-contracts";
import * as Effect from "effect/Effect";
import * as HostProcess from "@nodex/runtime-shared/HostProcess";

export interface WorkflowFileCursor {
  readonly offset: number;
  readonly identity: {
    readonly dev: number;
    readonly ino: number;
    readonly birthtimeMs: number;
  } | null;
  readonly skippingLine: boolean;
}

function readWorkflowLines(
  buffer: Buffer,
  startOffset: number,
  byteCap: number,
  skippingLine: boolean,
) {
  const first = skippingLine ? buffer.indexOf(0x0a) + 1 : 0;
  // Keep the cursor at a partial line until its newline arrives. An over-cap
  // line is discarded through its *next* newline, even across multiple reads.
  if (skippingLine && first === 0) {
    return { contents: "", startOffset, endOffset: startOffset + buffer.length, skippingLine };
  }
  const last = buffer.lastIndexOf(0x0a) + 1;
  const oversized = last === 0 && buffer.length === byteCap;
  return {
    contents: buffer.subarray(first, last).toString("utf8"),
    startOffset: startOffset + first,
    endOffset: startOffset + (oversized ? buffer.length : last),
    skippingLine: oversized,
  };
}

function workflowFilesRoot(home: string, configDir?: string): string {
  return NodePath.join(configDir?.trim() || NodePath.join(home, ".claude"), "projects");
}

function under(path: string, directory: string): boolean {
  const relative = NodePath.relative(directory, path);
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${NodePath.sep}`) &&
    !NodePath.isAbsolute(relative)
  );
}

const resolveWorkflowPath = Effect.fnUntraced(function* (input: {
  readonly path: string;
  readonly configDir?: string;
  readonly sessionDir?: string;
}) {
  const home = yield* HostProcess.HomeDirectory;
  const projects = workflowFilesRoot(home, input.configDir);
  const root = yield* Effect.tryPromise({
    try: () => NodeFSP.realpath(projects),
    catch: (cause) =>
      new OrchestrationWorkflowFileError({ reason: "root-unavailable", path: input.path, cause }),
  });
  const sessionDir = input.sessionDir;
  if (
    sessionDir !== undefined &&
    (!under(sessionDir, projects) || !under(input.path, sessionDir))
  ) {
    return yield* new OrchestrationWorkflowFileError({ reason: "outside-root", path: input.path });
  }

  const resolved = yield* Effect.tryPromise({
    try: () => NodeFSP.realpath(input.path),
    catch: (cause) =>
      new OrchestrationWorkflowFileError({ reason: "not-found", path: input.path, cause }),
  });
  // Imports use the account-relative path proven by the root transcript. Reject
  // substitutions even when a symlink points to another session in this account.
  if (
    !under(resolved, root) ||
    (sessionDir !== undefined &&
      resolved !== NodePath.join(root, NodePath.relative(projects, input.path)))
  ) {
    return yield* new OrchestrationWorkflowFileError({ reason: "outside-root", path: resolved });
  }
  return resolved;
});

export const listContainedWorkflowFiles = Effect.fnUntraced(function* (input: {
  readonly path: string;
  readonly configDir: string;
  readonly sessionDir: string;
  readonly fileName: RegExp;
}) {
  const resolved = yield* resolveWorkflowPath(input);
  return yield* Effect.tryPromise({
    try: async () => {
      const dir = await NodeFSP.opendir(resolved);
      try {
        if ((await NodeFSP.realpath(resolved)) !== resolved) {
          throw new Error("Workflow directory changed while opening it.");
        }
        const names: string[] = [];
        for (let inspected = 0; inspected < 10_000; inspected++) {
          const entry = await dir.read();
          if (entry === null) break;
          if (entry.isFile() && input.fileName.test(entry.name)) names.push(entry.name);
        }
        return names.sort();
      } finally {
        await dir.close();
      }
    },
    catch: (cause) =>
      new OrchestrationWorkflowFileError({ reason: "read-failed", path: resolved, cause }),
  });
});

export const readContainedWorkflowFile = Effect.fn("orchestration.readContainedWorkflowFile")(
  function* (input: {
    readonly path: string;
    readonly extension: string;
    readonly byteCap: number;
    readonly tail?: boolean;
    readonly configDir?: string;
    readonly sessionDir?: string;
    /** Restrict reads further to the exact transcript file owned by this run. */
    readonly directory?: string;
    readonly cursor?: WorkflowFileCursor;
  }) {
    if (!NodePath.isAbsolute(input.path) || NodePath.extname(input.path) !== input.extension) {
      return yield* new OrchestrationWorkflowFileError({
        reason: "invalid-path",
        path: input.path,
      });
    }

    const resolved = yield* resolveWorkflowPath(input);
    if (input.directory !== undefined) {
      const directory = input.directory;
      const parent = yield* Effect.tryPromise({
        try: () => NodeFSP.realpath(NodePath.dirname(directory)),
        catch: (cause) =>
          new OrchestrationWorkflowFileError({ reason: "not-found", path: directory, cause }),
      });
      const expected = NodePath.join(
        parent,
        NodePath.basename(directory),
        NodePath.basename(input.path),
      );
      if (resolved !== expected) {
        return yield* new OrchestrationWorkflowFileError({
          reason: "outside-root",
          path: resolved,
        });
      }
    }
    if (NodePath.extname(resolved) !== input.extension) {
      return yield* new OrchestrationWorkflowFileError({
        reason: "wrong-extension",
        path: resolved,
      });
    }

    // Verify the open file still has the contained path before reading it.
    const read = yield* Effect.tryPromise({
      try: async () => {
        const handle = await NodeFSP.open(
          resolved,
          NodeFS.constants.O_RDONLY |
            (NodeFS.constants.O_NONBLOCK ?? 0) |
            (NodeFS.constants.O_NOFOLLOW ?? 0),
        );
        try {
          const stat = await handle.stat();
          if (!stat.isFile() || (input.sessionDir !== undefined && stat.nlink !== 1)) {
            return { failure: "not-regular-file" as const };
          }
          const pathStat = await NodeFSP.lstat(resolved);
          if (
            stat.ino !== pathStat.ino ||
            stat.dev !== pathStat.dev ||
            ((input.directory !== undefined || input.sessionDir !== undefined) &&
              (await NodeFSP.realpath(resolved)) !== resolved)
          ) {
            return { failure: "changed-during-read" as const };
          }
          const identity = { dev: stat.dev, ino: stat.ino, birthtimeMs: stat.birthtimeMs };
          const cursor = input.cursor;
          const sameFile =
            cursor?.identity != null &&
            cursor.identity.dev === identity.dev &&
            cursor.identity.ino === identity.ino &&
            cursor.identity.birthtimeMs === identity.birthtimeMs &&
            cursor.offset <= stat.size;
          const offset = input.tail
            ? Math.max(0, stat.size - input.byteCap - 1)
            : sameFile
              ? cursor.offset
              : 0;
          const buffer = Buffer.alloc(
            Math.min(stat.size - offset, input.byteCap + (input.tail ? 1 : 0)),
          );
          const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
          const bytes = buffer.subarray(0, bytesRead);
          if (cursor !== undefined) {
            const lines = readWorkflowLines(
              bytes,
              offset,
              input.byteCap,
              sameFile && cursor.skippingLine,
            );
            return {
              contents: lines.contents,
              startOffset: lines.startOffset,
              truncated: stat.size > offset + bytesRead,
              cursor: { offset: lines.endOffset, identity, skippingLine: lines.skippingLine },
            };
          }
          return {
            contents: bytes.toString("utf8"),
            startOffset: offset,
            truncated: offset > 0 || stat.size > bytesRead,
            cursor: { offset: offset + bytesRead, identity, skippingLine: false },
          };
        } finally {
          await handle.close();
        }
      },
      catch: (cause) =>
        new OrchestrationWorkflowFileError({ reason: "read-failed", path: resolved, cause }),
    });
    if ("failure" in read) {
      return yield* new OrchestrationWorkflowFileError({ reason: read.failure, path: resolved });
    }

    return { path: resolved, ...read };
  },
);
