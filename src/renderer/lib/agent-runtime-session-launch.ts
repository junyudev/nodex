import { firstMessageNamingWords } from "../../shared/session-title";
import type {
  AgentRuntimeLaunchRequest,
  AgentRuntimeLaunchResult,
} from "../../shared/agent-runtime-api";
import { startsOn, type StartingSystemPrompt } from "../../shared/system-prompts";
import type { CodexPromptInput } from "../../shared/types";
import type { HandOverOutgoingMessage } from "../features/conversation-launch/outgoing-message-owner";
import { createUuidV7 } from "../../shared/uuid-v7";
import { workspaceSessionCommands } from "./workspace-catalog-commands";
import { agentRuntimeRuntime, type AgentRuntimeRendererTransport } from "./agent-runtime-runtime";
import { agentRuntimePromptImages, prepareAgentRuntimeMessage } from "./agent-runtime-prompt";
import {
  defaultAgentRuntimeModelSelection,
  requireAgentRuntimeModelSelection,
  type AgentRuntimeNewChatDefaults,
} from "./agent-runtime-model-selection";

/**
 * The draft that took a first message is named by it and stops being the next New chat at once,
 * while its Agent is still being prepared. Launch admission does the same, so a claim that fails
 * changes nothing.
 */
export function claimFirstMessageDraft(
  sessionId: string,
  words: string,
  withoutMods?: readonly string[],
): void {
  void workspaceSessionCommands.claimDraft(sessionId, words, withoutMods).catch(() => undefined);
}

/** Programmatic launches use the same Session operation as the shared composer. */
export async function launchAgentRuntimeSession(
  input: {
    readonly sessionId: string;
    readonly projectId: string | null;
    readonly prompt: string;
    readonly promptInput?: CodexPromptInput;
    /** The Mods the person switched off in the chat's composer. */
    readonly withoutMods?: readonly string[];
    readonly initialPageIds?: readonly string[];
    readonly workPage?: AgentRuntimeLaunchRequest["workPage"];
    readonly title?: string;
    /** No picker shows these launches, so they never count as attended. */
    readonly newChatDefaults?: Omit<AgentRuntimeNewChatDefaults, "attended">;
    readonly modelSelection?: AgentRuntimeLaunchRequest["modelSelection"];
    readonly interactionMode?: AgentRuntimeLaunchRequest["interactionMode"];
    readonly systemPrompt?: StartingSystemPrompt | null;
    readonly runInTarget?: AgentRuntimeLaunchRequest["runInTarget"];
    readonly runInEnvironmentPath?: AgentRuntimeLaunchRequest["runInEnvironmentPath"];
    readonly worktreeStartingState?: AgentRuntimeLaunchRequest["worktreeStartingState"];
    readonly presentationTicket?: AgentRuntimeLaunchRequest["presentationTicket"];
    readonly launchIdentity?: Pick<AgentRuntimeLaunchRequest, "launchId" | "acceptedAt"> & {
      readonly messageId: string;
    };
    /** Hands over a launch whose first message stands in the chat, so it can still be taken back. */
    readonly handOver?: HandOverOutgoingMessage;
  },
  transport: AgentRuntimeRendererTransport = agentRuntimeRuntime,
): Promise<AgentRuntimeLaunchResult> {
  const words = input.title?.trim() || firstMessageNamingWords(input.prompt, input.promptInput);
  claimFirstMessageDraft(input.sessionId, words, input.withoutMods);
  const providers = await transport.catalog();
  const { provider, model, selection } = requireAgentRuntimeModelSelection(
    providers,
    input.modelSelection ??
      defaultAgentRuntimeModelSelection(
        input.systemPrompt?.chosen
          ? providers.filter(({ replacesSystemPrompt }) => replacesSystemPrompt)
          : providers,
        input.newChatDefaults,
      ),
  );
  const kind = provider.driver;
  const prepared = await prepareAgentRuntimeMessage({
    model,
    provider,
    modelSelection: selection,
    kind,
    text: input.prompt,
    promptInput: input.promptInput,
  });
  const identity = input.launchIdentity ?? {
    launchId: createUuidV7(),
    messageId: createUuidV7(),
    acceptedAt: Date.now(),
  };
  const launch: AgentRuntimeLaunchRequest = {
    sessionId: input.sessionId,
    projectId: input.projectId,
    launchId: identity.launchId,
    acceptedAt: identity.acceptedAt,
    title: input.title?.trim() || { words },
    initialPageIds: input.initialPageIds,
    workPage: input.workPage,
    presentationTicket: input.presentationTicket,
    modelSelection: selection,
    interactionMode: input.interactionMode ?? "default",
    systemPromptId: startsOn(input.systemPrompt ?? null, provider)?.id,
    runInTarget: input.runInTarget ?? "localProject",
    runInEnvironmentPath: input.runInEnvironmentPath,
    worktreeStartingState: input.worktreeStartingState,
    message: {
      messageId: identity.messageId,
      ...prepared,
      images: agentRuntimePromptImages(input.promptInput),
      ...(input.promptInput?.agentConfigs ? { agentConfigs: input.promptInput.agentConfigs } : {}),
      ...(input.withoutMods ? { withoutMods: input.withoutMods } : {}),
    },
  };
  const submit = () => transport.launch(launch);
  return await (input.handOver?.({ sessionId: input.sessionId }, submit) ?? submit());
}
