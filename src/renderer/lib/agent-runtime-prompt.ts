import { agentDefinition } from "../../shared/agents/registry";
import { getIntl } from "@/lib/i18n";
import type { CodexPromptInput } from "../../shared/types";
import { prepareAgentAppContext, prepareAgentMessage } from "../../shared/agent-prompt";
import type { CodexUntrustedAppMessage } from "../../shared/codex-untrusted-app-input";
import type { AgentBackendBinding } from "../../shared/agent-backend";
import type { AgentRuntimeOperations } from "@nodex/agent-runtime/contracts";
import type {
  AgentRuntimeMessage,
  AgentRuntimeMessageUpload,
} from "../../shared/agent-runtime-api";
import { resolveAgentRuntimeAgentConfig } from "../../shared/agent-runtime-agent-config";
import {
  agentRuntimeImageInputSupport,
  agentRuntimeImageInputUnavailableMessage,
} from "../../shared/agent-runtime-image-input";
import { isAudioInputFile, supportsAudioInput } from "../../shared/audio-input";
import { splitCodexPromptAgentConfigLines } from "../../shared/codex-prompt-preparation";

type RuntimeProvider = AgentRuntimeOperations["providers.read"]["output"][number];
type RuntimeModel = RuntimeProvider["models"][number];

export { agentRuntimeImageInputSupport };

export function agentRuntimeImageInputUnavailableReason(
  model: RuntimeModel | undefined,
): string | null {
  const message = agentRuntimeImageInputUnavailableMessage(model);
  return message ? getIntl().formatMessage(message) : null;
}

/** Every Runtime submission validates visual attachments against its exact selected model. */
export async function prepareAgentRuntimeMessage(
  input: {
    readonly model: RuntimeModel | undefined;
    readonly provider?: RuntimeProvider;
    readonly modelSelection?: AgentRuntimeMessage["modelSelection"];
    readonly kind: AgentBackendBinding["driver"];
    readonly desktopSkills?: readonly { readonly name: string; readonly path: string }[];
    readonly cwd?: string;
    readonly text: string;
    readonly promptInput?: CodexPromptInput;
    readonly untrustedAppMessage?: CodexUntrustedAppMessage;
  },
  readPastedText: Parameters<typeof prepareAgentMessage>[2],
): Promise<Pick<AgentRuntimeMessage, "text" | "context" | "uploads" | "skillInvocations">> {
  // Compile the same text Main will receive, including document items and pasted text. This
  // only prepares data: visual input must still pass admission below before preparation returns.
  const compiled = await prepareAgentMessage(input.text, input.promptInput, readPastedText, {
    images: true,
    agentConfigs: true,
    nativeSkills: agentDefinition(input.kind).capabilities.nativeSkillPrompts === true,
    desktopSkills: input.desktopSkills,
    untrustedAppMessage: input.untrustedAppMessage,
  });
  // Resolve before any caller can rewind or otherwise mutate the chat. Main repeats this
  // check against its live catalog when it admits the original message and Agent config.
  const message = {
    text: compiled.text,
    agentConfigs: input.promptInput?.agentConfigs,
  };
  const hasAgentConfig =
    (message.agentConfigs ?? splitCodexPromptAgentConfigLines(message.text).agentConfigs).length >
    0;
  let model = input.model;
  if (hasAgentConfig) {
    if (!input.provider || !input.modelSelection)
      throw new Error(
        getIntl().formatMessage({
          id: "lib.agentRuntimePrompt.catalogUnavailable",
          defaultMessage:
            "The selected Agent model catalog is unavailable. Refresh its models and try again.",
        }),
      );
    const resolved = resolveAgentRuntimeAgentConfig(
      {
        message,
        modelSelection: input.modelSelection,
        interactionMode: "default",
        providers: [input.provider],
      },
      getIntl().formatMessage,
    );
    const selection = resolved.message.modelSelection ?? input.modelSelection;
    model = input.provider.models.find((entry) => entry.slug === selection.model);
  }
  const reason = agentRuntimeImageInputUnavailableReason(model);
  if (reason && agentRuntimePromptImages(input.promptInput, input.untrustedAppMessage).length > 0)
    throw new Error(reason);
  // The composer holds a dictation back from a model that cannot hear it. One that is here was
  // kept while its message was rewritten, so it stays with the message, unheard.
  const heard = supportsAudioInput(model);
  const uploads = agentRuntimePromptAudio(input.promptInput).filter(
    ({ audio }) => heard || audio?.dictation,
  );
  const prepared = uploads.length ? { ...compiled, uploads } : compiled;
  const picks =
    input.promptInput?.documentItems?.filter((item) => item.type === "skill") ??
    input.promptInput?.skills ??
    [];
  const selection = input.modelSelection;
  if (!selection) return prepared;
  const skillInvocations = input.desktopSkills
    ?.filter(({ name, path }) => picks.some((pick) => pick.name === name && pick.path === path))
    .map(({ name, path }) => ({
      name,
      path,
      instanceId: selection.instanceId,
      cwd: input.cwd ?? ".",
    }));
  return skillInvocations?.length ? { ...prepared, skillInvocations } : prepared;
}

/** The clips a model hears itself, each once however often it was attached. */
export const agentRuntimePromptAudio = (
  input?: CodexPromptInput,
): readonly AgentRuntimeMessageUpload[] => [
  ...new Map(
    [...(input?.fileAttachments ?? []), ...(input?.addedFiles ?? [])]
      .filter(isAudioInputFile)
      .map((file) => {
        const path = file.fsPath || file.path;
        const audio = file.dictation
          ? { dictation: { durationMs: Math.round(file.dictation.durationMs) } }
          : {};
        return [path, { name: file.label, path, audio }] as const;
      }),
  ).values(),
];

/** Preserve the shared editor's explicit visual attachments across every Agent runtime. */
export const agentRuntimePromptImages = (
  input?: CodexPromptInput,
  untrustedAppMessage?: CodexUntrustedAppMessage,
) => [
  ...(input?.images ?? []),
  ...(input?.appshots ?? []).map((entry) => ({
    source: entry.imageDataUrl,
    caption: entry.imageName,
  })),
  ...(input?.browserAnnotationAttachments ?? []).flatMap((entry) =>
    entry.evidence ? [{ source: entry.evidence.source, caption: entry.note }] : [],
  ),
  ...prepareAgentAppContext(input, untrustedAppMessage).images,
];
