import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import {
  MAX_INSTRUCTION_FILE_BYTES,
  type InstructionFileResult,
} from "../../shared/instruction-files";
import { providerKeyHome } from "../agent-runtime/provider-key-providers";
import {
  assertCodexAccountHomeIdentity,
  prepareCodexAccountHome,
} from "../platform/node/CodexAccountHome";
import type { InstructionFilesScope } from "../platform/node/InstructionFileDiscovery";
import { makeInstructionFiles } from "./InstructionFiles";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, rename: vi.fn(actual.rename) };
});

const context = { hostId: "desktop", projectId: "project" };
const projectless = { ...context, projectId: null };
const io = <A>(operation: () => Promise<A>) => Effect.promise(operation);

function value<A>(result: InstructionFileResult<A>): A {
  if (result.status !== "ok") throw new Error(result.message);
  return result.value;
}

const fixture = Effect.fnUntraced(function* () {
  const home = yield* Effect.acquireRelease(
    io(async () =>
      fs.mkdtemp(await fs.realpath(os.tmpdir()).then((root) => path.join(root, "instructions-"))),
    ),
    (root) => io(() => fs.rm(root, { recursive: true, force: true })),
  );
  const project = path.join(home, "project");
  const codex = path.join(home, ".codex");
  const claude = path.join(home, ".claude");
  const key = providerKeyHome(path.join(home, ".nodex"), { agent: "codex", id: "key-connection" });
  yield* io(() => fs.mkdir(project));
  const scope = {
    binding: "binding",
    home,
    providers: [
      { agent: "codex", instanceId: "codex", home: codex },
      { agent: "codex", instanceId: "key", home: key },
      { agent: "claudeAgent", instanceId: "claude-1", home: claude },
      { agent: "claudeAgent", instanceId: "claude-2", home: claude },
      { agent: "antigravity", instanceId: "agy", home: path.join(home, ".gemini") },
      {
        agent: "opencode",
        instanceId: "oc",
        home: path.join(home, ".opencode"),
        fallback: true,
        fallbackHome: claude,
      },
    ],
    projectRoots: [project],
  } satisfies InstructionFilesScope;
  const files = yield* makeInstructionFiles({
    resolve: (input) =>
      Effect.succeed({
        ...scope,
        projectRoots: input.projectId === context.projectId ? scope.projectRoots : [],
      }),
  });
  return { files, home, project, codex, claude, key };
});

const put = (file: string, contents: string) =>
  io(async () => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, contents);
  });

describe("Instruction Files", () => {
  it.effect(
    "groups readers and keeps scopes, Codex overrides, and key connection homes distinct",
    () =>
      Effect.gen(function* () {
        const { files, codex, claude, project, key } = yield* fixture();
        const codexDefault = path.join(codex, "AGENTS.md");
        const codexOverride = path.join(codex, "AGENTS.override.md");
        const projectDefault = path.join(project, "AGENTS.md");
        const projectOverride = path.join(project, "AGENTS.override.md");
        const userClaude = path.join(claude, "CLAUDE.md");
        yield* put(codexDefault, "base");
        yield* put(codexOverride, "override");
        yield* put(userClaude, "shared fallback");
        yield* put(projectDefault, "project base");
        yield* put(projectOverride, "project override");
        yield* put(path.join(project, ".agents", "rules", "typescript.md"), "project rule");

        const { files: entries } = value(yield* files.list(context));
        const at = (file: string) => entries.find((entry) => entry.path === file);
        expect(at(codexDefault)).toMatchObject({
          exists: true,
          readers: [{ agent: "codex", instanceId: "codex", readsInstead: at(codexOverride)?.id }],
        });
        expect(at(codexOverride)?.readers).toEqual([
          { agent: "codex", instanceId: "codex", readsInstead: null },
        ]);
        expect(at(path.join(key, "AGENTS.md"))).toMatchObject({
          exists: false,
          characters: null,
          writable: true,
          readers: [{ agent: "codex", instanceId: "key", readsInstead: null }],
        });
        expect(at(path.join(key, "AGENTS.override.md"))).toBeUndefined();
        expect(at(userClaude)?.readers.map(({ instanceId }) => instanceId)).toEqual([
          "claude-1",
          "claude-2",
          "oc",
        ]);
        expect(at(projectDefault)).toMatchObject({
          scope: "project",
          root: project,
          readers: [
            { agent: "codex", instanceId: "codex", readsInstead: at(projectOverride)?.id },
            { agent: "codex", instanceId: "key", readsInstead: at(projectOverride)?.id },
            { agent: "antigravity", instanceId: "agy", readsInstead: null },
            { agent: "opencode", instanceId: "oc", readsInstead: null },
          ],
        });
        expect(at(projectOverride)?.readers.map(({ instanceId }) => instanceId)).toEqual([
          "codex",
          "key",
        ]);
        expect(at(path.join(project, ".agents", "rules", "typescript.md"))?.readers).toEqual([
          { agent: "antigravity", instanceId: "agy", readsInstead: null },
        ]);
        const user = value(yield* files.list(projectless)).files;
        expect(entries.slice(0, user.length)).toEqual(user);
        const scoped = entries.find((entry) => entry.path === projectDefault)!;
        expect(yield* files.readDocument({ ...projectless, fileId: scoped.id })).toMatchObject({
          status: "failed",
          code: "unavailable",
        });
        yield* put(projectOverride, " \n");
        const refreshed = value(yield* files.list(context)).files;
        expect(refreshed.find(({ path }) => path === projectDefault)?.readers).toEqual(
          at(projectDefault)?.readers.map((reader) => ({ ...reader, readsInstead: null })),
        );
        expect(refreshed.find(({ path }) => path === projectOverride)?.readers).toEqual([]);
      }),
  );

  it.effect("returns the disk revision when another writer replaces a just-published save", () =>
    Effect.gen(function* () {
      const { files, key } = yield* fixture();
      const file = path.join(key, "AGENTS.md");
      const external = path.join(key, "external.md");
      yield* put(file, "original");
      yield* put(external, "external edit");
      const entry = value(yield* files.list(projectless)).files.find(({ path }) => path === file)!;
      const request = { ...projectless, fileId: entry.id };
      const { revision } = value(yield* files.readDocument(request));

      const actual = yield* io(() =>
        vi.importActual<typeof import("node:fs/promises")>("node:fs/promises"),
      );
      vi.mocked(fs.rename).mockImplementationOnce(async (from, to) => {
        await actual.rename(from, to);
        await actual.rename(external, file);
      });
      const saved = yield* files.writeDocument({
        ...request,
        baseRevision: revision,
        markdown: "Nodex edit",
      });
      const latest = value(yield* files.readDocument(request));
      expect(latest.markdown).toBe("external edit");
      expect(saved).toEqual({ status: "conflict", document: latest });
    }),
  );

  it.effect(
    "creates a missing file and its parents, then returns disk content on revision conflicts",
    () =>
      Effect.gen(function* () {
        const { files, key } = yield* fixture();
        const file = path.join(key, "AGENTS.md");
        const entry = value(yield* files.list(projectless)).files.find(
          ({ path }) => path === file,
        )!;
        const request = { ...projectless, fileId: entry.id };
        const missing = value(yield* files.readDocument(request));
        expect(missing).toMatchObject({ markdown: "", revision: null, writable: true });

        const created = yield* files.writeDocument({
          ...request,
          baseRevision: null,
          markdown: "new",
        });
        expect(created).toMatchObject({
          status: "ok",
          value: { markdown: "new", revision: expect.any(String) },
        });
        if (created.status !== "ok") throw new Error("Creation failed");
        expect(yield* io(() => fs.readFile(file, "utf8"))).toBe("new");

        yield* put(file, "external edit");
        const latest = value(yield* files.readDocument(request));
        expect(
          yield* files.writeDocument({
            ...request,
            baseRevision: created.value.revision,
            markdown: "stale edit",
          }),
        ).toEqual({ status: "conflict", document: latest });
        expect(
          yield* files.writeDocument({ ...request, baseRevision: null, markdown: "stale create" }),
        ).toEqual({
          status: "conflict",
          document: latest,
        });
        expect(yield* io(() => fs.readFile(file, "utf8"))).toBe("external edit");

        const saved = yield* files.writeDocument({
          ...request,
          baseRevision: latest.revision,
          markdown: "saved",
        });
        expect(saved).toMatchObject({ status: "ok", value: { markdown: "saved" } });
        expect(yield* io(() => fs.readFile(file, "utf8"))).toBe("saved");
      }),
  );

  it.effect("refuses oversized reads and writes by UTF-8 bytes", () =>
    Effect.gen(function* () {
      const { files, codex } = yield* fixture();
      const file = path.join(codex, "AGENTS.md");
      const entry = value(yield* files.list(projectless)).files.find(({ path }) => path === file)!;
      const request = { ...projectless, fileId: entry.id };
      const oversized = "é".repeat(MAX_INSTRUCTION_FILE_BYTES / 2 + 1);
      expect(
        yield* files.writeDocument({
          ...request,
          baseRevision: null,
          markdown: oversized,
        }),
      ).toMatchObject({ status: "failed", code: "too_large" });
      expect(value(yield* files.readDocument(request)).revision).toBeNull();

      yield* put(file, oversized);
      expect(yield* files.readDocument(request)).toMatchObject({
        status: "failed",
        code: "too_large",
      });
      expect(
        value(yield* files.list(projectless)).files.find(({ id }) => id === entry.id),
      ).toMatchObject({
        exists: true,
        writable: false,
        characters: null,
        readError: expect.any(String),
      });
    }),
  );

  it.effect("preserves a managed Codex overlay link and refuses redirected Project files", () =>
    Effect.gen(function* () {
      if (process.platform === "win32") return;
      const { home, project, codex } = yield* fixture();
      const active = path.join(home, "overlay");
      const shared = path.join(codex, "AGENTS.md");
      const linked = path.join(active, "AGENTS.md");
      const redirected = path.join(project, "AGENTS.md");
      yield* put(shared, "shared");
      yield* io(async () => {
        await fs.mkdir(active);
        await fs.symlink(shared, linked);
        await fs.symlink(shared, redirected);
      });
      const files = yield* makeInstructionFiles({
        resolve: () =>
          Effect.succeed({
            binding: "overlay",
            home,
            providers: [{ agent: "codex", instanceId: "codex", home: active, sharedHome: codex }],
            projectRoots: [project],
          }),
      });
      const entries = value(yield* files.list(context)).files;
      const request = { ...context, fileId: entries.find(({ path }) => path === shared)!.id };
      const before = value(yield* files.readDocument(request));
      expect(
        yield* files.writeDocument({
          ...request,
          baseRevision: before.revision,
          markdown: "updated",
        }),
      ).toMatchObject({ status: "ok" });
      expect(yield* io(() => fs.readlink(linked))).toBe(shared);
      expect(yield* io(() => fs.readFile(linked, "utf8"))).toBe("updated");

      const unsafe = entries.find(({ path }) => path === redirected)!;
      expect(unsafe).toMatchObject({
        exists: true,
        writable: false,
        readError: expect.any(String),
      });
      expect(yield* files.readDocument({ ...context, fileId: unsafe.id })).toMatchObject({
        status: "failed",
        code: "unsafe",
      });
    }),
  );

  it.effect("links the first saved instructions into a prepared Windows account", () =>
    Effect.gen(function* () {
      const { home, codex } = yield* fixture();
      const account = prepareCodexAccountHome({
        platform: "win32",
        sharedHome: codex,
        accountHome: path.join(home, "overlay"),
      });
      const shared = path.join(account.sharedHome, "AGENTS.md");
      const linked = path.join(account.effectiveHome, "AGENTS.md");
      const files = yield* makeInstructionFiles({
        resolve: () =>
          Effect.succeed({
            binding: "overlay",
            home,
            providers: [
              {
                agent: "codex",
                instanceId: "codex",
                home: account.effectiveHome,
                sharedHome: account.sharedHome,
                linkSharedFile: account.linkSharedInstructions!,
              },
            ],
            projectRoots: [],
          }),
      });
      const entry = value(yield* files.list(projectless)).files.find(
        ({ path }) => path === shared,
      )!;
      expect(entry).toMatchObject({ exists: false, writable: true });
      const request = { ...projectless, fileId: entry.id };
      const saved = yield* files.writeDocument({
        ...request,
        baseRevision: null,
        markdown: "shared instructions",
      });
      expect(yield* io(() => fs.readFile(linked, "utf8"))).toBe("shared instructions");
      expect(saved).toEqual({ status: "ok", value: value(yield* files.readDocument(request)) });
      expect(saved).toMatchObject({ value: { writable: false } });
      expect(() => assertCodexAccountHomeIdentity(account, "win32")).not.toThrow();
      yield* io(() => fs.unlink(linked));
      expect(() => assertCodexAccountHomeIdentity(account, "win32")).toThrow(
        "lost its shared AGENTS.md",
      );
    }),
  );

  it.live("watches a missing parent and reconciles after the file appears", () =>
    Effect.gen(function* () {
      const { files, key } = yield* fixture();
      const file = path.join(key, "AGENTS.md");
      const events = yield* files.watch(projectless).pipe(
        Stream.tap((event) => (event === "ready" ? put(file, "external creation") : Effect.void)),
        Stream.take(2),
        Stream.runCollect,
      );
      expect(events).toEqual(["ready", "changed"]);
      expect(
        value(yield* files.list(projectless)).files.find(({ path }) => path === file)?.exists,
      ).toBe(true);
    }),
  );
});
