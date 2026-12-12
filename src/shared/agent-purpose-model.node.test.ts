import type { AgentRuntimeOperations } from "@nodex/agent-runtime/contracts";
import { describe, expect, it } from "vite-plus/test";
import { writingModelCandidates } from "./agent-runtime-utility-model";
import { inboxDefaultSuggestionModel } from "./inbox";
import {
  DEFAULT_MODEL_POLICY,
  projectModelPolicyCatalog,
  setDefaultModel,
  setModelOn,
} from "./model-policy";

type Provider = AgentRuntimeOperations["providers.read"]["output"][number];
type Model = Provider["models"][number];

const model = (slug: string, isDefault = false): Model => ({
  slug,
  name: slug,
  isCustom: false,
  isDefault,
  capabilities: null,
});

const provider = (driver: string, models: readonly Model[]): Provider => ({
  instanceId: driver,
  driver,
  enabled: true,
  installed: true,
  version: "test",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-12-12T00:00:00Z",
  models,
  slashCommands: [],
  skills: [],
});

describe("models for Nodex's background work", () => {
  it("picks the newest Codex model for each purpose from the enabled catalog", () => {
    const codex = provider("codex", [
      model("gpt-7-astra", true),
      model("gpt-6.2-luna"),
      model("gpt-6.2-sol"),
      model("gpt-7-sol", false),
      model("openai.gpt-6.10-luna"),
      model("gpt-6.10-sol"),
      model("gpt-8-luna-preview"),
    ]);
    const policy = setModelOn(DEFAULT_MODEL_POLICY, codex, "gpt-7-sol", false);
    const [projected] = projectModelPolicyCatalog([codex], policy);

    expect(writingModelCandidates([codex], policy, null)[0]?.model).toBe("openai.gpt-6.10-luna");
    expect(inboxDefaultSuggestionModel(projected!)?.slug).toBe("gpt-6.10-sol");
  });

  it("prioritizes Claude Haiku for writing and the newest Sonnet for suggestions", () => {
    const claude = provider("claudeAgent", [
      model("claude-opus-7", true),
      model("claude-haiku-4-5-20251001"),
      model("claude-sonnet-6-2"),
      model("claude-haiku-5-5"),
      model("claude-sonnet-6-10"),
    ]);

    expect(writingModelCandidates([claude], DEFAULT_MODEL_POLICY, null)[0]?.model).toBe(
      "claude-haiku-5-5",
    );
    expect(inboxDefaultSuggestionModel(claude)?.slug).toBe("claude-sonnet-6-10");

    const policy = setModelOn(
      setModelOn(DEFAULT_MODEL_POLICY, claude, "claude-haiku-4-5-20251001", false),
      claude,
      "claude-haiku-5-5",
      false,
    );
    expect(writingModelCandidates([claude], policy, null)[0]?.model).toBe("claude-sonnet-6-10");
  });

  it("uses the resolved Agent default when the purpose families are absent", () => {
    const codex = provider("codex", [model("gpt-6-astra", true), model("gpt-7-astra")]);
    const policy = setDefaultModel(DEFAULT_MODEL_POLICY, codex, "gpt-7-astra");
    const [projected] = projectModelPolicyCatalog([codex], policy);
    const chat = { instanceId: codex.instanceId, model: "gpt-6-astra" };

    // A title for a chat on this Agent is written by the chat's own model before the default.
    expect(writingModelCandidates([codex], policy, null, chat)[0]?.model).toBe("gpt-6-astra");
    expect(writingModelCandidates([codex], policy, null)[0]?.model).toBe("gpt-7-astra");
    expect(inboxDefaultSuggestionModel(projected!)?.slug).toBe("gpt-7-astra");
    expect(writingModelCandidates([codex], policy, chat)[0]?.model).toBe("gpt-6-astra");
    expect(inboxDefaultSuggestionModel({ ...codex, models: [model("gpt-6-astra")] })?.slug).toBe(
      "gpt-6-astra",
    );
  });
});
