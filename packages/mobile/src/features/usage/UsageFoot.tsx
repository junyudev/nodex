import { describeUsageMeter, type UsageAccount } from "@nodex/mobile-protocol";

import { navigationRef } from "../../navigation/types";
import { Tap } from "../../ui/primitives";
import { useNow } from "../../ui/use-now";
import { UsageRing } from "./UsageRing";
import { usageSummary } from "./usage-presentation";

/**
 * The accounts' rings in one row at the foot of the menu, in the order the desktop's rail stands
 * them. The row is one control: a ring is a glance, and what it means is a tap away.
 */
export const UsageFoot = ({ accounts }: { readonly accounts: readonly UsageAccount[] }) => {
  const now = useNow();
  const views = accounts.map((account) => describeUsageMeter(account, now));
  return (
    <Tap
      accessibilityLabel={`Usage: ${views.map(usageSummary).join("; ")}`}
      className="mx-2.5 min-h-12 flex-row flex-wrap items-center gap-x-3 gap-y-2.5 rounded-xl px-2.5 py-2"
      pressedClassName="active:bg-fill"
      onPress={() => navigationRef.navigate("Usage")}
    >
      {views.map((view, index) => (
        <UsageRing key={index} view={view} />
      ))}
    </Tap>
  );
};
