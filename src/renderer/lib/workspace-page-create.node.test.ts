import { describe, expect, test } from "vite-plus/test";
import { NEW_CHAT_TITLE } from "../../shared/session-title";
import { DEFAULT_NEW_PAGE_TITLE, resolveNewPageTitleForSession } from "./workspace-page-create";
import { afterPageCreation, isPageCreatedHere, trackPageCreation } from "./page-creation-gate";

describe("resolveNewPageTitleForSession", () => {
  test("reuses a chat's displayTitle normalized onto one line", () => {
    expect(
      resolveNewPageTitleForSession({
        displayTitle: "  Update\n  implementation\tnotes  ",
        noThreadFallbackTitle: NEW_CHAT_TITLE,
      }),
    ).toBe("Update implementation notes");
  });

  test("falls back to noThreadFallbackTitle when displayTitle is blank", () => {
    expect(
      resolveNewPageTitleForSession({
        displayTitle: "   ",
        noThreadFallbackTitle: "Release checklist",
      }),
    ).toBe("Release checklist");
  });

  test("falls back to Untitled for unnamed drafts and missing titles", () => {
    for (const source of [
      null,
      undefined,
      "",
      "   ",
      NEW_CHAT_TITLE,
      `  ${NEW_CHAT_TITLE}  `,
      { displayTitle: NEW_CHAT_TITLE, noThreadFallbackTitle: NEW_CHAT_TITLE },
      { displayTitle: "", noThreadFallbackTitle: NEW_CHAT_TITLE },
      { displayTitle: "", noThreadFallbackTitle: "" },
    ]) {
      expect(resolveNewPageTitleForSession(source)).toBe(DEFAULT_NEW_PAGE_TITLE);
    }
  });

  test("bounds very long titles without splitting surrogate pairs", () => {
    const longEmojiTitle = "🚀".repeat(2_100);
    const resolved = resolveNewPageTitleForSession(longEmojiTitle);
    expect(Array.from(resolved)).toHaveLength(2_000);
    expect(resolved.endsWith("🚀")).toBe(true);
  });
});

describe("Page creation gate", () => {
  test("reads of a Page opened before its creation commits wait for that commit", async () => {
    let commit!: () => void;
    trackPageCreation(
      "page-new",
      new Promise<void>((resolve) => {
        commit = resolve;
      }),
    );
    const reads: string[] = [];
    const read = afterPageCreation("page-new").then(() => reads.push("page-new"));
    await Promise.resolve();
    await Promise.resolve();
    expect(reads).toEqual([]);
    commit();
    await read;
    expect(reads).toEqual(["page-new"]);
    expect(isPageCreatedHere("page-new")).toBe(true);

    // A refused creation releases its reads, which then find no Page as for any Page that is gone.
    const refused = Promise.reject(new Error("Core is busy"));
    void refused.catch(() => undefined);
    trackPageCreation("page-refused", refused);
    await expect(afterPageCreation("page-refused")).resolves.toBeUndefined();
    await expect(afterPageCreation("page-elsewhere")).resolves.toBeUndefined();
    expect(isPageCreatedHere("page-elsewhere")).toBe(false);
  });
});
