import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { useNodexSettingsDisclosures } from "@/components/ui/settings";
import { toast } from "@/components/ui/toast";
import { NodexTooltipProvider } from "@/components/ui/tooltip";
import { agentRuntimeRuntime } from "@/lib/agent-runtime-runtime";
import { NODEX_MODELS_ANCHOR } from "@/lib/agent-settings-navigation";
import { createMaitaiStore, MaitaiProvider } from "@/lib/maitai";
import { updateAutomation } from "@/lib/automations-runtime";
import type { Automation } from "@/lib/types";
import { TestQueryProvider } from "@/test/query";
import { DEFAULT_MODEL_POLICY, type ModelPolicy } from "../../../shared/model-policy";
import type { ReactNode } from "react";
import {
  AgentModelsProvider,
  InstanceModels,
  ModelFilterResults,
  NodexModelsSection,
} from "./agent-models";

const updateSettings = vi.fn(async (next: ModelPolicy) => next);
let policy: ModelPolicy;
let runningOnCredit: readonly unknown[];
let signedIn: boolean;
let automations: readonly Automation[];

const provider = (
  instanceId: string,
  driver: string,
  displayName: string,
  source: string | undefined,
  ...models: readonly (readonly [string, string])[]
) => ({
  instanceId,
  driver,
  displayName,
  ...(source ? { source } : {}),
  models: models.map(([slug, name]) => ({ slug, name })),
});
const PROVIDERS = [
  provider(
    "nodex_codex_a",
    "codex",
    "Nodex",
    "nodex",
    ["gpt-6.1-sol", "GPT-6.1 Sol"],
    ["gpt-6-luna", "GPT-6 Luna"],
  ),
  provider("nodex_claude_a", "claudeAgent", "Nodex", "nodex", [
    "claude-opus-5-5",
    "Claude Opus 5.5",
  ]),
  provider("codex", "codex", "Codex", undefined, ["gpt-5.6-sol", "GPT-5.6 Sol"]),
  provider(
    "opencode_a",
    "opencode",
    "OpenCode",
    undefined,
    ["opencode/beam-free", "Beam Free"],
    ["google/gemini-3.5-flash", "Gemini 3.5 Flash"],
  ),
];

vi.mock("@/lib/use-automations-query", () => ({
  useAutomationsQuery: () => ({ data: automations }),
}));
vi.mock("@/lib/automations-runtime", () => ({
  updateAutomation: vi.fn(async (input: { id: string }) => ({ item: { id: input.id } })),
}));
vi.mock("./model-policy", () => ({
  useModelPolicy: () => ({
    settings: policy,
    isLoading: false,
    isSaving: false,
    error: null,
    updateSettings,
  }),
  useModelPolicyCatalog: () => ({
    data: { providers: PROVIDERS, runningOnCredit, complete: true },
    error: null,
    isPending: false,
  }),
}));
vi.mock("@/features/nodex-account/use-nodex-account", () => ({
  useNodexAccount: () => ({
    refreshModels: vi.fn(),
    snapshot: {
      configured: true,
      status: signedIn ? "signed-in" : "signed-out",
      connection: "available",
      credit: { balance: 12.5, unit: "USD" },
      creditsPerUsd: 25,
      modelStatus: {
        creditsPerUsd: 25,
        pricing: {
          groups: [
            {
              models: [{ id: "gpt-6-luna", multiplier: 0.5 }],
            },
          ],
        },
      },
    },
  }),
}));
vi.mock("@/features/nodex-account/nodex-account-identity", () => ({
  resolveNodexAccountView: (account: { snapshot: { status: string } }) => ({
    signedIn: account.snapshot.status === "signed-in",
  }),
}));

const onOpenAccount = vi.fn();
const maitai = createMaitaiStore();
const open = { open: true, onOpenChange: () => undefined };
const modelsTree = (children: ReactNode) => (
  <TestQueryProvider>
    <MaitaiProvider store={maitai}>
      <NodexTooltipProvider>
        <AgentModelsProvider onOpenAccount={onOpenAccount}>{children}</AgentModelsProvider>
      </NodexTooltipProvider>
    </MaitaiProvider>
  </TestQueryProvider>
);
const renderModels = (children: ReactNode) => render(modelsTree(children));
const renderNodex = () => renderModels(<NodexModelsSection disclosure={open} />);
const toggle = async (name: string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole("switch", { name }));
    await Promise.resolve();
  });
};
const lastPolicy = () => updateSettings.mock.lastCall?.[0];

beforeEach(() => {
  policy = DEFAULT_MODEL_POLICY;
  runningOnCredit = [];
  signedIn = true;
  automations = [];
  updateSettings.mockClear();
  vi.mocked(updateAutomation).mockClear();
  onOpenAccount.mockClear();
});
afterEach(cleanup);

test("opens the Nodex card on an anchored arrival and keeps it open on the Agents page", () => {
  function NodexCard({ anchor = null }: { readonly anchor?: string | null }) {
    const disclosure = useNodexSettingsDisclosures(anchor);
    return <NodexModelsSection disclosure={disclosure(NODEX_MODELS_ANCHOR)} />;
  }

  const direct = renderModels(<NodexCard />);
  expect(screen.queryByRole("switch", { name: "GPT-6.1 Sol" })).toBeNull();
  direct.unmount();

  const anchored = renderModels(<NodexCard anchor={NODEX_MODELS_ANCHOR} />);
  expect(screen.getByRole("switch", { name: "GPT-6.1 Sol" })).toBeDefined();
  anchored.rerender(modelsTree(<NodexCard />));
  expect(screen.getByRole("switch", { name: "GPT-6.1 Sol" })).toBeDefined();
});

test("Nodex's card shows its credits, its models and keeps Agents out by default", () => {
  renderNodex();
  expect(screen.getByText("Spends your credits. 312 left.")).toBeDefined();
  expect(
    screen
      .getByRole("switch", { name: "Let Agents choose Nodex models" })
      .getAttribute("aria-checked"),
  ).toBe("false");
  expect(screen.getByText("3 of 3 on")).toBeDefined();
  // The rate reads the same here as in Model prices, beside the model it applies to.
  expect(within(screen.getByText("GPT-6 Luna").closest("label")!).getByText("×0.5")).toBeDefined();
  expect(within(screen.getByText("GPT-6.1 Sol").closest("label")!).queryByText(/×/u)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Prices and top up" }));
  expect(onOpenAccount).toHaveBeenCalledOnce();
});

test("offers no Nodex card to someone who isn't signed in", () => {
  signedIn = false;
  renderNodex();
  expect(screen.queryByText(/Spends your credits/u)).toBeNull();
});

test("turning a model off keeps its own switch independent of the account", async () => {
  renderNodex();
  await toggle("GPT-6.1 Sol");
  expect(lastPolicy()?.exceptions).toEqual(['["nodex","codex","gpt-6.1-sol"]']);
});

test("lets the person allow Agents to choose Nodex models", async () => {
  renderNodex();
  await toggle("Let Agents choose Nodex models");
  expect(lastPolicy()?.agentsMayChooseCredit).toBe(true);
});

test("restores the individual model switches when Nodex is turned back on", async () => {
  const view = renderNodex();
  const applySavedPolicy = async () => {
    const saved = lastPolicy();
    if (!saved) throw new Error("Expected a saved model policy");
    policy = saved;
    await act(async () => {
      view.rerender(modelsTree(<NodexModelsSection disclosure={open} />));
    });
  };
  await toggle("GPT-6.1 Sol");
  await applySavedPolicy();
  expect(screen.getByText("2 of 3 on")).toBeDefined();
  await toggle("Turn off all Nodex models");
  await applySavedPolicy();
  expect(screen.getByText("Off. Nothing on this computer can spend your credits.")).toBeDefined();
  expect(screen.queryByRole("switch", { name: "GPT-6.1 Sol" })).toBeNull();
  await toggle("Turn on Nodex");
  await applySavedPolicy();
  expect(screen.getByRole("switch", { name: "GPT-6.1 Sol", checked: false })).toBeDefined();
  expect(screen.getByRole("switch", { name: "GPT-6 Luna", checked: true })).toBeDefined();
});

test("asks before turning off what a running chat is spending on", async () => {
  runningOnCredit = [
    {
      rootThreadId: "root",
      threadId: "root",
      instanceId: "nodex_codex_a",
      model: "gpt-6.1-sol",
      sessionId: "session",
    },
  ];
  renderNodex();
  await toggle("Turn off all Nodex models");
  expect(updateSettings).not.toHaveBeenCalled();
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText("Stop 1 chat and turn off Nodex?")).toBeDefined();
  expect(within(dialog).getByText(/running on GPT-6\.1 Sol/u)).toBeDefined();
  await act(async () => {
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep on" }));
    await Promise.resolve();
  });
  expect(updateSettings).not.toHaveBeenCalled();
  await toggle("Turn off all Nodex models");
  const confirmation = await screen.findByRole("dialog");
  await act(async () => {
    fireEvent.click(within(confirmation).getByRole("button", { name: "Stop and turn off" }));
    await Promise.resolve();
  });
  expect(lastPolicy()?.nodexOff).toBe(true);
});

test("turning off a model an active Automation names asks first and can move it", async () => {
  const automation = {
    id: "daily-check",
    name: "Daily growth check",
    status: "ACTIVE",
    model: "gpt-6.1-sol",
    backendBinding: { driver: "codex", instanceId: "nodex_codex_a" },
    trigger: { kind: "clock", rrule: "FREQ=DAILY", timezone: "UTC", nextRunAt: null },
    automationRevision: 3,
  } as unknown as Automation;
  automations = [automation, { ...automation, id: "paused", status: "PAUSED" }];
  renderNodex();
  expect(screen.getByText("Used by 2 automations")).toBeDefined();

  await toggle("GPT-6.1 Sol");
  expect(updateSettings).not.toHaveBeenCalled();
  const dialog = await screen.findByRole("dialog");
  // Only the active Automation would stop starting.
  expect(within(dialog).getByText("Turn off GPT-6.1 Sol?")).toBeDefined();
  expect(within(dialog).getByText("Daily growth check")).toBeDefined();
  await act(async () => {
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Switch to GPT-6 Luna and turn off" }),
    );
    await Promise.resolve();
  });
  await vi.waitFor(() => expect(updateSettings).toHaveBeenCalled());
  expect(vi.mocked(updateAutomation).mock.calls.map(([input]) => [input.id, input.model])).toEqual([
    ["daily-check", "gpt-6-luna"],
  ]);
  expect(lastPolicy()).not.toEqual(DEFAULT_MODEL_POLICY);
});

test("doesn't interrupt anything when a model nothing is running on turns off", async () => {
  runningOnCredit = [
    {
      rootThreadId: "root",
      threadId: "root",
      instanceId: "nodex_codex_a",
      model: "gpt-6-luna",
      sessionId: null,
    },
  ];
  renderNodex();
  await toggle("GPT-6.1 Sol");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(updateSettings).toHaveBeenCalledOnce();
});

test("an Agent's models open from one row that counts what is on", async () => {
  renderModels(<InstanceModels instanceId="codex" />);
  expect(screen.queryByRole("switch", { name: "GPT-5.6 Sol" })).toBeNull();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /Models/u }));
    await Promise.resolve();
  });
  await toggle("GPT-5.6 Sol");
  expect(lastPolicy()?.exceptions).toEqual(['["codex","gpt-5.6-sol"]']);
});

test("asking an Agent for its models again says when the answer never came", async () => {
  const reads: unknown[] = [];
  let answer: Record<string, unknown> = { status: "ready" };
  vi.spyOn(agentRuntimeRuntime, "catalog").mockImplementation(async (input) => {
    reads.push(input);
    return [{ instanceId: "codex", ...answer }] as never;
  });
  const failed = vi.spyOn(toast, "danger").mockReturnValue(undefined as never);
  renderModels(<InstanceModels instanceId="codex" />);
  const refresh = async () => {
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Refresh models" }));
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Refresh models" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
  };
  await refresh();
  expect(reads).toEqual([{ instanceIds: ["codex"], refresh: true, waitForChecks: true }]);
  expect(failed).not.toHaveBeenCalled();
  // The Agent answered, but kept its earlier list.
  answer = { status: "warning", modelsProvisional: true };
  await refresh();
  expect(failed).toHaveBeenCalledOnce();
});

test("models paid for through Nodex are not refreshed per Agent", () => {
  renderModels(<InstanceModels instanceId="nodex_codex_a" />);
  expect(screen.queryByRole("button", { name: "Refresh models" })).toBeNull();
});

test("an Agent without advertised models has no models row", () => {
  renderModels(<InstanceModels instanceId="claude_work" />);
  expect(screen.queryByRole("button", { name: /Models/u })).toBeNull();
});

test("a filter finds models across Nodex and every Agent", () => {
  renderModels(<ModelFilterResults query="gemini" />);
  expect(screen.getByRole("switch", { name: "Gemini 3.5 Flash" })).toBeDefined();
  expect(screen.queryByText(/Spends your credits/u)).toBeNull();
  expect(screen.queryByRole("switch", { name: "GPT-5.6 Sol" })).toBeNull();
});

test("Free only returns OpenCode to its free models", async () => {
  policy = {
    ...DEFAULT_MODEL_POLICY,
    exceptions: ['"unused"', JSON.stringify(["opencode_a", "google/gemini-3.5-flash"])],
  };
  renderModels(<InstanceModels instanceId="opencode_a" />);
  // Closed, the row names what is on rather than only counting it.
  expect(screen.getByText("1 of 2 on · Gemini 3.5 Flash")).toBeDefined();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /Models/u }));
    await Promise.resolve();
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Free only" }));
    await Promise.resolve();
  });
  expect(lastPolicy()?.exceptions).toEqual([
    '"unused"',
    JSON.stringify(["opencode_a", "opencode/beam-free"]),
  ]);
});
