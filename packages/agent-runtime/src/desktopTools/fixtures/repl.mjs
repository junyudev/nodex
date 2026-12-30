import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const modern = "2026-07-28";
const elicitations = new Map();
let nextElicitation = 0;
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
const isModern = (params) => params?._meta?.["io.modelcontextprotocol/protocolVersion"] === modern;
const trace = (entry) => appendFileSync(process.argv[2], JSON.stringify({ pid: process.pid, ...entry }) + "\n");

// Model a REPL and kernel that ignore stdin EOF, including while the REPL is idle.
const kernel = process.argv[3] === "lifetime"
  ? spawn(process.execPath, ["-e", 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)'], { stdio: "ignore" })
  : undefined;
if (kernel) process.on("SIGTERM", () => {});
trace({ event: "started", kernelPid: kernel?.pid });

// Each lease has a kernel, and a legacy client, which has no leases, has the one named "".
const leases = new Set([""]);
const kernels = new Map();
let nextKernel = 0;
const kernelOf = (lease) => {
  if (!kernels.has(lease)) kernels.set(lease, `${process.pid}-${nextKernel++}`);
  return kernels.get(lease);
};

// Like the signed REPL, run one call at a time, whichever lease it belongs to.
const queue = [];
const runNext = () => queue[0]?.run();
const enqueue = (entry) => {
  queue.push(entry);
  if (queue.length === 1) runNext();
};
const settle = (entry, message) => {
  const index = queue.indexOf(entry);
  if (index < 0) return;
  clearTimeout(entry.timer);
  queue.splice(index, 1);
  if (message) send({ id: entry.id, ...message });
  if (index === 0) runNext();
};

const success = (value, surface = { kind: "browserUse", backend: "iab" }) => ({
  result: {
    resultType: "complete",
    content: [{ type: "text", text: "fixture" }, { type: "image", data: "AAAA", mimeType: "image/png" }],
    structuredContent: value,
    _meta: { "codex/toolSurface": surface },
  },
});

const elicitation = (code, params, key) => ({
  message: "Allow fixture access?",
  requestedSchema: code === "elicit-required"
    ? { type: "object", properties: { name: { type: "string" } }, required: ["name"] }
    : { type: "object", properties: {} },
  _meta: {
    ...params._meta,
    progressToken: key + 1000,
    codex_approval_kind: "mcp_tool_call",
    persist: ["session"],
    ...(code === "elicit-strict" ? { codex_strict_auto_review: true } : {}),
    ...(code === "elicit-foreign" ? { callId: "foreign" } : {}),
    ...(code === "elicit-other-turn"
      ? { "x-codex-turn-metadata": { ...params._meta["x-codex-turn-metadata"], turn_id: "retired" } }
      : {}),
  },
});

const execute = (entry, params, lease) => {
  const { name } = params;
  const code = params.arguments?.code;
  trace({ event: name, arguments: name === "turn_ended" ? params.arguments : undefined, code });
  if (code === "scratch") return settle(entry, success({ tmpDir: tmpdir() }));
  if (code === "crash") process.exit(1);
  const sandboxCwd = params._meta?.["codex/sandbox-state"]?.sandboxCwd;
  const context = {
    meta: params._meta ?? {},
    pid: process.pid,
    kernel: name === "js" ? kernelOf(lease) : undefined,
    cwd: sandboxCwd ? fileURLToPath(sandboxCwd) : process.cwd(),
  };
  if (code === "long" || code === "slow") {
    entry.running = true;
    // "slow" finishes by itself unless it is cancelled first; "long" only ends by cancellation.
    if (code === "slow") entry.timer = setTimeout(() => {
      trace({ event: "finished" });
      settle(entry, success(context));
    }, 300);
    send({ method: "notifications/progress", params: { progressToken: params._meta.progressToken, progress: 1 } });
    return;
  }
  if (typeof code === "string" && code.startsWith("elicit")) {
    const key = nextElicitation++;
    if (isModern(params)) {
      // The call keeps its place at the head of the queue until it is sent again with an answer.
      entry.requestState = `state-${key}`;
      return send({ id: entry.id, result: {
        resultType: "input_required",
        requestState: entry.requestState,
        inputRequests: { approval: { method: "elicitation/create", params: elicitation(code, params, key) } },
      } });
    }
    elicitations.set(key, entry);
    send({ id: key, method: "elicitation/create", params: elicitation(code, params, key) });
    if (code === "elicit-cancel") {
      send({ method: "notifications/cancelled", params: { requestId: key } });
      settle(entry, success({ reply: { action: "cancel" } }));
    }
    return;
  }
  const surface = code === "browser-surface"
    ? { kind: "browserUse", backend: "iab", browserId: "fixture-browser", openTabIds: ["1"], currentUrl: "http://example.test/private" }
    : code === "computer-surface" ? { kind: "computerUse", extra: "private" } : undefined;
  settle(entry, success(context, surface));
};

createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params, result: reply } = JSON.parse(line);
  const result = (value) => send({ id, result: { resultType: "complete", ...value } });
  if (reply && elicitations.has(id)) {
    settle(elicitations.get(id), success({ reply }));
    elicitations.delete(id);
    return;
  }
  const server = { capabilities: { tools: {} }, instructions: "fixture instructions" };
  const serverInfo = { name: "fixture", version: "2" };
  if (method === "initialize") send({ id, result: { ...server, protocolVersion: params.protocolVersion, serverInfo } });
  if (method === "server/discover") {
    result({ ...server, supportedVersions: [modern], ttlMs: 0, cacheScope: "private", _meta: { "io.modelcontextprotocol/serverInfo": serverInfo } });
  }
  const { leaseId } = params ?? {};
  if (method === "codex/connection/open") {
    leases.add(leaseId);
    send({ id, result: {} });
  }
  if (method === "codex/connection/release") {
    leases.delete(leaseId);
    kernels.delete(leaseId);
    for (const entry of queue.filter(({ lease }) => lease === leaseId))
      settle(entry, { error: { code: -32602, message: "node_repl lease was released" } });
    send({ id, result: {} });
  }
  if (method === "tools/list") {
    result({ ttlMs: 0, cacheScope: "private", tools: ["js", "js_reset", "js_add_node_module_dir", "turn_ended", "another_hidden"].map((name) => ({
      name, inputSchema: { type: "object" }, annotations: { readOnlyHint: true },
      _meta: name === "turn_ended" || name === "another_hidden" ? { ui: { visibility: [] } } : {},
    })) });
  }
  if (method === "notifications/cancelled") {
    const entry = queue.find((candidate) => candidate.id === params.requestId);
    if (!entry) return;
    if (entry.running) {
      kernels.delete(entry.lease);
      trace({ event: "cancelled" });
    }
    settle(entry, isModern(params) ? undefined : {
      result: { content: [{ type: "text", text: "js execution cancelled; kernel reset" }], isError: true },
    });
  }
  if (method !== "tools/call") return;
  const lease = params._meta?.["codex/connectionLease"] ?? "";
  if (!leases.has(lease) || (isModern(params) && !lease))
    return send({ id, error: { code: -32602, message: "unknown node_repl lease" } });
  if (isModern(params) && !params._meta["x-codex-turn-metadata"]?.thread_id)
    return send({ id, error: { code: -32602, message: "a shared node_repl call requires a thread ID" } });
  const asking = params.requestState && queue.find(({ requestState }) => requestState === params.requestState);
  if (asking) {
    asking.id = id;
    return settle(asking, success({ reply: params.inputResponses.approval, kernel: kernelOf(lease) }));
  }
  const entry = { id, lease };
  if (params.name === "js_reset") {
    kernels.delete(lease);
    for (const waiting of queue.filter((entry) => entry.lease === lease && entry.requestState)) settle(waiting);
    trace({ event: "js_reset" });
    return send({ id, ...success({}) });
  }
  entry.run = () => execute(entry, params, lease);
  enqueue(entry);
});
