import type { AgentEffort } from "@nodex/mobile-protocol";
import { ScrollView } from "react-native";

import { Chip, lightTap } from "../../ui/primitives";

/**
 * How hard a model reasons, as one line of choices beside whatever they belong to: a Composer's
 * controls or a sheet's rows. The line scrolls when a model offers more than fit.
 */
export const EffortPills = ({
  efforts,
  selected,
  onChoose,
}: {
  readonly efforts: readonly AgentEffort[];
  readonly selected: string | null;
  /** Called for the one already in force as well, so a tap always answers. */
  readonly onChoose: (effort: string) => void;
}) => (
  <ScrollView
    horizontal
    accessibilityLabel="Reasoning effort"
    accessibilityRole="radiogroup"
    className="shrink grow-0"
    contentContainerClassName="gap-1.5"
    keyboardShouldPersistTaps="handled"
    showsHorizontalScrollIndicator={false}
  >
    {efforts.map((effort) => {
      const chosen = effort.id === selected;
      return (
        <Chip
          key={effort.id}
          label={effort.label}
          selected={chosen}
          accessibilityRole="radio"
          accessibilityState={{ checked: chosen }}
          onPress={() => {
            lightTap();
            onChoose(effort.id);
          }}
        />
      );
    })}
  </ScrollView>
);
