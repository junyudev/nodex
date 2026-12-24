import { describeUsageMeter, type UsageAccount } from "@nodex/mobile-protocol";
import { ScrollView, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useUsage } from "../../runtime";
import { cn } from "../../ui/cn";
import { EmptyState, Txt } from "../../ui/primitives";
import { useNow } from "../../ui/use-now";
import { UsageHalfMark, UsageRing } from "./UsageRing";
import {
  usageAccountLine,
  usageLines,
  usageReadLine,
  type UsageLine,
  type UsageTone,
} from "./usage-presentation";

const TEXT: Readonly<Record<UsageTone, string>> = {
  ink: "text-ink",
  warning: "text-warning",
  danger: "text-danger",
  faint: "text-ink-3",
};

const HALF_TONE = {
  ink: "ink",
  warning: "low",
  danger: "critical",
  faint: "ink",
} as const satisfies Readonly<Record<UsageTone, string>>;

/** What is left, full when nothing is spent, and colored only once it runs low. */
const LevelBar = ({
  bar,
  faded,
}: {
  readonly bar: NonNullable<UsageLine["bar"]>;
  readonly faded: boolean;
}) => (
  <View
    className={cn(
      "h-1 overflow-hidden rounded-full",
      bar === "unknown" || bar.severity === "normal"
        ? "bg-fill"
        : bar.severity === "low"
          ? "bg-warning/25"
          : "bg-danger/25",
    )}
  >
    {bar === "unknown" ? null : (
      <View
        className={cn(
          "h-full rounded-full",
          bar.severity === "normal"
            ? "bg-ink-3"
            : bar.severity === "low"
              ? "bg-warning"
              : "bg-danger",
          faded && "opacity-40",
        )}
        style={{ width: `${bar.percent}%` }}
      />
    )}
  </View>
);

const Line = ({ line, faded }: { readonly line: UsageLine; readonly faded: boolean }) => (
  <View accessible className="gap-1.5">
    <View className="flex-row items-baseline gap-2">
      {line.half === undefined ? null : (
        <View className="self-center">
          <UsageHalfMark half={line.half} tone={HALF_TONE[line.tone]} />
        </View>
      )}
      <Txt className="text-sm">{line.label}</Txt>
      <Txt
        className={cn(
          "flex-1 text-xs",
          line.noteTone === "warning" ? "text-warning" : "text-ink-3",
        )}
        numberOfLines={1}
      >
        {line.note}
      </Txt>
      <Txt className={cn("text-sm", TEXT[line.tone])} style={{ fontVariant: ["tabular-nums"] }}>
        {line.value}
      </Txt>
    </View>
    {line.bar ? <LevelBar bar={line.bar} faded={faded} /> : null}
  </View>
);

const Account = ({ account, now }: { readonly account: UsageAccount; readonly now: number }) => {
  const view = describeUsageMeter(account, now);
  const owner = usageAccountLine(account);
  const read = usageReadLine(view, now);
  return (
    <View className="gap-3">
      <View accessible className="flex-row items-center gap-3">
        <UsageRing view={view} />
        <View className="flex-1">
          <View className="flex-row items-baseline gap-2">
            <Txt className="shrink font-medium" numberOfLines={1}>
              {account.title}
            </Txt>
            {read ? (
              <Txt
                className={cn(
                  "ml-auto shrink-0 text-xs",
                  read.failed ? "text-warning" : "text-ink-3",
                )}
              >
                {read.text}
              </Txt>
            ) : null}
          </View>
          {owner ? (
            <Txt className="text-xs text-ink-3" numberOfLines={1}>
              {owner}
            </Txt>
          ) : null}
        </View>
      </View>
      {usageLines(view, now).map((line) => (
        <Line key={line.key} line={line} faded={view.stale} />
      ))}
    </View>
  );
};

/** How much of the window the accounts take before they scroll inside the sheet. */
const SHEET_FRACTION = 0.82;

/** Every account behind the menu's rings: each limit, when it resets, and when it was read. */
export const UsageScreen = () => {
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const accounts = useUsage();
  const now = useNow();
  if (accounts.length === 0) {
    // A sheet that hugs its content has no height of its own for this to fill.
    return (
      <View style={{ height: 240 }}>
        <EmptyState icon="clock" title="No usage to show" />
      </View>
    );
  }
  return (
    <ScrollView
      contentContainerClassName="gap-7 px-5 pt-8"
      contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
      style={{ maxHeight: height * SHEET_FRACTION }}
    >
      {accounts.map((account, index) => (
        <Account key={index} account={account} now={now} />
      ))}
    </ScrollView>
  );
};
