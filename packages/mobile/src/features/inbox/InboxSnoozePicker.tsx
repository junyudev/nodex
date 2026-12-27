import { useState } from "react";
import { ScrollView, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { ScreenProps } from "../../navigation/types";
import { Row, RowGroup, SectionLabel, Txt } from "../../ui/primitives";
import { useAgentCatalog } from "../../runtime";
import { offeredInboxSnoozes } from "./inbox-snooze-time";
import { handlePassedReturnTime, useDecide } from "./use-decide";

export const InboxSnoozePicker = ({ route, navigation }: ScreenProps<"InboxSnoozePicker">) => {
  const { pageId, expired, proposal, untilWoken } = route.params;
  const { catalog } = useAgentCatalog();
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const [now, setNow] = useState(() => new Date());
  const [passed, setPassed] = useState(expired ?? false);
  const [saving, setSaving] = useState(false);
  const decide = useDecide();

  const choose = async (until: string | null) => {
    if (saving) return;
    setSaving(true);
    const saved = await decide(
      pageId,
      proposal && until
        ? { type: "accept", ...proposal, snoozedUntil: until }
        : { type: "snooze", until },
      "Snoozed",
      (cause) =>
        handlePassedReturnTime(cause, () => {
          setPassed(true);
          setNow(new Date());
        }),
      { type: "wake" },
    );
    setSaving(false);
    if (saved && navigation.isFocused()) navigation.goBack();
  };

  return (
    <ScrollView
      contentContainerClassName="px-4 pt-7"
      contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) }}
      style={{ maxHeight: height * 0.8 }}
    >
      <SectionLabel>Snooze</SectionLabel>
      {passed ? (
        <Txt accessibilityLiveRegion="polite" className="px-1 pb-3 text-sm text-ink-2">
          That return time has passed. Choose a new time.
        </Txt>
      ) : null}
      <RowGroup>
        {offeredInboxSnoozes(catalog?.snoozeOptions, now).map(({ label, snoozedUntil }) => (
          <Row
            key={label}
            label={label}
            disabled={saving}
            onPress={() => void choose(snoozedUntil)}
          />
        ))}
        {untilWoken ? (
          <Row label="Until I wake it" disabled={saving} onPress={() => void choose(null)} />
        ) : null}
      </RowGroup>
    </ScrollView>
  );
};
