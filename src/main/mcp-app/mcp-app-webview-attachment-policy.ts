import {
  MCP_APP_SANDBOX_PARTITION_PREFIX,
  MCP_APP_MOD_PARTITION_PREFIX,
  deriveModSkybridgeSandboxId,
  parseMcpAppModPartition,
  parseMcpAppSandboxPartition,
  parseMcpAppSandboxSourceUrl,
  type ParsedMcpAppSandboxSource,
} from "../../shared/mcp-app/mcp-app-sandbox-contract";

export type McpAppAttachmentDecision =
  | {
      ok: true;
      initId: string;
      sandboxId: string;
      source: ParsedMcpAppSandboxSource;
    }
  | {
      ok: false;
      reason: "invalid-init-id" | "invalid-partition" | "invalid-source";
    };

export function isMcpAppSandboxPartition(value: string | null | undefined): boolean {
  return (
    value?.startsWith(MCP_APP_SANDBOX_PARTITION_PREFIX) === true ||
    value?.startsWith(MCP_APP_MOD_PARTITION_PREFIX) === true
  );
}

export function decideMcpAppWebviewAttachment(input: {
  partition: string | null | undefined;
  src: string | null | undefined;
}): McpAppAttachmentDecision {
  const partition = input.partition ?? "";
  const legacyId = parseMcpAppSandboxPartition(partition);
  const modToken = parseMcpAppModPartition(partition);
  if (!legacyId && !modToken) return { ok: false, reason: "invalid-partition" };

  const source = parseMcpAppSandboxSourceUrl(input.src ?? "");
  if (!source) return { ok: false, reason: "invalid-source" };
  if (!source.initId) return { ok: false, reason: "invalid-init-id" };
  if (source.local && source.local.modToken !== modToken)
    return { ok: false, reason: "invalid-source" };

  return {
    ok: true,
    initId: source.initId,
    sandboxId: source.local?.sandboxId ?? legacyId ?? deriveModSkybridgeSandboxId(source.sourceUrl),
    source,
  };
}
