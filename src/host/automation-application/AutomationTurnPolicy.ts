import type { ProjectWorkspaceReadSnapshot } from "../../main/core-client/types";
import * as Effect from "effect/Effect";
import { CoreApplicationAgent } from "../../main/core-runtime/CoreApplicationAgent";
import type { CoreModules } from "../../main/core-runtime/CoreModules";
import type { AutomationNotificationPolicy } from "../../shared/types";

export interface AutomationTurnPolicy {
  readonly policy: AutomationNotificationPolicy;
  readonly heartbeat: boolean;
  readonly report: string | null;
}

/** A report belongs to one Page and chat. Another linked chat cannot report for this Turn. */
const readPageReport = Effect.fn("Automation.readPageReport")(function* (
  core: CoreModules["Service"],
  pageId: string,
  sessionId: string,
  startedAt?: string | null,
) {
  let after: string | null = null;
  do {
    const { value }: ProjectWorkspaceReadSnapshot = yield* core.workspace.read(
      {
        kind: "page_chat_window",
        page_id: pageId,
        include_archived: true,
        window: { first: 50, after },
      },
      undefined,
      null,
    );
    if (value.kind !== "page_chat_window") return null;
    const chat = value.chats.items.find((item) => item.session_id === sessionId);
    if (!chat) {
      after = value.chats.next_cursor ?? null;
      continue;
    }
    const report = chat.report;
    if (
      !report ||
      report.outcome === "dropped" ||
      (startedAt && Date.parse(report.at) < Date.parse(startedAt))
    )
      return null;
    return report.summary;
  } while (after);
  return null;
});

/** A run reports on its work Page. One without a work Page reports on the Page it maintains. */
export const readAutomationReport = Effect.fn("Automation.readReport")(function* (
  core: CoreModules["Service"],
  run: { readonly pageId: string | null; readonly maintainedPageId: string | null },
  sessionId: string,
  startedAt?: string | null,
) {
  for (const pageId of new Set([run.pageId, run.maintainedPageId])) {
    const report = pageId ? yield* readPageReport(core, pageId, sessionId, startedAt) : null;
    if (report !== null) return report;
  }
  return null;
});

/** The preference frozen for this exact message. A person's follow-up has no such binding. */
export const readAutomationTurnPolicy = Effect.fn("Automation.readTurnPolicy")(
  function* (
    core: CoreModules["Service"],
    messageId: string,
    sessionId: string,
    startedAt?: string | null,
  ) {
    const { value } = yield* core.automation.read({
      kind: "automation_notification_policy",
      message_id: messageId,
    });
    if (value.kind !== "automation_notification_policy" || !value.policy) return null;
    const policy = value.policy;
    const heartbeat = messageId.startsWith("automation:heartbeat:");
    // A heartbeat reports in its reply, not on a Page.
    if (heartbeat) return { policy, heartbeat, report: null };
    // A clock launch and its message share a digest. Event launches use the chat's work Page.
    const target = yield* Effect.gen(function* () {
      if (messageId.startsWith("automation:message:")) {
        const run = yield* core.automation.read({
          kind: "run",
          run_id: messageId.replace(/^automation:message:/, "automation:run:"),
        });
        const item = run.value.kind === "run" ? run.value.item : null;
        return {
          pageId: item?.page_id ?? null,
          maintainedPageId: item?.maintained_page_id ?? null,
        };
      }
      const page = yield* core.workspace.read(
        { kind: "session_work_page", session_id: sessionId },
        undefined,
        null,
      );
      return {
        pageId: page.value.kind === "session_work_page" ? (page.value.page_id ?? null) : null,
        maintainedPageId: null,
      };
    });
    const report = yield* readAutomationReport(core, target, sessionId, startedAt);
    return { policy, heartbeat, report };
  },
  Effect.provideService(CoreApplicationAgent, null),
);
