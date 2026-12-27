/* @effect-diagnostics asyncFunction:off -- bounded provider HTTP is a Node platform boundary. */
import { z } from "zod";
import { CODEX_PERSISTENT_EFFORT, CODEX_REQUEST_EFFORTS } from "../../../shared/agents/codex";
import {
  ProviderKeyModelSchema,
  isProviderKeyReasoningEffort,
  type ProviderKeyModel,
} from "../../../shared/provider-keys";
import { readProviderJson } from "./ProviderKeyModelDiscovery";

const sentinel = "nodex_unknown_effort";
// Persistent changes how Codex works, so only a model that names it offers it.
const standardLevels = CODEX_REQUEST_EFFORTS.filter((effort) => effort !== CODEX_PERSISTENT_EFFORT);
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
const rejection = z.object({
  error: z.object({
    message: z.string(),
    param: z.string().nullish(),
  }),
});
const responseResult = z.object({
  object: z.literal("response"),
  status: z.enum(["completed", "incomplete"]),
  error: z.null().optional(),
});

type GatewayEfforts = Pick<ProviderKeyModel, "requestEfforts" | "requestEffortsUnverified">;

// undefined is inconclusive and may be retried. No levels means the gateway takes none.
export async function probeGatewayEfforts(
  base: string,
  model: string,
  key: string,
  signal: AbortSignal,
  request = fetch,
): Promise<GatewayEfforts | undefined> {
  const read = async (url: string | URL, body?: unknown) => {
    const response = await request(url, {
      method: body === undefined ? "GET" : "POST",
      redirect: "error",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, json: await readProviderJson(response) };
  };
  const group = new URL(base.replace(/\/v1$/u, "") + "/model_group/info");
  group.searchParams.set("model_group", model);
  const metadata = await read(group);
  const listed =
    metadata.status === 200
      ? groupInfo.safeParse(metadata.json).data?.data.find((row) => row.model_group === model)
          ?.supported_reasoning_efforts
      : undefined;
  if (listed) return { requestEfforts: listed.filter((value) => !value.includes(key)) };
  if (metadata.status === 429) return undefined;

  const attempt = async (effort: string) => {
    const result = await read(base + "/responses", {
      model,
      input: "Reply OK.",
      reasoning: { effort },
      store: false,
      max_output_tokens: 16,
    });
    if (result.status === 200 && responseResult.safeParse(result.json).success)
      return { accepted: true } as const;
    const error = rejection.safeParse(result.json).data?.error;
    if (
      (result.status === 400 || result.status === 422) &&
      error &&
      /effort/iu.test([error.param, error.message].join(" "))
    )
      return { rejected: error.message } as const;
    return undefined;
  };
  const control = await attempt(sentinel);
  if (!control) return undefined;
  // Accepting a made-up level proves only that names go unchecked. The model may still follow the
  // real ones, and many think only when asked, so the person chooses instead of losing the control.
  if (control.accepted) return { requestEfforts: standardLevels, requestEffortsUnverified: true };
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
        (value) =>
          value !== sentinel && isProviderKeyReasoningEffort(value) && !value.includes(key),
      ),
    ),
  ];
  const verified: string[] = [];
  for (const effort of candidates.length && candidates.length <= 12
    ? candidates
    : CODEX_REQUEST_EFFORTS) {
    const result = await attempt(effort);
    if (!result) return undefined;
    if (result.accepted) verified.push(effort);
  }
  return { requestEfforts: verified };
}
