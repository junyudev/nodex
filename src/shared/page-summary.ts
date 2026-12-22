import type { DatabasePageSummary } from "./types";
import { extractMarkdownText, markdownPreview } from "./nodex-markdown";

export function summarizePageDescription(
  description: string,
): Pick<DatabasePageSummary, "descriptionPreview" | "descriptionLength" | "hasDescription"> {
  const preview = markdownPreview(extractMarkdownText(description));
  return {
    descriptionPreview: preview,
    descriptionLength: description.length,
    hasDescription: description.trim().length > 0,
  };
}
