import { isMap, parseDocument } from "yaml";
import { readMarkdown, type MarkdownBlock } from "../nodex-markdown";
import { locateFrontmatter } from "./frontmatter";

/**
 * The Blocks a Markdown file becomes. A file reads as a document, as GitHub reads a README: a
 * single newline inside a paragraph is a space. YAML front matter at its top describes the file
 * rather than reading as its text, so it stays whole as a YAML code Block instead of becoming a
 * rule and a heading; empty front matter adds nothing.
 */
export function readMarkdownFile(text: string): MarkdownBlock[] {
  const content = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const location = locateFrontmatter(content);
  if (location.kind !== "closed" || (location.yaml.trim() && !isYamlMapping(location.yaml)))
    return readMarkdown(content, "document");
  const body = content.slice(location.bodyStart);
  return readMarkdown(
    location.yaml.trim() ? `${fenced(location.yaml)}\n${body}` : body,
    "document",
  );
}

function isYamlMapping(yaml: string): boolean {
  const document = parseDocument(yaml);
  return document.errors.length === 0 && isMap(document.contents);
}

/** A YAML code fence longer than any backtick run inside it. */
function fenced(yaml: string): string {
  const longest = Math.max(0, ...Array.from(yaml.matchAll(/`+/gu), ([run]) => run.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}yaml\n${yaml.replace(/(?:\r\n|\r|\n)?$/u, "\n")}${fence}\n`;
}
