import { expect, it } from "vite-plus/test";
import { modelPolicyCatalog } from "./model-policy-catalog";
import { DEFAULT_MODEL_POLICY, automaticModelCatalog, setModelOn } from "../../shared/model-policy";
import { projectAgentCatalog } from "../../host/mobile/catalog";
import { inboxAgentCandidates } from "../../host/inbox-application/inbox-agent-candidates";
import { selectPageTextRewriteModel } from "../page-text-rewrite/rewrite-model";
import type { AgentRuntimeOperations } from "@nodex/agent-runtime/contracts";
import { modelAccessFixture as access } from "../nodex-account/model-access-fixture";
const alice = {
  issuer: "https://clerk.nodex.jyu.app",
  subject: "alice",
  email: null,
  name: null,
  imageUrl: null,
};
const native: AgentRuntimeOperations["providers.read"]["output"][number] = {
  instanceId: "codex",
  driver: "codex",
  displayName: "Codex",
  enabled: true,
  installed: true,
  version: "1",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-11-07T00:00:00.000Z",
  slashCommands: [],
  skills: [],
  supportsTextGeneration: true,
  models: [
    { slug: "off", name: "Off", isDefault: true, isCustom: false, capabilities: null },
    { slug: "on", name: "On", isCustom: false, capabilities: null },
  ],
};
const choice = { instanceId: "missing", model: null, reasoningEffort: null, serviceTier: null };
it("keeps Nodex inventory when managed processes are absent and preserves model policy across accounts", () => {
  const policy = setModelOn(
    DEFAULT_MODEL_POLICY,
    { instanceId: "unused", driver: "codex", source: "nodex" },
    "gpt-6.2-sol",
    false,
  );
  const first = modelPolicyCatalog([], policy, { identity: alice, access });
  const second = modelPolicyCatalog([], policy, { identity: { ...alice, subject: "bob" }, access });
  expect(first).toHaveLength(2);
  expect(second.map((provider) => provider.instanceId)).not.toEqual(
    first.map((provider) => provider.instanceId),
  );
  for (const providers of [first, second])
    expect(
      providers
        .find((provider) => provider.driver === "codex")
        ?.models.find((model) => model.slug === "gpt-6.2-sol")?.policy,
    ).toEqual({ on: false, switchOn: false, spendsCredit: true });
});
it("planner, Mobile and Refine automatic paths skip credit and disabled model defaults", () => {
  const policy = setModelOn(DEFAULT_MODEL_POLICY, native, "off", false);
  const providers = modelPolicyCatalog([native], policy, { identity: alice, access });
  expect(
    automaticModelCatalog(providers).flatMap((provider) =>
      provider.models.map((model) => model.slug),
    ),
  ).toEqual(["on"]);
  expect(projectAgentCatalog(providers, choice).defaultChoice).toEqual({
    providerInstanceId: "codex",
    model: "on",
    reasoningEffort: null,
  });
  expect(
    inboxAgentCandidates(providers, { now: 0, useModelGuide: false }).flatMap((provider) =>
      provider.models.map((model) => model.model),
    ),
  ).toEqual(["on"]);
  expect(selectPageTextRewriteModel(providers, { suggestionAgent: choice })?.model).toBe("on");
  const onlyCredit = providers.filter((provider) => provider.source === "nodex");
  expect(projectAgentCatalog(onlyCredit, choice).defaultChoice).toBeNull();
  expect(inboxAgentCandidates(onlyCredit, { now: 0, useModelGuide: false })).toEqual([]);
  expect(selectPageTextRewriteModel(onlyCredit, { suggestionAgent: choice })).toBeNull();
});

it("projects current grants over late runtime results and removes retired accounts", () => {
  const managed = { identity: alice, access };
  const stale = modelPolicyCatalog([native], DEFAULT_MODEL_POLICY, managed);
  const next = {
    identity: alice,
    access: { models: [{ id: "future", label: "Future", protocol: "openai" as const }] },
  };
  const updated = modelPolicyCatalog(stale, DEFAULT_MODEL_POLICY, next);
  expect(updated.map((p) => p.models.map((m) => m.slug))).toEqual([["off", "on"], ["future"]]);
  for (const account of [null, { identity: { ...alice, subject: "bob" }, access: { models: [] } }])
    expect(
      modelPolicyCatalog(stale, DEFAULT_MODEL_POLICY, account).map((p) => p.instanceId),
    ).toEqual(["codex"]);
});
