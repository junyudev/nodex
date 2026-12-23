import type { components } from "@nodex/core-protocol";
import {
  NotificationIntentPresentation,
  make as makeIntents,
  live as intentDelivery,
} from "../../host/NotificationIntents";
import { getMainIntl } from "../i18n/main-intl";
import { CoreAuthority } from "../core-runtime/CoreAuthority";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { sessionNavigationPath } from "../../shared/codex-thread-notification";
import type { MiniTurnRef } from "../../shared/mini";
import { DEFAULT_CODEX_HOST_ID } from "../../shared/codex-host";
import type { DesktopNotificationPayload, ThreadNotificationTurnMode } from "../../shared/types";
import { CodexRendererPresentationRegistry } from "../codex-application/CodexRendererPresentationRegistry";
import { ApplicationSettings } from "../settings/ApplicationSettings";
import { MiniRuntime } from "../mini/MiniRuntime";
import { WorkbenchNotificationDelivery } from "./WorkbenchNotificationDelivery";

export const turnNotification = (
  input: {
    spaceId: string;
    memberId: string;
    pageId: string;
    episode: string;
    title: string;
    body: string;
    blocking: boolean;
  },
  mode: ThreadNotificationTurnMode,
  requestEnabled: boolean,
  presence: {
    readonly miniTurns?: readonly MiniTurnRef[];
    /** A Nodex window is focused. */
    foreground: boolean;
    /** The Turn's chat is in front of the person in a focused window. */
    seen: boolean;
  },
): DesktopNotificationPayload | null => {
  if (
    presence.miniTurns?.some(
      ({ pageId, episode }) => pageId === input.pageId && episode === input.episode,
    )
  )
    return null;
  if (
    input.blocking
      ? !requestEnabled || presence.seen
      : mode === "off" ||
        (mode === "background" && presence.foreground) ||
        (mode === "unseen" && presence.seen)
  )
    return null;
  return {
    id: JSON.stringify(["turn", input.spaceId, input.memberId, input.pageId, input.episode]),
    kind: "nodex",
    title: input.title,
    body: input.body,
    actions: [
      {
        id: "open",
        title: getMainIntl().formatMessage({
          id: "main.notification.inbox.open",
          defaultMessage: "Open",
        }),
        actionType: "open",
      },
    ],
  };
};
const makePresentation = (restingTurns: () => readonly MiniTurnRef[]) =>
  Effect.gen(function* () {
    const spaceId = (yield* CoreAuthority).identity.libraryId;
    const settings = yield* ApplicationSettings;
    const presentation = yield* CodexRendererPresentationRegistry;
    const delivery = yield* WorkbenchNotificationDelivery;
    /**
     * A Turn that waits on a chat is that chat's news: it opens the chat, in the window already
     * showing it, and leaves once the chat is seen. Its Inbox row is where the rest open.
     */
    const show = (
      payload: DesktopNotificationPayload,
      entry: { readonly pageId: string; readonly turnEpisode?: string },
      chat?: components["schemas"]["ProjectWorkspaceInboxChat"] | null,
    ) => {
      const conversation = chat?.thread_id
        ? {
            conversationId: chat.thread_id,
            navigationPath: sessionNavigationPath(chat.session_id, chat.thread_id),
          }
        : null;
      delivery.show({ ...payload, ...conversation }, spaceId, (action) =>
        action.actionType === "open"
          ? {
              ...action,
              hostId: DEFAULT_CODEX_HOST_ID,
              conversationId: null,
              navigationPath: null,
              ...conversation,
              activateTabId: null,
              requestId: null,
              inboxEntry: { ...entry, scope: { kind: "all" } },
            }
          : null,
      );
    };
    return NotificationIntentPresentation.of({
      publishSnooze: (intent) =>
        Effect.gen(function* () {
          const { notifications: preferences } = yield* settings.snapshot().pipe(Effect.orDie);
          const payload = turnNotification(
            {
              spaceId,
              memberId: intent.member_id,
              pageId: intent.page_id,
              episode: intent.id,
              title: intent.title,
              body: getMainIntl().formatMessage({
                id: "main.notification.inbox.returned",
                defaultMessage: "Back in your Inbox",
              }),
              blocking: false,
            },
            preferences.turnMode,
            preferences.questionsEnabled,
            // A Page returning to the Inbox has no chat that could already be in view.
            { foreground: presentation.hasForegroundClient(), seen: false },
          );
          if (payload) yield* Effect.sync(() => show(payload, { pageId: intent.page_id }));
        }),
      available: Effect.succeed(true),
      publish: (intent, row) =>
        Effect.gen(function* () {
          const preferences = (yield* settings.snapshot().pipe(Effect.orDie)).notifications;
          const chat = row.turn?.active_chat;
          const payload = turnNotification(
            {
              spaceId,
              memberId: intent.member_id,
              pageId: intent.page_id,
              episode: intent.episode,
              title: row.title,
              body: row.body,
              blocking:
                row.turn?.turn.reason === "question" || row.turn?.turn.reason === "approval",
            },
            preferences.turnMode,
            preferences.questionsEnabled,
            {
              foreground: presentation.hasForegroundClient(),
              seen: presentation.isPresentedInForeground(chat?.thread_id ?? ""),
              miniTurns: restingTurns(),
            },
          );
          if (payload)
            yield* Effect.sync(() =>
              show(payload, { pageId: intent.page_id, turnEpisode: intent.episode }, chat),
            );
        }),
    });
  });

/** Mini shows the personal Space's work. Team Space Turns keep their own desktop delivery. */
export const presentation = Layer.effect(
  NotificationIntentPresentation,
  Effect.flatMap(MiniRuntime, (mini) => makePresentation(() => mini.restingCoverage().turns)),
);

const teamPresentation = Layer.effect(
  NotificationIntentPresentation,
  makePresentation(() => []),
);

/** Composes shared intent delivery with the Desktop presentation policy. */
export const make = makeIntents.pipe(Effect.provide(teamPresentation));

/** Desktop consumers deliver this Member’s intents through the OS presentation port. */
export const live = intentDelivery.pipe(Layer.provide(teamPresentation));
