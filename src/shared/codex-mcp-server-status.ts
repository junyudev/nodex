import type {
  ListMcpServerStatusResponse,
  McpServerStatus,
} from "@nodex/codex-app-server-protocol/v2";

export type CodexMcpServerStatus = Omit<McpServerStatus, "httpUrl">;
export type CodexMcpServerStatusPage = Omit<ListMcpServerStatusResponse, "data"> & {
  data: CodexMcpServerStatus[];
};

/** The effective endpoint may contain auth in its path or query. Status only exposes its origin. */
export function projectCodexMcpServerStatus({
  httpUrl: _httpUrl,
  ...status
}: McpServerStatus): CodexMcpServerStatus {
  return status;
}
