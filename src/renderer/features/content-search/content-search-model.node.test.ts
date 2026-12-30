import { describe, expect, test } from "vite-plus/test";
import {
  buildContentSearchResultLabel,
  cycleContentSearchDomain,
  readSingleLineSelectionText,
  resolveContentSearchDomain,
  type ContentSearchDomain,
} from "./content-search-model";

const domains = (...searchable: ContentSearchDomain[]) => new Set(searchable);

describe("content search model", () => {
  test("cycles through a Browser page and a Page only while there is one", () => {
    expect(cycleContentSearchDomain("conversation", domains())).toBe("diff");
    expect(cycleContentSearchDomain("diff", domains())).toBe("conversation");
    expect(cycleContentSearchDomain("diff", domains("browser"))).toBe("browser");
    expect(cycleContentSearchDomain("browser", domains("browser"))).toBe("conversation");
    expect(cycleContentSearchDomain("diff", domains("page"))).toBe("page");
    expect(cycleContentSearchDomain("browser", domains("browser", "page"))).toBe("page");
    expect(cycleContentSearchDomain("page", domains("browser", "page"))).toBe("conversation");
    expect(cycleContentSearchDomain("page", domains())).toBe("conversation");
  });

  test("opens in the domain that is wanted, or else in one with something to search", () => {
    expect(resolveContentSearchDomain("diff", "page", domains("page", "browser"))).toBe("diff");
    expect(resolveContentSearchDomain(undefined, "diff", domains("diff", "browser"))).toBe(
      "browser",
    );
    expect(resolveContentSearchDomain(undefined, "diff", domains("diff", "page"))).toBe("diff");
    expect(resolveContentSearchDomain(undefined, "conversation", domains("page"))).toBe("page");
    expect(resolveContentSearchDomain("browser", "browser", domains())).toBe("conversation");
  });

  test("uses only single-line selected text as a seed", () => {
    expect(readSingleLineSelectionText(" selected text ")).toBe("selected text");
    expect(readSingleLineSelectionText("first\nsecond")).toBe(null);
    expect(readSingleLineSelectionText("   ")).toBe(null);
  });

  test("builds capped local result labels", () => {
    const label = buildContentSearchResultLabel({
      domain: "conversation",
      query: "needle",
      loading: false,
      activeIndex: 0,
      localResult: {
        query: "needle",
        matches: [
          {
            id: "match-1",
            domain: "conversation",
            contextId: "conversation:thread",
            ordinal: 1,
          },
        ],
        totalMatches: 300,
        capped: true,
      },
    });

    expect(label).toBe("1 / 300+ results");
  });

  test("builds browser result labels from browser find state", () => {
    const label = buildContentSearchResultLabel({
      domain: "browser",
      query: "needle",
      loading: false,
      activeIndex: 0,
      browserFindState: { query: "needle", activeMatchOrdinal: 3, matchCount: 12 },
    });

    expect(label).toBe("3 / 12 results");
  });
});
