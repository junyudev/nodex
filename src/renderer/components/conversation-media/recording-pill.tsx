import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { CloseIcon } from "@/components/shared/icons";
import { MediaPauseIcon, MediaPlayIcon } from "@/components/shared/icons/file-viewer-icons";
import { readRecordingUrl, useContentImageScope } from "@/lib/content-image";
import { toastFailure } from "@/lib/failure-toast";
import { useIntl } from "@/lib/i18n";
import { displayTime, playMediaUrl, releaseMediaPlayback } from "./conversation-media-playback";

const BUTTON_CLASS =
  "no-drag cursor-interaction flex size-6 shrink-0 items-center justify-center rounded-full text-token-text-secondary hover:bg-token-foreground/10 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-token-focus-border";

/** The recording behind dictated words, which plays in place. A draft's can be removed. */
export function RecordingPill({
  source,
  durationMs,
  error,
  onRemove,
}: {
  readonly source: string;
  readonly durationMs: number;
  /** Why it cannot be sent as it is. */
  readonly error?: string | null;
  readonly onRemove?: () => void;
}) {
  const intl = useIntl();
  const scope = useContentImageScope();
  const queryClient = useQueryClient();
  const audioRef = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const audio = audioRef.current;
    return () => {
      if (!audio) return;
      audio.pause();
      releaseMediaPlayback(audio);
    };
  }, []);

  const toggle = async () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (!audio.paused) return audio.pause();
    try {
      const url = await readRecordingUrl(queryClient, source, scope);
      if (audio.isConnected) await playMediaUrl(audio, url);
    } catch (error) {
      toastFailure(
        intl.formatMessage({
          id: "components.recordingPill.playFailed",
          defaultMessage: "Couldn’t play this recording",
        }),
        error,
        { id: "recording-play-failed" },
      );
    }
  };

  const PlaybackIcon = playing ? MediaPauseIcon : MediaPlayIcon;
  return (
    <div
      data-recording-pill="true"
      className="flex h-9 w-fit max-w-full items-center gap-1.5 rounded-full bg-token-foreground/5 px-1.5 text-sm text-token-foreground select-none"
    >
      {/* Its words are the message itself. */}
      <audio
        ref={audioRef}
        preload="none"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onTimeUpdate={(event) => setElapsed(event.currentTarget.currentTime)}
        onEnded={() => setElapsed(0)}
      />
      <button
        type="button"
        className={BUTTON_CLASS}
        aria-label={
          playing
            ? intl.formatMessage({
                id: "components.recordingPill.pause",
                defaultMessage: "Pause dictation",
              })
            : intl.formatMessage({
                id: "components.recordingPill.play",
                defaultMessage: "Play dictation",
              })
        }
        onClick={() => void toggle()}
      >
        <PlaybackIcon className="icon-xs" />
      </button>
      <span className="truncate">
        {intl.formatMessage({
          id: "components.recordingPill.label",
          defaultMessage: "Dictation",
        })}
      </span>
      <span className="pr-1.5 text-token-description-foreground tabular-nums">
        {displayTime(elapsed || durationMs / 1000)}
      </span>
      {error ? (
        <span role="alert" className="shrink-0 text-xs text-danger">
          {error}
        </span>
      ) : null}
      {onRemove ? (
        <button
          type="button"
          className={BUTTON_CLASS}
          aria-label={intl.formatMessage({
            id: "components.recordingPill.remove",
            defaultMessage: "Remove dictation",
          })}
          onClick={onRemove}
        >
          <CloseIcon className="icon-2xs" />
        </button>
      ) : null}
    </div>
  );
}
