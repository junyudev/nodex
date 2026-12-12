import type { components } from "@nodex/core-protocol";
import type { DeepCoreModule } from "./common";

type SuccessfulPayload<Response> = Response extends {
  readonly status: "ok";
  readonly payload: infer Payload;
}
  ? Payload
  : never;

// Runtime contracts come directly from Core; product projections own their camelCase view models.
export type AutomationExecutionKind = components["schemas"]["AutomationExecutionKind"];
export type AutomationStatus = components["schemas"]["AutomationStatus"];
export type AutomationExecutionEnvironment =
  components["schemas"]["AutomationExecutionEnvironment"];
export type AutomationInput = components["schemas"]["AutomationInput"];
export type Automation = components["schemas"]["Automation"];
export type AutomationLeaseStatus = components["schemas"]["AutomationLeaseStatus"];
export type AutomationLease = components["schemas"]["AutomationLease"];
export type AutomationFailure = components["schemas"]["AutomationFailure"];
export type AutomationFailureStage = components["schemas"]["AutomationFailureStage"];
export type AutomationFailureCode = components["schemas"]["AutomationFailureCode"];
export type AutomationNotificationPolicy = components["schemas"]["AutomationNotificationPolicy"];
export type AutomationTriggerKind = components["schemas"]["AutomationTriggerKind"];
export type AutomationRunState = components["schemas"]["AutomationRunState"];
export type AutomationRun = components["schemas"]["AutomationRun"];
export type AutomationOccurrence = components["schemas"]["AutomationOccurrence"];
export type AutomationOccurrenceRun = components["schemas"]["AutomationOccurrenceRun"];
export type AutomationOccurrenceOutcome = components["schemas"]["AutomationOccurrenceOutcome"];
export type AutomationUnreadRun = components["schemas"]["AutomationUnreadRun"];
export type AutomationAttention = components["schemas"]["AutomationAttention"];
export type AutomationProblemSummary = components["schemas"]["AutomationProblemSummary"];
export type AutomationProblemOpened = components["schemas"]["AutomationProblemOpened"];
export type AutomationRunBulkResult = components["schemas"]["AutomationRunBulkResult"];
export type AutomationRead = AutomationModuleReadRequest["read"];
export type AutomationReadValue = SuccessfulPayload<AutomationModuleReadResult>["value"];
export type AutomationIntent = components["schemas"]["AutomationIntent"];
export type AutomationCommitValue = SuccessfulPayload<AutomationModuleApplyResult>["outcome"];
export type AutomationReceipt = SuccessfulPayload<AutomationModuleApplyResult>["receipt"];
export type AutomationEvent = components["schemas"]["AutomationEvent"];
export type AutomationModuleReadRequest = components["schemas"]["AutomationReadRequest"];
export type AutomationModuleReadResult = components["schemas"]["AutomationReadResponse"];
export type AutomationModuleApplyRequest = components["schemas"]["AutomationApplyRequest"];
export type AutomationModuleApplyResult = components["schemas"]["AutomationApplyResponse"];
export type AutomationModule = DeepCoreModule<
  AutomationModuleReadRequest,
  AutomationModuleReadResult,
  AutomationModuleApplyRequest,
  AutomationModuleApplyResult
>;
