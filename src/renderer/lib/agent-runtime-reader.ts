import type { AgentRuntimeOperations } from "@nodex/agent-runtime/contracts";
import {
  isAgentRuntimeWatchedRead,
  READER_CLOSE,
  READER_HELLO_TIMEOUT_MS,
  READER_THREAD_MISSING,
  type ReaderClientFrame,
  type ReaderGrant,
  type ReaderMethod,
  type ReaderNotification,
  type ReaderServerFrame,
} from "@nodex/agent-runtime/reader-protocol";
import { createUuidV7 } from "../../shared/uuid-v7";

/** Why a reader could not answer. `retryable` failures come from the connection, not the read. */
export class AgentRuntimeReaderError extends Error {
  constructor(
    message: string,
    readonly reason: "unavailable" | "closed" | "refused" | "missing",
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "AgentRuntimeReaderError";
  }
}

/** What an observer hears: its notifications, then `closed` once if the connection ends first. */
export type ReaderObservation = ReaderNotification | { readonly type: "closed" };

/** How a chat read waits: `background` when nobody is looking at the chat it reads. */
export interface AgentRuntimeReadOptions {
  readonly background?: boolean;
}

export interface AgentRuntimeReader {
  request<M extends ReaderMethod>(
    method: M,
    input: AgentRuntimeOperations[M]["input"],
    options?: AgentRuntimeReadOptions,
  ): Promise<AgentRuntimeOperations[M]["output"]>;
  observe(
    input: AgentRuntimeOperations["events.observe"]["input"],
    listener: (observation: ReaderObservation) => void,
    options?: AgentRuntimeReadOptions,
  ): Promise<() => void>;
  /** Ends the connection if it belongs to another Runtime process than `generation`. */
  follow(generation: string | null): void;
  close(): void;
}

export interface ReaderSocket {
  send(data: string): void;
  close(code?: number): void;
  addEventListener(type: "open", listener: () => void): void;
  addEventListener(type: "message", listener: (event: { readonly data: unknown }) => void): void;
  addEventListener(type: "close", listener: (event: { readonly code: number }) => void): void;
}

interface Connection {
  readonly socket: ReaderSocket;
  readonly generation: string;
  readonly pending: Map<
    string,
    { readonly resolve: (output: unknown) => void; readonly reject: (cause: unknown) => void }
  >;
  readonly observers: Map<string, (observation: ReaderObservation) => void>;
  closed: boolean;
  idle: ReturnType<typeof setTimeout> | null;
}

export interface AgentRuntimeReaderOptions {
  /** The window's grant from its Host, or null when this window has no reader. */
  readonly grant: () => Promise<ReaderGrant | null>;
  /**
   * Hears which reads someone has been waiting for, longest first, each time that changes. The
   * Host sees neither these reads nor their answers, and judges the Runtime by who waits for it.
   */
  readonly waiting: (reads: readonly string[]) => void;
  readonly socket?: (url: string) => ReaderSocket;
  readonly helloTimeoutMs?: number;
  readonly idleMs?: number;
  readonly now?: () => number;
}

/** How long a window without a reader reads through its Host before asking for one again. */
const UNAVAILABLE_RETRY_MS = 30_000;
/**
 * A connection with nothing to read or observe closes after this long, so an open window never
 * keeps an otherwise idle Runtime from stopping; the next read connects again.
 */
export const READER_IDLE_MS = 60_000;
/** A read answered sooner than this kept nobody waiting. */
const WAITING_READ_MS = 1_000;

/**
 * A window's direct connection to the Agent Runtime for reading chats. It connects on first use
 * with a grant from the Host, answers each request on that connection, and routes each
 * subscription's notifications to its observer. When the connection ends, pending reads fail as
 * retryable and every observer hears `closed` once; the next read connects again with a fresh
 * grant, so a restarted Runtime is followed without anything else noticing.
 */
export function createAgentRuntimeReader(options: AgentRuntimeReaderOptions): AgentRuntimeReader {
  const createSocket =
    options.socket ?? ((url: string) => new WebSocket(url) as unknown as ReaderSocket);
  const now = options.now ?? Date.now;
  const idleMs = options.idleMs ?? READER_IDLE_MS;
  const helloTimeoutMs = options.helloTimeoutMs ?? READER_HELLO_TIMEOUT_MS;
  let current: Connection | null = null;
  let opening: Promise<Connection> | null = null;
  let handshake: Connection | null = null;
  let epoch = 0;
  let expectedGeneration: string | null = null;
  /** A window refused a reader does not ask again until this time or a new Runtime process. */
  let unavailableUntil = 0;
  /** The reads someone waits for, in the order they were asked for. */
  const waiting = new Set<string>();
  let reporting = false;

  /** Reports once for all that changes together, as when a connection ends with every read. */
  const reportWaiting = () => {
    if (reporting) return;
    reporting = true;
    queueMicrotask(() => {
      reporting = false;
      options.waiting([...waiting]);
    });
  };

  /** Counts a read among those waited for once it takes long; the returned function ends that. */
  const watch = (id: string) => {
    const timer = setTimeout(() => {
      waiting.add(id);
      reportWaiting();
    }, WAITING_READ_MS);
    return () => {
      clearTimeout(timer);
      if (waiting.delete(id)) reportWaiting();
    };
  };

  const end = (connection: Connection, reason: string) => {
    if (connection.closed) return;
    connection.closed = true;
    if (connection.idle !== null) clearTimeout(connection.idle);
    connection.idle = null;
    if (current === connection) current = null;
    const error = new AgentRuntimeReaderError(reason, "closed", true);
    for (const { reject } of connection.pending.values()) reject(error);
    connection.pending.clear();
    const observers = [...connection.observers.values()];
    connection.observers.clear();
    for (const observer of observers) observer({ type: "closed" });
  };

  /** Starts the idle countdown when a connection has nothing left to answer or deliver. */
  const settle = (connection: Connection) => {
    if (connection.idle !== null) clearTimeout(connection.idle);
    connection.idle = null;
    if (connection.closed || connection.pending.size > 0 || connection.observers.size > 0) return;
    connection.idle = setTimeout(() => {
      connection.socket.close(1000);
      end(connection, "The reader was idle");
    }, idleMs);
  };

  const receive = (connection: Connection, frame: ReaderServerFrame) => {
    if (frame.type === "response") {
      const pending = connection.pending.get(frame.id);
      if (!pending) return;
      connection.pending.delete(frame.id);
      settle(connection);
      if (frame.success) pending.resolve(frame.output);
      else
        pending.reject(
          new AgentRuntimeReaderError(
            frame.error.message,
            frame.error.code === READER_THREAD_MISSING ? "missing" : "refused",
            frame.error.retryable ?? false,
          ),
        );
      return;
    }
    if (frame.type === "notification")
      connection.observers.get(frame.notification.subscriptionId)?.(frame.notification);
  };

  const unavailable = () =>
    new AgentRuntimeReaderError("No reader for this window", "unavailable", true);
  const open = async (attempt: number): Promise<Connection> => {
    if (now() < unavailableUntil) throw unavailable();
    const grant = await options.grant().catch(() => null);
    if (
      attempt !== epoch ||
      (grant && expectedGeneration && grant.runtimeGeneration !== expectedGeneration)
    )
      throw unavailable();
    if (!grant) {
      unavailableUntil = now() + UNAVAILABLE_RETRY_MS;
      throw unavailable();
    }
    const socket = createSocket(grant.url);
    return await new Promise<Connection>((resolve, reject) => {
      const connection: Connection = {
        socket,
        generation: grant.runtimeGeneration,
        pending: new Map(),
        observers: new Map(),
        closed: false,
        idle: null,
      };
      handshake = connection;
      let welcomed = false;
      const timer = setTimeout(() => {
        end(connection, "The Runtime did not answer");
        socket.close(READER_CLOSE.protocol);
        reject(new AgentRuntimeReaderError("The Runtime did not answer", "closed", true));
      }, helloTimeoutMs);
      socket.addEventListener("open", () => {
        if (!connection.closed)
          socket.send(
            JSON.stringify({ type: "hello", token: grant.token } satisfies ReaderClientFrame),
          );
      });
      socket.addEventListener("message", (event) => {
        if (connection.closed) return;
        let frame: ReaderServerFrame;
        try {
          frame = JSON.parse(String(event.data)) as ReaderServerFrame;
        } catch {
          socket.close(READER_CLOSE.protocol);
          return;
        }
        if (welcomed) return receive(connection, frame);
        if (
          frame.type !== "welcome" ||
          frame.runtimeId !== grant.runtimeId ||
          frame.runtimeGeneration !== grant.runtimeGeneration
        ) {
          end(connection, "Unexpected Runtime identity");
          socket.close(READER_CLOSE.protocol);
          reject(unavailable());
          return;
        }
        handshake = null;
        welcomed = true;
        clearTimeout(timer);
        current = connection;
        resolve(connection);
      });
      socket.addEventListener("close", (event) => {
        clearTimeout(timer);
        if (welcomed) return end(connection, "The Runtime connection ended");
        reject(
          new AgentRuntimeReaderError(
            "The Runtime refused this window",
            event.code === READER_CLOSE.unauthorized || event.code === READER_CLOSE.revoked
              ? "refused"
              : "closed",
            true,
          ),
        );
      });
    });
  };

  const connect = (): Promise<Connection> => {
    if (opening) return opening;
    const attempt = epoch;
    opening = open(attempt).finally(() => {
      if (attempt !== epoch) return;
      opening = null;
      handshake = null;
    });
    return opening;
  };

  const disconnect = () => {
    epoch += 1;
    opening = null;
    const connection = current ?? handshake;
    handshake = null;
    if (!connection) return;
    end(connection, "The Runtime connection ended");
    connection.socket.close(1000);
  };

  const send = <T>(connection: Connection, frame: ReaderClientFrame & { type: "request" }) => {
    const answer = new Promise<T>((resolve, reject) => {
      if (connection.closed)
        return reject(new AgentRuntimeReaderError("The Runtime connection ended", "closed", true));
      connection.pending.set(frame.id, { resolve: resolve as (output: unknown) => void, reject });
      settle(connection);
      try {
        connection.socket.send(JSON.stringify(frame));
      } catch (cause) {
        connection.pending.delete(frame.id);
        settle(connection);
        reject(cause);
      }
    });
    return isAgentRuntimeWatchedRead(frame.method, frame.class ?? "interactive")
      ? answer.finally(watch(frame.id))
      : answer;
  };

  return {
    async request(method, input, requestOptions) {
      const connection = current ?? (await connect());
      return await send(connection, {
        type: "request",
        id: createUuidV7(),
        method,
        input,
        ...(requestOptions?.background ? { class: "background" as const } : {}),
      } as ReaderClientFrame & { type: "request" });
    },
    async observe(input, listener, requestOptions) {
      const connection = current ?? (await connect());
      // The Runtime names a subscription after the request that opened it, and may notify before
      // it answers, so the observer listens under that name from the start.
      const id = createUuidV7();
      connection.observers.set(id, listener);
      let subscriptionId: string;
      try {
        ({ subscriptionId } = await send<AgentRuntimeOperations["events.observe"]["output"]>(
          connection,
          {
            type: "request",
            id,
            method: "events.observe",
            input,
            ...(requestOptions?.background ? { class: "background" as const } : {}),
          },
        ));
      } catch (cause) {
        connection.observers.delete(id);
        settle(connection);
        throw cause;
      }
      if (subscriptionId !== id && !connection.closed) {
        connection.observers.delete(id);
        connection.observers.set(subscriptionId, listener);
      }
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        connection.observers.delete(subscriptionId);
        if (connection.closed) return;
        settle(connection);
        void send(connection, {
          type: "request",
          id: createUuidV7(),
          method: "events.unobserve",
          input: { subscriptionId },
        }).catch(() => {});
      };
    },
    follow(generation) {
      unavailableUntil = 0;
      const connection = current ?? handshake;
      expectedGeneration = generation;
      if (connection && generation !== null && connection.generation !== generation) disconnect();
    },
    close: disconnect,
  };
}
