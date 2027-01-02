/* @effect-diagnostics asyncFunction:off -- bounded provider HTTP is a Node platform boundary. */
import { z } from "zod";

const MAX_STREAM_CHARACTERS = 1024 * 1024;
/** The model thinks, searches and reads before the search counts as done. */
const TIMEOUT_MS = 60_000;

const StreamEventSchema = z.object({
  type: z.string(),
  item: z
    .object({ type: z.string(), status: z.string().optional().catch(undefined) })
    .optional()
    .catch(undefined),
});

const readEvent = (line: string) => {
  if (!line.startsWith("data:")) return undefined;
  try {
    return StreamEventSchema.safeParse(JSON.parse(line.slice("data:".length))).data;
  } catch {
    return undefined;
  }
};

/** What the endpoint did with a request; undefined when that says nothing about the request. */
type Answer = "searched" | "answered" | "refused" | undefined;

/** Reads the stream only until it settles the question, which also ends the model's work. */
async function readAnswer(response: Response): Promise<Answer> {
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel().catch(() => undefined);
    return response.status === 400 || response.status === 422 ? "refused" : undefined;
  }
  let length = 0;
  let rest = "";
  for await (const text of response.body.pipeThrough(new TextDecoderStream())) {
    length += text.length;
    if (length > MAX_STREAM_CHARACTERS) return undefined;
    const lines = (rest + text).split("\n");
    rest = lines.pop() ?? "";
    for (const event of lines.map(readEvent)) {
      if (event?.type === "response.output_item.done" && event.item?.type === "web_search_call")
        return event.item.status === "completed" ? "searched" : undefined;
      if (event?.type === "response.completed") return "answered";
    }
  }
  return undefined;
}

export interface WebSearchTarget {
  readonly baseUrl: string;
  readonly model: string;
  readonly key: string;
}

/**
 * Whether the endpoint runs the Responses API's hosted web search for a model. Only a completed
 * search proves it, because some services drop tools they do not know and answer anyway. The
 * request is the one Codex sends for a live search, so its answer holds for a real turn, and the
 * provider may bill the search. Undefined is inconclusive.
 */
export async function probeWebSearch(
  { baseUrl, model, key }: WebSearchTarget,
  signal: AbortSignal,
  request = fetch,
): Promise<boolean | undefined> {
  const ask = async (text: string, tools?: readonly unknown[]) =>
    readAnswer(
      await request(`${baseUrl}/responses`, {
        method: "POST",
        redirect: "error",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
        body: JSON.stringify({
          model,
          input: [{ type: "message", role: "user", content: [{ type: "input_text", text }] }],
          ...(tools ? { tools, tool_choice: "auto" } : {}),
          store: false,
          stream: true,
        }),
      }),
    );
  const answer = await ask(
    "Search the web for today's top news headline. After searching, reply with only OK.",
    [{ type: "web_search", external_web_access: true }],
  );
  if (answer === "searched") return true;
  if (answer === "answered") return false;
  // The tool is at fault only if the model answers without it.
  return answer === "refused" && (await ask("Reply OK.")) === "answered" ? false : undefined;
}
