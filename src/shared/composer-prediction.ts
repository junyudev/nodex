import type { ReasoningEffort } from "@nodex/codex-app-server-protocol";

export interface CodexComposerPredictionInput {
  readonly hostId: string;
  readonly threadId: string;
  readonly latestTurnId: string | null;
  readonly nativeSuggestion?: boolean;
  readonly generationTrigger: "live" | "catch-up";
}
/** Ephemeral inference output; it never replaces accepted composer or conversation content. */
export interface ComposerPredictionResult {
  readonly id: string;
  readonly text: string | null;
  readonly sourceTurnId: string | null;
  readonly generationTrigger: CodexComposerPredictionInput["generationTrigger"];
  readonly model: string;
}
export interface NativeComposerPrediction extends ComposerPredictionResult {
  readonly text: string;
  readonly sourceTurnId: string;
  readonly generationTrigger: "live";
}
export interface CodexComposerPredictionResult extends ComposerPredictionResult {
  readonly requestedAt: string;
  readonly predictionTurnId: string;
  readonly reasoningEffort: ReasoningEffort | null;
  readonly serviceTier: string | null;
  readonly parentReasoningEffort: ReasoningEffort | null;
  readonly configuredReasoningEffort: ReasoningEffort | null;
  readonly promptVersion: string;
  readonly totalDurationMs: number;
  readonly inputTokens: number | null;
  readonly cachedInputTokens: number | null;
}

export interface ComposerPredictionDismissal {
  readonly hostId: string;
  readonly threadId: string;
  readonly sourceTurnId: string;
}
export type CodexComposerPredictionClearInput =
  | { readonly hostId?: undefined; readonly threadId?: undefined }
  | { readonly hostId: string; readonly threadId?: string };

export interface CodexComposerPredictionAvailability {
  readonly componentUnavailableReason?: import("./app-components").CodexComponentUnavailableReason;
  readonly enabled: boolean;
  readonly source: "default" | "environment" | null;
  readonly scope: string;
}
