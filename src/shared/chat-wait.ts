import type { components } from "@nodex/core-protocol";

type SessionWait = components["schemas"]["SessionWait"];
type CoreChatWait = components["schemas"]["ChatWait"];
type CoreSessionWaits = Extract<components["schemas"]["WaitReadValue"], { kind: "session" }>;

export type ChatWaitCondition = SessionWait["condition"];

/** A chat's earliest live Wait, as its sidebar row, hover card and Aerial view show it. */
export interface ChatWait {
  readonly waitId: string;
  /** What the chat waits for, such as "CI on PR #374"; a time Wait's label is its ISO moment. */
  readonly label: string;
  readonly condition: ChatWaitCondition;
  /** When the Wait began, in Unix ms. */
  readonly sinceMs: number;
  /** When Nodex wakes the chat anyway, in Unix ms. */
  readonly deadlineAtMs: number;
  /** How the condition stood when Nodex last looked, such as "8 of 11 checks finished". */
  readonly summary: string | null;
}

/**
 * Whether a time Wait's label is its ISO moment. Any other label is words, such as the subject of a
 * Wait that watched a command before Waits watched only pull requests and times.
 */
export const isWaitMomentLabel = (label: string): boolean =>
  /^\d{4}-\d{2}-\d{2}T/u.test(label) && Number.isFinite(Date.parse(label));

/** One of a chat's Waits, as its Thread Summary lists it. */
export interface ChatWaitEntry extends ChatWait {
  /** `waiting`, or how it ended. A live Wait that has ended is waking its chat. */
  readonly state: CoreChatWait["state"];
  /** The pull request a CI, review or merge Wait watches. */
  readonly pullRequestUrl: string | null;
  /** A pause on the chat's work holds its wake until the work resumes. */
  readonly held: boolean;
  /** When it ended, in Unix ms. */
  readonly endedAtMs: number | null;
  /** Why it was stopped, went overdue or broke. */
  readonly endReason: string | null;
  /** Why its wake's last attempt could not reach the chat. */
  readonly wakeError: string | null;
}

/**
 * A chat's Waits: the ones Nodex still keeps, the ones whose wake could not reach the chat, and the
 * 20 that ended most recently.
 */
export interface SessionWaits {
  /** Still waiting, or ended with the wake on its way to the chat. */
  readonly live: readonly ChatWaitEntry[];
  /**
   * Ended, but their wake could not reach the chat: until a Run starts in the chat or a person
   * stops them or wakes the chat with them again.
   */
  readonly stranded: readonly ChatWaitEntry[];
  readonly ended: readonly ChatWaitEntry[];
}

export const chatWaitFromSession = (wait: SessionWait | null | undefined): ChatWait | null =>
  wait
    ? {
        waitId: wait.wait_id,
        label: wait.label,
        condition: wait.condition,
        sinceMs: wait.since_ms,
        deadlineAtMs: wait.deadline_at_ms,
        summary: wait.condition === "time" ? null : wait.summary || null,
      }
    : null;

const chatWaitEntryFromCore = (wait: CoreChatWait): ChatWaitEntry => ({
  waitId: wait.id,
  label: wait.label,
  condition: wait.condition.kind,
  sinceMs: wait.created_at_ms,
  deadlineAtMs: wait.deadline_at_ms,
  summary: wait.condition.kind === "time" ? null : wait.observation?.summary || null,
  state: wait.state,
  pullRequestUrl: "pull_request" in wait.condition ? wait.condition.pull_request.url : null,
  held: wait.held,
  endedAtMs: wait.ended_at_ms ?? null,
  endReason: wait.end_reason ?? null,
  wakeError: wait.wake?.error ?? null,
});

export const sessionWaitsFromCore = (value: CoreSessionWaits): SessionWaits => ({
  live: value.live.map(chatWaitEntryFromCore),
  stranded: value.stranded.map(chatWaitEntryFromCore),
  ended: value.ended.map(chatWaitEntryFromCore),
});
