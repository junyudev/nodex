import type { SkillsListResponse } from "@nodex/codex-app-server-protocol/v2/SkillsListResponse";
import { afterEach, beforeEach, describe, expect } from "vite-plus/test";
import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { EventEmitter } from "node:events";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { antigravityAgent } from "../../shared/agents/antigravity";
import { claudeAgent } from "../../shared/agents/claude";
import { CODEX_BINDING, codexAgent } from "../../shared/agents/codex";
import { openCodeAgent } from "../../shared/agents/opencode";
import type { AgentInstanceHome } from "../agent-instance-home";
import { openCodeInstanceHome } from "../agent-backend/opencode/OpenCodeInstructionFiles";
import type { SkillResult } from "../../shared/skill-inventory";
import {
  NodeFileWatchHost,
  type FileWatchHost,
  type NativeFileWatchFactory,
} from "../file-watch-host";
import { makeSkillInventory, type ClaudeSkillSettings } from "./SkillInventory";
import { SkillFileError } from "../platform/node/SkillFilesNode";

const personal = { hostId: "local", projectId: null };
const project = { hostId: "local", projectId: "project" };
const codex = { agent: codexAgent.driver, instanceId: CODEX_BINDING.instanceId };
const claude = { agent: claudeAgent.driver, instanceId: "claude-one" };
const compatibility = { instructions: false, skills: false };
const manifest =
  "\uFEFF---\r\nname: 'original' # preserve\r\ndescription: A skill\r\nunknown: [a, b]\r\n---\r\n\r\n# Exact body\r\n";

const value = <T>(result: SkillResult<T>): T => {
  if (result.status !== "ok") throw new Error(`${result.code}: ${result.message}`);
  return result.value;
};

describe("SkillInventory", () => {
  let temp: string;
  let home: string;
  let cwd: string;
  let config: string;
  let claudeHome: string;
  let codexHome: string;
  let activeCodexHome: string;
  let userSkills: string;
  let refreshed: number;
  let trash: string[];
  let extraInstances: AgentInstanceHome[];

  beforeEach(async () => {
    temp = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), "nodex-skill-inventory-")));
    home = path.join(temp, "home");
    cwd = path.join(temp, "project");
    config = path.join(home, ".agents");
    claudeHome = config;
    codexHome = path.join(home, ".codex");
    activeCodexHome = codexHome;
    userSkills = path.join(config, "skills");
    await Promise.all([fs.mkdir(home), fs.mkdir(cwd)]);
    refreshed = 0;
    trash = [];
    extraInstances = [];
  });
  afterEach(async () => fs.rm(temp, { recursive: true, force: true }));

  const fixture = (
    native: SkillsListResponse = { data: [] },
    watchHost?: FileWatchHost,
    onCodexList?: (forceRefresh: boolean) => void,
  ) =>
    makeSkillInventory({
      hostId: "local",
      resolve: (context) =>
        Effect.succeed({
          binding: context.projectId ?? "personal",
          projectRoots: context.projectId ? [cwd] : [],
          instances: [
            {
              ...codex,
              home: activeCodexHome,
              sharedHome: codexHome,
              userHome: home,
              compatibility,
            },
            { ...claude, home: claudeHome, userHome: home, compatibility },
            ...extraInstances,
          ],
          claudeConfigurations: new Map([
            [
              claude.instanceId,
              () =>
                Effect.tryPromise(async (): Promise<ClaudeSkillSettings> => {
                  const user = path.join(claudeHome, "settings.json");
                  const local = path.join(cwd, ".claude", "settings.local.json");
                  const read = (file: string) =>
                    fs.readFile(file, "utf8").then(
                      (text) =>
                        JSON.parse(text).skillOverrides as Record<string, string> | undefined,
                      () => undefined,
                    );
                  const userOverrides = await read(user);
                  const localOverrides = await read(local);
                  return {
                    skillOverrides: { ...userOverrides, ...localOverrides },
                    skillOverrideSources: [
                      ...(userOverrides
                        ? [
                            {
                              source: "user" as const,
                              path: user,
                              skillOverrides: userOverrides,
                              hasPolicyHelper: false,
                            },
                          ]
                        : []),
                      ...(localOverrides
                        ? [
                            {
                              source: "local" as const,
                              path: local,
                              skillOverrides: localOverrides,
                              hasPolicyHelper: false,
                            },
                          ]
                        : []),
                    ],
                  };
                }),
            ],
          ]),
        }),
      codexList: ({ forceRefresh }) =>
        Effect.sync(() => {
          onCodexList?.(forceRefresh ?? false);
          return native;
        }),
      codexSetEnabled: () => Effect.void,
      trashDirectory: (directory) =>
        Effect.tryPromise({
          try: async () => {
            trash.push(directory);
            await fs.rename(directory, path.join(temp, `trashed-${trash.length}`));
          },
          catch: () => new SkillFileError("io", "Fake trash failed."),
        }),
      changes: Stream.empty,
      watchHost,
      refreshComposers: Effect.sync(() => {
        refreshed += 1;
      }),
    });

  async function seed(root: string, slug = "original", text = manifest) {
    const directory = path.join(root, slug);
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(path.join(directory, "SKILL.md"), text, { mode: 0o640 });
    return directory;
  }

  function watchFixture() {
    const listeners = new Map<string, Parameters<NativeFileWatchFactory>[2]>();
    const watchHost = new NodeFileWatchHost((directory, { recursive }, listener) => {
      const key = JSON.stringify([directory, recursive]);
      listeners.set(key, listener);
      return Object.assign(new EventEmitter(), { close: () => listeners.delete(key) });
    });
    const listenerFor = (directory: string, recursive: boolean) => {
      const listener = listeners.get(JSON.stringify([directory, recursive]));
      if (!listener) throw new Error(`No watch on ${directory} (recursive: ${recursive}).`);
      return listener;
    };
    return { watchHost, listenerFor };
  }

  it.live(
    "merges physical roots, preserves same-name copies, and lists absent destinations only in scope",
    () =>
      Effect.gen(function* () {
        yield* Effect.promise(() => seed(userSkills));
        yield* Effect.promise(() => seed(path.join(cwd, ".claude", "skills")));
        const skills = yield* fixture();
        const inventory = value(yield* skills.list(project));
        const shared = inventory.locations.find((row) => row.directory === userSkills);
        expect(shared?.readers.map((reader) => reader.agent)).toEqual([
          codexAgent.driver,
          claudeAgent.driver,
        ]);
        expect(shared).toMatchObject({ links: {}, skills: [{ linkedFrom: [] }] });
        expect(inventory.locations.flatMap((row) => row.skills).map((row) => row.name)).toEqual([
          "original",
          "original",
        ]);
        expect(
          inventory.locations.find((row) => row.directory === path.join(cwd, ".claude", "skills"))
            ?.skills[0].agents[0].discovery,
        ).toBe("shadowed");
        expect(
          inventory.locations.find((row) => row.directory === path.join(cwd, ".agents", "skills")),
        ).toMatchObject({ exists: false, writable: true, skills: [], links: {} });
        expect(
          value(yield* skills.list(personal)).locations.every((row) => row.scope === "user"),
        ).toBe(true);
        expect(yield* skills.list({ ...project, hostId: "remote" })).toMatchObject({
          status: "failed",
          code: "unavailable",
        });
      }),
  );

  it.live("shares personal skills with Antigravity and reads Codex Project skills", () =>
    Effect.gen(function* () {
      claudeHome = path.join(home, ".claude");
      const antigravity = { agent: antigravityAgent.driver, instanceId: "antigravity-one" };
      const gemini = path.join(temp, "gemini-profile");
      const keyHome = path.join(temp, "key-codex");
      extraInstances.push(
        {
          ...codex,
          instanceId: "key",
          home: keyHome,
          userHome: home,
          compatibility,
          connection: true,
        },
        { ...antigravity, home: gemini, userHome: home, compatibility },
      );
      const codexProjectSkills = path.join(cwd, ".codex", "skills");
      const geminiSkills = path.join(gemini, "antigravity-cli", "skills");
      const sharedAlias = path.join(gemini, "config", "skills");
      const [personalSkill, projectSkill] = yield* Effect.promise(() =>
        Promise.all([
          seed(userSkills),
          seed(path.join(codexProjectSkills, "nested")),
          seed(geminiSkills, "gemini-skill"),
          seed(path.join(keyHome, "skills"), "connection-skill"),
        ]),
      );
      yield* Effect.promise(async () => {
        await fs.mkdir(path.dirname(sharedAlias), { recursive: true });
        await fs.symlink(
          userSkills,
          sharedAlias,
          process.platform === "win32" ? "junction" : "dir",
        );
      });
      const skills = yield* fixture({
        data: [
          {
            cwd,
            errors: [],
            skills: [personalSkill, projectSkill].map((directory, index) => ({
              name: "original",
              path: path.join(directory, "SKILL.md"),
              description: "Native skill",
              enabled: true,
              scope: index === 0 ? "user" : "repo",
              pluginId: null,
            })),
          },
        ],
      });
      const { locations } = value(yield* skills.list(project));
      const at = (directory: string) =>
        locations.find((location) => location.directory === directory);
      expect(at(userSkills)).toMatchObject({
        scope: "user",
        readers: [codex, antigravity],
        skills: [
          {
            agents: [
              { ...codex, state: "enabled", discovery: "available" },
              {
                ...antigravity,
                state: "unknown",
                discovery: "available",
                toggle: {
                  status: "unavailable",
                  reason: "Turn this skill on or off in Antigravity",
                },
              },
            ],
          },
        ],
      });
      expect(at(codexProjectSkills)).toMatchObject({
        scope: "project",
        readers: [codex],
        skills: [{ directory: projectSkill, agents: [{ ...codex, discovery: "available" }] }],
      });
      expect(at(geminiSkills)?.skills[0].agents).toMatchObject([antigravity]);
      expect(at(sharedAlias)).toBeUndefined();
      expect(at(path.join(keyHome, "skills"))).toBeUndefined();
    }),
  );

  it.live("uses OpenCode's isolated home and declared folder order with gated Claude skills", () =>
    Effect.gen(function* () {
      claudeHome = path.join(home, ".claude");
      const openCode = { agent: openCodeAgent.driver, instanceId: "open-one" };
      const noCompatibility = { agent: openCodeAgent.driver, instanceId: "open-no-compatibility" };
      const profile = openCodeInstanceHome({
        profileDirectory: path.join(temp, "open-profile"),
        platform: process.platform,
        environment: {},
      });
      const isolated = openCodeInstanceHome({
        profileDirectory: path.join(temp, "open-no-compatibility"),
        platform: process.platform,
        environment: { OPENCODE_DISABLE_CLAUDE_CODE_SKILLS: "TRUE" },
      });
      extraInstances.push({ ...openCode, ...profile }, { ...noCompatibility, ...isolated });
      const projectNative = path.join(cwd, ".opencode", "skills");
      const profileNative = path.join(profile.home, "skills");
      const profileAgents = path.join(profile.userHome, ".agents", "skills");
      const profileClaude = path.join(profile.userHome, ".claude", "skills");
      const isolatedAgents = path.join(isolated.userHome, ".agents", "skills");
      const isolatedClaude = path.join(isolated.userHome, ".claude", "skills");
      const projectClaude = path.join(cwd, ".claude", "skills");
      yield* Effect.promise(() =>
        Promise.all([
          seed(userSkills, "person-skill"),
          seed(projectNative, "duplicate"),
          seed(profileNative, "duplicate"),
          seed(profileAgents, "profile-skill"),
          seed(profileClaude, "compat-skill"),
          seed(isolatedAgents, "isolated-skill"),
          seed(isolatedClaude, "ignored-skill"),
          seed(projectClaude, "project-compat"),
        ]),
      );

      const skills = yield* fixture();
      const { locations } = value(yield* skills.list(project));
      const at = (directory: string) =>
        locations.find((location) => location.directory === directory);
      expect(at(userSkills)?.readers).toEqual([codex]);
      expect(at(projectNative)).toMatchObject({
        scope: "project",
        readers: [openCode, noCompatibility],
        skills: [
          {
            agents: [
              { ...openCode, invocationName: "duplicate", discovery: "available" },
              { ...noCompatibility, invocationName: "duplicate", discovery: "available" },
            ],
          },
        ],
      });
      expect(at(profileNative)?.skills[0].agents).toMatchObject([
        { ...openCode, invocationName: "duplicate", discovery: "shadowed" },
      ]);
      expect(at(profileAgents)?.skills[0].agents).toMatchObject([
        { ...openCode, invocationName: "profile-skill", discovery: "available" },
      ]);
      expect(at(profileClaude)?.skills[0].agents).toMatchObject([openCode]);
      expect(at(isolatedAgents)?.skills[0].agents).toMatchObject([noCompatibility]);
      expect(at(isolatedClaude)).toBeUndefined();
      expect(at(projectClaude)?.readers).toEqual([claude, openCode]);
    }),
  );

  it.live(
    "lists bcut once by identity when Codex and Claude reach it through different folders",
    () =>
      Effect.gen(function* () {
        claudeHome = path.join(home, ".claude");
        const claudeSkills = path.join(claudeHome, "skills");
        const link = path.join(claudeSkills, "bcut");
        const secondLink = path.join(claudeSkills, "z-bcut");
        const directory = yield* Effect.promise(async () => {
          const real = await seed(userSkills, "bcut", manifest.replace("'original'", "'bcut'"));
          await fs.mkdir(claudeSkills, { recursive: true });
          await fs.symlink(real, secondLink, "dir");
          await fs.symlink(real, link, "dir");
          return real;
        });
        const skills = yield* fixture();
        const { locations } = value(yield* skills.list(personal));
        const entries = locations.flatMap((location) => location.skills);
        expect(new Set(entries).size).toBe(1);
        const entry = entries[0];
        expect(entry).toMatchObject({
          directory,
          manifestPath: path.join(directory, "SKILL.md"),
          linkedFrom: [link, secondLink],
          agents: [
            { agent: codexAgent.driver, invocationName: "bcut" },
            {
              agent: claudeAgent.driver,
              invocationName: "bcut",
              state: "enabled",
              discovery: "available",
            },
          ],
        });
        expect(locations.find((location) => location.directory === claudeSkills)).toMatchObject({
          skills: [entry],
          links: { [entry.id]: link },
        });
        expect(locations.find((location) => location.directory === userSkills)?.links).toEqual({});
      }),
  );

  it.live("uses a Claude link's name for overrides and shadowing and edits the real skill", () =>
    Effect.gen(function* () {
      claudeHome = path.join(home, ".claude");
      const claudeSkills = path.join(claudeHome, "skills");
      const settingsFile = path.join(claudeHome, "settings.json");
      const link = path.join(claudeSkills, "alias");
      const source = yield* Effect.promise(async () => {
        const real = await seed(path.join(temp, "outside"));
        await seed(path.join(cwd, ".claude", "skills"), "alias");
        await fs.mkdir(claudeSkills, { recursive: true });
        await fs.symlink(real, link, "dir");
        await fs.writeFile(settingsFile, JSON.stringify({ skillOverrides: { alias: "off" } }));
        return real;
      });
      const skills = yield* fixture();
      const { locations } = value(yield* skills.list(project));
      const entry = locations.find((location) => location.directory === claudeSkills)!.skills[0];
      expect(entry).toMatchObject({
        directory: source,
        writable: true,
        linkedFrom: [link],
        agents: [{ invocationName: "alias", state: "disabled", discovery: "available" }],
      });
      expect(
        locations.find((location) => location.directory === path.join(cwd, ".claude", "skills"))
          ?.skills[0].agents[0],
      ).toMatchObject({ discovery: "shadowed", invocationName: "alias" });
      value(
        yield* skills.setEnabled({
          ...personal,
          skillId: entry.id,
          reader: claude,
          scope: "user",
          enabled: true,
        }),
      );
      const settings = yield* Effect.promise(() =>
        fs.readFile(settingsFile, "utf8").then((text) => JSON.parse(text) as unknown),
      );
      expect(settings).toEqual({ skillOverrides: {} });
      const input = { ...project, skillId: entry.id };
      const original = value(yield* skills.readDocument(input));
      const edited = original.markdown.replace("Exact body", "Edited through the link");
      const saved = yield* skills.writeDocument({
        ...input,
        baseRevision: original.revision,
        markdown: edited,
      });
      if (saved.status !== "ok") throw new Error("Save failed");
      expect(yield* Effect.promise(() => fs.readFile(entry.manifestPath, "utf8"))).toBe(edited);
      const renamed = yield* skills.rename({
        ...input,
        baseRevision: saved.value.revision,
        slug: "renamed",
      });
      expect(renamed).toMatchObject({
        status: "ok",
        value: { markdown: edited.replace("'original'", "'renamed'") },
      });
      expect(yield* Effect.promise(() => fs.readlink(link))).toBe(source);
      expect(yield* Effect.promise(() => fs.stat(link).catch(() => null))).toBeNull();
    }),
  );

  it.live("keeps the active Codex root's path and writes into the shared overlay target", () =>
    Effect.gen(function* () {
      activeCodexHome = path.join(temp, "account");
      const root = path.join(activeCodexHome, "skills");
      const shared = path.join(codexHome, "skills");
      const realRoot = path.join(temp, "dotfiles", "skills");
      const alias = path.join(root, "alias");
      const directory = yield* Effect.promise(async () => {
        const real = await seed(path.join(temp, "external"));
        await Promise.all([
          fs.mkdir(activeCodexHome),
          fs.mkdir(codexHome),
          fs.mkdir(realRoot, { recursive: true }),
        ]);
        await fs.symlink(realRoot, shared, "dir");
        await fs.symlink(shared, root, "dir");
        await fs.symlink(real, path.join(realRoot, "alias"), "dir");
        return real;
      });
      const skills = yield* fixture({
        data: [
          {
            cwd,
            errors: [],
            skills: [
              {
                name: "alias",
                description: "Native alias",
                scope: "user",
                enabled: false,
                path: path.join(alias, "SKILL.md"),
                pluginId: null,
              },
            ],
          },
        ],
      });
      const { locations } = value(yield* skills.list(personal));
      const location = locations.find((location) => location.directory === root)!;
      expect(location).toMatchObject({
        writable: true,
        exists: true,
        skills: [
          {
            directory,
            agents: [{ invocationName: "alias", state: "disabled", discovery: "available" }],
            linkedFrom: [alias],
          },
        ],
      });
      const created = value(
        yield* skills.createBlank({ ...personal, locationId: location.id, slug: "new" }),
      );
      const manifestPath = path.join(realRoot, "new", "SKILL.md");
      expect(yield* Effect.promise(() => fs.readFile(manifestPath, "utf8"))).toBe(created.markdown);
      const latest = value(yield* skills.list({ ...personal, forceRefresh: true }));
      expect(latest.locations.find((row) => row.id === location.id)?.skills).toContainEqual(
        expect.objectContaining({ id: created.skillId, manifestPath, linkedFrom: [] }),
      );
    }),
  );

  it.live("ignores dangling links, links to files, and links to folders without manifests", () =>
    Effect.gen(function* () {
      yield* Effect.promise(async () => {
        const directory = await seed(userSkills);
        const empty = path.join(temp, "empty");
        await fs.mkdir(empty);
        await fs.symlink(path.join(temp, "missing"), path.join(userSkills, "dangling"), "dir");
        await fs.symlink(path.join(directory, "SKILL.md"), path.join(userSkills, "file"), "file");
        await fs.symlink(empty, path.join(userSkills, "empty"), "dir");
      });
      const skills = yield* fixture();
      const inventory = value(yield* skills.list(personal));
      expect(
        inventory.locations.find((location) => location.directory === userSkills),
      ).toMatchObject({
        links: {},
        skills: [{ name: "original", linkedFrom: [] }],
      });
      expect(inventory.sources.every((source) => source.error === null)).toBe(true);
    }),
  );

  it.live("finds nested Codex skills along a link and stops at a recursive loop", () =>
    Effect.gen(function* () {
      const alias = path.join(userSkills, "linked-tree");
      const secondAlias = path.join(userSkills, "other-tree");
      const outer = path.join(temp, "external");
      const directory = yield* Effect.promise(async () => {
        const real = await seed(path.join(outer, "nested"));
        await fs.mkdir(userSkills, { recursive: true });
        await fs.symlink(outer, alias, "dir");
        await fs.symlink(outer, secondAlias, "dir");
        await fs.symlink(userSkills, path.join(outer, "back"), "dir");
        return real;
      });
      const skills = yield* fixture();
      const inventory = value(yield* skills.list(personal));
      const location = inventory.locations.find((location) => location.directory === userSkills)!;
      expect(location.skills).toMatchObject([
        {
          directory,
          linkedFrom: [
            path.join(alias, "nested", "original"),
            path.join(secondAlias, "nested", "original"),
          ],
        },
      ]);
      expect(
        inventory.sources.find((source) => source.agent === codexAgent.driver)?.error,
      ).toBeNull();
    }),
  );

  it.live(
    "saves exact UTF-8, detects stale revisions, renames only the name, and never recreates a deleted manifest",
    () =>
      Effect.gen(function* () {
        const directory = yield* Effect.promise(() => seed(userSkills));
        const originalMode = (yield* Effect.promise(() =>
          fs.stat(path.join(directory, "SKILL.md")),
        )).mode;
        const edited = manifest.replace("Exact body", "Edited body");
        const skills = yield* fixture();
        const skillId = value(yield* skills.list(personal)).locations.find(
          ({ directory }) => directory === userSkills,
        )!.skills[0].id;
        const input = { ...personal, skillId };
        const original = value(yield* skills.readDocument(input));
        expect(original.markdown).toBe(manifest);
        const saved = yield* skills.writeDocument({
          ...input,
          baseRevision: original.revision,
          markdown: edited,
        });
        expect(saved).toMatchObject({ status: "ok", value: { markdown: edited } });
        expect(
          yield* skills.writeDocument({
            ...input,
            baseRevision: original.revision,
            markdown: "stale",
          }),
        ).toMatchObject({ status: "conflict", document: { markdown: edited } });
        const updated = value(yield* skills.readDocument(input));
        const renamed = yield* skills.rename({
          ...input,
          baseRevision: updated.revision,
          slug: "renamed",
        });
        expect(renamed).toMatchObject({
          status: "ok",
          value: { markdown: edited.replace("'original'", "'renamed'") },
        });
        if (renamed.status !== "ok") throw new Error("Rename failed");
        const renamedFile = path.join(userSkills, "renamed", "SKILL.md");
        expect(yield* Effect.promise(() => fs.readFile(renamedFile, "utf8"))).toBe(
          renamed.value.markdown,
        );
        expect((yield* Effect.promise(() => fs.stat(renamedFile))).mode).toBe(originalMode);
        yield* Effect.promise(() => fs.unlink(renamedFile));
        expect(
          yield* skills.writeDocument({
            ...personal,
            skillId: renamed.value.skillId,
            baseRevision: renamed.value.revision,
            markdown: "stale",
          }),
        ).toMatchObject({ status: "failed", code: "unavailable" });
        expect(
          yield* Effect.promise(() =>
            fs.stat(directory).then(
              () => true,
              () => false,
            ),
          ),
        ).toBe(false);
        expect(
          yield* Effect.promise(() =>
            fs.stat(renamedFile).then(
              () => true,
              () => false,
            ),
          ),
        ).toBe(false);
      }),
  );

  it.live(
    "publishes empty destinations, copies supporting files, refuses collisions and moves through trash",
    () =>
      Effect.gen(function* () {
        const source = yield* Effect.promise(() => seed(userSkills));
        claudeHome = path.join(home, ".claude");
        const claudeSkills = path.join(claudeHome, "skills");
        const link = path.join(claudeSkills, "alias");
        yield* Effect.promise(async () => {
          await fs.mkdir(claudeSkills, { recursive: true });
          await fs.symlink(source, link, "dir");
          await fs.writeFile(path.join(source, "script.sh"), "#!/bin/sh\n", { mode: 0o751 });
        });
        const skills = yield* fixture();
        const inventory = value(yield* skills.list(project));
        const skillId = inventory.locations.find((row) => row.directory === claudeSkills)!.skills[0]
          .id;
        const locationId = inventory.locations.find(
          (row) => row.directory === path.join(cwd, ".agents", "skills"),
        )!.id;
        expect(
          yield* skills.createBlank({ ...project, locationId, slug: "../escape" }),
        ).toMatchObject({ status: "failed", code: "invalid_input" });
        const blank = value(yield* skills.createBlank({ ...project, locationId, slug: "blank" }));
        expect(blank.files).toEqual(["SKILL.md"]);
        const copied = value(
          yield* skills.transfer({
            ...project,
            skillId,
            locationId,
            slug: "copied",
            mode: "copy",
          }),
        );
        expect(copied.sourceRetained).toBe(true);
        const copy = value(yield* skills.readDocument({ ...project, skillId: copied.skillId }));
        expect(copy.files).toEqual(["SKILL.md", "script.sh"]);
        expect(copy.markdown).toBe(manifest.replace("'original'", "'copied'"));
        const scriptMode = (yield* Effect.promise(() => fs.stat(path.join(source, "script.sh"))))
          .mode;
        const copiedScript = path.join(cwd, ".agents", "skills", "copied", "script.sh");
        expect((yield* Effect.promise(() => fs.stat(copiedScript))).mode).toBe(scriptMode);
        expect(
          yield* skills.transfer({
            ...project,
            skillId,
            locationId,
            slug: "copied",
            mode: "move",
          }),
        ).toMatchObject({ status: "failed", code: "collision" });
        const moved = value(
          yield* skills.transfer({
            ...project,
            skillId,
            locationId,
            slug: "moved",
            mode: "move",
          }),
        );
        expect(moved.sourceRetained).toBe(false);
        expect(trash).toEqual([source]);
        expect(yield* Effect.promise(() => fs.readlink(link))).toBe(source);
        const movedDirectory = path.join(cwd, ".agents", "skills", "moved");
        const movedLink = path.join(claudeSkills, "moved");
        yield* Effect.promise(() => fs.symlink(movedDirectory, movedLink, "dir"));
        value(yield* skills.trash({ ...project, skillId: moved.skillId }));
        expect(trash).toEqual([source, movedDirectory]);
        expect(yield* Effect.promise(() => fs.readlink(movedLink))).toBe(movedDirectory);
        expect(refreshed).toBeGreaterThan(0);
      }),
  );

  it.live("refuses symlinked manifests and supporting files", () =>
    Effect.gen(function* () {
      const outside = yield* Effect.promise(() => seed(path.join(temp, "outside")));
      const source = yield* Effect.promise(() => seed(userSkills));
      yield* Effect.promise(() =>
        fs.symlink(path.join(outside, "SKILL.md"), path.join(source, "escape")),
      );
      const invalid = path.join(userSkills, "redirected");
      yield* Effect.promise(() => fs.mkdir(invalid));
      yield* Effect.promise(() =>
        fs.symlink(path.join(outside, "SKILL.md"), path.join(invalid, "SKILL.md")),
      );
      const skills = yield* fixture();
      const inventory = value(yield* skills.list(project));
      const local = inventory.locations.find((row) => row.directory === userSkills)!;
      const original = local.skills.find((row) => row.directory === source)!;
      const redirected = local.skills.find((row) => row.directory === invalid)!;
      expect(redirected.writable).toBe(false);
      expect(
        yield* skills.transfer({
          ...project,
          locationId: local.id,
          skillId: original.id,
          slug: "copy",
          mode: "copy",
        }),
      ).toMatchObject({ status: "failed", code: "unsafe" });
      expect(yield* skills.trash({ ...project, skillId: redirected.id })).toMatchObject({
        status: "failed",
        code: "read_only",
      });
    }),
  );

  it.live("writes and clears a Claude override without changing unrelated settings", () =>
    Effect.gen(function* () {
      yield* Effect.promise(() => seed(userSkills));
      yield* Effect.promise(() =>
        seed(
          path.join(cwd, ".claude", "skills"),
          "project-skill",
          manifest.replaceAll("original", "project-skill"),
        ),
      );
      const settings = path.join(config, "settings.json");
      const local = path.join(cwd, ".claude", "settings.local.json");
      yield* Effect.promise(() =>
        fs.writeFile(
          settings,
          JSON.stringify({ hooks: { Stop: [] }, skillOverrides: { other: "name-only" } }),
        ),
      );
      const reader = claude;
      const skills = yield* fixture();
      const skillId = value(yield* skills.list(personal)).locations.find(
        ({ directory }) => directory === userSkills,
      )!.skills[0].id;
      const input = { ...personal, skillId, reader, scope: "user" as const };
      value(yield* skills.setEnabled({ ...input, enabled: false }));
      const read = (file: string) =>
        Effect.promise(() => fs.readFile(file, "utf8").then((text) => JSON.parse(text) as unknown));
      expect(yield* read(settings)).toEqual({
        hooks: { Stop: [] },
        skillOverrides: { other: "name-only", original: "off" },
      });
      value(yield* skills.setEnabled({ ...input, enabled: true }));
      expect(yield* read(settings)).toEqual({
        hooks: { Stop: [] },
        skillOverrides: { other: "name-only" },
      });
      const projectSkill = value(yield* skills.list(project)).locations.find(
        (row) => row.directory === path.join(cwd, ".claude", "skills"),
      )!.skills[0];
      value(
        yield* skills.setEnabled({
          ...project,
          skillId: projectSkill.id,
          reader,
          scope: "project",
          enabled: false,
        }),
      );
      expect(yield* read(local)).toEqual({ skillOverrides: { "project-skill": "off" } });
    }),
  );

  it.live(
    "copies file-backed native skills without exposing Project plugins in personal scope",
    () =>
      Effect.gen(function* () {
        const system = yield* Effect.promise(() => seed(path.join(temp, "bundled")));
        const plugin = yield* Effect.promise(() => seed(path.join(temp, "project-plugin")));
        const skills = yield* fixture({
          data: [
            {
              cwd,
              errors: [],
              skills: [
                {
                  name: "original",
                  description: "Bundled",
                  scope: "system",
                  enabled: true,
                  path: path.join(system, "SKILL.md"),
                  pluginId: null,
                },
                {
                  name: "original",
                  description: "Project plugin",
                  scope: "repo",
                  enabled: false,
                  path: path.join(plugin, "SKILL.md"),
                  pluginId: "project@market",
                },
              ],
            },
          ],
        });
        const locations = value(yield* skills.list(personal)).locations;
        expect(locations.some((location) => location.scope === "plugin")).toBe(false);
        const bundled = locations.find((location) => location.scope === "system")!.skills[0];
        expect(bundled).toMatchObject({
          writable: false,
          agents: [{ state: "enabled", toggle: { status: "unavailable" } }],
        });
        expect(
          value(yield* skills.list(project)).locations.find(
            (location) => location.scope === "plugin",
          )?.skills[0],
        ).toMatchObject({ writable: false, agents: [{ state: "disabled" }] });
        const target = locations.find((location) => location.directory === userSkills)!;
        const copy = value(
          yield* skills.transfer({
            ...personal,
            skillId: bundled.id,
            locationId: target.id,
            slug: "my-copy",
            mode: "copy",
          }),
        );
        expect(
          value(yield* skills.readDocument({ ...personal, skillId: copy.skillId })),
        ).toMatchObject({ writable: true, markdown: manifest.replace("'original'", "'my-copy'") });
        expect(yield* skills.trash({ ...personal, skillId: bundled.id })).toMatchObject({
          status: "failed",
          code: "read_only",
        });
      }),
  );

  it.live("watches a missing root after readiness and invalidates when it appears", () =>
    Effect.gen(function* () {
      const { watchHost, listenerFor } = watchFixture();
      const scans: boolean[] = [];
      const skills = yield* fixture(undefined, watchHost, (force) => scans.push(force));
      value(yield* skills.list(project));
      const ready = yield* Deferred.make<void>();
      const events = yield* skills.watch(project).pipe(
        Stream.tap((event) =>
          event === "ready" ? Deferred.succeed(ready, undefined) : Effect.void,
        ),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkScoped(),
      );
      yield* Deferred.await(ready);
      expect(scans).toEqual([false]);
      const notifyParent = listenerFor(cwd, false);
      const skillRoot = path.join(cwd, ".agents", "skills");
      yield* Effect.promise(() => seed(skillRoot));
      // Deliver the parent rename after the manifest is on disk.
      notifyParent("rename", ".agents");
      expect(yield* Fiber.join(events)).toEqual(["ready", "changed"]);
      expect(refreshed).toBe(1);
      expect(scans).toEqual([false, true]);
      const location = value(yield* skills.list(project)).locations.find(
        (row) => row.directory === skillRoot,
      );
      expect(location).toMatchObject({ exists: true, skills: [{ name: "original" }] });
      expect(scans).toEqual([false, true]);
    }),
  );

  it.live(
    "refreshes when a linked target changes and when skill or root links are retargeted",
    () =>
      Effect.gen(function* () {
        claudeHome = path.join(home, ".claude");
        const locationPath = path.join(claudeHome, "skills");
        const realRoot = path.join(temp, "first-root");
        const nextRoot = path.join(temp, "next-root");
        const link = path.join(realRoot, "alias");
        const [first, second, third] = yield* Effect.promise(async () => {
          const first = await seed(path.join(temp, "external"), "first");
          const second = await seed(path.join(temp, "external"), "second");
          const third = await seed(nextRoot, "third");
          await Promise.all([fs.mkdir(claudeHome), fs.mkdir(realRoot)]);
          await fs.symlink(realRoot, locationPath, "dir");
          await fs.symlink(first, link, "dir");
          return [first, second, third];
        });
        const { watchHost, listenerFor } = watchFixture();
        const skills = yield* fixture(undefined, watchHost);
        const events = yield* Queue.unbounded<"ready" | "changed">();
        yield* skills.watch(personal).pipe(
          Stream.runForEach((event) => Queue.offer(events, event)),
          Effect.forkScoped(),
        );
        const current = () =>
          skills
            .list(personal)
            .pipe(
              Effect.map(
                (result) =>
                  value(result).locations.find((location) => location.directory === locationPath)
                    ?.skills[0],
              ),
            );
        expect(yield* Queue.take(events)).toBe("ready");
        expect(yield* current()).toMatchObject({ directory: first });

        yield* Effect.promise(() =>
          fs.writeFile(path.join(first, "SKILL.md"), manifest.replace("A skill", "Edited")),
        );
        listenerFor(first, true)("change", "SKILL.md");
        expect(yield* Queue.take(events)).toBe("changed");
        expect(yield* current()).toMatchObject({ directory: first, description: "Edited" });

        yield* Effect.promise(async () => {
          await fs.unlink(link);
          await fs.symlink(second, link, "dir");
        });
        listenerFor(realRoot, false)("rename", "alias");
        expect(yield* Queue.take(events)).toBe("changed");
        expect(yield* current()).toMatchObject({ directory: second });

        yield* Effect.promise(async () => {
          await fs.unlink(locationPath);
          await fs.symlink(nextRoot, locationPath, "dir");
        });
        listenerFor(claudeHome, false)("rename", "skills");
        expect(yield* Queue.take(events)).toBe("changed");
        expect(yield* current()).toMatchObject({ directory: third, linkedFrom: [] });
      }),
  );
});
