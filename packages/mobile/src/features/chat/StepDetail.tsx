import type { EditedFile } from "@nodex/mobile-protocol";
import * as Clipboard from "expo-clipboard";
import { useEffect, useState, type ReactNode } from "react";
import { ScrollView, View } from "react-native";

import { Markdown, type MarkdownActions } from "../../markdown/Markdown";
import { cn } from "../../ui/cn";
import { Icon } from "../../ui/icons";
import { IconButton, lightTap, Mono, SectionLabel, Tap, Txt } from "../../ui/primitives";
import { diffRuns, formatDuration, stepIcon, stepOutcome, type Step } from "./steps";
import { LineCounts } from "./WorkRow";

/** Code and output keep a size at which about 45 columns fit a phone. */
const CODE = "text-[13px] leading-[19px]";
const COPIED_MS = 1_500;

const CopyButton = ({ text, label }: { readonly text: string; readonly label: string }) => {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const reset = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(reset);
  }, [copied]);
  return (
    <IconButton
      name={copied ? "check" : "copy"}
      label={copied ? "Copied" : `Copy ${label.toLowerCase()}`}
      color="ink-3"
      size={16}
      onPress={() => {
        lightTap();
        void Clipboard.setStringAsync(text).then(() => setCopied(true));
      }}
    />
  );
};

const Panel = ({
  header,
  children,
}: {
  readonly header: ReactNode;
  readonly children?: ReactNode;
}) => (
  <View className="overflow-hidden rounded-2xl border-[0.5px] border-line bg-surface-2">
    <View className="min-h-9 flex-row items-center gap-2 pl-3.5 pr-1">{header}</View>
    {children}
  </View>
);

/** Text as it was written, with its columns: a command wraps, and what it wrote scrolls sideways. */
const TextPanel = ({
  label,
  text,
  wrap = false,
  truncated = false,
}: {
  readonly label: string;
  readonly text: string;
  readonly wrap?: boolean;
  readonly truncated?: boolean;
}) => {
  // The line break that ends most output would show as an empty line.
  const shown = text.trimEnd();
  const body = (
    <Mono selectable className={CODE}>
      {truncated ? `…\n${shown}` : shown}
    </Mono>
  );
  return (
    <Panel
      header={
        <>
          <Txt className="flex-1 text-xs font-medium text-ink-3">{label}</Txt>
          <CopyButton text={text} label={label} />
        </>
      }
    >
      {wrap ? (
        <View className="px-3.5 pb-3">{body}</View>
      ) : (
        <ScrollView horizontal contentContainerClassName="px-3.5 pb-3">
          {body}
        </ScrollView>
      )}
    </Panel>
  );
};

/** The lines of one file's diff drawn before the rest is asked for. */
const DIFF_LINES = 400;

const RUN_STYLES = {
  added: "bg-success-soft",
  removed: "bg-danger-soft",
  context: "",
  gap: "text-ink-3",
} as const;

const FilePanel = ({ file }: { readonly file: EditedFile }) => {
  const [limit, setLimit] = useState(DIFF_LINES);
  const { runs, hiddenLines } = diffRuns(file.diff ?? "", limit);
  const changed = (file.additions ?? 0) + (file.deletions ?? 0) > 0;
  return (
    <Panel
      header={
        <>
          <Txt
            selectable
            className="flex-1 py-2 text-[13px] font-medium leading-[18px]"
            numberOfLines={3}
          >
            {file.previousPath ? `${file.previousPath} → ${file.path}` : file.path}
          </Txt>
          {changed ? (
            <LineCounts
              additions={file.additions ?? 0}
              deletions={file.deletions ?? 0}
              className="pr-2.5"
            />
          ) : null}
        </>
      }
    >
      {file.diff ? (
        <ScrollView horizontal contentContainerClassName="min-w-full">
          <View className="min-w-full bg-surface pb-1.5 pt-1.5">
            {runs.map((run, index) => (
              <Mono
                key={index}
                selectable
                className={cn(CODE, "px-3.5", run.kind === "gap" && "py-1", RUN_STYLES[run.kind])}
              >
                {run.text}
              </Mono>
            ))}
          </View>
        </ScrollView>
      ) : changed ? (
        <Txt className="px-3.5 pb-3 text-sm text-ink-3">This change is too large to show here.</Txt>
      ) : null}
      {hiddenLines > 0 ? (
        <Tap
          className="min-h-11 items-center justify-center border-t-[0.5px] border-line"
          onPress={() => setLimit(Number.POSITIVE_INFINITY)}
        >
          <Txt className="text-sm text-accent">
            Show {hiddenLines} more {hiddenLines === 1 ? "line" : "lines"}
          </Txt>
        </Tap>
      ) : null}
    </Panel>
  );
};

const Prose = ({
  label,
  text,
  actions,
}: {
  readonly label?: string;
  readonly text: string;
  readonly actions: MarkdownActions;
}) => (
  <View>
    {label ? <SectionLabel>{label}</SectionLabel> : null}
    <Markdown text={text} actions={actions} webPictures="linked" />
  </View>
);

/** What a step was given, called what it is for each kind of step. */
const inputLabel = ({ action, category }: Step): string => {
  if (action?.type === "command" || category === "command") return "Command";
  if (action?.type === "tool" || category === "tool") return "Arguments";
  if (category === "web") return "Looked up";
  // An exploring command shows the command it ran; a tool that explores, where it looked.
  return action?.type === "explore" ? "Looked at" : "Details";
};

/** An opened step's own words and results, laid out for the kind of step it is. */
export const StepDetail = ({
  item,
  pictures,
  actions,
}: {
  readonly item: Step;
  /** The pictures it showed, beneath what it says it did. */
  readonly pictures: ReactNode;
  readonly actions: MarkdownActions;
}) => {
  const { action, category, detail, output } = item;
  const command = action?.type === "command";
  const outcome = [stepOutcome(item), formatDuration(item.durationMs)].filter(Boolean).join(" · ");
  const failed = item.status === "failed";
  const agent = category === "agent";
  const files = action?.type === "edit" ? action.files : null;
  // A web search names what it looked for in its title; a page it read has its address beside it.
  const titled = category === "web" && detail !== null && item.title.includes(detail);
  const given = files ? (
    files.map((file) => <FilePanel key={file.path} file={file} />)
  ) : detail === null || titled ? null : agent || category === "plan" ? (
    <Prose label={agent ? "Task" : undefined} text={detail} actions={actions} />
  ) : (
    <TextPanel label={inputLabel(item)} text={detail} wrap />
  );
  // What a Nodex tool read is the point of opening it; the call that asked for it follows.
  const answerFirst =
    action?.type === "tool" && Boolean(output) && item.outputFormat === "markdown";
  return (
    <View className="gap-3">
      <View className="gap-0.5">
        {command ? null : (
          <View className="flex-row items-start gap-2">
            <View className="h-[25px] justify-center">
              <Icon
                name={failed ? "warning" : stepIcon(item)}
                size={17}
                color={failed ? "danger" : "ink-2"}
              />
            </View>
            <Txt selectable className="flex-1 font-medium">
              {item.title}
            </Txt>
          </View>
        )}
        {outcome ? (
          <Txt
            className={cn(
              "text-sm",
              failed ? "text-danger" : "text-ink-3",
              // Beneath the title's words, past its icon.
              !command && "pl-[25px]",
            )}
          >
            {outcome}
          </Txt>
        ) : null}
      </View>
      {answerFirst ? null : given}
      {pictures}
      {output ? (
        item.outputFormat === "markdown" ? (
          <Prose label={agent ? "Result" : undefined} text={output} actions={actions} />
        ) : (
          <TextPanel
            label={failed && !command ? "Error" : "Output"}
            text={output}
            truncated={item.outputTruncated}
          />
        )
      ) : command && item.status === "done" ? (
        <Txt className="text-sm text-ink-3">No output</Txt>
      ) : null}
      {answerFirst ? given : null}
    </View>
  );
};
