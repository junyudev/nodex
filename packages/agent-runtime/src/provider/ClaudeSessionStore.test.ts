import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, stat, symlink, truncate, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import * as ClaudeSdk from "@anthropic-ai/claude-agent-sdk";
import { createClaudeSessionStores } from "./ClaudeSessionStore.ts";

const id = "11111111-1111-7111-8111-111111111111";
const key = { projectKey: "old-project", sessionId: id };
const roots: string[] = [];
const fixture = async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "nodex-claude-store-"));
  roots.push(root);
  await mkdir(path.join(root, "projects", key.projectKey), { recursive: true });
  return { root, store: createClaudeSessionStores()(root) };
};
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

it("retains complete native entries and subagent metadata after a workspace moves", async () => {
  const { root, store } = await fixture();
  const entry = {
    type: "assistant",
    uuid: "message:first",
    sessionId: id,
    message: { content: "complete history ".repeat(100_000) },
  };
  await store.append(key, [entry]);
  const children = path.join(root, "projects", key.projectKey, id, "subagents");
  await mkdir(children, { recursive: true });
  await writeFile(
    path.join(children, "agent-child.jsonl"),
    JSON.stringify({
      type: "assistant",
      uuid: "child:message",
      message: { role: "assistant", content: [{ type: "text", text: "native child report" }] },
    }) + "\n",
  );
  await writeFile(
    path.join(children, "agent-child.meta.json"),
    JSON.stringify({ toolUseId: "tool:launch", parentAgentId: null }),
  );
  const moved = { ...key, projectKey: "new-workspace" };
  expect(await store.load(moved)).toEqual([entry]);
  expect(await store.listSubkeys?.(moved)).toEqual(["subagents/agent-child"]);
  expect((await store.load({ ...moved, subpath: "subagents/agent-child" }))?.at(-1)).toEqual({
    type: "agent_metadata",
    toolUseId: "tool:launch",
    parentAgentId: null,
  });
  await store.append(moved, [{ type: "user", uuid: "message:next", sessionId: id }]);
  expect((await store.load(moved))?.map((entry) => entry.uuid)).toEqual([
    "message:first",
    "message:next",
  ]);
  expect(
    await ClaudeSdk.getSubagentMessages(id, "child", {
      dir: "/new/workspace",
      sessionStore: store,
    }),
  ).toMatchObject([
    { parent_tool_use_id: "tool:launch", message: { content: [{ text: "native child report" }] } },
  ]);
});

it("serializes concurrent mirrors, deduplicates retries, and supports the real SDK fork", async () => {
  const { store } = await fixture();
  const first = {
    type: "user",
    uuid: "message:first",
    sessionId: id,
    parentUuid: null,
    message: { role: "user", content: "original" },
  };
  const second = {
    type: "assistant",
    uuid: "message:second",
    sessionId: id,
    parentUuid: first.uuid,
    message: { role: "assistant", content: [{ type: "text", text: "reply" }] },
  };
  await Promise.all([
    store.append(key, [first]),
    store.append(key, [first, second]),
    store.append(key, [second]),
  ]);
  expect(await store.load(key)).toEqual([first, second]);
  const forked = await ClaudeSdk.forkSession(id, { dir: "/old/project", sessionStore: store });
  expect(forked.sessionId).not.toBe(id);
  const fork = await store.load({ ...key, sessionId: forked.sessionId });
  expect(
    fork
      ?.filter((entry) => entry.type === "user" || entry.type === "assistant")
      .map((entry) => entry.message),
  ).toEqual([first.message, second.message]);
});

it("forks a conversation with its images intact and out of memory", async () => {
  const { root, store } = await fixture();
  // Longer than one read, and a different length each, so a wrong offset cannot pass.
  const images = [1_500_000, 40_001].map((bytes) => randomBytes(bytes).toString("base64"));
  const prose = `He said "看这张图 🐱" \\ then left.\n`.repeat(2_000);
  const source = [
    { type: "user", message: { role: "user", content: prose } },
    ...images.map((data) => ({
      type: "user",
      message: {
        role: "user",
        content: [
          { type: "tool_result", content: [{ type: "image", source: { type: "base64", data } }] },
        ],
      },
      toolUseResult: { type: "image", file: { base64: data, name: 'a "quoted" name.png' } },
    })),
    { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "ok" }] } },
  ].map((entry, index) => ({
    ...entry,
    uuid: `message:${index}`,
    parentUuid: index === 0 ? null : `message:${index - 1}`,
    sessionId: id,
  }));
  const project = path.join(root, "projects", key.projectKey);
  await writeFile(
    path.join(project, `${id}.jsonl`),
    // A crash can leave the last line unfinished.
    `${source.map((entry) => JSON.stringify(entry)).join("\n")}\n{"type":"user","uu`,
  );

  let loaded = "";
  const fork = await store.fork((forkStore) =>
    ClaudeSdk.forkSession(id, {
      dir: "/old/project",
      upToMessageId: "message:2",
      sessionStore: {
        ...forkStore,
        load: async (sourceKey) => {
          const entries = await forkStore.load(sourceKey);
          loaded = JSON.stringify(entries);
          return entries;
        },
      },
    }),
  );

  expect(loaded).toContain("看这张图 🐱");
  expect(images.some((data) => loaded.includes(data.slice(0, 64)))).toBe(false);
  const copied = await store.load({ ...key, sessionId: fork.sessionId });
  const messages = copied?.filter((entry) => entry.type === "user" || entry.type === "assistant");
  expect(messages?.map(({ message, toolUseResult }) => ({ message, toolUseResult }))).toEqual(
    source.slice(0, 3).map((entry) => ({
      message: entry.message,
      toolUseResult: "toolUseResult" in entry ? entry.toolUseResult : undefined,
    })),
  );
});

it("leaves no partial transcript when a fork cannot be written", async () => {
  const { root, store } = await fixture();
  await store.append(key, [
    {
      type: "user",
      uuid: "message:first",
      sessionId: id,
      message: { role: "user", content: randomBytes(40_000).toString("base64") },
    },
  ]);
  const file = path.join(root, "projects", key.projectKey, `${id}.jsonl`);
  await expect(
    store.fork((forkStore) =>
      ClaudeSdk.forkSession(id, {
        dir: "/old/project",
        sessionStore: {
          ...forkStore,
          append: async (forkKey, entries) => {
            await truncate(file, 1_000);
            await forkStore.append(forkKey, entries);
          },
        },
      }),
    ),
  ).rejects.toThrow("changed while it was copied");
  const written = await Promise.all(
    (await readdir(path.join(root, "projects"))).map((project) =>
      readdir(path.join(root, "projects", project)),
    ),
  );
  expect(written.flat()).toEqual([`${id}.jsonl`]);
});

it("counts entries without UUIDs toward transcript admission", async () => {
  const { store } = await fixture();
  await store.append(key, [{ type: "user", message: { content: "captured" } }]);
  expect(await store.load(key)).toEqual([{ type: "user", message: { content: "captured" } }]);
  await expect(
    store.append(
      key,
      Array.from({ length: 250_000 }, () => ({ type: "system" })),
    ),
  ).rejects.toThrow("native persistence boundary");
  expect(await store.load(key)).toHaveLength(1);
});

it("discards a native fork and its children without changing source history or accepting late mirrors", async () => {
  const { root, store } = await fixture();
  const source = {
    type: "user",
    uuid: "message:source",
    sessionId: id,
    message: { role: "user", content: "source context" },
  };
  await store.append(key, [source]);
  let childKey = key;
  const fork = await ClaudeSdk.forkSession(id, {
    dir: "/moved/workspace",
    sessionStore: {
      ...store,
      append: (forkKey, entries) => {
        childKey = forkKey;
        return store.append(forkKey, entries);
      },
    },
  });
  const child = { ...childKey, subpath: "subagents/agent-child" };
  const pendingMirror = store.append(child, [{ type: "assistant", uuid: "message:child" }]);
  await ClaudeSdk.deleteSession(fork.sessionId, { dir: "/moved/workspace", sessionStore: store });
  await pendingMirror;

  expect(await store.load(childKey)).toBeNull();
  expect(await store.load(child)).toBeNull();
  expect(await store.listSubkeys?.(childKey)).toEqual([]);
  expect(await store.load(key)).toEqual([source]);
  expect(
    await stat(path.join(root, "projects", childKey.projectKey, fork.sessionId)).catch(() => null),
  ).toBeNull();
  await expect(store.append(childKey, [{ type: "user" }])).rejects.toThrow("discarded");
  await ClaudeSdk.deleteSession(fork.sessionId, { dir: "/moved/workspace", sessionStore: store });
});

it("rejects traversal and file or directory aliases instead of reading outside managed history", async () => {
  const { root, store } = await fixture();
  const outside = await mkdtemp(path.join(os.tmpdir(), "nodex-claude-outside-"));
  roots.push(outside);
  await writeFile(
    path.join(outside, "secret.jsonl"),
    JSON.stringify({ type: "user", text: "outside" }),
  );
  await symlink(
    path.join(outside, "secret.jsonl"),
    path.join(root, "projects", key.projectKey, `${id}.jsonl`),
  );
  await expect(store.load(key)).rejects.toBeDefined();
  await expect(store.delete?.(key)).rejects.toBeDefined();
  await expect(store.load({ ...key, projectKey: "../outside" })).rejects.toBeDefined();
  await expect(
    store.append({ ...key, subpath: "../outside" }, [{ type: "user" }]),
  ).rejects.toBeDefined();
  await symlink(outside, path.join(root, "projects", "foreign-project"), "dir");
  await expect(store.load({ ...key, projectKey: "foreign-project" })).rejects.toBeDefined();
});
