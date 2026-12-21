import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { stringify as stringifyToml } from "smol-toml";
import type { ServerNotification } from "@nodex/codex-app-server-protocol";
import { ScopedCallbackRuntime } from "../src/main/app/ScopedCallbackRuntime";
import { resolveCodexRuntime } from "../src/main/codex/codex-runtime";
import {
  type CodexProbeClient,
  runCodexProbeMain,
  withCodexProbeSession,
} from "./codex-probe-session";
import {
  responses,
  type ScriptedModelHttpResponse,
  type ScriptedModelRequest,
  ScriptedModelServer,
} from "./scenarios/runtime/scripted-model-server";

/**
 * Conformance probe for how Nodex hands notices to Codex: `turn/start` with an empty `input`
 * and a standalone `toolOutput`. It pins the app-server behavior the Codex adapter relies on:
 * an idle thread starts a turn with the output, an active regular turn absorbs it before its
 * next model request without a new turn, a goal's next turn takes it, and history keeps it.
 */

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDirectory, "..");
const requestTimeoutMs = 60_000;
const waitTimeoutMs = 30_000;
const noticeNamespace = "nodex";
const idleNotice = "NODEX_NOTICE_IDLE delegated task finished: all checks passed.";
const joinPrompt = "NODEX_NOTICE_JOIN_PROMPT run the slow command";
const joinNotice = "NODEX_NOTICE_JOIN the wait for checks ended: checks passed.";
const joinCallId = "call_notice_join_sleep";
const goalObjective = "NODEX_NOTICE_GOAL_OBJECTIVE keep polishing the docs";
const goalPrompt = "NODEX_NOTICE_GOAL_PROMPT start on the goal";
const goalNotice = "NODEX_NOTICE_GOAL someone commented on the followed pull request.";
const clientIdNotice = "NODEX_NOTICE_CLIENT_ID background command finished.";
const mixedNotice = "NODEX_NOTICE_MIXED should be rejected with user input.";

type JsonRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const bounded = (value: unknown, maximum = 600): unknown => {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length <= maximum ? value : `${text.slice(0, maximum)}...[truncated]`;
};

interface TimelineEntry {
  readonly seq: number;
  readonly atMs: number;
  readonly event: string;
  readonly threadId?: string;
  readonly turnId?: string;
  readonly detail?: unknown;
}

interface ModelRequestRecord {
  readonly seq: number;
  readonly atMs: number;
  readonly scenario: string;
  readonly threadId: string | null;
  readonly turnId: string | null;
  /** Standalone outputs (no call_id) among the items this request submitted. */
  readonly standaloneOutputs: readonly JsonRecord[];
  /** call_ids of call-bound tool outputs this request submitted. */
  readonly callOutputIds: readonly string[];
  readonly newItemTypes: readonly string[];
  readonly hasGoalContinuationText: boolean;
  /** Codex's own turn metadata, which names the trigger of the turn that sent the request. */
  readonly turnMetadata: JsonRecord | null;
  /** Bounded copies of the submitted items, for the goal scenario's evidence. */
  readonly submittedItems?: readonly unknown[];
}

/** One ordered record of notifications, RPC replies and model requests across the probe. */
class Timeline {
  readonly #start = Date.now();
  readonly entries: TimelineEntry[] = [];
  readonly notifications: Array<TimelineEntry & { readonly params: JsonRecord }> = [];
  readonly modelRequests: ModelRequestRecord[] = [];
  readonly #waiters = new Set<{
    readonly match: (entry: TimelineEntry & { readonly params: JsonRecord }) => boolean;
    readonly resolve: (entry: TimelineEntry & { readonly params: JsonRecord }) => void;
  }>();
  #seq = 0;

  next(): { readonly seq: number; readonly atMs: number } {
    this.#seq += 1;
    return { seq: this.#seq, atMs: Date.now() - this.#start };
  }

  mark(event: string, fields: Omit<TimelineEntry, "seq" | "atMs" | "event"> = {}): TimelineEntry {
    const entry = { ...this.next(), event, ...fields };
    this.entries.push(entry);
    return entry;
  }

  observe(notification: ServerNotification): void {
    const raw: unknown = notification.params;
    const params: JsonRecord = isRecord(raw) ? raw : {};
    const turn = isRecord(params.turn) ? params.turn : undefined;
    const item = isRecord(params.item) ? params.item : undefined;
    const threadId = typeof params.threadId === "string" ? params.threadId : undefined;
    const turnId =
      typeof params.turnId === "string"
        ? params.turnId
        : typeof turn?.id === "string"
          ? turn.id
          : undefined;
    const event =
      item === undefined ? notification.method : `${notification.method}:${String(item.type)}`;
    const entry = {
      ...this.next(),
      event,
      ...(threadId === undefined ? {} : { threadId }),
      ...(turnId === undefined ? {} : { turnId }),
      ...(item?.type === "functionCallOutput"
        ? { detail: { id: item.id, name: item.name, namespace: item.namespace } }
        : notification.method === "turn/started" || notification.method === "turn/completed"
          ? { detail: { status: turn?.status } }
          : {}),
      params,
    };
    this.notifications.push(entry);
    if (
      threadId !== undefined &&
      (notification.method.startsWith("turn/") ||
        notification.method.startsWith("item/") ||
        notification.method.startsWith("thread/goal/")) &&
      !notification.method.endsWith("/delta")
    ) {
      const { params: _params, ...summary } = entry;
      this.entries.push(summary);
    }
    for (const waiter of this.#waiters) {
      if (!waiter.match(entry)) continue;
      this.#waiters.delete(waiter);
      waiter.resolve(entry);
    }
  }

  async waitFor(
    description: string,
    match: (entry: TimelineEntry & { readonly params: JsonRecord }) => boolean,
    afterSeq = 0,
  ): Promise<TimelineEntry & { readonly params: JsonRecord }> {
    const scoped = (entry: TimelineEntry & { readonly params: JsonRecord }) =>
      entry.seq > afterSeq && match(entry);
    const existing = this.notifications.find(scoped);
    if (existing) return existing;
    return await new Promise((resolve, reject) => {
      const waiter = {
        match: scoped,
        resolve: (entry: TimelineEntry & { readonly params: JsonRecord }) => {
          clearTimeout(timeout);
          resolve(entry);
        },
      };
      const timeout = setTimeout(() => {
        this.#waiters.delete(waiter);
        reject(new Error(`Timed out waiting for ${description}`));
      }, waitTimeoutMs);
      this.#waiters.add(waiter);
    });
  }

  threadEntries(threadId: string): readonly TimelineEntry[] {
    return this.entries.filter(
      (entry) => entry.threadId === threadId || entry.threadId === undefined,
    );
  }
}

const standaloneOutputs = (items: readonly unknown[]): readonly JsonRecord[] =>
  items.filter(
    (item): item is JsonRecord =>
      isRecord(item) && item.type === "function_call_output" && item.call_id == null,
  );

const callOutputIds = (items: readonly unknown[]): readonly string[] =>
  items.flatMap((item) =>
    isRecord(item) &&
    (item.type === "function_call_output" || item.type === "custom_tool_call_output") &&
    typeof item.call_id === "string"
      ? [item.call_id]
      : [],
  );

const finalAnswer = (id: string, text: string, delayMs = 0): ScriptedModelHttpResponse =>
  responses.stream(
    [
      responses.created(id),
      responses.assistantMessage(`${id}-message`, text, "final_answer"),
      responses.completed(id, true),
    ],
    { delayMs },
  );

/** The model side of every scenario, chosen by the markers each thread's history carries. */
const respondToModel = (
  timeline: Timeline,
  request: ScriptedModelRequest,
  callIndex: number,
): ScriptedModelHttpResponse => {
  const metadata = request.turnMetadata();
  const submitted = request.inputItems();
  const scenario = request.hasInputText(goalPrompt)
    ? "goal"
    : request.hasInputText(joinPrompt)
      ? "join"
      : request.hasInputText(idleNotice)
        ? "idle"
        : "other";
  const record: ModelRequestRecord = {
    ...timeline.next(),
    scenario,
    threadId: typeof metadata?.thread_id === "string" ? metadata.thread_id : null,
    turnId: typeof metadata?.turn_id === "string" ? metadata.turn_id : null,
    standaloneOutputs: standaloneOutputs(submitted),
    callOutputIds: callOutputIds(submitted),
    newItemTypes: submitted.map((item) =>
      isRecord(item) ? `${String(item.type)}${item.role ? `:${String(item.role)}` : ""}` : "?",
    ),
    hasGoalContinuationText:
      scenario === "goal" &&
      submitted.some(
        (item) =>
          isRecord(item) &&
          item.type === "message" &&
          JSON.stringify(item.content).includes(goalObjective) &&
          !JSON.stringify(item.content).includes(goalPrompt),
      ),
    turnMetadata: metadata,
    ...(scenario === "goal"
      ? {
          submittedItems: submitted
            .filter((item) => !(isRecord(item) && item.role === "developer"))
            .map((item) => bounded(item, 400)),
        }
      : {}),
  };
  timeline.modelRequests.push(record);
  const id = `resp-notice-${callIndex}`;
  if (scenario === "join" && !request.hasFunctionCallOutput(joinCallId)) {
    if (request.namedTool("exec_command")) {
      return responses.stream([
        responses.created(id),
        responses.functionCall(joinCallId, "exec_command", {
          cmd: "sleep 3",
          yield_time_ms: 10_000,
        }),
        responses.completed(id),
      ]);
    }
    const invocation = request.toolInvocation("functions", "exec");
    if (!invocation) throw new Error(`Missing shell tool: ${request.diagnosticSummary()}`);
    return responses.stream([
      responses.created(id),
      responses.customToolCall(
        joinCallId,
        invocation.name,
        'text((await tools.exec_command({cmd: "sleep 3", yield_time_ms: 10000})).output);',
        invocation.namespace,
      ),
      responses.completed(id),
    ]);
  }
  // Later goal turns answer slowly so the probe pauses the goal before Codex could continue.
  const laterGoalRequest =
    scenario === "goal" &&
    timeline.modelRequests.filter((request) => request.scenario === "goal").length > 1;
  return finalAnswer(id, `${scenario} answered`, laterGoalRequest ? 1_500 : 0);
};

interface NoticeParams {
  readonly name: string;
  readonly output: string;
}

const toolOutputParams = (threadId: string, notice: NoticeParams): JsonRecord => ({
  threadId,
  input: [],
  toolOutput: {
    name: notice.name,
    namespace: noticeNamespace,
    output: notice.output,
    retain: true,
  },
});

const readTurnId = (response: unknown, label: string): string => {
  if (isRecord(response) && isRecord(response.turn) && typeof response.turn.id === "string")
    return response.turn.id;
  throw new Error(`${label} returned no turn: ${JSON.stringify(response)}`);
};

const expectConformance = (condition: boolean, message: string, context?: unknown): void => {
  if (condition) return;
  throw new Error(`${message}${context === undefined ? "" : `\n${JSON.stringify(context)}`}`);
};

export type AgentRuntimeNoticeConformanceReport = {
  readonly binaryPath: string;
  readonly generatedAt: string;
  readonly capabilities: {
    readonly idleStartsTurn: "pass";
    readonly activeTurnAbsorbsNotice: "pass";
    readonly goalNextTurnTakesNotice: "pass";
    readonly historyRetainsNotice: "pass";
    readonly rejectsUserInputWithToolOutput: "pass";
  };
  readonly observations: JsonRecord;
};

async function probeNoticesPromise(
  input: { readonly binaryPath: string; readonly outputPath?: string },
  callbacks: ScopedCallbackRuntime["Service"],
): Promise<AgentRuntimeNoticeConformanceReport> {
  const timeline = new Timeline();
  const temporaryRoot = mkdtempSync(path.join(os.tmpdir(), "nodex-agent-runtime-notices-"));
  const stateHome = path.join(temporaryRoot, "home");
  const cwd = path.join(temporaryRoot, "workspace");
  mkdirSync(stateHome, { recursive: true, mode: 0o700 });
  mkdirSync(cwd, { recursive: true, mode: 0o700 });
  const server = await ScriptedModelServer.start({
    exchanges: [
      {
        name: "notice scenarios",
        expectedCalls: 1,
        maximumCalls: Number.POSITIVE_INFINITY,
        match: (request) => request.path.endsWith("/responses"),
        respond: (request, callIndex) => respondToModel(timeline, request, callIndex),
      },
    ],
  });
  const observations: JsonRecord = {};
  try {
    const providerId = "nodex-notice-provider";
    writeFileSync(
      path.join(stateHome, "config.toml"),
      stringifyToml({
        model_provider: providerId,
        model_providers: {
          [providerId]: {
            name: providerId,
            base_url: `${server.baseUrl}/v1`,
            env_key: "NODEX_NOTICE_API_KEY",
            wire_api: "responses",
            request_max_retries: 0,
            stream_max_retries: 0,
          },
        },
      }),
      { mode: 0o600 },
    );
    await callbacks.runPromise(
      withCodexProbeSession(
        callbacks,
        {
          binaryPath: input.binaryPath,
          requestTimeout: requestTimeoutMs,
          expectedCodexHome: stateHome,
          env: {
            ...process.env,
            ...server.loopbackEnvironment(),
            CODEX_HOME: stateHome,
            NODEX_NOTICE_API_KEY: "nodex-notice-placeholder",
          },
          clientInfo: {
            name: "nodex-agent-runtime-notice-conformance",
            title: "Nodex Agent Runtime Notice Conformance",
            version: "1.0.0",
          },
        },
        async (client) => {
          const listener = (notification: ServerNotification) => timeline.observe(notification);
          client.on("notification", listener);
          try {
            await runScenarios(client, timeline, cwd, providerId, observations);
          } finally {
            client.off("notification", listener);
          }
        },
      ),
    );
    observations.timeline = timeline.entries;
    observations.modelRequests = timeline.modelRequests;
    const report: AgentRuntimeNoticeConformanceReport = {
      binaryPath: path.resolve(input.binaryPath),
      generatedAt: new Date().toISOString(),
      capabilities: {
        idleStartsTurn: "pass",
        activeTurnAbsorbsNotice: "pass",
        goalNextTurnTakesNotice: "pass",
        historyRetainsNotice: "pass",
        rejectsUserInputWithToolOutput: "pass",
      },
      observations,
    };
    server.verify();
    if (input.outputPath) {
      mkdirSync(path.dirname(input.outputPath), { recursive: true });
      writeFileSync(input.outputPath, `${JSON.stringify(report, null, 2)}\n`, {
        encoding: "utf8",
        mode: 0o600,
      });
    }
    return report;
  } catch (error) {
    const transcript = server.transcript();
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}\n\nTimeline:\n${JSON.stringify(timeline.entries)}\n\nModel requests:\n${JSON.stringify(timeline.modelRequests)}${transcript ? `\n\nScripted model transcript:\n${transcript}` : ""}`,
      { cause: error },
    );
  } finally {
    await server.close();
    await rm(temporaryRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

async function runScenarios(
  client: CodexProbeClient,
  timeline: Timeline,
  cwd: string,
  providerId: string,
  observations: JsonRecord,
): Promise<void> {
  const startThread = async (): Promise<string> => {
    const response = await client.request("thread/start", {
      ephemeral: false,
      model: "gpt-5.6-sol",
      modelProvider: providerId,
      cwd,
      approvalPolicy: "never",
      sandbox: "danger-full-access",
      config: {
        "features.plugins": false,
        "features.code_mode": false,
        "features.code_mode_only": false,
      },
    });
    if (!isRecord(response) || !isRecord(response.thread) || typeof response.thread.id !== "string")
      throw new Error(`thread/start returned no thread: ${JSON.stringify(response)}`);
    return response.thread.id;
  };
  const turnCompleted = (threadId: string, turnId: string, afterSeq = 0) =>
    timeline.waitFor(
      `turn/completed ${turnId}`,
      (entry) =>
        entry.event === "turn/completed" && entry.threadId === threadId && entry.turnId === turnId,
      afterSeq,
    );
  const turnsStarted = (threadId: string, afterSeq = 0) =>
    timeline.notifications
      .filter(
        (entry) =>
          entry.event === "turn/started" && entry.threadId === threadId && entry.seq > afterSeq,
      )
      .map((entry) => entry.turnId);
  const functionCallOutputItems = (threadId: string) =>
    timeline.notifications
      .filter(
        (entry) =>
          entry.threadId === threadId &&
          (entry.event === "item/started:functionCallOutput" ||
            entry.event === "item/completed:functionCallOutput"),
      )
      .map(({ params: _params, ...entry }) => entry);
  const requestsWithNotice = (text: string) =>
    timeline.modelRequests.filter((request) =>
      request.standaloneOutputs.some((output) => JSON.stringify(output).includes(text)),
    );
  const readHistory = async (
    threadId: string,
  ): Promise<ReadonlyArray<JsonRecord & { readonly item: JsonRecord }>> => {
    const page = await client.request("thread/items/list", {
      threadId,
      limit: 50,
      sortDirection: "desc",
    });
    const data = isRecord(page) && Array.isArray(page.data) ? page.data : [];
    return data.flatMap((entry) => {
      if (!isRecord(entry) || !isRecord(entry.item) || entry.item.type !== "functionCallOutput")
        return [];
      const item: JsonRecord = { ...entry.item, output: bounded(entry.item.output, 200) };
      return [{ ...entry, item }];
    });
  };

  // (a) Idle: the notice starts a turn of its own.
  {
    const threadId = await startThread();
    const sent = timeline.mark("rpc:turn/start(toolOutput):sent", { threadId });
    const response = await client.request(
      "turn/start",
      toolOutputParams(threadId, { name: "delegate_task", output: idleNotice }),
    );
    const turnId = readTurnId(response, "idle notice");
    timeline.mark("rpc:turn/start(toolOutput):response", {
      threadId,
      turnId,
      detail: bounded(response),
    });
    const completed = await turnCompleted(threadId, turnId, sent.seq);
    expectConformance(
      completed.detail !== undefined &&
        isRecord(completed.detail) &&
        completed.detail.status === "completed",
      "The idle notice turn did not complete",
      completed.detail,
    );
    const started = turnsStarted(threadId, sent.seq);
    expectConformance(
      started.length === 1 && started[0] === turnId,
      "An idle notice must start exactly the turn its response names",
      started,
    );
    const requests = requestsWithNotice(idleNotice);
    expectConformance(
      requests.length === 1,
      "The idle notice must reach one model request",
      requests,
    );
    const output = requests[0]!.standaloneOutputs.find((item) =>
      JSON.stringify(item).includes(idleNotice),
    )!;
    expectConformance(
      output.name === "delegate_task" || output.name === `${noticeNamespace}__delegate_task`,
      "The model must see the notice under its tool name",
      output,
    );
    const items = functionCallOutputItems(threadId);
    expectConformance(
      items.length > 0 && items.every((item) => item.turnId === turnId),
      "Codex must report the notice as a functionCallOutput item of the new turn",
      items,
    );
    const history = await readHistory(threadId);
    expectConformance(
      history.some(
        (entry) =>
          isRecord(entry.item) &&
          entry.item.name === "delegate_task" &&
          entry.item.namespace === noticeNamespace,
      ),
      "Codex history must keep the notice as a functionCallOutput item",
      history,
    );
    observations.idle = {
      threadId,
      responseTurnId: turnId,
      startedTurnIds: started,
      requestFunctionCallOutput: output,
      requestTurnMetadataTurnId: requests[0]!.turnId,
      requestNewItemTypes: requests[0]!.newItemTypes,
      functionCallOutputNotifications: items,
      order: timeline
        .threadEntries(threadId)
        .filter((entry) => entry.seq >= sent.seq && entry.seq <= completed.seq)
        .map((entry) => `${entry.seq} ${entry.event}`),
      persistedHistory: history,
    };

    // A client message id is not part of a tool output; record how Codex treats it.
    const clientIdSent = timeline.mark("rpc:turn/start(toolOutput+clientUserMessageId):sent", {
      threadId,
    });
    try {
      const clientIdResponse = await client.request("turn/start", {
        ...toolOutputParams(threadId, { name: "background_command", output: clientIdNotice }),
        clientUserMessageId: "notice-client-id",
      });
      const clientIdTurn = readTurnId(clientIdResponse, "client id notice");
      await turnCompleted(threadId, clientIdTurn, clientIdSent.seq);
      const history = await readHistory(threadId);
      observations.clientUserMessageId = {
        accepted: true,
        turnId: clientIdTurn,
        persisted: history.find(
          (entry) => isRecord(entry.item) && entry.item.name === "background_command",
        ),
      };
    } catch (error) {
      observations.clientUserMessageId = {
        accepted: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }

    // User input and a tool output in one request is refused before any turn starts.
    const mixedSent = timeline.mark("rpc:turn/start(toolOutput+input):sent", { threadId });
    let mixedError: string | undefined;
    try {
      await client.request("turn/start", {
        ...toolOutputParams(threadId, { name: "delegate_task", output: mixedNotice }),
        input: [{ type: "text", text: "and some user words", text_elements: [] }],
      });
    } catch (error) {
      mixedError = error instanceof Error ? error.message : String(error);
    }
    expectConformance(
      mixedError !== undefined,
      "Codex must reject user input combined with a tool output",
    );
    expectConformance(
      turnsStarted(threadId, mixedSent.seq).length === 0,
      "A rejected mixed request must not start a turn",
    );
    observations.mixedInputRejected = { error: mixedError };
  }

  // (b) Join: an active regular turn absorbs the notice before its next model request.
  {
    const threadId = await startThread();
    const sent = timeline.mark("rpc:turn/start(user):sent", { threadId });
    const response = await client.request("turn/start", {
      threadId,
      input: [{ type: "text", text: joinPrompt, text_elements: [] }],
    });
    const turnId = readTurnId(response, "join prompt");
    const command = await timeline.waitFor(
      "the slow command to start",
      (entry) =>
        entry.event === "item/started:commandExecution" &&
        entry.threadId === threadId &&
        entry.turnId === turnId,
      sent.seq,
    );
    const noticeSent = timeline.mark("rpc:turn/start(toolOutput):sent", { threadId });
    const noticeResponse = await client.request(
      "turn/start",
      toolOutputParams(threadId, { name: "wait_for", output: joinNotice }),
    );
    const noticeTurnId = readTurnId(noticeResponse, "join notice");
    const noticeResponded = timeline.mark("rpc:turn/start(toolOutput):response", {
      threadId,
      turnId: noticeTurnId,
    });
    expectConformance(
      noticeTurnId === turnId,
      "A notice sent during a regular turn must join that turn",
      { activeTurn: turnId, responseTurn: noticeTurnId },
    );
    const completed = await turnCompleted(threadId, turnId, noticeSent.seq);
    const commandCompleted = timeline.notifications.find(
      (entry) =>
        entry.event === "item/completed:commandExecution" &&
        entry.threadId === threadId &&
        entry.seq > command.seq,
    );
    const started = turnsStarted(threadId, sent.seq);
    expectConformance(
      started.length === 1 && started[0] === turnId,
      "Joining a turn must not start another one",
      started,
    );
    const requests = requestsWithNotice(joinNotice);
    expectConformance(
      requests.length === 1,
      "The joined notice must reach one model request",
      requests,
    );
    const joined = requests[0]!;
    expectConformance(
      joined.callOutputIds.includes(joinCallId),
      "The joined notice must ride with the command's output in the turn's next request",
      joined,
    );
    const items = functionCallOutputItems(threadId);
    expectConformance(
      items.length > 0 && items.every((item) => item.turnId === turnId),
      "Codex must report the joined notice as an item of the joined turn",
      items,
    );
    const history = await readHistory(threadId);
    expectConformance(
      history.some((entry) => isRecord(entry.item) && entry.item.name === "wait_for"),
      "Codex history must keep the joined notice",
      history,
    );
    observations.join = {
      threadId,
      activeTurnId: turnId,
      responseTurnId: noticeTurnId,
      startedTurnIds: started,
      joinedRequest: joined,
      commandStartedSeq: command.seq,
      noticeResponseSeq: noticeResponded.seq,
      commandCompletedSeq: commandCompleted?.seq ?? null,
      joinedRequestSeq: joined.seq,
      functionCallOutputNotifications: items,
      order: timeline
        .threadEntries(threadId)
        .filter((entry) => entry.seq >= sent.seq && entry.seq <= completed.seq)
        .map((entry) => `${entry.seq} ${entry.event}`),
      persistedHistory: history,
    };
  }

  // (c) Goal gap: the notice sent as a goal turn ends is taken by the goal's next turn.
  {
    const threadId = await startThread();
    await client.request("thread/goal/set", {
      threadId,
      objective: goalObjective,
      status: "paused",
    });
    const sent = timeline.mark("rpc:turn/start(user):sent", { threadId });
    const response = await client.request("turn/start", {
      threadId,
      input: [{ type: "text", text: goalPrompt, text_elements: [] }],
    });
    const firstTurnId = readTurnId(response, "goal prompt");
    await client.request("thread/goal/set", { threadId, status: "active" });
    const firstCompleted = await turnCompleted(threadId, firstTurnId, sent.seq);
    const noticeSent = timeline.mark("rpc:turn/start(toolOutput):sent", { threadId });
    const noticeResponse = await client.request(
      "turn/start",
      toolOutputParams(threadId, { name: "followed_thread", output: goalNotice }),
    );
    const noticeTurnId = readTurnId(noticeResponse, "goal notice");
    timeline.mark("rpc:turn/start(toolOutput):response", { threadId, turnId: noticeTurnId });
    await client.request("thread/goal/set", { threadId, status: "paused" });
    timeline.mark("rpc:thread/goal/set(paused):response", { threadId });
    const noticeCompleted = await turnCompleted(threadId, noticeTurnId, noticeSent.seq);
    // Give Codex the chance to (wrongly) continue after the pause.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    const startedAfterFirst = turnsStarted(threadId, firstCompleted.seq);
    const requests = requestsWithNotice(goalNotice);
    const continuationRequests = timeline.modelRequests.filter(
      (request) => request.scenario === "goal" && request.hasGoalContinuationText,
    );
    expectConformance(
      noticeTurnId !== firstTurnId,
      "A notice sent after a goal turn ended must land in a later turn",
      { firstTurnId, noticeTurnId },
    );
    expectConformance(
      startedAfterFirst.length === 1 && startedAfterFirst[0] === noticeTurnId,
      "Exactly one goal turn may follow, and it must be the one the notice response names",
      startedAfterFirst,
    );
    expectConformance(
      requests.length === 1,
      "The goal notice must reach one model request",
      requests,
    );
    const history = await readHistory(threadId);
    const startedEntry = timeline.notifications.find(
      (entry) => entry.event === "turn/started" && entry.turnId === noticeTurnId,
    );
    observations.goal = {
      threadId,
      firstTurnId,
      responseTurnId: noticeTurnId,
      startedAfterFirstTurn: startedAfterFirst,
      noticeTurnStartedBeforeResponse:
        startedEntry !== undefined &&
        startedEntry.seq <
          (timeline.entries.find(
            (entry) =>
              entry.event === "rpc:turn/start(toolOutput):response" &&
              entry.turnId === noticeTurnId,
          )?.seq ?? Number.POSITIVE_INFINITY),
      noticeTurnStarted: bounded(startedEntry?.params.turn, 800),
      // "goal" when Codex had already started its own continuation and queued the notice into it.
      noticeTurnTrigger: requests[0]!.turnMetadata?.turn_trigger ?? null,
      noticeRequest: requests[0],
      continuationPromptRequests: continuationRequests,
      noticeTurnStatus: isRecord(noticeCompleted.detail) ? noticeCompleted.detail.status : null,
      order: timeline
        .threadEntries(threadId)
        .filter((entry) => entry.seq >= sent.seq)
        .map((entry) => `${entry.seq} ${entry.event}${entry.turnId ? ` ${entry.turnId}` : ""}`),
      persistedHistory: history,
    };
    await client.request("thread/goal/clear", { threadId });
  }
}

export const probeAgentRuntimeNotices = (input: {
  readonly binaryPath: string;
  readonly outputPath?: string;
}): Effect.Effect<AgentRuntimeNoticeConformanceReport, Cause.UnknownError, ScopedCallbackRuntime> =>
  Effect.gen(function* () {
    const callbacks = yield* ScopedCallbackRuntime;
    return yield* Effect.tryPromise(() => probeNoticesPromise(input, callbacks));
  });

function readOption(argv: string[], option: string): string | null {
  const index = argv.indexOf(option);
  if (index < 0) return null;
  const value = argv[index + 1]?.trim();
  if (!value || value.startsWith("--")) throw new Error(`Missing value for ${option}`);
  return value;
}

const main = Effect.gen(function* () {
  const argv = process.argv.slice(2);
  const explicitBinaryPath = readOption(argv, "--binary");
  const binaryPath = path.resolve(
    explicitBinaryPath ??
      (yield* Effect.tryPromise((signal) =>
        resolveCodexRuntime({ isPackaged: false, projectRootPath: projectRoot, signal }),
      )).binaryPath,
  );
  const outputPath = path.resolve(
    readOption(argv, "--out") ??
      path.join(projectRoot, ".generated", "agent-runtime-conformance", "notices.json"),
  );
  const report = yield* probeAgentRuntimeNotices({ binaryPath, outputPath });
  process.stdout.write(`${JSON.stringify(report.capabilities, null, 2)}\n`);
});

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCodexProbeMain(main);
}
