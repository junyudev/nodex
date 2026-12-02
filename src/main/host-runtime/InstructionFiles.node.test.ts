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
import { antigravityAgent } from "../../shared/agents/antigravity";
import { claudeAgent } from "../../shared/agents/claude";
import { CODEX_BINDING, codexAgent } from "../../shared/agents/codex";
import { openCodeAgent } from "../../shared/agents/opencode";
import { openCodeInstanceHome } from "../agent-backend/opencode/OpenCodeInstructionFiles";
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
const codexReader = { agent: codexAgent.driver, instanceId: CODEX_BINDING.instanceId };
const compatibility = { instructions: false, skills: false };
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
  const key = providerKeyHome(path.join(home, ".nodex"), {
    agent: codexAgent.driver,
    id: "key-connection",
  });
  const openCode = openCodeInstanceHome({
    profileDirectory: path.join(home, "open-code-profile"),
    environment: {},
    platform: process.platform,
  });
  const noClaudePrompt = openCodeInstanceHome({
    profileDirectory: path.join(home, "no-claude-prompt"),
    environment: { OPENCODE_DISABLE_CLAUDE_CODE_PROMPT: "true" },
    platform: process.platform,
  });
  const local = { userHome: home, compatibility };
  yield* io(() => fs.mkdir(project));
  const scope = {
    binding: "binding",
    home,
    instances: [
      { ...local, ...codexReader, home: codex },
      { ...local, agent: codexAgent.driver, instanceId: "key", home: key, connection: true },
      { ...local, agent: claudeAgent.driver, instanceId: "claude-1", home: claude },
      { ...local, agent: claudeAgent.driver, instanceId: "claude-2", home: claude },
      {
        ...local,
        agent: antigravityAgent.driver,
        instanceId: "agy",
        home: path.join(home, ".gemini"),
      },
      { agent: openCodeAgent.driver, instanceId: "oc", ...openCode },
      { agent: openCodeAgent.driver, instanceId: "oc-no-prompt", ...noClaudePrompt },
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
  return { files, home, project, codex, claude, key, openCode, noClaudePrompt };
});

const put = (file: string, contents: string) =>
  io(async () => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, contents);
  });

const link = (file: string, destination: string, type?: "file" | "dir") =>
  io(async () => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.symlink(destination, file, type);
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
          readers: [
            {
              ...codexReader,
              readsInstead: at(codexOverride)?.id,
              via: null,
            },
          ],
        });
        expect(at(codexOverride)?.readers).toEqual([
          { ...codexReader, readsInstead: null, via: null },
        ]);
        expect(at(path.join(key, "AGENTS.md"))).toMatchObject({
          exists: false,
          characters: null,
          writable: true,
          readers: [{ agent: codexAgent.driver, instanceId: "key", readsInstead: null, via: null }],
        });
        expect(at(path.join(key, "AGENTS.override.md"))).toBeUndefined();
        expect(at(userClaude)?.readers.map(({ instanceId }) => instanceId)).toEqual([
          "claude-1",
          "claude-2",
        ]);
        expect(at(projectDefault)).toMatchObject({
          scope: "project",
          root: project,
          readers: [
            {
              ...codexReader,
              readsInstead: at(projectOverride)?.id,
              via: null,
            },
            {
              agent: codexAgent.driver,
              instanceId: "key",
              readsInstead: at(projectOverride)?.id,
              via: null,
            },
            { agent: claudeAgent.driver, instanceId: "claude-1", readsInstead: null, via: null },
            { agent: claudeAgent.driver, instanceId: "claude-2", readsInstead: null, via: null },
            { agent: antigravityAgent.driver, instanceId: "agy", readsInstead: null, via: null },
            { agent: openCodeAgent.driver, instanceId: "oc", readsInstead: null, via: null },
            {
              agent: openCodeAgent.driver,
              instanceId: "oc-no-prompt",
              readsInstead: null,
              via: null,
            },
          ],
        });
        expect(at(projectOverride)?.readers.map(({ instanceId }) => instanceId)).toEqual([
          "codex",
          "key",
        ]);
        expect(at(path.join(project, ".agents", "rules", "typescript.md"))?.readers).toEqual([
          { agent: antigravityAgent.driver, instanceId: "agy", readsInstead: null, via: null },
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

  it.effect("uses all Claude Project fallbacks only while its primary files are missing", () =>
    Effect.gen(function* () {
      const { files, project } = yield* fixture();
      const agents = path.join(project, "AGENTS.md");
      const nestedAgents = path.join(project, ".claude", "AGENTS.md");
      const primary = path.join(project, "CLAUDE.md");
      const local = path.join(project, "CLAUDE.local.md");
      yield* put(agents, "Shared instructions");
      yield* put(nestedAgents, "More shared instructions");

      const read = () => files.list(context).pipe(Effect.map((result) => value(result).files));
      const entries = yield* read();
      const claudeReaders = (file: string, rows: typeof entries) =>
        rows
          .find((entry) => entry.path === file)
          ?.readers.filter(({ agent }) => agent === claudeAgent.driver);
      const fallback = entries.find(({ path }) => path === agents)!;
      const readers = ["claude-1", "claude-2"].map((instanceId) => ({
        agent: claudeAgent.driver,
        instanceId,
        readsInstead: null,
        via: null,
      }));
      expect(claudeReaders(agents, entries)).toEqual(readers);
      expect(claudeReaders(nestedAgents, entries)).toEqual(readers);
      expect(claudeReaders(primary, entries)).toEqual(
        readers.map((reader) => ({ ...reader, readsInstead: fallback.id })),
      );
      expect(claudeReaders(local, entries)).toEqual(claudeReaders(primary, entries));

      yield* put(primary, "");
      const refreshed = yield* read();
      expect(claudeReaders(primary, refreshed)).toEqual(readers);
      expect(claudeReaders(local, refreshed)).toEqual(readers);
      expect(claudeReaders(agents, refreshed)).toEqual([]);
      expect(claudeReaders(nestedAgents, refreshed)).toBeUndefined();
    }),
  );

  it.effect("uses OpenCode's isolated Claude fallback when prompt compatibility is enabled", () =>
    Effect.gen(function* () {
      const { files, openCode, noClaudePrompt, claude } = yield* fixture();
      const primary = path.join(openCode.home, "AGENTS.md");
      const isolated = path.join(openCode.userHome, ".claude", "CLAUDE.md");
      const disabledPrimary = path.join(noClaudePrompt.home, "AGENTS.md");
      const disabledFallback = path.join(noClaudePrompt.userHome, ".claude", "CLAUDE.md");
      const realUserFile = path.join(claude, "CLAUDE.md");
      yield* put(isolated, "OpenCode fallback");
      yield* put(disabledFallback, "Disabled fallback");
      yield* put(realUserFile, "Claude user instructions");

      const read = () => files.list(projectless).pipe(Effect.map((result) => value(result).files));
      const entries = yield* read();
      const fallback = entries.find(({ path }) => path === isolated)!;
      expect(fallback.readers).toMatchObject([
        { agent: openCodeAgent.driver, instanceId: "oc", readsInstead: null },
      ]);
      expect(entries.find(({ path }) => path === primary)).toMatchObject({
        exists: false,
        readers: [{ agent: openCodeAgent.driver, instanceId: "oc", readsInstead: fallback.id }],
      });
      expect(entries.find(({ path }) => path === disabledPrimary)?.readers).toMatchObject([
        { agent: openCodeAgent.driver, instanceId: "oc-no-prompt", readsInstead: null },
      ]);
      expect(entries.some(({ path }) => path === disabledFallback)).toBe(false);
      expect(
        entries.find(({ path }) => path === realUserFile)?.readers.map(({ agent }) => agent),
      ).toEqual([claudeAgent.driver, claudeAgent.driver]);

      yield* put(primary, "OpenCode instructions");
      const refreshed = yield* read();
      expect(refreshed.some(({ path }) => path === isolated)).toBe(false);
      expect(refreshed.find(({ path }) => path === primary)?.readers[0].readsInstead).toBeNull();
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

  it.effect("reads and saves a linked home file at its real path", () =>
    Effect.gen(function* () {
      if (process.platform === "win32") return;
      const { files, home, codex } = yield* fixture();
      const target = path.join(home, ".agents", "AGENTS.md");
      const alias = path.join(codex, "AGENTS.md");
      const destination = path.relative(codex, target);
      yield* put(target, "Shared instructions");
      yield* link(alias, destination);

      const { files: entries } = value(yield* files.list(projectless));
      expect(entries.some(({ path }) => path === alias)).toBe(false);
      const entry = entries.find(({ path }) => path === target)!;
      expect(entry).toMatchObject({
        displayPath: "~/.agents/AGENTS.md",
        exists: true,
        writable: true,
        readError: null,
        readers: [{ ...codexReader, readsInstead: null, via: "~/.codex/AGENTS.md" }],
      });
      const request = { ...projectless, fileId: entry.id };
      const document = value(yield* files.readDocument(request));
      expect(document.markdown).toBe("Shared instructions");
      expect(
        yield* files.writeDocument({
          ...request,
          baseRevision: document.revision,
          markdown: "Edit",
        }),
      ).toMatchObject({ status: "ok" });
      expect(yield* io(() => fs.readFile(target, "utf8"))).toBe("Edit");
      expect(yield* io(() => fs.readlink(alias))).toBe(destination);
    }),
  );

  it.effect("merges different Agents that reach the same file through links", () =>
    Effect.gen(function* () {
      if (process.platform === "win32") return;
      const { files, home, codex, openCode } = yield* fixture();
      const target = path.join(home, ".agents", "shared.md");
      const firstAlias = path.join(codex, "AGENTS.md");
      const secondAlias = path.join(openCode.home, "AGENTS.md");
      yield* put(target, "Shared");
      yield* link(firstAlias, target);
      yield* link(secondAlias, target);

      const { files: entries } = value(yield* files.list(projectless));
      const sharedEntries = entries.filter(({ path }) =>
        [target, firstAlias, secondAlias].includes(path),
      );
      expect(sharedEntries).toMatchObject([
        {
          path: target,
          readers: [
            { ...codexReader, via: "~/.codex/AGENTS.md" },
            {
              agent: openCodeAgent.driver,
              instanceId: "oc",
              via: "~/open-code-profile/config/opencode/AGENTS.md",
            },
          ],
        },
      ]);
    }),
  );

  it.effect("creates the missing file at the end of a dangling link chain", () =>
    Effect.gen(function* () {
      if (process.platform === "win32") return;
      const { files, home, codex } = yield* fixture();
      const alias = path.join(codex, "AGENTS.md");
      const intermediate = path.join(home, ".agents", "alias.md");
      const linkedDirectory = path.join(home, ".agents", "linked");
      const directory = path.join(home, "shared", "new");
      const target = path.join(directory, "docs", "AGENTS.md");
      yield* link(alias, path.relative(codex, intermediate));
      yield* link(intermediate, "linked/docs/AGENTS.md");
      yield* link(linkedDirectory, directory, "dir");

      const { files: entries } = value(yield* files.list(projectless));
      const entry = entries.find(({ path }) => path === target)!;
      expect(entry).toMatchObject({
        exists: false,
        writable: true,
        readError: null,
        readers: [{ via: "~/.codex/AGENTS.md" }],
      });
      expect(
        yield* files.writeDocument({
          ...projectless,
          fileId: entry.id,
          baseRevision: null,
          markdown: "Created through links",
        }),
      ).toMatchObject({ status: "ok" });
      expect(yield* io(() => fs.readFile(target, "utf8"))).toBe("Created through links");
      expect(yield* io(() => fs.readlink(intermediate))).toBe("linked/docs/AGENTS.md");
    }),
  );

  it.effect("reports link loops and links to directories as unreadable", () =>
    Effect.gen(function* () {
      if (process.platform === "win32") return;
      const { files, home, codex, key } = yield* fixture();
      const loop = path.join(codex, "AGENTS.md");
      const directory = path.join(home, "folder");
      yield* link(loop, "other");
      yield* link(path.join(codex, "other"), "AGENTS.md");
      yield* io(() => fs.mkdir(directory));
      yield* link(path.join(key, "AGENTS.md"), directory, "dir");

      const { files: entries } = value(yield* files.list(projectless));
      const loopEntry = entries.find(({ path }) => path === loop)!;
      const directoryEntry = entries.find(({ path }) => path === directory)!;
      expect(loopEntry).toMatchObject({
        exists: true,
        writable: false,
        readError: expect.stringContaining("loop"),
      });
      expect(directoryEntry).toMatchObject({
        exists: true,
        writable: false,
        readError: expect.stringContaining("regular file"),
      });
      for (const { id, readError } of [loopEntry, directoryEntry]) {
        const request = { ...projectless, fileId: id };
        expect(yield* files.readDocument(request)).toMatchObject({
          status: "failed",
          code: "unsafe",
          message: readError,
        });
        expect(
          yield* files.writeDocument({ ...request, baseRevision: null, markdown: "No" }),
        ).toMatchObject({ status: "failed", code: "unsafe" });
      }
    }),
  );

  it.effect(
    "follows linked homes, rule directories and Markdown rules without recursing into loops",
    () =>
      Effect.gen(function* () {
        if (process.platform === "win32") return;
        const { files, home, claude } = yield* fixture();
        const profile = path.join(home, "profile");
        const rules = path.join(home, "rules");
        const nested = path.join(home, "nested-rules");
        const target = path.join(home, "shared", "conventions.md");
        const instructions = path.join(profile, "CLAUDE.md");
        yield* put(instructions, "Home file");
        yield* put(target, "Shared rule");
        yield* link(claude, profile, "dir");
        yield* link(path.join(profile, "rules"), rules, "dir");
        yield* link(path.join(rules, "nested"), nested, "dir");
        yield* link(path.join(nested, "loop"), rules, "dir");
        yield* link(path.join(nested, "rule.md"), target);

        const { files: entries } = value(yield* files.list(projectless));
        expect(entries.find(({ path }) => path === instructions)?.readers).toMatchObject([
          { instanceId: "claude-1", via: "~/.claude/CLAUDE.md" },
          { instanceId: "claude-2", via: "~/.claude/CLAUDE.md" },
        ]);
        const rule = entries.find(({ path }) => path === target)!;
        expect(rule.readers).toMatchObject([
          { instanceId: "claude-1", via: "~/.claude/rules/nested/rule.md" },
          { instanceId: "claude-2", via: "~/.claude/rules/nested/rule.md" },
        ]);
        expect(value(yield* files.readDocument({ ...projectless, fileId: rule.id })).markdown).toBe(
          "Shared rule",
        );
      }),
  );

  it.effect("follows a linked Codex shared file and groups it with a linked Project file", () =>
    Effect.gen(function* () {
      if (process.platform === "win32") return;
      const { home, project, codex } = yield* fixture();
      const active = path.join(home, "overlay");
      const shared = path.join(codex, "AGENTS.md");
      const target = path.join(home, ".agents", "AGENTS.md");
      const linked = path.join(active, "AGENTS.md");
      const redirected = path.join(project, "AGENTS.md");
      yield* put(target, "shared");
      yield* link(shared, target);
      yield* link(linked, shared);
      yield* link(redirected, shared);
      const files = yield* makeInstructionFiles({
        resolve: () =>
          Effect.succeed({
            binding: "overlay",
            home,
            instances: [
              { ...codexReader, home: active, userHome: home, compatibility, sharedHome: codex },
            ],
            projectRoots: [project],
          }),
      });
      const entries = value(yield* files.list(context)).files;
      const request = { ...context, fileId: entries.find(({ path }) => path === target)!.id };
      expect(
        entries.filter(({ path }) => [target, shared, linked, redirected].includes(path)),
      ).toMatchObject([
        {
          path: target,
          readers: [
            { agent: codexAgent.driver, via: "~/overlay/AGENTS.md" },
            { agent: codexAgent.driver, via: "~/project/AGENTS.md" },
          ],
        },
      ]);
      const before = value(yield* files.readDocument(request));
      expect(
        yield* files.writeDocument({
          ...request,
          baseRevision: before.revision,
          markdown: "updated",
        }),
      ).toMatchObject({ status: "ok" });
      expect(yield* io(() => fs.readlink(linked))).toBe(shared);
      expect(yield* io(() => fs.readlink(shared))).toBe(target);
      expect(yield* io(() => fs.readFile(linked, "utf8"))).toBe("updated");
      yield* io(() => fs.unlink(linked));
      expect(value(yield* files.readDocument(request)).markdown).toBe("updated");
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
            instances: [
              {
                ...codexReader,
                home: account.effectiveHome,
                userHome: home,
                compatibility,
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

  it.live(
    "reconciles after an intermediate link is retargeted and after its new file is edited",
    () =>
      Effect.gen(function* () {
        if (process.platform === "win32") return;
        const { files, home, codex } = yield* fixture();
        const alias = path.join(codex, "AGENTS.md");
        const intermediate = path.join(home, "links", "instructions.md");
        const replacement = path.join(home, "links", "replacement.md");
        const first = path.join(home, "first", "AGENTS.md");
        const second = path.join(home, "second", "AGENTS.md");
        yield* put(first, "first");
        yield* put(second, "second");
        yield* link(alias, intermediate);
        yield* link(intermediate, first);
        yield* link(replacement, second);

        yield* files.watch(projectless).pipe(
          Stream.take(3),
          Stream.zipWithIndex,
          Stream.runForEach(([event, index]) =>
            Effect.gen(function* () {
              if (event === "ready") {
                yield* io(() => fs.rename(replacement, intermediate));
                return;
              }
              const { files: entries } = value(yield* files.list(projectless));
              expect(entries.some(({ path }) => path === first)).toBe(false);
              expect(entries.find(({ path }) => path === second)?.characters).toBe(
                index === 1 ? "second".length : "external edit".length,
              );
              if (index === 1) yield* put(second, "external edit");
            }),
          ),
        );
      }),
  );
});
