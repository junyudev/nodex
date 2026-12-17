import { projectCodexMarkdownToPlainText } from "./codex-markdown-text";
import { defineMessage } from "./i18n/messages";
import { stripHtmlComments, thoughtHeadingSources } from "./thought-heading";

/** The status line of a Thought whose text names no heading. */
export const THOUGHT_STATUS_FALLBACK = "Thinking";

export const THOUGHT_STATUS_FALLBACK_MESSAGE = defineMessage({
  id: "shared.thoughtPresentation.thinking",
  defaultMessage: "Thinking",
});

/**
 * The latest heading a Thought names, as plain text.
 *
 * Summarized reasoning that is written as headed sections names what the Agent is doing in each
 * heading, so that heading is the Thought's status line. Prose thinking has no heading and none is
 * derived from it: its sentences are content, which never becomes a status line.
 */
export function resolveThoughtHeading(markdown: string | null | undefined): string | null {
  if (!markdown) return null;
  for (const heading of thoughtHeadingSources(markdown)) {
    const text = projectCodexMarkdownToPlainText(heading);
    if (text) return text;
  }
  return null;
}

/** The single line that stands for a live Thought: its latest heading, or generic Thinking. */
export function resolveThoughtStatusLine(markdown: string | null | undefined): string {
  return resolveThoughtHeading(markdown) ?? THOUGHT_STATUS_FALLBACK;
}

const EXCERPT_SOURCE_CHARS = 600;

/**
 * One line that previews a settled Thought in a list of work: its latest heading, or the start of
 * its prose. Display truncates it to the row; only a bounded prefix of long thinking is read.
 */
export function resolveThoughtExcerpt(markdown: string | null | undefined): string | null {
  if (!markdown) return null;
  const heading = resolveThoughtHeading(markdown);
  if (heading !== null) return heading;
  const text = projectCodexMarkdownToPlainText(
    stripHtmlComments(markdown).slice(0, EXCERPT_SOURCE_CHARS),
  );
  return text || null;
}
