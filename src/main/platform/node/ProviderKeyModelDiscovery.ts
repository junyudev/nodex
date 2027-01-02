/* @effect-diagnostics asyncFunction:off -- bounded provider HTTP is a Node platform boundary. */
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { z } from "zod";
import {
  providerKeyApi,
  providerKeyBaseUrl,
  providerKeyDescribedModels,
  providerKeyEndpointOf,
  providerKeyModels,
  providerKeyPreset,
  ProviderKeyModelSchema,
  type ProviderKeyModel,
  type ProviderKeyResult,
} from "../../../shared/provider-keys";
import { getMainIntl } from "../../i18n/main-intl";
import type { ProviderKeyDiscovery } from "../../provider-keys/ProviderKeys";

const MAX_PAGES = 4;
const MAX_BODY_BYTES = 1024 * 1024;
const ModelEntrySchema = z.object({
  id: z
    .string()
    .trim()
    .min(1)
    .max(256)
    .refine((id) => !id.includes("\0")),
  display_name: z.string().nullish().catch(null),
  name: z.string().nullish().catch(null),
});
const tokens = ProviderKeyModelSchema.shape.contextWindow.catch(undefined);
const modalities = z.array(z.string()).optional().catch(undefined);
const flag = z.boolean().optional().catch(undefined);
/**
 * What a model list says a model can do. The OpenAI list format has no fields for this, so services
 * serving the Responses API name them differently. A field read here reaches Codex; a model whose
 * list says nothing runs on Codex's fallback window and reads text only.
 */
const CodexModelTraitsSchema = z
  .object({
    /** Groq and Vercel AI Gateway. */
    context_window: tokens,
    /** Kimi, Fireworks and OpenRouter. */
    context_length: tokens,
    /** Novita. */
    context_size: tokens,
    /** vLLM. */
    max_model_len: tokens,
    /** DeepInfra. */
    metadata: z.object({ context_length: tokens }).optional().catch(undefined),
    /** Novita. */
    input_modalities: modalities,
    /** OpenRouter and Hugging Face. */
    architecture: z.object({ input_modalities: modalities }).optional().catch(undefined),
    /** Vercel AI Gateway. */
    modalities: z.object({ input: modalities }).optional().catch(undefined),
    /** Kimi. */
    supports_image_in: flag,
    /** Fireworks. */
    supports_image_input: flag,
    effort: z
      .object({
        supported_levels: ProviderKeyModelSchema.shape.reasoningEfforts.catch(undefined),
        default_level: ProviderKeyModelSchema.shape.defaultReasoningEffort.catch(undefined),
      })
      .optional()
      .catch(undefined),
  })
  .transform((listed) => ({
    contextWindow:
      listed.context_window ??
      listed.context_length ??
      listed.context_size ??
      listed.max_model_len ??
      listed.metadata?.context_length,
    images:
      (
        listed.input_modalities ??
        listed.architecture?.input_modalities ??
        listed.modalities?.input
      )?.includes("image") ??
      listed.supports_image_in ??
      listed.supports_image_input,
    reasoningEfforts: listed.effort?.supported_levels,
    defaultReasoningEffort: listed.effort?.default_level,
  }));
const ModelListSchema = z.object({
  data: z.array(z.unknown()),
  has_more: z.boolean().optional().catch(undefined),
  last_id: z.string().max(256).nullish().catch(null),
});
const code = z.union([z.string(), z.number()]).optional().catch(undefined);
const AuthErrorSchema = z.object({
  code,
  type: code,
  message: code,
  error: z
    .union([z.string(), z.object({ code, type: code, message: code })])
    .optional()
    .catch(undefined),
});
const isAuthFailure = (value: unknown): boolean => {
  const parsed = AuthErrorSchema.safeParse(value);
  if (!parsed.success) return false;
  const { error, ...outer } = parsed.data;
  const signals = [
    outer.code,
    outer.type,
    outer.message,
    typeof error === "string" ? error : error?.code,
    typeof error === "object" ? error.type : undefined,
    typeof error === "object" ? error.message : undefined,
  ];
  return signals.some(
    (entry) =>
      entry === 401 ||
      entry === 403 ||
      (typeof entry === "string" &&
        /^(401|403|unauthorized|forbidden)$|auth(?:entication|orization)[ _-]?(?:error|failed|required)|(?:invalid|missing|incorrect|expired)[ _-]?(?:api[ _-]?)?(?:key|token)|invalid[ _-]?api[ _-]?key/iu.test(
          entry.trim(),
        )),
  );
};

export async function readProviderJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) return undefined;
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_BODY_BYTES) throw new Error("Model list response exceeded its size limit.");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    return undefined;
  }
}

type Rejection = Extract<ProviderKeyResult, { ok: false }>;

export const providerKeyModelDiscovery =
  (request: typeof fetch = fetch): ProviderKeyDiscovery =>
  (target, key, manualModels) => {
    const preset = providerKeyPreset(target.preset);
    const base = providerKeyBaseUrl(target);
    const provider = target.preset === "custom" ? new URL(base).hostname : preset.name;
    const intl = getMainIntl();
    const rejected: Rejection = {
      ok: false,
      reason: "rejected",
      message: intl.formatMessage(
        {
          id: "main.providerKeys.keyRejected",
          defaultMessage: "{provider} didn’t accept this key.",
        },
        { provider },
      ),
    };
    const unreachable: Rejection = {
      ok: false,
      reason: "unreachable",
      message: intl.formatMessage(
        {
          id: "main.providerKeys.unreachable",
          defaultMessage: "Couldn’t reach {provider}. Check the URL and your connection.",
        },
        { provider },
      ),
    };
    // Codex speaks the provider's OpenAI-compatible API, so its models list there.
    const codex = providerKeyApi(target.agent) === "responses";
    const fallback = providerKeyEndpointOf(target)?.modelsUrl;
    const listing = `${base}${codex ? "" : "/v1"}/models`;

    return Effect.tryPromise({
      catch: (cause) => (cause === rejected ? rejected : unreachable),
      try: async (signal) => {
        const apiKey = Redacted.value(key);
        const bearer = { Authorization: `Bearer ${apiKey}` };
        const anthropic = { ...bearer, "x-api-key": apiKey, "anthropic-version": "2023-06-01" };

        const read = async (url: URL, headers: Record<string, string>) => {
          const response = await request(url, {
            method: "GET",
            headers,
            redirect: "error",
            signal,
          });
          if (!response.ok) {
            await response.body?.cancel().catch(() => undefined);
            if (response.status === 401 || response.status === 403) throw rejected;
            if (response.status === 404 || response.status === 405) return null;
            throw unreachable;
          }
          const body = await readProviderJson(response);
          if (isAuthFailure(body)) throw rejected;
          const page = ModelListSchema.safeParse(body);
          return page.success ? page.data : undefined;
        };

        const headers = codex ? bearer : anthropic;
        let url = new URL(listing);
        let page = await read(url, headers);
        const pages = [];
        if (fallback && fallback !== listing && (page === null || (!codex && !page))) {
          page = await read(new URL(fallback), bearer);
          if (page) pages.push(page);
        } else {
          for (let index = 0; page && index < MAX_PAGES; index += 1) {
            pages.push(page);
            if (
              codex ||
              !page.has_more ||
              !page.last_id ||
              page.last_id.includes(apiKey) ||
              url.searchParams.get("after_id") === page.last_id ||
              index + 1 === MAX_PAGES
            )
              break;
            const nextUrl = new URL(url);
            nextUrl.searchParams.set("after_id", page.last_id);
            url = nextUrl;
            page = await read(url, headers);
          }
        }

        const listed = pages.flatMap(({ data }) =>
          data.flatMap((entry) => {
            const model = ModelEntrySchema.safeParse(entry);
            if (!model.success || model.data.id.includes(apiKey)) return [];
            const { id, display_name, name } = model.data;
            const label = display_name?.trim() || name?.trim();
            const traits = codex ? CodexModelTraitsSchema.safeParse(entry).data : undefined;
            const defaultEffort = traits?.defaultReasoningEffort;
            return [
              {
                ...traits,
                id,
                name:
                  label && !label.includes(apiKey) && !label.includes("\0")
                    ? label.slice(0, 128)
                    : null,
                reasoningEfforts: traits?.reasoningEfforts?.filter(
                  (effort) => !effort.includes(apiKey),
                ),
                defaultReasoningEffort: defaultEffort?.includes(apiKey) ? undefined : defaultEffort,
              },
            ];
          }),
        );
        // Only Codex is told what a model can do; a Claude Code connection keeps just its name.
        const forAgent = (model: ProviderKeyModel): ProviderKeyModel =>
          codex ? model : { id: model.id, ...(model.name ? { name: model.name } : {}) };
        const described = providerKeyDescribedModels(target.preset, listed).map(forAgent);
        const models = providerKeyModels(target.preset, listed).map(forAgent);
        if (models.length) return { ok: true, models, described } as const;
        const alternative = target.preset === "custom" ? manualModels : preset.models;
        if (alternative?.length) return { ok: true, models: alternative, described } as const;
        return {
          ok: false,
          reason: "no-models",
          message: intl.formatMessage(
            {
              id: "main.providerKeys.noModels",
              defaultMessage: "{provider} doesn’t list its models. Enter the model IDs to use.",
            },
            { provider },
          ),
        } as const;
      },
    }).pipe(
      Effect.timeout("10 seconds"),
      Effect.catch((failure) => Effect.succeed(failure === rejected ? rejected : unreachable)),
    );
  };
