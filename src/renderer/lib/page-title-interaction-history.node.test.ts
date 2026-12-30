import { describe, expect, test, vi } from "vite-plus/test";
import * as Y from "yjs";
import * as historyOwner from "./surface-history/owner";
import {
  getPageTitleInteractionHistory,
  type PageTitleInteractionHistory,
  type TitledPage,
} from "./page-title-interaction-history";

/** Each Library has a timeline of its own, which outlives the titles edited in it. */
const pageIn = (libraryId: string, ownerBlockId = "page"): TitledPage => ({
  libraryId,
  routingContext: { kind: "library" },
  storeEpoch: "title-test-epoch",
  ownerBlockId,
});

const inverses = ({ controls }: PageTitleInteractionHistory) =>
  controls.retained().filter((entry) => entry.inverse);

describe("Page title interaction history", () => {
  test("bounds constant-length grouped replacements by cumulative native updates and keeps fresh edits replayable afterwards", async () => {
    const createHistory = historyOwner.createInteractionHistory;
    const factory = vi
      .spyOn(historyOwner, "createInteractionHistory")
      .mockImplementationOnce((options) =>
        createHistory({ ...options, limits: { ...options?.limits, maxBytes: 1024 } }),
      );
    const document = new Y.Doc();
    const title = document.getText("title");
    title.insert(0, "a".repeat(64));
    const history = getPageTitleInteractionHistory(title);
    factory.mockRestore();
    const origin = {};
    const release = history.retainOrigin(origin);
    try {
      let outgrown = false;
      for (let index = 0; index < 40; index++) {
        document.transact(() => {
          title.delete(0, title.length);
          title.insert(0, (index % 2 === 0 ? "b" : "c").repeat(64));
        }, origin);
        expect(title.length).toBe(64);
        if (inverses(history).length > 0) continue;
        outgrown = true;
        break;
      }
      expect(outgrown).toBe(true);
      expect((await history.controls.request("undo").result).status).toBe("blocked");
      expect((await history.controls.request("undo").result).status).toBe("noop");
      const before = title.toString();
      document.transact(() => title.insert(title.length, "!"), origin);
      expect((await history.controls.request("undo").result).status).toBe("committed");
      expect(title.toString()).toBe(before);
      expect((await history.controls.request("redo").result).status).toBe("committed");
      expect(title.toString()).toBe(`${before}!`);
    } finally {
      factory.mockRestore();
      release();
      document.destroy();
    }
  });

  test("an oversized title edit keeps no inverse and does not block a later small one", async () => {
    const createHistory = historyOwner.createInteractionHistory;
    const factory = vi
      .spyOn(historyOwner, "createInteractionHistory")
      .mockImplementationOnce((options) =>
        createHistory({ ...options, limits: { ...options?.limits, maxBytes: 512 } }),
      );
    const document = new Y.Doc();
    const title = document.getText("title");
    const history = getPageTitleInteractionHistory(title);
    factory.mockRestore();
    const origin = {};
    const release = history.retainOrigin(origin);
    try {
      document.transact(() => title.insert(0, "a".repeat(300)), origin);
      expect(inverses(history)).toHaveLength(0);
      document.transact(() => title.delete(0, title.length), origin);
      expect(inverses(history)).toHaveLength(0);
      document.transact(() => title.insert(0, "small"), origin);
      expect(inverses(history)).toHaveLength(1);
      await history.controls.request("undo").result;
      expect(title.toString()).toBe("");
      await history.controls.request("redo").result;
      expect(title.toString()).toBe("small");
    } finally {
      factory.mockRestore();
      release();
      document.destroy();
    }
  });
  test("orders captures across titles and cuts off native merging before another participant edits", async () => {
    const first = new Y.Doc();
    const second = new Y.Doc();
    const a = first.getText("title");
    const b = second.getText("title");
    const aHistory = getPageTitleInteractionHistory(a, pageIn("ordered-library", "a"));
    const bHistory = getPageTitleInteractionHistory(b, pageIn("ordered-library", "b"));
    const aOrigin = {};
    const bOrigin = {};
    const releaseA = aHistory.retainOrigin(aOrigin);
    const releaseB = bHistory.retainOrigin(bOrigin);
    try {
      first.transact(() => a.insert(0, "A"), aOrigin);
      second.transact(() => b.insert(0, "B"), bOrigin);
      first.transact(() => a.insert(1, "C"), aOrigin);
      expect((await aHistory.controls.request("undo").result).status).toBe("committed");
      expect(a.toString()).toBe("A");
      expect(b.toString()).toBe("B");
      await aHistory.controls.request("undo").result;
      expect(b.toString()).toBe("");
      await bHistory.controls.request("undo").result;
      expect(a.toString()).toBe("");
      await bHistory.controls.request("redo").result;
      await aHistory.controls.request("redo").result;
      await bHistory.controls.request("redo").result;
      expect(a.toString()).toBe("AC");
      expect(b.toString()).toBe("B");
      expect((await bHistory.controls.request("redo").result).status).toBe("noop");
    } finally {
      releaseA();
      releaseB();
      first.destroy();
      second.destroy();
    }
  });

  test("shares one title journal across remounted views and excludes remote changes", async () => {
    const document = new Y.Doc();
    const title = document.getText("title");
    const origin = {};
    const page = pageIn("remounted-library");
    const history = getPageTitleInteractionHistory(title, page);
    const release = history.retainOrigin(origin);
    try {
      document.transact(() => title.insert(0, "Local"), origin);
      release();
      const remounted = getPageTitleInteractionHistory(title, page);
      expect(remounted).toBe(history);
      document.transact(() => title.insert(title.length, " remote"), {});
      await remounted.controls.request("undo").result;
      expect(title.toString()).toBe(" remote");
      await remounted.controls.request("redo").result;
      expect(title.toString()).toBe("Local remote");
    } finally {
      release();
      document.destroy();
    }
  });
});
