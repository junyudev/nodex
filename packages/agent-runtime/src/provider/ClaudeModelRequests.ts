import type { SDKMessage, SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import type {
  ProviderAdapterV2ModelRequest,
  ProviderAdapterV2ModelRequestTokens as Tokens,
} from "@nodex/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";

/** Claude Code writes some replies itself, and a gateway can leave the model out. */
const isModel = (model: unknown): model is string =>
  typeof model === "string" && model !== "" && model !== "<synthetic>";

type Speed = ProviderAdapterV2ModelRequest["speed"];

export interface ClaudeModelRequest {
  /** The tool call whose subagent made the request, or null when it is the chat's or unknown. */
  readonly parentToolUseId: string | null;
  /** Replaced once Claude's running totals account for the whole request. */
  request: ProviderAdapterV2ModelRequest;
}

export interface ClaudeModelRequestNews {
  readonly requests: readonly ClaudeModelRequest[];
  /** Requests that became complete with this message, whether or not they were taken before. */
  readonly completed: readonly ClaudeModelRequest[];
}

const NO_NEWS: ClaudeModelRequestNews = { requests: [], completed: [] };

interface OpenResponse {
  readonly id: string;
  readonly model: string;
  readonly speed: Speed;
  readonly tokens: Tokens;
  readonly timing: ProviderAdapterV2ModelRequest["timing"];
  lastFrameAt: DateTime.Utc;
}

const EMPTY: Tokens = {
  uncachedInput: 0,
  cachedInput: 0,
  cacheCreation: 0,
  output: 0,
  reasoning: 0,
};
const KINDS = Object.keys(EMPTY) as readonly (keyof Tokens)[];

const combine = (a: Tokens, b: Tokens, each: (a: number, b: number) => number): Tokens => ({
  uncachedInput: each(a.uncachedInput, b.uncachedInput),
  cachedInput: each(a.cachedInput, b.cachedInput),
  cacheCreation: each(a.cacheCreation, b.cacheCreation),
  output: each(a.output, b.output),
  reasoning: each(a.reasoning, b.reasoning),
});
const plus = (a: Tokens, b: Tokens) => combine(a, b, (x, y) => x + y);
const beyond = (a: Tokens, b: Tokens) => combine(a, b, (x, y) => Math.max(0, x - y));
const isEmpty = (tokens: Tokens) => KINDS.every((kind) => tokens[kind] === 0);

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
const count = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined;

/** The final frame repeats the whole usage, and older versions only what changed since the start. */
function responseTokens(value: unknown, start: Tokens = EMPTY): Tokens {
  const usage = record(value);
  return {
    uncachedInput: count(usage.input_tokens) ?? start.uncachedInput,
    cachedInput: count(usage.cache_read_input_tokens) ?? start.cachedInput,
    cacheCreation: count(usage.cache_creation_input_tokens) ?? start.cacheCreation,
    output: count(usage.output_tokens) ?? start.output,
    reasoning: count(record(usage.output_tokens_details).thinking_tokens) ?? start.reasoning,
  };
}
const responseSpeed = (usage: unknown): Speed =>
  record(usage).speed === "fast" ? "fast" : "standard";

/** Claude totals a model under the name it was asked for, which can carry a context variant. */
const modelKey = (model: string) => model.replace(/\[[^\]]*\]$/, "").trim();

function sessionTotals(result: SDKResultMessage): Map<string, Tokens> {
  const totals = new Map<string, Tokens>();
  for (const [name, usage] of Object.entries(result.modelUsage ?? {})) {
    const key = modelKey(name);
    totals.set(
      key,
      plus(totals.get(key) ?? EMPTY, {
        uncachedInput: count(usage.inputTokens) ?? 0,
        cachedInput: count(usage.cacheReadInputTokens) ?? 0,
        cacheCreation: count(usage.cacheCreationInputTokens) ?? 0,
        output: count(usage.outputTokens) ?? 0,
        reasoning: count(usage.thinkingTokens) ?? 0,
      }),
    );
  }
  return totals;
}

/**
 * Reads one Claude process's model requests from its messages. The chat's own responses stream, so
 * each tells when it began, answered and ended, and its exact tokens. A subagent's arrive whole, as
 * the chat's do when Claude Code falls back from streaming, with exact input but only the first few
 * output tokens. The running totals Claude sends with each result cover everything it was billed
 * for, so what they hold beyond the requests seen here is that missing output, along with requests
 * Claude never shows, such as compaction.
 *
 * Messages are read as they arrive. Their turns can handle them much later and in another order,
 * while the running totals only make sense in the order Claude sent them.
 */
export class ClaudeModelRequests {
  /** Null until known: a resumed session's first result already carries its earlier totals. */
  #baseline: ReadonlyMap<string, Tokens> | null;
  #counted = new Map<string, Tokens>();
  #sinceResult = new Map<string, Tokens>();
  #totals: ReadonlyMap<string, Tokens> = new Map();
  readonly #speeds = new Map<string, Speed>();
  /** Which subagents used each model since the last result that accounted for them. */
  readonly #subagents = new Map<string, Set<string>>();
  #open: OpenResponse | null = null;
  /** A response comes as several messages, one for each content block. */
  readonly #responses = new Set<string>();
  #partlyKnown: ClaudeModelRequest[] = [];
  /** Requests whose own message has not been handled, since the last result. */
  #untaken = new Set<ClaudeModelRequest>();
  readonly #taken = new WeakSet<ClaudeModelRequest>();
  readonly #news = new WeakMap<SDKMessage, ClaudeModelRequestNews>();

  constructor(options: { readonly resumed: boolean }) {
    this.#baseline = options.resumed ? null : new Map();
  }

  /** Call once as a message arrives. */
  observe(message: SDKMessage, now: DateTime.Utc): void {
    const found: ClaudeModelRequest[] = [];
    if (message.type === "stream_event" && message.parent_tool_use_id === null) {
      const { event } = message;
      if (event.type === "message_start") {
        this.#close(found);
        const model = event.message.model;
        if (isModel(model)) {
          this.#responses.add(event.message.id);
          const waitedMs = count(message.ttft_ms);
          this.#open = {
            id: event.message.id,
            model,
            speed: responseSpeed(event.message.usage),
            tokens: responseTokens(event.message.usage),
            timing:
              waitedMs === undefined
                ? null
                : {
                    startedAt: DateTime.subtract(now, { milliseconds: waitedMs }),
                    firstOutputAt: now,
                  },
            lastFrameAt: now,
          };
        }
      } else if (this.#open !== null) {
        this.#open.lastFrameAt = now;
        if (event.type === "message_delta") this.#close(found, event.usage);
      }
    } else if (message.type === "assistant") {
      const parentToolUseId = message.parent_tool_use_id;
      const { id, model, usage } = message.message;
      if (isModel(model) && usage !== undefined && !this.#responses.has(id)) {
        this.#responses.add(id);
        found.push({
          parentToolUseId,
          request: {
            key: id,
            kind: "request",
            subagent: parentToolUseId !== null,
            model,
            speed: responseSpeed(usage),
            tokens: responseTokens(usage),
            complete: false,
            timing: null,
            completedAt: now,
          },
        });
      }
    } else if (message.type === "result") {
      this.#close(found);
    }
    for (const item of found) {
      const { parentToolUseId, request } = item;
      const key = modelKey(request.model);
      this.#count(key, request.tokens);
      this.#speeds.set(key, request.speed);
      if (parentToolUseId !== null)
        this.#subagents.set(key, (this.#subagents.get(key) ?? new Set()).add(parentToolUseId));
      if (!request.complete) this.#partlyKnown.push(item);
      this.#untaken.add(item);
    }
    let completed: readonly ClaudeModelRequest[] = [];
    if (message.type === "result") {
      // Not every message reaches a turn. The result answers for all that came before it.
      found.splice(0, found.length, ...this.#untaken);
      this.#untaken = new Set();
      const remainders = this.#settle(message, now);
      if (remainders !== null) {
        found.push(...remainders);
        completed = this.#partlyKnown;
        this.#partlyKnown = [];
        for (const item of completed) item.request = { ...item.request, complete: true };
      }
    }
    if (found.length > 0 || completed.length > 0)
      this.#news.set(message, { requests: found, completed });
  }

  /** What a message told about requests, once, for the turn that handles it. */
  take(message: SDKMessage): ClaudeModelRequestNews {
    const news = this.#news.get(message);
    if (news === undefined) return NO_NEWS;
    this.#news.delete(message);
    const requests = news.requests.filter((item) => !this.#taken.has(item));
    for (const item of requests) {
      this.#taken.add(item);
      this.#untaken.delete(item);
    }
    return { requests, completed: news.completed };
  }

  /**
   * What a result counted beyond the requests seen so far, or null when its totals cannot be
   * matched with them.
   */
  #settle(result: SDKResultMessage, now: DateTime.Utc): readonly ClaudeModelRequest[] | null {
    const totals = sessionTotals(result);
    // A result for a crash or a failed start can carry no totals at all.
    if ([...totals.values()].every(isEmpty)) return null;
    const before = this.#totals;
    this.#totals = totals;
    if (this.#baseline === null) {
      this.#baseline = new Map(
        [...totals].map(([key, total]) => [key, beyond(total, this.#counted.get(key) ?? EMPTY)]),
      );
      this.#sinceResult = new Map();
      // What these still miss is now part of the baseline.
      this.#partlyKnown = [];
      return null;
    }
    const restarted = [...before].some(([key, total]) =>
      KINDS.some((kind) => (totals.get(key) ?? EMPTY)[kind] < total[kind]),
    );
    if (restarted) {
      this.#baseline = new Map();
      this.#counted = this.#sinceResult;
    }
    this.#sinceResult = new Map();
    // Names that do not line up would count the same tokens twice.
    if ([...this.#counted.keys()].some((key) => !totals.has(key))) return null;

    const remainders: ClaudeModelRequest[] = [];
    for (const [key, total] of totals) {
      const rest = beyond(
        beyond(total, this.#baseline.get(key) ?? EMPTY),
        this.#counted.get(key) ?? EMPTY,
      );
      if (isEmpty({ ...rest, reasoning: 0 })) continue;
      const subagents = this.#subagents.get(key);
      this.#counted.set(key, plus(this.#counted.get(key) ?? EMPTY, rest));
      remainders.push({
        parentToolUseId: subagents?.size === 1 ? [...subagents][0]! : null,
        request: {
          key: `remainder:${result.uuid}:${key}`,
          kind: "remainder",
          subagent: subagents !== undefined,
          model: key,
          speed: this.#speeds.get(key) ?? "standard",
          tokens: { ...rest, reasoning: Math.min(rest.reasoning, rest.output) },
          complete: true,
          timing: null,
          completedAt: now,
        },
      });
    }
    this.#subagents.clear();
    return remainders;
  }

  #count(key: string, tokens: Tokens): void {
    this.#counted.set(key, plus(this.#counted.get(key) ?? EMPTY, tokens));
    this.#sinceResult.set(key, plus(this.#sinceResult.get(key) ?? EMPTY, tokens));
  }

  /** Without final usage the response was cut off, and only what its start said is known. */
  #close(found: ClaudeModelRequest[], finalUsage?: unknown): void {
    const open = this.#open;
    if (open === null) return;
    this.#open = null;
    found.push({
      parentToolUseId: null,
      request: {
        key: open.id,
        kind: "request",
        subagent: false,
        model: open.model,
        speed: open.speed,
        tokens: finalUsage === undefined ? open.tokens : responseTokens(finalUsage, open.tokens),
        complete: finalUsage !== undefined,
        timing: open.timing,
        completedAt: open.lastFrameAt,
      },
    });
  }
}
