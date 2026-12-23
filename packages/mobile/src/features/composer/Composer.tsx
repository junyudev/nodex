import { useState, type ReactNode } from "react";
import { View } from "react-native";
import Animated from "react-native-reanimated";

import { useHosts, type LocalImage } from "../../runtime";
import { cn } from "../../ui/cn";
import { useFootInset } from "../../ui/ComposerLayout";
import { Glass } from "../../ui/glass";
import { Icon } from "../../ui/icons";
import { Field, IconButton, Tap, lightTap } from "../../ui/primitives";
import { showFailure, showSnack } from "../../ui/snackbar";
import { AttachChips, AttachedImage, AttachmentStrip, type PickImages } from "./attachments";
import { draftText } from "./draft-text";
import { primaryControl } from "./primary-control";
import { composerDraftKey, useDraft, useHomeState } from "../home/home-state";

type SubmitDraft = (
  text: string,
  images: readonly LocalImage[],
) => void | boolean | Promise<boolean>;

/**
 * The floating Composer of every surface. At rest it is one line of glass. While in use it opens to
 * text above a row of controls, which is also where `chips` say where this goes.
 */
export const Composer = ({
  draftKey: composerKey,
  placeholder,
  chips,
  chipsPinned = false,
  choices,
  canSend = true,
  sending = false,
  onSend,
  onSendLongPress,
  onStop,
  stopUnavailableReason = null,
  sendLabel = "Send",
  sendHint,
  autoFocus,
  canAttach = true,
}: {
  readonly draftKey: string;
  readonly placeholder: string;
  /** Pickers beside the attach control; they say where this goes. */
  readonly chips?: ReactNode;
  /** Keeps the chips in view at rest, while one holds a choice the next message will carry. */
  readonly chipsPinned?: boolean;
  /**
   * One of the chips opened into what it offers, such as a model's efforts. While present it has
   * the whole line beside send, so the choices are not crowded by controls that can wait.
   */
  readonly choices?: ReactNode;
  /** Whether the Host can take this now, apart from there being something to send. */
  readonly canSend?: boolean;
  readonly sending?: boolean;
  /** False keeps the draft. A deferred refusal restores it if the Composer is still empty. */
  readonly onSend: SubmitDraft;
  /** A second way to send, such as waiting behind a Run instead of redirecting it. */
  readonly onSendLongPress?: SubmitDraft;
  /** When present and the Composer is empty, the primary control stops the Run. */
  readonly onStop?: () => void;
  /**
   * Why the reader may not stop the Run, without `onStop`: the empty Composer still shows Stop,
   * unavailable, and tapping it says why.
   */
  readonly stopUnavailableReason?: string | null;
  readonly sendLabel?: string;
  /** What pressing and holding send does, for those who cannot see it tried. */
  readonly sendHint?: string;
  readonly autoFocus?: boolean;
  /** Whether what this sends can carry photos. */
  readonly canAttach?: boolean;
}) => {
  const { activeHostId } = useHosts();
  const draftKey = composerDraftKey(activeHostId, composerKey);
  const draft = useDraft(draftKey);
  const setDraft = useHomeState((state) => state.setDraft);
  const clearDraft = useHomeState((state) => state.clearDraft);
  const [attaching, setAttaching] = useState(false);
  const [focused, setFocused] = useState(false);
  const inset = useFootInset();

  const hasContent = draft.text.trim().length > 0 || draft.images.length > 0;
  const control = primaryControl({
    hasContent,
    canSend,
    sending,
    canStop: onStop !== undefined,
    stopUnavailableReason,
  });
  const { ready } = control;
  const stopping = control.kind === "stop";
  const stopReason = control.kind === "stop" ? control.unavailableReason : null;
  const open = attaching || (chips !== undefined && (focused || hasContent || chipsPinned));

  const addImages = async (pick: PickImages) => {
    setAttaching(false);
    const images = await pick();
    if (images.length > 0) setDraft(draftKey, { images: [...draft.images, ...images] });
  };

  const submit = (send: SubmitDraft) => {
    const sent = useHomeState.getState().drafts[draftKey];
    if (!sent) return;
    const text = draftText(sent.text);
    if (!text && !sent.images.length) return;
    lightTap();
    let result;
    try {
      result = send(text, sent.images);
    } catch (cause) {
      showFailure("That wasn't saved", cause);
      return;
    }
    if (result === false) return;
    clearDraft(draftKey);
    // Chat sends hand the message to the runtime immediately. Home can still refuse later.
    if (typeof result !== "object") return;
    void result
      .catch((cause: unknown) => {
        showFailure("That wasn't saved", cause);
        return false;
      })
      .then((accepted) => {
        if (accepted !== false) return;
        const current = useHomeState.getState().drafts[draftKey];
        if (!current?.text && !current?.images.length) setDraft(draftKey, sent);
      });
  };

  const attachControl = canAttach ? (
    <IconButton
      className="h-10 w-10"
      color="ink"
      label={attaching ? "Close attachments" : "Attach"}
      name={attaching ? "close" : "plus"}
      size={22}
      onPress={() => setAttaching(!attaching)}
    />
  ) : null;

  const sendControl = (
    <Tap
      accessibilityLabel={stopping ? "Stop" : sendLabel}
      accessibilityState={{ disabled: !ready }}
      {...(stopReason !== null
        ? { accessibilityHint: stopReason }
        : sendHint && !stopping
          ? { accessibilityHint: sendHint }
          : {})}
      // An unavailable Stop still answers a tap with why.
      disabled={!ready && stopReason === null}
      hitSlop={6}
      className={cn(
        "h-10 w-10 items-center justify-center rounded-full",
        !ready ? "border-[0.5px] border-line" : stopping ? "bg-ink" : "bg-accent-solid",
      )}
      onLongPress={
        onSendLongPress && ready && !stopping ? () => submit(onSendLongPress) : undefined
      }
      onPress={() => {
        if (stopping) {
          lightTap();
          if (stopReason !== null) showSnack({ text: stopReason });
          else onStop?.();
          return;
        }
        if (ready) submit(onSend);
      }}
    >
      <Icon
        name={stopping ? "stop" : "arrowUp"}
        size={stopping ? 18 : 20}
        color={!ready ? "ink-3" : stopping ? "surface" : "on-accent"}
      />
    </Tap>
  );

  return (
    <Animated.View style={inset} className="px-4" pointerEvents="box-none">
      <Glass radius={25}>
        {draft.images.length > 0 ? (
          <AttachmentStrip className="gap-1.5 px-2.5 pt-2.5">
            {draft.images.map((image) => (
              <AttachedImage
                key={image.uri}
                uri={image.uri}
                name={image.name}
                onRemove={() =>
                  setDraft(draftKey, {
                    images: draft.images.filter((candidate) => candidate.uri !== image.uri),
                  })
                }
              />
            ))}
          </AttachmentStrip>
        ) : null}
        {/* The field keeps its place in the tree as the controls move, so it never loses focus. */}
        <View className="flex-row items-end p-[5px]">
          {open ? null : attachControl}
          <Field
            accessibilityLabel={placeholder}
            autoFocus={autoFocus}
            className={cn(
              "max-h-36 min-h-10 flex-1 py-[9.75px] text-base text-ink",
              open ? "px-2.5" : "px-1",
            )}
            multiline
            onBlur={() => setFocused(false)}
            onChangeText={(text) => setDraft(draftKey, { text })}
            onFocus={() => setFocused(true)}
            textAlignVertical="top"
            value={draft.text}
          />
          {open ? null : sendControl}
        </View>
        {open ? (
          <View className="flex-row items-center gap-1 px-[5px] pb-[5px]">
            {choices && !attaching ? null : attachControl}
            <View
              className={cn(
                "flex-1 flex-row items-center gap-1 overflow-hidden",
                choices && !attaching && "pl-[5px]",
              )}
            >
              {attaching ? (
                <AttachChips onPick={(pick) => void addImages(pick)} />
              ) : (
                (choices ?? chips)
              )}
            </View>
            {sendControl}
          </View>
        ) : null}
      </Glass>
    </Animated.View>
  );
};
