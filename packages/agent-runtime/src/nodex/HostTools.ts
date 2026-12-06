import { ProviderSessionId } from "@nodex/runtime-contracts";
import { DesktopTools } from "../desktopTools/DesktopTools.ts";
import { ProviderSessionManagerV2 } from "../orchestration-v2/ProviderSessionManager.ts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { McpSchema, McpServer } from "effect/ai";
import * as ExecutionHost from "@nodex/provider-core/server/ExecutionHost";
import * as Invocation from "../mcp/McpInvocationContext.ts";
import { advertiseTool, RequiredToolCapability } from "../mcp/McpToolExposure.ts";
import { HostBridge } from "./HostBridge.ts";
import type { AgentRuntimeConfiguration } from "./Interface.ts";
import { toolInputSchemaProblem } from "./ToolInputSchema.ts";

const decodeTool = Schema.decodeUnknownEffect(Schema.toCodecJson(McpSchema.Tool));
const decodeResult = Schema.decodeUnknownEffect(Schema.toCodecJson(McpSchema.CallToolResult));
const refusal = (message: string) =>
  new McpSchema.CallToolResult({
    isError: true,
    content: [{ type: "text", text: message }],
  });

/** Host tools preserve authenticated execution identity and cancellation lifetime. */
export const layer = (configuration: AgentRuntimeConfiguration) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      if (configuration.host === undefined || configuration.host.tools.length === 0) return;
      const server = yield* McpServer.McpServer;
      const bridge = yield* HostBridge;
      const desktop = yield* DesktopTools;
      const providers = yield* ProviderSessionManagerV2;
      const readAttachment = Effect.fnUntraced(function* (
        prepared: ExecutionHost.HostTurnIdentity | ExecutionHost.HostNativeSessionIdentity,
        thread: Parameters<typeof desktop.attachment>[0],
      ) {
        if (prepared.nativeDriver !== "codex") return desktop.attachment(thread);
        const nativeThreadId = prepared.nativeThreadRef?.nativeId;
        if (!nativeThreadId) return null;
        const session = Option.getOrUndefined(
          yield* providers.get(ProviderSessionId.make(prepared.providerSessionId)),
        );
        if (session?.nativeGeneration !== prepared.nativeGeneration) return null;
        return session.desktopToolAttachment?.(nativeThreadId) ?? null;
      });
      for (const { requiredCapability, ...descriptor } of configuration.host.tools) {
        const tool = yield* decodeTool(descriptor);
        // Some providers silently drop a tool whose arguments are not one object.
        const inputProblem = toolInputSchemaProblem(tool.inputSchema);
        if (inputProblem !== undefined) {
          return yield* Effect.fail(
            new Error(`Host tool '${tool.name}' input schema ${inputProblem}.`),
          );
        }
        if (server.tools.some((existing) => existing.tool.name === tool.name)) {
          return yield* Effect.fail(
            new Error(`Host tool '${tool.name}' conflicts with an execution tool.`),
          );
        }
        const registration = advertiseTool({
          tool,
          annotations: Context.make(RequiredToolCapability, requiredCapability),
          handle: (input) =>
            Effect.withFiber((fiber) =>
              Effect.gen(function* () {
                const invocation = Context.getOption(
                  fiber.context,
                  Invocation.McpInvocationContext,
                );
                const thread = Option.getOrUndefined(invocation)?.thread;
                if (!thread) return refusal("A native execution credential is required.");
                const admission = yield* ExecutionHost.McpTurnAdmission;
                const prepared = admission?.actor;
                if (
                  admission === undefined ||
                  prepared === undefined ||
                  prepared.providerInstanceId !== thread.providerInstanceId
                )
                  return refusal("No execution identity was captured for this caller.");
                yield* admission.assertCurrent();
                const request = yield* McpSchema.McpRequestContext;
                const attachment =
                  descriptor.name === "get_app_capabilities"
                    ? yield* readAttachment(prepared, thread).pipe(
                        Effect.orElseSucceed(() => null),
                        ExecutionHost.withMcpTurnLifetime,
                      )
                    : null;
                const result = yield* bridge
                  .callTool(
                    {
                      ...prepared,
                      mcpClientId: request.clientId,
                      ...(admission.requestId === undefined
                        ? {}
                        : { mcpRequestId: admission.requestId }),
                      ...(request.requestMetadata === undefined
                        ? {}
                        : { requestMetadata: request.requestMetadata }),
                    },
                    descriptor.name,
                    Object.fromEntries(
                      Object.entries(input ?? {}).filter(
                        ([key]) =>
                          key !== "__nodexExecutionCall" && key !== "__nodexNativeExecution",
                      ),
                    ),
                    attachment ?? undefined,
                  )
                  .pipe(ExecutionHost.withMcpTurnLifetime);
                // Recheck after the host returns so a stale completion cannot be presented as a new Run's success.
                yield* admission.assertCurrent();
                return yield* decodeResult(result);
              }).pipe(Effect.catchCause((cause) => Effect.succeed(refusal(String(cause))))),
            ),
        });
        yield* server.addTool(registration);
      }
    }),
  );
