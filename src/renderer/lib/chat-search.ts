import { queryOptions, useQuery, type QueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { splitSearchText } from "@nodex/agent-runtime/palette-search";
import type {
  ChatMatchHint,
  ChatSearchInput,
  ChatSearchMatch,
  ChatTextRange,
} from "../../shared/chat-search";
import type { FindPhase, FindRequest, FindResponse } from "../../shared/find";
import { findContent, useFind } from "./find";
import { queryKeys } from "./query-keys";
import type { CommandPaletteHighlightSegment } from "./command-palette-highlight";

const NO_MATCHES: readonly ChatSearchMatch[] = [];

type ChatSearchRequestInput = Pick<
  ChatSearchInput,
  "query" | "limit" | "startedOnly" | "preferredProjectId"
>;
/** What a picker lists before anything is typed: its pinned and recent chats. */
export type ChatRecentsInput = Omit<ChatSearchRequestInput, "query">;

function requestFor(input: ChatSearchRequestInput): FindRequest {
  return {
    query: input.query,
    kinds: ["chat"],
    place: { kind: "everywhere" },
    limit: input.limit,
    startedChatsOnly: input.startedOnly,
    preferredProjectId: input.preferredProjectId,
  };
}

function chatMatches(result: FindResponse | null | undefined) {
  return result?.hits.flatMap((hit) => (hit.kind === "chat" ? [hit.chatMatch] : [])) ?? NO_MATCHES;
}

const catalogUnavailable = (result: FindResponse | null | undefined) =>
  result?.coverage.some(
    (source) => source.source === "chat_catalog" && source.state === "unavailable",
  ) ?? false;

/**
 * One phase of a chat search. A signal cancels it in Main too; phases sharing `requestId` let the
 * complete phase keep the order its instant phase already showed.
 */
export async function searchChats(
  input: ChatSearchRequestInput,
  phase: FindPhase = "instant",
  signal?: AbortSignal,
  requestId?: string,
) {
  const result = await findContent(requestFor(input), phase, signal, requestId);
  return { matches: chatMatches(result) };
}

/**
 * A picker's recent chats stay cached between opens, so a picker paints its last list at once
 * and refreshes it behind; a list older than a few seconds is read again when a picker shows it.
 */
export function chatRecentsQueryOptions({
  limit,
  startedOnly = false,
  preferredProjectId,
}: ChatRecentsInput) {
  return queryOptions({
    queryKey: queryKeys.chatSearch.recents(limit, startedOnly, preferredProjectId ?? null),
    queryFn: async ({ signal }) => {
      const request = requestFor({ query: "", limit, startedOnly, preferredProjectId });
      const result = await findContent(request, "complete", signal);
      // An unavailable catalog keeps the list last shown instead of replacing it with nothing.
      if (catalogUnavailable(result)) throw new Error("Chat search is unavailable");
      return chatMatches(result);
    },
    staleTime: 5_000,
    gcTime: 30 * 60_000,
  });
}

/**
 * Reads a picker's recent chats while the menu that opens it shows, unless a recent enough list
 * is cached, so the picker opens with its rows.
 */
export function prefetchChatRecents(client: QueryClient, input: ChatRecentsInput) {
  return client.prefetchQuery({ ...chatRecentsQueryOptions(input), staleTime: 30_000 });
}

/**
 * Chat search for a picker. An empty query lists the cached recent chats at once; typed text
 * answers with metadata matches as it is typed and with message history once typing pauses.
 * Until a typed query first answers, the rows last shown stay, labeled with the query they answer.
 */
export function useChatSearch(input: ChatSearchInput & { enabled: boolean }) {
  const typed = input.query.trim();
  const recents = useQuery({
    ...chatRecentsQueryOptions(input),
    enabled: input.enabled && typed.length === 0,
  });
  const [attempt, setAttempt] = useState(0);
  const find = useFind(requestFor(input), {
    enabled: input.enabled && typed.length > 0,
    refreshKey: attempt,
  });
  if (!typed) {
    const answered = recents.data !== undefined;
    return {
      query: "",
      matches: recents.data ?? NO_MATCHES,
      answered,
      settled: answered,
      pending: recents.isFetching,
      failed: !answered && recents.isError,
      retry: () => void recents.refetch(),
    };
  }
  const awaitingCatalog =
    find.pending &&
    find.response?.coverage.some(
      (source) => source.source === "chat_catalog" && source.state === "pending",
    );
  const settled = find.settled && !awaitingCatalog;
  return {
    query: settled ? typed : (find.previous?.query ?? ""),
    matches: settled
      ? chatMatches(find.response)
      : find.previous
        ? chatMatches(find.previous.response)
        : (recents.data ?? NO_MATCHES),
    answered: settled || find.previous !== null || recents.data !== undefined,
    settled,
    pending: find.pending,
    failed: settled && (find.failed || catalogUnavailable(find.response)),
    retry: () => setAttempt((value) => value + 1),
  };
}

/** `text` cut at its matched ranges; null when nothing matched. */
export function chatHighlightSegments(
  text: string,
  ranges: readonly ChatTextRange[],
): CommandPaletteHighlightSegment[] | null {
  if (ranges.length === 0) return null;
  return splitSearchText(text, ranges).map((part) => ({
    text: part.text,
    highlight: part.highlighted,
  }));
}

/**
 * The hint's match inside `field` when the hint explains a match in that field. A branch hint
 * omits the worktree prefix, so its ranges are offset into the full branch.
 */
export function chatFieldHighlightSegments(
  field: string | null,
  hint: ChatMatchHint | null,
  label: "Branch" | "Project",
): CommandPaletteHighlightSegment[] | null {
  if (!field || hint?.label !== label || !field.endsWith(hint.text)) return null;
  const offset = field.length - hint.text.length;
  return chatHighlightSegments(
    field,
    hint.ranges.map((range) => ({ start: range.start + offset, end: range.end + offset })),
  );
}
