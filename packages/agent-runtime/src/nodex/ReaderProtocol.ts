import type {
  AgentRuntimeMethod,
  AgentRuntimeNotification,
  AgentRuntimeOperations,
  AgentRuntimeRequestClass,
} from "./Interface.ts";

/**
 * A window's own connection to the Runtime for reading chats.
 *
 * The Desktop Host grants each window of its personal Space a reader: a loopback WebSocket
 * address and a 256-bit token. The window then reads snapshots, history and items and observes
 * transcripts here directly, so chat content never passes through the Host. Commands and anything
 * that needs Core stay on the Host. A grant lasts until the Host revokes it or the Runtime process
 * ends; the token travels only in the first frame, never in the address.
 */
export const READER_PATH = "/reader";

/** The reads a granted window may make. Everything else is refused before dispatch. */
export const READER_METHODS = [
  "thread.snapshot",
  "thread.control",
  "thread.read-details",
  "thread.history",
  "thread.item",
  "thread.prompt-index",
  "thread.queue",
  "thread.queued-preview",
  "thread.run-message",
  "events.observe",
  "events.unobserve",
] as const satisfies readonly AgentRuntimeMethod[];
export type ReaderMethod = (typeof READER_METHODS)[number];
/** Which of a window's reads someone waits for, by the same rule as the Host's own. */
export { isAgentRuntimeWatchedRead } from "./WatchedReads.ts";

export const isReaderMethod = (method: string): method is ReaderMethod =>
  (READER_METHODS as readonly string[]).includes(method);

/** How long a new connection may take to present its token before the Runtime closes it. */
export const READER_HELLO_TIMEOUT_MS = 5_000;

/** Close codes a reader may see; any other close is a transport loss to retry. */
export const READER_CLOSE = {
  /** The token was missing, unknown, revoked, or the Origin did not match its grant. */
  unauthorized: 4401,
  /** A frame broke the protocol; retrying the same frame would fail the same way. */
  protocol: 4400,
  /** The Host revoked the grant, such as when its window closed or changed Space. */
  revoked: 4403,
} as const;

/**
 * The error code of a read whose Thread the Runtime does not hold. Core names a new chat's
 * Thread just before the Runtime creates it, so a window can ask in between: the chat is
 * readable a moment later, and the Host answers this read once it is.
 */
export const READER_THREAD_MISSING = "thread-missing";

export type ReaderClientFrame =
  | { readonly type: "hello"; readonly token: string }
  | {
      readonly [M in ReaderMethod]: {
        readonly type: "request";
        readonly id: string;
        readonly method: M;
        readonly input: AgentRuntimeOperations[M]["input"];
        /** Absent means interactive: a reader waits on someone's own action unless it says not. */
        readonly class?: AgentRuntimeRequestClass;
      };
    }[ReaderMethod];

/** Observation notifications a reader receives for the subscriptions it opened. */
export type ReaderNotification = Extract<
  AgentRuntimeNotification,
  {
    readonly type:
      | "event"
      | "event.resume"
      | "event.item-patch"
      | "event.invalidation"
      | "event.error";
  }
>;

export type ReaderServerFrame =
  | {
      readonly type: "welcome";
      readonly runtimeId: string;
      readonly runtimeGeneration: string;
    }
  | {
      readonly type: "response";
      readonly id: string;
      readonly success: true;
      readonly output: unknown;
    }
  | {
      readonly type: "response";
      readonly id: string;
      readonly success: false;
      readonly error: {
        readonly message: string;
        readonly tag?: string;
        readonly code?: string;
        readonly retryable?: boolean;
      };
    }
  | { readonly type: "notification"; readonly notification: ReaderNotification };

/** What the Host hands a window: where to connect and what to present there. */
export interface ReaderGrant {
  readonly url: string;
  readonly token: string;
  readonly runtimeId: string;
  readonly runtimeGeneration: string;
}
