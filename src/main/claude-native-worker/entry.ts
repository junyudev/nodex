import { parentPort, workerData } from "node:worker_threads";
import { answerClaudeNativeRequest } from "./claude-native-operations";
import type {
  ClaudeNativeWorkerAnswer,
  ClaudeNativeWorkerData,
} from "./claude-native-worker-protocol";

const port = parentPort;
if (!port) throw new Error("The Claude native worker requires a parent message port");

const { moduleUrl, request } = workerData as ClaudeNativeWorkerData;
const post = (answer: ClaudeNativeWorkerAnswer) => port.postMessage(answer);

answerClaudeNativeRequest(
  request,
  () => import(moduleUrl) as Promise<typeof import("@anthropic-ai/claude-agent-sdk")>,
).then(
  (value) => post({ ok: true, value }),
  (error: unknown) => {
    const { code, message } = (error ?? {}) as {
      readonly code?: unknown;
      readonly message?: unknown;
    };
    post({
      ok: false,
      message: String(message ?? "Native operation failed").slice(0, 2048),
      ...(typeof code === "string" ? { code } : {}),
    });
  },
);
