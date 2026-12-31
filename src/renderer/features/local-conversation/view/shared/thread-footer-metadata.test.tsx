import { fireEvent, within } from "@testing-library/react";
import { act, useLayoutEffect, useState } from "react";
import { describe, expect, test, vi } from "vite-plus/test";
import { NodexTooltipProvider } from "@/components/ui/tooltip";
import { NodexModalHost } from "@/lib/modal-registry";
import { renderWithMaitai } from "@/test/thread-maitai";
import { AssistantMessageActionsRow } from "./assistant-message-actions";
import { AutoReviewStatsIndicator, UsedSkillsIndicator } from "./thread-footer-metadata";

const { openFile, openSkill, catalogSkill } = vi.hoisted(() => ({
  openFile: vi.fn(async () => true),
  openSkill: vi.fn(async () => true),
  catalogSkill: {
    path: "/work/.agents/skills/demo-review/SKILL.md",
    displayName: "Demo Review",
    scope: "repo",
  },
}));
vi.mock("@/features/skills/open-skill", () => ({ useOpenSkill: () => openSkill }));
vi.mock("@/lib/file-reference-router", () => ({
  useFileReferenceRouter: () => ({ open: openFile }),
}));
vi.mock("@tanstack/react-query", () => ({
  queryOptions: (options: unknown) => options,
  useQuery: ({ queryKey }: { queryKey: readonly unknown[] }) => ({
    data: queryKey.includes("codexComposerSkills") ? [catalogSkill] : [],
    isLoading: false,
  }),
}));
vi.mock("../../use-codex-mcp-apps", () => ({ useCodexMcpApps: () => ({ data: [] }) }));

const review = {
  id: "review",
  command: "rm protected-file",
  decision: "rejected",
  durationMs: 1200,
  rationale: "The user did not authorize this action",
} as const;

describe("footer automatic review", () => {
  test("opens decisions and rationale in a modal that survives trigger removal without activating its row", async () => {
    const parentPointerDown = vi.fn();
    let removeTrigger = () => {};
    function Harness() {
      const [visible, setVisible] = useState(true);
      useLayoutEffect(() => {
        removeTrigger = () => setVisible(false);
      }, []);
      return (
        <NodexTooltipProvider>
          {visible ? (
            <div onPointerDown={parentPointerDown}>
              <AutoReviewStatsIndicator reviews={[review]} />
            </div>
          ) : null}
          <NodexModalHost />
        </NodexTooltipProvider>
      );
    }
    const view = renderWithMaitai(<Harness />);
    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: "Auto-review stats (1 rejected)" }));
      await Promise.resolve();
    });
    const dialog = await view.findByRole("dialog", { name: "Auto-review stats" });
    expect(view.getByText("rm protected-file")).toBeTruthy();
    expect(view.getByText("The user did not authorize this action")).toBeTruthy();
    const summary = view.getByText("rm protected-file").closest("summary");
    const details = summary?.closest("details");
    expect(details?.open).toBe(false);
    await act(async () => {
      summary?.click();
      await Promise.resolve();
    });
    expect(details?.open).toBe(true);
    expect(view.getByRole("list", { name: "Command history" }).tabIndex).toBe(0);
    parentPointerDown.mockClear();
    await act(async () => {
      fireEvent.pointerDown(dialog);
      removeTrigger();
      await Promise.resolve();
    });
    expect(parentPointerDown).not.toHaveBeenCalled();
    expect(view.getByRole("dialog", { name: "Auto-review stats" })).toBeTruthy();
  });
});

describe("what a reply used", () => {
  test.each([
    "Copy",
    "Fork chat from here",
    "Auto-review stats (1 rejected)",
    "1 memory citation",
    "Skills",
  ])("shows %s immediately on first hover", async (name) => {
    const view = renderWithMaitai(
      <NodexTooltipProvider>
        <AssistantMessageActionsRow
          threadId="thread"
          turnId="turn"
          isLatestTurn
          onForkFromTurn={() => {}}
          actions={{
            canFork: true,
            copyText: "Review complete",
            sentAtMs: null,
            metadata: {
              cwd: "/work",
              hostId: "local",
              reviews: [review],
              memories: [
                {
                  path: "MEMORY.md",
                  lineStart: 2,
                  lineEnd: 4,
                  note: "Prefer small, focused changes.",
                },
              ],
              skills: [{ path: catalogSkill.path, name: "demo-review", source: "Custom" }],
            },
          }}
        />
      </NodexTooltipProvider>,
    );
    const trigger = view.getByRole("button", { name });
    await act(async () => {
      fireEvent.mouseEnter(trigger);
      await Promise.resolve();
    });
    const tooltip = view.getByRole("tooltip");
    expect(trigger.getAttribute("aria-describedby")).toBe(tooltip.id);
    if (name === "1 memory citation")
      expect(within(tooltip).getByText("Prefer small, focused changes.")).toBeTruthy();
    if (name === "Skills") {
      expect(within(tooltip).getByRole("link", { name: "Demo Review" })).toBeTruthy();
      expect(within(tooltip).getByText("Project")).toBeTruthy();
    }
  });
});

describe("used skills", () => {
  test("opens a tooltip from its closed state and preserves cwd and modifier clicks", async () => {
    openFile.mockClear();
    const view = renderWithMaitai(
      <NodexTooltipProvider>
        <UsedSkillsIndicator
          skills={[{ path: "/work/.agents/skills/demo/SKILL.md", name: "Demo", source: "Project" }]}
          cwd="/work"
          hostId="local"
        />
      </NodexTooltipProvider>,
    );
    await act(async () => {
      view.getByRole("button", { name: "Skills" }).focus();
      await Promise.resolve();
    });
    const link = await view.findByRole("link", { name: "Demo" });
    await act(async () => {
      fireEvent.click(link);
    });
    expect(openSkill).toHaveBeenCalledExactlyOnceWith({
      hostId: "local",
      name: "Demo",
      path: "/work/.agents/skills/demo/SKILL.md",
    });
    expect(openFile).not.toHaveBeenCalled();
    await act(async () => {
      view.getByRole("button", { name: "Skills" }).blur();
      view.getByRole("button", { name: "Skills" }).focus();
    });
    const externalLink = await view.findByRole("link", { name: "Demo" });
    await act(async () => {
      fireEvent.click(externalLink, { metaKey: true });
      await Promise.resolve();
    });
    expect(openFile).toHaveBeenCalledWith(
      { path: "/work/.agents/skills/demo/SKILL.md" },
      { cwd: "/work", external: true },
    );
  });
  test("cannot open a remote skill against the local filesystem", async () => {
    openFile.mockClear();
    const view = renderWithMaitai(
      <NodexTooltipProvider>
        <UsedSkillsIndicator
          skills={[
            { path: "/work/.agents/skills/demo/SKILL.md", name: "Remote demo", source: "Project" },
          ]}
          cwd="/work"
          hostId="remote-host"
        />
      </NodexTooltipProvider>,
    );
    await act(async () => {
      view.getByRole("button", { name: "Skills" }).focus();
      await Promise.resolve();
    });
    const unavailable = await view.findByRole("link", { name: "Remote demo" });
    expect(unavailable.getAttribute("aria-disabled")).toBe("true");
    await act(async () => {
      fireEvent.click(unavailable);
      await Promise.resolve();
    });
    expect(openFile).not.toHaveBeenCalled();
  });
});
