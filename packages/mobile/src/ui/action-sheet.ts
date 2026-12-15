import { ActionSheetIOS, Alert, Platform } from "react-native";

export type SheetAction = { readonly text: string; readonly onPress: () => void };

/** Short native action lists, with Cancel separate from the choices. */
export const showActions = (title: string, actions: readonly SheetAction[]) => {
  if (Platform.OS !== "ios") {
    Alert.alert(title, undefined, [...actions, { text: "Cancel", style: "cancel" }]);
    return;
  }
  ActionSheetIOS.showActionSheetWithOptions(
    {
      title,
      options: [...actions.map(({ text }) => text), "Cancel"],
      cancelButtonIndex: actions.length,
    },
    (index) => actions[index]?.onPress(),
  );
};
