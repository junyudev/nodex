import { queryOptions } from "@tanstack/react-query";
import type {
  CodexVisualizationReadInput,
  CodexVisualizationReadResult,
  ReplyHtmlCopyInput,
} from "../../shared/types";
import { defineRendererCommand, invokePlainCommand, invokeRendererQuery } from "./renderer-command";
import type { InlineVisualizationVariant } from "./inline-visualization/inline-visualization-presentation";

const copyReplyHtmlCommand = defineRendererCommand({
  key: "reply_html.page",
  channel: "codex:visualization:page",
  authority: "external",
  owner: "ReplyHtmlCopies",
  protocol: { kind: "returned_value" },
});

/** A reply's view as a page that opens anywhere. */
export const readReplyHtmlPage = (input: ReplyHtmlCopyInput) =>
  invokePlainCommand(copyReplyHtmlCommand, input);

export function codexVisualizationQueryOptions(
  input: CodexVisualizationReadInput,
  /** What the read belongs to; the file is read again whenever this changes. */
  revision: readonly (string | number | null)[],
  variant: InlineVisualizationVariant = "inline",
) {
  return queryOptions({
    queryKey: ["codex-visualization", input, revision] as const,
    queryFn: () => invokeRendererQuery("codex:visualization:read", input),
    retry: false,
    staleTime: Infinity,
    // The version on show stays until the next one is read.
    placeholderData: (shown: CodexVisualizationReadResult | undefined, previous) => {
      const from = previous?.queryKey[1];
      return from?.file === input.file &&
        from.sourceThreadId === input.sourceThreadId &&
        from.hostId === input.hostId
        ? shown
        : undefined;
    },
    gcTime: variant === "live" ? 0 : 15_000,
  });
}
