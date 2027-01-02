interface ToolResult {
  readonly content?: readonly { readonly type: string; readonly text?: string }[];
  readonly structuredContent?: unknown;
  readonly isError?: boolean;
}

/**
 * What a tool call gives a Mod's code: its structured content, or else its text, read as JSON
 * when it is JSON. Throws what the tool said when it failed.
 */
export function toolValue(result: unknown): unknown {
  const { content = [], structuredContent, isError } = (result ?? {}) as ToolResult;
  const text = content
    .flatMap((part) => (part.type === "text" ? [part.text ?? ""] : []))
    .join("\n");
  if (isError) throw new Error(text || "The tool failed.");
  if (structuredContent !== undefined) return structuredContent;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
