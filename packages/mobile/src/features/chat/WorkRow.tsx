import { useState } from "react";
import { View } from "react-native";

import { useRootNavigation } from "../../navigation/types";
import { cn } from "../../ui/cn";
import { Icon } from "../../ui/icons";
import { Mono, Spinner, Tap, Txt } from "../../ui/primitives";
import { ImageStrip, UnavailablePictures } from "./ChatImages";
import { galleryImages, workImagePreview } from "./chat-images";
import { commandParts, formatDuration, stepIcon } from "./steps";
import { stepTitle, type TranscriptRow, type WorkItem } from "./transcript-rows";

type Work = Extract<TranscriptRow, { type: "work" }>;

/** A step's picture in an opened run of work. */
const STEP_THUMBNAIL = 48;
const WORK_THUMBNAIL = (STEP_THUMBNAIL * 3) / 4;
const STEP_ICON = 15;
/** Mono letters stand taller than the text beside them. */
const CODE = "text-[13px] leading-[20px]";

export const LineCounts = ({
  additions,
  deletions,
  className,
}: {
  readonly additions: number;
  readonly deletions: number;
  readonly className?: string;
}) => (
  <Txt
    accessibilityLabel={`${additions} lines added, ${deletions} removed`}
    className={cn("text-[13px] leading-[20px]", className)}
    style={{ fontVariant: ["tabular-nums"] }}
  >
    {additions > 0 ? <Txt className="text-[13px] text-success">+{additions}</Txt> : null}
    {additions > 0 && deletions > 0 ? " " : null}
    {deletions > 0 ? <Txt className="text-[13px] text-danger">−{deletions}</Txt> : null}
  </Txt>
);

/** What a step amounts to, beside its title: the lines it changed or the time it took. */
const StepMeasure = ({ item }: { readonly item: WorkItem }) => {
  if (item.kind === "thinking") return null;
  const lines = item.action?.type === "edit" ? item.action.lines : null;
  if (lines && lines.additions + lines.deletions > 0)
    return <LineCounts additions={lines.additions} deletions={lines.deletions} />;
  const duration =
    item.category === "command" || item.category === "agent"
      ? formatDuration(item.durationMs)
      : null;
  return duration ? <Txt className="text-[13px] leading-[20px] text-ink-3">{duration}</Txt> : null;
};

/** What kind of step it is, or how it is going, in one column whichever it shows. */
const StepMark = ({
  item,
  running,
}: {
  /** The step itself, or null for a stretch of several. */
  readonly item: WorkItem | null;
  readonly running: boolean;
}) => {
  const failed = item?.kind === "activity" && item.status === "failed";
  const icon =
    item === null
      ? "check"
      : item.kind === "thinking"
        ? "thought"
        : failed
          ? "warning"
          : stepIcon(item);
  return (
    <View className="h-5 items-center justify-center" style={{ width: STEP_ICON }}>
      {running ? (
        <Spinner size="small" />
      ) : (
        <Icon name={icon} size={STEP_ICON} color={failed ? "danger" : "ink-3"} />
      )}
    </View>
  );
};

/** A sentence with the command in it set as code. */
const Sentence = ({ item, title }: { readonly item: WorkItem | null; readonly title: string }) => {
  const parts = item?.kind === "activity" ? commandParts(item) : null;
  if (!parts) return title;
  const [before, line, after] = parts;
  return (
    <>
      {before}
      <Mono className={cn(CODE, "text-ink-3")}>{line}</Mono>
      {after}
    </>
  );
};

const StepPictures = ({ item }: { readonly item: WorkItem }) =>
  item.kind === "thinking" ? null : (
    <>
      <ImageStrip
        className="mb-1 mt-0.5"
        images={galleryImages(item.images)}
        size={STEP_THUMBNAIL}
        style={{ marginLeft: STEP_ICON + 8 }}
      />
      <UnavailablePictures
        className="mb-1 mt-0.5"
        pictures={item.unavailableImages}
        style={{ marginLeft: STEP_ICON + 8 }}
      />
    </>
  );

/** One step of an opened run of work: a command by itself, anything else by its sentence. */
const WorkStep = ({
  item,
  live,
  sessionId,
}: {
  readonly item: WorkItem;
  readonly live: boolean;
  readonly sessionId: string;
}) => {
  const navigation = useRootNavigation();
  const command = item.kind === "activity" ? commandParts(item)?.[1] : null;
  const running = live && (item.kind === "activity" ? item.status === "running" : item.streaming);
  return (
    <View>
      <Tap
        accessibilityLabel={
          item.kind === "activity" && item.status === "failed"
            ? `Failed: ${stepTitle(item)}`
            : stepTitle(item)
        }
        className="flex-row items-start gap-2 py-1.5"
        onPress={() => navigation.navigate("ChatItem", { sessionId, itemId: item.id })}
      >
        <StepMark item={item} running={running} />
        {command ? (
          <Mono className={cn(CODE, "flex-1 text-ink-2")} numberOfLines={2}>
            {command}
          </Mono>
        ) : (
          <Txt
            className="flex-1 text-sm text-ink-2"
            numberOfLines={item.kind === "thinking" ? 3 : 2}
          >
            {stepTitle(item)}
          </Txt>
        )}
        <StepMeasure item={item} />
      </Tap>
      {/* Beside the step rather than inside it, so each picture is its own control. */}
      <StepPictures item={item} />
    </View>
  );
};

/**
 * A stretch of work on one line. The only step of a stretch is that line, and opens at a tap; more
 * than one unfold beneath it.
 */
export const WorkRow = ({ row, sessionId }: { readonly row: Work; readonly sessionId: string }) => {
  const navigation = useRootNavigation();
  const [open, setOpen] = useState(false);
  const only = row.items.length === 1 ? (row.items[0] ?? null) : null;
  const expanded = open && only === null;
  const { thumbnails, remaining } = workImagePreview(expanded ? [] : row.images);
  const toggle = () => setOpen((value) => !value);
  const press = only
    ? () => navigation.navigate("ChatItem", { sessionId, itemId: only.id })
    : toggle;
  return (
    <View className="px-4 pt-4">
      <View className="flex-row items-center">
        <Tap
          accessibilityState={only ? undefined : { expanded: open }}
          accessibilityHint={remaining > 0 ? `${remaining} more pictures` : undefined}
          className="min-w-0 flex-1 flex-row items-center gap-1.5 self-stretch pr-2"
          onPress={press}
        >
          <StepMark item={only} running={row.running} />
          <Txt className="shrink text-sm text-ink-3" numberOfLines={1}>
            <Sentence item={row.current} title={row.title} />
          </Txt>
          {only ? <StepMeasure item={only} /> : null}
          {only === null && row.failedCount > 0 ? (
            <Txt className="text-sm text-danger">{row.failedCount} failed</Txt>
          ) : null}
          <Icon name={expanded ? "chevronDown" : "chevronRight"} size={13} color="ink-3" />
        </Tap>
        <ImageStrip
          className="min-h-11 flex-nowrap items-center"
          images={thumbnails}
          size={WORK_THUMBNAIL}
          sequence={row.images}
        />
        {remaining > 0 ? (
          <Tap
            accessible={false}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            className="justify-center self-stretch pl-2"
            onPress={press}
          >
            <Txt className="text-xs text-ink-3" numberOfLines={1}>
              +{remaining}
            </Txt>
          </Tap>
        ) : null}
      </View>
      {only ? <UnavailablePictures className="mt-1.5" pictures={unavailable(only)} /> : null}
      {expanded ? (
        <View className="mt-1 border-l-[0.5px] border-line pl-3">
          {row.items.map((item) => (
            <WorkStep key={item.id} item={item} live={row.running} sessionId={sessionId} />
          ))}
        </View>
      ) : null}
    </View>
  );
};

const unavailable = (item: WorkItem) => (item.kind === "activity" ? item.unavailableImages : []);
