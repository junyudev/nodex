import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { installWindowApi } from "../test/browser-globals";
import {
  handOffPageChat,
  linkPageChat,
  readPageChatActivitySummaries,
  readPageChatWindow,
  unlinkPageChat,
} from "./page-chat-runtime";

const invoke = vi.fn(async (channel: string) => {
  if (channel === "page-chats:activity-summaries") {
    return { summaries: [], projectionRevision: 3 };
  }
  if (channel === "page-chats:list") {
    return { items: [], nextCursor: null, hasMore: false, projectionRevision: 4 };
  }
  return undefined;
});

beforeEach(() => {
  invoke.mockClear();
  installWindowApi({ invoke, on: () => () => undefined });
});

describe("Page coordination runtimes", () => {
  test("routes Page-chat reads through typed query endpoints", async () => {
    await readPageChatActivitySummaries({
      pageIds: ["page-1"],
    });
    await readPageChatWindow({
      pageId: "page-1",
      first: 20,
    });

    expect(invoke.mock.calls).toEqual([
      ["page-chats:activity-summaries", { pageIds: ["page-1"] }],
      ["page-chats:list", { pageId: "page-1", first: 20 }],
    ]);
  });

  test("keeps Page-chat relation changes behind their pending projection boundary", async () => {
    const relation = { pageId: "page-1" };

    await linkPageChat("session-1", relation);
    await handOffPageChat("session-1", relation);
    await unlinkPageChat("session-1", relation);

    expect(invoke.mock.calls).toEqual([
      ["page-chats:link", "session-1", relation],
      ["page-chats:hand-off", "session-1", relation],
      ["page-chats:unlink", "session-1", relation],
    ]);
  });
});
