import { Image } from "expo-image";
import * as ImagePicker from "expo-image-picker";
import type { ReactNode } from "react";
import { Alert, ScrollView, View } from "react-native";

import type { LocalImage } from "../../runtime";
import { Icon } from "../../ui/icons";
import { Chip, Tap } from "../../ui/primitives";

/** Where photos come from; each asks the system, and answers with none when the person backs out. */
export type PickImages = () => Promise<readonly LocalImage[]>;

const assetToImage = (asset: ImagePicker.ImagePickerAsset, index: number): LocalImage => ({
  uri: asset.uri,
  name: asset.fileName ?? `photo-${Date.now()}-${index}.jpg`,
  mimeType: asset.mimeType ?? "image/jpeg",
  width: asset.width,
  height: asset.height,
});

const pickFromLibrary: PickImages = async () => {
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ["images"],
    allowsMultipleSelection: true,
    selectionLimit: 6,
    quality: 1,
  });
  return result.canceled ? [] : result.assets.map(assetToImage);
};

const takePhoto: PickImages = async () => {
  const permission = await ImagePicker.requestCameraPermissionsAsync();
  if (!permission.granted) {
    Alert.alert(
      "Camera access is off",
      "Allow Nodex to use the camera in Settings to take a photo.",
    );
    return [];
  }
  const result = await ImagePicker.launchCameraAsync({ mediaTypes: ["images"], quality: 1 });
  return result.canceled ? [] : result.assets.map(assetToImage);
};

/** The two ways to add photos to what is being written. */
export const AttachChips = ({
  disabled,
  onPick,
}: {
  readonly disabled?: boolean;
  readonly onPick: (pick: PickImages) => void;
}) => (
  <>
    <Chip disabled={disabled} icon="photo" label="Photos" onPress={() => onPick(pickFromLibrary)} />
    <Chip disabled={disabled} icon="camera" label="Camera" onPress={() => onPick(takePhoto)} />
  </>
);

const TILE = { width: 64, height: 64, borderRadius: 14 };

/** One photo of what is being written, and the way to take it out. */
export const AttachedImage = ({
  uri,
  name,
  failed = false,
  disabled,
  onRemove,
}: {
  /** Null until its bytes are here. */
  readonly uri: string | null;
  readonly name: string;
  readonly failed?: boolean;
  readonly disabled?: boolean;
  readonly onRemove: () => void;
}) => (
  <View>
    {uri ? (
      <Image
        source={{ uri }}
        accessibilityLabel={name}
        contentFit="cover"
        transition={0}
        style={TILE}
      />
    ) : (
      <View
        accessibilityLabel={name}
        accessible
        className="items-center justify-center bg-surface-3"
        style={TILE}
      >
        {failed ? <Icon name="warning" size={20} color="ink-3" /> : null}
      </View>
    )}
    <Tap
      accessibilityLabel={`Remove ${name}`}
      disabled={disabled}
      hitSlop={8}
      className="absolute right-1 top-1 h-5 w-5 items-center justify-center rounded-full bg-ink"
      onPress={onRemove}
    >
      <Icon name="close" size={12} color="surface" />
    </Tap>
  </View>
);

/** The photos of what is being written, in one line beside its words. */
export const AttachmentStrip = ({
  className,
  children,
}: {
  readonly className: string;
  readonly children: ReactNode;
}) => (
  <ScrollView
    horizontal
    keyboardShouldPersistTaps="handled"
    showsHorizontalScrollIndicator={false}
    className="grow-0"
    contentContainerClassName={className}
  >
    {children}
  </ScrollView>
);
