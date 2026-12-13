import type { AppRuntimeCapabilities } from "./runtime-capabilities";
import type { SpaceConnectionSummary } from "./space-connection";
import type { DiagnosticsSettings } from "./types";
import type { WindowSessionRecord } from "./window-session";

export const APP_INITIALIZATION_STEP_CHANNEL = "app:init-step";
export const APP_RESTART_CHANNEL = "app:restart";

export const RENDERER_INITIALIZATION_PHASES = [
  "native",
  "modules",
  "diagnostics",
  "mount",
] as const;

export type RendererInitializationPhase = (typeof RENDERER_INITIALIZATION_PHASES)[number];

export interface RendererInitializationReport {
  readonly durationMs: number;
  readonly outcome: "ready" | "failed";
  readonly timingsMs?: Partial<Record<RendererInitializationPhase, number>>;
}

/**
 * Why Nodex could not open, when the person can act on it. `background-agents-busy`: Agents
 * working in the background did not hand the Profile back in time. `profile-owned-elsewhere`:
 * another process runs this Profile's Agents.
 */
export const APP_STARTUP_FAILURE_REASONS = [
  "background-agents-busy",
  "profile-owned-elsewhere",
] as const;
export type AppStartupFailureReason = (typeof APP_STARTUP_FAILURE_REASONS)[number];

export type AppInitializationStep =
  | { phase: "opening" }
  /** Agents working in the background are handing the Profile back to Nodex. */
  | { phase: "taking_over" }
  | {
      completed?: number;
      fromVersion: number;
      phase: "migrating";
      toVersion: number;
      total?: number;
    }
  | { phase: "opening_workspace" }
  | { phase: "done" }
  | { phase: "failed"; reason?: AppStartupFailureReason };

/**
 * Returned after global initialization and any Window Session activation gate. The renderer
 * binds its Space and, for a primary window, its Window Session from this startup snapshot.
 */
interface AppRendererBootstrapBase {
  /** The Space this renderer document belongs to for its whole lifetime. */
  readonly space: SpaceConnectionSummary;
  readonly runtimeCapabilities: AppRuntimeCapabilities;
  /** Null when the Profile's diagnostics settings could not be read; diagnostics stay off. */
  readonly diagnostics: DiagnosticsSettings | null;
}

export type AutomaticRestartCause = "service" | "protocol" | "runtime";

/** Content-free facts about the failure after which Nodex restarted itself. */
export interface AutomaticRestartNotice {
  readonly incidentId: string;
  readonly occurredAt: string;
  readonly cause: AutomaticRestartCause;
}

export interface WindowBootstrap extends AppRendererBootstrapBase {
  readonly kind: "window-session";
  readonly windowSession: WindowSessionRecord;
  /** Present for the first window after Nodex restarted itself; explained once, then gone. */
  readonly automaticRestart: AutomaticRestartNotice | null;
}

export interface MiniBootstrap extends AppRendererBootstrapBase {
  readonly kind: "mini";
}

export type AppRendererBootstrap = WindowBootstrap | MiniBootstrap;

/** Profile-local diagnostic locator; available before Core initialization. */
export interface AppStartupFailureEvidence {
  readonly incidentId: string;
  readonly recordPath: string | null;
}
