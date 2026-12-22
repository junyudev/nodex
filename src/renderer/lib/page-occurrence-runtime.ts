import type { PageOccurrenceActionInput, PageOccurrenceCompleteInput } from "../../shared/types";
import { defineRendererCommand, invokePlainCommand } from "./renderer-command";

const occurrenceCommandDefinitions = {
  complete: defineRendererCommand({
    key: "page.occurrence.complete",
    channel: "page:occurrence:complete",
    authority: "core",
    owner: "PageOccurrences",
    protocol: { kind: "pending_operation" },
  }),
  skip: defineRendererCommand({
    key: "page.occurrence.skip",
    channel: "page:occurrence:skip",
    authority: "core",
    owner: "PageOccurrences",
    protocol: { kind: "pending_operation" },
  }),
} as const;

const { complete: completeOccurrenceCommand, skip: skipOccurrenceCommand } =
  occurrenceCommandDefinitions;

export async function completePageOccurrence(
  projectId: string | null,
  input: PageOccurrenceCompleteInput,
  sessionId?: string,
) {
  return await invokePlainCommand(completeOccurrenceCommand, projectId, input, sessionId);
}

export async function skipPageOccurrence(
  projectId: string | null,
  input: PageOccurrenceActionInput,
  sessionId?: string,
) {
  return await invokePlainCommand(skipOccurrenceCommand, projectId, input, sessionId);
}
