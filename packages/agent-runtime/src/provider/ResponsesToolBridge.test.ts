// @effect-diagnostics nodeBuiltinImport:off - The provider in these tests is a real HTTP server.
import * as NodeHttp from "node:http";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { plainToolName, restoreToolCalls, toPlainRequest } from "./plainFunctionTools.ts";
import { openResponsesToolBridge } from "./ResponsesToolBridge.ts";

const startProvider = (answer: NodeHttp.RequestListener) =>
  Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<{ readonly server: NodeHttp.Server; readonly baseUrl: string }>((resolve) => {
          const server = NodeHttp.createServer(answer).listen(0, "127.0.0.1", () => {
            const address = server.address();
            if (address === null || typeof address === "string") throw new Error("No port.");
            resolve({ server, baseUrl: `http://127.0.0.1:${address.port}/v1/` });
          });
        }),
    ),
    ({ server }) =>
      Effect.sync(() => {
        server.closeAllConnections();
        server.close();
      }),
  );

const post = (address: string, body: unknown, signal?: AbortSignal) =>
  fetch(`${address}/responses`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer test-key" },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });

const fetchPage = { type: "function", name: "fetch", description: "Read a Page.", parameters: {} };
const longTool = {
  namespace: "mcp__team-knowledge-base-c83931dbbe972f3e",
  name: "request_document_remediation_action",
};

it("declares grouped tools and earlier calls as plain functions", () => {
  const { request, tools } = toPlainRequest(
    {
      model: "any",
      tools: [
        { type: "function", name: "exec_command" },
        {
          type: "namespace",
          name: "mcp__nodex_app",
          description: "Tools in the mcp__nodex_app namespace.",
          tools: [fetchPage],
        },
        {
          type: "namespace",
          name: "mcp__node_repl",
          description: "Read the Browser skill first.",
          tools: [
            { type: "function", name: "js", description: "Run code." },
            { type: "function", name: "js_reset", description: "Start over." },
          ],
        },
      ],
      input: [
        { type: "message", role: "user", content: "Hi" },
        { type: "function_call", call_id: "1", namespace: "mcp__nodex_app", name: "fetch" },
        { type: "function_call", call_id: "2", name: "exec_command" },
      ],
    },
    [],
  );
  assert.deepEqual(request.tools, [
    { type: "function", name: "exec_command" },
    { ...fetchPage, name: "mcp__nodex_app__fetch" },
    {
      type: "function",
      name: "mcp__node_repl__js",
      description: "Run code.\n\nAll mcp__node_repl tools: Read the Browser skill first.",
    },
    { type: "function", name: "mcp__node_repl__js_reset", description: "Start over." },
  ]);
  assert.deepEqual(request.input, [
    { type: "message", role: "user", content: "Hi" },
    { type: "function_call", call_id: "1", name: "mcp__nodex_app__fetch" },
    { type: "function_call", call_id: "2", name: "exec_command" },
  ]);
  assert.deepEqual(
    [...tools.keys()],
    ["mcp__nodex_app__fetch", "mcp__node_repl__js", "mcp__node_repl__js_reset"],
  );
});

it("leaves web search, and the record of it, to the models that can search", () => {
  const search = { type: "web_search", external_web_access: true };
  const searched = { type: "web_search_call", status: "completed", action: { type: "search" } };
  const question = { type: "message", role: "user", content: "Hi" };
  const sent = (model: string) => {
    const request = { model, tools: [fetchPage, search], input: [question, searched] };
    return toPlainRequest(request, ["searches"]).request;
  };
  assert.deepEqual(sent("searches"), {
    model: "searches",
    tools: [fetchPage, search],
    input: [question, searched],
  });
  assert.deepEqual(sent("other"), { model: "other", tools: [fetchPage], input: [question] });
});

it("keeps long tool names within what services accept, and recognizes them in a call", () => {
  const name = plainToolName(longTool);
  assert.match(name, /^[\w-]{64}$/u);
  assert.notEqual(name, plainToolName({ ...longTool, name: `${longTool.name}_later` }));
  const { tools } = toPlainRequest(
    {
      tools: [{ type: "namespace", name: longTool.namespace, tools: [{ name: longTool.name }] }],
    },
    [],
  );
  const restore = (item: object) =>
    JSON.parse(restoreToolCalls(`data: ${JSON.stringify({ item })}`, tools).slice(6)).item;
  const call = { type: "function_call", call_id: "1" };
  assert.deepEqual(restore({ ...call, name }), { ...call, ...longTool });
  // A gateway that splits `mcp__server__tool` itself splits the shortened name.
  assert.deepEqual(restore({ ...call, namespace: longTool.namespace, name: name.split("__")[2] }), {
    ...call,
    ...longTool,
  });
  assert.deepEqual(restore({ ...call, name: "exec_command" }), { ...call, name: "exec_command" });
});

it("stays within the functions services accept, with Nodex's and Codex's own tools first", () => {
  const group = (name: string, size: number) => ({
    type: "namespace",
    name,
    tools: Array.from({ length: size }, (_, index) => ({ type: "function", name: `t${index}` })),
  });
  const large = group("mcp__nodex-design", 40);
  const { request, tools } = toPlainRequest(
    {
      tools: [large, group("mcp__nodex-notes", 20), group("mcp__nodex_app", 90), group("goals", 3)],
      input: [
        { type: "function_call", namespace: "mcp__nodex-design", name: "t1" },
        { type: "function_call", namespace: "goals", name: "t1" },
      ],
    },
    [],
  );
  assert.equal(tools.size, 113);
  assert.deepEqual(
    (request.tools as (typeof large)[]).filter((tool) => tool.type === "namespace"),
    [large],
  );
  assert.deepEqual(request.input, [
    { type: "function_call", namespace: "mcp__nodex-design", name: "t1" },
    { type: "function_call", name: "goals__t1" },
  ]);
});

it.live("carries a turn to a provider that knows only function tools", () =>
  Effect.gen(function* () {
    const received: { url?: string | undefined; key?: string | undefined; body?: unknown } = {};
    const called = {
      type: "response.output_item.done",
      item: {
        type: "function_call",
        call_id: "1",
        name: "mcp__nodex_app__fetch",
        arguments: '{"id":"页面"}',
      },
    };
    const { baseUrl } = yield* startProvider(async (request, response) => {
      let body = "";
      for await (const chunk of request) body += String(chunk);
      Object.assign(received, {
        url: request.url,
        key: request.headers.authorization,
        body: JSON.parse(body),
      });
      response.writeHead(200, { "content-type": "text/event-stream", "x-request-id": "r1" });
      // One byte at a time, so events and characters arrive in pieces.
      for (const byte of Buffer.from(
        `event: response.output_item.done\ndata: ${JSON.stringify(called)}\n\ndata: [DONE]\n\n`,
      ))
        response.write(Buffer.of(byte));
      response.end();
    });
    const address = yield* openResponsesToolBridge({
      baseUrl,
      webSearchModels: [],
      environment: {},
    });
    const answer = yield* Effect.promise(() =>
      post(address, {
        model: "any",
        tools: [{ type: "namespace", name: "mcp__nodex_app", tools: [fetchPage] }],
      }),
    );
    assert.equal(answer.headers.get("x-request-id"), "r1");
    const lines = (yield* Effect.promise(() => answer.text())).split("\n");
    assert.equal(lines[0], "event: response.output_item.done");
    assert.deepEqual(JSON.parse(lines[1]!.slice(6)).item, {
      ...called.item,
      namespace: "mcp__nodex_app",
      name: "fetch",
    });
    assert.deepEqual(lines.slice(2), ["", "data: [DONE]", "", ""]);
    assert.deepEqual(received, {
      url: "/v1/responses",
      key: "Bearer test-key",
      body: { model: "any", tools: [{ ...fetchPage, name: "mcp__nodex_app__fetch" }] },
    });
  }),
);

it.live("passes a refusal through and names a provider it cannot reach", () =>
  Effect.gen(function* () {
    const { baseUrl, server } = yield* startProvider((_request, response) => {
      response.writeHead(429, { "retry-after": "7" }).end('{"error":{"message":"Slow down"}}');
    });
    const address = yield* openResponsesToolBridge({
      baseUrl,
      webSearchModels: [],
      environment: {},
    });
    const refused = yield* Effect.promise(() => post(address, {}));
    assert.equal(refused.status, 429);
    assert.equal(refused.headers.get("retry-after"), "7");
    assert.equal(yield* Effect.promise(() => refused.text()), '{"error":{"message":"Slow down"}}');

    server.closeAllConnections();
    yield* Effect.promise(() => new Promise((resolve) => server.close(resolve)));
    const unreachable = yield* Effect.promise(() => post(address, {}));
    assert.equal(unreachable.status, 502);
    assert.include(yield* Effect.promise(() => unreachable.text()), new URL(baseUrl).host);
  }),
);

it.live("stops the model when Codex hangs up, and breaks off when the provider does", () =>
  Effect.gen(function* () {
    const stopped = Promise.withResolvers<void>();
    const answered = Promise.withResolvers<void>();
    let answers = 0;
    const { baseUrl } = yield* startProvider((_request, response) => {
      answers += 1;
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write("data: {}\n\n");
      if (answers === 1) response.once("close", () => stopped.resolve());
      else void answered.promise.then(() => response.destroy());
    });
    const address = yield* openResponsesToolBridge({
      baseUrl,
      webSearchModels: [],
      environment: {},
    });
    const interrupt = new AbortController();
    const answer = yield* Effect.promise(() => post(address, {}, interrupt.signal));
    assert.equal(answer.status, 200);
    interrupt.abort();
    yield* Effect.promise(() => stopped.promise);

    const cut = yield* Effect.promise(() => post(address, {}));
    answered.resolve();
    const read = yield* Effect.promise(() =>
      cut.text().then(
        () => "complete",
        () => "broken off",
      ),
    );
    assert.equal(read, "broken off");
  }),
);
