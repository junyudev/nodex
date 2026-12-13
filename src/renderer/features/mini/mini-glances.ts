import type { ChatSummary } from "@nodex/mobile-protocol";
import type { ReadbackEvent } from "../../../shared/readback";
import type { ReadbackAction } from "../readback/readback-analytics";
import type { ReadbackCloseReason } from "../readback/readback-store";
import { miniChatWorking } from "./mini-model";

/**
 * A working chat worth a glance: its Run's Readback, the opening statement the person's message
 * drew, or a chat Mini just started until it says one. Its card leads the stack for as long as its
 * clock gives it, then leaves, since work under way is not news.
 */
export interface MiniGlance {
  /** The Readback's, or `start:<sessionId>` for a start that has not spoken yet. */
  readonly id: string;
  readonly sessionId: string;
  /** The Run the statement belongs to; Stop reaches only it. Null for a start not yet spoken. */
  readonly runId: string | null;
  /** The agent's own Markdown; null until a start speaks. */
  readonly text: string | null;
  /** Main took it back as its Run ended; it stays only until the chat list shows the ending. */
  readonly ended: boolean;
}

/** A glance is a Readback once its chat has spoken; before that it is Mini's own. */
const isReadback = (glance: MiniGlance): boolean => glance.runId !== null;

export interface MiniGlanceStore {
  readonly getSnapshot: () => readonly MiniGlance[];
  readonly subscribe: (listener: () => void) => () => void;
  /** What Main says: a Readback to show, or one it takes back. */
  readonly apply: (event: ReadbackEvent) => void;
  /** The Host has a chat Mini started: it holds a glance until the chat speaks. */
  readonly start: (sessionId: string) => void;
  /** The person, or the glance's clock, lets it go. */
  readonly close: (id: string, reason: ReadbackCloseReason) => void;
  /** The person stopped the Run the glance describes. */
  readonly stopped: (id: string) => void;
  /** Lets go of glances whose Run the chat list shows has ended. */
  readonly settle: (chats: readonly ChatSummary[]) => void;
}

/**
 * Mini's glances, one per chat. A chat's newer Readback replaces its glance. One Main takes back
 * as its Run ended stays until the chat list catches up, so its card turns into how the Run ended
 * rather than leaving for a moment. Every Readback reports, once, that it showed, what the person
 * did with it and how it left, as a Readback in a window does.
 */
export function createMiniGlanceStore(
  options: { readonly onAction?: (action: ReadbackAction) => void } = {},
): MiniGlanceStore {
  const listeners = new Set<() => void>();
  let glances: readonly MiniGlance[] = [];

  const commit = (next: readonly MiniGlance[], actions: readonly ReadbackAction[]) => {
    const changed = next !== glances;
    glances = next;
    for (const action of actions) options.onAction?.(action);
    if (changed) for (const listener of [...listeners]) listener();
  };
  /** Lets go of the glances that match, each Readback reporting the reason. */
  const leave = (matches: (glance: MiniGlance) => boolean, reason: ReadbackCloseReason) => {
    const leaving = glances.filter(matches);
    if (leaving.length === 0) return;
    commit(
      glances.filter((glance) => !matches(glance)),
      leaving.filter(isReadback).map(() => reason),
    );
  };

  return {
    getSnapshot: () => glances,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    apply: (event) => {
      if (event.type === "withdraw") {
        // Mini's card tells how the Run ended once the chat list has it.
        if (event.reason === "ended")
          commit(
            glances.map((glance) => (glance.id === event.id ? { ...glance, ended: true } : glance)),
            [],
          );
        else leave((glance) => glance.id === event.id, "withdrawn");
        return;
      }
      const { id, sessionId, runId, text } = event.readback;
      if (glances.some((glance) => glance.id === id)) return;
      const replaced = glances.filter((glance) => glance.sessionId === sessionId);
      commit(
        [
          ...glances.filter((glance) => glance.sessionId !== sessionId),
          { id, sessionId, runId, text, ended: false },
        ],
        [...replaced.filter(isReadback).map(() => "replaced" as const), "shown"],
      );
    },
    start: (sessionId) => {
      if (glances.some((glance) => glance.sessionId === sessionId)) return;
      commit(
        [
          ...glances,
          { id: `start:${sessionId}`, sessionId, runId: null, text: null, ended: false },
        ],
        [],
      );
    },
    close: (id, reason) => leave((glance) => glance.id === id, reason),
    stopped: (id) => {
      const glance = glances.find((candidate) => candidate.id === id);
      if (glance && isReadback(glance)) commit(glances, ["stopped"]);
    },
    settle: (chats) =>
      leave((glance) => {
        if (!glance.ended) return false;
        const chat = chats.find((candidate) => candidate.sessionId === glance.sessionId);
        return chat === undefined || !miniChatWorking(chat);
      }, "withdrawn"),
  };
}
