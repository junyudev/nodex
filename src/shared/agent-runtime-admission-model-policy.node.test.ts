import { describe, expect, it } from "vite-plus/test";
import { CONNECTION_MARKS, pickConnectionMark, type ConnectionMark } from "./connection-marks";
import {
  DEFAULT_MODEL_POLICY as defaults,
  ModelPolicySchema,
  canStartModel,
  isModelOn,
  isModelSwitchOn,
  setModelOn,
  setNodexOn,
  isProviderOn,
  policyModelKey,
  modelPolicyFailure,
  projectModelPolicyCatalog,
  automaticModelCatalog,
  automaticDefaultModel,
  chosenDefaultModel,
  isRecommendedModel,
  setDefaultModel,
  withFreeModelsOn,
} from "./model-policy";
import {
  PROVIDER_KEY_LIMIT,
  ProviderKeyConnectInputSchema,
  isProviderKeyRuntimeInstanceId,
  providerKeyBaseUrl,
  providerKeyBaseUrlProblem,
  providerKeyClaudeModelEnvironment,
  providerKeyDefaultName,
  providerKeyModelName,
  providerKeyModels,
  providerKeyPresetOfInstanceId,
  providerKeyRuntimeInstanceId,
} from "./provider-keys";

describe("model policy", () => {
  const credit = { instanceId: "nodex_codex_alice", driver: "codex", source: "nodex" };
  const native = { instanceId: "codex_work", driver: "codex" };
  describe("Profile model policy", () => {
    it("starts OpenCode off, free models included, and every other provider on", () => {
      for (const driver of ["opencode", "opencode2"]) {
        expect(isModelOn(defaults, { ...native, driver }, "opencode/x-free")).toBe(false);
        expect(isModelOn(defaults, { ...native, driver }, "opencode/x")).toBe(false);
      }
      expect(isModelOn(defaults, credit, "new-model")).toBe(true);
      expect(isModelOn(defaults, { ...native, driver: "antigravity" }, "gemini")).toBe(true);
    });
    it("turns on a provider's free models and nothing else", () => {
      const provider = {
        ...native,
        driver: "opencode",
        models: [{ slug: "opencode/x-free" }, { slug: "opencode/x" }],
      };
      const policy = withFreeModelsOn(defaults, provider);
      expect(isModelOn(policy, provider, "opencode/x-free")).toBe(true);
      expect(isModelOn(policy, provider, "opencode/x")).toBe(false);
      expect(
        automaticModelCatalog(projectModelPolicyCatalog([provider], defaults))[0]?.models,
      ).toEqual([]);
    });
    it("automatically offers exact zero-rate WorkBuddy models while preserving individual choices", () => {
      const provider = {
        instanceId: "acp-workbuddy",
        driver: "workbuddy",
        models: [
          { slug: "flash", creditMultiplier: 0 },
          { slug: "flash-sg", creditMultiplier: 0.03 },
          { slug: "hy", creditMultiplier: 0 },
          { slug: "auto" },
        ],
      } as const;
      const policy = setModelOn(defaults, provider, "hy", false);
      const enabled = (
        models: readonly { readonly slug: string; readonly creditMultiplier?: number }[],
      ) =>
        automaticModelCatalog(projectModelPolicyCatalog([{ ...provider, models }], policy)).flatMap(
          (entry) => entry.models.map(({ slug }) => slug),
        );
      expect(enabled(provider.models)).toEqual(["flash"]);
      expect(
        enabled([
          { slug: "flash", creditMultiplier: 0.02 },
          { slug: "flash-sg", creditMultiplier: 0 },
          { slug: "hy", creditMultiplier: 0 },
        ]),
      ).toEqual(["flash-sg"]);
      expect(projectModelPolicyCatalog([provider], policy)[0]?.models).toHaveLength(4);
      const approved = setModelOn(policy, provider, "flash-sg", true);
      expect(
        automaticModelCatalog(projectModelPolicyCatalog([provider], approved))[0]?.models.map(
          (model) => model.slug,
        ),
      ).toEqual(["flash"]);
      const onAt = (creditMultiplier: number | undefined) =>
        projectModelPolicyCatalog(
          [{ ...provider, models: [{ slug: "flash-sg", creditMultiplier }] }],
          approved,
        )[0]?.models[0]?.policy.on;
      expect([onAt(0.03), onAt(0.02), onAt(0.04), onAt(undefined)]).toEqual([
        true,
        true,
        false,
        false,
      ]);
    });
    it("preserves individual exceptions through provider off/on and account changes", () => {
      const off = setModelOn(defaults, credit, "sol", false);
      const disabled = setNodexOn(off, false);
      expect(isModelSwitchOn(disabled, credit, "sol")).toBe(false);
      expect(isModelSwitchOn(disabled, credit, "luna")).toBe(true);
      const bob = { ...credit, instanceId: "nodex_codex_bob" };
      expect(isModelOn(disabled, bob, "new-model")).toBe(false);
      expect(setNodexOn(disabled, true)).toEqual(off);
      // Only Nodex has a switch of its own; another provider is on while its Agent is.
      expect(isProviderOn(disabled, native)).toBe(true);
      expect(policyModelKey(credit, "sol")).toEqual(policyModelKey(bob, "sol"));
      expect(policyModelKey(native, "sol")).not.toEqual(
        policyModelKey({ ...native, instanceId: "codex_personal" }, "sol"),
      );
      expect(policyModelKey(native, "sol")).not.toEqual(policyModelKey(native, "SOL"));
    });
    it.each(["person", "nodex-agent", "agent", "automatic"] as const)(
      "enforces the origin matrix for %s",
      (origin) => {
        expect(canStartModel(defaults, native, "sol", origin)).toBe(true);
        expect(canStartModel(defaults, credit, "sol", origin)).toBe(
          origin === "person" || origin === "nodex-agent",
        );
        expect(
          canStartModel({ ...defaults, agentsMayChooseCredit: true }, credit, "sol", origin),
        ).toBe(origin !== "automatic");
        expect(
          canStartModel(setModelOn(defaults, native, "sol", false), native, "sol", origin),
        ).toBe(false);
      },
    );
    it("names the exact model, refuses non-retryably and never widens off via origin", () => {
      expect(
        modelPolicyFailure(
          setModelOn(defaults, credit, "gpt-6.1-sol", false),
          credit,
          "gpt-6.1-sol",
          "person",
          "GPT-6.1 Sol",
        ),
      ).toEqual({
        code: "model_off",
        retryable: false,
        message: "GPT-6.1 Sol on Nodex is off in Settings → Agents. Choose another model.",
      });
      expect(modelPolicyFailure(defaults, credit, "sol", "agent")?.code).toBe(
        "credit_requires_person",
      );
    });
    it("keeps all Settings rows while automatic resolution excludes credit and off models", () => {
      const policy = setModelOn(defaults, native, "sol", false);
      const providers = projectModelPolicyCatalog(
        [
          { ...native, models: [{ slug: "sol" }, { slug: "luna" }] },
          { ...credit, models: [{ slug: "sol" }] },
        ],
        policy,
      );
      expect(providers[0]?.models[0]?.policy).toEqual({
        on: false,
        switchOn: false,
        spendsCredit: false,
      });
      expect(
        automaticModelCatalog(providers).map((provider) =>
          provider.models.map((model) => model.slug),
        ),
      ).toEqual([["luna"]]);
    });
    it("runs the person's default while it is on and the recommendation otherwise", () => {
      const models = [{ slug: "astra", isDefault: true }, { slug: "sol" }, { slug: "luna" }];
      const defaultOf = (policy: typeof defaults) =>
        projectModelPolicyCatalog([{ ...native, models }], policy)[0]!.models.flatMap((model) =>
          model.isDefault ? [model.slug] : [],
        );
      expect(defaultOf(defaults)).toEqual(["astra"]);
      const chosen = setDefaultModel(defaults, native, "sol");
      expect(defaultOf(chosen)).toEqual(["sol"]);
      expect(defaultOf(setModelOn(chosen, native, "sol", false))).toEqual(["astra"]);
      expect(
        defaultOf(setModelOn(setModelOn(chosen, native, "sol", false), native, "astra", false)),
      ).toEqual(["luna"]);
      // A catalog projected again keeps the Agent's recommendation, not the earlier resolution.
      const projected = projectModelPolicyCatalog([{ ...native, models }], chosen);
      const again = projectModelPolicyCatalog(projected, defaults)[0]!.models;
      expect(
        again.map((model) => [model.slug, model.isDefault, isRecommendedModel(model)]),
      ).toEqual([
        ["astra", true, true],
        ["sol", false, false],
        ["luna", false, false],
      ]);
      expect(defaultOf(setDefaultModel(chosen, native, null))).toEqual(["astra"]);
      expect(setDefaultModel(chosen, native, null)).toEqual(defaults);
    });
    it("keeps a Nodex default across accounts and out of automatic work", () => {
      const chosen = setDefaultModel(defaults, credit, "sol");
      expect(chosenDefaultModel(chosen, { ...credit, instanceId: "nodex_codex_bob" })).toBe("sol");
      expect(chosenDefaultModel(chosen, { ...credit, driver: "claudeAgent" })).toBeUndefined();
      expect(
        automaticDefaultModel(chosen, { ...credit, models: [{ slug: "sol", isDefault: true }] }),
      ).toBeUndefined();
      const native2 = setDefaultModel(defaults, native, "luna");
      expect(
        automaticDefaultModel(native2, {
          ...native,
          models: [{ slug: "astra", isDefault: true }, { slug: "luna" }],
        })?.slug,
      ).toBe("luna");
      expect(
        automaticDefaultModel(setModelOn(native2, native, "luna", false), {
          ...native,
          models: [{ slug: "astra", isDefault: true }, { slug: "luna" }],
        })?.slug,
      ).toBe("astra");
    });
    it("rejects malformed policy without defaulting open", () => {
      expect(
        ModelPolicySchema.safeParse({ ...defaults, agentsMayChooseCredit: "yes" }).success,
      ).toBe(false);
    });
  });
});

describe("provider keys", () => {
  it("keeps a provider's chat models, known ones first", () => {
    expect(
      providerKeyModels("deepseek", [
        { id: "deepseek-flash" },
        { id: "deepseek-embedding" },
        { id: "deepseek-v4-flash-vision-exp" },
        { id: "deepseek-v4-pro", name: "" },
        { id: "deepseek-v5-preview" },
        { id: "deepseek-flash" },
      ]).map(({ id }) => id),
    ).toEqual(["deepseek-v4-pro", "deepseek-flash", "deepseek-v5-preview"]);
    expect(providerKeyModels("moonshot", [{ id: "moonshot-v1-8k" }, { id: "kimi-k3" }])).toEqual([
      { id: "kimi-k3" },
    ]);
    expect(
      providerKeyModels("zhipu", [{ id: "glm-5.3" }, { id: "glm-5v-turbo" }, { id: "cogview-4" }]),
    ).toEqual([{ id: "glm-5.3" }]);
    expect(
      providerKeyModels("custom", [
        { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" },
        { id: "text-embedding-3" },
      ]),
    ).toEqual([{ id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" }]);
  });

  it("keeps what the provider says about a model over what Nodex knows", () => {
    expect(
      providerKeyModels("deepseek", [
        { id: "deepseek-flash", contextWindow: 524_288, images: false },
        { id: "deepseek-v5-preview", reasoningEfforts: ["low", "high"] },
      ]),
    ).toEqual([
      {
        id: "deepseek-flash",
        contextWindow: 524_288,
        reasoningEfforts: ["low", "high", "max"],
        defaultReasoningEffort: "high",
        images: false,
      },
      { id: "deepseek-v5-preview", reasoningEfforts: ["low", "high"] },
    ]);
  });

  it("saves only names the provider gives, and reads the rest from the ID when they show", () => {
    const listed = providerKeyModels("custom", [
      { id: "gpt-6-luna", name: "gpt-6-luna" },
      { id: "claude-opus-5-6", name: "Opus for everyone" },
      { id: "auto" },
    ]);
    expect(listed).toEqual([
      { id: "gpt-6-luna" },
      { id: "claude-opus-5-6", name: "Opus for everyone" },
      { id: "auto" },
    ]);
    expect(listed.map((model) => providerKeyModelName("custom", model))).toEqual([
      "GPT-6 Luna",
      "Opus for everyone",
      "auto",
    ]);
    // An ID that follows the newest release leaves out which one that is.
    expect(providerKeyModelName("deepseek", { id: "deepseek-flash" })).toBe("DeepSeek V4.1 Flash");
  });

  it("gives every connection its own icon, in a new color while there is one", () => {
    const marks: ConnectionMark[] = [];
    for (let index = 0; index < PROVIDER_KEY_LIMIT; index += 1)
      marks.push(pickConnectionMark(`connection-${index}`, marks));
    expect(new Set(marks).size).toBe(PROVIDER_KEY_LIMIT);
    // The marks repeat their eight colors in order.
    expect(new Set(marks.slice(0, 8).map((mark) => CONNECTION_MARKS.indexOf(mark) % 8)).size).toBe(
      8,
    );
  });

  it("points Claude Code's own model names at the provider's models", () => {
    expect(
      providerKeyClaudeModelEnvironment([
        { id: "deepseek-v4-pro", name: "Pro" },
        { id: "deepseek-flash", name: "Flash" },
      ]),
    ).toMatchObject({
      ANTHROPIC_DEFAULT_OPUS_MODEL: "deepseek-v4-pro",
      ANTHROPIC_DEFAULT_HAIKU_MODEL: "deepseek-flash",
    });
    expect(providerKeyClaudeModelEnvironment([])).toEqual({});
  });

  it("round-trips runtime instance ids", () => {
    const id = providerKeyRuntimeInstanceId({ id: "3f2a-91", preset: "deepseek" });
    expect(isProviderKeyRuntimeInstanceId(id)).toBe(true);
    expect(providerKeyPresetOfInstanceId(id)).toBe("deepseek");
    expect(isProviderKeyRuntimeInstanceId("key_openai_x")).toBe(false);
    expect(providerKeyPresetOfInstanceId("claude_abc")).toBeNull();
  });

  it("resolves endpoints and validates custom ones", () => {
    expect(
      providerKeyBaseUrl({ preset: "moonshot", endpoint: "international", agent: "claudeAgent" }),
    ).toBe("https://api.moonshot.ai/anthropic");
    expect(
      providerKeyBaseUrl({ preset: "moonshot", endpoint: "international", agent: "codex" }),
    ).toBe("https://api.moonshot.ai/v1");
    expect(
      providerKeyBaseUrl({
        preset: "custom",
        baseUrl: " https://gw.example.com/v1/ ",
        agent: "codex",
      }),
    ).toBe("https://gw.example.com/v1");
    // Claude Code adds `/v1` itself, so the same URL means the gateway's root for it.
    expect(
      providerKeyBaseUrl({
        preset: "custom",
        baseUrl: " https://gw.example.com/v1/ ",
        agent: "claudeAgent",
      }),
    ).toBe("https://gw.example.com");
    expect(
      providerKeyDefaultName({
        preset: "custom",
        baseUrl: "https://api.example.com/a",
        agent: "codex",
      }),
    ).toBe("example.com");
    expect(providerKeyBaseUrlProblem("http://localhost:3000/anthropic")).toBeNull();
    expect(providerKeyBaseUrlProblem("example.com/anthropic")).toBe("invalid");
    expect(providerKeyBaseUrlProblem("http://example.com")).toBe("insecure");
    expect(providerKeyBaseUrlProblem("https://user:pw@example.com")).toBe("credentials");
    expect(providerKeyBaseUrlProblem("https://example.com/path?query=value")).toBe("query");
    expect(providerKeyBaseUrlProblem("https://example.com/path#fragment")).toBe("query");
    expect(
      ProviderKeyConnectInputSchema.safeParse({
        target: { preset: "deepseek", endpoint: "china", agent: "codex" },
        apiKey: "sk-123",
      }).success,
    ).toBe(false);
    expect(
      ProviderKeyConnectInputSchema.safeParse({
        target: { preset: "zhipu", endpoint: "china", agent: "codex" },
        apiKey: "sk-123",
      }).success,
    ).toBe(true);
  });
});
