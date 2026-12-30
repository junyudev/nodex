// @effect-diagnostics nodeBuiltinImport:off -- exercises real process and lease lifetime
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vite-plus/test";
import { makeRepl, makeReplPool, ReplHeldError, type ReplLease } from "./ReplPool.ts";
import { reapDesktopReplProcesses } from "./ReplProcess.ts";

const posix = process.platform === "darwin" || process.platform === "linux";
const macos = process.platform === "darwin";
const groups = () =>
  execFileSync("/bin/ps", ["-ax", "-o", "pid=,pgid=,stat="], { encoding: "utf8" })
    .trim()
    .split("\n")
    .map((row) => row.trim().split(/\s+/u))
    .filter(([, , status]) => !status?.startsWith("Z"))
    .map(([pid, group]) => ({ pid: Number(pid), group: Number(group) }));

const fixture = fileURLToPath(new URL("./fixtures/repl-owner.ts", import.meta.url));
const replFixture = fileURLToPath(new URL("./fixtures/repl.mjs", import.meta.url));
const startOwner = (home: string, mode: string) =>
  spawn(process.execPath, ["--import", "tsx", fixture, home, mode], {
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });

it.skipIf(!posix).each(["idle", "in-flight"])(
  "reaps the %s REPL group after SIGKILL and recovers the writer lease",
  async (mode) => {
    const root = await mkdtemp(join(tmpdir(), "nodex-repl-lifetime-"));
    const home = join(root, "runtime");
    await mkdir(home);
    const owner = startOwner(home, mode);
    const exited = once(owner, "exit");
    let group: number | undefined;
    try {
      const [ready] = (await once(owner, "message", {
        signal: AbortSignal.timeout(5_000),
      })) as [{ nodeReplPid: number; kernelPid: number; scratchRoot?: string }];
      const directory = join(home, "desktop-repl");
      const record = (await readdir(directory)).find((name) => name.endsWith(".json"));
      group = (JSON.parse(await readFile(join(directory, record!), "utf8")) as { group: number })
        .group;
      if (macos) {
        expect(ready.scratchRoot).toBeDefined();
        expect(await readFile(join(ready.scratchRoot!, "fixture"), "utf8")).toBe(mode);
      }
      expect(
        new Set(
          groups()
            .filter((row) => row.group === group)
            .map(({ pid }) => pid),
        ),
      ).toEqual(new Set([group, ready.nodeReplPid, ready.kernelPid]));
      expect(owner.kill("SIGKILL")).toBe(true);
      expect(await exited).toEqual([null, "SIGKILL"]);
      const expectGroupGone = () =>
        expect(groups().filter((row) => row.group === group)).toEqual([]);
      if (mode === "idle") await vi.waitFor(expectGroupGone);
      // For the in-flight case, start a new writer even if the watchdog hasn't finished yet.
      const replacement = startOwner(home, "replacement");
      try {
        expect(await once(replacement, "exit", { signal: AbortSignal.timeout(5_000) })).toEqual([
          0,
          null,
        ]);
      } finally {
        if (replacement.exitCode === null && replacement.signalCode === null)
          replacement.kill("SIGKILL");
      }
      expectGroupGone();
      expect(await readdir(directory)).toEqual([]);
      if (ready.scratchRoot)
        await expect(stat(ready.scratchRoot)).rejects.toMatchObject({ code: "ENOENT" });
      if (mode === "in-flight")
        expect(await readdir(join(home, "codex", "node_repl", "active_execs"))).toEqual([]);
    } finally {
      if (owner.exitCode === null && owner.signalCode === null) owner.kill("SIGKILL");
      await exited;
      await rm(root, { recursive: true, force: true });
    }
  },
);

const fixturePool = async (
  shared: boolean,
  command: string = process.execPath,
  elicit: Parameters<typeof makeReplPool>[0]["elicit"] = async () => ({ action: "decline" }),
) => {
  const parent = await mkdtemp(join(tmpdir(), "nodex-repl-pool-"));
  const home = join(parent, "runtime");
  await mkdir(home);
  const pool = makeReplPool({
    home,
    environment: {},
    shared,
    elicit,
    questionGraceMs: 50,
  });
  const server = {
    key: "fixture",
    command,
    args: [replFixture, join(home, "trace.jsonl")],
    env: { TMPDIR: join(home, "ambient-tmp") },
  };
  return {
    parent,
    home,
    chat: () => makeRepl(pool, () => server),
    receipts: () => readdir(join(home, "desktop-repl")),
    trace: async () =>
      (await readFile(join(home, "trace.jsonl"), "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { event: string; code?: string }),
    async close() {
      await pool.close();
      await rm(parent, { recursive: true, force: true });
    },
  };
};
/** A shared REPL refuses a call that does not say which chat it is from. */
const _meta = { "x-codex-turn-metadata": { thread_id: "chat" } };
const js = async (lease: ReplLease, code: string, signal?: AbortSignal) =>
  (
    await lease.callTool(
      { name: "js", arguments: { code }, _meta },
      { timeout: 10_000, ...(signal ? { signal } : {}) },
    )
  ).structuredContent as { pid: number; kernel: string; cwd: string; tmpDir: string };

it.skipIf(!posix)(
  "chats share one REPL with a kernel each, and the last one to leave stops it",
  async () => {
    const pool = await fixturePool(true);
    try {
      const [first, second] = [pool.chat(), pool.chat()];
      const [a, b] = await Promise.all([first.get(pool.home), second.get(pool.home)]);
      const [inA, inB] = await Promise.all([js(a, "a"), js(b, "b")]);
      expect(inB.pid).toBe(inA.pid);
      expect(inB.kernel).not.toBe(inA.kernel);
      const scratchRoot = a.scratchRoot();
      if (macos) {
        expect(dirname(scratchRoot!)).toBe(await realpath(pool.parent));
        expect((await stat(scratchRoot!)).mode & 0o777).toBe(0o700);
        expect(await js(b, "scratch")).toEqual({ tmpDir: scratchRoot });
      }

      // Leaving in the middle of a call ends that chat's kernel and nothing else.
      const running = js(a, "long").catch(() => "ended");
      await first.release();
      expect(await running).toBe("ended");
      expect(first.running()).toBeUndefined();
      expect((await js(b, "b")).kernel).toBe(inB.kernel);
      const again = await js(await first.get(pool.home), "a");
      expect(again.pid).toBe(inA.pid);
      expect(again.kernel).not.toBe(inA.kernel);

      await Promise.all([first.release(), second.release()]);
      expect(groups().some(({ pid }) => pid === inA.pid)).toBe(false);
      expect(await pool.receipts()).toEqual([]);
      if (macos) await expect(stat(scratchRoot!)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await pool.close();
    }
  },
);

it.skipIf(!posix)(
  "stopping a chat's queued call leaves its kernel and the running chat alone",
  async () => {
    const pool = await fixturePool(true);
    try {
      const [a, b] = await Promise.all([pool.chat().get(null), pool.chat().get(null)]);
      const { kernel } = await js(b, "before");
      const stop = new AbortController();
      const running = js(a, "slow");
      const queued = js(b, "queued", stop.signal).catch(() => "stopped");
      expect([a.executing(), b.executing()]).toEqual([true, false]);
      stop.abort();
      expect(await queued).toBe("stopped");
      expect(await running).toBeDefined();
      expect((await js(b, "after")).kernel).toBe(kernel);
      expect((await pool.trace()).flatMap(({ code }) => code ?? [])).toEqual([
        "before",
        "slow",
        "after",
      ]);
    } finally {
      await pool.close();
    }
  },
);

it.skipIf(!posix)("chats that shared a crashed REPL meet again in its replacement", async () => {
  const pool = await fixturePool(true);
  try {
    const chats = [pool.chat(), pool.chat()];
    const [a, b] = await Promise.all(chats.map((chat) => chat.get(null)));
    const { pid } = await js(b!, "before");
    await expect(js(a!, "crash")).rejects.toThrow();
    expect(chats.map((chat) => chat.running())).toEqual([undefined, undefined]);
    const next = await Promise.all(
      chats.map(async (chat) => await js(await chat.get(null), "after")),
    );
    expect(next[0]!.pid).not.toBe(pid);
    expect(next[1]!.pid).toBe(next[0]!.pid);
    expect(await pool.receipts()).toHaveLength(1);
  } finally {
    await pool.close();
  }
});

/** Someone who answers when the test says so, and is told when a question is withdrawn. */
const person = () => {
  const asked = Promise.withResolvers<AbortSignal>();
  const answer = Promise.withResolvers<{ action: "accept"; _meta: { persist: string } }>();
  return {
    asked: asked.promise,
    accept: () => answer.resolve({ action: "accept", _meta: { persist: "session" } }),
    elicit: (_params: unknown, signal: AbortSignal) => {
      asked.resolve(signal);
      return Promise.race([
        answer.promise,
        new Promise<{ action: "cancel" }>((resolve) =>
          signal.addEventListener("abort", () => resolve({ action: "cancel" }), { once: true }),
        ),
      ]);
    },
  };
};

it.skipIf(!posix)(
  "sends other chats to another REPL while one waits for a person to answer",
  async () => {
    const { asked, accept, elicit } = person();
    const pool = await fixturePool(true, undefined, elicit);
    try {
      const [first, second] = [pool.chat(), pool.chat()];
      const [a, b] = await Promise.all([first.get(null), second.get(null)]);
      const { pid, kernel } = await js(a, "before");
      const asking = a.callTool({ name: "js", arguments: { code: "elicit" }, _meta }, {});
      await asked;
      // The question holds the REPL, so a call already queued behind it leaves as well.
      const ended = b.callTool({ name: "turn_ended", arguments: {}, _meta }, {});
      await expect(js(b, "queued")).rejects.toThrow(ReplHeldError);
      await expect(js(b, "later")).rejects.toThrow(ReplHeldError);
      expect((await js(await pool.chat().get(null), "elsewhere")).pid).not.toBe(pid);

      accept();
      expect((await asking).structuredContent).toEqual({
        reply: { action: "accept", _meta: { persist: "session" } },
        kernel,
      });
      await ended;
      expect((await js(b, "answered")).pid).toBe(pid);
      expect((await pool.trace()).flatMap(({ code }) => code ?? [])).not.toContain("queued");
    } finally {
      await pool.close();
    }
  },
);

it.skipIf(!posix)(
  "frees the REPL when a call is stopped while it waits for an answer",
  async () => {
    const { asked, elicit } = person();
    const pool = await fixturePool(true, undefined, elicit);
    try {
      const [a, b] = await Promise.all([pool.chat().get(null), pool.chat().get(null)]);
      const { pid, kernel } = await js(a, "before");
      const stop = new AbortController();
      const asking = js(a, "elicit", stop.signal).catch(() => "stopped");
      const question = await asked;
      stop.abort();
      expect(await asking).toBe("stopped");
      expect(question.aborted).toBe(true);
      expect((await js(b, "next")).pid).toBe(pid);
      const after = await js(a, "after");
      expect(after.pid).toBe(pid);
      expect(after.kernel).not.toBe(kernel);
    } finally {
      await pool.close();
    }
  },
);

it.skipIf(!posix)("withdraws a question that an unshared REPL cancels", async () => {
  const { asked, elicit } = person();
  const pool = await fixturePool(false, undefined, elicit);
  try {
    // The question has request ID zero, which is falsy but valid.
    await js(await pool.chat().get(null), "elicit-cancel");
    expect((await asked).aborted).toBe(true);
  } finally {
    await pool.close();
  }
});

it.skipIf(!posix)(
  "gives each chat a REPL started in its directory when none is shared",
  async () => {
    const pool = await fixturePool(false);
    try {
      const [first, second] = [pool.chat(), pool.chat()];
      const cwd = await realpath(await mkdtemp(join(pool.home, "cwd-")));
      const [a, b] = await Promise.all([first.get(cwd), second.get(pool.home)]);
      const [inA, inB] = await Promise.all([js(a, "cwd"), js(b, "cwd")]);
      expect(inA.cwd).toBe(cwd);
      expect(inA.pid).not.toBe(inB.pid);
      await first.release();
      expect((await js(b, "cwd")).pid).toBe(inB.pid);
    } finally {
      await pool.close();
    }
  },
);

it.skipIf(!macos)("cleans up scratch if the REPL launcher cannot start", async () => {
  const pool = await fixturePool(true, "/missing-executable");
  try {
    const chat = pool.chat();
    await expect(chat.get(null)).rejects.toThrow("Desktop Tool runtime unavailable");
    expect(chat.running()).toBeUndefined();
    expect(await pool.receipts()).toEqual([]);
    expect(await readdir(pool.parent)).toEqual(["runtime"]);
  } finally {
    await pool.close();
  }
});

it.skipIf(!posix).each(["exited", "reused", "draining", "leader gone", "leader without argv"])(
  "reaps stale execution records when the watchdog is %s",
  async (state) => {
    const home = await mkdtemp(join(tmpdir(), "nodex-repl-record-"));
    try {
      const directory = join(home, "desktop-repl");
      const codexHome = join(home, "codex");
      const active = join(codexHome, "node_repl", "active_execs");
      const token = randomUUID();
      const sessionId = "a".repeat(64);
      const started = "Wed Nov 11 18:02:42 2026";
      await mkdir(directory);
      await mkdir(active, { recursive: true });
      await writeFile(
        join(directory, token + ".json"),
        JSON.stringify({ token, group: 123, started, codexHome }),
      );
      await writeFile(join(directory, token + ".json.tmp"), "incomplete");
      await writeFile(join(active, "stale.json"), JSON.stringify({ sessionId, nodeReplPid: 234 }));
      await writeFile(join(active, "live.json"), JSON.stringify({ sessionId, nodeReplPid: 345 }));
      await writeFile(
        join(active, "other.json"),
        JSON.stringify({ sessionId: "other", nodeReplPid: 234 }),
      );
      const live = [{ pid: 345, group: 345, started, args: "live REPL" }];
      const snapshot = vi.fn(async () => live);
      if (state === "reused")
        snapshot.mockResolvedValue([
          ...live,
          { pid: 123, group: 123, started: "Wed Nov 11 18:03:42 2026", args: "unrelated" },
        ]);
      const draining = state !== "exited" && state !== "reused";
      const members = [...live, { pid: 234, group: 123, started, args: "old REPL" }];
      if (state === "draining")
        members.push({
          pid: 123,
          group: 123,
          started,
          args: "node -- nodex-desktop-repl:" + token,
        });
      if (state === "leader without argv")
        members.push({ pid: 123, group: 123, started, args: "" });
      if (draining) snapshot.mockResolvedValueOnce(members);
      await reapDesktopReplProcesses(home, snapshot);
      expect(snapshot).toHaveBeenCalledTimes(draining ? 2 : 1);
      expect(await readdir(directory)).toEqual([]);
      expect((await readdir(active)).sort()).toEqual(["live.json", "other.json"]);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  },
);
