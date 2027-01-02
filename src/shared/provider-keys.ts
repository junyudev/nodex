import { identifyModel } from "@nodex/insights-cards/model-name";
import { z } from "zod";
import { CONNECTION_MARKS, type ConnectionMark } from "./connection-marks";
import { defineMessages } from "./i18n/messages";
import { codexAgent } from "./agents/codex";
import { claudeAgent } from "./agents/claude";

/**
 * Model providers a person can connect with their own API key. Each serves both the OpenAI
 * Responses API and the Anthropic Messages API. Nodex runs a connection on its built-in Codex or
 * Claude Code and encrypts keys with the system keychain.
 */
export type ProviderKeyPresetId = "deepseek" | "moonshot" | "zhipu" | "minimax" | "custom";

export const PROVIDER_KEY_AGENTS = [codexAgent.driver, claudeAgent.driver] as const;

/**
 * The Agent a connection runs on, which also fixes the API it speaks to the provider: Codex the
 * OpenAI Responses API, Claude Code the Anthropic Messages API. It is chosen when connecting and
 * never changes, because each keeps its own native history.
 */
export type ProviderKeyAgent = (typeof PROVIDER_KEY_AGENTS)[number];
/** New connections run on the Codex Nodex ships with, so there is nothing to install. */
export const DEFAULT_PROVIDER_KEY_AGENT: ProviderKeyAgent = codexAgent.driver;

/** The API a provider is spoken to in, which the connection's Agent fixes. */
export type ProviderKeyApi = "responses" | "anthropic";
export const providerKeyApi = (agent: ProviderKeyAgent): ProviderKeyApi =>
  agent === codexAgent.driver ? "responses" : "anthropic";
/** Product names, the same in every language. */
export const PROVIDER_KEY_API_NAMES: Readonly<Record<ProviderKeyApi, string>> = {
  responses: "OpenAI Responses API",
  anthropic: "Anthropic Messages API",
};
/** What a custom endpoint's base URL usually looks like for each API. */
export const PROVIDER_KEY_API_EXAMPLE_URLS: Readonly<Record<ProviderKeyApi, string>> = {
  responses: "https://example.com/v1",
  anthropic: "https://example.com/anthropic",
};

export interface ProviderKeyEndpoint {
  /** The service's region; a preset with both offers the choice. */
  readonly id: "china" | "international";
  /** Codex's OpenAI Responses base URL: requests go to `<responsesUrl>/responses`. */
  readonly responsesUrl: string;
  /** Claude Code's `ANTHROPIC_BASE_URL`. */
  readonly anthropicUrl: string;
  /** An OpenAI-compatible model list to try when the Agent’s model endpoint is unavailable. */
  readonly modelsUrl?: string;
  /** Where the person creates a key for this endpoint. */
  readonly keyUrl: string;
}

export interface ProviderKeyModel {
  readonly id: string;
  /** What the provider calls the model, only when that says more than its ID does. */
  readonly name?: string;
  /** Tokens the model reads at once, as the provider lists it. */
  readonly contextWindow?: number;
  /** The provider's own reasoning effort names, lightest first. */
  readonly reasoningEfforts?: readonly string[];
  /** Request values discovered by asking this connection, in no order the gateway confirmed. */
  readonly requestEfforts?: readonly string[];
  /** The gateway accepts any effort name, so `requestEfforts` are standard levels it never confirmed. */
  readonly requestEffortsUnverified?: boolean;
  /**
   * Whether the endpoint searched the web for this model when asked to. Absent until it answers.
   * It is a model's own: a gateway can route each model to a service that searches or one that
   * refuses the request.
   */
  readonly webSearch?: boolean;
  readonly defaultReasoningEffort?: string;
  /** The model reads images as well as text. */
  readonly images?: boolean;
}

export interface ProviderKeyPreset {
  readonly id: ProviderKeyPresetId;
  readonly name: string;
  /** The first endpoint is the default; a custom connection names its own. */
  readonly endpoints: readonly ProviderKeyEndpoint[];
  /** Known models in strongest-first order, also offered when discovery returns no list. */
  readonly models: readonly ProviderKeyModel[];
  /** Recommended model ID, when different from the first model in the connection. */
  readonly recommended?: string;
  /** Which listed model ids are this provider's chat models; others (embeddings, audio) are left out. */
  readonly includes: RegExp;
  /** How the provider's keys begin, when they share a prefix. */
  readonly keyPlaceholder?: string;
  /** How Codex should drive the provider's models, where the provider documents it. */
  readonly codex?: {
    readonly shell?: "shell_command" | "unified_exec";
    readonly applyPatch?: "freeform";
    readonly truncation?: "tokens" | "bytes";
  };
}

export const PROVIDER_KEY_REGION_MESSAGES = defineMessages({
  china: { id: "providerKeys.region.china", defaultMessage: "China" },
  international: { id: "providerKeys.region.international", defaultMessage: "International" },
});

const anyModel = /^(?!.*(?:embed|rerank|tts|asr|audio|speech|image|vision|ocr|moderation))/iu;

export const PROVIDER_KEY_PRESETS: readonly ProviderKeyPreset[] = [
  {
    id: "deepseek",
    name: "DeepSeek",
    recommended: "deepseek-flash",
    endpoints: [
      {
        id: "international",
        responsesUrl: "https://api.deepseek.com",
        modelsUrl: "https://api.deepseek.com/models",
        anthropicUrl: "https://api.deepseek.com/anthropic",
        keyUrl: "https://platform.deepseek.com/api_keys",
      },
    ],
    models: [
      {
        id: "deepseek-v4-pro",
        contextWindow: 1_048_576,
        reasoningEfforts: ["low", "high", "max"],
        defaultReasoningEffort: "high",
      },
      {
        id: "deepseek-flash",
        // The ID follows the newest Flash and does not say which that is.
        name: "DeepSeek V4.1 Flash",
        contextWindow: 1_048_576,
        reasoningEfforts: ["low", "high", "max"],
        defaultReasoningEffort: "high",
        images: true,
      },
    ],
    includes: /^deepseek-(?!.*(?:vision|exp))/iu,
    keyPlaceholder: "sk-…",
    codex: { shell: "shell_command", applyPatch: "freeform", truncation: "tokens" },
  },
  {
    id: "moonshot",
    name: "Kimi",
    endpoints: [
      {
        id: "china",
        responsesUrl: "https://api.moonshot.cn/v1",
        modelsUrl: "https://api.moonshot.cn/v1/models",
        anthropicUrl: "https://api.moonshot.cn/anthropic",
        keyUrl: "https://platform.moonshot.cn/console/api-keys",
      },
      {
        id: "international",
        responsesUrl: "https://api.moonshot.ai/v1",
        modelsUrl: "https://api.moonshot.ai/v1/models",
        anthropicUrl: "https://api.moonshot.ai/anthropic",
        keyUrl: "https://platform.moonshot.ai/console/api-keys",
      },
    ],
    models: [{ id: "kimi-k3.1-pro" }, { id: "kimi-k3" }, { id: "kimi-k2.7-code" }],
    includes: /^kimi-(?!.*(?:vision|thinking-preview))/iu,
    keyPlaceholder: "sk-…",
  },
  {
    id: "zhipu",
    name: "GLM",
    endpoints: [
      {
        id: "china",
        responsesUrl: "https://open.bigmodel.cn/api/v1",
        anthropicUrl: "https://open.bigmodel.cn/api/anthropic",
        modelsUrl: "https://open.bigmodel.cn/api/paas/v4/models",
        keyUrl: "https://open.bigmodel.cn/usercenter/proj-mgmt/apikeys",
      },
      {
        id: "international",
        responsesUrl: "https://api.z.ai/api/v1",
        anthropicUrl: "https://api.z.ai/api/anthropic",
        modelsUrl: "https://api.z.ai/api/paas/v4/models",
        keyUrl: "https://z.ai/manage-apikey/apikey-list",
      },
    ],
    models: [{ id: "glm-5.3" }, { id: "glm-5.3-flash" }],
    includes: /^glm-(?!.*(?:\dv|-v-|vision|realtime|voice|image|video))/iu,
  },
  {
    id: "minimax",
    name: "MiniMax",
    endpoints: [
      {
        id: "china",
        responsesUrl: "https://api.minimaxi.com/v1",
        anthropicUrl: "https://api.minimaxi.com/anthropic",
        keyUrl: "https://platform.minimaxi.com/user-center/basic-information/interface-key",
      },
      {
        id: "international",
        responsesUrl: "https://api.minimax.io/v1",
        anthropicUrl: "https://api.minimax.io/anthropic",
        keyUrl: "https://platform.minimax.io/user-center/basic-information/interface-key",
      },
    ],
    models: [{ id: "MiniMax-M3" }, { id: "MiniMax-M3.1-Flash" }],
    includes: /^minimax-m/iu,
  },
  {
    id: "custom",
    name: "Other",
    endpoints: [],
    models: [],
    includes: anyModel,
  },
];

export const providerKeyPreset = (id: ProviderKeyPresetId): ProviderKeyPreset =>
  PROVIDER_KEY_PRESETS.find((preset) => preset.id === id)!;

/** The most connections a Profile keeps, and the most models one offers. */
export const PROVIDER_KEY_LIMIT = 16;
export const PROVIDER_KEY_MODEL_LIMIT = 64;

/** A saved connection as every reader sees it: the key itself never leaves Main. */
export interface ProviderKeyConnection {
  readonly id: string;
  readonly preset: ProviderKeyPresetId;
  readonly agent: ProviderKeyAgent;
  /** A preset endpoint; null for a custom connection. */
  readonly endpoint: ProviderKeyEndpoint["id"] | null;
  /** A custom connection's own base URL, serving its Agent's API; null for a preset. */
  readonly baseUrl: string | null;
  readonly displayName: string;
  /** What tells a custom endpoint from the others; null for a preset, which has its own logo. */
  readonly mark: ConnectionMark | null;
  readonly enabled: boolean;
  readonly models: readonly ProviderKeyModel[];
  /** The key's last four characters, so a person can tell keys apart. */
  readonly keyHint: string;
}

export interface ProviderKeySettings {
  readonly connections: readonly ProviderKeyConnection[];
}

const text = (maximum: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(maximum)
    .refine((value) => !value.includes("\0"));

export const PROVIDER_KEY_BASE_URL_PROBLEM_MESSAGES = defineMessages({
  invalid: {
    id: "providerKeys.baseUrl.invalid",
    defaultMessage: "Enter the endpoint’s full URL, such as https://example.com/anthropic.",
  },
  credentials: {
    id: "providerKeys.baseUrl.credentials",
    defaultMessage: "Put the key in the key field, not the URL.",
  },
  query: {
    id: "providerKeys.baseUrl.query",
    defaultMessage: "Enter the base URL without a query or fragment.",
  },
  insecure: {
    id: "providerKeys.baseUrl.insecure",
    defaultMessage: "Use an https:// URL, or http:// only for this computer.",
  },
});
export type ProviderKeyBaseUrlProblem = keyof typeof PROVIDER_KEY_BASE_URL_PROBLEM_MESSAGES;

/** HTTPS, or plain HTTP to this computer for a local gateway. */
export const providerKeyBaseUrlProblem = (value: string): ProviderKeyBaseUrlProblem | null => {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return "invalid";
  }
  if (url.username || url.password) return "credentials";
  if (url.href.includes("?") || url.href.includes("#")) return "query";
  if (url.protocol === "https:") return null;
  if (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    return null;
  return "insecure";
};

const BaseUrlSchema = text(2048).superRefine((value, context) => {
  const problem = providerKeyBaseUrlProblem(value);
  if (problem)
    context.addIssue({
      code: "custom",
      message: PROVIDER_KEY_BASE_URL_PROBLEM_MESSAGES[problem].defaultMessage as string,
    });
});
/**
 * Whether a model's effort levels come from asking the connection. Codex runs a preset's models, and
 * those a custom endpoint describes, on the listed levels; no Messages endpoint describes its own.
 */
export const providerKeyDiscoversEfforts = (
  { agent, preset }: Pick<ProviderKeyConnection, "agent" | "preset">,
  model: ProviderKeyModel,
): boolean =>
  providerKeyApi(agent) === "anthropic" ||
  (preset === "custom" && model.reasoningEfforts === undefined && !model.defaultReasoningEffort);

/** A reasoning effort name as a provider may list it, such as `high` or `max`. */
export const isProviderKeyReasoningEffort = (value: string): boolean =>
  /^[a-z][a-z0-9_-]{0,31}$/u.test(value);
const effort = z.string().refine(isProviderKeyReasoningEffort);
export const ProviderKeyModelSchema = z
  .object({
    id: text(256),
    name: text(128).optional(),
    contextWindow: z.number().int().min(1024).max(100_000_000).optional(),
    reasoningEfforts: z.array(effort).max(12).readonly().optional(),
    requestEfforts: z.array(effort).max(12).readonly().optional(),
    requestEffortsUnverified: z.boolean().optional(),
    webSearch: z.boolean().optional(),
    defaultReasoningEffort: effort.optional(),
    images: z.boolean().optional(),
  })
  .strict();
const ModelsSchema = z
  .array(ProviderKeyModelSchema)
  .max(PROVIDER_KEY_MODEL_LIMIT)
  .refine((models) => new Set(models.map(({ id }) => id)).size === models.length);
const ApiKeySchema = text(4096).refine((value) => !/\s/u.test(value), "A key has no spaces.");

const AgentSchema = z.enum(PROVIDER_KEY_AGENTS);

/**
 * Where a connection sends requests and in which API; identical for checking a key and for saving
 * it.
 */
export const ProviderKeyTargetSchema = z.discriminatedUnion("preset", [
  z
    .object({
      preset: z.enum(["deepseek", "moonshot", "zhipu", "minimax"]),
      endpoint: z.enum(["china", "international"]),
      agent: AgentSchema,
    })
    .strict()
    .refine(
      ({ preset, endpoint }) =>
        providerKeyPreset(preset).endpoints.some(({ id }) => id === endpoint),
      "That provider has no such endpoint.",
    ),
  z.object({ preset: z.literal("custom"), baseUrl: BaseUrlSchema, agent: AgentSchema }).strict(),
]);
export type ProviderKeyTarget = z.infer<typeof ProviderKeyTargetSchema>;

/**
 * Checks the key against the provider and saves a connection with the models it lists. A custom
 * endpoint that lists none uses the models the person typed.
 */
export const ProviderKeyConnectInputSchema = z
  .object({
    target: ProviderKeyTargetSchema,
    apiKey: ApiKeySchema,
    displayName: text(128).optional(),
    models: ModelsSchema.optional(),
  })
  .strict();
export type ProviderKeyConnectInput = z.infer<typeof ProviderKeyConnectInputSchema>;

/** Changes one saved connection. A new key is checked before it replaces the old one. */
export const ProviderKeyUpdateInputSchema = z
  .object({
    id: text(128),
    displayName: text(128).optional(),
    /** Only a custom endpoint has a mark to change. */
    mark: z.enum(CONNECTION_MARKS).optional(),
    enabled: z.boolean().optional(),
    apiKey: ApiKeySchema.optional(),
    models: ModelsSchema.min(1).optional(),
  })
  .strict();
export type ProviderKeyUpdateInput = z.infer<typeof ProviderKeyUpdateInputSchema>;

/**
 * Whether an update changes only how a connection looks. Its Agent runs exactly as before, so
 * nothing about it needs preparing or checking again.
 */
export const isProviderKeyMarkUpdate = ({
  id: _id,
  mark,
  ...rest
}: ProviderKeyUpdateInput): boolean =>
  mark !== undefined && Object.values(rest).every((value) => value === undefined);

export const ProviderKeyIdInputSchema = z.object({ id: text(128) }).strict();

/** Why a key couldn't be used; the result's message says so in the display language. */
export type ProviderKeyFailureReason =
  /** The provider answered and refused the key. */
  | "rejected"
  /** The endpoint couldn't be reached or answered with something other than a model list. */
  | "unreachable"
  /** A custom endpoint lists no models and none were typed. */
  | "no-models"
  /** The keychain is locked or unavailable. */
  | "storage";

export type ProviderKeyResult =
  | { readonly ok: true; readonly settings: ProviderKeySettings; readonly connectionId: string }
  | {
      readonly ok: false;
      readonly reason: ProviderKeyFailureReason;
      readonly message: string;
    };

/** Runtime provider instances for connections are `key_<preset>_<connection id>`. */
const RUNTIME_INSTANCE_PATTERN =
  /^key_(deepseek|moonshot|zhipu|minimax|custom)_([a-z0-9-]{1,64})$/u;

export const providerKeyRuntimeInstanceId = (
  connection: Pick<ProviderKeyConnection, "id" | "preset">,
): string => `key_${connection.preset}_${connection.id}`;

export const isProviderKeyRuntimeInstanceId = (instanceId: string): boolean =>
  RUNTIME_INSTANCE_PATTERN.test(instanceId);

/** The preset a runtime instance belongs to, so its models show the provider's own mark. */
export const providerKeyPresetOfInstanceId = (instanceId: string): ProviderKeyPresetId | null =>
  (RUNTIME_INSTANCE_PATTERN.exec(instanceId)?.[1] as ProviderKeyPresetId | undefined) ?? null;

/** The connection a runtime instance runs, so its settings can open on it. */
export const providerKeyConnectionIdOfInstanceId = (instanceId: string): string | null =>
  RUNTIME_INSTANCE_PATTERN.exec(instanceId)?.[2] ?? null;

/** A preset target's endpoint; null for a custom one. */
export function providerKeyEndpointOf(target: ProviderKeyTarget): ProviderKeyEndpoint | null {
  if (target.preset === "custom") return null;
  const preset = providerKeyPreset(target.preset);
  return preset.endpoints.find(({ id }) => id === target.endpoint) ?? preset.endpoints[0]!;
}

/**
 * The base URL a saved connection or a check sends requests to, in its Agent's API: Codex's
 * Responses base, or Claude Code's `ANTHROPIC_BASE_URL`. Claude Code adds `/v1` to every request
 * itself, so a custom endpoint typed the OpenAI way, ending in `/v1`, means the URL before it.
 */
export function providerKeyBaseUrl(target: ProviderKeyTarget): string {
  if (target.preset === "custom") {
    const base = target.baseUrl.trim().replace(/\/+$/u, "");
    return providerKeyApi(target.agent) === "anthropic" ? base.replace(/\/v1$/iu, "") : base;
  }
  const endpoint = providerKeyEndpointOf(target)!;
  return providerKeyApi(target.agent) === "responses"
    ? endpoint.responsesUrl
    : endpoint.anthropicUrl;
}

export function providerKeyTarget(connection: ProviderKeyConnection): ProviderKeyTarget {
  return connection.preset === "custom"
    ? { preset: "custom", baseUrl: connection.baseUrl ?? "", agent: connection.agent }
    : {
        preset: connection.preset,
        endpoint: connection.endpoint ?? providerKeyPreset(connection.preset).endpoints[0]!.id,
        agent: connection.agent,
      };
}

/** A custom connection is named after its endpoint's host until the person names it. */
export function providerKeyDefaultName(target: ProviderKeyTarget): string {
  if (target.preset !== "custom") return providerKeyPreset(target.preset).name;
  try {
    return new URL(target.baseUrl).hostname.replace(/^(?:api|www)\./u, "");
  } catch {
    return "Custom endpoint";
  }
}

/**
 * A model's readable name. What the provider calls it wins, then what Nodex knows an ID leaves out;
 * otherwise the ID itself is read, each time it shows, so a connection never keeps a name an older
 * rule made.
 */
export const providerKeyModelName = (
  presetId: ProviderKeyPresetId,
  { id, name }: Pick<ProviderKeyModel, "id" | "name">,
): string =>
  name ??
  providerKeyPreset(presetId).models.find((model) => model.id === id)?.name ??
  identifyModel(id).name;

/** What a provider's model list said about one model. */
export type ProviderKeyListedModel = Omit<ProviderKeyModel, "name"> & {
  readonly name?: string | null;
};

/**
 * Every model a provider listed, once each, whether or not a connection offers it. What the
 * provider says about a model wins over what Nodex knows of it.
 */
export function providerKeyDescribedModels(
  presetId: ProviderKeyPresetId,
  listed: readonly ProviderKeyListedModel[],
): ProviderKeyModel[] {
  const preset = providerKeyPreset(presetId);
  const seen = new Set<string>();
  const models = listed.filter(({ id }) => {
    if (!id || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  // A listed name that only repeats the id says no more than the id does.
  return models.map(({ id, name, ...listedTraits }): ProviderKeyModel => {
    const {
      name: _name,
      id: _id,
      ...knownTraits
    } = preset.models.find((model) => model.id === id) ?? { id };
    const given = name?.trim();
    return {
      ...knownTraits,
      ...Object.fromEntries(
        Object.entries(listedTraits).filter(([, value]) => value !== undefined),
      ),
      id,
      ...(given && given !== id ? { name: given } : {}),
    };
  });
}

/**
 * The models a connection offers from what the provider listed: its chat models, the preset's
 * known ones first in strongest-first order, then the rest as listed. The preset's recommendation
 * is separate.
 */
export function providerKeyModels(
  presetId: ProviderKeyPresetId,
  listed: readonly ProviderKeyListedModel[],
): ProviderKeyModel[] {
  const preset = providerKeyPreset(presetId);
  const rank = (id: string) => {
    const index = preset.models.findIndex((model) => model.id === id);
    return index === -1 ? preset.models.length : index;
  };
  return providerKeyDescribedModels(presetId, listed)
    .filter(({ id }) => preset.includes.test(id) && anyModel.test(id))
    .map((model, index) => ({ model, index }))
    .toSorted(
      (left, right) => rank(left.model.id) - rank(right.model.id) || left.index - right.index,
    )
    .map(({ model }) => model)
    .slice(0, PROVIDER_KEY_MODEL_LIMIT);
}

/** A connection recommends the preset's preference when offered, or its strongest model. */
export function providerKeyRecommendedModel(
  presetId: ProviderKeyPresetId,
  modelIds: readonly string[],
): string | undefined {
  const { recommended } = providerKeyPreset(presetId);
  return recommended && modelIds.includes(recommended) ? recommended : modelIds[0];
}

/**
 * Claude Code asks for Opus, Sonnet and Haiku by name for its own work, such as subagents and
 * quick summaries. Opus, Sonnet and subagents use the strongest model, Haiku uses the lightest,
 * and new conversations start on the connection's recommendation.
 */
export function providerKeyClaudeModelEnvironment(
  models: readonly ProviderKeyModel[],
  presetId: ProviderKeyPresetId = "custom",
): Readonly<Record<string, string>> {
  const main = models[0]?.id;
  if (!main) return {};
  const quick = providerKeyQuickModel(models)?.id;
  return {
    ANTHROPIC_MODEL:
      providerKeyRecommendedModel(
        presetId,
        models.map(({ id }) => id),
      ) ?? main,
    ANTHROPIC_DEFAULT_OPUS_MODEL: main,
    ANTHROPIC_DEFAULT_SONNET_MODEL: main,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: quick ?? main,
    CLAUDE_CODE_SUBAGENT_MODEL: main,
  };
}

/** The last four characters of a key; shorter keys show nothing. */
export const providerKeyHint = (apiKey: string): string =>
  apiKey.trim().length >= 12 ? apiKey.trim().slice(-4) : "";

/** The connection's lightest-sounding model, for an Agent's quick work; null when none sounds light. */
export const providerKeyQuickModel = (
  models: readonly ProviderKeyModel[],
): ProviderKeyModel | null =>
  models.find(({ id }) => /flash|turbo|fast|mini|lite|air|highspeed/iu.test(id)) ?? null;
