import { useMemo } from "react";
import { useQuery, type QueryClient } from "@tanstack/react-query";
import { RecordingPill } from "@/components/conversation-media/recording-pill";
import { ComposerAddFilesIcon } from "@/components/shared/icons";
import { NodexTooltip } from "@/components/ui/tooltip";
import type { DictationRecording } from "@/features/dictation/dictation-session-controller";
import { uploadResourceAsset } from "@/lib/assets";
import { useIntl } from "@/lib/i18n";
import { workspaceFileMetadataQueryOptions } from "@/lib/query-options";
import { cn } from "@/lib/utils";
import {
  AUDIO_INPUT_MAX_BYTES,
  audioInputExtension,
  audioInputMebibytes,
  audioInputMimeType,
  isAudioInputFile,
} from "../../../../../shared/audio-input";
import type { WorkspaceFileMetadata } from "../../../../../shared/types";
import { createComposerAttachmentId, type ComposerFileAttachment } from "./composer-draft-state";

/** A dictation waits in the draft while the chosen model cannot hear it, and is not sent. */
export function sendableComposerFiles(
  files: readonly ComposerFileAttachment[],
  audioSupported: boolean,
): readonly ComposerFileAttachment[] {
  return audioSupported || files.every(({ attachment }) => !attachment.dictation)
    ? files
    : files.filter(({ attachment }) => !attachment.dictation);
}

/** The draft's files the message would carry now, stable while the draft and the model are. */
export function useSendableComposerFiles(
  files: readonly ComposerFileAttachment[],
  audioSupported: boolean,
): readonly ComposerFileAttachment[] {
  return useMemo(() => sendableComposerFiles(files, audioSupported), [files, audioSupported]);
}

/** Keeps what was said as a file of the draft. The words stand alone when it cannot be saved. */
export async function saveDictationRecording({
  audio,
  durationMs,
}: DictationRecording): Promise<ComposerFileAttachment | null> {
  const extension = audioInputExtension(audio.type);
  if (!extension) return null;
  const label = `dictation.${extension}`;
  try {
    const saved = await uploadResourceAsset(
      new File([audio], label, { type: audioInputMimeType(label)! }),
    );
    const path = window.api?.resolveManagedAssetPath?.(saved.source)?.trim();
    if (!path) throw new Error("The recording has no file");
    return {
      uiId: createComposerAttachmentId("file"),
      attachment: {
        label,
        path,
        fsPath: path,
        dictation: { durationMs: Math.round(durationMs) },
      },
    };
  } catch (error) {
    console.warn("A dictation was added without its recording", error);
    return null;
  }
}

const clipMetadataQueryOptions = ({ attachment }: ComposerFileAttachment) => ({
  ...workspaceFileMetadataQueryOptions({
    hostId: "local",
    path: attachment.fsPath || attachment.path,
  }),
  // The person may trim the file while it is attached.
  staleTime: 0,
  retry: false,
});

type ClipProblem =
  | { readonly kind: "unreadable" }
  | { readonly kind: "empty" }
  | { readonly kind: "too-large"; readonly bytes: number };

function clipProblem(metadata: WorkspaceFileMetadata | null): ClipProblem | null {
  if (!metadata?.isFile || metadata.sizeBytes === null) return { kind: "unreadable" };
  if (metadata.sizeBytes < 1) return { kind: "empty" };
  return metadata.sizeBytes > AUDIO_INPUT_MAX_BYTES
    ? { kind: "too-large", bytes: metadata.sizeBytes }
    : null;
}

/** Whether a clip could not be sent as it is now; its chip then shows the same answer. */
export async function hasUnsendableClip(
  queryClient: QueryClient,
  files: readonly ComposerFileAttachment[],
): Promise<boolean> {
  const problems = await Promise.all(
    files
      .filter(({ attachment }) => isAudioInputFile(attachment))
      .map((file) =>
        queryClient.fetchQuery(clipMetadataQueryOptions(file)).then(clipProblem, () => true),
      ),
  );
  return problems.some(Boolean);
}

/** Why a clip the model will hear cannot be sent as it is, or null. */
function useClipError(file: ComposerFileAttachment, heard: boolean): string | null {
  const intl = useIntl();
  const metadata = useQuery({
    ...clipMetadataQueryOptions(file),
    enabled: heard,
    refetchOnWindowFocus: true,
  });
  if (!heard || metadata.isPending) return null;
  const problem = clipProblem(metadata.isError ? null : metadata.data);
  switch (problem?.kind) {
    case "too-large":
      return intl.formatMessage(
        {
          id: "conversation.composerFileAttachments.clipTooLarge",
          defaultMessage: "Too large ({size, number} MiB). Trim to under {limit, number} MiB.",
        },
        {
          size: audioInputMebibytes(problem.bytes),
          limit: audioInputMebibytes(AUDIO_INPUT_MAX_BYTES),
        },
      );
    case "empty":
      return intl.formatMessage({
        id: "conversation.composerFileAttachments.clipEmpty",
        defaultMessage: "This clip is empty. Remove it to send.",
      });
    case "unreadable":
      return intl.formatMessage({
        id: "conversation.composerFileAttachments.clipUnreadable",
        defaultMessage: "Couldn’t check the file size. Remove this clip and attach it again.",
      });
    default:
      return null;
  }
}

/** The files of a draft. A clip the model will hear says when it cannot be sent. */
export function ComposerFileChips({
  files,
  audioSupported,
  onRemove,
}: {
  readonly files: readonly ComposerFileAttachment[];
  readonly audioSupported: boolean;
  readonly onRemove: (uiId: string) => void;
}) {
  return files.map((file) => (
    <ComposerFileChip
      key={file.uiId}
      file={file}
      heard={audioSupported && isAudioInputFile(file.attachment)}
      onRemove={() => onRemove(file.uiId)}
    />
  ));
}

function ComposerFileChip({
  file,
  heard,
  onRemove,
}: {
  readonly file: ComposerFileAttachment;
  readonly heard: boolean;
  readonly onRemove: () => void;
}) {
  const intl = useIntl();
  const error = useClipError(file, heard);
  if (file.attachment.dictation)
    return (
      <RecordingPill
        source={file.attachment.fsPath || file.attachment.path}
        durationMs={file.attachment.dictation.durationMs}
        error={error}
        onRemove={onRemove}
      />
    );
  return (
    <NodexTooltip
      tooltipContent={intl.formatMessage(
        {
          id: "conversation.localConversationThreadComposer.removeAttachment",
          defaultMessage: "Remove {label}",
        },
        { label: file.attachment.label },
      )}
    >
      <button
        type="button"
        className={cn(
          "inline-flex items-center gap-1 rounded-full bg-token-foreground/5 px-2 py-1 text-xs text-token-foreground hover:bg-token-foreground/10",
          error ? "max-w-96" : "max-w-48",
        )}
        onClick={onRemove}
      >
        <ComposerAddFilesIcon className="size-3 shrink-0 text-token-description-foreground" />
        <span className="min-w-0 truncate">{file.attachment.label}</span>
        {error ? (
          <span role="alert" className="shrink-0 text-danger">
            {error}
          </span>
        ) : null}
        <span className="text-token-description-foreground">x</span>
      </button>
    </NodexTooltip>
  );
}
