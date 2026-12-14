// @effect-diagnostics nodeBuiltinImport:off
import { execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as readline from "node:readline";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import type { AgentRuntimeBootstrap } from "./Bootstrap.ts";
import type { AgentRuntimeResponse } from "./Interface.ts";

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
      const frame = JSON.parse(line) as AgentRuntimeResponse | { readonly type: string };
      if ("type" in frame && frame.type === "ready") {
        readyResolve();
        return;
      }
      if ("type" in frame && frame.type === "runtime-home-busy") startupFailure = frame;
      if ("id" in frame) {
        waiting.get(frame.id)?.resolve(frame);
        waiting.delete(frame.id);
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

it.skipIf(process.platform === "win32")(
  "replies to an observation cancelled while queued behind active requests",
  async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "nodex-queued-observer-"));
    const fifo = path.join(home, "held-attachment");
    execFileSync("mkfifo", [fifo]);
    const runtime = await startProcess(home);
    const held = Array.from({ length: 32 }, (_, index) =>
      runtime.request("attachments.import", {
        threadId: `thread-${index}`,
        messageId: `message-${index}`,
        attachments: [{ name: "held.txt", mimeType: "text/plain", sizeBytes: 1, source: fifo }],
      }),
    );
    let reply: AgentRuntimeResponse | undefined;
    const observing = runtime.request("events.observe", {}, "queued-observation");
    void observing.then(
      (response) => {
        reply = response;
      },
      () => {},
    );
    try {
      expect(
        await runtime.request("events.unobserve", { subscriptionId: "queued-observation" }),
      ).toMatchObject({ success: true, output: { unsubscribed: true } });
      expect(reply).toMatchObject({ id: "queued-observation", success: false });
    } finally {
      // Opening both ends releases the filesystem reads without starting any Agent processes.
      const release = await fs.open(fifo, "r+");
      try {
        await Promise.all(held);
      } finally {
        await release.close();
      }
      await runtime.close();
      await fs.rm(home, { recursive: true, force: true });
    }
  },
);
