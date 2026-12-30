import { act, render, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import "../../globals.css";
import { AgentIntelligenceDropdown } from "@/components/shared/agent-runtime/agent-intelligence-dropdown";
import { NodexTooltipProvider } from "@/components/ui/tooltip";
import { CodexServiceTierSettingsProvider } from "@/lib/use-codex-service-tier-settings";
import { projectNativeModelOption } from "../../../shared/native-model-option";
import { startMiniDrag } from "./mini-drag";
import { miniHost } from "./mini-host";
import { miniDrawnSurface } from "./mini-surface";

afterEach(() => vi.restoreAllMocks());

const model = projectNativeModelOption({
  value: "claude-opus-5",
  name: "Claude Opus 5",
  description: null,
  reasoningEfforts: ["low", "medium", "high", "max"],
});

test("dragging the effort slider in a popup changes effort instead of moving Mini", async () => {
  const drag = vi.spyOn(miniHost, "drag").mockImplementation(() => undefined);
  const onEffort = vi.fn();
  function Probe() {
    const [open, setOpen] = useState(false);
    return (
      <div data-mini-frame className="fixed inset-0" onPointerDown={startMiniDrag}>
        <div data-mini-drawn style={{ position: "fixed", bottom: 40, right: 40 }}>
          <AgentIntelligenceDropdown
            models={[model]}
            selection={{
              kind: "codex",
              model: model.id,
              reasoningEffort: "low",
              serviceTier: null,
            }}
            onSelectionChange={(selection) => onEffort(selection.reasoningEffort)}
            open={open}
            onOpenChange={setOpen}
          />
        </div>
      </div>
    );
  }
  const view = render(
    <NodexTooltipProvider>
      <CodexServiceTierSettingsProvider>
        <Probe />
      </CodexServiceTierSettingsProvider>
    </NodexTooltipProvider>,
  );
  await act(async () => userEvent.click(view.getByRole("button", { name: "Select model" })));
  const slider = await view.findByRole("slider", { name: "Effort" });
  const thumb = slider.closest<HTMLElement>('[data-slot="slider-thumb"]');
  const track = slider.closest<HTMLElement>('[data-slot="slider"]');
  if (!thumb || !track) throw new Error("Expected the effort slider");

  // Mini's window lets the pointer through wherever Mini draws nothing.
  expect(miniDrawnSurface(track)).not.toBeNull();
  expect(miniDrawnSurface(view.container.querySelector("[data-mini-frame]"))).toBeNull();

  const { width, height } = track.getBoundingClientRect();
  await act(async () =>
    userEvent.dragAndDrop(thumb, track, {
      targetPosition: { x: width - 2, y: height / 2 },
      steps: 8,
    }),
  );
  await waitFor(() => expect(onEffort).toHaveBeenLastCalledWith("max"));
  expect(drag).not.toHaveBeenCalled();
});
