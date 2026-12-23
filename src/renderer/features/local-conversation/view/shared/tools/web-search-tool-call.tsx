import { useIntl, type IntlShape } from "@/lib/i18n";
import type { CodexTranscriptEntry } from "../../../../../lib/types";
import { isCodexWebSearchActivityInProgress } from "../../../../../../shared/codex-web-search";
import { describeWebSearchAction } from "../../../../../../shared/tool-activity/web-search-display";
import { CodexShimmerText } from "../codex-shimmer-text";
import { asRecord, getString } from "../../../../../../shared/tool-activity/tool-call-utils";
import { ToolActivityIcon, resolveWebSearchIcon } from "./tool-call-icons";
import {
  ThreadActivityDetails,
  ThreadActivityDisclosureRegion,
  ThreadActivityShell,
  ThreadRichActivityHeader,
  useThreadActivityDisclosureState,
} from "./tool-primitives";
import { WebSourceList } from "./web-source-list";

interface WebSearchToolCallProps {
  item: CodexTranscriptEntry;
}

function extractFallbackQuery(item: CodexTranscriptEntry): string {
  const args = asRecord(item.toolCall?.args);
  const explicitQuery = getString(args, "query")?.trim();
  if (explicitQuery && explicitQuery.length > 0) return explicitQuery;

  const rawItem = asRecord(item.rawItem);
  const rawQuery = getString(rawItem, "query")?.trim();
  if (rawQuery && rawQuery.length > 0) return rawQuery;

  return "";
}

function extractAction(item: CodexTranscriptEntry): unknown {
  const rawItem = asRecord(item.rawItem);
  if (Object.prototype.hasOwnProperty.call(rawItem ?? {}, "action")) {
    return rawItem?.action;
  }

  return item.toolCall?.result;
}

export function getWebSearchSummaryDetail(intl: IntlShape, item: CodexTranscriptEntry): string {
  return describeWebSearchAction(intl, extractAction(item), extractFallbackQuery(item)).trim();
}

export function WebSearchToolCall({ item }: WebSearchToolCallProps) {
  const intl = useIntl();
  const completed = !isCodexWebSearchActivityInProgress(item);
  const summaryVerb = completed
    ? intl.formatMessage({
        id: "conversation.webSearchToolCall.searchedWeb",
        defaultMessage: "Searched the web",
      })
    : intl.formatMessage({
        id: "conversation.webSearchToolCall.searchingWeb",
        defaultMessage: "Searching the web",
      });
  const summaryDetail = getWebSearchSummaryDetail(intl, item);
  const summary = (
    <CodexShimmerText active={!completed} className="text-size-chat min-w-0 truncate">
      <span className="text-token-conversation-summary-leading group-hover:text-token-foreground">
        {summaryVerb}
      </span>
      {summaryDetail.length > 0 ? (
        <span className="text-token-conversation-summary-trailing group-hover:text-token-foreground">
          {intl.formatMessage(
            { id: "conversation.webSearchToolCall.searchDetail", defaultMessage: " for {detail}" },
            { detail: summaryDetail },
          )}
        </span>
      ) : null}
    </CodexShimmerText>
  );

  const sources = item.webSearch?.sources ?? [];
  const { disclosure, expanded } = useThreadActivityDisclosureState({
    canExpand: sources.length > 0,
    isRunning: false,
  });

  return (
    <ThreadActivityShell
      header={
        <ThreadRichActivityHeader
          disclosure={disclosure}
          icon={<ToolActivityIcon descriptor={resolveWebSearchIcon()} />}
          summary={summary}
          testId="web-search-tool-call"
        />
      }
      body={
        sources.length > 0 ? (
          <ThreadActivityDisclosureRegion expanded={expanded} testId="web-search-tool-call-body">
            <ThreadActivityDetails>
              <WebSourceList sources={sources} />
            </ThreadActivityDetails>
          </ThreadActivityDisclosureRegion>
        ) : null
      }
    />
  );
}
