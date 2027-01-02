// @effect-diagnostics nodeBuiltinImport:off
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as readline from "node:readline";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import type { AgentRuntimeBootstrap } from "./Bootstrap.ts";
import type { AgentRuntimeNotification, AgentRuntimeResponse } from "./Interface.ts";
import type { AgentRuntimeStartupFailureFrame } from "./ProcessLifecycle.ts";
import { makeRequestAdmission, type RequestOrigin } from "./RequestAdmission.ts";
import { READER_CLOSE, READER_THREAD_MISSING, type ReaderServerFrame } from "./ReaderProtocol.ts";

async function startProcess(
  home: string,
  bootstrap: AgentRuntimeBootstrap | null = { type: "bootstrap", providers: {}, hostTools: [] },
) {
  const child = spawn(
    process.execPath,
    [
      "--import",
      "tsx",
      fileURLToPath(new URL("./entry.ts", import.meta.url)),
      "--home",
      home,
      "--cwd",
      home,
    ],
    {
      cwd: fileURLToPath(new URL("../..", import.meta.url)),
      env: process.env,
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  if (bootstrap) child.stdin.write(`${JSON.stringify(bootstrap)}\n`);
  const exit = new Promise<number | null>((resolve) => child.once("exit", resolve));
  const waiting = new Map<
    string,
    { resolve: (response: AgentRuntimeResponse) => void; reject: (cause: Error) => void }
  >();
  let stderr = "";
  let startupFailure: unknown;
  const invalidLines: string[] = [];
  const notifications: AgentRuntimeNotification[] = [];
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  let readyResolve!: () => void;
  let readyReject!: (cause: Error) => void;
  const ready = new Promise<void>((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });
  const input = readline.createInterface({ input: child.stdout });
  input.on("line", (line) => {
    try {
      const frame = JSON.parse(line) as
        | AgentRuntimeResponse
        | AgentRuntimeNotification
        | AgentRuntimeStartupFailureFrame
        | { readonly type: "runtime-home-busy" };
      if ("success" in frame) {
        waiting.get(frame.id)?.resolve(frame);
        waiting.delete(frame.id);
        return;
      }
      if (frame.type === "ready") {
        readyResolve();
        return;
      }
      if (frame.type === "startup-failed" || frame.type === "runtime-home-busy") {
        startupFailure = frame;
        return;
      }
      notifications.push(frame);
      // A Host with no plugins and no Mods, whatever it is asked.
      if (frame.type === "host.request" && !child.stdin.writableEnded) {
        const output =
          frame.operation === "message.check"
            ? { text: frame.message.text, parts: frame.message.parts }
            : { plugins: null, revision: null };
        child.stdin.write(
          `${JSON.stringify({ type: "host.result", id: frame.id, success: true, output })}\n`,
        );
      }
    } catch {
      invalidLines.push(line);
      const error = new Error("The execution process emitted a non-JSON stdout line.");
      readyReject(error);
      for (const pending of waiting.values()) pending.reject(error);
      waiting.clear();
    }
  });
  child.once("error", readyReject);
  child.once("close", () => {
    const error = new Error(`Execution process closed: ${stderr}`, { cause: startupFailure });
    readyReject(error);
    for (const pending of waiting.values()) pending.reject(error);
    waiting.clear();
  });
  let nextId = 0;
  const request = (method: string, input: unknown = {}, requestId?: string) =>
    new Promise<AgentRuntimeResponse>((resolve, reject) => {
      const id = requestId ?? String(nextId++);
      waiting.set(id, { resolve, reject });
      child.stdin.write(`${JSON.stringify({ id, method, input })}\n`);
    });
  try {
    await ready;
  } catch (error) {
    child.kill("SIGKILL");
    throw error;
  }
  const waitForDiagnostic = (message: string) =>
    new Promise<void>((resolve, reject) => {
      if (stderr.includes(message)) {
        resolve();
        return;
      }
      const timeout = setTimeout(() => {
        child.stderr.off("data", inspect);
        reject(new Error(`Expected provider diagnostic was not emitted: ${stderr}`));
      }, 15_000);
      const inspect = () => {
        if (!stderr.includes(message)) return;
        clearTimeout(timeout);
        child.stderr.off("data", inspect);
        resolve();
      };
      child.stderr.on("data", inspect);
    });
  return {
    child,
    exit,
    request,
    invalidLines,
    notifications,
    waitForDiagnostic,
    close: async () => {
      child.stdin.end();
      return await exit;
    },
  };
}

it("exits cleanly after shutdown while the Host still holds stdin open", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "nodex-runtime-shutdown-"));
  const runtime = await startProcess(home);
  try {
    expect(await runtime.request("shutdown")).toMatchObject({ success: true });
    expect(await runtime.exit).toBe(0);
    expect(runtime.invalidLines).toEqual([]);
  } finally {
    if (runtime.child.exitCode === null && runtime.child.signalCode === null)
      runtime.child.kill("SIGKILL");
    await fs.rm(home, { recursive: true, force: true });
  }
});

it("stops cleanly and releases its home when the Host stops reading replies", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "nodex-runtime-host-lost-"));
  const runtime = await startProcess(home);
  try {
    // The Host's end of stdout closes first, as when the Host is killed mid-request.
    runtime.child.stdout.destroy();
    void runtime.request("runtime.identity").catch(() => undefined);
    expect(await runtime.exit).toBe(0);
    await expect(fs.stat(path.join(home, ".writer.lock", "owner.json"))).rejects.toThrow();
  } finally {
    if (runtime.child.exitCode === null && runtime.child.signalCode === null)
      runtime.child.kill("SIGKILL");
    await fs.rm(home, { recursive: true, force: true });
  }
});

// Closing its session is how ACP ends a turn, and Claude Code still counts one as running then.
it.each([
  { agent: "ACP", model: "model-a", ending: "asks it to stop" },
  { agent: "Claude Code", model: "claude-opus-5-5", ending: "goes away" },
])(
  "ends with $agent replies under way when the Host $ending, and continues them once reopened",
  async ({ agent, model, ending }) => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "nodex-runtime-replies-"));
    const log = path.join(home, "peer.jsonl");
    const release = path.join(home, "release");
    const peer = (name: string) => fileURLToPath(new URL(`./testing/${name}`, import.meta.url));
    const claude = path.join(home, "claude");
    await fs.writeFile(log, "");
    await fs.writeFile(
      claude,
      `#!/bin/sh\nexec "${process.execPath}" "${peer("claude-queued-peer.mjs")}" "$@"\n`,
      { mode: 0o700 },
    );
    const bootstrap: AgentRuntimeBootstrap = {
      type: "bootstrap",
      hostTools: [],
      hostSessionPlugins: true,
      providers: {
        agent: {
          ...(agent === "ACP"
            ? {
                driver: "acpRegistry",
                config: {
                  source: "local",
                  discovery: "explicit",
                  commandPath: process.execPath,
                  commandArgs: [peer("acp-queued-peer.mjs")],
                },
              }
            : {
                driver: "claudeAgent",
                config: { binaryPath: claude, homePath: path.join(home, "claude-home") },
              }),
          environment: [
            { name: "QUEUE_LOG", value: log, sensitive: false },
            { name: "QUEUE_RELEASE", value: release, sensitive: false },
          ],
        },
      },
    };
    const threads = ["thread:first", "thread:second"];
    let runtime = await startProcess(home, bootstrap);
    const dispatch = async (command: Record<string, unknown>) =>
      expect(
        await runtime.request("command.dispatch", {
          command: { createdBy: "user", creationSource: "web", ...command },
        }),
      ).toMatchObject({ success: true });
    const read = async (threadId: string) => {
      const snapshot = await runtime.request("thread.snapshot", { threadId });
      if (!snapshot.success) throw new Error(snapshot.error.message);
      const { projection } = snapshot.output as {
        readonly projection: {
          readonly runs: ReadonlyArray<{ readonly status: string }>;
          readonly turnItems: ReadonlyArray<{ readonly type: string }>;
        };
      };
      return {
        runs: projection.runs.map((run) => run.status),
        errors: projection.turnItems.filter((item) => item.type === "error"),
      };
    };
    try {
      await runtime.request("project.upsert", {
        id: "project:replies",
        title: "Replies",
        workspaceRoot: home,
      });
      for (const threadId of threads) {
        await dispatch({
          type: "thread.create",
          commandId: `create:${threadId}`,
          threadId,
          projectId: "project:replies",
          title: threadId,
          modelSelection: { instanceId: "agent", model },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        });
        await dispatch({
          type: "message.dispatch",
          commandId: `send:${threadId}`,
          threadId,
          messageId: `message:${threadId}`,
          text: "Work until I quit",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
        });
      }
      // The Agents took the messages and have not answered them.
      await expect
        .poll(async () => (await fs.readFile(log, "utf8")).split('"prompt":true').length - 1)
        .toBe(threads.length);

      const asked = () =>
        runtime.notifications.flatMap((frame) =>
          frame.type === "host.request" ? [frame.operation] : [],
        );
      expect(asked()).toContain("plugins.open");
      const askedBefore = asked().length;
      if (ending === "goes away") runtime.child.stdin.end();
      else expect(await runtime.request("shutdown")).toMatchObject({ success: true });
      expect(await runtime.exit).toBe(0);
      // Nobody answers a Runtime that is ending, so it would only wait.
      expect(asked().slice(askedBefore)).toEqual([]);

      await fs.writeFile(release, "");
      runtime = await startProcess(home, bootstrap);
      for (const threadId of threads)
        await expect
          .poll(() => read(threadId))
          .toEqual({ runs: ["cancelled", "completed"], errors: [] });
      expect(await runtime.close()).toBe(0);
    } finally {
      runtime.child.kill("SIGKILL");
      await runtime.exit;
      await fs.rm(home, { recursive: true, force: true });
    }
  },
);

it("cancels a utility request through stdin while keeping the Runtime and other requests alive", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "nodex-rewrite-cancel-"));
  const binary = path.join(home, "codex-fixture.mjs");
  const marker = path.join(home, "started.json");
  await fs.writeFile(
    binary,
    `#!${process.execPath}
import fs from 'node:fs';
if (process.argv[2] !== 'exec') process.exit(0);
for await (const _chunk of process.stdin) {}
fs.writeFileSync(${JSON.stringify(marker)}, JSON.stringify({ pid: process.pid }));
setInterval(() => {}, 1000);
`,
    { mode: 0o700 },
  );
  const runtime = await startProcess(home, {
    type: "bootstrap",
    providers: {
      codex: {
        driver: "codex",
        config: {
          enabled: true,
          binaryPath: binary,
          homePath: path.join(home, "codex-home"),
          setupMode: "existing",
        },
      },
    },
    hostTools: [],
  });
  let pid: number | undefined;
  try {
    const reply = runtime.request(
      "text.generate-structured",
      {
        cwd: home,
        prompt: "Rewrite selected text",
        modelSelection: { instanceId: "codex", model: "gpt-6-luna" },
        outputSchema: {
          type: "object",
          properties: { markdown: { type: "string" } },
          required: ["markdown"],
          additionalProperties: false,
        },
        timeoutMs: 60_000,
      },
      "rewrite",
    );
    await expect
      .poll(async () => fs.readFile(marker, "utf8").catch(() => ""), { timeout: 15_000 })
      .not.toBe("");
    pid = (JSON.parse(await fs.readFile(marker, "utf8")) as { pid: number }).pid;
    runtime.child.stdin.write(`${JSON.stringify({ type: "request.cancel", id: "rewrite" })}\n`);
    expect((await reply).success).toBe(false);
    await expect
      .poll(() => {
        try {
          process.kill(pid!, 0);
          return true;
        } catch {
          return false;
        }
      })
      .toBe(false);
    expect((await runtime.request("runtime.identity")).success).toBe(true);
    expect(await runtime.close()).toBe(0);
  } finally {
    runtime.child.kill("SIGKILL");
    await runtime.exit;
    if (pid) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {}
    }
    await fs.rm(home, { recursive: true, force: true });
  }
});

it("preserves actionable search cursor failures through real stdio", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "nodex-search-cursor-process-"));
  const runtime = await startProcess(home);
  try {
    expect(
      await runtime.request("sessions.search", { query: "history", cursor: "invalid-cursor" }),
    ).toMatchObject({
      success: false,
      error: { tag: "SessionSearchError", reason: "invalid_cursor" },
    });
    expect(runtime.invalidLines).toEqual([]);
    expect(await runtime.close()).toBe(0);
  } finally {
    runtime.child.kill("SIGKILL");
    await runtime.exit;
    await fs.rm(home, { recursive: true, force: true });
  }
});

it("isolates invalid provider declarations at bootstrap and during reconfiguration", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "nodex-provider-declarations-"));
  const provider = {
    driver: "acpRegistry",
    config: {
      source: "local",
      discovery: "explicit",
      commandPath: process.execPath,
      commandArgs: [fileURLToPath(new URL("./testing/acp-management-peer.mjs", import.meta.url))],
    },
    environment: [
      { name: "ACP_MANAGEMENT_LOG", value: path.join(home, "peer.jsonl"), sensitive: false },
    ],
  };
  const secret = "private-environment-fixture";
  let runtime: Awaited<ReturnType<typeof startProcess>> | undefined;
  try {
    const daemon = await startProcess(home, {
      type: "bootstrap",
      providers: {
        healthy: { ...provider, displayName: "Healthy" },
        rejected: {
          ...provider,
          displayName: "Rejected",
          environment: [{ name: "ProgramFiles(x86)", value: secret, sensitive: true }],
        },
        "1acp-uuid": { ...provider, displayName: "Invalid identity" },
        " healthy": { ...provider, displayName: "Conflicting identity" },
      },
    });
    runtime = daemon;
    await daemon.waitForDiagnostic("Dropped provider declaration with an invalid instance ID");
    const read = () => daemon.request("providers.read", { waitForChecks: false });
    const initial = await read();
    expect(initial).toMatchObject({
      success: true,
      output: expect.arrayContaining([
        expect.objectContaining({ instanceId: "healthy", enabled: true, displayName: "Healthy" }),
        expect.objectContaining({
          instanceId: "rejected",
          enabled: false,
          displayName: "Rejected",
          availability: "unavailable",
          unavailableReason: expect.stringMatching(/environment.*name/i),
        }),
      ]),
    });
    expect(initial.success && initial.output).toHaveLength(2);
    expect(JSON.stringify(initial)).not.toContain(secret);
    const connect = (instanceId: string) =>
      daemon.request("acp.connection.start", { instanceId, operationId: instanceId, cwd: home });
    expect((await connect("rejected")).success).toBe(false);
    expect((await connect("healthy")).success).toBe(true);
    await expect
      .poll(() => daemon.request("acp.operation.read", { operationId: "healthy" }))
      .toMatchObject({ success: true, output: { phase: "succeeded" } });

    expect(await daemon.request("providers.configure", { providers: [] })).toMatchObject({
      success: false,
    });
    expect(
      await daemon.request("providers.configure", {
        providers: {
          healthy: { ...provider, displayName: "Updated" },
          rejected: { ...provider, displayName: "   " },
          host_unavailable: {
            ...provider,
            enabled: true,
            source: "nodex",
            unavailable: { message: "Could not prepare this Agent." },
          },
        },
      }),
    ).toMatchObject({ success: true, output: { applied: true, deferredInstanceIds: [] } });
    await expect.poll(read).toMatchObject({
      success: true,
      output: expect.arrayContaining([
        expect.objectContaining({ instanceId: "healthy", enabled: true, displayName: "Updated" }),
        expect.objectContaining({
          instanceId: "rejected",
          enabled: false,
          availability: "unavailable",
          unavailableReason: expect.stringContaining("displayName"),
        }),
        expect.objectContaining({
          instanceId: "host_unavailable",
          enabled: false,
          availability: "unavailable",
          unavailableReason: "Could not prepare this Agent.",
        }),
      ]),
    });
    expect((await connect("host_unavailable")).success).toBe(false);

    expect(
      await daemon.request("providers.configure", {
        providers: {
          healthy: { ...provider, displayName: "Updated" },
          rejected: { ...provider, displayName: "Recovered" },
          host_unavailable: { ...provider, displayName: "Prepared" },
        },
      }),
    ).toMatchObject({ success: true, output: { applied: true, deferredInstanceIds: [] } });
    expect((await connect("rejected")).success).toBe(true);
    expect((await connect("host_unavailable")).success).toBe(true);
    expect(await daemon.close()).toBe(0);
    expect(daemon.invalidLines).toEqual([]);
  } finally {
    runtime?.child.kill("SIGKILL");
    await runtime?.exit;
    await fs.rm(home, { recursive: true, force: true });
  }
});

it("keeps provider refresh warnings after readiness off the JSON protocol stream", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "nodex-runtime-logging-"));
  const binary = path.join(home, "codex-fixture.mjs");
  await fs.writeFile(
    binary,
    `#!${process.execPath}
import readline from 'node:readline';
for await (const line of readline.createInterface({ input: process.stdin })) {
  const {id,method} = JSON.parse(line);
  if (id === undefined) continue;
  const result = method === 'initialize' ? { userAgent: 'codex-app-server/0.145.0', codexHome: process.env.CODEX_HOME, platformFamily: 'unix', platformOs: 'macos' }
    : method === 'account/read' ? { account: { type: 'chatgpt', email: 'fixture@example.com', planType: 'plus' }, requiresOpenaiAuth: false }
    : method === 'model/list' ? { data: [], nextCursor: null }
    : method === 'skills/list' ? { data: [] }
    : { rateLimits: null };
  process.stdout.write(JSON.stringify({id,result})+'\\n');
}
`,
    { mode: 0o700 },
  );
  const runtime = await startProcess(home);
  try {
    expect(
      (
        await runtime.request("providers.configure", {
          providers: {
            codex: {
              driver: "codex",
              config: { binaryPath: binary, homePath: path.join(home, "codex") },
            },
          },
        })
      ).success,
    ).toBe(true);
    const refreshed = await runtime.request("providers.read", { refresh: true });
    expect(refreshed.success).toBe(true);
    await runtime.waitForDiagnostic("Codex did not refresh its model catalog in time");
    expect((await runtime.request("runtime.identity")).success).toBe(true);
    expect(await runtime.close()).toBe(0);
    expect(runtime.invalidLines).toEqual([]);
  } finally {
    runtime.child.kill("SIGKILL");
    await runtime.exit;
    await fs.rm(home, { recursive: true, force: true });
  }
});

it("admits one physical writer, withdraws ownership on EOF, and takes over from a killed writer", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "nodex-writer-process-"));
  let runtime = await startProcess(home);
  try {
    const lock = path.join(home, ".writer.lock");
    const ownerPath = path.join(lock, "owner.json");
    const hasOwner = () =>
      fs.stat(ownerPath).then(
        () => true,
        () => false,
      );
    const firstOwner = JSON.parse(await fs.readFile(ownerPath, "utf8")) as { pid: number };
    expect(firstOwner.pid).toBe(runtime.child.pid);
    await expect(startProcess(home)).rejects.toMatchObject({
      message: expect.stringMatching(new RegExp(`pid ${firstOwner.pid}, started [0-9]{4}-`, "u")),
      cause: {
        type: "runtime-home-busy",
        pid: firstOwner.pid,
        startedAt: expect.stringMatching(/^[0-9]{4}-/u),
      },
    });
    expect(JSON.parse(await fs.readFile(ownerPath, "utf8"))).toEqual(firstOwner);
    expect((await runtime.request("runtime.identity")).success).toBe(true);
    expect(await runtime.close()).toBe(0);
    expect(await hasOwner()).toBe(false);
    runtime = await startProcess(home);
    const killedOwner = JSON.parse(await fs.readFile(ownerPath, "utf8")) as { pid: number };
    runtime.child.kill("SIGKILL");
    await runtime.exit;
    // The operating system released the killed writer's lock; only its description remains.
    expect(JSON.parse(await fs.readFile(ownerPath, "utf8"))).toEqual(killedOwner);
    runtime = await startProcess(home);
    const replacement = JSON.parse(await fs.readFile(ownerPath, "utf8")) as { pid: number };
    expect(replacement.pid).toBe(runtime.child.pid);
    expect(replacement.pid).not.toBe(killedOwner.pid);
    expect(await runtime.close()).toBe(0);
    expect(await hasOwner()).toBe(false);
  } finally {
    runtime.child.kill("SIGKILL");
    await runtime.exit;
    await fs.rm(home, { recursive: true, force: true });
  }
});

it("starts only from a stdin bootstrap whose provider instances stay out of the environment", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "nodex-runtime-bootstrap-"));
  const runtime = await startProcess(home, {
    type: "bootstrap",
    providers: {
      codex: {
        driver: "codex",
        enabled: false,
        environment: [{ name: "OPENAI_API_KEY", value: "bootstrap-secret", sensitive: true }],
        config: { binaryPath: path.join(home, "codex"), homePath: path.join(home, "codex-home") },
      },
    },
  });
  try {
    const providers = await runtime.request("providers.read");
    expect(providers.success).toBe(true);
    if (providers.success)
      expect(
        (providers.output as ReadonlyArray<{ readonly instanceId: string }>).map(
          (provider) => provider.instanceId,
        ),
      ).toContain("codex");
    expect(await runtime.close()).toBe(0);
  } finally {
    runtime.child.kill("SIGKILL");
    await runtime.exit;
    await fs.rm(home, { recursive: true, force: true });
  }
  const unconfigured = await fs.mkdtemp(path.join(os.tmpdir(), "nodex-runtime-no-bootstrap-"));
  try {
    const child = spawn(
      process.execPath,
      [
        "--import",
        "tsx",
        fileURLToPath(new URL("./entry.ts", import.meta.url)),
        "--home",
        unconfigured,
      ],
      { cwd: fileURLToPath(new URL("../..", import.meta.url)), stdio: ["pipe", "pipe", "pipe"] },
    );
    let stdout = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    const closed = new Promise<number | null>((resolve) => child.once("close", resolve));
    child.stdin.write(`${JSON.stringify({ id: "1", method: "runtime.identity", input: {} })}\n`);
    expect(await closed).toBe(1);
    expect(JSON.parse(stdout)).toEqual({ type: "startup-failed", reason: "bootstrap-rejected" });
  } finally {
    await fs.rm(unconfigured, { recursive: true, force: true });
  }
});

it("revokes readers and cancels queued observations with all request slots occupied", async () => {
  // Hold the reads at the admission boundary until both releases have answered.
  const release = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const reads = new Set<unknown>();
  const replies = new Map<string, AgentRuntimeResponse>();
  const host: RequestOrigin = {
    key: "host",
    reply: async (response) => {
      replies.set(response.id, response);
      if (replies.has("stop") && replies.has("revoke")) released.resolve();
    },
  };
  let queued = 0;
  const admission = makeRequestAdmission({
    start: (request) => ({
      result: reads.has(request) ? release.promise : Promise.resolve(null),
      cancel: undefined,
    }),
    closing: () => false,
    lost: async (error) => released.reject(error),
    report: (_, waiting) => {
      queued = waiting;
    },
  });

  try {
    // Stop at the first queued read, independent of the number of active slots.
    for (let index = 0; index < 128; index++) {
      const read = { id: String(index), method: "thread.snapshot" };
      reads.add(read);
      await admission.submit(read, host);
      if (queued > 0) break;
    }
    expect(queued).toBeGreaterThan(0);
    await admission.submit({ id: "watch", method: "events.observe", input: {} }, host);
    await admission.submit(
      { id: "stop", method: "events.unobserve", input: { subscriptionId: "watch" } },
      host,
    );
    await admission.submit(
      { id: "revoke", method: "readers.revoke", input: { grantId: "held" } },
      host,
    );
    await released.promise;
    expect(replies.get("stop")?.success).toBe(true);
    expect(replies.get("revoke")?.success).toBe(true);
    expect(replies.get("watch")).toMatchObject({
      success: false,
      error: { message: "Observation cancelled" },
    });
  } finally {
    release.resolve();
    await admission.settled();
  }
  expect(replies.get("watch")?.success).toBe(false);
});

/** Node's WebSocket accepts handshake headers, so a test can present a window's Origin. */
const HeaderWebSocket = WebSocket as unknown as new (
  url: string,
  init: { readonly headers: Readonly<Record<string, string>> },
) => WebSocket;

/** A window's reader connection, as a renderer opens it from its own origin. */
function openReader(url: string, origin = "app://-") {
  const socket = new HeaderWebSocket(url, { headers: { origin } });
  const frames: ReaderServerFrame[] = [];
  let arrived = () => {};
  socket.addEventListener("message", (event) => {
    frames.push(JSON.parse(String(event.data)) as ReaderServerFrame);
    arrived();
  });
  const opened = new Promise<void>((resolve) => socket.addEventListener("open", () => resolve()));
  const closed = new Promise<number>((resolve) =>
    socket.addEventListener("close", (event) => resolve(event.code)),
  );
  const until = async (predicate: (frame: ReaderServerFrame) => boolean) => {
    for (;;) {
      const found = frames.find(predicate);
      if (found) return found;
      await new Promise<void>((resolve) => {
        arrived = resolve;
      });
    }
  };
  const send = async (frame: unknown) => {
    await opened;
    socket.send(JSON.stringify(frame));
  };
  return { socket, frames, closed, until, send };
}

async function grantReader(
  runtime: Awaited<ReturnType<typeof startProcess>>,
  grantId: string,
  origin = "app://-",
) {
  const token = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const granted = await runtime.request("readers.grant", { grantId, tokenHash, origin });
  expect(granted).toMatchObject({ success: true });
  return { token, url: (granted as { readonly output: { readonly url: string } }).output.url };
}

const readerCount = async (runtime: Awaited<ReturnType<typeof startProcess>>) =>
  ((await runtime.request("readers.activity")) as { readonly output: { readonly open: number } })
    .output.open;

it("reads only for the window holding a grant, from its origin, until the Host revokes it", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "nodex-runtime-reader-grant-"));
  const runtime = await startProcess(home);
  const readers: ReturnType<typeof openReader>[] = [];
  const reader = (url: string, origin?: string) => {
    const opened = openReader(url, origin);
    readers.push(opened);
    return opened;
  };
  try {
    const identity = (await runtime.request("runtime.identity")) as {
      readonly output: { readonly runtimeId: string; readonly runtimeGeneration: string };
    };
    const { token, url } = await grantReader(runtime, "window:1");
    expect(url).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/reader$/);
    // Never presents a token, so the Runtime closes it once the hello window passes.
    const silent = reader(url);

    const requestFirst = reader(url);
    await requestFirst.send({
      type: "request",
      id: "early",
      method: "thread.snapshot",
      input: { threadId: "thread:any" },
    });
    const wrongToken = reader(url);
    await wrongToken.send({ type: "hello", token: randomBytes(32).toString("base64url") });
    const wrongOrigin = reader(url, "https://example.com");
    await wrongOrigin.send({ type: "hello", token });
    for (const refused of [requestFirst, wrongToken, wrongOrigin])
      expect(await refused.closed).toBe(READER_CLOSE.unauthorized);
    // A refused reader hears nothing, not even whether its request was readable.
    for (const refused of [requestFirst, wrongToken, wrongOrigin])
      expect(refused.frames).toEqual([]);

    const window = reader(url);
    await window.send({ type: "hello", token });
    expect(await window.until((frame) => frame.type === "welcome")).toEqual({
      type: "welcome",
      runtimeId: identity.output.runtimeId,
      runtimeGeneration: identity.output.runtimeGeneration,
    });
    await window.send({
      type: "request",
      id: "read",
      method: "thread.control",
      input: { threadId: "thread:absent" },
    });
    expect(
      await window.until((frame) => frame.type === "response" && frame.id === "read"),
    ).toMatchObject({ type: "response", id: "read" });
    // A window can ask for a new chat just before its Thread exists, and tells that apart from
    // a chat it may not read.
    for (const method of ["thread.snapshot", "thread.control"])
      await window.send({
        type: "request",
        id: method,
        method,
        input: { threadId: "thread:absent" },
      });
    for (const method of ["thread.snapshot", "thread.control"])
      expect(
        await window.until((frame) => frame.type === "response" && frame.id === method),
      ).toMatchObject({ success: false, error: { code: READER_THREAD_MISSING } });

    // Writes, Host-only methods and Host frames never reach dispatch from a window.
    for (const frame of [
      { type: "request", id: "write", method: "readers.grant", input: {} },
      { type: "request", id: "stop", method: "shutdown", input: {} },
      { type: "host.result", id: "host", success: true, output: null },
      { type: "request.cancel", id: "read" },
    ]) {
      const misuse = reader(url);
      await misuse.send({ type: "hello", token });
      await misuse.until((received) => received.type === "welcome");
      await misuse.send(frame);
      expect(await misuse.closed).toBe(READER_CLOSE.protocol);
      expect(misuse.frames.filter((received) => received.type === "response")).toEqual([]);
    }
    expect(await readerCount(runtime)).toBe(1);

    expect(await runtime.request("readers.revoke", { grantId: "window:1" })).toMatchObject({
      success: true,
      output: { revoked: true },
    });
    expect(await window.closed).toBe(READER_CLOSE.revoked);
    const revoked = reader(url);
    await revoked.send({ type: "hello", token });
    expect(await revoked.closed).toBe(READER_CLOSE.unauthorized);
    expect(await silent.closed).toBe(READER_CLOSE.unauthorized);
    expect(await readerCount(runtime)).toBe(0);
  } finally {
    for (const opened of readers) opened.socket.close();
    await runtime.close();
    await fs.rm(home, { recursive: true, force: true });
  }
});

it("delivers a reader's observations to that reader alone and keeps others when it closes", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "nodex-runtime-reader-observe-"));
  const runtime = await startProcess(home);
  const readers: ReturnType<typeof openReader>[] = [];
  const createThread = async (threadId: string) =>
    expect(
      await runtime.request("command.dispatch", {
        command: {
          type: "thread.create",
          commandId: `command:${threadId}`,
          threadId,
          projectId: "project:readers",
          title: threadId,
          modelSelection: { instanceId: "codex", model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        },
      }),
    ).toMatchObject({ success: true });
  const created = (threadId: string) => (frame: ReaderServerFrame) =>
    frame.type === "notification" &&
    frame.notification.type === "event" &&
    frame.notification.subscriptionId === "watch" &&
    frame.notification.event.event.threadId === threadId;
  const hostReceived = (threadId: string) =>
    runtime.notifications.filter(
      (notification) =>
        notification.type === "event" &&
        notification.subscriptionId === "watch" &&
        notification.event.event.threadId === threadId,
    ).length;
  try {
    await runtime.request("project.upsert", {
      id: "project:readers",
      title: "Readers",
      workspaceRoot: home,
    });
    // Two windows and the Host observe under the same subscription id.
    for (const grantId of ["window:a", "window:b"]) {
      const { token, url } = await grantReader(runtime, grantId);
      const opened = openReader(url);
      readers.push(opened);
      await opened.send({ type: "hello", token });
      await opened.send({
        type: "request",
        id: "watch",
        method: "events.observe",
        input: { eventTypes: ["thread.created"] },
      });
      expect(
        await opened.until((frame) => frame.type === "response" && frame.id === "watch"),
      ).toMatchObject({ success: true, output: { subscribed: true, subscriptionId: "watch" } });
    }
    expect(
      await runtime.request("events.observe", { eventTypes: ["thread.created"] }, "watch"),
    ).toMatchObject({ success: true });
    const [first, second] = readers as [
      ReturnType<typeof openReader>,
      ReturnType<typeof openReader>,
    ];

    await createThread("thread:one");
    await first.until(created("thread:one"));
    await second.until(created("thread:one"));
    await expect.poll(() => hostReceived("thread:one")).toBe(1);

    first.socket.close();
    await first.closed;
    await expect.poll(() => readerCount(runtime)).toBe(1);
    await createThread("thread:two");
    await second.until(created("thread:two"));
    await expect.poll(() => hostReceived("thread:two")).toBe(1);
    for (const reader of readers)
      expect(reader.frames.filter((frame) => frame.type === "notification")).toHaveLength(
        reader === first ? 1 : 2,
      );
    expect(hostReceived("thread:one")).toBe(1);
  } finally {
    for (const opened of readers) opened.socket.close();
    await runtime.close();
    await fs.rm(home, { recursive: true, force: true });
  }
});
