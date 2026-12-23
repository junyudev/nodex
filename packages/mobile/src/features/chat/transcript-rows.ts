import type { ChatItem, ChatState } from "@nodex/mobile-protocol";

import { plainMarkdownText } from "../../markdown/parse";
import type { GalleryImage } from "../../navigation/types";
import type { ChatOutboxEntry } from "../../runtime";
import { chatGallery } from "./chat-images";
import { workSummary } from "./steps";

export type WorkItem = Extract<ChatItem, { kind: "activity" | "thinking" }>;

export type TranscriptRow =
  | {
      readonly type: "user";
      readonly id: string;
      readonly item: Extract<ChatItem, { kind: "user" }>;
    }
  | { readonly type: "user"; readonly id: string; readonly entry: ChatOutboxEntry }
  | {
      readonly type: "assistant";
      readonly id: string;
      readonly item: Extract<ChatItem, { kind: "assistant" }>;
    }
  | {
      readonly type: "notice";
      readonly id: string;
      readonly item: Extract<ChatItem, { kind: "notice" }>;
    }
  | {
      /** A run of tool steps and reasoning, collapsed to one line until opened. */
      readonly type: "work";
      readonly id: string;
      readonly items: readonly WorkItem[];
      readonly images: readonly GalleryImage[];
      readonly running: boolean;
      readonly failedCount: number;
      /** The step the line names: the one under way, or the only one there is. */
      readonly current: WorkItem | null;
      readonly title: string;
    }
  | { readonly type: "working"; readonly id: "working" };

const isWork = (item: ChatItem): item is WorkItem =>
  item.kind === "activity" || item.kind === "thinking";

/** A step still at work, whose output keeps arriving until it ends. */
export const isRunningStep = (item: ChatItem): boolean =>
  item.kind === "activity" && item.status === "running";

const isItemRunning = (item: WorkItem): boolean =>
  item.kind === "activity" ? isRunningStep(item) : item.streaming;

// A whole line of bold text, still open while it streams, or an ATX heading, either one quoted.
const HEADING_LINE = /^(?:>\s*)*(?:\*\*(?<strong>[^*\n]+?)(?:\*\*)?|#{1,6}\s+(?<atx>\S.*))$/u;
const THOUGHT_EXCERPT_SOURCE = 600;

/**
 * The latest heading a thought names, as plain text. Reasoning summarized in headed sections names
 * what the Agent is doing in each heading; prose thinking has none.
 */
export const thoughtHeading = (text: string): string | null => {
  const lines = text
    .replace(/<!--[\s\S]*?(?:-->|$)/gu, "")
    .split(/\r\n|\r|\n|[\u2028\u2029\u0085]/u);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const match = HEADING_LINE.exec(lines[index]?.trim() ?? "");
    const heading = match?.groups?.strong ?? match?.groups?.atx;
    const plain = heading ? plainMarkdownText(heading) : "";
    if (plain) return plain;
  }
  return null;
};

/**
 * How a step reads in a stretch of work, as on the desktop: a thought by its latest heading or the
 * start of its prose, as plain text; a tool step by its title.
 */
export const stepTitle = (item: WorkItem): string =>
  item.kind === "activity"
    ? item.title
    : (thoughtHeading(item.text) ??
      (plainMarkdownText(item.text.slice(0, THOUGHT_EXCERPT_SOURCE)) || "Thought"));

const headline = (item: WorkItem): string =>
  item.kind === "activity"
    ? item.title
    : (thoughtHeading(item.text) ?? (item.streaming ? "Thinking" : "Thought"));

/** The step a run of work is known by while it is under way, or when it is all there was. */
const currentStep = (items: readonly WorkItem[], live: boolean): WorkItem | null =>
  (live ? items.findLast(isItemRunning) : undefined) ??
  (items.length === 1 ? (items[0] ?? null) : null);

/** One line for a run of work: what it is doing now, the one thing it did, or all it did. */
export const workTitle = (items: readonly WorkItem[], live = true): string => {
  const current = currentStep(items, live);
  if (current) return headline(current);
  const steps = items.filter((item) => item.kind === "activity");
  return steps.length === 0 ? "Thought" : workSummary(steps);
};

/**
 * Turns transcript items into list rows, oldest first. Adjacent work collapses into one row whose id
 * is its first item's, so an opened group stays open as more steps arrive. While a Run is active and
 * nothing is visibly moving, a trailing row says so; that is never left to a stale spinner. A chat
 * this phone can no longer follow is shown as it was last seen, with nothing in motion.
 */
export const transcriptRows = (
  items: readonly ChatItem[],
  state: Pick<ChatState, "status"> | null,
  live = true,
  outbox: readonly ChatOutboxEntry[] = [],
): readonly TranscriptRow[] => {
  const rows: TranscriptRow[] = [];
  let work: WorkItem[] = [];
  const flush = () => {
    const first = work[0];
    if (!first) return;
    rows.push({
      type: "work",
      id: `work:${first.id}`,
      items: work,
      images: chatGallery(work),
      running: live && work.some(isItemRunning),
      failedCount: work.filter((item) => item.kind === "activity" && item.status === "failed")
        .length,
      current: currentStep(work, live),
      title: workTitle(work, live),
    });
    work = [];
  };
  for (const item of items) {
    if (isWork(item)) {
      work.push(item);
      continue;
    }
    flush();
    if (item.kind === "user")
      rows.push({
        type: "user",
        id: item.messageId === null ? item.id : `message:${item.messageId}`,
        item,
      });
    else if (item.kind === "assistant") rows.push({ type: "assistant", id: item.id, item });
    else rows.push({ type: "notice", id: item.id, item });
  }
  flush();
  for (const entry of outbox) rows.push({ type: "user", id: `message:${entry.messageId}`, entry });
  const last = rows.at(-1);
  const moving =
    (last?.type === "assistant" && last.item.streaming) || (last?.type === "work" && last.running);
  if (live && state?.status === "running" && !moving) rows.push({ type: "working", id: "working" });
  return rows;
};
