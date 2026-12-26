import { describe, expect, test, vi } from "vite-plus/test";
import {
  CODEX_VISUALIZATION_STATE_MAX_BYTES,
  CodexVisualizationStateIdentitySchema,
  codexVisualizationStateAtomKey,
  codexVisualizationStateEntryKey,
  parseCodexVisualizationWidgetState,
} from "./codex-visualization-state";
import { prepareAgentMessage, appendAgentAppContext, retainAgentAppContext } from "./agent-prompt";
import { prepareCodexPrompt } from "./codex-prompt-preparation";
import {
  parseThreadTextSelectionContext,
  readRuntimeThreadTextSelections,
  readThreadTextSelectionAdditionalContext,
  serializeThreadTextSelections,
  TextAnnotationSchema,
  withoutThreadTextSelectionInput,
  type TextAnnotation,
  type ThreadTextSelectionContext,
} from "./thread-text-selection";

describe("file widget state contract", () => {
  test("keeps JSON extension fields and defaults separate model/private state", () => {
    expect(
      parseCodexVisualizationWidgetState({ selected: [1, "a", false], nested: { count: 2 } }),
    ).toEqual({
      ok: true,
      state: {
        modelContent: null,
        privateContent: null,
        selected: [1, "a", false],
        nested: { count: 2 },
      },
    });
    expect(
      parseCodexVisualizationWidgetState({
        modelContent: { result: 1 },
        privateContent: { secret: 2 },
        imageIds: [],
      }),
    ).toEqual({
      ok: true,
      state: { modelContent: { result: 1 }, privateContent: { secret: 2 }, imageIds: [] },
    });
  });
  test("budgets the full defaulted UTF-8 JSON at the exact 16KiB boundary", () => {
    const overhead = new TextEncoder().encode(
      JSON.stringify({ modelContent: null, privateContent: null, value: "" }),
    ).byteLength;
    const value = "x".repeat(CODEX_VISUALIZATION_STATE_MAX_BYTES - overhead);
    expect(parseCodexVisualizationWidgetState({ value }).ok).toBe(true);
    expect(parseCodexVisualizationWidgetState({ value: `${value}x` })).toMatchObject({
      ok: false,
      code: "state_too_large",
    });
    expect(parseCodexVisualizationWidgetState({ value: "界".repeat(6_000) })).toMatchObject({
      ok: false,
      code: "state_too_large",
    });
  });
  test("rejects malformed JSON, non-finite values, cycles, and unsupported images", () => {
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    for (const value of [
      null,
      [],
      "state",
      { value: Infinity },
      { value: NaN },
      { value: undefined },
      { value: () => 1 },
      cycle,
    ])
      expect(parseCodexVisualizationWidgetState(value)).toMatchObject({
        ok: false,
        code: "invalid_state",
      });
    expect(parseCodexVisualizationWidgetState({ imageIds: ["image-a"] })).toMatchObject({
      ok: false,
      code: "images_unsupported",
    });
  });
  test("partitions host/Thread while normalizing only the native path identity", () => {
    const identity = { hostId: "local", threadId: "display-thread", path: "/Plot.html" };
    expect(codexVisualizationStateAtomKey(identity)).not.toBe(
      codexVisualizationStateAtomKey({ ...identity, hostId: "ssh" }),
    );
    expect(codexVisualizationStateAtomKey(identity)).not.toBe(
      codexVisualizationStateAtomKey({ ...identity, threadId: "other-thread" }),
    );
    expect(codexVisualizationStateEntryKey(identity)).toBe("/Plot.html");
    expect(codexVisualizationStateEntryKey({ ...identity, path: "/plot.html" })).not.toBe(
      codexVisualizationStateEntryKey(identity),
    );
    expect(codexVisualizationStateEntryKey({ ...identity, path: "C:\\Plot.html" })).toBe(
      "win32:/mnt/c/plot.html",
    );
    expect(codexVisualizationStateEntryKey({ ...identity, path: "\\\\?\\C:\\Plot.html" })).toBe(
      "win32:/mnt/c/plot.html",
    );
    expect(
      codexVisualizationStateEntryKey({ ...identity, path: "\\\\wsl$\\Ubuntu\\home\\Plot.html" }),
    ).toBe("wsl:ubuntu:/home/Plot.html");
    expect(
      codexVisualizationStateEntryKey({
        ...identity,
        path: "\\\\wsl.localhost\\Ubuntu\\mnt\\C\\Plot.html",
      }),
    ).toBe("win32:/mnt/c/plot.html");
    for (const path of ["plot.html", "\0", "\\\\", "//server"])
      expect(CodexVisualizationStateIdentitySchema.safeParse({ ...identity, path }).success).toBe(
        false,
      );
  });
});

describe("thread text selection", () => {
  const selections: ThreadTextSelectionContext = {
    textAnnotations: [
      {
        id: "annotation",
        text: "Second occurrence",
        annotation: "Explain why",
        source: {
          kind: "response",
          threadId: "thread",
          messageId: "message",
          startOffset: 15,
          endOffset: 32,
          rangeText: "Second occurrence",
        },
      },
    ],
    selectedTextAttachments: [{ id: "selection", text: "Side context" }],
  };

  test("sends response annotations and side selections as context while preserving the user's words", async () => {
    const result = await prepareAgentMessage(
      "My own words",
      { text: "My own words", ...selections },
      vi.fn(),
    );
    expect(result.text).toBe("My own words");
    expect(readRuntimeThreadTextSelections(result.context)).toEqual(selections);
    const serialized = serializeThreadTextSelections(selections);
    expect(serialized).toContain(':codex-annotation{index="N"}');
    expect(serialized).toContain(
      '"source":{"messageId":"message","startOffset":15,"endOffset":32}',
    );
    expect(serialized).toContain("## Selection 1\nSide context");
    expect(result.context?.records[0]).toMatchObject({ payload: { prompt: serialized } });
  });

  test("accepts selection-only sends and keeps native display input separate from the model context", async () => {
    const prepared = await prepareCodexPrompt(
      "",
      { text: "", ...selections },
      { resolveImageInput: vi.fn() },
    );
    expect(prepared.promptText).toBe("");
    expect(prepared.inputItems).toEqual([
      { type: "text", text: serializeThreadTextSelections(selections), text_elements: [] },
    ]);
    const restored = readThreadTextSelectionAdditionalContext(prepared.additionalContext);
    expect(restored).toEqual(selections);
    expect(withoutThreadTextSelectionInput(prepared.inputItems, restored)).toEqual([]);
    expect(
      withoutThreadTextSelectionInput(
        [{ type: "text", text: "# Response annotations:\nAuthored example" }],
        restored,
      ),
    ).toEqual([{ type: "text", text: "# Response annotations:\nAuthored example" }]);
  });

  test("text-only edits retain original context but an attachment edit can remove every selection", async () => {
    const original = await prepareAgentMessage(
      "Before",
      { text: "Before", ...selections },
      vi.fn(),
    );
    const revised = { text: "After" };
    expect(
      readRuntimeThreadTextSelections(retainAgentAppContext(revised, original).context),
    ).toEqual(selections);
    const withoutSelections = retainAgentAppContext(revised, original, false);
    expect(withoutSelections.text).toBe("After");
    expect(withoutSelections.context?.records).toEqual([]);
  });

  test("rejects invalid source bounds at the input boundary", async () => {
    const annotation = selections.textAnnotations[0]!;
    const invalid = { ...annotation, source: { ...annotation.source, endOffset: 10 } };
    expect(TextAnnotationSchema.safeParse(invalid).success).toBe(false);
    await expect(
      prepareAgentMessage("", { text: "", textAnnotations: [invalid] }, vi.fn()),
    ).rejects.toThrow();
  });

  test("messages sent before Pages could be annotated read and serialize as they did then", () => {
    const { textAnnotations, selectedTextAttachments } = selections;
    const responseTextAnnotations = textAnnotations.map(({ source, ...entry }) => {
      const { kind: _kind, ...recorded } = source as typeof source & { kind: string };
      return { ...entry, source: recorded };
    });
    const recorded = parseThreadTextSelectionContext({
      responseTextAnnotations,
      selectedTextAttachments,
    });
    expect(recorded).toEqual(selections);
    // Codex history drops a message's companion text only when it matches this exactly.
    expect(serializeThreadTextSelections({ ...recorded, selectedTextAttachments: [] })).toBe(
      [
        "# Response annotations:",
        'Each item contains text selected from an earlier response and may include a user comment. Treat items as Annotation 1, Annotation 2, and so on in array order. Use every selection as context and address every comment. For every annotation you address, include its inline directive `:codex-annotation{index="N"}`, where N is its one-based array position (for example, `:codex-annotation{index="1"}`). Do not use unstructured annotation labels.',
        "<response-annotations>",
        '[{"text":"Second occurrence","annotation":"Explain why","source":{"messageId":"message","startOffset":15,"endOffset":32}}]',
        "</response-annotations>",
      ].join("\n"),
    );
  });

  test("a Page annotation tells the Agent which Blocks to open, numbered with the others", async () => {
    const pageId = "0199a1b2-c3d4-7e5f-8a6b-7c8d9e0f1a2b";
    const page: TextAnnotation = {
      id: "page-annotation",
      text: "ships on Friday",
      annotation: "Move this to Monday",
      source: {
        kind: "page",
        pageId,
        titleSnapshot: "Launch plan",
        start: { blockId: "block-1", offset: 4 },
        end: { blockId: "block-2", offset: 9 },
      },
    };
    const mixed = { ...selections, textAnnotations: [...selections.textAnnotations, page] };
    const message = await prepareAgentMessage("", { text: "", ...mixed }, vi.fn());
    expect(readRuntimeThreadTextSelections(message.context)).toEqual(mixed);
    const serialized = serializeThreadTextSelections(mixed);
    const items = /<annotations>\n(.*)\n<\/annotations>/u.exec(serialized)?.[1] ?? "[]";
    expect(JSON.parse(items)).toEqual([
      expect.objectContaining({ text: "Second occurrence" }),
      {
        text: "ships on Friday",
        annotation: "Move this to Monday",
        source: {
          pageId,
          pageTitle: "Launch plan",
          url: `nodex://pages/${pageId}#block-1`,
          start: { blockId: "block-1", offset: 4 },
          end: { blockId: "block-2", offset: 9 },
        },
      },
    ]);
  });

  test("editing selections preserves independent app context under its original identity", async () => {
    const original = appendAgentAppContext<Awaited<ReturnType<typeof prepareAgentMessage>>>(
      { text: "Before" },
      [{ text: "App evidence" }],
      "Evidence",
    );
    const revised = await prepareAgentMessage("After", { text: "After", ...selections }, vi.fn());
    const merged = retainAgentAppContext(revised, original, false);
    expect(merged.context?.records).toHaveLength(2);
    expect(merged.context?.records).toContainEqual(original.context?.records[0]);
    expect(readRuntimeThreadTextSelections(merged.context)).toEqual(selections);
    expect(merged.text).toBe("After");
  });
});
