import { usePreventRemove } from "@react-navigation/native";
import { useEffect, useState } from "react";
import { Alert, ScrollView, View } from "react-native";
import Animated from "react-native-reanimated";

import { Markdown } from "../../markdown/Markdown";
import type { ScreenProps } from "../../navigation/types";
import { editInbox, usePictureUri, type LocalImage } from "../../runtime";
import { outcomeUnknown } from "../../runtime/operations";
import { RpcFailure } from "../../runtime/rpc-client";
import { BarControl } from "../../ui/BarControl";
import { ComposerLayout, insetPadding, useFootInset } from "../../ui/ComposerLayout";
import { Icon } from "../../ui/icons";
import { Button, Field, IconButton, Spinner, Txt, lightTap } from "../../ui/primitives";
import {
  AttachChips,
  AttachedImage,
  AttachmentStrip,
  type PickImages,
} from "../composer/attachments";
import { draftText } from "../composer/draft-text";
import { editObstacle } from "./inbox-presentation";
import { useInboxEntry } from "./Suggestion";

/** A photo the message already has, as its Space holds it. */
const KeptImage = ({
  source,
  ...props
}: {
  readonly source: string;
  readonly name: string;
  readonly disabled: boolean;
  readonly onRemove: () => void;
}) => {
  const { uri, error } = usePictureUri(source);
  return <AttachedImage {...props} uri={uri} failed={error !== null} />;
};

/**
 * Rewrites a waiting message with the Composer's text and photos. What a save replaces is the
 * message as it was when this opened, so one that changes meanwhile is never overwritten.
 */
export const EditMessageScreen = ({ route, navigation }: ScreenProps<"EditMessage">) => {
  const { pageId, originalBody, draft } = route.params;
  const [text, setText] = useState(draft.text);
  const [kept, setKept] = useState<readonly string[]>(draft.fileRefs);
  const [added, setAdded] = useState<readonly LocalImage[]>([]);
  const [phase, setPhase] = useState<"writing" | "saving" | "saved">("writing");
  const [failure, setFailure] = useState<{ message: string; unknown: boolean } | null>(null);
  const [showCurrent, setShowCurrent] = useState(false);
  const [current] = useInboxEntry(pageId, undefined);
  const inset = useFootInset();

  const saving = phase === "saving";
  const changed = text !== draft.text || kept.length !== draft.fileRefs.length || added.length > 0;
  // A save whose answer is still due may itself be what changed the message.
  const obstacle =
    phase === "writing" && !failure?.unknown ? editObstacle(current, draft.basis) : null;
  const viewingCurrent = showCurrent && obstacle === "changed";
  const ready =
    phase === "writing" &&
    changed &&
    obstacle === null &&
    (text.trim().length > 0 || kept.length > 0 || added.length > 0);

  usePreventRemove(phase !== "saved" && (changed || saving), ({ data }) =>
    Alert.alert(
      saving ? "Still saving" : "Discard your changes?",
      saving ? "Your changes may be saved even if you leave now." : undefined,
      [
        { text: saving ? "Keep waiting" : "Keep editing", style: "cancel" },
        {
          text: saving ? "Leave" : "Discard",
          style: "destructive",
          onPress: () => navigation.dispatch(data.action),
        },
      ],
    ),
  );
  useEffect(() => {
    if (phase === "saved") navigation.goBack();
  }, [navigation, phase]);

  useEffect(() => {
    const save = () => {
      lightTap();
      setPhase("saving");
      setFailure(null);
      editInbox({
        pageId,
        basis: draft.basis,
        originalBody,
        text: draftText(text),
        keptRefs: kept,
        images: added,
      })
        .then(() => setPhase("saved"))
        .catch((cause: unknown) => {
          setPhase("writing");
          setFailure({
            message: cause instanceof Error ? cause.message : "Your changes weren’t saved.",
            unknown: cause instanceof RpcFailure && outcomeUnknown(cause),
          });
        });
    };
    navigation.setOptions({
      headerLeft: () => (
        <BarControl>
          <IconButton color="ink" label="Cancel" name="close" onPress={() => navigation.goBack()} />
        </BarControl>
      ),
      headerRight: () => (
        <BarControl>
          {saving ? (
            <View accessibilityLabel="Saving" accessible className="h-9 w-9 justify-center">
              <Spinner />
            </View>
          ) : (
            <IconButton
              accessibilityState={{ disabled: !ready }}
              color={ready ? "accent" : "ink-3"}
              disabled={!ready}
              label="Save"
              name="check"
              onPress={save}
            />
          )}
        </BarControl>
      ),
    });
  }, [navigation, saving, ready, pageId, originalBody, draft.basis, text, kept, added]);

  const edit = (change: () => void) => {
    setFailure(null);
    change();
  };
  const addImages = async (pick: PickImages) => {
    const images = await pick();
    if (images.length > 0) edit(() => setAdded((before) => [...before, ...images]));
  };

  return (
    <ComposerLayout
      foot={
        <Animated.View style={inset} className="gap-2.5 px-4 pt-2">
          {failure ? (
            <View accessibilityLiveRegion="polite" className="flex-row items-start gap-1.5">
              <Icon name="warning" size={15} color="danger" />
              <Txt className="flex-1 text-sm text-ink-2">{failure.message}</Txt>
            </View>
          ) : null}
          {viewingCurrent ? null : (
            <View className="flex-row items-center gap-1.5">
              <AttachChips disabled={saving} onPick={(pick) => void addImages(pick)} />
            </View>
          )}
        </Animated.View>
      }
    >
      {(insets) => (
        <View className="flex-1" style={insetPadding(insets)}>
          {obstacle ? (
            <View className="mx-4 flex-row items-center gap-2 rounded-2xl border-[0.5px] border-line py-2 pl-3 pr-2">
              <Txt accessibilityLiveRegion="polite" className="flex-1 text-sm text-ink-2">
                {obstacle === "changed"
                  ? "This message changed elsewhere, so your edit can’t be saved."
                  : "This message was handled elsewhere and can’t be edited now."}
              </Txt>
              {obstacle === "changed" ? (
                <Button
                  compact
                  label={viewingCurrent ? "Your edit" : "View current"}
                  onPress={() => setShowCurrent(!viewingCurrent)}
                />
              ) : null}
            </View>
          ) : null}
          {viewingCurrent && current ? (
            <ScrollView className="flex-1" contentContainerClassName="px-4 py-4">
              <Markdown text={current.body} />
            </ScrollView>
          ) : (
            <>
              {kept.length > 0 || added.length > 0 ? (
                <AttachmentStrip className="gap-1.5 px-4 pt-1">
                  {kept.map((source, index) => (
                    <KeptImage
                      // The same photo can be in a message twice.
                      key={`${source}:${kept.indexOf(source, index) === index ? 0 : index}`}
                      source={source}
                      name={`photo ${index + 1}`}
                      disabled={saving}
                      onRemove={() =>
                        edit(() => setKept(kept.filter((_, candidate) => candidate !== index)))
                      }
                    />
                  ))}
                  {added.map((image) => (
                    <AttachedImage
                      key={image.uri}
                      uri={image.uri}
                      name={image.name}
                      disabled={saving}
                      onRemove={() =>
                        edit(() => setAdded(added.filter(({ uri }) => uri !== image.uri)))
                      }
                    />
                  ))}
                </AttachmentStrip>
              ) : null}
              <Field
                accessibilityLabel="Message"
                autoFocus
                className="flex-1 px-4 pb-2 pt-4 text-base text-ink"
                editable={!saving}
                multiline
                onChangeText={(next) => edit(() => setText(next))}
                textAlignVertical="top"
                value={text}
              />
            </>
          )}
        </View>
      )}
    </ComposerLayout>
  );
};
