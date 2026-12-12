import { vi } from "vite-plus/test";
import type { InboxItem } from "../../../shared/inbox";
import type { TurnReason } from "../../../shared/page-turn";

export const turnRow = (reason: TurnReason, options: string[] = []): InboxItem => ({
  rowKind: "turn",
  agent: null,
  snooze: null,
  pageId: "page",
  pageKey: "NODEX-1",
  pageStatus: null,
  title: "Ship the change",
  titleProvisional: false,
  body: "The exact question or report",
  bodyTruncated: false,
  bodyEditable: false,
  submittedAt: "2026-11-05T00:00:00Z",
  source: { kind: "user" },
  replyToPageId: null,
  kind: null,
  important: false,
  waiting: true,
  suggestionState: "none",
  suggestionError: null,
  scope: { kind: "project", projectId: "project" },
  location: { kind: "other" },
  proposal: null,
  automationDecision: null,
  revision: 1,
  basis: { pageId: "page", contentHash: "0".repeat(64) },
  turn: {
    turn: {
      page_id: "page",
      actor: { kind: "member", member_id: "member" },
      reason,
      since: "2026-11-05T00:00:00Z",
      episode: "episode",
    },
    options,
    active_chat: {
      session_id: "chat",
      display_title: "Work chat",
      project_id: "project",
      project_name: "Project",
      thread_id: "thread",
      status: null,
      unread: false,
      archived: false,
    },
    pull_request_url: "https://example.com/pr/1",
    delivery_error: null,
  },
});
export const turnRowHandlers = () => ({
  onOpenPage: vi.fn(),
  onOpenChat: vi.fn(),
  onReply: vi.fn(),
  onDecide: vi.fn().mockResolvedValue(undefined),
});
