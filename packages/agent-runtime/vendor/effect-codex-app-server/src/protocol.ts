import * as BoundedQueue from "@nodex/runtime-shared/BoundedQueue";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberMap from "effect/FiberMap";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Schema from "effect/Schema";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";

import * as CodexError from "./errors.ts";
import { JsonRpcId, JsonRpcResponseEnvelope } from "./_internal/shared.ts";
const isJsonRpcId = Schema.is(JsonRpcId);
const isJsonRpcResponseEnvelope = Schema.is(JsonRpcResponseEnvelope);
const isCodexAppServerError = Schema.is(CodexError.CodexAppServerError);
const MAX_BUFFERED_RAW_MESSAGES = 32;

export interface CodexAppServerProtocolLogEvent {
  readonly direction: "incoming" | "outgoing";
  readonly stage: "raw" | "decoded" | "decode_failed";
  readonly payload: unknown;
}

export interface CodexAppServerIncomingNotification {
  readonly method: string;
  readonly params?: unknown;
}

export interface CodexAppServerIncomingRequest {
  readonly id: string | number;
  readonly method: string;
  readonly params?: unknown;
}

export interface CodexAppServerPatchedProtocolOptions {
  readonly stdio: Stdio.Stdio;
  readonly terminationError?: Effect.Effect<CodexError.CodexAppServerError>;
  readonly logIncoming?: boolean;
  readonly logOutgoing?: boolean;
  readonly logger?: (event: CodexAppServerProtocolLogEvent) => Effect.Effect<void, never>;
  readonly onNotification?: (
    notification: CodexAppServerIncomingNotification,
  ) => Effect.Effect<void, never>;
  readonly onRequest?: (
    request: CodexAppServerIncomingRequest,
  ) => Effect.Effect<unknown, CodexError.CodexAppServerError>;
  readonly onTermination?: (error: CodexError.CodexAppServerError) => Effect.Effect<void, never>;
}

export interface CodexAppServerPatchedProtocol {
  readonly termination: Effect.Effect<never, CodexError.CodexAppServerError>;
  readonly incomingNotifications: Stream.Stream<
    CodexAppServerIncomingNotification,
    CodexError.CodexAppServerError
  >;
  readonly incomingRequests: Stream.Stream<
    CodexAppServerIncomingRequest,
    CodexError.CodexAppServerError
  >;
  readonly request: (
    method: string,
    payload?: unknown,
  ) => Effect.Effect<unknown, CodexError.CodexAppServerError>;
  readonly notify: (
    method: string,
    payload?: unknown,
  ) => Effect.Effect<void, CodexError.CodexAppServerError>;
  readonly respond: (
    requestId: string | number,
    result: unknown,
  ) => Effect.Effect<void, CodexError.CodexAppServerError>;
  readonly respondError: (
    requestId: string | number,
    error: CodexError.CodexAppServerRequestError,
  ) => Effect.Effect<void, CodexError.CodexAppServerError>;
}

interface CodexAppServerPendingRequest {
  readonly deferred: Deferred.Deferred<unknown, CodexError.CodexAppServerError>;
  readonly method: string;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isIncomingRequest(value: unknown): value is CodexAppServerIncomingRequest {
  if (!isObject(value) || typeof value.method !== "string") {
    return false;
  }
  return isJsonRpcId(value.id);
}

function isIncomingNotification(value: unknown): value is CodexAppServerIncomingNotification {
  return isObject(value) && typeof value.method === "string" && !("id" in value);
}

function isIncomingResponse(value: unknown): value is typeof JsonRpcResponseEnvelope.Type {
  return isJsonRpcResponseEnvelope(value);
}

const encodeJsonString = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const decodeJsonString = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

const encodeWireMessage = (
  message: Record<string, unknown>,
): Effect.Effect<string, CodexError.CodexAppServerProtocolParseError> =>
  encodeJsonString(message).pipe(
    Effect.map((encoded) => `${encoded}\n`),
    Effect.mapError((cause) => {
      const method = typeof message.method === "string" ? message.method : undefined;
      const requestId =
        typeof message.id === "string" || typeof message.id === "number"
          ? String(message.id)
          : undefined;
      return CodexError.CodexAppServerProtocolParseError.fromSchemaError(
        "encode-wire-message",
        cause,
        {
          ...(method === undefined ? {} : { method }),
          ...(requestId === undefined ? {} : { requestId }),
        },
      );
    }),
  );

const decodeWireMessage = (
  line: string,
): Effect.Effect<unknown, CodexError.CodexAppServerProtocolParseError> =>
  decodeJsonString(line).pipe(
    Effect.mapError((cause) =>
      CodexError.CodexAppServerProtocolParseError.fromSchemaError("decode-wire-message", cause),
    ),
  );

const normalizeIncomingError = (
  error: unknown,
  operation: CodexError.CodexAppServerTransportOperation,
): CodexError.CodexAppServerError =>
  isCodexAppServerError(error)
    ? error
    : new CodexError.CodexAppServerTransportError({
        operation,
        cause: error,
      });

const RESPONSE_HEAD = /^\s*\{(?:"jsonrpc":"2\.0",)?"id":(?:(\d+)|"([^"\\]*)"),"result":/u;
const RESPONSE_HEAD_CHARS = 256;

/** The request an undecodable frame answers, read from the start the App Server always writes. */
const oversizedResponseId = (fragments: ReadonlyArray<string>): string | undefined => {
  let head = "";
  for (const fragment of fragments) {
    head += fragment.slice(0, RESPONSE_HEAD_CHARS - head.length);
    if (head.length >= RESPONSE_HEAD_CHARS) break;
  }
  const match = RESPONSE_HEAD.exec(head);
  return match?.[1] ?? match?.[2];
};

const toProtocolMessage = (
  requestId: string | number,
  fields: {
    readonly result?: unknown;
    readonly error?: CodexError.CodexAppServerProtocolErrorShape;
  },
): { readonly [key: string]: unknown } => ({
  id: requestId,
  ...(fields.result !== undefined ? { result: fields.result } : {}),
  ...(fields.error !== undefined ? { error: fields.error } : {}),
});

export const makeCodexAppServerPatchedProtocol = Effect.fn("makeCodexAppServerPatchedProtocol")(
  function* (
    options: CodexAppServerPatchedProtocolOptions,
  ): Effect.fn.Return<CodexAppServerPatchedProtocol, never, Scope.Scope> {
    const protocolScope = yield* Scope.Scope;
    const requestHandlerScope = yield* Scope.fork(protocolScope, "parallel");
    const overflowError = (
      cause: BoundedQueue.BufferOverflow,
      operation: CodexError.CodexAppServerTransportOperation = "read-input-stream",
    ): CodexError.CodexAppServerError =>
      new CodexError.CodexAppServerTransportError({ operation, cause });
    const outgoing = yield* BoundedQueue.make<string, CodexError.CodexAppServerError>({
      label: "Codex outgoing",
      maxBytes: BoundedQueue.MAX_PROMPT_BYTES,
      mapOverflow: (cause) => overflowError(cause, "write-output-stream"),
    });
    const incomingNotifications = yield* BoundedQueue.broadcast<
      CodexAppServerIncomingNotification,
      CodexError.CodexAppServerError
    >({
      label: "Codex notifications",
      maxBytes: BoundedQueue.MAX_PROMPT_BYTES,
      mapOverflow: overflowError,
    });
    const incomingRequests = yield* BoundedQueue.broadcast<
      CodexAppServerIncomingRequest,
      CodexError.CodexAppServerError
    >({
      label: "Codex requests",
      maxBytes: BoundedQueue.MAX_PROMPT_BYTES,
      mapOverflow: overflowError,
    });
    const pending = yield* Ref.make(new Map<string, CodexAppServerPendingRequest>());
    const nextRequestId = yield* Ref.make(1);
    const remainder: Array<string> = [];
    let remainderBytes = 0;
    /** The rest of a frame whose request already failed for its size. */
    let discardingFrame = false;
    const terminationHandled = yield* Ref.make(false);
    const terminationFailure = yield* Ref.make(Option.none<CodexError.CodexAppServerError>());
    const terminationSignal = yield* Deferred.make<void>();
    const activeRequestHandlers = yield* Ref.make({ count: 0, bytes: 0 });
    const requestHandlers = yield* FiberMap.make<string | number>().pipe(
      Scope.provide(requestHandlerScope),
    );

    const logProtocol = (event: CodexAppServerProtocolLogEvent) => {
      if (event.direction === "incoming" && !options.logIncoming) {
        return Effect.void;
      }
      if (event.direction === "outgoing" && !options.logOutgoing) {
        return Effect.void;
      }
      return (
        options.logger?.(event) ??
        Effect.logDebug("Codex App Server protocol event").pipe(Effect.annotateLogs({ event }))
      );
    };

    const failAllPending = (error: CodexError.CodexAppServerError) =>
      Ref.get(pending).pipe(
        Effect.flatMap((current) =>
          Effect.forEach([...current.values()], ({ deferred }) => Deferred.fail(deferred, error), {
            discard: true,
          }),
        ),
        Effect.andThen(Ref.set(pending, new Map())),
      );

    const handleTermination = (classify: () => Effect.Effect<CodexError.CodexAppServerError>) =>
      Ref.modify(terminationHandled, (handled) => {
        if (handled) {
          return [Effect.void, true] as const;
        }
        return [
          Effect.gen(function* () {
            const error = yield* classify();
            yield* Ref.set(terminationFailure, Option.some(error));
            yield* failAllPending(error);
            yield* BoundedQueue.fail(outgoing, error);
            yield* incomingNotifications.fail(error);
            yield* incomingRequests.fail(error);
            remainder.length = 0;
            remainderBytes = 0;
            yield* Deferred.succeed(terminationSignal, undefined);
            yield* Scope.close(requestHandlerScope, Exit.void).pipe(
              Effect.forkIn(protocolScope, { startImmediately: true }),
              Effect.asVoid,
            );
            if (options.onTermination) {
              yield* options.onTermination(error);
            }
          }),
          true,
        ] as const;
      }).pipe(Effect.flatten);

    const termination = Deferred.await(terminationSignal).pipe(
      Effect.andThen(Ref.get(terminationFailure)),
      Effect.flatMap((failure) =>
        Effect.fail(
          Option.getOrElse(failure, () => new CodexError.CodexAppServerInputStreamEndedError({})),
        ),
      ),
    );

    // Exhausted peer-consumption budgets make every pending request unobservable.
    const retireTransport = (error: CodexError.CodexAppServerError) =>
      handleTermination(() => Effect.succeed(error)).pipe(Effect.andThen(termination));

    const overload = (
      label: string,
      maxItems = BoundedQueue.DEFAULT_MAX_ITEMS,
      maxBytes = BoundedQueue.DEFAULT_MAX_BYTES,
    ) =>
      new CodexError.CodexAppServerRequestError({
        code: -32001,
        errorMessage: "Server overloaded; retry later.",
        cause: new BoundedQueue.BufferOverflow({ label, maxItems, maxBytes }),
      });

    const offerOutgoing = (message: Record<string, unknown>) =>
      Effect.gen(function* () {
        const failure = yield* Ref.get(terminationFailure);
        if (Option.isSome(failure)) return yield* failure.value;

        yield* logProtocol({
          direction: "outgoing",
          stage: "decoded",
          payload: message,
        });
        const encoded = yield* encodeWireMessage(message);
        yield* logProtocol({
          direction: "outgoing",
          stage: "raw",
          payload: encoded,
        });
        const accepted = yield* BoundedQueue.offer(outgoing, encoded);
        if (accepted) return;
        const overflow = yield* BoundedQueue.failure(outgoing);
        return yield* retireTransport(
          Option.getOrElse(overflow, () => new CodexError.CodexAppServerInputStreamEndedError({})),
        );
      });

    const removePending = (requestId: string) =>
      Ref.update(pending, (current) => {
        if (!current.has(requestId)) {
          return current;
        }
        const next = new Map(current);
        next.delete(requestId);
        return next;
      });

    const resolvePending = (
      requestId: string,
      handler: (pendingRequest: CodexAppServerPendingRequest) => Effect.Effect<void>,
    ) =>
      Ref.modify(pending, (current) => {
        const pendingRequest = current.get(requestId);
        if (!pendingRequest) {
          return [Effect.void, current] as const;
        }
        const next = new Map(current);
        next.delete(requestId);
        return [handler(pendingRequest), next] as const;
      }).pipe(Effect.flatten);

    const respond = (requestId: string | number, result: unknown) =>
      offerOutgoing(toProtocolMessage(requestId, { result }));

    const respondError = (
      requestId: string | number,
      error: CodexError.CodexAppServerRequestError,
    ) => offerOutgoing(toProtocolMessage(requestId, { error: error.toProtocolError() }));

    const handleResponse = (response: typeof JsonRpcResponseEnvelope.Type) => {
      const requestId = String(response.id);
      const protocolError = response.error;
      if (protocolError !== undefined) {
        return resolvePending(requestId, ({ deferred, method }) =>
          Deferred.fail(
            deferred,
            CodexError.CodexAppServerRequestError.fromProtocolError(
              protocolError,
              method,
              requestId,
            ),
          ),
        );
      }
      return resolvePending(requestId, ({ deferred }) =>
        Deferred.succeed(deferred, response.result),
      );
    };

    // An oversized reply is request-local; a full writer queue retires the transport.
    const offerNativeResponse = (message: Record<string, unknown>) =>
      Effect.gen(function* () {
        const encoded = yield* encodeWireMessage(message);
        if (BoundedQueue.encodedBytes(encoded) > outgoing.maxBytes)
          return yield* overload("Codex outgoing response", outgoing.maxItems, outgoing.maxBytes);
        return yield* offerOutgoing(message);
      });
    const respondNativeError = (
      requestId: string | number,
      error: CodexError.CodexAppServerRequestError,
    ) => offerNativeResponse(toProtocolMessage(requestId, { error: error.toProtocolError() }));

    const containResponseFailure = (error: CodexError.CodexAppServerError) =>
      Effect.logWarning("Codex native response could not be admitted", { cause: error });

    const handleRequest = (request: CodexAppServerIncomingRequest) =>
      Effect.gen(function* () {
        // Observers are diagnostic subscribers; losing one cannot reject native work.
        yield* incomingRequests.offer(request);
        const handler = options.onRequest;
        if (!handler) return;
        const bytes = BoundedQueue.encodedBytes(request);
        const accepted = yield* Ref.modify(activeRequestHandlers, (state) =>
          state.count >= MAX_BUFFERED_RAW_MESSAGES ||
          state.bytes + bytes > BoundedQueue.DEFAULT_MAX_BYTES
            ? ([false, state] as const)
            : ([true, { count: state.count + 1, bytes: state.bytes + bytes }] as const),
        );
        if (!accepted) {
          yield* respondNativeError(
            request.id,
            overload("Codex active native requests", MAX_BUFFERED_RAW_MESSAGES),
          ).pipe(Effect.catch(containResponseFailure));
          return;
        }
        yield* handler(request).pipe(
          Effect.matchCauseEffect({
            onFailure: (cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.interrupt
                : respondNativeError(
                    request.id,
                    CodexError.CodexAppServerRequestError.internalError(
                      "Native request handler failed.",
                      undefined,
                      { method: request.method, cause },
                    ),
                  ),
            onSuccess: (result) =>
              offerNativeResponse(toProtocolMessage(request.id, { result })).pipe(
                Effect.catch((error) =>
                  respondNativeError(
                    request.id,
                    CodexError.CodexAppServerRequestError.fromAppServerError(error, request.method),
                  ),
                ),
              ),
          }),
          Effect.ensuring(
            Ref.update(activeRequestHandlers, (state) => ({
              count: Math.max(0, state.count - 1),
              bytes: Math.max(0, state.bytes - bytes),
            })),
          ),
          Effect.catch(containResponseFailure),
          FiberMap.run(requestHandlers, request.id),
        );
      });

    const releaseResolvedRequest = (notification: CodexAppServerIncomingNotification) =>
      notification.method === "serverRequest/resolved" &&
      isObject(notification.params) &&
      isJsonRpcId(notification.params.requestId)
        ? FiberMap.remove(requestHandlers, notification.params.requestId)
        : Effect.void;

    const handleNotification = (notification: CodexAppServerIncomingNotification) =>
      releaseResolvedRequest(notification).pipe(
        Effect.andThen(incomingNotifications.offer(notification)),
        Effect.andThen(options.onNotification ? options.onNotification(notification) : Effect.void),
        Effect.asVoid,
      );

    const routeMessage = Effect.fnUntraced(function* (message: unknown) {
      if (Option.isSome(yield* Ref.get(terminationFailure))) return;
      if (isIncomingRequest(message)) return yield* handleRequest(message);
      if (isIncomingNotification(message)) return yield* handleNotification(message);
      if (isIncomingResponse(message)) return yield* handleResponse(message);
      return yield* CodexError.CodexAppServerProtocolParseError.fromUnroutableMessage(message);
    });

    const handleLine = (line: string): Effect.Effect<void, CodexError.CodexAppServerError> => {
      if (line.trim().length === 0) {
        return Effect.void;
      }
      return logProtocol({
        direction: "incoming",
        stage: "raw",
        payload: line,
      }).pipe(
        Effect.flatMap(() => decodeWireMessage(line)),
        Effect.tap((decoded) =>
          logProtocol({
            direction: "incoming",
            stage: "decoded",
            payload: decoded,
          }),
        ),
        Effect.tapErrorTag("CodexAppServerProtocolParseError", (error) =>
          logProtocol({
            direction: "incoming",
            stage: "decode_failed",
            payload: {
              operation: error.operation,
              ...(error.method === undefined ? {} : { method: error.method }),
              ...(error.requestId === undefined ? {} : { requestId: error.requestId }),
              ...(error.issueCount === undefined ? {} : { issueCount: error.issueCount }),
              ...(error.issueKinds === undefined ? {} : { issueKinds: error.issueKinds }),
              ...(error.maximumPathDepth === undefined
                ? {}
                : { maximumPathDepth: error.maximumPathDepth }),
            },
          }),
        ),
        Effect.flatMap(routeMessage),
      );
    };

    /** Bounds a frame before it is joined or decoded. */
    const retainFragment = Effect.fnUntraced(function* (fragment: string) {
      if (discardingFrame) return;
      remainderBytes += BoundedQueue.encodedBytes(fragment);
      if (remainderBytes > BoundedQueue.MAX_PROMPT_BYTES) {
        const requestId = oversizedResponseId([...remainder, fragment]);
        // Losing a notification or request would silently corrupt the conversation, so the
        // connection retires. A reply belongs to one caller, who can ask for less.
        if (requestId === undefined)
          return yield* overflowError(
            new BoundedQueue.BufferOverflow({
              label: "Codex wire frame",
              maxItems: 1,
              maxBytes: BoundedQueue.MAX_PROMPT_BYTES,
            }),
          );
        remainder.length = 0;
        remainderBytes = 0;
        discardingFrame = true;
        return yield* resolvePending(requestId, ({ deferred, method }) =>
          Deferred.fail(
            deferred,
            new CodexError.CodexAppServerResponseTooLargeError({
              method,
              maxBytes: BoundedQueue.MAX_PROMPT_BYTES,
            }),
          ),
        );
      }
      // Coalesce tiny chunks so partial-frame fragments also have a count bound.
      if (remainder.length === BoundedQueue.DEFAULT_MAX_ITEMS)
        remainder.splice(0, remainder.length, remainder.join(""));
      remainder.push(fragment);
    });

    yield* options.stdio.stdin.pipe(
      Stream.interruptWhen(Deferred.await(terminationSignal)),
      Stream.decodeText(),
      Stream.runForEach((chunk) =>
        Effect.gen(function* () {
          let start = 0;
          for (
            let newline = chunk.indexOf("\n");
            newline !== -1;
            newline = chunk.indexOf("\n", start)
          ) {
            yield* retainFragment(chunk.slice(start, newline));
            start = newline + 1;
            if (discardingFrame) {
              discardingFrame = false;
              continue;
            }
            const line = remainder.join("").replace(/\r$/, "");
            remainder.length = 0;
            remainderBytes = 0;
            yield* handleLine(line);
          }
          if (start < chunk.length) yield* retainFragment(chunk.slice(start));
        }),
      ),
      Effect.matchEffect({
        onFailure: (error) =>
          handleTermination(() =>
            Effect.succeed(normalizeIncomingError(error, "read-input-stream")),
          ),
        onSuccess: () =>
          Effect.sync(() => {
            const line = remainder.join("");
            remainder.length = 0;
            return line;
          }).pipe(
            Effect.flatMap(handleLine),
            Effect.matchEffect({
              onFailure: (error) => handleTermination(() => Effect.succeed(error)),
              onSuccess: () =>
                handleTermination(
                  () =>
                    options.terminationError ??
                    Effect.succeed(new CodexError.CodexAppServerInputStreamEndedError({})),
                ),
            }),
          ),
      }),
      Effect.forkScoped,
    );

    yield* BoundedQueue.stream(outgoing).pipe(
      Stream.run(options.stdio.stdout()),
      Effect.catch((error) =>
        handleTermination(() =>
          Effect.succeed(normalizeIncomingError(error, "write-output-stream")),
        ),
      ),
      Effect.forkScoped,
    );

    const request = (method: string, payload?: unknown) =>
      Effect.gen(function* () {
        const requestId = yield* Ref.modify(
          nextRequestId,
          (current) => [current, current + 1] as const,
        );
        const deferred = yield* Deferred.make<unknown, CodexError.CodexAppServerError>();
        const admitted = yield* Ref.modify(pending, (current) =>
          current.size >= BoundedQueue.DEFAULT_MAX_ITEMS
            ? ([false, current] as const)
            : ([true, new Map(current).set(String(requestId), { deferred, method })] as const),
        );
        if (!admitted)
          return yield* retireTransport(
            overflowError(
              new BoundedQueue.BufferOverflow({
                label: "Codex pending requests",
                maxItems: BoundedQueue.DEFAULT_MAX_ITEMS,
                maxBytes: BoundedQueue.DEFAULT_MAX_BYTES,
              }),
            ),
          );
        return yield* offerOutgoing({
          id: requestId,
          method,
          ...(payload !== undefined ? { params: payload } : {}),
        }).pipe(
          Effect.andThen(Deferred.await(deferred)),
          Effect.ensuring(removePending(String(requestId))),
        );
      });

    const notify = (method: string, payload?: unknown) =>
      offerOutgoing({
        method,
        ...(payload !== undefined ? { params: payload } : {}),
      });

    return {
      termination,
      incomingNotifications: incomingNotifications.stream,
      incomingRequests: incomingRequests.stream,
      request,
      notify,
      respond,
      respondError,
    } satisfies CodexAppServerPatchedProtocol;
  },
);
