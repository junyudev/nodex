import { act, render, waitFor } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { useMotionValue } from "motion/react";
import { describe, expect, test } from "vite-plus/test";
import { CODEX_SUMMARY_SHIFT_X, useCodexAnimatedContentShift } from "@/lib/codex-panel-motion";
import { LocalConversationNewThreadHomeScreen } from "./local-conversation-new-thread-home-screen";
import {
  EnsureLocalConversationThreadScrollController,
  LocalConversationThreadScrollLayout,
} from "./local-conversation-thread-scroll-controller";
import "../../../globals.css";
import { NodexTooltipProvider as TooltipProvider } from "@/components/ui/tooltip";
import type { ThreadTranscriptBlockModel } from "../thread-stage-types";
import {
  LocalConversationAboveComposerPortal,
  LocalConversationAboveComposerPortalHost,
} from "./local-conversation-above-composer-portal";
import { buildAboveComposerTurnDiffBlock } from "./local-conversation-above-composer-portal.test-fixtures";
import { buildTurnSteps } from "../projection/turn-steps";
import { TurnStepsPillContent } from "./shared/turn-steps";

describe("local conversation content motion", () => {
  interface Presentation {
    width: number;
    pinned?: boolean;
    reducedMotion?: boolean;
    threadId?: string;
    visible?: boolean;
    surface?: "home" | "loading" | "thread";
  }

  function Conversation({
    width,
    pinned = true,
    reducedMotion = false,
    threadId = "thread-one",
    visible = true,
    surface = "thread",
  }: Presentation) {
    const mainContentWidth = useMotionValue(width);
    useLayoutEffect(() => mainContentWidth.set(width), [mainContentWidth, width]);
    const contentX = useCodexAnimatedContentShift({
      mainContentWidth,
      pinnedOpen: pinned,
      reducedMotion,
      resetKey: threadId,
      fullWidth: !visible,
    });
    return (
      <div style={{ width, height: 800 }}>
        {surface === "home" ? (
          <LocalConversationNewThreadHomeScreen
            contentShiftX={contentX}
            hero={<h1>Start a chat</h1>}
            footer={<textarea aria-label="Message" />}
          />
        ) : (
          <EnsureLocalConversationThreadScrollController>
            <LocalConversationThreadScrollLayout
              contentX={contentX}
              footer={<textarea aria-label="Message" />}
            >
              {surface === "loading" ? (
                <div role="status">Loading chat</div>
              ) : (
                <p>A response remains aligned with the composer while the summary moves.</p>
              )}
            </LocalConversationThreadScrollLayout>
          </EnsureLocalConversationThreadScrollController>
        )}
      </div>
    );
  }

  function readTranslation(element: Element): number {
    return new DOMMatrixReadOnly(getComputedStyle(element).transform).m41;
  }

  function readPositions(container: HTMLElement): { body: number; footer: number } {
    const home = container.querySelector("[data-new-thread-home-main='true']");
    if (home) {
      const x = readTranslation(home.parentElement!.parentElement!);
      return { body: x, footer: x };
    }
    const viewport = container.querySelector("[data-local-conversation-thread-body='true']")!;
    const footer = container.querySelector("[data-thread-scroll-footer='true']")!;
    return {
      body: readTranslation(viewport.firstElementChild!),
      footer: readTranslation(footer),
    };
  }

  async function frame(): Promise<void> {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  }

  async function samplePositions(container: HTMLElement, count = 8) {
    const positions: ReturnType<typeof readPositions>[] = [];
    await act(async () => {
      for (let index = 0; index < count; index += 1) {
        await frame();
        positions.push(readPositions(container));
      }
    });
    for (const position of positions) {
      expect(position.body).toBeCloseTo(position.footer, 4);
    }
    return positions;
  }

  async function update(view: ReturnType<typeof render>, presentation: Presentation) {
    await act(async () => {
      view.rerender(<Conversation {...presentation} />);
    });
  }

  async function expectSettled(container: HTMLElement, x: number) {
    await waitFor(() => {
      const position = readPositions(container);
      expect(position.body).toBeCloseTo(x, 2);
      expect(position.footer).toBeCloseTo(x, 2);
    });
  }

  describe("conversation summary placement motion", () => {
    test("crosses both responsive boundaries and pin changes without snapping the transcript or footer", async () => {
      const view = render(<Conversation width={1536} />);
      await expectSettled(view.container, 0);

      await update(view, { width: 1535 });
      const entering = await samplePositions(view.container);
      expect(entering.some(({ body }) => body < -1 && body > CODEX_SUMMARY_SHIFT_X + 1)).toBe(true);
      await expectSettled(view.container, CODEX_SUMMARY_SHIFT_X);

      await update(view, { width: 1095 });
      const leaving = await samplePositions(view.container, 4);
      expect(leaving.some(({ body }) => body > CODEX_SUMMARY_SHIFT_X + 1 && body < -1)).toBe(true);

      // Reverse a live resize before it settles; the next frame continues from the painted position.
      const beforeReverse = readPositions(view.container).body;
      await update(view, { width: 1096 });
      expect(Math.abs(readPositions(view.container).body - beforeReverse)).toBeLessThan(30);
      await samplePositions(view.container);
      await expectSettled(view.container, CODEX_SUMMARY_SHIFT_X);

      await update(view, { width: 1096, pinned: false });
      const unpinning = await samplePositions(view.container);
      expect(unpinning.some(({ body }) => body > CODEX_SUMMARY_SHIFT_X + 1 && body < -1)).toBe(
        true,
      );
      await expectSettled(view.container, 0);
    });

    test("keeps the current animation through Home, loading, and transcript presentation changes", async () => {
      const view = render(<Conversation width={1536} surface="home" />);
      await update(view, { width: 1535, surface: "home" });
      const home = await samplePositions(view.container, 3);
      expect(home.some(({ body }) => body < -1 && body > CODEX_SUMMARY_SHIFT_X + 1)).toBe(true);

      const beforeLoading = readPositions(view.container).body;
      await update(view, { width: 1535, surface: "loading" });
      expect(Math.abs(readPositions(view.container).body - beforeLoading)).toBeLessThan(30);
      await samplePositions(view.container, 3);

      const beforeTranscript = readPositions(view.container).body;
      await update(view, { width: 1535, surface: "thread" });
      expect(Math.abs(readPositions(view.container).body - beforeTranscript)).toBeLessThan(30);
      await samplePositions(view.container);
      await expectSettled(view.container, CODEX_SUMMARY_SHIFT_X);
    });

    test("snaps reduced motion, a different chat, and a hidden or restored primary viewport", async () => {
      const view = render(<Conversation width={1536} />);
      await update(view, { width: 1535 });
      await samplePositions(view.container, 3);
      await update(view, { width: 1535, reducedMotion: true });
      expect((await samplePositions(view.container, 2)).at(-1)?.body).toBe(CODEX_SUMMARY_SHIFT_X);

      await update(view, { width: 1536, threadId: "thread-two" });
      expect((await samplePositions(view.container, 2)).at(-1)?.body).toBe(0);

      await update(view, { width: 1535, threadId: "thread-two" });
      await samplePositions(view.container, 3);
      await update(view, { width: 0, threadId: "thread-two", visible: false });
      expect((await samplePositions(view.container, 2)).at(-1)?.body).toBe(0);

      // The scene can restore before its measured width arrives in the next frame.
      await update(view, { width: 0, threadId: "thread-two", visible: true });
      expect((await samplePositions(view.container, 2)).at(-1)?.body).toBe(0);
      await update(view, { width: 1535, threadId: "thread-two", visible: true });
      expect((await samplePositions(view.container, 2)).at(-1)?.body).toBe(CODEX_SUMMARY_SHIFT_X);
    });
  });
});

describe("New Chat home in a short pane", () => {
  test("keeps the whole Composer in view and clear of the hero as room runs out", () => {
    const home = (height: number, composerHeight: number) => (
      <div data-testid="pane" style={{ width: 900, height }}>
        <LocalConversationNewThreadHomeScreen
          hero={<div />}
          footer={<div style={{ height: composerHeight }} />}
        />
      </div>
    );
    const view = render(home(900, 120));
    const measure = () => {
      const rect = (selector: string) =>
        view.container.querySelector(selector)!.getBoundingClientRect();
      const main = view.container.querySelector("[data-new-thread-home-main]")!;
      // What the person can see, which a layout taller than its pane does not change.
      const pane = rect("[data-testid='pane']");
      const hero = rect("[data-new-thread-home-hero]");
      const composer = rect("[data-new-thread-home-composer]");
      return {
        heroTop: hero.top - pane.top,
        heroHeight: hero.height,
        heroOverlap: Math.max(0, hero.bottom - composer.top),
        composerGap: pane.bottom - composer.bottom,
        scrolls: main.scrollHeight > main.clientHeight,
      };
    };

    const roomy = measure();

    // A growing draft leaves the hero where it is while there is room below it.
    view.rerender(home(900, 240));
    expect(measure().heroTop).toBeCloseTo(roomy.heroTop, 0);

    for (const [height, composerHeight] of [
      [900, 240],
      [554, 120],
      [554, 320],
      [300, 120],
      [160, 120],
    ] as const) {
      view.rerender(home(height, composerHeight));
      const { composerGap, heroOverlap, scrolls } = measure();
      expect(composerGap).toBeCloseTo(16, 0);
      expect(heroOverlap).toBeLessThan(1);
      expect(scrolls).toBe(false);
    }

    // The space above the hero is spent before the hero gives up any of its own height.
    view.rerender(home(554, 120));
    const short = measure();
    view.rerender(home(554, 320));
    const squeezed = measure();
    expect(squeezed.heroTop).toBeLessThan(short.heroTop - 32);
    expect(squeezed.heroHeight).toBeGreaterThan(172);

    // Only a Composer taller than the pane scrolls it.
    view.rerender(home(160, 240));
    expect(measure().scrolls).toBe(true);
  });
});

describe("local conversation above composer portal", () => {
  const steps = buildTurnSteps({
    list: {
      goal: null,
      steps: [
        { step: "Inspect the portal", status: "completed" },
        { step: "Patch the fixed shell around the Composer", status: "inProgress" },
        { step: "Verify tests", status: "pending" },
      ],
    },
    turnStatus: "inProgress",
    isLatestTurn: true,
    awaitsPerson: false,
    awaitsOutside: false,
    agentsAtWork: 0,
    backgroundAtWork: false,
    brief: false,
  });

  function renderPortalSurface(blocks: ThreadTranscriptBlockModel[], width: number) {
    return (
      <TooltipProvider>
        <div className="relative" style={{ width }}>
          <LocalConversationAboveComposerPortalHost conversationId="thread-portal" />
          <LocalConversationAboveComposerPortal
            blocks={blocks}
            steps={<TurnStepsPillContent model={steps} onReturn={() => undefined} />}
            conversationId="thread-portal"
            isLatestTurn={true}
            isStreamingTurn={true}
            onOpenTurnDiffReview={() => undefined}
            threadCwd="/tmp/project"
          />
        </div>
      </TooltipProvider>
    );
  }

  function getPillElements(container: HTMLElement) {
    const pill = container.querySelector<HTMLElement>("[data-above-composer-fixed-pill]");
    const content = container.querySelector<HTMLElement>("[data-above-composer-fixed-pill-inner]");
    const reviewButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Review changed files"]',
    );
    const step = container.querySelector<HTMLElement>('[data-turn-steps="pill"]');

    if (!pill || !content || !reviewButton || !step) {
      throw new Error("Expected the complete above-composer pill layout.");
    }

    return { content, pill, reviewButton, step };
  }

  describe("LocalConversationAboveComposerPortal layout", () => {
    test("grows from the current step alone to the step plus an expanding diff without overlap", async () => {
      const view = render(renderPortalSurface([], 720));

      let stepOnlyWidth = 0;
      await waitFor(() => {
        const pill = view.container.querySelector<HTMLElement>("[data-above-composer-fixed-pill]");
        if (!pill) throw new Error("Expected the step pill.");
        stepOnlyWidth = pill.getBoundingClientRect().width;
        expect(stepOnlyWidth).toBeGreaterThan(0);
      });

      view.rerender(renderPortalSurface([buildAboveComposerTurnDiffBlock()], 720));

      let combinedWidth = 0;
      await waitFor(() => {
        const { content, pill, reviewButton, step } = getPillElements(view.container);
        const pillRect = pill.getBoundingClientRect();
        combinedWidth = pillRect.width;

        expect(combinedWidth).toBeGreaterThan(stepOnlyWidth + 40);
        expect(step.getBoundingClientRect().right).toBeLessThanOrEqual(
          reviewButton.getBoundingClientRect().left,
        );
        expect(reviewButton.getBoundingClientRect().right).toBeLessThanOrEqual(
          pillRect.right + 0.5,
        );
        expect(content.scrollWidth).toBeLessThanOrEqual(pill.clientWidth + 1);
      });

      view.rerender(
        renderPortalSurface(
          [buildAboveComposerTurnDiffBlock({ additions: 123, deletions: 87 })],
          720,
        ),
      );

      await waitFor(() => {
        const { content, pill, reviewButton, step } = getPillElements(view.container);
        const pillRect = pill.getBoundingClientRect();

        expect(pillRect.width).toBeGreaterThan(combinedWidth + 10);
        expect(step.getBoundingClientRect().right).toBeLessThanOrEqual(
          reviewButton.getBoundingClientRect().left,
        );
        expect(reviewButton.getBoundingClientRect().right).toBeLessThanOrEqual(
          pillRect.right + 0.5,
        );
        expect(content.scrollWidth).toBeLessThanOrEqual(pill.clientWidth + 1);
      });
    });

    test("clamps combined content to the available narrow width without overlapping the step", async () => {
      const view = render(
        renderPortalSurface(
          [buildAboveComposerTurnDiffBlock({ additions: 123, deletions: 87 })],
          280,
        ),
      );

      await waitFor(() => {
        const { content, pill, reviewButton, step } = getPillElements(view.container);
        const boundary = pill.parentElement;
        if (!boundary) throw new Error("Expected the measured pill boundary.");

        const boundaryRect = boundary.getBoundingClientRect();
        const pillRect = pill.getBoundingClientRect();
        expect(pillRect.width).toBeGreaterThan(0);
        expect(pillRect.width).toBeLessThanOrEqual(boundaryRect.width + 0.5);
        // The step's text gives way first; how far the work got stays readable.
        const position = step.querySelector<HTMLElement>("[data-turn-steps-position]")!;
        expect(position.textContent).toBe("2 / 3");
        expect(position.getBoundingClientRect().right).toBeLessThanOrEqual(
          step.getBoundingClientRect().right + 0.5,
        );
        expect(step.getBoundingClientRect().right).toBeLessThanOrEqual(
          reviewButton.getBoundingClientRect().left,
        );
        expect(reviewButton.getBoundingClientRect().right).toBeLessThanOrEqual(
          pillRect.right + 0.5,
        );
        expect(content.scrollWidth).toBeLessThanOrEqual(pill.clientWidth + 1);
      });
    });
  });
});
