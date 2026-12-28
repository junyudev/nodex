import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type { ProjectSessionsChangeEvent } from "../../shared/ipc-api";
import { BrowserApplication } from "../browser-application/BrowserApplication";
import { ProjectWorkspace } from "../project-application/ProjectWorkspace";
import { DatabaseNotifierRuntime } from "./DatabaseNotifierRuntime";

/** Archiving moves a chat between lists; a commit that keeps every list as it was cannot. */
const mayArchive = (event: ProjectSessionsChangeEvent): boolean =>
  event.catalog === undefined || event.catalog.kind === "structure";

const names = (event: ProjectSessionsChangeEvent, sessionId: string): boolean =>
  event.detailInvalidation.kind === "all" ||
  event.detailInvalidation.sessionIds.includes(sessionId);

/**
 * Puts a chat's Browser pages away with the chat and lets them return with it. One Space's own
 * changes say when to look, so archiving from a menu, an Agent, a phone or another desktop all
 * end the same way.
 */
export const live: Layer.Layer<
  never,
  never,
  BrowserApplication | DatabaseNotifierRuntime | ProjectWorkspace
> = Layer.effectDiscard(
  Effect.gen(function* () {
    const browser = yield* BrowserApplication;
    const database = yield* DatabaseNotifierRuntime;
    const workspace = yield* ProjectWorkspace;

    const follow = Effect.fn("ArchivedChatPages.follow")(
      function* (sessionId: string) {
        // Pages can belong to a Project, to another Space's chat, or to one that is not saved yet.
        const session = yield* workspace.getProjectSession(sessionId);
        if (session) browser.setConversationArchived(sessionId, session.archived);
      },
      Effect.catchCause((cause) =>
        Effect.logDebug("A chat's Browser pages could not follow its archive", cause),
      ),
    );

    yield* database.projectSessionInvalidations.pipe(
      Stream.filter(mayArchive),
      Stream.runForEach((event) =>
        Effect.forEach(
          new Set(
            browser.projection
              .getState()
              .tabs.map((tab) => tab.browserConversationId)
              .filter((conversationId) => names(event, conversationId)),
          ),
          follow,
          { concurrency: 4, discard: true },
        ),
      ),
      Effect.forkScoped({ startImmediately: true }),
    );
  }),
);
