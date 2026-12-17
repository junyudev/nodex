const LINE_BREAK = /\r\n|\r|\n|[\u2028\u2029\u0085]/u;
// A whole line of bold text, still open while it streams, or an ATX heading, either one quoted.
const HEADING_LINE = /^(?:>\s*)*(?:\*\*(?<strong>[^*\n]+?)(?:\*\*)?|#{1,6}\s+(?<atx>\S.*))$/u;

export function stripHtmlComments(markdown: string): string {
  return markdown.replace(/<!--[\s\S]*?(?:-->|$)/gu, (comment) => comment.replace(/[^\r\n]/gu, ""));
}

/**
 * The headings a Thought names, latest first, each as its raw inline Markdown.
 *
 * Summarized reasoning that is written as headed sections names what the Agent is doing in each
 * heading. This module has no dependencies, so the execution runtime names a live Thought by the
 * same rule the transcript does.
 */
export function* thoughtHeadingSources(markdown: string): Generator<string> {
  const lines = stripHtmlComments(markdown).split(LINE_BREAK);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const match = HEADING_LINE.exec(lines[index]?.trim() ?? "");
    const heading = (match?.groups?.strong ?? match?.groups?.atx)?.trim();
    if (heading) yield heading;
  }
}
