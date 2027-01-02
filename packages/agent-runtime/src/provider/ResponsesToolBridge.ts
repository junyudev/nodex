// @effect-diagnostics nodeBuiltinImport:off - A streaming loopback proxy is a Node HTTP boundary.
import * as NodeFs from "node:fs";
import * as NodeHttp from "node:http";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { StringDecoder } from "node:string_decoder";
import * as NodeTls from "node:tls";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { EnvHttpProxyAgent, interceptors, request as send, type Dispatcher } from "undici";
import { restoreToolCalls, toPlainRequest, type PlainTools } from "./plainFunctionTools.ts";

export class ResponsesToolBridgeError extends Schema.TaggedError<ResponsesToolBridgeError>()(
  "ResponsesToolBridgeError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Nodex could not open the local connection to this model provider.";
  }
}

type Environment = Readonly<Record<string, string | undefined>>;

/** Headers that describe one connection, or a body the bridge writes again. */
const connectionHeaders = new Set([
  "accept-encoding",
  "connection",
  "content-length",
  "expect",
  "host",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

const forwarded = (headers: NodeHttp.IncomingHttpHeaders) =>
  Object.fromEntries(
    Object.entries(headers).filter(
      (entry): entry is [string, string | string[]] =>
        entry[1] !== undefined && !connectionHeaders.has(entry[0]),
    ),
  );

const variable = (environment: Environment, name: string) =>
  environment[name] || environment[name.toLowerCase()] || undefined;

/** Reaches the provider the way Codex would: its environment's proxy, and the system's trust. */
function openRoute(provider: URL, environment: Environment): Dispatcher {
  const proxy =
    variable(environment, provider.protocol === "https:" ? "HTTPS_PROXY" : "HTTP_PROXY") ??
    variable(environment, "ALL_PROXY") ??
    "";
  const uri = proxy === "" || proxy.includes("://") ? proxy : `http://${proxy}`;
  const certificates = variable(environment, "SSL_CERT_FILE");
  const ca = [
    ...NodeTls.getCACertificates("default"),
    ...NodeTls.getCACertificates("system"),
    ...(certificates && NodeFs.existsSync(certificates)
      ? [NodeFs.readFileSync(certificates, "utf8")]
      : []),
  ];
  return new EnvHttpProxyAgent({
    httpProxy: uri,
    httpsProxy: uri,
    noProxy: variable(environment, "NO_PROXY") ?? "",
    connect: { ca },
    requestTls: { ca },
    // A model can think for minutes before its first byte. Codex decides when to stop waiting.
    headersTimeout: 0,
    bodyTimeout: 0,
  }).compose(interceptors.redirect({ maxRedirections: 3 }));
}

function restoreStream(tools: PlainTools): Transform {
  const decoder = new StringDecoder("utf8");
  let rest = "";
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      const lines = (rest + decoder.write(chunk)).split("\n");
      rest = lines.pop() ?? "";
      done(null, lines.map((line) => `${restoreToolCalls(line, tools)}\n`).join(""));
    },
    flush(done) {
      done(null, restoreToolCalls(rest + decoder.end(), tools));
    },
  });
}

async function readBody(request: NodeHttp.IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

function plainBody(
  body: Buffer,
  webSearchModels: readonly string[],
): { readonly body: Buffer | string; readonly tools: PlainTools } {
  try {
    const { request, tools } = toPlainRequest(JSON.parse(body.toString("utf8")), webSearchModels);
    return { body: JSON.stringify(request), tools };
  } catch {
    return { body, tools: new Map() };
  }
}

async function bridge(
  request: NodeHttp.IncomingMessage,
  response: NodeHttp.ServerResponse,
  provider: {
    readonly url: URL;
    readonly webSearchModels: readonly string[];
    readonly route: () => Dispatcher;
  },
): Promise<void> {
  // Codex is the only client; a web page has no business here.
  if (request.headers.origin !== undefined) {
    response.writeHead(403).end();
    return;
  }
  // Codex hangs up to interrupt a turn, which must also stop the model.
  const interrupted = new AbortController();
  response.once("close", () => interrupted.abort());
  const { body, tools } = plainBody(await readBody(request), provider.webSearchModels);
  const answer = await send(`${provider.url.href.replace(/\/+$/u, "")}${request.url ?? ""}`, {
    method: (request.method ?? "GET") as Dispatcher.HttpMethod,
    headers: { ...forwarded(request.headers), "accept-encoding": "identity" },
    ...(body.length > 0 ? { body } : {}),
    dispatcher: provider.route(),
    signal: interrupted.signal,
  });
  response.writeHead(answer.statusCode, forwarded(answer.headers));
  response.flushHeaders();
  if (tools.size > 0 && answer.headers["content-encoding"] === undefined)
    await pipeline(answer.body, restoreStream(tools), response);
  else await pipeline(answer.body, response);
}

/**
 * A loopback address that Codex uses in place of a model provider, for as long as the Scope lives.
 * It declares every Codex tool to the provider as a plain function, leaves web search to
 * `webSearchModels`, and otherwise passes requests and answers through. It holds no credential:
 * each request brings Codex's own, and it only ever goes to `baseUrl`.
 */
export const openResponsesToolBridge = Effect.fn("openResponsesToolBridge")(function* (input: {
  readonly baseUrl: string;
  readonly webSearchModels: readonly string[];
  readonly environment: Environment;
}) {
  const url = new URL(input.baseUrl);
  let opened: Dispatcher | undefined;
  const route = () => (opened ??= openRoute(url, input.environment));
  const server = yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: () =>
        new Promise<NodeHttp.Server>((resolve, reject) => {
          const server = NodeHttp.createServer({ keepAliveTimeout: 0 }, (request, response) => {
            bridge(request, response, { ...input, url, route }).catch((cause: unknown) => {
              // Cutting the stream short is what tells Codex to try again.
              if (response.headersSent || response.destroyed) return void response.destroy();
              const reason = cause instanceof Error ? cause.message : "The connection failed.";
              response
                .writeHead(502, { "content-type": "application/json" })
                .end(
                  JSON.stringify({ error: { message: `Could not reach ${url.host}: ${reason}` } }),
                );
            });
          });
          server.once("error", reject);
          server.listen(0, "127.0.0.1", () => resolve(server));
        }),
      catch: (cause) => new ResponsesToolBridgeError({ cause }),
    }),
    (server) =>
      Effect.promise(async () => {
        const closed = new Promise<void>((resolve) => server.close(() => resolve()));
        server.closeAllConnections();
        await closed;
        await opened?.destroy();
      }),
  );
  const address = server.address();
  if (address === null || typeof address === "string")
    return yield* new ResponsesToolBridgeError({ cause: new Error("The server has no port.") });
  return `http://127.0.0.1:${address.port}`;
});
