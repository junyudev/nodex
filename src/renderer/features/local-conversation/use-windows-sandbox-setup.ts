import { useIntl } from "@/lib/i18n";
import {
  skipToken,
  useQuery,
  useQueryClient,
  type QueryFunctionContext,
} from "@tanstack/react-query";
import { agentRuntimeRuntime } from "@/lib/agent-runtime-runtime";
import { resolveCodexRendererOs } from "@/lib/codex-window-runtime";
import { windowsSandboxReadinessNotice } from "./agent-readiness-notice";

const sandboxKey = (instanceId: string | null) => ["agent-windows-sandbox", instanceId] as const;

function readSandbox({
  queryKey: [, instanceId],
}: QueryFunctionContext<ReturnType<typeof sandboxKey>>) {
  if (instanceId === null) throw new Error("Missing sandbox instance");
  return agentRuntimeRuntime.readWindowsSandbox({ instanceId });
}

/** Setup belongs to the selected Codex instance; every window observes the same attempt. */
export function useWindowsSandboxSetup(instanceId: string | null) {
  const intl = useIntl();
  const client = useQueryClient();
  const enabled = instanceId !== null && resolveCodexRendererOs() === "win32";
  const queryKey = sandboxKey(enabled ? instanceId : null);
  const query = useQuery({
    queryKey,
    queryFn: enabled ? readSandbox : skipToken,
    staleTime: 10_000,
    refetchInterval: (query) =>
      ["checking", "settingUp"].includes(query.state.data?.status ?? "") ? 1_000 : false,
  });
  if (!enabled) return null;
  const checkAgain = async () => {
    await client.cancelQueries({ queryKey });
    client.setQueryData(
      queryKey,
      await agentRuntimeRuntime.readWindowsSandbox({ instanceId: instanceId!, refresh: true }),
    );
  };
  return windowsSandboxReadinessNotice(
    query.data,
    {
      checkAgain,
      setup: async (mode) => {
        await client.cancelQueries({ queryKey });
        client.setQueryData(
          queryKey,
          await agentRuntimeRuntime.setupWindowsSandbox({ instanceId: instanceId!, mode }),
        );
      },
      cancel: async (generation) => {
        await client.cancelQueries({ queryKey });
        client.setQueryData(
          queryKey,
          await agentRuntimeRuntime.cancelWindowsSandbox({ instanceId: instanceId!, generation }),
        );
      },
    },
    query.isError,
    intl,
  );
}
