import { describe, expect, it, vi } from "vite-plus/test";
import type { AgentModelOption } from "../../shared/types";
import { catalogModel } from "./agent-model-catalog.test-fixtures";
import {
  listedModelCatalog,
  resolveReasoningEffortForModelChange,
} from "./listed-agent-model-catalog";

const withEfforts = (
  id: string,
  efforts: readonly string[],
  defaultReasoningEffort: string,
): AgentModelOption => ({
  ...catalogModel(id),
  supportedReasoningEfforts: efforts.map((reasoningEffort) => ({
    reasoningEffort,
    description: "",
  })),
  defaultReasoningEffort,
});

const codex = { kind: "codex", model: "a", reasoningEffort: "high", serviceTier: "fast" } as const;

describe("resolveReasoningEffortForModelChange", () => {
  const models = [
    withEfforts("keeps", ["medium", "high"], "medium"),
    withEfforts("defaults", ["low", "medium"], "medium"),
    withEfforts("prefers-high", ["low", "high", "xhigh"], "none"),
    withEfforts("first", ["low", "medium"], "none"),
  ];
  const next = (nextModelId: string, currentReasoningEffort = "xhigh") =>
    resolveReasoningEffortForModelChange({ currentReasoningEffort, nextModelId, models });

  it("keeps a supported effort, then tries the model default, High and the first level", () => {
    expect(next("keeps", "high")).toBe("high");
    expect(next("defaults")).toBe("medium");
    expect(next("prefers-high", "medium")).toBe("high");
    expect(next("first")).toBe("low");
  });

  it("offers the standard Codex levels for a model the list does not describe", () => {
    expect(next("unlisted", "medium")).toBe("medium");
  });

  it("leaves Persistent for the highest level a model without it offers", () => {
    const persistentModels = [
      withEfforts("persistent", ["medium", "ultra", "persistent"], "medium"),
      withEfforts("top-ultra", ["low", "medium", "ultra"], "medium"),
    ];
    const switchTo = (nextModelId: string) =>
      resolveReasoningEffortForModelChange({
        currentReasoningEffort: "persistent",
        nextModelId,
        models: persistentModels,
      });
    expect(switchTo("persistent")).toBe("persistent");
    expect(switchTo("top-ultra")).toBe("ultra");
  });
});

describe("listedModelCatalog", () => {
  it("lists the visible models for one Agent and selects the current one", () => {
    const models = [
      { ...catalogModel("gpt-5.3-codex-mini", "GPT-5.3 Codex-Mini") },
      { ...catalogModel("hidden"), hidden: true },
    ];
    const catalog = listedModelCatalog({
      binding: { driver: "codex", instanceId: "codex" },
      label: "Codex",
      models,
      selection: { ...codex, model: "gpt-5.3-codex-mini" },
      onSelectionChange: () => {},
    });
    expect(catalog.entries.map((entry) => [entry.model.id, entry.model.displayName])).toEqual([
      ["gpt-5.3-codex-mini", "GPT-5.3 Codex Mini"],
    ]);
    expect(catalog.selected).toEqual({
      binding: { driver: "codex", instanceId: "codex" },
      model: "gpt-5.3-codex-mini",
    });
    expect(catalog.refresh).toBeUndefined();
    expect(catalog.manage).toBeUndefined();
  });

  it.each([
    { tiers: ["priority"], expected: "fast" },
    { tiers: [], expected: null },
    // A model the list does not describe keeps the speed until its catalog says otherwise.
    { tiers: undefined, expected: "ultrafast" },
  ])(
    "chooses a model with a supported effort and fits Ultrafast to $expected",
    async ({ tiers, expected }) => {
      const onSelectionChange = vi.fn();
      const models = [
        withEfforts("a", ["high"], "high"),
        {
          ...withEfforts("b", ["low"], "low"),
          serviceTiers: tiers?.map((id) => ({ id, name: id, description: "" })),
        },
      ];
      const catalog = listedModelCatalog({
        binding: { driver: "codex", instanceId: "codex" },
        label: "Codex",
        models,
        selection: { ...codex, serviceTier: "ultrafast" },
        onSelectionChange,
      });
      await catalog.choose({ binding: { driver: "codex", instanceId: "codex" }, model: "b" });
      expect(onSelectionChange).toHaveBeenCalledWith(
        { ...codex, model: "b", reasoningEffort: "low", serviceTier: expected },
        "model",
      );
    },
  );

  it("keeps a supported Claude effort and otherwise starts the next model at its default", async () => {
    const onSelectionChange = vi.fn();
    const binding = { driver: "claudeAgent", instanceId: "work" } as const;
    const catalog = listedModelCatalog({
      binding,
      label: "Work",
      models: [withEfforts("opus", ["high", "max"], "high"), withEfforts("haiku", [], "default")],
      selection: { kind: "claudeAgent", model: "opus", reasoningEffort: "max", serviceTier: null },
      onSelectionChange,
    });
    await catalog.choose({ binding, model: "opus" });
    expect(onSelectionChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ model: "opus", reasoningEffort: "max" }),
      "model",
    );
    await catalog.choose({ binding, model: "haiku" });
    expect(onSelectionChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ model: "haiku", reasoningEffort: "default" }),
      "model",
    );
  });

  it("lets another Agent's owner fit its effort to the next model", async () => {
    const onSelectionChange = vi.fn();
    const binding = { driver: "acpRegistry", instanceId: "work" } as const;
    const selection = {
      kind: "acp",
      model: "deep",
      reasoningEffort: "high",
      serviceTier: null,
    } as const;
    const catalog = listedModelCatalog({
      binding,
      label: "Work",
      models: [withEfforts("deep", ["low", "high"], "low"), catalogModel("fast")],
      selection,
      onSelectionChange,
    });
    // The owner fits "none" to the next model's advertised levels.
    await catalog.choose({ binding, model: "fast" });
    expect(onSelectionChange).toHaveBeenLastCalledWith(
      { ...selection, model: "fast", reasoningEffort: "none" },
      "model",
    );
  });
});
