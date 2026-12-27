import { z } from "zod";
import type { RuntimeMode } from "../agent-runtime-api";

/**
 * The modes a chat can run in. They stand apart from the chat requests that carry them because
 * Settings reads them before the first window, which must not load every request's schema.
 */
export const AgentRuntimeModeSchema = z.enum([
  "approval-required",
  "auto",
  "full-access",
]) satisfies z.ZodType<RuntimeMode>;
export const AgentRuntimeInteractionModeSchema = z.enum(["default", "plan"]);
