import { ProviderInstanceId } from "@nodex/runtime-contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import {
  buildCodexTurnStartParams,
  codexThreadRuntimeParams,
} from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import { makeClaudeQueryOptions } from "../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import {
  AUTOMATION_INSTRUCTIONS,
  HEARTBEAT_INSTRUCTIONS,
  orchestrationInstructions,
} from "./Instructions.ts";
import { acpPromptWithInstructions } from "@nodex/provider-core/server/orchestrationInstructions";
import { compileClaudeModelSelection } from "../claudeModelOptions.ts";
import {
  BUNDLED_CLAUDE_MODEL_CATALOG,
  scopeClaudeModelCatalog,
} from "../provider/ClaudeModelCatalog.ts";
import { ClaudeSettings } from "@nodex/runtime-contracts";
import * as Schema from "effect/Schema";

const ORCHESTRATION_INSTRUCTIONS = orchestrationInstructions({ stepList: "nodex" });

it.effect.each(["approval-required", "auto", "full-access"] as const)(
  "sends mode-independent content tool guidance through Codex's trusted channels in %s mode",
  (runtimeMode) =>
    Effect.gen(function* () {
      const params = yield* buildCodexTurnStartParams({
        nativeThreadId: "native:test",
        codexInput: [{ type: "text", text: "Help with this Page." }],
        runtimePolicy: { runtimeMode, interactionMode: "default", cwd: "/workspace" },
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        hasAppTools: true,
        hostInstructions: "The admitted CLI context is ready.",
        hostOrchestrationInstructions: ORCHESTRATION_INSTRUCTIONS,
      });
      expect(params.additionalContext?.nodex_host).toEqual({
        kind: "application",
        value: "The admitted CLI context is ready.",
      });
      expect(params.additionalContext?.nodex_tools).toEqual({
        kind: "application",
        value: ORCHESTRATION_INSTRUCTIONS,
      });
      expect(Object.keys(params.additionalContext ?? {}).toSorted()).toEqual([
        "nodex_host",
        "nodex_runtime",
        "nodex_tools",
      ]);
      expect(params.additionalContext?.nodex_runtime?.value).toContain("running in Nodex");
      expect(params.additionalContext?.nodex_tools?.value).toContain(
        "Nodex content tools work in every execution mode.",
      );
      expect(params.additionalContext?.nodex_tools?.value).toContain(
        "prefer `nodex_app` tools there.",
      );
      expect(params.additionalContext?.nodex_tools?.value).toContain("Copy the tool’s `url`");
      expect(params.additionalContext?.nodex_tools?.value).toContain("<nodex://pages/ID>");
      expect(params.additionalContext?.nodex_tools?.value).toContain("<nodex://views/ID>");
      expect(params.additionalContext?.nodex_tools?.value).toContain("<nodex://sessions/ID>");
      expect(params.additionalContext?.nodex_tools?.value).toContain("Append #BLOCK_ID");
      expect(params.additionalContext?.nodex_tools?.value).toContain(
        "Write references outside code spans.",
      );
    }),
);

it.each(["acceptEdits", "auto", "bypassPermissions"] as const)(
  "sends content tool guidance with Claude's system preset in %s mode",
  (permissionMode) => {
    const options = makeClaudeQueryOptions({
      nativeThreadId: "native:test",
      resume: false,
      cwd: "/workspace",
      modelSelection: {
        instanceId: ProviderInstanceId.make("claude-work"),
        model: "claude-sonnet-4-6",
      },
      mcpServers: { nodex_app: { type: "http", url: "http://127.0.0.1/mcp" } },
      permissionMode,
      hostInstructions: "The admitted CLI context is ready.",
      hostOrchestrationInstructions: ORCHESTRATION_INSTRUCTIONS,
    });
    expect(options.systemPrompt).toMatchObject({ type: "preset", preset: "claude_code" });
    const prompt =
      typeof options.systemPrompt === "object" &&
      !Array.isArray(options.systemPrompt) &&
      options.systemPrompt?.type === "preset"
        ? options.systemPrompt.append
        : undefined;
    expect(prompt).toContain(ORCHESTRATION_INSTRUCTIONS);
    expect(prompt).toContain("Nodex content tools work in every execution mode.");
    expect(prompt).toContain("The admitted CLI context is ready.");
    expect(prompt).toContain("running in Nodex through the Claude Code harness");
    // Automations and heartbeats are not a Codex feature: every Agent learns them here.
    // Claude Code has mods of its own, whose interface Nodex cannot draw.
    expect(prompt).toContain("write a Nodex Mod with `mods`");
    expect(prompt).toContain(AUTOMATION_INSTRUCTIONS);
    expect(prompt).toContain(HEARTBEAT_INSTRUCTIONS);
  },
);

it("leaves out Nodex tool guidance when only Desktop Tools are connected", () => {
  const options = makeClaudeQueryOptions({
    nativeThreadId: "native:test",
    resume: false,
    cwd: "/workspace",
    modelSelection: {
      instanceId: ProviderInstanceId.make("claude-work"),
      model: "claude-sonnet-4-6",
    },
    mcpServers: { node_repl: { type: "stdio", command: "node" } },
    hostOrchestrationInstructions: ORCHESTRATION_INSTRUCTIONS,
  });
  expect(options.systemPrompt).toMatchObject({ type: "preset", preset: "claude_code" });
  expect(JSON.stringify(options.systemPrompt)).not.toContain("Nodex content tools");
});

const OWN_PROMPT = {
  name: "Translator",
  text: "You translate what you are given.",
  nodex: false,
  mods: false,
  instructions: false,
};

it("gives Claude only the person's words when their system prompt leaves the rest out", () => {
  const optionsFor = (systemPrompt: typeof OWN_PROMPT) =>
    makeClaudeQueryOptions({
      nativeThreadId: "native:test",
      resume: false,
      cwd: "/workspace",
      modelSelection: {
        instanceId: ProviderInstanceId.make("claude-work"),
        model: "claude-sonnet-4-6",
      },
      systemPrompt,
      mcpServers: { nodex_app: { type: "http", url: "http://127.0.0.1/mcp" } },
      hostOrchestrationInstructions: ORCHESTRATION_INSTRUCTIONS,
    });
  const own = optionsFor(OWN_PROMPT);
  expect(own.systemPrompt).toEqual({
    type: "custom",
    prompt: OWN_PROMPT.text,
    snapshot: false,
  });
  expect(own.settings).toMatchObject({ includeGitInstructions: false });
  const withNodex = optionsFor({ ...OWN_PROMPT, nodex: true }).systemPrompt;
  expect(withNodex).toMatchObject({
    type: "custom",
    prompt: expect.stringMatching(/^You translate what you are given\.\n\n[\s\S]*## Nodex tools/u),
  });
});

it.effect("gives Codex only the person's words, and still tells it when Plan ends", () =>
  Effect.gen(function* () {
    const runtimePolicy = {
      runtimeMode: "auto",
      interactionMode: "default",
      cwd: "/workspace",
      systemPrompt: OWN_PROMPT,
    } as const;
    expect(codexThreadRuntimeParams({ mcpSession: undefined, runtimePolicy })).toEqual({
      cwd: "/workspace",
      baseInstructions: OWN_PROMPT.text,
      config: { project_doc_max_bytes: 0 },
    });
    const turn = yield* buildCodexTurnStartParams({
      nativeThreadId: "native:test",
      codexInput: [{ type: "text", text: "Guten Tag" }],
      runtimePolicy,
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
      hasAppTools: false,
    });
    expect(turn.additionalContext).toBeUndefined();
    // Codex keeps the last mode it was sent, and an empty text adds nothing to the chat.
    expect(turn.collaborationMode).toMatchObject({
      mode: "default",
      settings: { developer_instructions: "" },
    });
  }),
);

it("refreshes admitted ACP context on each Turn while preserving native slash commands", () => {
  const state = { interactionMode: "default", hasAppTools: true } as const;
  const prepared = {
    prompt: "Inspect the Page.",
    state,
    previousState: state,
    hostInstructions: "Use the current admitted Page and CLI tools.",
    hostOrchestrationInstructions: ORCHESTRATION_INSTRUCTIONS,
  };
  const prompt = acpPromptWithInstructions(prepared);
  expect(prompt).toContain(prepared.hostInstructions);
  expect(prompt).toContain(ORCHESTRATION_INSTRUCTIONS);
  expect(prompt).toContain("<user_request>\nInspect the Page.\n</user_request>");
  expect(acpPromptWithInstructions({ ...prepared, prompt: "/compact" })).toBe("/compact");
});

it("enforces custom Claude thinking constraints and validated context suffixes at execution", () => {
  const settings = Schema.decodeUnknownSync(ClaudeSettings)({
    customModels: [
      {
        slug: "custom-model",
        capabilities: {
          optionDescriptors: [
            {
              type: "select",
              id: "effort",
              label: "Effort",
              options: [
                { id: "high", label: "High" },
                { id: "max", label: "Max" },
              ],
            },
            { type: "boolean", id: "thinking", label: "Thinking" },
            {
              type: "select",
              id: "contextWindow",
              label: "Context",
              options: [{ id: "1m", label: "1M" }],
            },
          ],
        },
      },
    ],
    modelTraits: {
      "custom-model": {
        disableThinking: true,
        disabledThinkingEfforts: ["high"],
        contextWindows: ["1m"],
      },
    },
  });
  const selection = {
    instanceId: ProviderInstanceId.make("claude-custom"),
    model: "custom-model",
    options: [
      { id: "effort", value: "max" },
      { id: "thinking", value: false },
      { id: "contextWindow", value: "1m" },
    ],
  };
  const options = makeClaudeQueryOptions({
    nativeThreadId: "custom-thread",
    resume: false,
    cwd: "/workspace",
    modelSelection: selection,
    settings,
  });
  expect(options.model).toBe("custom-model[1m]");
  expect(options.effort).toBe("high");
  expect(options.settings).toMatchObject({ alwaysThinkingEnabled: false });
  expect(options.thinking).toBeUndefined();
  const catalog = scopeClaudeModelCatalog(BUNDLED_CLAUDE_MODEL_CATALOG, settings.customModels);
  const required = compileClaudeModelSelection(selection, catalog, {
    "custom-model": { disableThinking: false },
  });
  expect(required.settings.alwaysThinkingEnabled).toBe(true);
  const invalidContext = compileClaudeModelSelection(
    { ...selection, options: [{ id: "contextWindow", value: "9m" }] },
    catalog,
    settings.modelTraits,
  );
  expect(invalidContext.apiModelId).toBe("custom-model");
});
