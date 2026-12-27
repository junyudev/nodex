import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { components } from "@nodex/core-protocol";
import { DEFAULT_CODEX_HOST_ID } from "../../shared/codex-host";
import {
  returnToPerson,
  sessionNotificationConversation,
} from "../../main/agent-runtime/AgentRuntimeSessionNotifications";
import { CodexApplicationEventHub } from "../../main/codex-application/CodexApplicationEventHub";
import { ProjectWorkspace } from "../../main/project-application/ProjectWorkspace";
import { makeSessionReader } from "../RuntimeNotificationSessions";
import { UserPresence } from "../UserPresence";

type ChatWait = components["schemas"]["ChatWait"];

/**
 * A wake that cannot reach its chat leaves nothing to carry the chat on, so the chat comes back to
 * its person the way a failed Run does: raised in their chat list, unread unless they have it in
 * view, and told on their desktop and phones. Core already makes its Page's Turn Stalled for the
 * Page's Owner.
 */
export class StrandedWakes extends Context.Service<
  StrandedWakes,
  { readonly handBack: (wait: ChatWait) => Effect.Effect<void, unknown> }
>()("nodex/host/StrandedWakes") {}

export const make = Effect.gen(function* () {
  const projects = yield* ProjectWorkspace;
  const presence = yield* UserPresence;
  const events = yield* CodexApplicationEventHub;
  const readSession = yield* makeSessionReader;
  const ports = {
    isSeen: (chat: { readonly rootThreadId: string; readonly sessionId: string }) =>
      presence.isSeen({ conversationId: chat.rootThreadId, sessionId: chat.sessionId }),
    recordAttention: projects.recordProjectSessionAttention,
  };

  const handBack = Effect.fn("StrandedWakes.handBack")(function* (wait: ChatWait) {
    const rootThreadId = wait.execution_ref?.thread_id;
    if (!rootThreadId) return;
    const session = yield* readSession(wait.session_id);
    if (!session || session.archived) return;
    const chat = { sessionId: wait.session_id, rootThreadId, session };
    yield* returnToPerson(ports, chat, {
      askedAt: yield* Clock.currentTimeMillis,
      fromSideChat: false,
    });
    const { conversation, opens } = sessionNotificationConversation(
      chat.sessionId,
      rootThreadId,
      session,
    );
    if (!opens) return;
    events.publish({
      kind: "threadNotification",
      value: {
        type: "wake-failed",
        hostId: DEFAULT_CODEX_HOST_ID,
        conversation,
        waitId: wait.id,
        condition: wait.condition.kind,
        label: wait.label,
      },
    });
  });

  return { handBack };
});

export const live = Layer.effect(StrandedWakes, make);
