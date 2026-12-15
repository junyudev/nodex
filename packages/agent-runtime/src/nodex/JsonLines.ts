/**
 * JSON Lines from a byte stream, one record per `\n`. Node's readline also ends a line at U+2028
 * and U+2029, which JSON text may contain unescaped inside strings, so it would cut such a record
 * in two; this reader splits only where the format does. A `\r` before the `\n` is dropped, and a
 * final record without a newline is still delivered.
 */
export async function* jsonLines(
  input: AsyncIterable<Uint8Array | string>,
): AsyncGenerator<string, void, undefined> {
  const decoder = new TextDecoder();
  let pending = "";
  for await (const chunk of input) {
    pending += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
    let end = pending.indexOf("\n");
    while (end !== -1) {
      const line = pending.slice(0, end);
      pending = pending.slice(end + 1);
      yield line.endsWith("\r") ? line.slice(0, -1) : line;
      end = pending.indexOf("\n");
    }
  }
  pending += decoder.decode();
  if (pending.length > 0) yield pending.endsWith("\r") ? pending.slice(0, -1) : pending;
}

// Payloads are immutable once encoded, so the text measured for a budget is the text sent.
const encodedPayloads = new WeakMap<object, string>();

const rememberedJson = (value: unknown): string | undefined =>
  value !== null && typeof value === "object" ? encodedPayloads.get(value) : undefined;

/**
 * Compact JSON for a payload a frame will carry as one of its fields. The text is remembered, so
 * `encodeJsonLine` splices it into the frame rather than serializing the payload again; the
 * payload must not change afterwards.
 */
export function encodePayloadJson(value: unknown): string {
  const remembered = rememberedJson(value);
  if (remembered !== undefined) return remembered;
  const text = JSON.stringify(value);
  if (value !== null && typeof value === "object") encodedPayloads.set(value, text);
  return text;
}

/** One record as the Runtime writes it to its host: compact JSON and a line feed. */
export const encodeJsonLine = (value: unknown): string => {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    "toJSON" in value ||
    !Object.values(value).some((field) => rememberedJson(field) !== undefined)
  )
    return `${JSON.stringify(value)}\n`;
  // The same members JSON.stringify writes, in its order, with encoded payloads spliced in.
  const members: string[] = [];
  for (const [key, field] of Object.entries(value)) {
    const text = rememberedJson(field) ?? (JSON.stringify(field) as string | undefined);
    if (text !== undefined) members.push(`${JSON.stringify(key)}:${text}`);
  }
  return `{${members.join(",")}}\n`;
};
