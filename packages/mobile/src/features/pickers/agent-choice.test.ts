import type { AgentCatalog } from "@nodex/mobile-protocol";
import { describe, expect, it } from "vitest";

import {
  agentChipLabel,
  atOfferedEffort,
  chatAgentChange,
  effectiveAgentChoice,
  nextChatAgent,
  offeredEfforts,
  outstandingPick,
  pickChatModel,
} from "./agent-choice";

const efforts = [
  { id: "low", label: "Low" },
  { id: "high", label: "High" },
];

const catalog: AgentCatalog = {
  providers: [
    {
      instanceId: "codex",
      label: "Codex",
      unavailableReason: null,
      models: [
        { id: "m1", label: "Model One", efforts, defaultEffort: "low" },
        { id: "plain", label: "Plain", efforts: [], defaultEffort: null },
      ],
    },
    {
      instanceId: "claude",
      label: "Claude",
      unavailableReason: "Sign in to use this Agent",
      models: [{ id: "m2", label: "Model Two", efforts: [], defaultEffort: null }],
    },
  ],
  defaultChoice: { providerInstanceId: "codex", model: "m1", reasoningEffort: "high" },
};

describe("effectiveAgentChoice", () => {
  it("uses the Host's default when the person chose nothing", () => {
    expect(effectiveAgentChoice(catalog, null)).toEqual(catalog.defaultChoice);
  });

  it("keeps the person's choice while it is offered", () => {
    const chosen = { providerInstanceId: "codex", model: "m1", reasoningEffort: "low" };
    expect(effectiveAgentChoice(catalog, chosen)).toBe(chosen);
  });

  it("falls back when the model is gone or the Agent can't run", () => {
    expect(
      effectiveAgentChoice(catalog, {
        providerInstanceId: "codex",
        model: "gone",
        reasoningEffort: null,
      }),
    ).toEqual(catalog.defaultChoice);
    expect(
      effectiveAgentChoice(catalog, {
        providerInstanceId: "claude",
        model: "m2",
        reasoningEffort: null,
      }),
    ).toEqual(catalog.defaultChoice);
  });

  it("keeps the remembered choice until the catalog has loaded", () => {
    const chosen = { providerInstanceId: "claude", model: "m2", reasoningEffort: "high" };
    expect(effectiveAgentChoice(null, chosen)).toBe(chosen);
  });

  it("runs a model chosen without an effort at the model's own, not the Host default's", () => {
    expect(
      effectiveAgentChoice(catalog, {
        providerInstanceId: "codex",
        model: "m1",
        reasoningEffort: null,
      }),
    ).toMatchObject({ model: "m1", reasoningEffort: "low" });
  });
});

describe("atOfferedEffort", () => {
  const choice = { providerInstanceId: "codex", model: "m1", reasoningEffort: "high" };

  it("prefers the effort picked here while the model offers it", () => {
    expect(atOfferedEffort(catalog, choice, "low").reasoningEffort).toBe("low");
    expect(atOfferedEffort(catalog, choice, "max")).toBe(choice);
  });

  it("falls back to the model's own for an effort it does not offer", () => {
    expect(atOfferedEffort(catalog, { ...choice, reasoningEffort: "max" }).reasoningEffort).toBe(
      "low",
    );
    expect(atOfferedEffort(catalog, { ...choice, model: "plain" }).reasoningEffort).toBeNull();
  });

  it("offers nothing to choose for a model the catalog does not name", () => {
    expect(offeredEfforts(catalog, { ...choice, model: "gone" })).toEqual([]);
    expect(offeredEfforts(catalog, choice)).toBe(efforts);
  });
});

describe("agentChipLabel", () => {
  it("names the model and its effort", () => {
    expect(agentChipLabel(catalog, null)).toBe("Model One · High");
  });

  it("names only a model that offers no effort", () => {
    expect(
      agentChipLabel(catalog, {
        providerInstanceId: "codex",
        model: "plain",
        reasoningEffort: null,
      }),
    ).toBe("Plain");
  });

  it("says Agent when nothing is known yet", () => {
    expect(agentChipLabel(null, null)).toBe("Agent");
  });

  it("shows a remembered model's id before the catalog loads", () => {
    expect(
      agentChipLabel(null, { providerInstanceId: "claude", model: "m2", reasoningEffort: null }),
    ).toBe("m2");
  });
});

describe("a chat's next Agent", () => {
  const catalog: AgentCatalog = {
    providers: ["codex", "claude"].map((instanceId) => ({
      instanceId,
      label: instanceId,
      unavailableReason: null,
      models: [
        { id: "a", label: "A", efforts, defaultEffort: "low" },
        { id: "b", label: "B", efforts, defaultEffort: "low" },
        { id: "plain", label: "Plain", efforts: [], defaultEffort: null },
      ],
    })),
    defaultChoice: null,
  };
  const reported = { providerInstanceId: "codex", model: "a", reasoningEffort: "high" };
  const to = (providerInstanceId: string, model: string, reasoningEffort: string | null = null) => {
    const pick = { model: { providerInstanceId, model }, reasoningEffort };
    const next = nextChatAgent(catalog, reported, pick);
    return {
      next,
      change: chatAgentChange(reported, next),
      left: outstandingPick(catalog, reported, pick),
    };
  };

  it("carries the effort in force to the Agent's other models, and not to another Agent", () => {
    expect(to("codex", "b").next).toMatchObject({ model: "b", reasoningEffort: "high" });
    expect(to("codex", "plain").next).toMatchObject({ model: "plain", reasoningEffort: null });
    expect(to("claude", "a").next).toMatchObject({ model: "a", reasoningEffort: "low" });
    expect(to("claude", "a", "high").change).toEqual({
      agent: { providerInstanceId: "claude", model: "a", reasoningEffort: "high" },
    });
  });

  it("names the model only to change it, so one chosen on a desktop meanwhile stays", () => {
    const pick = { model: null, reasoningEffort: "low" };
    expect(chatAgentChange(reported, nextChatAgent(catalog, reported, pick))).toEqual({
      reasoningEffort: "low",
    });
    expect(chatAgentChange(reported, nextChatAgent(catalog, reported, null))).toEqual({});
    expect(to("codex", "a").change).toEqual({});
  });

  it("keeps a picked model that is no longer offered, for its host to refuse", () => {
    expect(to("codex", "gone").change).toMatchObject({ agent: { model: "gone" } });
  });

  it("lets go of each part of a pick once the chat runs at it", () => {
    // The effort waits for its model, even when the last model ran at the same one.
    expect(to("claude", "a", "high").left).toMatchObject({ reasoningEffort: "high" });
    expect(to("codex", "a", "low").left).toEqual({ model: null, reasoningEffort: "low" });
    expect(to("codex", "a", "high").left).toBeNull();
    expect(to("codex", "a").left).toBeNull();
  });

  it("drops an effort the chat's model lacks, so it can't undo one chosen on a desktop later", () => {
    const pick = { model: { providerInstanceId: "codex", model: "plain" }, reasoningEffort: "low" };
    const plain = { ...reported, model: "plain", reasoningEffort: null };
    expect(outstandingPick(catalog, reported, pick)).toBe(pick);
    expect(outstandingPick(catalog, plain, pick)).toBeNull();
    // Until the catalog names the model, nothing says the effort is wrong.
    expect(outstandingPick(null, plain, pick)).toMatchObject({ reasoningEffort: "low" });
  });

  it("keeps a picked effort within its Agent, and leaves it behind for another", () => {
    const effort = { model: null, reasoningEffort: "low" };
    const model = (providerInstanceId: string, id: string) => ({ providerInstanceId, model: id });
    const within = pickChatModel(reported, effort, model("codex", "b"));
    expect(within.reasoningEffort).toBe("low");
    const across = pickChatModel(reported, within, model("claude", "a"));
    expect(across.reasoningEffort).toBeNull();
    // Returning to the chat's own model before sending leaves nothing to change.
    const back = pickChatModel(reported, { ...across, reasoningEffort: "low" }, reported);
    expect(outstandingPick(catalog, reported, back)).toBeNull();
  });
});
