import { z } from "zod";
import type { BrowserWebContentsLike } from "../platform/electron/BrowserElectronPlatform";
import { untilAborted } from "./until-aborted";

type BrowserDebugger = NonNullable<BrowserWebContentsLike["debugger"]>;

const SessionSchema = z.object({ sessionId: z.string() });
const AttachedSchema = SessionSchema.extend({
  targetInfo: z.object({ targetId: z.string(), type: z.string() }),
});

interface FrameSession {
  readonly targetId: string;
  readonly closing: AbortController;
}

/**
 * The debugger sessions of a page's frames whose documents have a process of their own.
 *
 * A button can close the frame that it is in, as in many consent forms. Chromium then leaves the
 * commands in that frame without an answer, so they fail here as soon as its session has ended.
 */
export class BrowserUseFrameSessions {
  private readonly sessions = new Map<string, FrameSession>();

  constructor(private readonly port: BrowserDebugger) {}

  sessionOf(targetId: string): string | undefined {
    return [...this.sessions].findLast(([, session]) => session.targetId === targetId)?.[0];
  }

  targetOf(sessionId: string | undefined): string | undefined {
    return sessionId === undefined ? undefined : this.sessions.get(sessionId)?.targetId;
  }

  async open(targetId: string): Promise<string> {
    const known = this.sessionOf(targetId);
    if (known) return known;
    const { sessionId } = SessionSchema.parse(
      await this.port.sendCommand("Target.attachToTarget", { flatten: true, targetId }),
    );
    this.remember(sessionId, targetId);
    return sessionId;
  }

  async close(targetId: string): Promise<void> {
    const sessionId = this.sessionOf(targetId);
    if (!sessionId) return;
    try {
      await this.port.sendCommand("Target.detachFromTarget", { sessionId });
    } finally {
      this.forget(sessionId);
    }
  }

  /** Sends a command to the page, or to the frame that a session is for. */
  async send(
    method: string,
    params: Record<string, unknown> | undefined,
    sessionId?: string,
  ): Promise<unknown> {
    const session = sessionId === undefined ? undefined : this.sessions.get(sessionId);
    const answer = this.port.sendCommand(method, params, sessionId);
    return await (session ? untilAborted(answer, session.closing.signal) : answer);
  }

  /** Learns from what the debugger reports which sessions there are. */
  heed(method: string, params: unknown): void {
    if (method === "Target.attachedToTarget") {
      const attached = AttachedSchema.safeParse(params).data;
      if (!attached) return;
      const { sessionId, targetInfo } = attached;
      this.remember(sessionId, targetInfo.targetId);
      if (targetInfo.type !== "iframe") return;
      // The client works in a page as if it had the keyboard. A frame with a process of its own does
      // not learn that from the page around it.
      void this.send("Emulation.setFocusEmulationEnabled", { enabled: true }, sessionId).catch(
        () => undefined,
      );
    } else if (method === "Target.detachedFromTarget") {
      const detached = SessionSchema.safeParse(params).data;
      if (detached) this.forget(detached.sessionId);
    }
  }

  /** Chromium reports a session, and also answers the command that opened it. */
  private remember(sessionId: string, targetId: string): void {
    if (this.sessions.has(sessionId)) return;
    this.sessions.set(sessionId, { targetId, closing: new AbortController() });
  }

  private forget(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    this.sessions.delete(sessionId);
    // As Chromium says it of a frame that shares the process of its page.
    session?.closing.abort(new Error("Cannot find context with specified id: its frame closed"));
  }
}
