import {
  describeUsageRing,
  drawUsageRing,
  drawUsageRingHalfMark,
  USAGE_RING_VIEW_BOX,
  type UsageAccount,
  type UsageRingHalf,
  type UsageRingStroke,
  type UsageView,
} from "@nodex/mobile-protocol";
import { View } from "react-native";
import Svg, { Path } from "react-native-svg";

import { Icon, NodexMark, type IconName } from "../../ui/icons";
import { useColor, type ColorToken } from "../../ui/tokens";

const MARKS: Readonly<Record<string, IconName>> = {
  openai: "openai",
  claude: "claude",
  antigravity: "antigravity",
  workbuddy: "workbuddy",
  opencode: "opencode",
  deepseek: "deepseek",
  moonshot: "moonshot",
  zhipu: "zhipu",
  minimax: "minimax",
  custom: "apiKey",
};

const TONE: Readonly<Record<UsageRingStroke["tone"], ColorToken>> = {
  ink: "ink",
  low: "warning",
  critical: "danger",
};

const Stroke = ({ stroke }: { readonly stroke: UsageRingStroke }) => (
  <Path
    d={stroke.path}
    stroke={useColor(TONE[stroke.tone])}
    strokeLinecap="round"
    strokeOpacity={stroke.opacity}
    strokeWidth={stroke.width}
    {...(stroke.dash ? { strokeDasharray: [...stroke.dash] } : {})}
    {...(stroke.dashOffset === undefined ? {} : { strokeDashoffset: stroke.dashOffset })}
  />
);

const Strokes = ({
  strokes,
  size,
}: {
  readonly strokes: readonly UsageRingStroke[];
  readonly size: number;
}) => (
  <Svg width={size} height={size} viewBox={USAGE_RING_VIEW_BOX} fill="none">
    {strokes.map((stroke) => (
      <Stroke key={`${stroke.part}:${stroke.half}`} stroke={stroke} />
    ))}
  </Svg>
);

/** Says which half of the ring a limit is, beside its name. */
export const UsageHalfMark = ({
  half,
  tone,
}: {
  readonly half: UsageRingHalf | null;
  readonly tone: UsageRingStroke["tone"];
}) => <Strokes strokes={drawUsageRingHalfMark(half, tone)} size={13} />;

/**
 * What is left of an account, as the desktop's rail draws it: the account's mark inside its ring.
 * Only a low side takes color. It always stands beside words that say the same.
 */
export const UsageRing = ({
  view,
  size = 30,
}: {
  readonly view: UsageView<UsageAccount>;
  readonly size?: number;
}) => {
  const ring = describeUsageRing(view);
  const unread = ring.gauge.kind === "whole" && ring.gauge.level === "unknown";
  const { mark } = view.reading;
  const markSize = Math.round(size / 2);
  return (
    <View className="items-center justify-center" style={{ width: size, height: size }}>
      <View className="absolute inset-0">
        <Strokes strokes={drawUsageRing(ring.gauge, ring.faded)} size={size} />
      </View>
      <View className={unread || ring.faded ? "opacity-60" : undefined}>
        {mark === "nodex" ? (
          <NodexMark size={markSize} />
        ) : (
          <Icon
            name={Object.hasOwn(MARKS, mark) ? MARKS[mark]! : "otherAgent"}
            size={markSize}
            color="ink-2"
          />
        )}
      </View>
      {ring.alert ? (
        <View className="absolute right-0 top-0 h-[7px] w-[7px] rounded-full bg-warning" />
      ) : null}
    </View>
  );
};
