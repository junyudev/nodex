import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";
import type {
  ThreadRealtimeStartParams, ThreadRealtimeStartResponse,
  ThreadRealtimeStopParams, ThreadRealtimeStopResponse,
  ThreadRealtimeAppendTextParams, ThreadRealtimeAppendTextResponse,
  ThreadRealtimeAppendSpeechParams, ThreadRealtimeAppendSpeechResponse,
  ThreadInjectItemsParams, ThreadInjectItemsResponse,
  ThreadResumeParams, ThreadResumeResponse, ThreadForkParams, ThreadForkResponse,
  TurnStartParams, TurnStartResponse, TurnInterruptParams, TurnInterruptResponse,
  ThreadUnsubscribeParams, ThreadUnsubscribeResponse, ExperimentalFeatureListParams, ExperimentalFeatureListResponse,
  ThreadReadParams, ThreadReadResponse,
  ThreadTimelineListParams, ThreadTimelineListResponse,
  ThreadBackgroundTerminalsCleanParams, ThreadBackgroundTerminalsCleanResponse,
  ThreadBackgroundTerminalsTerminateParams, ThreadBackgroundTerminalsTerminateResponse,
} from "@nodex/codex-app-server-protocol/v2";
import type {
  InlineThreadItemsListParams, InlineThreadItemsListResponse,
  InlineThreadTurnsListParams, InlineThreadTurnsListResponse,
} from "@nodex/codex-app-server-protocol/inline-history";
import type { ProviderAdapterV2Error } from "./ProviderAdapter.ts";

/** Finite native capabilities on the Session's existing client; never a transport RPC. */
export interface CodexNativeMethods {
  "thread/read": [ThreadReadParams, ThreadReadResponse];
  "thread/turns/list": [InlineThreadTurnsListParams, InlineThreadTurnsListResponse];
  "thread/items/list": [InlineThreadItemsListParams, InlineThreadItemsListResponse];
  "thread/timeline/list": [ThreadTimelineListParams, ThreadTimelineListResponse];
  "thread/backgroundTerminals/clean": [ThreadBackgroundTerminalsCleanParams, ThreadBackgroundTerminalsCleanResponse];
  "thread/backgroundTerminals/terminate": [ThreadBackgroundTerminalsTerminateParams, ThreadBackgroundTerminalsTerminateResponse];
  "thread/realtime/start": [ThreadRealtimeStartParams, ThreadRealtimeStartResponse];
  "thread/realtime/stop": [ThreadRealtimeStopParams, ThreadRealtimeStopResponse];
  "thread/realtime/appendText": [ThreadRealtimeAppendTextParams, ThreadRealtimeAppendTextResponse];
  "thread/realtime/appendSpeech": [ThreadRealtimeAppendSpeechParams, ThreadRealtimeAppendSpeechResponse];
  "experimentalFeature/list": [ExperimentalFeatureListParams, ExperimentalFeatureListResponse];
  "thread/inject_items": [ThreadInjectItemsParams, ThreadInjectItemsResponse];
  "thread/resume": [ThreadResumeParams, ThreadResumeResponse];
  "thread/fork": [ThreadForkParams, ThreadForkResponse];
  "turn/start": [TurnStartParams, TurnStartResponse];
  "turn/interrupt": [TurnInterruptParams, TurnInterruptResponse];
  "thread/unsubscribe": [ThreadUnsubscribeParams, ThreadUnsubscribeResponse];
}
/** A reply over the transport's frame limit fails only its request, so a paged read can ask for less. */
export const CODEX_RESPONSE_TOO_LARGE = "codex_response_too_large";
export const isCodexResponseTooLarge = (error: ProviderAdapterV2Error): boolean =>
  error._tag === "ProviderAdapterProtocolError" && error.reason === CODEX_RESPONSE_TOO_LARGE;
export interface CodexNativeNotification { readonly method: string; readonly params?: unknown }
export interface CodexNativeInteraction {
  readonly initialize: Effect.Effect<{ readonly userAgent: string }, ProviderAdapterV2Error>;
  readonly request: <M extends keyof CodexNativeMethods>(method: M, params: CodexNativeMethods[M][0]) => Effect.Effect<CodexNativeMethods[M][1], ProviderAdapterV2Error>;
  readonly notifications: Stream.Stream<CodexNativeNotification, ProviderAdapterV2Error>;
  /** Emitted only after the Adapter has retained this exact unknown root Turn's early frames. */
  readonly inputs: Stream.Stream<{ readonly nativeThreadId: string; readonly nativeTurnId: string; readonly text: string }>;
  readonly retain: (nativeThreadId: string) => Effect.Effect<Effect.Effect<void>>;
  /** Hidden helpers never enter product history or native-origin Turn adoption. */
  readonly hasPendingTurn: (nativeThreadId: string, nativeTurnId: string) => Effect.Effect<boolean>;
  readonly cancelPendingTurn: (nativeThreadId: string, nativeTurnId: string) => Effect.Effect<void, ProviderAdapterV2Error>;
  readonly voice: (nativeThreadId: string, active: boolean) => Effect.Effect<void>;
  readonly helper: (nativeThreadId: string, active: boolean) => Effect.Effect<void>;
}
