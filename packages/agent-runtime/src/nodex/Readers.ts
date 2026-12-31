import { encodeJsonLine } from "./JsonLines.ts";
import { createHash, timingSafeEqual } from "node:crypto";
import * as NodeHttpServerRequest from "@effect/platform-node/NodeHttpServerRequest";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as NetAddress from "effect/net/NetAddress";
import { HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";
import { Socket } from "effect/socket";
import type { AgentRuntimeNotification, AgentRuntimeOperations } from "./Interface.ts";
import {
  READER_CLOSE,
  READER_HELLO_TIMEOUT_MS,
  READER_METHODS,
  READER_PATH,
  type ReaderNotification,
  type ReaderServerFrame,
} from "./ReaderProtocol.ts";
import type { RequestAdmission, RequestOrigin } from "./RequestAdmission.ts";

/** What the process supplies once it serves requests; readers wait for it after their hello. */
export interface ReaderAttachment {
  readonly runtimeId: string;
  readonly runtimeGeneration: string;
  readonly admission: Pick<RequestAdmission, "submit" | "forget">;
}

interface Grant {
  readonly tokenHash: Buffer;
  readonly origin: string;
  /** Ends each connected reader with a close code. */
  readonly readers: Set<(code: number) => Effect.Effect<unknown>>;
}

/** A window needs one reader; a few more cover reconnects that overlap a closing one. */
const MAX_READERS_PER_GRANT = 8;
/** One grant per window of the personal Space. */
const MAX_GRANTS = 256;
/** A stalled window must not retain an unbounded stream of replies on the Runtime heap. */
const MAX_WRITE_BACKLOG_BYTES = 16 * 1024 * 1024;
/** The standard "try again later" close for a reader at capacity. */
const CLOSE_BUSY = 1013;

const ClientFrame = Schema.Union([
  Schema.Struct({ type: Schema.Literal("hello"), token: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("request"),
    id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
    method: Schema.Literals(READER_METHODS),
    input: Schema.Unknown,
    class: Schema.optionalKey(Schema.Literals(["interactive", "background"])),
  }),
]);
const decodeFrame = Schema.decodeUnknownOption(Schema.fromJsonString(ClientFrame));

const hashToken = (token: string) => createHash("sha256").update(token).digest();

const isReaderNotification = (
  notification: AgentRuntimeNotification,
): notification is ReaderNotification =>
  notification.type === "event" ||
  notification.type === "event.resume" ||
  notification.type === "event.item-patch" ||
  notification.type === "event.invalidation" ||
  notification.type === "event.error";

/**
 * Windows of the Host's personal Space read chats here, over a loopback WebSocket the Host grants
 * each of them. Only the reads in `READER_METHODS` are served, through the same admission as the
 * Host's requests; observations a reader opens deliver only to it and end when it closes.
 */
export class Readers extends Context.Service<
  Readers,
  {
    /** Admits the token hashing to `tokenHash` from `origin`; a reused grant id replaces it. */
    readonly grant: (
      input: AgentRuntimeOperations["readers.grant"]["input"],
    ) => Effect.Effect<AgentRuntimeOperations["readers.grant"]["output"], Error>;
    /** Whether the grant existed; its readers close with `READER_CLOSE.revoked`. */
    readonly revoke: (grantId: string) => Effect.Effect<boolean>;
    readonly open: Effect.Effect<number>;
    readonly attach: (attachment: ReaderAttachment) => Effect.Effect<void>;
    readonly serve: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
  }
>()("@nodex/agent-runtime/Readers") {
  static readonly layer = Layer.effect(
    Readers,
    Effect.gen(function* () {
      const server = yield* HttpServer.HttpServer;
      const url = NetAddress.isInetAddress(server.address)
        ? `ws://127.0.0.1:${server.address.port}${READER_PATH}`
        : `ws://127.0.0.1${READER_PATH}`;
      const attached = yield* Deferred.make<ReaderAttachment>();
      const grants = new Map<string, Grant>();
      let connections = 0;

      const endAll = (grant: Grant, code: number) =>
        Effect.forEach([...grant.readers], (end) => end(code), { discard: true });

      /** Compares the presented token against every grant without short-circuiting on bytes. */
      const authorize = (token: string, origin: string | undefined) => {
        const presented = hashToken(token);
        let matched: Grant | undefined;
        for (const grant of grants.values())
          if (timingSafeEqual(presented, grant.tokenHash)) matched = grant;
        return matched !== undefined && matched.origin === origin ? matched : undefined;
      };

      const connect = Effect.fnUntraced(function* (
        socket: Socket.Socket,
        request: HttpServerRequest.HttpServerRequest,
      ) {
        const transport = NodeHttpServerRequest.toIncomingMessage(request).socket;
        const writer = yield* socket.writer;
        const reader = yield* socket.reader;
        const ended = yield* Deferred.make<number>();
        const end = (code: number) => Deferred.succeed(ended, code).pipe(Effect.asVoid);
        yield* Effect.addFinalizer(() => end(CLOSE_BUSY));
        const send = (frame: ReaderServerFrame) =>
          Effect.suspend(() => {
            if (Deferred.isDoneUnsafe(ended)) return Effect.void;
            // WebSocket.send queues writes synchronously. Close a lagging reader so it can
            // resume from its cursor, without holding up any other window's observations.
            if (transport.writableLength >= MAX_WRITE_BACKLOG_BYTES) return end(CLOSE_BUSY);
            return writer
              .write(encodeJsonLine(frame).slice(0, -1))
              .pipe(Effect.catch(() => end(CLOSE_BUSY)));
          });
        const buffered: Array<string | Uint8Array> = [];
        const next = Effect.suspend(() =>
          buffered.length > 0
            ? Effect.succeed(buffered.shift()!)
            : reader.pull.pipe(
                Effect.map(([first, ...rest]) => {
                  buffered.push(...rest);
                  return first;
                }),
              ),
        );
        const frameOf = (data: string | Uint8Array) =>
          typeof data === "string" ? Option.getOrUndefined(decodeFrame(data)) : undefined;

        const session = Effect.gen(function* () {
          const hello = yield* next.pipe(Effect.timeoutOption(READER_HELLO_TIMEOUT_MS));
          const frame = Option.isSome(hello) ? frameOf(hello.value) : undefined;
          if (frame?.type !== "hello") return READER_CLOSE.unauthorized;
          const { admission, runtimeId, runtimeGeneration } = yield* Deferred.await(attached);
          const grant = authorize(frame.token, request.headers.origin);
          if (grant === undefined) return READER_CLOSE.unauthorized;
          if (grant.readers.size >= MAX_READERS_PER_GRANT) return CLOSE_BUSY;
          grant.readers.add(end);
          yield* Effect.addFinalizer(() => Effect.sync(() => grant.readers.delete(end)));
          // Closing this connection ends every observation it opened.
          const observations = yield* FiberMap.make<string>();
          const run = yield* FiberSet.makeRuntimePromise();
          const requestOrigin: RequestOrigin = {
            key: `reader:${++connections}`,
            client: {
              notify: (notification) =>
                isReaderNotification(notification)
                  ? send({ type: "notification", notification })
                  : Effect.void,
              observations,
            },
            // Closing a reader interrupts its outstanding replies. A lost window cannot
            // stop the Runtime, so keep the interruption local to this connection.
            reply: (response) =>
              run(
                send(
                  response.success
                    ? { type: "response", ...response }
                    : {
                        type: "response",
                        id: response.id,
                        success: false,
                        error: {
                          message: response.error.message,
                          ...(response.error.tag === undefined ? {} : { tag: response.error.tag }),
                          ...(response.error.code === undefined
                            ? {}
                            : { code: response.error.code }),
                          ...(response.error.retryable === undefined
                            ? {}
                            : { retryable: response.error.retryable }),
                        },
                      },
                ),
              ).catch(() => undefined),
          };
          yield* Effect.addFinalizer(() => Effect.sync(() => admission.forget(requestOrigin)));
          yield* send({ type: "welcome", runtimeId, runtimeGeneration });
          const requests = Effect.gen(function* () {
            while (true) {
              const request = frameOf(yield* next);
              if (request?.type !== "request") return READER_CLOSE.protocol;
              const { type: _type, class: requestClass, ...envelope } = request;
              // A reader reads for someone looking at a window unless it says otherwise.
              yield* Effect.promise(() =>
                admission.submit(
                  { ...envelope, class: requestClass ?? "interactive" },
                  requestOrigin,
                ),
              );
            }
          });
          return yield* Effect.raceFirst(requests, Deferred.await(ended));
        });
        // A transport loss needs no close frame; a refusal says why.
        const code = yield* session.pipe(Effect.orElseSucceed(() => undefined));
        yield* end(code ?? CLOSE_BUSY);
        if (code !== undefined)
          yield* writer.write(new Socket.CloseEvent(code)).pipe(Effect.ignore);
      });

      return Readers.of({
        grant: Effect.fn("Readers.grant")(function* ({ grantId, tokenHash, origin }) {
          const replaced = grants.get(grantId);
          if (replaced === undefined && grants.size >= MAX_GRANTS)
            return yield* Effect.fail(new Error("Too many windows are reading."));
          grants.set(grantId, {
            tokenHash: Buffer.from(tokenHash, "hex"),
            origin,
            readers: new Set(),
          });
          if (replaced !== undefined) yield* endAll(replaced, READER_CLOSE.revoked);
          return { url };
        }),
        revoke: Effect.fn("Readers.revoke")(function* (grantId) {
          const grant = grants.get(grantId);
          if (grant === undefined) return false;
          grants.delete(grantId);
          yield* endAll(grant, READER_CLOSE.revoked);
          return true;
        }),
        open: Effect.sync(() =>
          [...grants.values()].reduce((open, grant) => open + grant.readers.size, 0),
        ),
        attach: (attachment) => Deferred.succeed(attached, attachment).pipe(Effect.asVoid),
        serve: Effect.fn("Readers.serve")(function* (request) {
          if (request.headers.upgrade?.toLowerCase() !== "websocket")
            return HttpServerResponse.empty({ status: 426 });
          const socket = yield* Effect.option(request.upgrade);
          if (Option.isNone(socket)) return HttpServerResponse.empty({ status: 426 });
          yield* connect(socket.value, request).pipe(
            Effect.scoped,
            Effect.orElseSucceed(() => undefined),
          );
          return HttpServerResponse.empty();
        }),
      });
    }),
  );

  /** The reader route on the Runtime's loopback HTTP server. */
  static readonly routes = Layer.unwrap(
    Effect.gen(function* () {
      const readers = yield* Readers;
      return HttpRouter.add("GET", READER_PATH, readers.serve);
    }),
  );
}
