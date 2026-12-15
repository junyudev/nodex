import { useHeaderHeight } from "@react-navigation/elements";
import { useState } from "react";
import { View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { ScreenProps } from "../../navigation/types";
import { LIQUID_GLASS } from "../../ui/glass";
import { Icon } from "../../ui/icons";
import { Field } from "../../ui/primitives";
import { ChatsPane } from "./ChatsPane";

/** A visit to history owns its search and never replaces Home's list or Composer. */
export const ChatHistoryScreen = ({ route }: ScreenProps<"ChatHistory">) => {
  const { shelf } = route.params;
  const [query, setQuery] = useState("");
  const header = useHeaderHeight();
  const { bottom } = useSafeAreaInsets();
  return (
    <KeyboardAvoidingView
      className="flex-1 bg-surface"
      behavior="padding"
      keyboardVerticalOffset={LIQUID_GLASS ? 0 : header}
      style={{ paddingTop: LIQUID_GLASS ? header : 0 }}
    >
      <View className="mx-4 my-2 h-10 flex-row items-center gap-2 rounded-xl border-[0.5px] border-outline px-3.5">
        <Icon name="search" size={16} color="ink-3" />
        <Field
          accessibilityLabel={`Search ${shelf} chats`}
          className="h-10 flex-1 text-base text-ink"
          value={query}
          onChangeText={setQuery}
          clearButtonMode="while-editing"
          returnKeyType="search"
        />
      </View>
      <ChatsPane shelf={shelf} query={query} insets={{ top: 0, bottom }} />
    </KeyboardAvoidingView>
  );
};
