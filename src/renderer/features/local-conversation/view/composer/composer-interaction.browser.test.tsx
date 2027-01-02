import {
  createRightPanelOverlayHost,
  RightPanelOverlayHostContext,
} from "@/features/floating-composer/right-panel-overlay-host";
import { act, render, waitFor, fireEvent } from "@testing-library/react";
import { createRef } from "react";
import { expect, test, vi, describe, afterEach, beforeEach } from "vite-plus/test";
import { SubagentAvatar } from "../shared/subagent-avatar";
import { ComposerPromptEditor, type ComposerPromptEditorHandle } from "./composer-prompt-editor";
import "../../../../globals.css";
import { IntelligenceSelectorTrigger } from "@/components/shared/agent-runtime/intelligence-selector-trigger";
import { page, userEvent } from "vite-plus/test/browser";
import {
  __getNodexToastSnapshotForTests,
  __resetNodexToastStoreForTests,
} from "@/components/ui/toast";
import { createWorkbenchFocusLanding } from "@/lib/workbench-focus-landing";
import { AppProviders } from "@/app-providers";
import { clearPersistedAtomStoreForTests } from "@/lib/persisted-atom-store";
import { buildComposerActions } from "@/test/composer-actions-fixture";
import { buildComposerShellFixture } from "@/test/composer-shell-fixture";
import { TestComposerScopePath, TestThreadRouteScopePath } from "@/test/maitai-scope-harness";
import { createCommandKeymapState } from "../../../../../shared/command-keybindings";
import type { PersistedAtomEvent, PersistedAtomMutation } from "../../../../../shared/ipc-api";
import type { ThreadFooterModel } from "../../thread-stage-types";
import {
  LocalConversationAboveComposerPortal,
  LocalConversationAboveComposerQueuePortalHost,
} from "../local-conversation-above-composer-portal";
import { buildAboveComposerTurnDiffBlock } from "../local-conversation-above-composer-portal.test-fixtures";
import { buildTurnSteps } from "../../projection/turn-steps";
import { TurnStepsPillContent } from "../shared/turn-steps";
import { LocalConversationComposerShell } from "./local-conversation-composer-shell";
import { ThreadComposer } from "./local-conversation-thread-composer";
import { ComposerMessageMods } from "./composer-message-mods";
import { LocalConversationFooter } from "../local-conversation-footer";
import {
  EnsureLocalConversationThreadScrollController,
  LocalConversationThreadScrollLayout,
} from "../local-conversation-thread-scroll-controller";
import { RightPanelComposerPresentationProvider } from "../right-panel-composer-presentation";
import {
  composerDraftIntents,
  requestComposerFocus,
  useComposerDraftIntent,
} from "@/lib/composer-draft-intents";
import {
  isComposerDictationShortcutRelease,
  isComposerDictationShortcutTargetBlocked,
} from "./use-composer-dictation";

describe("composer subagent mention", () => {
  test("restored subagent mentions follow the same identity and document theme as Thread avatars", async () => {
    const root = document.documentElement;
    const originalTheme = root.getAttribute("data-theme");
    const originalClass = root.className;
    root.dataset.theme = "light";
    // The canonical theme attribute, rather than a separate CSS class, selects artwork.
    root.classList.add("dark");
    const value = "Ask [@Scout](agent://child-thread)";
    const editorRef = createRef<ComposerPromptEditorHandle>();
    const onChange = vi.fn();
    const view = render(
      <>
        <SubagentAvatar seed="child-thread" data-testid="thread-avatar" />
        <ComposerPromptEditor
          ref={editorRef}
          value={value}
          placeholder="Ask"
          disabled={false}
          onChange={onChange}
          onKeyDown={() => false}
        />
      </>,
    );
    const visibleMentionImages = () =>
      [...view.container.querySelectorAll<HTMLImageElement>("[data-composer-mention] img")].filter(
        (image) => getComputedStyle(image).display !== "none",
      );
    const threadAvatar = view.getByTestId("thread-avatar") as HTMLImageElement;
    try {
      await waitFor(() => {
        expect(visibleMentionImages()).toHaveLength(1);
        expect(visibleMentionImages()[0]?.src).toBe(threadAvatar.src);
        expect(visibleMentionImages()[0]?.getBoundingClientRect().width).toBe(14);
        expect(visibleMentionImages()[0]?.getBoundingClientRect().height).toBe(14);
      });
      const lightSource = threadAvatar.src;
      await act(async () => {
        root.classList.remove("dark");
        root.dataset.theme = "dark";
        await Promise.resolve();
      });
      await waitFor(() => {
        expect(visibleMentionImages()).toHaveLength(1);
        expect(visibleMentionImages()[0]?.src).toBe(threadAvatar.src);
        expect(threadAvatar.src).not.toBe(lightSource);
      });
      expect(editorRef.current?.getPersistedText()).toBe(value);
      expect(onChange).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      if (originalTheme === null) root.removeAttribute("data-theme");
      else root.setAttribute("data-theme", originalTheme);
      root.className = originalClass;
    }
  });
});

describe("IntelligenceSelectorTrigger layout", () => {
  test("fits the Composer control row without adding scrollable height", async () => {
    const view = render(
      <div className="relative h-7 w-80 overflow-y-auto" data-testid="composer-control-row">
        <IntelligenceSelectorTrigger
          modelLabel="GPT-5.6-Sol"
          reasoningLabel="Extra High"
          indicators={[]}
          title="OpenAI · GPT-5.6-Sol · Extra High"
        />
      </div>,
    );

    const trigger = await view.findByRole("button", { name: "Select model" });
    const controlRow = view.getByTestId("composer-control-row");
    expect(trigger.scrollHeight).toBeLessThanOrEqual(trigger.clientHeight);
    expect(controlRow.scrollHeight).toBe(controlRow.clientHeight);
  });

  test("draws the Fast icon inside the room reserved before the label", async () => {
    const view = render(
      <IntelligenceSelectorTrigger
        modelLabel="GPT-5.6-Sol"
        reasoningLabel="Extra High"
        indicators={["fast"]}
        title="OpenAI · GPT-5.6-Sol · Extra High"
      />,
    );

    await waitFor(() => {
      const slot = view.container.querySelector<HTMLElement>("[data-fast-mode-slot=true]");
      const label = view.container.querySelector<HTMLElement>("[data-fast-mode-indicator=true]");
      const icon = label?.querySelector<SVGSVGElement>("svg");
      if (!slot || !label || !icon) throw new Error("Expected the Fast selector geometry.");

      const slotRect = slot.getBoundingClientRect();
      const iconRect = icon.getBoundingClientRect();
      expect(slotRect.width).toBeCloseTo(18, 1);
      expect(iconRect.left).toBeGreaterThanOrEqual(slotRect.left - 0.5);
      expect(iconRect.right).toBeLessThanOrEqual(label.getBoundingClientRect().left + 0.5);
    });
  });
});

describe("Mods in the draft", () => {
  const originalApi = window.api;
  afterEach(() => {
    window.api = originalApi;
  });

  test("previews a draft only when asked, and stops when the draft changes", async () => {
    type Preview = { readonly requestId: string; readonly text: string };
    const previews: Preview[] = [];
    const answers = new Map<string, unknown>([
      ["Fail", { ok: false, error: { message: "Translate took too long" } }],
      [
        "Hold",
        {
          ok: true,
          value: {
            status: "held",
            message: "Keep Out: This looks like a key",
            heldBy: [{ modId: "keep-out", name: "Keep Out" }],
          },
        },
      ],
    ]);
    window.api = {
      on: () => () => {},
      invoke: async (channel, input) => {
        if (channel !== "agent-plugins:message-preview") return null;
        const preview = input as Preview;
        previews.push(preview);
        return answers.get(preview.text) ?? new Promise(() => {});
      },
    };
    const tree = (draft: string) => (
      <AppProviders>
        <ComposerMessageMods
          draft={draft}
          choice={{
            projectId: "project",
            mods: [
              {
                id: "translate",
                name: "Translate",
                glyphUrl: null,
                logoUrl: null,
                hides: [],
                rewrites: true,
              },
            ],
            without: [],
            setOn: () => {},
          }}
        />
      </AppProviders>
    );
    const view = render(tree("Slow"));
    const click = (name: string) =>
      act(async () => {
        await userEvent.click(view.getByRole("button", { name }));
      });
    await click("Mods in your messages: Translate");
    await view.findByRole("switch", { name: "Use Translate in this chat" });
    expect(previews).toEqual([]);

    await click("Preview");
    await view.findByText("Previewing…");
    await act(async () => {
      view.rerender(tree("Fail"));
      await Promise.resolve();
    });
    await view.findByRole("button", { name: "Preview" });
    await waitFor(() => expect(previews.map(({ text }) => text)).toEqual(["Slow", ""]));
    expect(previews[1]!.requestId).toBe(previews[0]!.requestId);

    await click("Preview");
    expect((await view.findByRole("alert")).textContent).toBe("Translate took too long");
    await view.findByRole("button", { name: "Try again" });

    await act(async () => {
      view.rerender(tree("Hold"));
      await Promise.resolve();
    });
    await click("Preview");
    await view.findByText("This would not be sent");
  });
});

describe("local conversation thread composer", () => {
  const originalApi = window.api;
  const originalWindowType = document.documentElement.dataset.codexWindowType;

  beforeEach(() => {
    clearPersistedAtomStoreForTests();
    __resetNodexToastStoreForTests();
    document.documentElement.dataset.codexWindowType = "electron";
    const values: Record<string, unknown> = {};
    const listeners = new Set<(event: PersistedAtomEvent) => void>();
    let revision = 0;
    window.api = {
      on: (channel, listener) => {
        if (channel !== "persisted-atom:updated") return () => {};
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      invoke: async (channel, ...args) => {
        if (channel === "persisted-atom:sync-request") return { revision, values: { ...values } };
        if (channel === "persisted-atom:update") {
          const update = args[0] as PersistedAtomMutation;
          values[update.key] = update.value;
          const event = { ...update, revision: ++revision, originRendererId: "composer-browser" };
          for (const listener of listeners) listener(event);
          return event;
        }
        if (channel === "codex-command-keymap-state") return createCommandKeymapState({}, "macOS");
        if (channel === "codex:composer-appshot:target") return { available: false, target: null };
        return null;
      },
    };
  });

  afterEach(() => {
    window.api = originalApi;
    if (originalWindowType === undefined) delete document.documentElement.dataset.codexWindowType;
    else document.documentElement.dataset.codexWindowType = originalWindowType;
    clearPersistedAtomStoreForTests();
    __resetNodexToastStoreForTests();
  });

  function composerModel(running: boolean): ThreadFooterModel {
    const fixture = buildComposerShellFixture();
    if (!fixture.conversation) throw new Error("Expected an attached Composer fixture");
    return {
      ...fixture,
      conversation: {
        ...fixture.conversation,
        turns: [],
        requests: [],
        canonicalRequests: [],
        statusType: running ? "active" : "idle",
      },
      isThreadRunning: running,
      activeTurn: running
        ? {
            threadId: fixture.conversation.threadId,
            turnId: "active-turn",
            status: "inProgress",
            itemIds: [],
            items: [],
          }
        : null,
      isQueueingEnabled: true,
      dictation: { ...fixture.dictation, isEnabled: false },
      composerShell: {
        ...fixture.composerShell,
        activeRequest: null,
        backgroundRequest: null,
        showRequestCards: false,
        backgroundAgentRows: [],
      },
      composerIntent: { prompt: "Keep this draft", focusNonce: 1 },
    };
  }

  test.each(["send", "queue", "steer", "replace"] as const)(
    "%s preserves typed drafts through rerenders and rejection, then clears an accepted retry",
    async (route) => {
      const model = composerModel(route !== "send");
      if (route === "replace" && model.composerIntent) {
        model.composerIntent.queuedFollowUpEdit = { followUpId: "queued", ledgerRevision: 3 };
      }
      const submit = vi
        .fn()
        .mockRejectedValueOnce(new Error("Try again"))
        .mockResolvedValue(route === "replace" ? true : undefined);
      const actions = buildComposerActions({
        onSendPrompt: route === "send" ? submit : vi.fn(),
        onEnqueueQueuedFollowUp: route === "queue" ? submit : vi.fn(),
        onSteerPrompt: route === "steer" ? submit : vi.fn(),
        ...(route === "replace" ? { onReplaceQueuedFollowUp: submit } : {}),
      });
      const tree = (noticeTitle: string | null) => (
        <AppProviders>
          <TestComposerScopePath>
            <ThreadComposer
              model={{
                ...model,
                provider: {
                  kind: "codex",
                  label: "Codex",
                  selection: "gpt-5.4",
                  commands: [],
                  ...model.provider,
                  notice: noticeTitle
                    ? {
                        key: "connection-status",
                        title: noticeTitle,
                        tone: "warning",
                      }
                    : null,
                },
              }}
              actions={actions}
            />
          </TestComposerScopePath>
        </AppProviders>
      );
      const view = render(tree(null));
      const editor = await view.findByLabelText("Ask for follow-up changes");
      await waitFor(() => expect(editor.textContent).toBe("Keep this draft"));
      await act(async () => {
        await userEvent.click(editor);
        await userEvent.keyboard("{End} while typing");
      });
      const draft = "Keep this draft while typing";
      await waitFor(() => expect(editor.textContent).toBe(draft));
      await act(async () => {
        view.rerender(tree("Connection status changed"));
        await Promise.resolve();
      });
      expect(view.getByLabelText("Ask for follow-up changes")).toBe(editor);
      expect(document.activeElement).toBe(editor);
      expect(editor.textContent).toBe(draft);

      const pressSubmit = async () => {
        await act(async () => {
          fireEvent.keyDown(editor, { key: "Enter", metaKey: route === "steer" });
          await Promise.resolve();
        });
      };
      await pressSubmit();
      await waitFor(() =>
        expect(__getNodexToastSnapshotForTests()).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              level: "danger",
              title: "Message not sent",
              description: "Try again",
            }),
          ]),
        ),
      );
      expect(editor.textContent).toBe(draft);
      await act(async () => {
        await userEvent.click(editor);
      });
      await pressSubmit();
      await waitFor(() => expect(submit).toHaveBeenCalledTimes(2));
      if (route === "send") expect(submit.mock.calls[1]?.[0]).toBe(draft);
      else if (route === "queue")
        expect(submit.mock.calls[1]?.slice(0, 2)).toEqual([model.threadId, draft]);
      else if (route === "replace")
        expect(submit.mock.calls[1]?.slice(0, 4)).toEqual([model.threadId, "queued", 3, draft]);
      else
        expect(submit.mock.calls[1]?.[0]).toMatchObject({
          prompt: draft,
          expectedTurnId: "active-turn",
        });
      await waitFor(() =>
        expect(view.getByLabelText("Ask for follow-up changes").textContent).toBe(""),
      );
      expect(document.activeElement).toBe(view.getByLabelText("Ask for follow-up changes"));
      await act(async () => {
        await userEvent.keyboard("Next");
      });
      expect(view.getByLabelText("Ask for follow-up changes").textContent).toBe("Next");
    },
  );

  test("navigation waits for the addressed editor and leaves a pending draft in another chat intact", async () => {
    const chat = { kind: "session", sessionId: "destination" } as const;
    const other = { kind: "session", sessionId: "previous" } as const;
    const pending = { prompt: "From the Page", focusNonce: 24 };
    const landing = createWorkbenchFocusLanding(() => ({ ...chat, projectContextId: "project" }));
    const actions = buildComposerActions();
    const model = composerModel(false);
    const tree = (owner: typeof chat | typeof other, modal: boolean) => (
      <AppProviders>
        <TestComposerScopePath>
          <div data-workbench-scene-owner="session:destination">
            <div data-workbench-primary-hidden="false">
              <ThreadComposer
                model={{ ...model, composerChatKey: owner, composerIntent: null }}
                actions={actions}
              />
            </div>
          </div>
          <div role="dialog" aria-modal={modal} aria-label="Details" />
        </TestComposerScopePath>
      </AppProviders>
    );
    const view = render(tree(other, false));
    const editor = await view.findByLabelText("Ask for follow-up changes");
    try {
      composerDraftIntents.set(other, pending, { reveal: true });
      landing.request(chat);
      await act(async () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
      expect(document.activeElement).not.toBe(editor);
      view.rerender(tree(chat, true));
      await act(async () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
      expect(document.activeElement).not.toBe(editor);
      view.rerender(tree(chat, false));
      await waitFor(() => expect(document.activeElement).toBe(editor));
      expect(editor.contains(document.getSelection()?.anchorNode ?? null)).toBe(true);
      expect(composerDraftIntents.shouldReveal(other, pending)).toBe(true);
      expect(composerDraftIntents.read(chat)).toBeNull();
    } finally {
      landing.cancel();
      composerDraftIntents.acknowledge(other, pending);
    }
  });

  test("waits for a visible composer and gives a newer request priority at the same timestamp", async () => {
    const chat = { kind: "session", sessionId: "delayed-focus-browser" } as const;
    const model = composerModel(false);
    const actions = buildComposerActions();
    function Surface({ shown, modal }: { shown: boolean; modal: boolean }) {
      const intent = useComposerDraftIntent(chat);
      return (
        <>
          <RightPanelComposerPresentationProvider visible={shown}>
            <div inert={!shown}>
              <ThreadComposer
                model={{ ...model, composerChatKey: chat, composerIntent: intent }}
                actions={actions}
              />
            </div>
          </RightPanelComposerPresentationProvider>
          <div role="dialog" aria-modal={modal} aria-label="Details">
            <button type="button">Read details</button>
          </div>
        </>
      );
    }
    const tree = (shown: boolean, modal = false) => (
      <AppProviders>
        <TestComposerScopePath>
          <Surface shown={shown} modal={modal} />
        </TestComposerScopePath>
      </AppProviders>
    );
    const view = render(tree(false));
    const first = { prompt: "Earlier", focusNonce: 100 };
    const latest = { prompt: "Latest", focusNonce: 100 };
    await act(async () => {
      composerDraftIntents.set(chat, first);
    });
    const editor = await view.findByLabelText("Do anything");
    expect(document.activeElement).not.toBe(editor);
    expect(composerDraftIntents.read(chat)).toBe(first);
    await act(async () => {
      composerDraftIntents.set(chat, latest);
      view.rerender(tree(true, true));
    });
    expect(editor.textContent).toBe("Latest");
    expect(composerDraftIntents.read(chat)).toBe(latest);
    const details = view.getByRole("button", { name: "Read details" });
    await act(async () => {
      details.focus();
      view.rerender(tree(true));
    });
    expect(document.activeElement).toBe(details);
    expect(composerDraftIntents.read(chat)).toBe(latest);
    await act(async () => details.blur());
    await waitFor(() => expect(document.activeElement).toBe(editor));
    expect(composerDraftIntents.read(chat)).toBeNull();
  });

  test("discards delayed focus after the person types in a different field", async () => {
    const chat = { kind: "session", sessionId: "abandoned-focus-browser" } as const;
    const model = composerModel(false);
    const actions = buildComposerActions();
    function Surface({ shown }: { shown: boolean }) {
      const intent = useComposerDraftIntent(chat);
      return (
        <>
          <input aria-label="Other field" />
          <RightPanelComposerPresentationProvider visible={shown}>
            <div inert={!shown}>
              <ThreadComposer
                model={{ ...model, composerChatKey: chat, composerIntent: intent }}
                actions={actions}
              />
            </div>
          </RightPanelComposerPresentationProvider>
        </>
      );
    }
    const tree = (shown: boolean) => (
      <AppProviders>
        <TestComposerScopePath>
          <Surface shown={shown} />
        </TestComposerScopePath>
      </AppProviders>
    );
    const view = render(tree(false));
    await act(async () => {
      requestComposerFocus(chat);
      await userEvent.click(view.getByLabelText("Other field"));
      await userEvent.keyboard("My edit");
    });
    await act(async () => {
      view.rerender(tree(true));
    });
    await waitFor(() => expect(composerDraftIntents.read(chat)).toBeNull());
    expect(document.activeElement).toBe(view.getByLabelText("Other field"));
  });

  test("preserves the caret across dock changes and releases an idle docked composer into the Conversation", async () => {
    const chat = { kind: "session", sessionId: "dock-focus-browser" } as const;
    const model = composerModel(false);
    const actions = buildComposerActions();
    const panel = createRightPanelOverlayHost();
    function Surface() {
      const intent = useComposerDraftIntent(chat);
      return (
        <LocalConversationThreadScrollLayout
          footer={
            <LocalConversationFooter
              model={{ ...model, composerChatKey: chat, composerIntent: intent }}
              actions={actions}
              rightPanelComposerOverlay={{ enabled: true }}
            />
          }
        >
          <p>Previous message</p>
        </LocalConversationThreadScrollLayout>
      );
    }
    const tree = (floating: boolean) => (
      <AppProviders>
        <TestThreadRouteScopePath>
          <RightPanelOverlayHostContext.Provider value={{ panel }}>
            {floating ? <div ref={panel.attach} style={{ height: "360px" }} /> : null}
            <EnsureLocalConversationThreadScrollController>
              <Surface />
            </EnsureLocalConversationThreadScrollController>
          </RightPanelOverlayHostContext.Provider>
        </TestThreadRouteScopePath>
      </AppProviders>
    );
    const view = render(tree(false));
    try {
      const docked = await view.findByLabelText("Ask for follow-up changes");
      await act(async () => {
        await userEvent.click(docked);
        await userEvent.keyboard("ab");
      });
      await act(async () => {
        const text = docked.querySelector("p")?.firstChild;
        if (!text) throw new Error("Expected the composer draft text");
        // Move the native caret and dock the editor before selectionchange can update its model.
        document.getSelection()!.collapse(text, 1);
        view.rerender(tree(true));
      });
      const overlay = await view.findByLabelText("Do anything");
      await waitFor(() => expect(document.activeElement).toBe(overlay));
      await act(async () => {
        await userEvent.keyboard("X");
        view.rerender(tree(false));
      });
      const restored = await view.findByLabelText("Ask for follow-up changes");
      await waitFor(() => expect(document.activeElement).toBe(restored));
      expect(restored.textContent).toBe("aXb");
      await act(async () => {
        await userEvent.keyboard("{Escape}");
      });
      expect(document.activeElement).toBe(restored);
      await act(async () => {
        await userEvent.keyboard("{ArrowRight}{Backspace}{Backspace}{Backspace}");
      });
      await waitFor(() => expect(restored.textContent).toBe(""));
      await act(async () => {
        await userEvent.keyboard("{Escape}");
      });
      expect(document.activeElement).toBe(view.getByRole("region", { name: "Conversation" }));
    } finally {
      view.unmount();
    }
  });

  /** Whether the painted stroke runs unbroken from the top edge into both sides. */
  async function readStrokeContinuity(rail: HTMLElement) {
    // The host leaves room around the rail, so no edge falls on the picture's own.
    const host = rail.parentElement!;
    const frame = host.getBoundingClientRect();
    const box = rail.getBoundingClientRect();
    const radius = Number.parseFloat(getComputedStyle(rail).borderTopLeftRadius);
    rail.style.borderColor = "rgb(224, 0, 0)";
    const base64 = await page.screenshot({ element: host, save: false, scale: "css" });
    rail.style.borderColor = "";
    const image = new Image();
    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Expected a screenshot canvas");
    context.drawImage(image, 0, 0);
    const { data, width, height } = context.getImageData(0, 0, image.width, image.height);
    const corner = Math.ceil(radius) + 4;
    const reachesSide = (edge: number, inward: 1 | -1) => {
      const isStroke = (x: number, y: number) => {
        const column = Math.round(edge) + x * inward;
        if (x < -2 || y < 0 || x >= corner || y >= height || column < 0 || column >= width)
          return false;
        const index = (y * width + column) * 4;
        return data[index]! - data[index + 1]! > 24 && data[index]! - data[index + 2]! > 24;
      };
      const pending: Array<[number, number]> = [];
      const visited = new Set<string>();
      for (let x = Math.ceil(radius); x < corner; x++)
        for (let y = 0; y <= 3; y++) pending.push([x, y]);
      while (pending.length > 0) {
        const [x, y] = pending.pop()!;
        const key = `${x},${y}`;
        if (visited.has(key) || !isStroke(x, y)) continue;
        visited.add(key);
        if (x <= 2 && y >= radius) return true;
        for (const dx of [-1, 0, 1]) for (const dy of [-1, 0, 1]) pending.push([x + dx, y + dy]);
      }
      return false;
    };
    return {
      left: reachesSide(box.left - frame.left, 1),
      right: reachesSide(box.right - frame.left - 1, -1),
    };
  }

  test("the step pill takes the catch-up arrow's place, and changed files alone leave it", async () => {
    const fixture = composerModel(true);
    const model = { ...fixture, body: { ...fixture.body, turnCount: 1 } };
    const onReturn = vi.fn();
    const onReview = vi.fn();
    const steps = buildTurnSteps({
      list: { goal: null, steps: [{ step: "Patch the footer", status: "inProgress" }] },
      turnStatus: "inProgress",
      isLatestTurn: true,
      awaitsPerson: false,
      awaitsOutside: false,
      agentsAtWork: 0,
      backgroundAtWork: false,
      brief: false,
    });
    const tree = (shows: { steps: boolean; diff: boolean }) => (
      <AppProviders>
        <TestThreadRouteScopePath>
          <EnsureLocalConversationThreadScrollController>
            <div style={{ width: 720, height: 480 }}>
              <LocalConversationThreadScrollLayout
                footer={<LocalConversationFooter model={model} actions={buildComposerActions()} />}
              >
                <div style={{ height: 2_000 }} />
                <LocalConversationAboveComposerPortal
                  blocks={shows.diff ? [buildAboveComposerTurnDiffBlock()] : []}
                  steps={
                    shows.steps ? <TurnStepsPillContent model={steps} onReturn={onReturn} /> : null
                  }
                  conversationId={model.threadId}
                  isLatestTurn
                  isStreamingTurn
                  onOpenTurnDiffReview={onReview}
                  threadCwd="/tmp/project"
                />
              </LocalConversationThreadScrollLayout>
            </div>
          </EnsureLocalConversationThreadScrollController>
        </TestThreadRouteScopePath>
      </AppProviders>
    );
    const view = render(tree({ steps: false, diff: true }));
    const arrow = () =>
      view.queryByRole("button", { name: "Scroll to latest message" }) as HTMLElement | null;
    const pill = () => view.container.querySelector<HTMLElement>('[data-turn-steps="pill"]');
    await act(async () => {
      const viewport = view.container.querySelector<HTMLElement>(
        "[data-local-conversation-thread-body]",
      );
      if (!viewport) throw new Error("Expected the conversation viewport");
      viewport.dispatchEvent(new WheelEvent("wheel", { deltaY: -600, bubbles: true }));
      viewport.scrollTop -= 600;
    });
    await waitFor(() => expect(arrow()).toBeTruthy());

    await act(async () => view.rerender(tree({ steps: true, diff: true })));
    await waitFor(() => expect(arrow()).toBeNull());
    // Its padding returns too, up to the changed files, which stay their own control.
    const step = pill()!.getBoundingClientRect();
    const at = (x: number, y: number) => document.elementFromPoint(x, y)?.closest("button");
    // The pill's ends are round, so its padding is beside the step's middle and above its text.
    await waitFor(() => expect(at(step.left - 8, step.top + step.height / 2)).toBe(pill()));
    expect(at(step.left + step.width / 2, step.top - 4)).toBe(pill());
    const review = view.getByRole("button", { name: "Review changed files" });
    const reviewRect = review.getBoundingClientRect();
    expect(at(reviewRect.left + 2, reviewRect.top + reviewRect.height / 2)).toBe(review);

    await act(async () => view.rerender(tree({ steps: false, diff: false })));
    await waitFor(() => expect(arrow()).toBeTruthy());
  });

  test("the attached rail keeps its rounded border around a queued message in both themes", async () => {
    const root = document.documentElement;
    const originalTheme = root.dataset.theme;
    const originalClass = root.className;
    const { innerWidth, innerHeight } = window;
    await page.viewport(800, 600);
    const model = composerModel(true);
    expect(model.composerShell.queuedFollowUpRows.length).toBeGreaterThan(0);
    const tree = (width: number) => (
      <AppProviders>
        <TestThreadRouteScopePath>
          <div style={{ width }}>
            <LocalConversationAboveComposerQueuePortalHost conversationId={model.threadId} />
            <LocalConversationComposerShell model={model} actions={buildComposerActions()} />
          </div>
        </TestThreadRouteScopePath>
      </AppProviders>
    );
    const view = render(tree(720));
    await view.findByLabelText("Ask for follow-up changes");
    try {
      const rail = await waitFor(() => {
        const element = document.querySelector<HTMLElement>("[data-composer-auxiliary-rail]");
        if (!element) throw new Error("Expected the Composer rail");
        return element;
      });
      for (const theme of ["light", "dark"] as const) {
        root.dataset.theme = theme;
        root.classList.toggle("dark", theme === "dark");
        for (const width of [720, 360]) {
          await act(async () => {
            view.rerender(tree(width));
            await Promise.resolve();
          });
          const style = getComputedStyle(rail);
          expect(
            {
              overflow: style.overflow,
              bottomLeft: style.borderBottomLeftRadius,
              fits: rail.scrollWidth <= rail.clientWidth,
              stroke: await readStrokeContinuity(rail),
            },
            `${theme} at ${width}px`,
          ).toEqual({
            overflow: "clip",
            bottomLeft: "0px",
            fits: true,
            stroke: { left: true, right: true },
          });
        }
      }
    } finally {
      root.className = originalClass;
      if (originalTheme === undefined) delete root.dataset.theme;
      else root.dataset.theme = originalTheme;
      view.unmount();
      await page.viewport(innerWidth, innerHeight);
    }
  });

  test("dictation hold ends on either release and belongs only to the eligible composer", async () => {
    const down = new KeyboardEvent("keydown", { key: "m", code: "KeyM", ctrlKey: true });
    const keyUp = new KeyboardEvent("keyup", { key: "m", code: "KeyM", ctrlKey: true });
    const modifierUp = new KeyboardEvent("keyup", { key: "Control", code: "ControlLeft" });
    const unrelatedUp = new KeyboardEvent("keyup", { key: "a", code: "KeyA", ctrlKey: true });
    expect(isComposerDictationShortcutRelease(down, keyUp)).toBe(true);
    expect(isComposerDictationShortcutRelease(down, modifierUp)).toBe(true);
    expect(isComposerDictationShortcutRelease(down, unrelatedUp)).toBe(false);

    const view = render(
      <AppProviders>
        <input aria-label="Page editor" />
        <button data-codex-terminal="">Terminal</button>
        <TestComposerScopePath>
          <ThreadComposer model={composerModel(false)} actions={buildComposerActions()} />
        </TestComposerScopePath>
      </AppProviders>,
    );
    const editor = await view.findByLabelText("Ask for follow-up changes");
    const outside = view.getByLabelText("Page editor");
    const terminal = view.getByRole("button", { name: "Terminal" });
    await act(async () => {
      editor.focus();
    });
    expect(isComposerDictationShortcutTargetBlocked(editor, editor)).toBe(false);
    await act(async () => outside.focus());
    expect(isComposerDictationShortcutTargetBlocked(outside, editor)).toBe(true);
    await act(async () => terminal.focus());
    expect(isComposerDictationShortcutTargetBlocked(terminal, editor)).toBe(true);
    await act(async () => terminal.blur());
    expect(isComposerDictationShortcutTargetBlocked(document.body, editor)).toBe(false);
  });
});
