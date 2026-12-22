import { describe, expect, test } from "vite-plus/test";
import normalizationFixtures from "./block-children-normalization-v1.json";
import {
  acceptsBlockChildren,
  assertBlockChildrenContract,
  BlockChildrenContractError,
  CURRENT_BLOCK_TYPES,
  getBlockChildrenRule,
  normalizeBlockChildrenForest,
  type BlockChildrenNode,
} from "./block-children-policy";
import { createPageDocumentGenesis } from "./block-document-codec";
import { deriveBlockDocumentRecords } from "./derived-records";

describe("block children policy", () => {
  interface TestBlock extends BlockChildrenNode {
    readonly id: string;
    readonly props: Readonly<Record<string, unknown>>;
    readonly children: readonly TestBlock[];
  }

  const block = (
    id: string,
    type: string,
    children: readonly TestBlock[] = [],
    props: Readonly<Record<string, unknown>> = {},
  ): TestBlock => ({ id, type, props, children });

  describe("block children contract", () => {
    test("covers the complete current Block vocabulary", () => {
      expect(CURRENT_BLOCK_TYPES).toEqual([
        "paragraph",
        "heading",
        "bulletListItem",
        "numberedListItem",
        "checkListItem",
        "toggleListItem",
        "codeBlock",
        "mathBlock",
        "table",
        "quote",
        "divider",
        "image",
        "callout",
        "prompt",
        "page",
        "database",
        "canvas",
        "databaseViewRef",
        "pageRef",
        "syncedBlockRef",
        "templateRef",
      ]);
      expect(() => getBlockChildrenRule("obsoleteBlock")).toThrow(BlockChildrenContractError);
    });

    test("allows only toggleable headings to own children", () => {
      expect(acceptsBlockChildren(block("normal", "heading"))).toBe(false);
      expect(acceptsBlockChildren(block("toggle", "heading", [], { isToggleable: true }))).toBe(
        true,
      );
    });

    test("lifts forbidden children immediately after their parent without losing order", () => {
      const a = block("a", "paragraph");
      const b = block("b", "callout", [block("nested", "paragraph")]);
      const source = [block("code", "codeBlock", [a, b]), block("c", "paragraph")];

      const result = normalizeBlockChildrenForest(source);

      expect(result.changed).toBe(true);
      expect(result.liftedRoots).toBe(2);
      expect(result.blocks.map(({ id }) => id)).toEqual(["code", "a", "b", "c"]);
      expect(result.blocks[0]?.children).toEqual([]);
      expect(result.blocks[2]).toBe(b);
    });

    test("normalizes nested forbidden chains in visible depth-first order", () => {
      const source = [
        block("image", "image", [block("code", "codeBlock", [block("content", "paragraph")])]),
      ];

      const result = normalizeBlockChildrenForest(source);

      expect(result.blocks.map(({ id }) => id)).toEqual(["image", "code", "content"]);
      // `content` crosses two forbidden parent edges, so the migration records
      // three root promotions while preserving three distinct Blocks.
      expect(result.liftedRoots).toBe(3);
      expect(result.blocks.every(({ children }) => children.length === 0)).toBe(true);
    });

    test("normalizes a ten-thousand-level forbidden chain without recursion", () => {
      let root = block("content", "paragraph");
      for (let index = 9_999; index >= 0; index -= 1) {
        root = block(`code-${index}`, "codeBlock", [root]);
      }

      const result = normalizeBlockChildrenForest([root]);

      expect(result.blocks).toHaveLength(10_001);
      expect(result.blocks[0]?.id).toBe("code-0");
      expect(result.blocks.at(-1)?.id).toBe("content");
      expect(result.liftedRoots).toBe(50_005_000);
      expect(result.blocks.every(({ children }) => children.length === 0)).toBe(true);
    });

    test("preserves valid object identity and is idempotent", () => {
      const source = [
        block("callout", "callout", [block("paragraph", "paragraph")]),
        block("prompt", "prompt", [block("prompt-child", "paragraph")]),
        block("divider", "divider"),
      ];

      const first = normalizeBlockChildrenForest(source);
      const second = normalizeBlockChildrenForest(first.blocks);

      expect(first).toMatchObject({ changed: false, liftedRoots: 0 });
      expect(first.blocks).toBe(source);
      expect(second).toMatchObject({ changed: false, liftedRoots: 0 });
      expect(second.blocks).toBe(source);
      expect(() => assertBlockChildrenContract(source)).not.toThrow();
    });

    test("reports an invalid tree without silently hiding children", () => {
      const source = [block("image", "image", [block("body", "paragraph")])];
      expect(() => assertBlockChildrenContract(source)).toThrow(
        "Block image must not contain generic child Blocks",
      );
    });

    test("matches the cross-runtime normalization fixtures", () => {
      expect(normalizationFixtures.contractVersion).toBe(1);
      for (const fixture of normalizationFixtures.cases) {
        const result = normalizeBlockChildrenForest(fixture.input);
        expect(result.blocks, fixture.name).toEqual(fixture.expected);
        expect(result.liftedRoots, fixture.name).toBe(fixture.liftedRoots);
      }
    });
  });
});

describe("Block references and asset occurrences", () => {
  test("materializing a qualified autolink retains its destination Space", () => {
    const page = createPageDocumentGenesis({
      documentId: "qualified-link",
      markdown: "See <nodex://pages/same-id?spaceId=another-space>",
    });
    try {
      expect(page.materialization.references).toEqual([]);
      expect(page.materialization.blockTree[0]?.content).toEqual([
        { type: "text", text: "See ", styles: {} },
        {
          type: "link",
          href: "nodex://pages/same-id?spaceId=another-space",
          content: [
            { type: "text", text: "nodex://pages/same-id?spaceId=another-space", styles: {} },
          ],
        },
      ]);
    } finally {
      page.document.destroy();
    }
  });
  test("keeps qualified Page links out of the local reference graph", () => {
    const records = deriveBlockDocumentRecords([
      {
        id: "paragraph",
        type: "paragraph",
        props: {},
        children: [],
        content: [
          { type: "link", href: "nodex://pages/same-id?spaceId=another-space", content: [] },
          { type: "link", href: "nodex://pages/same-id", content: [] },
        ],
      },
    ]);
    expect(records.references).toEqual([
      {
        kind: "page",
        sourceBlockId: "paragraph",
        targetPageId: "same-id",
        presentation: "link",
        occurrenceCount: 1,
      },
    ]);
  });
  test("aggregates Page mentions separately from links and reference Blocks", () => {
    const page = createPageDocumentGenesis({
      documentId: "references",
      markdown:
        'See <nodex://pages/page-1> and <nodex://pages/page-1> or [the Page](nodex://pages/page-1)\n\n::page-ref{page="page-1"}',
    });
    try {
      expect(
        page.materialization.references.map(
          ({ sourceBlockId: _sourceBlockId, ...reference }) => reference,
        ),
      ).toEqual([
        { kind: "page", targetPageId: "page-1", presentation: "mention", occurrenceCount: 2 },
        { kind: "page", targetPageId: "page-1", presentation: "link", occurrenceCount: 1 },
        {
          kind: "page",
          targetPageId: "page-1",
          presentation: "reference_block",
          occurrenceCount: 1,
        },
      ]);
    } finally {
      page.document.destroy();
    }
  });
  test("uses Session identity and finds linked inline images in table cells", () => {
    const records = deriveBlockDocumentRecords([
      {
        id: "table",
        type: "table",
        props: {},
        children: [],
        content: {
          type: "tableContent",
          rows: [
            {
              cells: [
                {
                  content: [
                    { type: "threadMention", props: { uuid: "session-1" } },
                    {
                      type: "link",
                      href: "https://example.com",
                      content: [
                        {
                          type: "inlineImage",
                          props: { url: "nodex://files/file-1", alt: "Diagram" },
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      },
    ]);
    expect(records.references).toEqual([
      { kind: "session", sourceBlockId: "table", targetSessionId: "session-1" },
    ]);
    expect(records.assetRefs).toEqual([
      {
        sourceBlockId: "table",
        kind: "image",
        source: "nodex://files/file-1",
        managedFileName: null,
      },
    ]);
  });
});
