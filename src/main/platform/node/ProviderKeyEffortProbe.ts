/* @effect-diagnostics asyncFunction:off -- bounded provider HTTP is a Node platform boundary. */
import { z } from "zod";
import { CODEX_PERSISTENT_EFFORT, CODEX_REQUEST_EFFORTS } from "../../../shared/agents/codex";
import { CLAUDE_EFFORT_LEVELS } from "../../../shared/claude-models";
import {
  ProviderKeyModelSchema,
  isProviderKeyReasoningEffort,
  type ProviderKeyApi,
  type ProviderKeyModel,
} from "../../../shared/provider-keys";
import { readProviderJson } from "./ProviderKeyModelDiscovery";

const sentinel = "nodex_unknown_effort";
const groupInfo = z.object({
  data: z.array(
    z
      .object({
        model_group: z.string(),
        supported_reasoning_efforts: ProviderKeyModelSchema.shape.requestEfforts.nullish(),
      })
      .passthrough(),
  ),
});
const rejection = z.object({ error: z.object({ message: z.string() }) });

/** A short request in the shape the connection's Agent sends, so its answer holds for a real one. */
interface EffortDialect {
  readonly path: string;
  readonly headers: (key: string) => Record<string, string>;
  /** Without an effort, the same request leaves the choice to the gateway. */
  readonly body: (model: string, effort: string | undefined) => unknown;
  readonly answer: z.ZodType;
  /** The levels to try, lightest first. */
  readonly levels: readonly string[];
  /** Whether the Agent also sends level names beyond its own, which the gateway may list. */
  readonly sendsAnyLevel: boolean;
}

const dialects: Readonly<Record<ProviderKeyApi, EffortDialect>> = {
  responses: {
    path: "/responses",
    headers: () => ({}),
    body: (model, effort) => ({
      model,
      input: "Reply OK.",
      ...(effort ? { reasoning: { effort } } : {}),
      store: false,
      max_output_tokens: 16,
    }),
    answer: z.object({
      object: z.literal("response"),
      status: z.enum(["completed", "incomplete"]),
      error: z.null().optional(),
    }),
    levels: CODEX_REQUEST_EFFORTS,
    sendsAnyLevel: true,
  },
  anthropic: {
    path: "/v1/messages",
    headers: (key) => ({
      "x-api-key": key,
      "anthropic-version": "2023-06-01",
      "anthropic-beta": "effort-2025-11-24",
    }),
    body: (model, effort) => ({
      model,
      messages: [{ role: "user", content: "Reply OK." }],
      thinking: { type: "adaptive" },
      ...(effort ? { output_config: { effort } } : {}),
      max_tokens: 16,
    }),
    answer: z.object({ type: z.literal("message") }),
    levels: CLAUDE_EFFORT_LEVELS,
    // Claude Code replaces a name it does not know with its default.
    sendsAnyLevel: false,
  },
};

export type GatewayEfforts = Pick<ProviderKeyModel, "requestEfforts" | "requestEffortsUnverified">;
export interface GatewayEffortTarget {
  readonly api: ProviderKeyApi;
  readonly baseUrl: string;
  readonly model: string;
  readonly key: string;
}

// undefined is inconclusive and may be retried. No levels means the gateway takes none.
export async function probeGatewayEfforts(
  { api, baseUrl, model, key }: GatewayEffortTarget,
  signal: AbortSignal,
  request = fetch,
): Promise<GatewayEfforts | undefined> {
  const dialect = dialects[api];
  const read = async (url: string | URL, body?: unknown) => {
    const response = await request(url, {
      method: body === undefined ? "GET" : "POST",
      redirect: "error",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        ...dialect.headers(key),
      },
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, json: await readProviderJson(response) };
  };
  const group = new URL(baseUrl.replace(/\/v1$/u, "") + "/model_group/info");
  group.searchParams.set("model_group", model);
  const metadata = await read(group);
  const listed =
    metadata.status === 200
      ? groupInfo.safeParse(metadata.json).data?.data.find((row) => row.model_group === model)
          ?.supported_reasoning_efforts
      : undefined;
  const sendable = (value: string) =>
    !value.includes(key) && (dialect.sendsAnyLevel || dialect.levels.includes(value));
  if (listed) return { requestEfforts: listed.filter(sendable) };
  if (metadata.status === 429) return undefined;

  const attempt = async (effort?: string) => {
    const result = await read(baseUrl + dialect.path, dialect.body(model, effort));
    if (result.status === 200 && dialect.answer.safeParse(result.json).success)
      return { accepted: true } as const;
    const error = rejection.safeParse(result.json).data?.error;
    if ((result.status === 400 || result.status === 422) && error)
      return { rejected: error.message } as const;
    return undefined;
  };
  const control = await attempt(sentinel);
  if (!control) return undefined;
  // Accepting a made-up level proves only that names go unchecked. The model may still follow the
  // real ones, and many think only when asked, so the person chooses instead of losing the control.
  if (control.accepted)
    return {
      // Persistent changes how Codex works, so only a gateway that recognizes it offers it.
      requestEfforts: dialect.levels.filter((level) => level !== CODEX_PERSISTENT_EFFORT),
      requestEffortsUnverified: true,
    };
  // The level is at fault only if the same request works without one. Error text cannot tell: a
  // gateway words it in any language and need not mention effort.
  if (!(await attempt())?.accepted) return undefined;
  // Read quoted enum members after the validator's list marker, never echo arbitrary error text.
  const list =
    /(?:one of|must be|supported values|allowed values|input should be|supported_values)([\s\S]*)/iu.exec(
      control.rejected,
    )?.[1];
  const names = [...(list ?? "").matchAll(/['"`]([a-z][a-z0-9_-]{0,31})['"`]/gu)].map(
    (match) => match[1]!,
  );
  const candidates = [
    ...new Set(
      names.filter(
        (value) => value !== sentinel && isProviderKeyReasoningEffort(value) && sendable(value),
      ),
    ),
  ];
  const verified: string[] = [];
  for (const effort of dialect.sendsAnyLevel && candidates.length && candidates.length <= 12
    ? candidates
    : dialect.levels) {
    const result = await attempt(effort);
    if (!result) return undefined;
    if (result.accepted) verified.push(effort);
  }
  return { requestEfforts: verified };
}
