import type { AgentRuntimeMethod, AgentRuntimeRequestClass } from "./Interface.ts";

/**
 * Reads quick by nature, answered from the execution store alone. Work that is slow by nature,
 * such as generating text, importing history or searching, is deliberately absent.
 */
export const AGENT_RUNTIME_WATCHABLE_READS: ReadonlySet<AgentRuntimeMethod> =
  new Set<AgentRuntimeMethod>([
    "thread.read",
    "thread.snapshot",
    "thread.control",
    "thread.read-details",
    "thread.history",
    "thread.timeline",
    "thread.queue",
    "thread.queued-preview",
    "thread.run-message",
    "thread.message-turns",
    "threads.latest-replies",
    "thread.questions.list",
    "thread.prompt-index",
    "thread.item",
    "thread.item.full",
    "thread.item.content",
    "thread.now",
    "thread.attachment",
    "thread.usage",
    "tasks.overview",
    "tasks.overviews",
    "execution.recent-runs",
    "events.observe",
  ]);

/** A request frame's class; anything but `interactive` is background. */
export const agentRuntimeRequestClass = (value: unknown): AgentRuntimeRequestClass =>
  value === "interactive" ? "interactive" : "background";

/**
 * A read someone is looking at a blank surface for: a watchable read that interactive work asked
 * for. It reads on the store's foreground lane, and Main judges the process by how long it takes.
 * Background work asking for the same read, such as a monitor or a reconciliation, reads on the
 * background lane, so it never queues ahead of a person on the lane kept for them.
 */
export const isAgentRuntimeWatchedRead = (
  method: unknown,
  requestClass: AgentRuntimeRequestClass,
): boolean =>
  requestClass === "interactive" &&
  typeof method === "string" &&
  AGENT_RUNTIME_WATCHABLE_READS.has(method as AgentRuntimeMethod);

/**
 * Requests a caller may abandon: `request.cancel` with the request's id drops one still waiting
 * for a slot and interrupts one that is running. Each only computes an answer for its caller and
 * changes nothing a later request relies on, so an abandoned one stops instead of holding a slot
 * or the store's read lane for a result nobody will read. Every other request runs to its end
 * once sent.
 */
export const isAgentRuntimeCancellableRequest = (method: unknown): boolean =>
  method === "text.generate-structured" || method === "sessions.search";
