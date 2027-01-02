import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { z } from "zod";
import { readModelPolicyFailure } from "../../shared/model-policy";
import type { ModNodexToolName } from "../../shared/mods/nodex-tools";
import { usageHistoryTool } from "../../shared/nodex-app-tools/usage-history-schema";
import { WRITE_TEXT_LIMITS, writeTextSchema } from "../../shared/nodex-app-tools/write-text-schema";
import { AgentRuntimeApplication } from "../agent-runtime/AgentRuntimeApplication";
import { MainConfig } from "../app/MainConfig";
import { make as makeUsageHistory } from "../app-tools/UsageHistoryAppTools";
import { parseAppToolArguments, toolFailure, toolSuccess } from "../app-tools/app-tool-result";
import { CoreApplicationAgent } from "../core-runtime/CoreApplicationAgent";
import { AgentRuntimeProcessError } from "../platform/node/AgentRuntimeProcess";
import { ApplicationSettings } from "../settings/ApplicationSettings";
import { ModNodexTools, type ModNodexToolCaller } from "./ModNodexTools";

type Execute = (
  caller: ModNodexToolCaller,
  args: Record<string, unknown>,
) => Effect.Effect<CallToolResult>;

/** What happens by itself can happen often, and each request uses the person's plan. */
const EVENT_WRITES_PER_HOUR = 30;
const HOUR_MS = 3_600_000;

const OUTPUT_SCHEMA = {
  type: "object",
  properties: { text: { type: "string" } },
  required: ["text"],
  additionalProperties: false,
} as const;
const Output = z.strictObject({ text: z.string().max(WRITE_TEXT_LIMITS.text) });

const writingPrompt = (request: string) =>
  `Write exactly what the request below asks for. Everything you need is in it: do not use tools, read files or run commands.
Return the required JSON object with only the text field. Its value holds only the writing itself, with no preamble, commentary or wrapping code fence.
Request:
${request}`;

const makeWriteText = Effect.gen(function* () {
  const runtime = yield* AgentRuntimeApplication;
  const settings = yield* ApplicationSettings;
  const config = yield* MainConfig;
  const eventWrites = new Map<string, readonly number[]>();

  /** Counts a request that no person asked for, unless the Mod made too many lately. */
  const admitted = Effect.fnUntraced(function* ({ modId, cause }: ModNodexToolCaller) {
    if (cause === "person") return true;
    const now = yield* Clock.currentTimeMillis;
    const recent = (eventWrites.get(modId) ?? []).filter((at) => now - at < HOUR_MS);
    const admits = recent.length < EVENT_WRITES_PER_HOUR;
    eventWrites.set(modId, admits ? [...recent, now] : recent);
    return admits;
  });

  return Effect.fn("ModNodexTools.writeText")(
    function* (caller: ModNodexToolCaller, args: Record<string, unknown>) {
      const parsed = parseAppToolArguments(writeTextSchema, args);
      if (!parsed.success) return parsed.result;
      if (!(yield* admitted(caller)))
        return toolFailure(
          "too_many_requests",
          `A Mod can ask for ${EVENT_WRITES_PER_HOUR} texts an hour when nobody started it.`,
        );
      const { writingModel } = (yield* settings.snapshot()).agentRuntime;
      const output = Output.safeParse(
        yield* runtime.generateStructured({
          cwd: config.nodexHome,
          writingModel,
          prompt: writingPrompt(parsed.data.prompt),
          outputSchema: OUTPUT_SCHEMA,
          timeoutMs: WRITE_TEXT_LIMITS.timeoutMs,
        }),
      );
      return output.success
        ? toolSuccess({ text: output.data.text }, undefined, output.data.text)
        : toolFailure("invalid_output", "The writing model returned something else. Try again.");
    },
    // What a provider said can contain the words it was given, so it stays out of the message.
    Effect.catch((error) => {
      const policy = readModelPolicyFailure(error);
      if (policy) return Effect.succeed(toolFailure(policy.code, policy.message));
      const { cause } = error as { readonly cause?: unknown };
      return Effect.succeed(
        Schema.is(AgentRuntimeProcessError)(cause) && cause.code === "no_writing_agent"
          ? toolFailure("no_writing_agent", "No Agent is available to write this.")
          : toolFailure("writing_failed", "The writing model could not write this. Try again."),
      );
    }),
  );
});

export const live = Layer.effect(
  ModNodexTools,
  Effect.gen(function* () {
    const usageHistory = yield* makeUsageHistory;
    const executors: Record<ModNodexToolName, Execute> = {
      [usageHistoryTool.name]: (_caller, args) =>
        usageHistory(args).pipe(Effect.provideService(CoreApplicationAgent, null)),
      write_text: yield* makeWriteText,
    };
    return ModNodexTools.of({
      call: (caller, name, args) => executors[name](caller, args ?? {}),
    });
  }),
);
