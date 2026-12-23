#!/usr/bin/env node
// Native protocol peer for an owned Electron scenario. Delegation uses the real MCP HTTP boundary.
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import readline from "node:readline";
import { execFile } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import {
  SCRIPTED_CLAUDE_CODE_VERSION,
  SCRIPTED_CODEX_VERSION,
} from "./scripted-agent-versions.mjs";
import {
  answerClaudePrintRequest,
  claudeInitializeAcknowledgements,
} from "./scripted-claude-code.mjs";

const kind = path.basename(process.argv[1]).startsWith("claude") ? "claude" : "codex";
const codexVersion = process.env.NODEX_FAKE_CODEX_APP_SERVER_VERSION ?? SCRIPTED_CODEX_VERSION;
if (process.argv.includes("--version")) {
  console.log(
    kind === "claude"
      ? `${SCRIPTED_CLAUDE_CODE_VERSION} (Claude Code)`
      : `codex-cli ${codexVersion}`,
  );
  process.exit(0);
}
const home =
  process.env.NODEX_TEST_CROSS_PROVIDER_HOME ??
  path.resolve(path.dirname(process.argv[1]), "../../../..");
if (!home) throw new Error("The native peer requires its owned fixture home");
const record = (event) =>
  fs.appendFileSync(path.join(home, "native.jsonl"), `${JSON.stringify({ kind, ...event })}\n`);
const emit = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const argument = (name) => {
  const inline = process.argv.find((arg) => arg.startsWith(`${name}=`));
  if (inline !== undefined) return inline.slice(name.length + 1);
  const index = process.argv.indexOf(name);
  return index < 0 ? undefined : process.argv[index + 1];
};
const load = () => {
  try {
    return JSON.parse(fs.readFileSync(path.join(home, "codex-state.json"), "utf8"));
  } catch {
    return { threads: {} };
  }
};
let state = load();
const persist = () => {
  const target = path.join(home, "codex-state.json");
  fs.writeFileSync(`${target}.${process.pid}.tmp`, JSON.stringify(state));
  fs.renameSync(`${target}.${process.pid}.tmp`, target);
};
// Like the real server, a config override may name a nested table or a dotted path.
const configValue = (config, key) => {
  if (config && Object.hasOwn(config, key)) return config[key];
  return key.split(".").reduce((value, part) => value?.[part], config ?? undefined);
};
const servers = new Map();
/**
 * Input queued into each turn this server runs, read by that turn before it finishes: steered
 * text, or a tool output with the item Codex records when the turn consumes it.
 */
const steered = new Map();
const mcpProfiles = new WeakMap();
const config = Object.fromEntries(
  [
    "model",
    "review_model",
    "model_context_window",
    "model_auto_compact_token_limit",
    "model_auto_compact_token_limit_scope",
    "model_provider",
    "approval_policy",
    "approvals_reviewer",
    "sandbox_mode",
    "sandbox_workspace_write",
    "forced_chatgpt_workspace_id",
    "forced_login_method",
    "web_search",
    "tools",
    "instructions",
    "developer_instructions",
    "compact_prompt",
    "model_reasoning_effort",
    "model_reasoning_summary",
    "model_verbosity",
    "service_tier",
    "analytics",
    "apps",
    "browser_use",
    "computer_use",
    "desktop",
  ].map((key) => [key, null]),
);
const nativeSessionId = argument("--resume") ?? argument("--session-id") ?? randomUUID();
let claudeServer;
let claudeRunning = false;
let claudeHooks = {};
const hookRequests = new Map();
const plan = () =>
  fs.existsSync(path.join(home, "plan.json"))
    ? JSON.parse(fs.readFileSync(path.join(home, "plan.json"), "utf8"))
    : {};
const passkeys = () => plan().scenario === "passkeys";
const workflow = () => plan().scenario === "workflow";
const fleet = () => plan().scenario === "fleet";
const fleetRuns = new Map();
const opusFixture = () => passkeys() || workflow() || fleet();
const docsWorkflow = path.basename(process.argv[1]) === "claude-docs";
let workflowRun;
if (
  fleet() &&
  (kind === "claude" ? argument("--output-format") === "json" : process.argv.includes("exec"))
) {
  let prompt = "";
  for await (const chunk of process.stdin) prompt += chunk;
  const chat = plan().chats.find(({ title }) => prompt.includes(title));
  if (!chat) process.exit(1);
  const result = { title: chat.title };
  if (kind === "claude")
    emit([
      { type: "system", subtype: "init", model: argument("--model") },
      { type: "result", structured_output: result },
    ]);
  else fs.writeFileSync(argument("--output-last-message"), JSON.stringify(result));
  process.exit(0);
}
if (kind === "claude" && opusFixture() && argument("--output-format") === "json") {
  // The title generator uses Claude's one-shot JSON contract, not stream-json.
  for await (const _chunk of process.stdin) {
    /* consume the utility prompt */
  }
  emit([
    { type: "system", subtype: "init", model: argument("--model") },
    {
      type: "result",
      structured_output: workflow()
        ? docsWorkflow
          ? { title: "Docs refresh", description: "Refresh Lumen’s onboarding instructions." }
          : { title: "Release readiness", description: "Audit Lumen’s release readiness." }
        : { title: "Passkey sign-in", description: "Add passkey sign-in to Lumen." },
    },
  ]);
  process.exit(0);
}
// A scenario titles its own chats above; every other one-shot request gets the shared answer.
if (kind === "claude" && answerClaudePrintRequest()) process.exit(0);
if (
  kind === "codex" &&
  ["team-host", "mobile-gateway"].includes(plan().scenario) &&
  process.argv.includes("exec")
) {
  for await (const _chunk of process.stdin) {
  }
  fs.writeFileSync(
    argument("--output-last-message"),
    JSON.stringify({
      title: plan().scenario === "mobile-gateway" ? "Phone work" : "Host runner task",
    }),
  );
  process.exit(0);
}
let model = argument("--model") ?? (opusFixture() ? "claude-opus-5-5" : "claude-sonnet-5-5");
const notify = (method, params) => emit({ method, params });
const nativeThread = (id, cwd) => ({
  id,
  cwd,
  name: null,
  preview: "Native fixture",
  ephemeral: false,
  modelProvider: "openai",
  environments: null,
  model: null,
  reasoningEffort: null,
  extra: null,
  sessionId: id,
  forkedFromId: null,
  parentThreadId: null,
  section: null,
  sectionEnteredAt: null,
  projectId: null,
  historyMode: "paginated",
  recencyAt: Math.floor(Date.now() / 1000),
  originator: null,
  canAcceptDirectInput: true,
  threadSource: "user",
  agentNickname: null,
  agentRole: null,
  gitInfo: null,
  daybreakEnabled: null,
  createdAt: Math.floor(Date.now() / 1000),
  updatedAt: Math.floor(Date.now() / 1000),
  source: { custom: "nodex-e2e" },
  status: { type: "idle" },
  path: null,
  turns: [],
  cliVersion: codexVersion,
  forkedFromId: null,
});
const nativeTurn = (id, status = "inProgress", items = []) => ({
  id,
  rootTurnId: null,
  status,
  items,
  itemsView: "full",
  error: null,
  startedAt: Math.floor(Date.now() / 1000),
  completedAt: null,
  durationMs: null,
});

const threadResponse = (thread, selectedModel) => ({
  thread,
  model: selectedModel ?? (passkeys() || fleet() ? "gpt-6.1-sol" : "gpt-5.5"),
  modelProvider: "openai",
  serviceTier: null,
  cwd: thread.cwd,
  runtimeWorkspaceRoots: [thread.cwd],
  instructionSources: [],
  approvalPolicy: "never",
  approvalsReviewer: "user",
  sandbox: { type: "dangerFullAccess" },
  activePermissionProfile: null,
  reasoningEffort: "medium",
  multiAgentMode: "explicitRequestOnly",
  initialTurnsPage: null,
  turnsBackwardsCursor: null,
  itemsBackwardsCursor: null,
});

async function invokeClaudeHook(event, name, args, callId) {
  const callbacks = claudeHooks[event]?.flatMap((entry) => entry.hookCallbackIds ?? []) ?? [];
  let updated = args;
  for (const callbackId of callbacks) {
    const requestId = randomUUID();
    const response = await new Promise((resolve) => {
      hookRequests.set(requestId, resolve);
      emit({
        type: "control_request",
        request_id: requestId,
        request: {
          subtype: "hook_callback",
          callback_id: callbackId,
          tool_use_id: callId,
          input: {
            hook_event_name: event,
            session_id: nativeSessionId,
            cwd: process.cwd(),
            tool_name: `mcp__nodex_app__${name}`,
            tool_input: updated,
            tool_use_id: callId,
          },
        },
      });
    });
    if (response.hookSpecificOutput?.permissionDecision === "deny")
      throw new Error(response.hookSpecificOutput.permissionDecisionReason);
    updated = response.hookSpecificOutput?.updatedInput ?? updated;
  }
  return updated;
}

async function callTool(server, name, args, native) {
  if (!server?.url) throw new Error("Execution MCP registration is missing");
  let profile = mcpProfiles.get(server);
  if (!profile) {
    const initialize = await fetch(server.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(server.headers ?? server.http_headers),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: randomUUID(),
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "nodex-native-fixture", version: "1" },
        },
      }),
    });
    await initialize.text();
    profile = initialize.headers.get("mcp-session-id");
    if (!initialize.ok || !profile)
      throw new Error("MCP initialization did not establish its native session");
    mcpProfiles.set(server, profile);
    await fetch(server.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "mcp-session-id": profile,
        ...(server.headers ?? server.http_headers),
      },
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    });
  }
  const callId = randomUUID();
  const item = {
    type: "mcpToolCall",
    id: callId,
    server: "nodex_app",
    tool: name,
    status: "inProgress",
    arguments: args,
    appContext: null,
    mcpAppUi: null,
    pluginId: null,
    readOnlyHint: null,
    result: null,
    error: null,
    durationMs: null,
  };
  if (kind === "codex") notify("item/started", { ...native, item, startedAtMs: Date.now() });
  else args = await invokeClaudeHook("PreToolUse", name, args, callId);
  let response;
  let json;
  try {
    response = await fetch(server.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "mcp-session-id": profile,
        ...(server.headers ?? server.http_headers),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: callId,
        method: "tools/call",
        params: {
          name,
          arguments: args,
          ...(kind === "codex"
            ? {
                _meta: {
                  callId,
                  threadId: native.threadId,
                  "x-codex-turn-metadata": { turn_id: native.turnId, root_turn_id: native.turnId },
                },
              }
            : {}),
        },
      }),
    });
    const body = await response.text();
    json = body.trim().startsWith("{")
      ? JSON.parse(body)
      : body
          .split("\n")
          .filter((line) => line.startsWith("data: "))
          .map((line) => JSON.parse(line.slice(6)))
          .find((value) => value.result || value.error);
  } finally {
    // Like Codex, the completed call carries what the tool returned.
    const result = json?.result;
    if (kind === "codex")
      notify("item/completed", {
        ...native,
        item: {
          ...item,
          status: result && !result.isError ? "completed" : "failed",
          result: result
            ? {
                content: result.content ?? [],
                structuredContent: result.structuredContent ?? null,
                _meta: null,
              }
            : null,
        },
        completedAtMs: Date.now(),
      });
    else await invokeClaudeHook("PostToolUse", name, args, callId);
    // The request that follows the call carries what was queued into the turn meanwhile.
    if (kind === "codex") consumeQueued(native.threadId, native.turnId);
  }
  if (!response.ok || !json || json.error || json.result?.isError)
    throw new Error(
      `Execution tool failed: ${response.status} ${JSON.stringify(json?.error ?? json?.result)}`,
    );
  const result = json.result.structuredContent;
  record({ event: "tool.result", name, result });
  return result;
}

function claudeAssistant(content) {
  emit({
    type: "assistant",
    session_id: nativeSessionId,
    uuid: randomUUID(),
    parent_tool_use_id: null,
    message: {
      id: randomUUID(),
      role: "assistant",
      model,
      content,
      usage: { input_tokens: 12, output_tokens: 5 },
    },
  });
}
async function say(text) {
  // Stream native deltas as well as the SDK's completed assistant message.
  emit({
    type: "stream_event",
    session_id: nativeSessionId,
    uuid: randomUUID(),
    parent_tool_use_id: null,
    event: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  });
  for (const chunk of text.match(/.{1,45}/gu) ?? []) {
    emit({
      type: "stream_event",
      session_id: nativeSessionId,
      uuid: randomUUID(),
      parent_tool_use_id: null,
      event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: chunk } },
    });
    if (plan().clock !== "manual") await delay(60);
  }
  emit({
    type: "stream_event",
    session_id: nativeSessionId,
    uuid: randomUUID(),
    parent_tool_use_id: null,
    event: { type: "content_block_stop", index: 0 },
  });
  claudeAssistant([{ type: "text", text }]);
}
function claudeActivity(name, input, output) {
  const id = randomUUID();
  claudeAssistant([{ type: "tool_use", id, name, input }]);
  claudeToolResult(id, output);
}
function claudeToolResult(id, output, structuredOutput) {
  emit({
    type: "user",
    session_id: nativeSessionId,
    uuid: randomUUID(),
    parent_tool_use_id: null,
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: output }] },
    ...(structuredOutput === undefined ? {} : { tool_use_result: structuredOutput }),
  });
}
function codexActivity(native, item) {
  state = load();
  state.threads[native.threadId].turns.find((turn) => turn.id === native.turnId).items.push(item);
  persist();
  notify("item/started", {
    ...native,
    item: { ...item, status: "inProgress" },
    startedAtMs: Date.now(),
  });
  notify("item/completed", { ...native, item, completedAtMs: Date.now() });
}
async function answerPasskeys(prompt, server, native) {
  const recipe = plan();
  if (kind === "codex") {
    const child = recipe.children.find(
      (entry) => entry.task === prompt || entry.followUp?.task === prompt,
    );
    if (!child) return "Release notes updated with the passkey rollout plan.";
    const work = child.task === prompt ? child : child.followUp;
    // One app-server process serves Threads in different working directories.
    const workspace = load().threads[native.threadId].cwd;
    const source = fs.readFileSync(path.join(workspace, "README.md"), "utf8");
    codexActivity(native, {
      type: "commandExecution",
      id: randomUUID(),
      command: "cat README.md",
      cwd: workspace,
      status: "completed",
      commandActions: [
        {
          type: "read",
          command: "cat README.md",
          name: "README.md",
          path: path.join(workspace, "README.md"),
        },
      ],
      aggregatedOutput: source,
      exitCode: 0,
      durationMs: 1,
      processId: null,
    });
    record({ event: "child.ready", key: work.key, ...native });
    const started = Date.now();
    while (
      recipe.clock === "manual"
        ? !fs.existsSync(path.join(home, "gates", work.key))
        : Date.now() - started < work.durationMs
    ) {
      await delay(25);
      state = load();
      if (
        state.threads[native.threadId].turns.find((turn) => turn.id === native.turnId)?.status !==
        "inProgress"
      )
        return;
    }
    const target = path.join(workspace, work.file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, `# ${child.title}\n\n${work.summary}\n`);
    codexActivity(native, {
      type: "fileChange",
      id: randomUUID(),
      status: "completed",
      changes: [{ path: target, kind: { type: "add" }, diff: `+${work.summary}` }],
    });
    if (work.fail) throw new Error(work.summary);
    return work.summary;
  }
  const marker = path.join(home, `parent-${recipe.parentSession}.json`);
  const finishedTaskIds = [...prompt.matchAll(/^Delegated task (\S+) (?:\(|\[|reached )/gmu)].map(
    ([, taskId]) => taskId,
  );
  if (finishedTaskIds.length > 0 && fs.existsSync(marker)) {
    const progress = JSON.parse(fs.readFileSync(marker, "utf8"));
    const { followUpTargetTaskId, taskIds } = progress;
    // The lead's own step comes first, then one per child.
    const returned = finishedTaskIds.filter((taskId) => taskIds.includes(taskId));
    progress.returned = [...new Set([...(progress.returned ?? []), ...returned])];
    // Each child's step finishes with its task, and opens again with a follow-up.
    let followUpSent = false;
    for (const taskId of finishedTaskIds) {
      const result = await callTool(server, "task_status", { taskId });
      if (returned.includes(taskId) && result.status !== "completed")
        progress.failed = [...(progress.failed ?? []), taskId];
      if (taskId !== followUpTargetTaskId || result.status !== "completed") continue;
      const followUp = recipe.children.find((entry) => entry.followUp).followUp;
      await callTool(server, "task_send", {
        taskId,
        message: followUp.task,
        idempotencyKey: `lumen:${taskId}:${followUp.key}`,
      });
      followUpSent = true;
    }
    fs.writeFileSync(marker, JSON.stringify(progress));
    if (progress.returned.length === taskIds.length && !followUpSent) {
      // It covers the failed work itself, and the end of this reply finishes its last step.
      const covered = (progress.failed ?? []).map((taskId) => taskIds.indexOf(taskId) + 2);
      await callTool(server, "update_steps", { done: covered });
      return "Passkey sign-in works end to end. The fixture browser has no WebAuthn authenticator, so I covered sign-in with a virtual one.";
    }
    return "I've reviewed the delegated result and will fold it into the passkey rollout.";
  }
  if (fs.existsSync(marker))
    return "The passkey work is underway; I'll keep the rollout coordinated.";
  fs.writeFileSync(marker, "{}");
  // Public Session reads expose the canonical execution identity after the first live prompt.
  const current = await callTool(server, "read_session", { sessionId: recipe.parentSession });
  const parentThreadId = current.threadId ?? current.execution?.threadId;
  if (parentThreadId)
    fs.writeFileSync(
      path.join(home, "scenario-manifest.json"),
      JSON.stringify(
        {
          ...recipe.manifest,
          entityIdsByKey: { ...recipe.manifest.entityIdsByKey, parentThread: parentThreadId },
        },
        null,
        2,
      ),
    );
  await say(
    "I'll build the sign-in UI and the session flow myself and hand the rest out in parallel.",
  );
  await callTool(server, "update_steps", {
    goal: recipe.goal,
    steps: [recipe.ownStep, ...recipe.children.map((child) => child.step), recipe.lastStep],
  });
  await callTool(server, "list_agent_models", {});
  const progress = { taskIds: [] };
  for (const child of recipe.children) {
    const result = await callTool(server, "delegate_task", {
      task: child.task,
      title: child.title,
      target: child.target,
      mode: "async",
      idempotencyKey: `lumen:${nativeSessionId}:${child.key}`,
    });
    progress.taskIds.push(result.taskId);
    if (child.followUp) progress.followUpTargetTaskId = result.taskId;
    fs.writeFileSync(marker, JSON.stringify(progress));
    record({
      event: "child.delegated",
      key: child.key,
      title: child.title,
      taskId: result.taskId,
      childThreadId: result.childThreadId,
    });
  }
  await callTool(server, "update_steps", {
    tasks: progress.taskIds.map((taskId, index) => ({ step: index + 2, taskId })),
  });
  await say(
    "The route, migration, documentation, and test work are running independently. I'll send the rollout details to Release notes.",
  );
  await callTool(server, "send_message_to_session", {
    sessionId: recipe.releaseNotesSession,
    providerInstanceId: "codex",
    model: "gpt-6.1-sol",
    prompt:
      "Passkey sign-in is in progress for Lumen. Draft release notes covering setup and recovery; password sign-in remains available during rollout.",
    idempotencyKey: `lumen:${nativeSessionId}:release-notes`,
  });
  const readme = fs.readFileSync(path.join(process.cwd(), "README.md"), "utf8");
  claudeActivity("Read", { file_path: path.join(process.cwd(), "README.md") }, readme);
  for (const file of ["app/sign-in/README.md", "app/session/README.md"]) {
    const target = path.join(process.cwd(), file);
    const content = "# Lumen passkey sign-in\n\nKeep password fallback available during rollout.\n";
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
    claudeActivity("Write", { file_path: target, content }, "File written.");
  }
  await callTool(server, "update_steps", { done: [1] });
  return "The sign-in UI and session flow are ready for review. The delegated work will report here as it finishes.";
}

const hostQuestions = new Map();
function emitAsyncQuestion(native, prefix, text, options) {
  const questionItem = {
    type: "agentMessage",
    id: `${prefix}-question:${native.turnId}`,
    text,
    phase: "commentary",
    delivery: "async",
    memoryCitation: null,
    questions: [{ title: text, options }],
  };
  state = load();
  state.threads[native.threadId].turns
    .find((turn) => turn.id === native.turnId)
    .items.push(questionItem);
  persist();
  notify("item/started", { ...native, item: questionItem, startedAtMs: Date.now() });
  notify("item/completed", { ...native, item: questionItem, completedAtMs: Date.now() });
}

/** A 4×4 PNG a host tool returns, for a Member's desktop to read back through the host. */
const HOST_SCREENSHOT_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR4nGPQzrkJRwzEcQBLchcBrdrRDQAAAABJRU5ErkJggg==";

async function answerHosted(prompt, server, native) {
  const recipe = plan();
  const marker = path.join(home, `host-work-${native.threadId}`);
  if (fs.existsSync(marker) && prompt.includes("Show the host screenshot")) {
    codexActivity(native, {
      type: "mcpToolCall",
      id: randomUUID(),
      server: "host_fixture",
      tool: "screenshot",
      status: "completed",
      arguments: {},
      appContext: null,
      mcpAppUi: null,
      pluginId: null,
      readOnlyHint: null,
      result: {
        content: [{ type: "image", data: HOST_SCREENSHOT_PNG, mimeType: "image/png" }],
        structuredContent: null,
        _meta: null,
      },
      error: null,
      durationMs: 1,
    });
    return "Here is the host screenshot.";
  }
  if (fs.existsSync(marker)) {
    if (prompt.includes("<send_user_message_question_reply>"))
      return finishHostedAnswer(prompt, server, native);
    if (prompt.includes("Finish hosted work after the refused reply"))
      return reportHostedWork(server, native);
    return "Host received your reply.";
  }
  if (!prompt.startsWith("# ") || !prompt.includes(`Page ID: ${recipe.pageId}`))
    return "The hosted chat is ready.";
  fs.writeFileSync(marker, recipe.pageId);
  const shellEnvironment = { ...process.env, CODEX_THREAD_ID: native.threadId };
  for (let index = 0; index < process.argv.length - 1; index++) {
    if (process.argv[index] !== "-c") continue;
    const value = process.argv[index + 1];
    const override = /^shell_environment_policy\.set\.([^=]+)=(.*)$/u.exec(value);
    if (override) shellEnvironment[override[1]] = JSON.parse(override[2]);
    if (value.startsWith("shell_environment_policy.set={")) {
      for (const pair of value.matchAll(/("(?:[^"\\]|\\.)*")=("(?:[^"\\]|\\.)*")/gu))
        shellEnvironment[JSON.parse(pair[1])] = JSON.parse(pair[2]);
    }
  }
  const shell = (command) =>
    new Promise((resolve) => {
      execFile(
        "/bin/sh",
        ["-c", command],
        {
          cwd: load().threads[native.threadId].cwd,
          env: shellEnvironment,
          encoding: "utf8",
          timeout: 10_000,
        },
        (error, stdout, stderr) => resolve({ status: error ? 1 : 0, stdout, stderr }),
      );
    });
  const location = await shell("pwd; git branch --show-current");
  const privatePaths = await shell(
    'test -z "${NODEX_CORE_HOME-}" && test -z "${NODEX_HOST_CORE_AUTH-}" && ! test -r "${NODEX_CORE_HOME}/core.auth" && ! test -r "${NODEX_HOME}/run/core/core.auth"',
  );
  const context = await shell("nodex --json context");
  const admin = await shell("nodex --json serve status --home /unavailable-private-core");
  record({
    event: "host.security",
    secretsAbsent: privatePaths.status === 0,
    contentAvailable: context.status === 0,
    adminRefused: admin.status !== 0,
    adminMessage: admin.stdout || admin.stderr,
    contextMessage: context.status === 0 ? "available" : context.stdout || context.stderr,
  });
  if (privatePaths.status !== 0 || context.status !== 0 || admin.status === 0)
    throw new Error("Host Agent shell security contract failed");
  const observed = await callTool(server, "read_session", {}, native);
  record({ event: "host.session", sessionId: observed.sessionId });
  record({
    event: "host.work",
    ...native,
    cwd: load().threads[native.threadId].cwd,
    shell: location,
  });
  if (recipe.questionMode === "blocking") {
    const requestId = `host-question:${native.turnId}`;
    const response = await new Promise((resolve) => {
      hostQuestions.set(requestId, resolve);
      emit({
        id: requestId,
        method: "item/tool/requestUserInput",
        params: {
          ...native,
          itemId: requestId,
          isBlocking: true,
          autoResolutionMs: null,
          questions: [
            {
              id: "scope",
              header: "Scope",
              question: "Which scope should the host use?",
              isOther: false,
              isSecret: false,
              options: [
                { label: "Project", description: "Use this Project" },
                { label: "Library", description: "Use the Library" },
              ],
            },
          ],
        },
      });
    });
    return finishHostedAnswer(JSON.stringify(response), server, native);
  }
  emitAsyncQuestion(native, "host", "Which scope should the host use?", ["Project", "Library"]);
  record({ event: "host.question", ...native });
  return "The host is waiting for your scope choice.";
}

function finishHostedAnswer(response, server, native) {
  record({ event: "host.answer", ...native, response });
  return reportHostedWork(server, native);
}

async function reportHostedWork(server, native) {
  const pageId = fs.readFileSync(path.join(home, `host-work-${native.threadId}`), "utf8");
  fs.writeFileSync(
    path.join(load().threads[native.threadId].cwd, "host-result.txt"),
    "Host work verified.\n",
  );
  await callTool(
    server,
    "report_work",
    {
      pageId,
      outcome: "ready",
      summary: "Host work verified after the member answered.",
    },
    native,
  );
  return "Host work is ready. The member answered the question.";
}

async function answerMobile(prompt, server, native) {
  if (prompt.includes("JSON data:\n")) {
    const { request, messages } = JSON.parse(prompt.split("JSON data:\n")[1]);
    record({
      event: "mobile.routing",
      requestId: request.request_id,
      bodies: messages.map((message) => message.body),
    });
    while (!fs.existsSync(path.join(home, `${request.request_id}.answer`))) await delay(25);
    await callTool(
      server,
      "inbox_suggest",
      {
        request_id: request.request_id,
        generation: request.generation,
        titles: [],
        suggestions: messages.map((message) => ({
          explicit_request: false,
          page_ids: [message.page_id],
          kind: "note",
          action: "keep",
          project_id: null,
          session_id: null,
          prompt: null,
          additions: [],
          skills: [],
          chat_instance_id: null,
          chat_model: null,
          chat_effort: null,
          summary: "Keep this reference",
          rationale: null,
        })),
      },
      native,
    );
    return "The reference is ready to keep.";
  }
  if (!prompt.includes("<send_user_message_question_reply>")) {
    if (!prompt.includes(`Page ID: ${plan().pageId}`)) return "The phone chat is ready.";
    emitAsyncQuestion(native, "mobile", "Which scope should the phone use?", [
      "Project",
      "Library",
    ]);
    record({ event: "mobile.question", ...native });
    return "The phone's work is waiting for your scope choice.";
  }
  record({ event: "mobile.answer", ...native, response: prompt });
  await callTool(
    server,
    "report_work",
    {
      pageId: plan().pageId,
      outcome: "ready",
      summary: "Phone answered the question; work is ready.",
    },
    native,
  );
  return "The phone's work is ready.";
}

async function answer(prompt, server, native) {
  if (plan().scenario === "mobile-gateway") return await answerMobile(prompt, server, native);
  if (plan().scenario === "team-host") return await answerHosted(prompt, server, native);
  if (passkeys()) return await answerPasskeys(prompt, server, native);
  const recipe = plan();
  const delegation = recipe[prompt];
  if (typeof delegation?.reply === "string") return delegation.reply;
  if (!delegation) {
    // One finished task or a batch of siblings that finished before the parent woke.
    const finishedTaskIds = [...prompt.matchAll(/^Delegated task (\S+)/gmu)].map(
      (match) => match[1],
    );
    if (finishedTaskIds.length > 0) {
      const summaries = [];
      for (const taskId of finishedTaskIds) {
        const result = await callTool(server, "task_status", { taskId }, native);
        if (result.status !== "completed" || typeof result.summary !== "string")
          throw new Error(
            `Delegated completion has no completed result: ${JSON.stringify(result)}`,
          );
        record({ event: "task.result-read", taskId: result.taskId, summary: result.summary });
        summaries.push(result.summary);
      }
      return summaries.length === 1
        ? `${kind === "claude" ? "Claude" : "Codex"} received async ${summaries[0]}`
        : `${kind === "claude" ? "Claude" : "Codex"} received ${summaries.length} async results`;
    }
    if (prompt === "Follow up after async completion") return "Codex follow-up complete";
    return `${kind === "claude" ? "Claude" : "Codex"} child report`;
  }
  if (delegation.createSession) {
    const created = await callTool(server, "create_session", delegation.createSession, native);
    record({ event: "session.created", sessionId: created.sessionId, threadId: created.threadId });
    return `${kind === "claude" ? "Claude" : "Codex"} started ${delegation.createSession.title}`;
  }
  record({ event: "delegate.started", prompt });
  await callTool(server, "list_agent_models", {}, native);
  if (delegation.fanout) {
    const taskIds = [];
    for (let index = 1; index <= delegation.fanout; index++) {
      const task = `${delegation.task} ${index}`;
      const result = await callTool(
        server,
        "delegate_task",
        {
          task,
          title: task,
          target: delegation.target,
          mode: "async",
          timeoutMs: 30_000,
          idempotencyKey: `fixture:${nativeSessionId}:${prompt}:${index}`,
        },
        native,
      );
      taskIds.push(result.taskId);
    }
    record({ event: "fanout.delegated", taskIds });
    return `${kind === "claude" ? "Claude" : "Codex"} delegated ${taskIds.length} async children`;
  }
  const input = {
    task: delegation.task,
    title: delegation.task,
    target: delegation.target,
    mode: delegation.mode ?? "wait",
    timeoutMs: delegation.timeoutMs ?? 30_000,
    idempotencyKey: `fixture:${nativeSessionId}:${prompt}`,
  };
  const result = await callTool(server, "delegate_task", input, native);
  if (delegation.mode !== "async") {
    const retried = await callTool(server, "delegate_task", input, native);
    if (retried.taskId !== result.taskId)
      throw new Error("A delegation retry changed its task identity");
  }
  if (delegation.mode === "async") return "Codex delegated async child";
  return `${kind === "claude" ? "Claude" : "Codex"} received ${result.summary ?? result.status}`;
}

/** The text of a standalone tool output, as the model reads it. */
/** A picture arrives inline or as a file on the machine this Agent runs on. */
const pictureDigest = ({ url, path: file }) => {
  const inline = /^data:[^;,]+;base64,(.+)$/u.exec(url ?? "")?.[1];
  const bytes = inline
    ? Buffer.from(inline, "base64")
    : file && fs.existsSync(file)
      ? fs.readFileSync(file)
      : null;
  return bytes && createHash("sha256").update(bytes).digest("hex");
};
const toolOutputText = (output) =>
  typeof output === "string"
    ? output
    : output
        .filter((part) => part.type === "input_text")
        .map((part) => part.text)
        .join("\n");

/** Like Codex, records a tool output in the turn that consumes it, before its next request. */
function consumeToolOutput(threadId, turnId, item) {
  state = load();
  const turn = state.threads[threadId]?.turns.find((value) => value.id === turnId);
  if (turn?.status !== "inProgress") return;
  turn.items.push(item);
  persist();
  notify("item/started", { threadId, turnId, item, startedAtMs: Date.now() });
  notify("item/completed", { threadId, turnId, item, completedAtMs: Date.now() });
}

/** Like Codex, a turn takes every tool output queued into it before its next request. */
function consumeQueued(threadId, turnId) {
  for (const entry of steered.get(turnId) ?? [])
    if (entry.item && !entry.consumed) {
      entry.consumed = true;
      consumeToolOutput(threadId, turnId, entry.item);
    }
}

/** Takes the next input queued into a turn, as the text the turn answers. */
function takeQueued(threadId, turnId) {
  consumeQueued(threadId, turnId);
  return steered.get(turnId)?.shift()?.text;
}

function finishCodex(threadId, turnId, status, text) {
  // A turn that completes has consumed every output queued into it.
  if (status === "completed") consumeQueued(threadId, turnId);
  state = load();
  const thread = state.threads[threadId];
  const turn = thread?.turns.find((value) => value.id === turnId);
  if (!turn || turn.status !== "inProgress") return;
  steered.delete(turnId);
  const texts = (Array.isArray(text) ? text : [text]).filter(Boolean);
  for (const [index, value] of texts.entries()) {
    const phase = index === texts.length - 1 ? "final_answer" : "commentary";
    const item = {
      type: "agentMessage",
      id: randomUUID(),
      text: value,
      phase,
      delivery: null,
      memoryCitation: null,
      questions: null,
    };
    turn.items.push(item);
    notify("item/started", { threadId, turnId, item, startedAtMs: Date.now() });
    notify("item/completed", { threadId, turnId, item, completedAtMs: Date.now() });
  }
  turn.status = status;
  if (status === "failed")
    turn.error = { message: String(text), codexErrorInfo: null, additionalDetails: null };
  turn.completedAt = Math.floor(Date.now() / 1000);
  persist();
  notify("turn/completed", { threadId, turn });
  notify("thread/status/changed", { threadId, status: { type: "idle" } });
}
function claudeResult(text, interrupted = false) {
  if (!claudeRunning) return;
  claudeRunning = false;
  if (text)
    emit({
      type: "assistant",
      session_id: nativeSessionId,
      uuid: randomUUID(),
      parent_tool_use_id: null,
      message: {
        id: randomUUID(),
        role: "assistant",
        model,
        content: [{ type: "text", text }],
        usage: { input_tokens: 12, output_tokens: 5 },
      },
    });
  emit({
    type: "result",
    subtype: "success",
    session_id: nativeSessionId,
    uuid: randomUUID(),
    is_error: false,
    result: text ?? (interrupted ? "Stopped" : ""),
    duration_ms: 20,
    duration_api_ms: 20,
    num_turns: 1,
    stop_reason: interrupted ? null : "end_turn",
    total_cost_usd: 0,
    usage: {},
    modelUsage: {},
    permission_denials: [],
  });
}

async function fleetTurn(prompt, server, native) {
  const { runFleetTurn } = await import("./agents-fleet-peer.mjs");
  await runFleetTurn(plan(), prompt, {
    home,
    configDir: process.env.CLAUDE_CONFIG_DIR,
    sessionId: nativeSessionId,
    native,
    emit,
    assistant: claudeAssistant,
    toolResult: claudeToolResult,
    record,
    runs: fleetRuns,
    call: (name, args) => callTool(server, name, args, native),
    say: (text) =>
      native
        ? codexActivity(native, {
            type: "agentMessage",
            id: randomUUID(),
            text,
            phase: "commentary",
            delivery: null,
            memoryCitation: null,
            questions: null,
          })
        : say(text),
    finish: (text) =>
      native ? finishCodex(native.threadId, native.turnId, "completed", text) : claudeResult(text),
    approval: () => {
      const id = randomUUID();
      hostQuestions.set(id, () =>
        finishCodex(native.threadId, native.turnId, "completed", "Index rebuild request resolved."),
      );
      emit({
        id,
        method: "item/commandExecution/requestApproval",
        params: {
          ...native,
          kind: "command",
          itemId: randomUUID(),
          startedAtMs: Date.now(),
          environmentId: "local",
          command: "pnpm index:rebuild --target staging",
          cwd: process.cwd(),
          reason: "Rebuild the staging search index from the latest snapshot?",
          commandActions: [],
          availableDecisions: ["accept", "decline", "cancel"],
        },
      });
    },
    // The to-do list a turn keeps, as each harness reports it.
    plan: (steps) =>
      native
        ? notify("turn/plan/updated", {
            ...native,
            explanation: null,
            plan: steps.map(([step, status]) => ({
              step,
              status: status === "running" ? "inProgress" : status,
            })),
          })
        : claudeActivity(
            "TodoWrite",
            {
              todos: steps.map(([content, status]) => ({
                content,
                status: status === "running" ? "in_progress" : status,
                activeForm: content,
              })),
            },
            "Todos have been modified successfully.",
          ),
    think: (markdown) =>
      native
        ? codexActivity(native, {
            type: "reasoning",
            id: randomUUID(),
            summary: [markdown],
            content: [],
          })
        : claudeAssistant([{ type: "thinking", thinking: markdown, signature: "" }]),
    // A command that is still running while the turn stays open.
    start: (command) =>
      native
        ? notify("item/started", {
            ...native,
            item: {
              type: "commandExecution",
              id: randomUUID(),
              command,
              cwd: process.cwd(),
              status: "inProgress",
              commandActions: [],
              aggregatedOutput: null,
              exitCode: null,
              durationMs: null,
              processId: null,
            },
            startedAtMs: Date.now(),
          })
        : claudeAssistant([
            {
              type: "tool_use",
              id: randomUUID(),
              name: "Bash",
              input: { command, description: command },
            },
          ]),
  });
}

async function handleCodex(message) {
  const { id, method } = message;
  const params = message.params ?? {};
  if (id === undefined) return;
  record({ event: "request", method, threadId: params.threadId ?? null });
  const reply = (result) => emit({ id, result });
  switch (method) {
    case "initialize":
      reply({
        userAgent: `codex-app-server/${codexVersion}`,
        codexHome: process.env.CODEX_HOME,
        platformFamily: "unix",
        platformOs: "macos",
      });
      return;
    case "getAuthStatus":
      reply({
        authMethod: "chatgpt",
        authToken: params.includeToken
          ? `fixture.${Buffer.from(JSON.stringify({ exp: 4102444800, "https://api.openai.com/auth": { chatgpt_account_id: "native-scenario", user_id: "native-user" } })).toString("base64url")}.unsigned`
          : null,
        requiresOpenaiAuth: false,
      });
      return;
    case "account/read":
      reply({
        account: {
          type: "chatgpt",
          workspaceName: null,
          email: "runtime@nodex.invalid",
          planType: "plus",
        },
        requiresOpenaiAuth: false,
      });
      return;
    case "account/rateLimits/read":
      reply({
        ordinaryUsageAllowed: true,
        rateLimits: {
          limitId: "codex",
          limitName: "Codex",
          normalModelSlug: "gpt-5.5",
          primary: null,
          secondary: null,
          credits: null,
          individualLimit: null,
          spendControlReached: false,
          planType: "plus",
          rateLimitReachedType: null,
        },
        rateLimitsByLimitId: null,
        rateLimitResetCredits: null,
        accountId: null,
        rateLimitUpsell: null,
      });
      return;
    case "model/list":
      reply({
        data: [
          {
            id: passkeys() || fleet() ? "gpt-6.1-sol" : "gpt-5.5",
            model: passkeys() || fleet() ? "gpt-6.1-sol" : "gpt-5.5",
            displayName: passkeys() || fleet() ? "GPT-6.1 Sol" : "GPT-5.5",
            description: "Native fixture",
            hidden: false,
            upgrade: null,
            upgradeInfo: null,
            availabilityNux: null,
            modelSpecialty: null,
            supportsPersonality: false,
            multiAgentVersion: null,
            additionalSpeedTiers: [],
            serviceTiers: [],
            defaultServiceTier: null,
            availableAccessPrograms: null,
            supportedReasoningEfforts: [
              { reasoningEffort: "medium", description: "Balanced" },
              { reasoningEffort: "high", description: "High" },
              { reasoningEffort: "xhigh", description: "Extra High" },
            ],
            defaultReasoningEffort: "medium",
            inputModalities: ["text", "image", "audio"],
            isDefault: true,
          },
        ],
        nextCursor: null,
      });
      return;
    case "skills/list":
      reply({ data: [] });
      return;
    case "plugin/installed":
      reply({ marketplaces: [], marketplaceLoadErrors: [] });
      return;
    case "plugin/list":
      reply({ marketplaces: [], marketplaceLoadErrors: [], featuredPluginIds: [] });
      return;
    case "hooks/list":
      reply({ data: [] });
      return;
    case "collaborationMode/list":
      reply({ data: [] });
      return;
    case "mcpServerStatus/list":
      reply({ data: [], nextCursor: null });
      return;
    case "experimentalFeature/list":
      reply({ data: [], nextCursor: null });
      return;
    case "configRequirements/read":
      reply({ requirements: null, supportsIndependentSpeedModes: null });
      return;
    case "config/read":
      reply({ config, origins: {}, layers: [] });
      return;
    case "thread/list":
      reply({ data: [], nextCursor: null });
      return;
    case "threadSection/list":
      reply({ data: [], nextCursor: null });
      return;
    case "thread/start": {
      const threadId = randomUUID();
      state = load();
      const thread = {
        ...nativeThread(threadId, params.cwd),
        ephemeral: params.ephemeral === true,
        turns: [],
      };
      state.threads[threadId] = thread;
      persist();
      servers.set(threadId, configValue(params.config, "mcp_servers.nodex_app"));
      reply(threadResponse(thread, params.model));
      return;
    }
    case "thread/resume": {
      state = load();
      const thread = state.threads[params.threadId];
      if (!thread) {
        emit({ id, error: { code: -32001, message: "Thread missing" } });
        return;
      }
      // A metadata-only rejoin carries no configuration and leaves the loaded thread's alone.
      const resumedServer = configValue(params.config, "mcp_servers.nodex_app");
      if (resumedServer !== undefined) servers.set(thread.id, resumedServer);
      reply(threadResponse(thread, params.model));
      return;
    }
    case "thread/backgroundTerminals/list":
      reply({ data: [], nextCursor: null });
      return;
    case "thread/read": {
      state = load();
      reply({ thread: state.threads[params.threadId] });
      return;
    }
    case "thread/revert": {
      // An edited message rewinds the thread to the turns before the one it opened.
      state = load();
      const thread = state.threads[params.threadId];
      const before = thread?.turns.findIndex((turn) => turn.id === params.beforeTurnId) ?? -1;
      if (!thread || before < 0) {
        emit({ id, error: { code: -32001, message: "Turn missing" } });
        return;
      }
      thread.turns = thread.turns.slice(0, before);
      persist();
      record({ event: "revert", threadId: thread.id, beforeTurnId: params.beforeTurnId });
      reply({
        thread: { ...thread, turns: [] },
        turnsBackwardsCursor: null,
        itemsBackwardsCursor: null,
      });
      return;
    }
    case "thread/turns/list": {
      state = load();
      const turns = state.threads[params.threadId]?.turns ?? [];
      const ordered = params.sortDirection === "asc" ? turns : turns.toReversed();
      const offset = Number(params.cursor ?? 0);
      const limit = params.limit ?? 20;
      const data = ordered.slice(offset, offset + limit).map((turn) => ({
        ...turn,
        items: params.itemsView === "notLoaded" ? [] : turn.items,
        itemsView: params.itemsView ?? "full",
      }));
      reply({
        data,
        nextCursor: offset + data.length < ordered.length ? String(offset + data.length) : null,
        backwardsCursor: offset > 0 ? String(Math.max(0, offset - limit)) : null,
      });
      return;
    }
    case "thread/fork": {
      // A native fork copies the source history through its last turn into a new thread.
      state = load();
      const source = state.threads[params.threadId];
      if (!source) {
        emit({ id, error: { code: -32001, message: "Thread missing" } });
        return;
      }
      const last =
        params.lastTurnId === undefined
          ? source.turns.length
          : source.turns.findIndex((turn) => turn.id === params.lastTurnId) + 1;
      const threadId = randomUUID();
      const thread = {
        ...nativeThread(threadId, params.cwd ?? source.cwd),
        ephemeral: params.ephemeral === true,
        forkedFromId: source.id,
        turns: source.turns.slice(0, last),
        injectedItems: source.injectedItems ?? [],
      };
      state.threads[threadId] = thread;
      persist();
      servers.set(threadId, configValue(params.config, "mcp_servers.nodex_app"));
      record({ event: "fork", sourceThreadId: source.id, threadId });
      reply(threadResponse(thread, params.model));
      return;
    }
    case "turn/start": {
      const turnId = randomUUID();
      const toolOutput = params.toolOutput ?? null;
      if (toolOutput && (params.input?.length ?? 0) > 0) {
        emit({
          id,
          error: { code: -32600, message: "`toolOutput` cannot be combined with nonempty `input`" },
        });
        return;
      }
      const parts = toolOutput
        ? [toolOutputText(toolOutput.output)]
        : (params.input ?? []).filter((value) => value.type === "text").map((value) => value.text);
      const prompt = parts.join("\n");
      const outputItem = toolOutput && {
        type: "functionCallOutput",
        id: `fco_${randomUUID()}`,
        name: toolOutput.name,
        namespace: toolOutput.namespace ?? null,
        output: toolOutput.output,
      };
      const outputSource = toolOutput && {
        name: toolOutput.name,
        namespace: toolOutput.namespace ?? null,
      };
      state = load();
      // Like Codex, a tool output joins the regular turn this server is running, which
      // consumes it before its next request; the response names that turn.
      const joined =
        outputItem &&
        state.threads[params.threadId]?.turns.findLast(
          (value) => value.status === "inProgress" && steered.has(value.id),
        );
      if (joined) {
        record({
          event: "steer",
          threadId: params.threadId,
          turnId: joined.id,
          text: prompt,
          toolOutput: outputSource,
        });
        steered.get(joined.id).push({ text: prompt, item: outputItem, consumed: false });
        reply({ turn: joined });
        return;
      }
      if (plan().scenario === "team-host" && prompt.includes("Refuse this hosted reply")) {
        record({ event: "host.refused", threadId: params.threadId });
        emit({
          id,
          error: {
            code: -32600,
            message: "The host fixture refused this reply before native acceptance",
          },
        });
        return;
      }
      const priorItems = [
        ...(state.threads[params.threadId].injectedItems ?? []),
        ...state.threads[params.threadId].turns.flatMap((entry) => entry.items),
      ];
      // An idle thread starts a turn with the tool output in place of a user message.
      const turn = nativeTurn(
        turnId,
        "inProgress",
        outputItem
          ? []
          : [
              {
                type: "userMessage",
                id: randomUUID(),
                clientId: params.clientUserMessageId ?? null,
                content: params.input ?? [],
              },
            ],
      );
      state.threads[params.threadId].turns.push(turn);
      persist();
      steered.set(turnId, []);
      reply({ turn });
      notify("turn/started", { threadId: params.threadId, turn });
      if (outputItem) consumeToolOutput(params.threadId, turnId, outputItem);
      // Pictures arrive beside the text; the record keeps what this Agent can read of each one.
      const inputs = (params.input ?? [])
        .filter((value) => value.type !== "text")
        .map((value) => ({ type: value.type, sha256: pictureDigest(value) }));
      record({
        event: "prompt",
        threadId: params.threadId,
        turnId,
        prompt,
        priorItems,
        inputs,
        ...(outputSource ? { toolOutput: outputSource } : {}),
      });
      const heldPrompt = process.env.NODEX_TEST_NATIVE_HOLD_PROMPT;
      const releaseFile = process.env.NODEX_TEST_NATIVE_RELEASE_FILE;
      if (
        heldPrompt &&
        releaseFile &&
        parts.some(
          (text) =>
            (text.split("\n\nUser message:\n").at(-1) ?? text).split("\n", 1)[0] === heldPrompt,
        )
      ) {
        record({ event: "response.held", prompt: heldPrompt });
        while (!fs.existsSync(releaseFile)) await delay(25);
      }
      if (prompt.startsWith("Hold child")) return;
      if (prompt.startsWith("Hold async")) {
        const timer = setInterval(() => {
          if (!fs.existsSync(path.join(home, "async-release"))) return;
          clearInterval(timer);
          finishCodex(params.threadId, turnId, "completed", "Codex child report");
        }, 25);
        return;
      }
      const native = { threadId: params.threadId, turnId };
      if (fleet()) return fleetTurn(prompt, servers.get(params.threadId), native);
      const texts = [await answer(prompt, servers.get(params.threadId), native)];
      // Like Codex, the turn answers what was queued into it before it finishes.
      for (
        let next = takeQueued(params.threadId, turnId);
        next !== undefined;
        next = takeQueued(params.threadId, turnId)
      )
        texts.push(await answer(next, servers.get(params.threadId), native));
      finishCodex(params.threadId, turnId, "completed", texts);
      return;
    }
    case "turn/steer": {
      // A steer joins the active turn as one more user message, as Codex reports it.
      state = load();
      const active = state.threads[params.threadId]?.turns.find(
        (value) => value.id === params.expectedTurnId,
      );
      if (active?.status !== "inProgress") {
        emit({
          id,
          error: { code: -32600, message: "expectedTurnId does not match an active turn" },
        });
        return;
      }
      const text =
        params.input
          ?.filter((value) => value.type === "text")
          .map((value) => value.text)
          .join("\n") ?? "";
      record({ event: "steer", threadId: params.threadId, turnId: params.expectedTurnId, text });
      steered.set(params.expectedTurnId, [
        ...(steered.get(params.expectedTurnId) ?? []),
        { text, item: null },
      ]);
      reply({ turnId: params.expectedTurnId });
      const item = {
        type: "userMessage",
        id: randomUUID(),
        clientId: params.clientUserMessageId ?? null,
        content: params.input ?? [],
      };
      notify("item/started", {
        threadId: params.threadId,
        turnId: params.expectedTurnId,
        item,
        startedAtMs: Date.now(),
      });
      notify("item/completed", {
        threadId: params.threadId,
        turnId: params.expectedTurnId,
        item,
        completedAtMs: Date.now(),
      });
      return;
    }
    case "turn/interrupt":
      reply({});
      finishCodex(params.threadId, params.turnId, "interrupted");
      return;
    case "thread/unsubscribe": {
      state = load();
      if (state.threads[params.threadId]?.ephemeral) {
        delete state.threads[params.threadId];
        servers.delete(params.threadId);
        persist();
        record({ event: "ephemeral.removed", threadId: params.threadId });
      }
      reply({ status: "unsubscribed" });
      return;
    }
    // History another Agent produced joins the model-visible thread before the next turn.
    case "thread/inject_items": {
      state = load();
      const thread = state.threads[params.threadId];
      thread.injectedItems = [...(thread.injectedItems ?? []), ...params.items];
      persist();
      record({ event: "inject", threadId: params.threadId, items: params.items });
      reply({});
      return;
    }
    default:
      reply({});
  }
}

async function handleClaude(message) {
  if (message.type === "control_response") {
    const waiting = hookRequests.get(message.response.request_id);
    hookRequests.delete(message.response.request_id);
    waiting?.(message.response.response ?? {});
    return;
  }
  if (message.type === "control_request") {
    const request = message.request;
    record({ event: "control", subtype: request.subtype, nativeSessionId });
    if (request.subtype === "apply_flag_settings" && typeof request.settings?.model === "string")
      model = request.settings.model;
    if (request.subtype === "set_model" && typeof request.model === "string") model = request.model;
    const response =
      request.subtype === "initialize"
        ? {
            ...claudeInitializeAcknowledgements(request),
            agents: [],
            commands: [],
            models: [
              {
                value: opusFixture() ? "claude-opus-5-5" : "sonnet",
                resolvedModel: opusFixture() ? "claude-opus-5-5" : "claude-sonnet-5-5",
                displayName: opusFixture() ? "Claude Opus 5.5" : "Sonnet",
                description: "Native fixture",
                supportsEffort: true,
                supportedEffortLevels: ["medium", "high"],
              },
            ],
            account: {
              email: "runtime@nodex.invalid",
              subscriptionType: "pro",
              tokenSource: "oauth",
            },
          }
        : request.subtype === "mcp_set_servers"
          ? { added: Object.keys(request.servers ?? {}), removed: [], errors: {} }
          : request.subtype === "get_settings"
            ? { applied: { model } }
            : request.subtype === "get_usage"
              ? {
                  session: {},
                  subscription_type: "pro",
                  rate_limits_available: false,
                  behaviors: null,
                }
              : {};
    if (request.subtype === "initialize") {
      claudeHooks = request.hooks ?? {};
      // Claude Code reads the session's MCP servers from initialize at startup.
      claudeServer = request.mcpServers?.nodex_app ?? claudeServer;
    }
    if (request.subtype === "mcp_set_servers") claudeServer = request.servers?.nodex_app;
    emit({
      type: "control_response",
      response: { subtype: "success", request_id: message.request_id, response },
    });
    if (request.subtype === "stop_task") fleetRuns.get(request.task_id)?.stop();
    if (request.subtype === "stop_task" && request.task_id === workflowRun?.taskId) {
      workflowRun.stop();
    }
    if (request.subtype === "interrupt") claudeResult(null, true);
    return;
  }
  if (message.type !== "user") return;
  const prompt =
    typeof message.message.content === "string"
      ? message.message.content
      : message.message.content
          .filter((value) => value.type === "text")
          .map((value) => value.text)
          .join("\n");
  record({ event: "prompt", prompt, nativeSessionId, resumed: argument("--resume") !== undefined });
  claudeRunning = true;
  emit({
    type: "system",
    subtype: "init",
    session_id: nativeSessionId,
    uuid: randomUUID(),
    cwd: process.cwd(),
    tools: [],
    mcp_servers: [],
    model,
    permissionMode: "bypassPermissions",
    slash_commands: [],
    agents: [],
    skills: [],
    plugins: [],
    apiKeySource: "none",
    claude_code_version: SCRIPTED_CLAUDE_CODE_VERSION,
    output_style: "default",
    fast_mode_state: "off",
  });
  if (fleet()) return fleetTurn(prompt, claudeServer);
  if (workflow()) {
    // The coordinator can continue after the lead's result and receive stop_task on the same stream.
    if (workflowRun || argument("--resume") !== undefined) {
      claudeResult("The workflow’s findings are in Subagents.");
      return;
    }
    const { createWorkflowRun } = await import("./claude-workflow-peer.mjs");
    workflowRun = createWorkflowRun({
      home,
      configDir: process.env.CLAUDE_CONFIG_DIR,
      sessionId: nativeSessionId,
      clock: plan().clock,
      quick: docsWorkflow,
      emit,
      assistant: claudeAssistant,
      toolResult: claudeToolResult,
      record,
    });
    await say(workflowRun.introduction);
    const playback = workflowRun.play();
    claudeResult();
    await playback;
    return;
  }
  if (prompt.startsWith("Hold child")) return;
  if (prompt.startsWith("Hold async")) {
    const timer = setInterval(() => {
      if (!fs.existsSync(path.join(home, "async-release"))) return;
      clearInterval(timer);
      void (async () => {
        const target = JSON.parse(fs.readFileSync(path.join(home, "content-target.json"), "utf8"));
        const read = await callTool(claudeServer, "fetch", {
          id: target.pageId,
          prepareFor: [{ kind: "title" }],
        });
        if (read.data?.resource?.title?.markdown !== "Cross Project source")
          throw new Error("Background child did not read the other Project Page");
        await callTool(claudeServer, "update_page", {
          pageId: target.pageId,
          title: {
            markdown: "Written by background Claude child",
            ifMatch: read.data.resource.title.etag,
          },
        });
        record({ event: "content.write", pageId: target.pageId });
        claudeResult("Claude child report");
      })().catch((error) => {
        record({ event: "error", message: String(error) });
        claudeResult(String(error));
      });
    }, 25);
    return;
  }
  claudeResult(await answer(prompt, claudeServer));
}

record({ event: "launch", nativeSessionId, resumed: argument("--resume") !== undefined });
const input = readline.createInterface({ input: process.stdin });
for await (const line of input) {
  const message = JSON.parse(line);
  if (!message.method && hostQuestions.has(message.id)) {
    const resolve = hostQuestions.get(message.id);
    hostQuestions.delete(message.id);
    resolve(message.result);
    continue;
  }
  // Independent requests remain responsive while one parent waits for its delegated child.
  void (kind === "codex" ? handleCodex(message) : handleClaude(message)).catch((cause) => {
    record({ event: "error", message: String(cause) });
    if (kind === "claude") claudeResult(String(cause));
    else if (message.method === "turn/start")
      finishCodex(
        message.params.threadId,
        state.threads[message.params.threadId]?.turns.at(-1)?.id,
        "failed",
        String(cause),
      );
  });
}
