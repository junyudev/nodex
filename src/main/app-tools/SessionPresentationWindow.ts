import * as Effect from "effect/Effect";
import type { WorkbenchWindowReference } from "../../shared/nodex-app-tools/workbench";
import { makeWorkbenchSceneKey } from "../../shared/workbench-scene";
import { CodexTurnPresentation } from "../../host/TurnPresentation";
import type { AppToolCallingSession } from "./AppToolCallingSession";
import type { WorkbenchAgentBridge } from "./WorkbenchAgentBridge";

const SHOWS_SESSION = 2;
const HAS_SHOWN_SESSION = 1;
const NEVER_SHOWN_SESSION = 0;

const sameWindow = (left: WorkbenchWindowReference, right: WorkbenchWindowReference) =>
  left.windowSessionId === right.windowSessionId &&
  left.rendererGeneration === right.rendererGeneration;

export const make = Effect.fnUntraced(function* (bridge: WorkbenchAgentBridge["Service"]) {
  const presentation = yield* Effect.serviceOption(CodexTurnPresentation);
  /**
   * Chooses a window for a presentation no live submission window anchored, such as a Turn that
   * continues after a restart. Windows are ranked by their relation to the Session; focus only breaks
   * ties, so a window already showing the Session is never passed over for a focused one.
   */
  const rankWindows = Effect.fn("SessionPresentationWindow.rank")(function* (
    sessionId: string,
  ): Effect.fn.Return<WorkbenchWindowReference | null> {
    const windows = bridge.registered();
    if (windows.length < 2) return windows[0] ?? null;
    const sessionKey = makeWorkbenchSceneKey({ kind: "session", sessionId });
    const ranked = yield* Effect.forEach(
      windows,
      (window) =>
        bridge.request(window, { kind: "discover", sessionId }).pipe(
          Effect.map(({ selectedSceneOwner, sceneOwners }) => {
            const selected = selectedSceneOwner && makeWorkbenchSceneKey(selectedSceneOwner);
            if (
              selected === sessionKey ||
              sceneOwners.some((owner) => makeWorkbenchSceneKey(owner) === selected)
            )
              return { window, rank: SHOWS_SESSION };
            return {
              window,
              rank: sceneOwners.length > 0 ? HAS_SHOWN_SESSION : NEVER_SHOWN_SESSION,
            };
          }),
          // A window that cannot answer in time cannot be relied on to present the tab either.
          Effect.catch(() => Effect.succeed(null)),
        ),
      { concurrency: "unbounded" },
    );
    const answered = ranked.filter((entry) => entry !== null);
    const best = Math.max(...answered.map((entry) => entry.rank));
    const candidates = answered.filter((entry) => entry.rank === best).map((entry) => entry.window);
    const focused = bridge.lastFocused();
    return (
      candidates.find((window) => focused !== null && sameWindow(window, focused)) ??
      candidates[0] ??
      null
    );
  });

  return Effect.fn("SessionPresentationWindow.select")(function* (
    sessionId: string,
    caller: Pick<AppToolCallingSession, "threadId" | "runId"> | null,
    options: { window?: WorkbenchWindowReference; allowFallback: boolean },
  ) {
    const anchor =
      presentation._tag === "Some" && caller?.runId != null
        ? presentation.value.read(caller.threadId, caller.runId)
        : null;
    const requestedWindow = options.window ?? anchor;
    const current = requestedWindow
      ? bridge.registered().find((candidate) => sameWindow(candidate, requestedWindow))
      : null;
    const window = current ?? (options.allowFallback ? yield* rankWindows(sessionId) : null);
    return { window, requestedWindow };
  });
});

export const observeSessionScene = Effect.fn("SessionPresentationWindow.observe")(function* (
  bridge: WorkbenchAgentBridge["Service"],
  window: WorkbenchWindowReference,
  sessionId: string,
) {
  const sceneOwner = { kind: "session" as const, sessionId };
  const { observation } = yield* bridge.request(window, { kind: "observe", sceneOwner });
  const { presentationRevision, selectedSceneOwner } =
    observation ?? (yield* bridge.request(window, { kind: "discover", sessionId }));
  return { sceneOwner, observation, presentationRevision, selectedSceneOwner };
});
