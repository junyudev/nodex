const CALL = "CALL";
export const GENERATOR_GENERATE = "GENERATOR_GENERATE";
const REJECT = "REJECT";
const RESOLVE = "RESOLVE";
const DEFAULT_RPC_TIMEOUT_MS = 30_000;

export type McpAppPortCall = (
  input: unknown,
  options?: { signal?: AbortSignal; timeoutMs?: number | null },
) => Promise<unknown>;

export function abortError(): Error {
  const error = new Error("MCP sandbox RPC aborted.");
  error.name = "AbortError";
  return error;
}

export function timeoutError(): Error {
  const error = new Error("MCP sandbox RPC timed out.");
  error.name = "TimeoutError";
  return error;
}

function serializeError(value: unknown): Record<string, unknown> {
  const record =
    typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
  const message =
    value instanceof Error
      ? value.message || "MCP sandbox host call failed."
      : typeof record?.message === "string" && record.message
        ? record.message
        : "MCP sandbox host call failed.";
  return {
    message,
    ...(typeof record?.code === "number" ? { code: record.code } : {}),
    ...(typeof record?.name === "string" ? { name: record.name } : {}),
  };
}

export function createMcpAppPortCall(
  port: MessagePort,
  defaultSignal?: AbortSignal,
): McpAppPortCall {
  port.start();
  return (input, options = {}) =>
    new Promise((resolve, reject) => {
      const signal = options.signal ?? defaultSignal;
      const timeoutMs =
        options.timeoutMs === undefined ? DEFAULT_RPC_TIMEOUT_MS : options.timeoutMs;
      if (signal?.aborted) {
        reject(abortError());
        return;
      }

      const channel = new MessageChannel();
      let settled = false;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const cleanup = () => {
        if (timeout) clearTimeout(timeout);
        signal?.removeEventListener("abort", handleAbort);
        channel.port1.removeEventListener("message", handleReply);
        channel.port1.close();
      };
      const settle = (action: () => void) => {
        if (settled) return;
        settled = true;
        cleanup();
        action();
      };
      const handleAbort = () => settle(() => reject(abortError()));

      const handleReply = (event: MessageEvent<unknown>) => {
        const payload = event.data;
        if (!Array.isArray(payload)) return;
        if (payload[0] === RESOLVE) {
          settle(() => resolve(payload[1]));
          return;
        }
        settle(() => reject(payload[1]));
      };
      channel.port1.addEventListener("message", handleReply);
      channel.port1.start();
      signal?.addEventListener("abort", handleAbort, { once: true });
      if (timeoutMs !== null) {
        timeout = setTimeout(() => settle(() => reject(timeoutError())), timeoutMs);
      }
      try {
        port.postMessage([CALL, input], [channel.port2]);
      } catch (error) {
        settle(() => reject(error));
      }
    });
}

export function createMcpAppHostHandlerPort(
  handler: (...args: unknown[]) => unknown | Promise<unknown>,
): MessagePort {
  const channel = new MessageChannel();
  handleMcpAppPortCalls(channel.port1, handler);
  return channel.port2;
}

export function handleMcpAppPortCalls(
  port: MessagePort,
  handler: (...args: unknown[]) => unknown | Promise<unknown>,
  once = false,
): void {
  const handleCall = async (event: MessageEvent<unknown>) => {
    const payload = event.data;
    const replyPort = event.ports[0];
    if (!Array.isArray(payload) || payload[0] !== CALL || !replyPort) return;
    try {
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- MessagePorts address their transferred peer.
      replyPort.postMessage([RESOLVE, await handler(...payload.slice(1))]);
    } catch (error) {
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- MessagePorts address their transferred peer.
      replyPort.postMessage([REJECT, serializeError(error)]);
    } finally {
      replyPort.close();
      if (once) port.close();
    }
  };
  port.addEventListener("message", handleCall, { once });
  port.start();
}
