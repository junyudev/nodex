import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, screen } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import {
  DEFAULT_MODEL_POLICY,
  setDefaultModel,
  type ModelPolicy,
} from "../../../../shared/model-policy";
import { agentRuntimeProviderFixture } from "../../../../shared/testing/agent-runtime-snapshot";
import { useCurrentAgentRuntimeProviders } from "@/lib/use-current-agent-runtime-providers";
import { installWindowApi } from "@/test/browser-globals";
import { render, settleAsyncRender } from "@/test/dom";
import { instructionTargetAgents } from "../instruction-catalog";
import { InstructionTargetRows } from "./instruction-target-rows";

test("a floating review target previews the latest chosen default from the same catalog", async () => {
  const provider = agentRuntimeProviderFixture({
    instanceId: "codex",
    driver: "codex",
    models: [
      { slug: "astra", name: "Astra", isDefault: true, isCustom: false, capabilities: null },
      { slug: "luna", name: "Luna", isCustom: false, capabilities: null },
    ],
  });
  let policy = DEFAULT_MODEL_POLICY;
  const listeners = new Set<(value: ModelPolicy) => void>();
  installWindowApi({
    invoke: async (channel: string) => {
      if (channel === "agent-runtime:providers:read") return [provider];
      if (channel === "settings:model-policy:get") return policy;
      if (channel === "app-components:read") return { components: [] };
      throw new Error(channel);
    },
    on: (channel: string, callback: (value: ModelPolicy) => void) => {
      if (channel !== "model-policy-changed") return () => {};
      listeners.add(callback);
      return () => listeners.delete(callback);
    },
  });
  const target = { providerInstanceId: provider.instanceId, model: null, options: {} };
  const onChange = vi.fn();
  function ReviewTarget() {
    const { data } = useCurrentAgentRuntimeProviders();
    return (
      <InstructionTargetRows
        label="Review target"
        agents={instructionTargetAgents(data ?? [])}
        target={target}
        onChange={onChange}
        unavailableLabel="Unavailable"
      />
    );
  }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <ReviewTarget />
    </QueryClientProvider>,
  );
  try {
    await screen.findByText(/Codex · Default model/u);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Review target" }));
      await settleAsyncRender();
    });
    expect(await screen.findByRole("option", { name: /Default model.*Astra/u })).toBeTruthy();

    await act(async () => {
      policy = setDefaultModel(policy, provider, "luna");
      for (const listener of listeners) listener(policy);
      await settleAsyncRender();
    });

    expect(await screen.findByRole("option", { name: /Default model.*Luna/u })).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();
  } finally {
    view.unmount();
    client.clear();
  }
});
