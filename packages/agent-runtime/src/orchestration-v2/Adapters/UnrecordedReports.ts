import type * as ProviderAdapter from "@nodex/provider-core/server/ProviderAdapter";
import type { MessageId, NodeId, ThreadId, TurnItemId } from "@nodex/runtime-contracts";
import { providerEventThreadId } from "../ProviderEventBuffer.ts";

type Report = ProviderAdapter.ProviderAdapterV2Event;
export type UnrecordedItem = Extract<Report, { type: "turn_item.updated" }>;

const subjectKey = (type: Report["type"], id: string) => `${type}:${id}`;
const subjectId = (event: Report): string | undefined => {
  switch (event.type) {
    case "app_thread.created":
      return event.appThread.id;
    case "provider_thread.updated":
      return event.providerThread.id;
    case "provider_turn.updated":
      return event.providerTurn.id;
    case "node.updated":
      return event.node.id;
    case "subagent.updated":
      return event.subagent.id;
    case "message.updated":
      return event.message.id;
    case "turn_item.updated":
      return event.turnItem.id;
    case "plan.updated":
      return event.plan.id;
    case "runtime_request.updated":
      return event.runtimeRequest.id;
    default:
      return undefined;
  }
};

/**
 * What an Agent reported and keeps no record of: its subagents, its questions, work still going
 * on, text cut short. An observer that missed output reads finished work back from the Agent's
 * own record and everything else from here. Each subject keeps only its newest version, in the
 * order the subjects first appeared.
 */
export class UnrecordedReports {
  readonly #newest = new Map<string, Report>();

  keep(event: Report): void {
    const id = subjectId(event);
    if (id !== undefined) this.#newest.set(subjectKey(event.type, id), event);
  }

  /** The Agent's own record has this item now. */
  forgetItem(item: {
    readonly nodeId: NodeId;
    readonly turnItemId: TurnItemId;
    readonly messageId: MessageId;
  }): void {
    this.#newest.delete(subjectKey("node.updated", item.nodeId));
    this.#newest.delete(subjectKey("turn_item.updated", item.turnItemId));
    this.#newest.delete(subjectKey("message.updated", item.messageId));
  }

  forgetThreads(threads: ReadonlySet<ThreadId>): void {
    for (const [key, event] of this.#newest) {
      const threadId = providerEventThreadId(event);
      if (threadId !== undefined && threads.has(threadId)) this.#newest.delete(key);
    }
  }

  /** The items of these chats. Each belongs at its place among the finished ones. */
  items(threads: ReadonlySet<ThreadId>): ReadonlyArray<UnrecordedItem> {
    return this.#about(threads)
      .filter((event) => event.type === "turn_item.updated")
      .map((event) => {
        // Whoever asks holds no earlier text that this one could continue.
        const { textAppend: _textAppend, ...whole } = event;
        return whole;
      });
  }

  /** Everything else about these chats, which must be known before their items. */
  state(threads: ReadonlySet<ThreadId>): ReadonlyArray<Report> {
    return this.#about(threads).filter((event) => event.type !== "turn_item.updated");
  }

  #about(threads: ReadonlySet<ThreadId>): ReadonlyArray<Report> {
    return [...this.#newest.values()].filter((event) => {
      const threadId = providerEventThreadId(event);
      return threadId !== undefined && threads.has(threadId);
    });
  }
}
