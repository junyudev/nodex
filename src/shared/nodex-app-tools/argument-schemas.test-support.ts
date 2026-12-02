import { followThreadSchema, replyToOriginSchema } from "./work-schema";
import { cancelWaitSchema, waitForSchema } from "./wait-schema";
import { sessionControlSchemas } from "./session-control-schemas";
import { sessionQuestionSchema } from "./session-question-schema";
import { z } from "zod";
import { appContentToolContracts } from "./content-catalog";
import { accountSchemas } from "./account-schemas";
import { automationSchema } from "./automation-schema";
import { inboxDecideSchema, inboxReadSchema, sendToInboxSchema } from "./inbox-schema";
import {
  InboxSuggestionOutput,
  answerInboxQuestionSchema,
  automationAssessmentReadSchema,
  automationAssessmentSubmitSchema,
} from "./decision-run-schemas";
import { reportWorkSchema, startWorkSchema, handBackMessageSchema } from "./work-schema";
import { uninstallPluginSchema } from "./plugin-schema";
import { usageHistorySchema, usageHistoryTool } from "./usage-history-schema";
import { modsSchema } from "./mod-schema";
import { describeContentSchemaInput, sqlQuerySchema } from "./query-schemas";
import { sessionForkSchema } from "./session-fork-schema";
import { sessionHandoffSchema, handoffStatusSchema } from "./session-handoff-schemas";
import { createSessionSchema } from "./session-launch-schema";
import { sessionMergeSchema } from "./session-merge-schema";
import { sessionMessageSchema } from "./session-message-schema";
import { sessionObservationSchemas } from "./session-observation-schemas";
import { sessionPresentationSchemas } from "./session-presentation-schemas";
import { sessionSchemas } from "./session-schemas";
import { sidebarSchemas } from "./sidebar-schemas";
import { readSessionTerminalSchema } from "./terminal-schema";
import { workbenchControlSchemas } from "./workbench-control-schemas";
import { workbenchObservationSchemas } from "./workbench-observation-schemas";

import { emptyAppToolArguments } from "./empty-arguments";

/** The complete hosted catalog's executable argument contracts, including semantic content tools. */
export const appToolArgumentSchemas: Readonly<Record<string, z.ZodType>> = {
  ...Object.fromEntries(
    Object.entries(appContentToolContracts).map(([name, contract]) => [name, contract.inputSchema]),
  ),
  ...accountSchemas,
  ...sessionControlSchemas,
  ...sessionObservationSchemas,
  ...sessionPresentationSchemas,
  ...sessionSchemas,
  ...sidebarSchemas,
  ...workbenchControlSchemas,
  ...workbenchObservationSchemas,
  automations_update: automationSchema,
  send_to_inbox: sendToInboxSchema,
  inbox_read: inboxReadSchema,
  inbox_decide: inboxDecideSchema,
  inbox_suggest: InboxSuggestionOutput,
  automation_assessment_read: automationAssessmentReadSchema,
  automation_assessment_submit: automationAssessmentSubmitSchema,
  answer_inbox_question: answerInboxQuestionSchema,
  follow_thread: followThreadSchema,
  wait_for: waitForSchema,
  cancel_wait: cancelWaitSchema,
  reply_to_origin: replyToOriginSchema,
  report_work: reportWorkSchema,
  hand_back_message: handBackMessageSchema,
  start_work: startWorkSchema,
  uninstall_plugin: uninstallPluginSchema,
  mods: modsSchema,
  [usageHistoryTool.name]: usageHistorySchema,
  query_content: sqlQuerySchema,
  describe_content_schema: describeContentSchemaInput,
  fork_session: sessionForkSchema,
  handoff_session: sessionHandoffSchema,
  get_handoff_status: handoffStatusSchema,
  create_session: createSessionSchema,
  merge_session_back: sessionMergeSchema,
  send_message_to_session: sessionMessageSchema,
  session_question: sessionQuestionSchema,
  read_session_terminal: readSessionTerminalSchema,
  load_workspace_dependencies: emptyAppToolArguments,
  list_projects: emptyAppToolArguments,
  get_app_capabilities: emptyAppToolArguments,
};
