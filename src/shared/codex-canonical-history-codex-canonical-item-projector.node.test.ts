import { buildAutomationHeartbeatPrompt } from "./automation-heartbeat";
import { prepareCodexPrompt } from "./codex-prompt-preparation";
import { encodeCodexAsyncQuestionReplies } from "./codex-async-user-input";
import { describe, expect, test } from "vite-plus/test";
import type { ThreadItem } from "@nodex/codex-app-server-protocol/v2";
import { parseCodexProtocolThreadItem } from "./codex-protocol-thread-item";
import { createCodexQueuedFollowUp } from "./codex-queued-follow-up-state";
import { prepareUntrustedAppInput } from "./codex-untrusted-app-input";
import {
  agentActivityV2DynamicGenericActiveItem,
  agentActivityV2DynamicGenericFailedItem,
  agentActivityV2McpAppContextPrecedenceItem,
  agentActivityV2MultiActionCommandItem,
  agentActivityV2WebSearchItem,
} from "./codex-conversation-state/test-fixtures/agent-activity-v2-item-family-corpus";
import {
  isCodexCanonicalProtocolItem,
  materializeCodexCanonicalProtocolItem,
  type CodexCanonicalItem,
  type CodexCanonicalTurnParams,
  type CodexCanonicalTurnState,
} from "./codex-conversation-state/codex-conversation-state";
import {
  projectAssistantText,
  projectCodexCanonicalTurnItemViews,
  projectCodexCanonicalTurnViews,
} from "./codex-canonical-item-projector";
import {
  buildCodexCanonicalPendingRequestBuckets,
  selectCanonicalInteractiveRequestForTurn,
} from "./codex-canonical-pending-request";
import { agentActivityV2UserInputRequest } from "./codex-conversation-state/test-fixtures/agent-activity-v2-request-family-corpus";
import type { CodexCanonicalServerRequest, CodexConversationSnapshot } from "./types";

describe("codex canonical item projector", () => {
  const THREAD_ID = "thread-projector";
  const TURN_ID = "turn-projector";

  function project(
    items: readonly CodexCanonicalItem[],
    options: {
      turnStatus?: "inProgress" | "completed" | "interrupted" | "failed";
      lifecycleStatusByItemId?: Readonly<
        Record<string, "inProgress" | "completed" | "failed" | "declined" | "interrupted">
      >;
      isBackgroundSubagentsEnabled?: boolean;
    } = {},
  ) {
    return projectCodexCanonicalTurnItemViews({
      threadId: THREAD_ID,
      turnId: TURN_ID,
      items,
      observedAtMs: 1000,
      turnStatus: options.turnStatus ?? "inProgress",
      lifecycleStatusByItemId: options.lifecycleStatusByItemId,
      isBackgroundSubagentsEnabled: options.isBackgroundSubagentsEnabled,
      commandExecutionStartedAtMsById: { "command-multi": 900 },
      interruptedCommandExecutionItemIds: [],
    });
  }

  function generatedItems(): readonly CodexCanonicalItem[] {
    const rawItems: ThreadItem[] = [
      {
        type: "userMessage",
        id: "user",
        clientId: null,
        content: [{ type: "text", text: "Hello", text_elements: [] }],
      },
      {
        type: "hookPrompt",
        id: "hook-prompt",
        fragments: [{ text: "Hook feedback", hookRunId: "hook-run" }],
      },
      {
        questions: null,
        type: "agentMessage",
        moderation: null,
        id: "assistant",
        text: "Answer",
        phase: "final_answer",
        memoryCitation: null,
        delivery: null,
      },
      {
        type: "functionCallOutput",
        id: "injected-tool-output",
        name: "external_lookup",
        namespace: null,
        output: "opaque model-context result",
      },
      { type: "plan", id: "plan", text: "- [x] still a proposed plan" },
      { type: "reasoning", id: "reasoning", summary: ["Summary"], content: [] },
      agentActivityV2MultiActionCommandItem,
      {
        type: "fileChange",
        id: "visualization-only",
        status: "completed",
        changes: [
          {
            path: ".codex/visualizations/2026/07/13/projector/chart.html",
            kind: { type: "add" },
            diff: "<html></html>",
          },
        ],
      },
      agentActivityV2McpAppContextPrecedenceItem,
      agentActivityV2DynamicGenericActiveItem,
      {
        type: "collabAgentToolCall",
        id: "collab",
        tool: "spawnAgent",
        status: "inProgress",
        senderThreadId: THREAD_ID,
        receiverThreadIds: [],
        prompt: "Inspect",
        model: null,
        reasoningEffort: null,
        agentsStates: {},
      },
      {
        type: "subAgentActivity",
        model: null,
        reasoningEffort: null,
        id: "subagent",
        kind: "interacted",
        agentThreadId: "agent-thread",
        agentPath: "/root/code_review-agent",
      },
      agentActivityV2WebSearchItem,
      { type: "imageView", id: "image-view", path: "/tmp/one.png" },
      { type: "sleep", id: "sleep", durationMs: 10 },
      {
        generationId: null,
        type: "imageGeneration",
        id: "generated-image",
        status: "completed",
        revisedPrompt: null,
        result: "aW1hZ2U=",
        failure: null,
      },
      { type: "enteredReviewMode", id: "review-enter", review: "Review" },
      { type: "exitedReviewMode", id: "review-exit", review: "Review" },
      { type: "contextCompaction", id: "compaction" },
    ];

    return rawItems.map((item) => materializeCodexCanonicalProtocolItem(item));
  }

  function buildTurnParams(
    overrides: Partial<CodexCanonicalTurnParams> = {},
  ): CodexCanonicalTurnParams {
    return {
      threadId: THREAD_ID,
      clientUserMessageId: "client-prompt",
      input: [{ type: "text", text: "Prompt", text_elements: [] }],
      approvalPolicy: "on-request",
      approvalsReviewer: "user",
      sandboxPolicy: {
        type: "workspaceWrite",
        writableRoots: [],
        networkAccess: false,
        excludeTmpdirEnvVar: false,
        excludeSlashTmp: false,
      },
      model: "fixture-model",
      cwd: "/workspace/project",
      attachments: [],
      effort: "high",
      summary: "none",
      personality: null,
      outputSchema: null,
      collaborationMode: null,
      ...overrides,
    } as CodexCanonicalTurnParams;
  }

  function buildCanonicalTurn(
    input: {
      items?: readonly CodexCanonicalItem[];
      params?: CodexCanonicalTurnParams;
      blocked?: boolean;
    } = {},
  ): CodexCanonicalTurnState {
    return {
      rootTurnId: null,
      turnId: TURN_ID,
      itemsView: "full",
      status: "inProgress",
      error: null,
      durationMs: null,
      items: input.items ?? [],
      params: input.params ?? buildTurnParams(),
      diff: null,
      turnStartedAtMs: 900,
      completedAtMs: null,
      finalAssistantStartedAtMs: null,
      ...(input.blocked
        ? {
            hookRuns: [
              {
                id: "blocked-hook",
                run: {
                  id: "blocked-hook",
                  eventName: "userPromptSubmit",
                  handlerType: "command",
                  executionMode: "sync",
                  scope: "turn",
                  sourcePath: "/workspace/project/.codex/hooks.json",
                  source: "project",
                  displayOrder: 0n,
                  status: "blocked",
                  statusMessage: "Prompt rejected",
                  startedAt: 1n,
                  completedAt: 2n,
                  durationMs: 1n,
                  entries: [],
                },
              },
            ],
          }
        : {}),
    };
  }

  describe("projectCodexCanonicalTurnItemViews", () => {
    test("preserves structured async questions and renders their replyable message during a turn", () => {
      const message = {
        type: "agentMessage",
        moderation: null,
        id: "async-question",
        text: "Which scope?\n- Project\n- Library",
        phase: "final_answer",
        memoryCitation: null,
        delivery: "async",
        questions: [{ title: "Which scope?", options: ["Project", "Library"] }],
      } satisfies ThreadItem;
      const parsed = parseCodexProtocolThreadItem(message);
      expect(parsed).toEqual({ ...message, startedAtMs: null, completedAtMs: null });
      if (!parsed) throw new Error("Async question must cross the protocol boundary");

      const views = project([materializeCodexCanonicalProtocolItem(parsed)], {
        turnStatus: "inProgress",
        lifecycleStatusByItemId: { "async-question": "completed" },
      });
      expect(views).toHaveLength(1);
      expect(views[0]).toMatchObject({
        normalizedKind: "assistantMessage",
        markdownText: "Which scope?",
        assistantPhase: "commentary",
        asyncQuestion: { title: "Which scope?", options: ["Project", "Library"] },
        status: "completed",
      });
    });

    test.each([
      {
        display: { mode: "hide", version: 1, replacement: { kind: "wellbeingPromptHelpline" } },
        markdownText: "",
        answerModeration: { kind: "withheld" },
      },
      {
        display: { mode: "block", version: 1, reason: { kind: "cyber" } },
        markdownText: "",
        answerModeration: { kind: "blocked", reason: "cyber" },
      },
      {
        display: {
          mode: "show",
          version: 1,
          trustedContacts: "check",
          annotation: { kind: "wellbeingHelpline", subject: "answer" },
        },
        markdownText: "The answer.",
        answerModeration: { kind: "helpline" },
      },
    ] as const)(
      "presents a $display.mode moderated final answer by its verdict",
      ({ display, markdownText, answerModeration }) => {
        const answer = materializeCodexCanonicalProtocolItem({
          type: "agentMessage",
          moderation: { moderated: true, display, promptWellbeingResults: null },
          id: "moderated",
          text: "The answer.",
          phase: "final_answer",
          memoryCitation: null,
          delivery: null,
          questions: null,
        });
        expect(project([answer], { turnStatus: "completed" })).toMatchObject([
          { normalizedKind: "assistantMessage", markdownText, answerModeration },
        ]);
      },
    );

    test("projects native web-search results into sources", () => {
      const raw = parseCodexProtocolThreadItem(agentActivityV2WebSearchItem);
      expect(raw).not.toBeNull();
      const item = materializeCodexCanonicalProtocolItem(raw!);
      expect(project([item], { turnStatus: "completed" })[0]?.webSearch?.sources).toEqual([
        {
          url: "https://www.example.invalid/lifecycle",
          title: "App-server lifecycle",
          label: "example.invalid/lifecycle",
        },
      ]);
    });

    test("uses explicit lifecycle status for statusless items regardless of sibling order", () => {
      const assistant = materializeCodexCanonicalProtocolItem({
        questions: null,
        type: "agentMessage",
        moderation: null,
        id: "assistant-live",
        text: "partial",
        phase: "commentary",
        memoryCitation: null,
        delivery: null,
      });
      const plan = materializeCodexCanonicalProtocolItem({
        type: "plan",
        id: "plan-completed",
        text: "- [x] done",
      });
      const reasoning = materializeCodexCanonicalProtocolItem({
        type: "reasoning",
        id: "reasoning-live",
        summary: ["Checking the patch stream."],
        content: [],
      });

      const views = project([assistant, plan, reasoning], {
        lifecycleStatusByItemId: {
          "assistant-live": "inProgress",
          "plan-completed": "completed",
          "reasoning-live": "inProgress",
        },
      });
      const byId = new Map(views.map((view) => [view.itemId, view]));

      expect(byId.get("assistant-live")?.status).toBe("inProgress");
      expect(byId.get("plan-completed")?.status).toBe("completed");
      expect(byId.get("reasoning-live")?.status).toBe("inProgress");
    });

    test("suppresses an empty in-progress fileChange semantic view", () => {
      const item = materializeCodexCanonicalProtocolItem({
        type: "fileChange",
        id: "empty-live-patch",
        status: "inProgress",
        changes: [],
      });

      expect(project([item])).toEqual([]);
    });

    test("exhaustively projects every generated discriminant with typed 0/1/N policy", () => {
      const items = generatedItems();
      const views = project(items);
      const viewCount = (id: string) =>
        views.filter((view) => {
          const rawItem = view.rawItem as
            | {
                id?: string;
              }
            | undefined;
          return rawItem?.id === id;
        }).length;

      expect(viewCount("user")).toBe(1);
      expect(viewCount("hook-prompt")).toBe(1);
      expect(viewCount("assistant")).toBe(1);
      expect(viewCount("injected-tool-output")).toBe(0);
      expect(viewCount("plan")).toBe(1);
      expect(viewCount("reasoning")).toBe(1);
      expect(viewCount("command-multi")).toBe(4);
      expect(viewCount("visualization-only")).toBe(1);
      expect(viewCount("mcp-app-context")).toBe(1);
      expect(viewCount("dynamic-generic-active")).toBe(1);
      expect(viewCount("collab")).toBe(1);
      expect(viewCount("subagent")).toBe(1);
      expect(viewCount("web-search-full")).toBe(1);
      expect(viewCount("image-view")).toBe(1);
      expect(viewCount("sleep")).toBe(0);
      expect(viewCount("generated-image")).toBe(1);
      expect(viewCount("review-enter")).toBe(0);
      expect(viewCount("review-exit")).toBe(0);
      expect(viewCount("compaction")).toBe(1);
    });

    test("settles context compaction from its Turn and exposes the start only while running", () => {
      const running: CodexCanonicalItem = {
        type: "contextCompaction",
        id: "compaction",
        completed: false,
        source: "manual",
        startedAtMs: 900,
      };
      const projectCompaction = (turnStatus: "inProgress" | "completed" | "interrupted") =>
        project([running], { turnStatus })[0];

      expect(projectCompaction("inProgress")).toMatchObject({
        status: "inProgress",
        markdownText: "Compacting context",
        contextCompaction: { status: "inProgress", source: "manual", startedAtMs: 900 },
      });
      expect(projectCompaction("interrupted")).toMatchObject({
        status: "interrupted",
        markdownText: "Compaction interrupted",
        contextCompaction: { status: "interrupted", source: "manual", startedAtMs: null },
      });
      expect(projectCompaction("completed")).toMatchObject({
        status: "completed",
        markdownText: "Context compacted",
        contextCompaction: { status: "completed", source: "manual", startedAtMs: null },
      });
    });

    test("retains injected function output in canonical state without creating transcript UI", () => {
      const item = materializeCodexCanonicalProtocolItem({
        type: "functionCallOutput",
        id: "injected-tool-output",
        name: "external_lookup",
        namespace: "tools",
        output: [{ type: "input_text", text: "opaque model-context result" }],
      });

      expect(item.type).toBe("functionCallOutput");
      expect(project([item])).toEqual([]);
    });

    test("uses exact hook, plan, visualization, generated-image, and subagent projections", () => {
      const views = project(generatedItems());
      const hook = views.find((view) => view.itemId === "hook-prompt");
      const plan = views.find((view) => view.itemId === "plan");
      const patch = views.find((view) => view.itemId === "visualization-only");
      const generatedImage = views.find((view) => view.itemId === "generated-image");
      const subagent = views.find((view) => view.itemId === "subagent");

      expect(hook?.hookFeedback).toBe(true);
      expect(hook?.semanticKind).toBe("userMessage");
      expect(plan?.semanticKind).toBe("proposedPlan");
      expect(patch?.fileChange?.visualizationActivities?.[0]?.kind).toBe("create");
      expect(generatedImage?.generatedImage?.src).toBe("data:image/png;base64,aW1hZ2U=");
      expect(subagent?.subagentActivity?.displayName).toBe("Code review agent");
      expect(subagent?.subagentActivity?.displayStatus).toBe("updated");
    });

    test("preserves ordinary dynamic-tool output, outcome, duration, and exact raw item", () => {
      const canonical = materializeCodexCanonicalProtocolItem(
        agentActivityV2DynamicGenericFailedItem,
      );
      const view = project([canonical])[0];

      expect(view?.dynamicToolCall?.contentItems).toEqual([
        {
          type: "inputText",
          text: "sanitized dynamic output",
        },
      ]);
      expect(view?.dynamicToolCall?.success).toBe(false);
      expect(view?.dynamicToolCall?.durationMs).toBe(12);
      expect(view?.rawItem).toBe(canonical);
    });

    test("folds only consecutive image views and resets across hidden raw items", () => {
      const first = { type: "imageView", id: "image-1", path: "/tmp/1.png" } satisfies ThreadItem;
      const second = { type: "imageView", id: "image-2", path: "/tmp/2.png" } satisfies ThreadItem;
      const sleep = { type: "sleep", id: "between", durationMs: 10 } satisfies ThreadItem;
      const third = { type: "imageView", id: "image-3", path: "/tmp/3.png" } satisfies ThreadItem;

      const views = project([first, second, sleep, third]);

      expect(views.length).toBe(2);
      expect(views[0]?.stepImages).toEqual([
        { source: "/tmp/1.png", name: "1.png" },
        { source: "/tmp/2.png", name: "2.png" },
      ]);
      expect(views[1]?.stepImages).toEqual([{ source: "/tmp/3.png", name: "3.png" }]);
    });

    test("applies background-agent and hidden-item policies before creating fallback views", () => {
      const items = generatedItems();
      const views = project(items, { isBackgroundSubagentsEnabled: false });

      expect(views.some((view) => view.itemId === "collab")).toBe(false);
      expect(views.some((view) => view.itemId === "subagent")).toBe(false);
      expect(views.some((view) => view.itemId === "sleep")).toBe(false);
      expect(views.some((view) => view.itemId === "review-enter")).toBe(false);
      expect(views.some((view) => view.itemId === "review-exit")).toBe(false);
    });

    test("projects app-local and request synthetic discriminants without generic fallback", () => {
      const items: readonly CodexCanonicalItem[] = [
        {
          type: "steeringUserMessage",
          id: "steering",
          targetTurnId: TURN_ID,
          targetTurnStartedAtMs: 900,
          status: "pending",
          clientUserMessageId: null,
          input: [{ type: "text", text: "Steer", text_elements: [] }],
          attachments: [],
          restoreMessage: {
            queueRow: createCodexQueuedFollowUp({
              followUpId: "follow-up-steering",
              clientUserMessageId: "client-steering",
              threadId: THREAD_ID,
              prompt: "Steer",
              createdAtMs: 900,
            }),
            context: { commentAttachments: [] },
          },
          compareKey: { rawText: "Steer", imageCount: 0 },
        },
        { type: "steered", id: "steered" },
        {
          type: "forkedFromConversation",
          id: "forked",
          sourceConversationId: "source-thread",
          sourceConversationTitle: null,
        },
        {
          type: "worktreeInit",
          id: "worktree",
          worktreeOutputText: "Ready",
          setup: null,
        },
        {
          type: "error",
          id: "error",
          message: "Failure",
          recovery: {
            state: "failed",
            reason: "unknown",
            attempt: null,
            maxAttempts: null,
            retryAt: null,
            updatedAt: null,
          },
          errorInfo: null,
          additionalDetails: null,
        },
        { type: "todo-list", id: "todo", explanation: null, plan: [] },
        {
          type: "modelRerouted",
          id: "rerouted",
          fromModel: "a",
          toModel: "b",
          reason: "highRiskCyberActivity",
        },
        {
          type: "automaticApprovalReview",
          id: "review",
          targetItemId: null,
          action: { type: "applyPatch", cwd: "/tmp", files: [] },
          startedAtMs: 1,
          completedAtMs: null,
          event: null,
          status: "inProgress",
          riskLevel: null,
          userAuthorization: null,
          rationale: null,
        },
        { type: "autoReviewInterruptionWarning", id: "warning" },
        { type: "remoteTaskCreated", id: "remote", taskId: "task" },
        { type: "personalityChanged", id: "personality", personality: "friendly" },
        { type: "modelChanged", id: "model", fromModel: "a", toModel: "b" },
        {
          type: "planImplementation",
          id: "implementation",
          turnId: TURN_ID,
          planContent: "Implement",
          isCompleted: false,
        },
        {
          type: "userInputResponse",
          id: "user-input-response-1",
          requestId: 1,
          turnId: TURN_ID,
          questions: [{ id: "q", header: "Question", question: "Continue?", options: [] }],
          answers: { q: ["Yes"] },
          completed: true,
        },
        {
          type: "permissionRequest",
          id: "permission-request-1",
          requestId: 2,
          turnId: TURN_ID,
          reason: "Network",
          permissions: { network: { enabled: true }, fileSystem: null },
          completed: false,
          response: null,
        },
        {
          type: "mcpServerElicitation",
          id: "mcp-server-elicitation-3",
          requestId: 3,
          turnId: TURN_ID,
          elicitation: {
            kind: "urlAction",
            message: "Authorize",
            serverName: "server",
            url: "https://example.invalid",
          },
          completed: false,
          action: null,
        },
      ];

      const views = project(items, { turnStatus: "interrupted" });
      expect(views.length).toBe(items.length);
      expect(views.find((view) => view.itemId === "forked")?.semanticKind).toBe(
        "forkedFromConversation",
      );
      expect(views.find((view) => view.itemId === "remote")?.semanticKind).toBe(
        "remoteTaskCreated",
      );
      expect(views.find((view) => view.itemId === "personality")?.semanticKind).toBe(
        "personalityChanged",
      );
      expect(views.find((view) => view.itemId === "model")?.semanticKind).toBe("modelChanged");
      expect(views.find((view) => view.itemId === "review")?.status).toBe("completed");
    });

    test("protocol guard excludes every app-local discriminant", () => {
      const localItems: readonly CodexCanonicalItem[] = [
        { type: "todo-list", id: "todo", explanation: null, plan: [] },
        {
          type: "modelRerouted",
          id: "rerouted",
          fromModel: "a",
          toModel: "b",
          reason: "highRiskCyberActivity",
        },
        { type: "autoReviewInterruptionWarning", id: "warning" },
        { type: "remoteTaskCreated", id: "remote", taskId: "task" },
        { type: "personalityChanged", id: "personality", personality: "pragmatic" },
        { type: "modelChanged", id: "model", fromModel: "a", toModel: "b" },
        {
          type: "planImplementation",
          id: "implementation",
          turnId: TURN_ID,
          planContent: "Implement",
          isCompleted: false,
        },
      ];

      expect(localItems.some(isCodexCanonicalProtocolItem)).toBe(false);
      expect(isCodexCanonicalProtocolItem(generatedItems()[0]!)).toBe(true);
    });

    test("protocol guard fails closed before malformed lifecycle items reach typed projection", () => {
      expect(
        isCodexCanonicalProtocolItem({
          type: "userMessage",
          id: "missing-required-content",
        }),
      ).toBe(false);
      expect(
        isCodexCanonicalProtocolItem({
          type: "agentMessage",
          moderation: null,
          id: "missing-required-text",
        }),
      ).toBe(false);
      expect(
        isCodexCanonicalProtocolItem({
          type: "commandExecution",
          id: "missing-command-actions",
          command: "pwd",
          cwd: "/workspace",
          processId: null,
          source: "agent",
          status: "inProgress",
          aggregatedOutput: null,
          exitCode: null,
          durationMs: null,
        }),
      ).toBe(false);
      expect(
        isCodexCanonicalProtocolItem({
          type: "fileChange",
          id: "invalid-file-change",
          status: "completed",
          changes: [{ path: "src/app.ts", kind: { type: "rename" }, diff: "" }],
        }),
      ).toBe(false);
      expect(
        isCodexCanonicalProtocolItem({
          type: "mcpToolCall",
          environmentId: null,
          id: "incomplete-mcp",
          server: "docs",
          tool: "search",
          status: "completed",
          result: null,
          error: null,
          durationMs: null,
        }),
      ).toBe(false);
      expect(
        isCodexCanonicalProtocolItem({
          type: "futureItem",
          id: "unknown-discriminant",
        }),
      ).toBe(false);
    });
  });

  describe("projectCodexCanonicalTurnViews", () => {
    test.each([false, true])(
      "renders a question answer that opens a later Turn, including attachments (%s)",
      (withImage) => {
        const replies = [
          {
            questionItemId: "source-question",
            question: "What name?",
            answer: "Release checklist",
          },
        ];
        const input: CodexCanonicalTurnParams["input"] = [
          { type: "text", text: encodeCodexAsyncQuestionReplies(replies), text_elements: [] },
          ...(withImage
            ? [{ type: "localImage" as const, path: "/workspace/screenshot.png" }]
            : []),
        ];
        const views = projectCodexCanonicalTurnViews({
          threadId: THREAD_ID,
          turn: buildCanonicalTurn({
            params: buildTurnParams({ input }),
            items: [{ type: "userMessage", id: "answer-echo", clientId: null, content: input }],
          }),
          observedAtMs: 1000,
        });

        expect(views).toHaveLength(1);
        expect(views[0]).toMatchObject({
          itemId: `${TURN_ID}:input`,
          markdownText: "> What name?\n\nRelease checklist",
          questionReplies: replies,
        });
        expect(views[0]?.userAttachments?.length ?? 0).toBe(withImage ? 1 : 0);
      },
    );

    test("shows visualization prompt text in resident and restored native messages while keeping model input unchanged", () => {
      const prompt = "Explain the selected entries";
      const compiled = prepareUntrustedAppInput(
        prompt,
        {
          untrustedAppMessage: {
            source: "visualization",
            sourceId: "widget-a",
            text: prompt,
            structuredContent: { secretContext: "not visible" },
          },
        },
        "call",
      );
      const params = buildTurnParams({ input: [compiled.input] });
      const resident = projectCodexCanonicalTurnViews({
        threadId: THREAD_ID,
        turn: buildCanonicalTurn({ params }),
        observedAtMs: 1000,
      });
      const restored = project([
        materializeCodexCanonicalProtocolItem({
          type: "userMessage",
          id: "restored-app-message",
          clientId: null,
          content: [compiled.input],
        }),
      ]);
      expect(resident.find((item) => item.normalizedKind === "userMessage")?.markdownText).toBe(
        prompt,
      );
      expect(restored[0]?.markdownText).toBe(prompt);
      expect(params.input).toEqual([compiled.input]);
      expect(compiled.input.type === "text" && compiled.input.text).toBe(
        "Respond to the user input in the context of our conversation.",
      );
    });
    test("projects params input first with sidecar attachments, comments, and blocked delivery", () => {
      const commentAttachments = [
        {
          id: "comment-1",
          type: "comment" as const,
          content: [{ content_type: "text" as const, text: "Review this line" }],
          position: { side: "right" as const, path: "src/index.ts", line: 1 },
          createdAt: 900,
        },
      ];
      const params = buildTurnParams({
        input: [
          { type: "text", text: "Prompt", text_elements: [] },
          { type: "mention", name: "src", path: "/workspace/project/src" },
          { type: "localImage", path: "/workspace/project/screenshot.png" },
        ],
        attachments: [
          {
            label: "requirements.md",
            path: "/workspace/project/requirements.md",
            fsPath: "/workspace/project/requirements.md",
          },
          {
            label: "screenshot.png",
            path: "screenshot.png",
            fsPath: "/workspace/project/screenshot.png",
          },
        ],
        commentAttachments,
      });

      const views = projectCodexCanonicalTurnViews({
        threadId: THREAD_ID,
        turn: buildCanonicalTurn({ params, blocked: true }),
        observedAtMs: 1000,
      });

      expect(views.length).toBe(1);
      expect(views[0]).toMatchObject({
        itemId: `${TURN_ID}:input`,
        normalizedKind: "userMessage",
        semanticKind: "userMessage",
        markdownText: "Prompt",
        deliveryStatus: "not-sent",
        commentAttachments,
      });
      expect(views[0]?.userAttachments).toEqual([
        {
          type: "file",
          id: `${TURN_ID}:input:attachment:file:0`,
          label: "requirements.md",
          path: "/workspace/project/requirements.md",
          sourceKind: "mention",
        },
        {
          type: "file",
          id: `${TURN_ID}:input:attachment:mention:1`,
          label: "src",
          path: "/workspace/project/src",
          sourceKind: "mention",
        },
        {
          type: "image",
          id: `${TURN_ID}:input:attachment:local-image:2`,
          source: "/workspace/project/screenshot.png",
          sourceKind: "local-image",
        },
      ]);
    });

    test("withholds a reply that has only begun its envelope, and keeps a settled quiet reply", () => {
      expect(projectAssistantText("<heartb", true)).toBeNull();
      expect(projectAssistantText("Still green.\n<heartbeat><decision>DONT", true)).toBe(
        "Still green.",
      );
      expect(
        projectAssistantText("<heartbeat><decision>DONT_NOTIFY</decision></heartbeat>", false),
      ).toBe("");
    });

    test("projects a heartbeat opening and its reply while retaining both canonical messages", () => {
      const text = buildAutomationHeartbeatPrompt(
        { id: "automation-native", prompt: "Check CI" },
        1,
      );
      const reply =
        "<heartbeat><decision>NOTIFY</decision><message>CI needs attention</message></heartbeat>";
      const opening = [{ type: "text" as const, text, text_elements: [] }];
      const items: CodexCanonicalItem[] = [
        {
          id: "reply",
          type: "agentMessage",
          moderation: null,
          phase: "final_answer",
          delivery: null,
          questions: null,
          memoryCitation: null,
          text: reply,
        },
      ];
      const turn = {
        ...buildCanonicalTurn({ params: buildTurnParams({ input: opening }), items }),
        status: "completed" as const,
      };
      const views = projectCodexCanonicalTurnViews({
        threadId: THREAD_ID,
        turn,
        observedAtMs: 1000,
      });
      expect(views[0]).toMatchObject({
        markdownText: "Check CI",
        userMessageOrigin: { kind: "automation", automationId: "automation-native" },
        heartbeatPrompt: true,
        rawItem: { content: opening },
      });
      expect(views[1]).toMatchObject({
        markdownText: "CI needs attention",
        heartbeatReply: { decision: "NOTIFY", body: "", message: "CI needs attention" },
        rawItem: { text: reply },
      });
    });

    test("the opening prompt keeps who sent it when it stands in for the server message", () => {
      const input = [{ type: "text" as const, text: "Write the report", text_elements: [] }];
      const views = projectCodexCanonicalTurnViews({
        threadId: THREAD_ID,
        turn: buildCanonicalTurn({
          params: buildTurnParams({ input, clientUserMessageId: "message:task" }),
          items: [
            {
              type: "userMessage",
              id: "opening",
              clientId: "message:task",
              content: input,
              origin: { kind: "agent", senderThreadId: "parent-thread" },
              inputIntent: "steer",
            },
          ],
        }),
        observedAtMs: 1000,
      });

      expect(views.map((view) => view.itemId)).toEqual([`${TURN_ID}:input`]);
      expect(views[0]).toMatchObject({
        userMessageOrigin: { kind: "agent", senderThreadId: "parent-thread" },
        userInputIntent: "steer",
      });
    });

    test("suppresses the matching server user message only across allowed metadata", () => {
      const promptInput = [{ type: "text" as const, text: "Prompt", text_elements: [] }];
      const allowedMetadata: readonly CodexCanonicalItem[] = [
        {
          type: "automaticApprovalReview",
          id: "review",
          targetItemId: null,
          action: { type: "applyPatch", cwd: "/workspace/project", files: [] },
          startedAtMs: 1,
          completedAtMs: 2,
          event: null,
          status: "approved",
          riskLevel: null,
          userAuthorization: null,
          rationale: null,
        },
        {
          type: "forkedFromConversation",
          id: "forked",
          sourceConversationId: "source",
          sourceConversationTitle: null,
        },
        { type: "modelChanged", id: "model", fromModel: "a", toModel: "b" },
        {
          type: "modelRerouted",
          id: "rerouted",
          fromModel: "a",
          toModel: "b",
          reason: "highRiskCyberActivity",
        },
        { type: "personalityChanged", id: "personality", personality: "friendly" },
        { type: "remoteTaskCreated", id: "remote", taskId: "task" },
        { type: "worktreeInit", id: "worktree", worktreeOutputText: "Ready", setup: null },
      ];
      const duplicate = materializeCodexCanonicalProtocolItem({
        type: "userMessage",
        id: "server-user",
        clientId: "client-prompt",
        content: [{ type: "text", text: "Server-normalized prompt", text_elements: [] }],
      });
      const assistant = materializeCodexCanonicalProtocolItem({
        questions: null,
        type: "agentMessage",
        moderation: null,
        id: "assistant",
        text: "Answer",
        phase: "final_answer",
        memoryCitation: null,
        delivery: null,
      });

      const views = projectCodexCanonicalTurnViews({
        threadId: THREAD_ID,
        turn: buildCanonicalTurn({
          params: buildTurnParams({ input: [...promptInput] }),
          items: [...allowedMetadata, duplicate, assistant],
        }),
        observedAtMs: 1000,
      });

      expect(views[0]?.itemId).toBe(`${TURN_ID}:input`);
      expect(views[0]?.rawItemId).toBe("server-user");
      expect(views[0]?.rawItemType).toBe("userMessage");
      expect(views.some((view) => view.itemId === "server-user")).toBe(false);
      expect(views.at(-1)?.itemId).toBe("assistant");
    });

    test("keeps input that steered the Turn as a user message while a bare echo stays a marker", () => {
      const steer = (id: string, inputIntent?: "steer") =>
        ({
          type: "userMessage",
          id,
          clientId: null,
          content: [{ type: "text", text: `Steer ${id}`, text_elements: [] }],
          ...(inputIntent ? { inputIntent } : {}),
        }) satisfies CodexCanonicalItem;
      const views = projectCodexCanonicalTurnViews({
        threadId: THREAD_ID,
        turn: buildCanonicalTurn({
          params: buildTurnParams({
            input: [{ type: "text", text: "Prompt", text_elements: [] }],
          }),
          items: [steer("delivered", "steer"), steer("echo")],
        }),
        observedAtMs: 1000,
      });

      expect(views.find((view) => view.itemId === "delivered")).toMatchObject({
        semanticKind: "userMessage",
        markdownText: "Steer delivered",
        userInputIntent: "steer",
      });
      expect(views.find((view) => view.itemId === "echo")?.semanticKind).toBe("steered");
    });

    test("requires the duplicate prelude for client and structural user-message matches", () => {
      const structurallyEqual = materializeCodexCanonicalProtocolItem({
        type: "userMessage",
        id: "equal-user",
        clientId: null,
        content: [{ text_elements: [], text: "Prompt", type: "text" }],
      });
      const hook = materializeCodexCanonicalProtocolItem({
        type: "hookPrompt",
        id: "hook",
        fragments: [{ text: "Feedback", hookRunId: "hook-run" }],
      });
      const laterMatch = materializeCodexCanonicalProtocolItem({
        type: "userMessage",
        id: "later-user",
        clientId: "client-prompt",
        content: [{ type: "text", text: "Prompt", text_elements: [] }],
      });
      const laterStructuralMatch = materializeCodexCanonicalProtocolItem({
        type: "userMessage",
        id: "later-structural-user",
        clientId: null,
        content: [{ type: "text", text: "Prompt", text_elements: [] }],
      });

      const equalViews = projectCodexCanonicalTurnViews({
        threadId: THREAD_ID,
        turn: buildCanonicalTurn({
          params: buildTurnParams({ clientUserMessageId: null }),
          items: [structurallyEqual],
        }),
        observedAtMs: 1000,
      });
      const activityViews = projectCodexCanonicalTurnViews({
        threadId: THREAD_ID,
        turn: buildCanonicalTurn({ items: [hook, laterMatch] }),
        observedAtMs: 1000,
      });
      const structuralActivityViews = projectCodexCanonicalTurnViews({
        threadId: THREAD_ID,
        turn: buildCanonicalTurn({ items: [hook, laterStructuralMatch] }),
        observedAtMs: 1000,
      });

      expect(equalViews.map((view) => view.itemId)).toEqual([`${TURN_ID}:input`]);
      expect(equalViews[0]?.rawItemId).toBe("equal-user");
      expect(activityViews[0]?.rawItemId).toBeUndefined();
      expect(structuralActivityViews[0]?.rawItemId).toBeUndefined();
      expect(activityViews.map((view) => view.itemId)).toEqual([
        `${TURN_ID}:input`,
        "hook",
        "later-user",
      ]);
      expect(activityViews.map((view) => view.semanticKind)).toEqual([
        "userMessage",
        "userMessage",
        "steered",
      ]);
      expect(structuralActivityViews.map((view) => view.itemId)).toEqual([
        `${TURN_ID}:input`,
        "hook",
        "later-structural-user",
      ]);
      expect(structuralActivityViews.map((view) => view.semanticKind)).toEqual([
        "userMessage",
        "userMessage",
        "steered",
      ]);
    });

    test("retains the explicit native opening identity before its raw item becomes resident", () => {
      const turn: CodexCanonicalTurnState = {
        ...buildCanonicalTurn({ items: [] }),
        itemsView: "summary",
        itemsPagination: {
          itemsView: "summary",
          olderCursor: "older-items",
          isLoadingOlder: false,
          hasLoadedOldest: false,
          oldestUserInput: buildTurnParams().input,
          openingUserMessageId: "native-opening",
          openingUserMessageClientId: "client-prompt",
        },
      };
      const [opening] = projectCodexCanonicalTurnViews({
        threadId: THREAD_ID,
        turn,
        turnKey: "local-occurrence",
        observedAtMs: 1000,
      });
      expect(opening).toMatchObject({
        itemId: "local-occurrence:input",
        rawItemId: "native-opening",
        rawItemType: "userMessage",
        markdownText: "Prompt",
        rawItem: { id: "local-occurrence:input", clientId: "client-prompt" },
      });
    });

    test.each([
      { openingUserMessageId: undefined, clientId: null, expectedNativeId: undefined },
      { openingUserMessageId: null, clientId: "client-prompt", expectedNativeId: undefined },
      {
        openingUserMessageId: undefined,
        clientId: "client-prompt",
        expectedNativeId: "suffix-user",
      },
      {
        openingUserMessageId: "native-opening",
        clientId: null,
        expectedNativeId: "native-opening",
      },
    ])("resolves only proven opening identities in a partial suffix: %o", (fixture) => {
      const turn: CodexCanonicalTurnState = {
        ...buildCanonicalTurn({
          items: [
            materializeCodexCanonicalProtocolItem({
              type: "userMessage",
              id: "suffix-user",
              clientId: fixture.clientId,
              content: [{ type: "text", text: "Prompt", text_elements: [] }],
            }),
          ],
        }),
        itemsView: "summary",
        itemsPagination: {
          itemsView: "summary",
          olderCursor: "older-items",
          isLoadingOlder: false,
          hasLoadedOldest: false,
          openingUserMessageId: fixture.openingUserMessageId,
        },
      };
      const [opening] = projectCodexCanonicalTurnViews({
        threadId: THREAD_ID,
        turn,
        observedAtMs: 1000,
      });
      expect(opening?.itemId).toBe(`${TURN_ID}:input`);
      expect(opening?.rawItemId).toBe(fixture.expectedNativeId);
    });

    test("does not infer opening identity across a missing raw prefix", () => {
      const items: CodexCanonicalItem[] = [];
      items[2] = materializeCodexCanonicalProtocolItem({
        type: "userMessage",
        id: "user-after-gap",
        clientId: "client-prompt",
        content: [{ type: "text", text: "Prompt", text_elements: [] }],
      });
      const views = projectCodexCanonicalTurnViews({
        threadId: THREAD_ID,
        turn: buildCanonicalTurn({ items }),
        observedAtMs: 1000,
      });
      expect(views[0]?.rawItemId).toBeUndefined();
      expect(views.map((view) => view.itemId)).toEqual([`${TURN_ID}:input`, "user-after-gap"]);
    });

    test("keeps the server user message when no params-owned user row is visible", () => {
      const serverMessage = materializeCodexCanonicalProtocolItem({
        type: "userMessage",
        id: "server-only-user",
        clientId: "client-prompt",
        content: [{ type: "text", text: "Server-owned prompt", text_elements: [] }],
      });
      const views = projectCodexCanonicalTurnViews({
        threadId: THREAD_ID,
        turn: buildCanonicalTurn({
          params: buildTurnParams({ input: [] }),
          items: [serverMessage],
        }),
        observedAtMs: 1000,
      });

      expect(views.map((view) => view.itemId)).toEqual(["server-only-user"]);
      expect(views[0]?.semanticKind).toBe("userMessage");
    });
  });

  test("assistant memory citations preserve literal markers in code but strip real and incomplete blocks", () => {
    expect(
      projectAssistantText("Answer [oai-mem-citation]private</oai-mem-citation> suffix", false),
    ).toBe("Answer  suffix");
    expect(projectAssistantText("Use `<oai-mem-citation>` literally.", false)).toBe(
      "Use `<oai-mem-citation>` literally.",
    );
    expect(
      projectAssistantText(
        "Use `` [oai-mem-citation] `` literally. [oai-mem-citation]private",
        true,
      ),
    ).toBe("Use `` [oai-mem-citation] `` literally.");
    expect(projectAssistantText("Answer <oai-mem-citation>incomplete", false)).toBe("Answer");
    expect(projectAssistantText("Answer <oai-mem-cit", true)).toBe("Answer");
  });

  describe("subagent activity lifecycle", () => {
    test.each([
      ["started", "active", "inProgress", false],
      ["interacted", "updated", "inProgress", true],
      ["interrupted", "interrupted", "interrupted", false],
      ["completed", "completed", "completed", false],
    ] as const)(
      "projects %s without losing message or completion semantics",
      (kind, displayStatus, status, isMessage) => {
        const views = project([
          materializeCodexCanonicalProtocolItem({
            type: "subAgentActivity",
            model: null,
            reasoningEffort: null,
            id: "activity",
            kind,
            agentThreadId: "child",
            agentPath: "root/reviewer",
          }),
        ]);
        expect(views[0]).toMatchObject({
          status,
          subagentActivity: { agentThreadId: "child", displayStatus, isMessage },
        });
      },
    );
  });

  describe("provider recovery projection", () => {
    test.each([
      ["retrying", "streamError", "inProgress"],
      ["recovered", "streamError", "completed"],
      ["failed", "systemError", "failed"],
      ["stopped", "streamError", "interrupted"],
    ] as const)(
      "preserves %s independently from retained retry metadata",
      (state, semanticKind, status) => {
        const recovery = {
          state,
          reason: "unknown" as const,
          attempt: 2,
          maxAttempts: 10,
          retryAt: null,
          updatedAt: 1234,
        };
        const [view] = project([
          {
            id: "retry-1",
            type: "error",
            message: "Claude API unknown.",
            errorInfo: null,
            additionalDetails: "Code: unknown",
            recovery,
          },
        ]);
        expect(view).toMatchObject({
          itemId: "retry-1",
          semanticKind,
          status,
          recovery,
          additionalDetails: "Code: unknown",
        });
      },
    );
  });

  test("selection-only input remains a user row and scopes inline response references to its Turn", async () => {
    const textSelections = {
      selectedTextAttachments: [],
      textAnnotations: [
        {
          id: "note",
          text: "Selected response",
          annotation: "Explain",
          source: {
            kind: "response" as const,
            threadId: THREAD_ID,
            messageId: "earlier",
            startOffset: 0,
            endOffset: 17,
            rangeText: "Selected response",
          },
        },
      ],
    };
    const prepared = await prepareCodexPrompt(
      "",
      { text: "", ...textSelections },
      {
        resolveImageInput: () => {
          throw new Error("No image");
        },
      },
    );
    const views = projectCodexCanonicalTurnViews({
      threadId: THREAD_ID,
      turn: buildCanonicalTurn({
        params: buildTurnParams({
          input: prepared.inputItems,
          additionalContext: prepared.additionalContext,
        }),
        items: [
          {
            type: "agentMessage",
            moderation: null,
            id: "reply",
            text: 'Explained :codex-annotation{index="1"}',
            phase: "final_answer",
            memoryCitation: null,
            delivery: null,
            questions: null,
          },
        ],
      }),
      observedAtMs: 10,
    });
    expect(views.map((view) => view.role)).toEqual(["user", "assistant"]);
    expect(views[0]?.markdownText).toBe("");
    expect(views[0]?.textSelections).toEqual(textSelections);
    expect(views[1]?.textSelections).toEqual(textSelections);
  });

  test("Page references stay visible on user rows while the typed companion stays out of the transcript", async () => {
    const pageReferences = [{ pageId: "page-a", titleSnapshot: "Plan", selectedBlockIds: ["b"] }];
    const prepared = await prepareCodexPrompt(
      "",
      { text: "", pageReferences },
      {
        resolveImageInput: () => {
          throw new Error("No image");
        },
      },
    );
    const views = projectCodexCanonicalTurnViews({
      threadId: THREAD_ID,
      turn: buildCanonicalTurn({
        params: buildTurnParams({
          input: prepared.inputItems,
          additionalContext: prepared.additionalContext,
        }),
        items: [],
      }),
      observedAtMs: 10,
    });
    expect(views).toHaveLength(1);
    expect(views[0]).toMatchObject({ role: "user", markdownText: "", pageReferences });
  });

  test.each([
    ["pending", "inProgress", "pending"],
    ["pending", "failed", "not-sent"],
    ["pending", "interrupted", "not-sent"],
    ["unknown", "failed", "unknown"],
    ["accepted", "failed", undefined],
  ] as const)("settles %s input when its reply is %s", (delivery, status, expected) => {
    const opening: CodexCanonicalItem = {
      type: "userMessage",
      id: "answer",
      clientId: "answer",
      runtimeDelivery: delivery,
      content: [{ type: "text", text: "Project", text_elements: [] }],
    };
    const raw = project([opening], { turnStatus: status });
    expect(raw[0]?.deliveryStatus).toBe(expected);
    const views = projectCodexCanonicalTurnViews({
      threadId: THREAD_ID,
      turn: {
        ...buildCanonicalTurn({
          items: [opening],
          params: buildTurnParams({ input: opening.content }),
        }),
        status,
      },
      observedAtMs: 1000,
    });
    expect(views[0]?.deliveryStatus).toBe(expected);
    if (expected === "not-sent") expect(views[0]?.status).toBe("failed");
  });
});

describe("codex canonical pending request", () => {
  const THREAD_ID = "thread_1";
  const TURN_ID = "turn_1";

  function buildConversation(
    canonicalRequests: CodexCanonicalServerRequest[],
  ): CodexConversationSnapshot {
    return {
      threadId: THREAD_ID,
      projectId: "project_1",
      source: null,
      threadName: "Thread",
      threadPreview: "Preview",
      modelProvider: "openai",
      cwd: "/tmp/project",
      statusType: "idle",
      statusActiveFlags: [],
      archived: false,
      createdAt: 1,
      updatedAt: 2,
      linkedAt: "2026-07-12T00:00:00.000Z",
      resumeState: "resumed",
      turns: [
        {
          threadId: THREAD_ID,
          turnId: TURN_ID,
          status: "inProgress",
          itemIds: [],
          items: [],
        },
      ],
      canonicalRequests,
      requests: [],
      queuedFollowUps: {
        status: "ready",
        ledgerRevision: 0,
        projectionRevision: 0,
        entries: [],
        inFlightFollowUpId: null,
        editingFollowUpId: null,
        error: null,
      },
      pendingSteers: [],
      backgroundTerminalRows: [],
      capabilityFlags: {
        canEditUserTurns: true,
        canForkFromTurn: true,
        canSearch: true,
        canCollapseTurns: true,
      },
    };
  }

  function dynamicRequest(input: {
    id: string;
    tool: string;
    arguments: Extract<
      CodexCanonicalServerRequest,
      { method: "item/tool/call" }
    >["params"]["arguments"];
  }): CodexCanonicalServerRequest {
    return {
      id: input.id,
      method: "item/tool/call",
      params: {
        threadId: THREAD_ID,
        turnId: TURN_ID,
        callId: `call-${input.id}`,
        namespace: "codex_app",
        tool: input.tool,
        arguments: input.arguments,
      },
    };
  }

  function directOptionPicker(id: string, label: string): CodexCanonicalServerRequest {
    return {
      id,
      method: "item/tool/requestOptionPicker",
      params: {
        threadId: THREAD_ID,
        turnId: TURN_ID,
        question: `Choose ${label}`,
        options: [{ label }],
      },
    };
  }

  describe("canonical pending request projection", () => {
    test("keeps the last valid direct or dynamic option picker in raw request order", () => {
      const olderDirect = directOptionPicker("direct-older", "Older");
      const newerDynamic = dynamicRequest({
        id: "dynamic-newer",
        tool: "request_option_picker",
        arguments: {
          question: "Choose newer",
          options: [{ label: "Newer", description: "Latest valid request" }],
        },
      });
      const bucket = buildCodexCanonicalPendingRequestBuckets(
        buildConversation([olderDirect, newerDynamic]),
      ).get(TURN_ID);

      expect(bucket?.latestOptionPickerRequest?.requestId).toBe("dynamic-newer");
      expect(bucket?.latestOptionPickerRequest?.allowMultiple).toBe(false);
      expect(bucket?.latestOptionPickerRequest?.submitLabel).toBe(null);
    });

    test("uses the exact per-turn interactive family priority", () => {
      const option = directOptionPicker("option", "Option");
      const conversation = buildConversation([
        option,
        {
          ...agentActivityV2UserInputRequest,
          params: {
            ...agentActivityV2UserInputRequest.params,
            threadId: THREAD_ID,
            turnId: TURN_ID,
          },
        },
      ]);
      const bucket = buildCodexCanonicalPendingRequestBuckets(conversation).get(TURN_ID);
      const selected = selectCanonicalInteractiveRequestForTurn(bucket);

      expect(selected?.type).toBe("userInput");
      expect(selected?.requestId).toBe(agentActivityV2UserInputRequest.id);
      expect(bucket?.latestOptionPickerRequest?.requestId).toBe("option");
    });

    test("ignores malformed dynamic input before it can replace a valid family request", () => {
      const valid = directOptionPicker("valid", "Valid");
      const malformed = dynamicRequest({
        id: "malformed",
        tool: "request_option_picker",
        arguments: {
          question: "Malformed",
          options: [{ label: 42 }],
        },
      });
      const bucket = buildCodexCanonicalPendingRequestBuckets(
        buildConversation([valid, malformed]),
      ).get(TURN_ID);

      expect(bucket?.latestOptionPickerRequest?.requestId).toBe("valid");
    });

    test("preserves numeric protocol request identity through private request projection", () => {
      const numericOption: CodexCanonicalServerRequest = {
        id: 73,
        method: "item/tool/requestOptionPicker",
        params: {
          threadId: THREAD_ID,
          turnId: TURN_ID,
          question: "Choose a slice",
          options: [{ label: "UI" }],
        },
      };
      const bucket = buildCodexCanonicalPendingRequestBuckets(
        buildConversation([numericOption]),
      ).get(TURN_ID);

      expect(bucket?.latestOptionPickerRequest?.requestId).toBe(73);
    });
  });
});
