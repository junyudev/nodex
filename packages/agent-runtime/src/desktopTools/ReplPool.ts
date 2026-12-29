import { randomUUID } from "node:crypto";
import {
  isInputRequiredResult,
  withInputRequired,
  type RequestOptions,
} from "@modelcontextprotocol/client";
import {
  CallToolResultSchema,
  ResultSchema,
  type CallToolRequest,
  type CallToolResult,
  type ElicitRequest,
} from "@modelcontextprotocol/sdk/types.js";
import type { HostDesktopTools } from "@nodex/provider-core/server/ExecutionHost";
import { connectRepl, type ReplOptions } from "./Repl.ts";

type Server = HostDesktopTools["server"];

const leaseTimeout = 5_000;
/** How long a call waits behind another chat's unanswered question before it moves elsewhere. */
const defaultQuestionGraceMs = 5_000;
/** `node_repl` runs these one at a time, whichever chat they come from. */
const queuedTools = new Set(["js", "js_add_node_module_dir", "turn_ended"]);

interface PooledRepl {
  readonly connection: ReturnType<typeof connectRepl>;
  readonly leases: Set<string>;
  /** Calls the REPL has yet to finish, in the order it received them. */
  readonly queue: Set<QueuedCall>;
  /** The lease whose call waits for a person, once other chats should not wait for it. */
  heldBy: string | undefined;
}

interface QueuedCall {
  readonly lease: string;
  readonly tool: string;
  readonly turnedAway: AbortController;
}

/**
 * The call never ran: the REPL is waiting for a person to answer another chat's question, and
 * runs nothing else until they do. It can run in a new lease, which gets another process.
 */
export class ReplHeldError extends Error {}

/** Identifies a launcher, so chats whose host resolved the same one can share what it starts. */
export const serverKey = (server: Server) =>
  JSON.stringify([
    server.command,
    server.args,
    Object.entries(server.env).sort(([a], [b]) => (a < b ? -1 : 1)),
  ]);

/**
 * The REPL processes of a Runtime. A chat holds a lease, which has a kernel, working directory
 * and permission profile of its own; the last lease to leave ends the process. Calls run one at
 * a time across a process. Where the REPL takes a chat's directory only from its process,
 * `shared` is off and every lease has a process.
 */
export function makeReplPool(
  options: Pick<ReplOptions, "home" | "environment" | "shared" | "elicit"> & {
    readonly questionGraceMs?: number;
  },
) {
  const { shared, elicit, questionGraceMs = defaultQuestionGraceMs } = options;
  const joinable = new Map<string, PooledRepl>();
  const repls = new Set<PooledRepl>();
  let closed = false;

  // Chats already using a retired REPL keep it, but no other chat joins.
  const retire = (repl: PooledRepl) => {
    for (const [key, entry] of joinable) if (entry === repl) joinable.delete(key);
  };
  const stop = async (repl: PooledRepl) => {
    retire(repl);
    await repl.connection.close();
    repls.delete(repl);
  };
  const launch = (server: Server, cwd: string | null) => {
    const repl: PooledRepl = {
      connection: connectRepl({ ...options, server, cwd }),
      leases: new Set(),
      queue: new Set(),
      heldBy: undefined,
    };
    repls.add(repl);
    return repl;
  };
  const join = (server: Server) => {
    const key = serverKey(server);
    const known = joinable.get(key);
    if (known?.connection.live()) return known;
    // Each call names its chat's directory, so the process starts in one no chat can write.
    const repl = launch(server, options.home);
    joinable.set(key, repl);
    return repl;
  };

  /** Sends other chats elsewhere, rather than have them wait for someone to notice a question. */
  const hold = (repl: PooledRepl, lease: string) => {
    repl.heldBy = lease;
    retire(repl);
    for (const call of repl.queue) if (mustLeave(repl, call)) call.turnedAway.abort();
  };
  // The end of a turn concerns the kernel it ran in, so its hook waits there.
  const mustLeave = ({ heldBy }: PooledRepl, { lease, tool }: QueuedCall) =>
    heldBy !== undefined && heldBy !== lease && tool !== "turn_ended" && queuedTools.has(tool);
  const answer = async (questions: Readonly<Record<string, unknown>>, signal: AbortSignal) =>
    Object.fromEntries(
      await Promise.all(
        Object.entries(questions).map(async ([key, question]) => {
          const { method, params } = question as ElicitRequest;
          if (method !== "elicitation/create") throw new Error("Unsupported REPL question");
          return [key, await elicit(params, signal)] as const;
        }),
      ),
    );

  const lease = (server: Server, cwd: string | null) => {
    if (closed) throw new Error("Desktop Tool runtime closed");
    const repl = shared ? join(server) : launch(server, cwd);
    const { connection } = repl;
    const { client } = connection;
    const id = randomUUID();
    // Counted before anything is awaited, so another chat leaving cannot stop this process.
    repl.leases.add(id);
    let started = false;
    let released: Promise<void> | undefined;

    const notify = (method: "open" | "release") =>
      client.request(
        { method: `codex/connection/${method}`, params: { leaseId: id } },
        ResultSchema,
        { timeout: leaseTimeout },
      );
    const release = () =>
      (released ??= (async () => {
        repl.leases.delete(id);
        if (repl.leases.size === 0 || !connection.live()) return await stop(repl);
        await connection.ready
          .then(() => notify("release"))
          .catch(() => {
            retire(repl);
          });
      })());
    const ready = (async () => {
      try {
        await connection.ready;
        if (shared) await notify("open");
        if (released) throw new Error("Desktop Tool lease was released");
        started = true;
      } catch {
        if (!released) retire(repl);
        await release();
        throw new Error("Desktop Tool runtime unavailable");
      }
    })();
    ready.catch(() => {});

    const callOwned = (params: CallToolRequest["params"], requestOptions: RequestOptions) =>
      client.request({ method: "tools/call", params }, CallToolResultSchema, requestOptions);

    /**
     * A call that needs a person ends with its questions and is sent again with their answers.
     * The client could do that itself, but it drops the `_meta` that says how long an answer
     * holds. Until the answers arrive the REPL keeps the call and runs nothing else.
     */
    const callShared = async (
      params: CallToolRequest["params"],
      requestOptions: RequestOptions,
      call: QueuedCall,
    ): Promise<CallToolResult> => {
      const signal = AbortSignal.any([
        call.turnedAway.signal,
        ...(requestOptions.signal ? [requestOptions.signal] : []),
      ]);
      const _meta = { ...params._meta, "codex/connectionLease": id };
      let answers = {};
      for (;;) {
        const result = await client.request(
          { method: "tools/call", params: { ...params, _meta, ...answers } },
          withInputRequired(CallToolResultSchema),
          { ...requestOptions, signal, allowInputRequired: true },
        );
        if (!isInputRequiredResult(result)) return result as CallToolResult;
        const grace = setTimeout(() => hold(repl, id), questionGraceMs);
        try {
          answers = {
            inputResponses: await answer(
              result.inputRequests ?? {},
              AbortSignal.any([signal, connection.gone]),
            ),
            requestState: result.requestState,
          };
          signal.throwIfAborted();
        } catch (error) {
          // No request is left to cancel, so only a reset stops the call that is waiting.
          await callOwned(
            { name: "js_reset", arguments: {}, _meta },
            { timeout: leaseTimeout },
          ).catch(() => {
            retire(repl);
          });
          throw error;
        } finally {
          clearTimeout(grace);
          repl.heldBy = undefined;
        }
      }
    };

    return {
      client,
      ready,
      /** Whether this lease can still take calls, or is about to. */
      live: () => !released && connection.live(),
      started: () => started,
      scratchRoot: connection.scratchRoot,
      /** Whether the REPL is running a call of this lease, rather than one queued before it. */
      executing: () => repl.queue.values().next().value?.lease === id,
      async callTool(params: CallToolRequest["params"], requestOptions: RequestOptions) {
        const call: QueuedCall = {
          lease: id,
          tool: params.name,
          turnedAway: new AbortController(),
        };
        if (mustLeave(repl, call)) throw new ReplHeldError();
        if (queuedTools.has(params.name)) repl.queue.add(call);
        try {
          return await (shared ? callShared : callOwned)(params, requestOptions, call);
        } catch (error) {
          throw call.turnedAway.signal.aborted ? new ReplHeldError() : error;
        } finally {
          repl.queue.delete(call);
        }
      },
      /** Ends this lease's kernel, and the process with it when no other lease remains. */
      release,
    };
  };

  return {
    lease,
    async close() {
      closed = true;
      // Let outstanding cancellations reach the REPLs before their stdin closes.
      await Promise.resolve();
      await Promise.all([...repls].map(stop));
    },
  };
}

export type ReplPool = ReturnType<typeof makeReplPool>;
export type ReplLease = ReturnType<ReplPool["lease"]>;

/** One chat's place in the pool. Concurrent callers share its lease, and a crash clears it. */
export function makeRepl(pool: ReplPool, server: Server) {
  let current: ReplLease | undefined;
  let draining: Promise<unknown> = Promise.resolve();
  let closed = false;

  /** Stops the kernel; the next `get` starts a fresh one. */
  const release = async () => {
    const lease = current;
    current = undefined;
    draining = Promise.all([draining, lease?.release()]);
    await draining;
  };

  return {
    async get(cwd: string | null): Promise<ReplLease> {
      // A crashed launcher can leave descendants alive briefly. Drain them before starting again.
      if (current && !current.live()) void release();
      await draining;
      if (closed) throw new Error("Desktop Tool runtime closed");
      const lease = (current ??= pool.lease(server, cwd));
      await lease.ready;
      return lease;
    },
    running: () => (current?.started() && current.live() ? current : undefined),
    release,
    close() {
      closed = true;
      return release();
    },
  };
}
