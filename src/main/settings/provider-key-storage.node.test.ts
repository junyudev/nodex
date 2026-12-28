import { PROVIDER_SLUG_MAX_CHARS } from "@nodex/agent-runtime/contracts";
import { CONNECTION_MARKS } from "../../shared/connection-marks";
import { providerKeyRuntimeInstanceId } from "../../shared/provider-keys";
import { expect, it } from "vite-plus/test";
import { presentProviderKeys, readStoredProviderKeys } from "./provider-key-storage";

it("keeps legacy Claude connections and explicitly saved Codex connections on their original Agent", () => {
  const legacy = {
    id: "legacy",
    target: { preset: "deepseek", endpoint: "international" },
    displayName: "DeepSeek",
    enabled: true,
    models: [{ id: "deepseek-v4-pro", name: "DeepSeek Pro" }],
    keyHint: "",
    secretRef: "17cf7bd8-a2c9-4e8e-b706-3569ad860c50",
  };
  const codex = {
    ...legacy,
    id: "codex",
    target: { ...legacy.target, agent: "codex" },
  };
  expect(presentProviderKeys(readStoredProviderKeys([legacy, codex])).connections).toMatchObject([
    { id: "legacy", agent: "claudeAgent", models: legacy.models },
    { id: "codex", agent: "codex", models: codex.models },
  ]);
});
it("gives saved custom endpoints without an icon one of their own, the same on every read", () => {
  const custom = (id: string, extra = {}) => ({
    id,
    target: { preset: "custom", baseUrl: "https://gateway.example/v1", agent: "codex" },
    displayName: id,
    enabled: true,
    models: [{ id: "model-1" }],
    keyHint: "",
    secretRef: "17cf7bd8-a2c9-4e8e-b706-3569ad860c50",
    ...extra,
  });
  const preset = custom("preset", {
    target: { preset: "deepseek", endpoint: "international", agent: "codex" },
  });
  const saved = [
    custom("a"),
    preset,
    custom("b", { mark: "retired-mark" }),
    custom("c", { mark: "rope" }),
  ];
  const read = () =>
    presentProviderKeys(readStoredProviderKeys(saved)).connections.map(({ mark }) => mark);
  const [a, deepseek, b, c] = read();
  expect(deepseek).toBeNull();
  expect(c).toBe("rope");
  expect(new Set([a, b, c]).size).toBe(3);
  expect([a, b].every((mark) => mark && CONNECTION_MARKS.includes(mark))).toBe(true);
  expect(read()).toEqual([a, deepseek, b, c]);
});
it("skips saved connections whose runtime ID or name is invalid, including disabled connections", () => {
  const preset = "deepseek";
  const longestId = "a".repeat(
    PROVIDER_SLUG_MAX_CHARS - providerKeyRuntimeInstanceId({ id: "", preset }).length,
  );
  const connection = {
    id: longestId,
    displayName: "  DeepSeek  ",
    target: { preset, endpoint: "international", agent: "codex" },
    enabled: false,
    models: [{ id: "deepseek-v4-pro", name: "DeepSeek Pro" }],
    keyHint: "",
    secretRef: "17cf7bd8-a2c9-4e8e-b706-3569ad860c50",
  };
  const stored = readStoredProviderKeys([
    { ...connection, id: `${longestId}a` },
    { ...connection, displayName: " \t\n " },
    connection,
  ]);
  expect(stored).toHaveLength(1);
  expect(presentProviderKeys(stored).connections[0]).toMatchObject({
    id: longestId,
    displayName: "DeepSeek",
    enabled: false,
  });
});
