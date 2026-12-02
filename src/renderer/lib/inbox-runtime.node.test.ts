import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import type { FindRequest } from "../../shared/find";
import { findContent } from "./find";
import { readInboxChatTargets } from "./inbox-runtime";

vi.mock("./find", () => ({ findContent: vi.fn() }));

type Chat = { readonly sessionId: string; readonly projectId: string | null };

/** Chat search over these chats, two per page, scoped as the request's place asks. */
const searchOver = (chats: readonly Chat[]) =>
  vi.mocked(findContent).mockImplementation(async (request: FindRequest) => {
    const place = request.place;
    const found = chats.filter(
      (chat) => place?.kind !== "project" || chat.projectId === place.projectId,
    );
    const start = Number(request.cursor ?? 0);
    const end = start + (request.limit ?? 50);
    return {
      hits: found.slice(start, end).map((chat) => ({
        kind: "chat",
        archived: false,
        chatMatch: {
          chat: { ...chat, projectName: chat.projectId, title: chat.sessionId, threadId: null },
        },
      })),
      coverage: [],
      nextCursor: end < found.length ? String(end) : null,
    } as unknown as Awaited<ReturnType<typeof findContent>>;
  });

const ids = (page: { readonly items: readonly { readonly sessionId: string }[] }) =>
  page.items.map((chat) => chat.sessionId);

describe("readInboxChatTargets", () => {
  beforeEach(() => {
    vi.mocked(findContent).mockReset();
  });

  test("a Project's Inbox lists its own chats first, then every other chat once", async () => {
    searchOver([
      { sessionId: "site-1", projectId: "site" },
      { sessionId: "nodex-1", projectId: "nodex" },
      { sessionId: "loose", projectId: null },
      { sessionId: "nodex-2", projectId: "nodex" },
      { sessionId: "nodex-3", projectId: "nodex" },
    ]);
    const read = (after: string | null) =>
      readInboxChatTargets({
        scope: { kind: "project", projectId: "nodex" },
        query: "",
        first: 2,
        after,
      });
    const first = await read(null);
    const second = await read(first.nextCursor);
    const third = await read(second.nextCursor);
    expect([ids(first), ids(second), ids(third)]).toEqual([
      ["nodex-1", "nodex-2"],
      // The last of the Project's chats shares its page with the first of the others.
      ["nodex-3", "site-1"],
      // Reading past the Project's own chats again ends the list instead of an empty page.
      ["loose"],
    ]);
    expect(third.nextCursor).toBeNull();
  });
});
