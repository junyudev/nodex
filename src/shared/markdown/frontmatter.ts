/**
 * Where YAML front matter sits at the top of Markdown text: a `---` line, the YAML, and a closing
 * `---` or `...` line. Offsets are UTF-16 code units; a leading byte-order mark precedes `start`.
 */
export type FrontmatterLocation =
  | { readonly kind: "none"; readonly bodyStart: number }
  | { readonly kind: "unclosed" }
  | {
      readonly kind: "closed";
      readonly yamlStart: number;
      /** The YAML, including the line ending before the closing delimiter. */
      readonly yaml: string;
      readonly bodyStart: number;
    };

export function locateFrontmatter(text: string): FrontmatterLocation {
  const start = text.startsWith("\uFEFF") ? 1 : 0;
  const opener = /^---[ \t]*(?:\r\n|\r|\n|$)/u.exec(text.slice(start));
  if (!opener) return { kind: "none", bodyStart: start };

  const yamlStart = start + opener[0].length;
  const rest = text.slice(yamlStart);
  const closer = /(^|\r\n|\r|\n)(?:---|\.\.\.)[ \t]*(?:\r\n|\r|\n|$)/u.exec(rest);
  if (!closer) return { kind: "unclosed" };
  return {
    kind: "closed",
    yamlStart,
    yaml: rest.slice(0, closer.index + closer[1]!.length),
    bodyStart: yamlStart + closer.index + closer[0].length,
  };
}
