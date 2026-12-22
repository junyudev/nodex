import {
  describeUsageRing,
  type UsageAccount,
  type UsageRing as Ring,
  type UsageRingTrack,
  type UsageSeverity,
  type UsageView,
} from "@nodex/mobile-protocol";
import { View } from "react-native";
import Svg, { Circle, G } from "react-native-svg";

import { Icon, NodexMark, type IconName } from "../../ui/icons";
import { useColor, type ColorToken } from "../../ui/tokens";

const RADIUS = 12;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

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

const SEVERITY_COLOR: Readonly<Record<UsageSeverity, ColorToken>> = {
  normal: "ink-2",
  low: "warning",
  critical: "danger",
  exhausted: "danger",
};

const TRACK: Readonly<Record<UsageRingTrack, { color: ColorToken; opacity: number }>> = {
  solid: { color: "ink-2", opacity: 0.18 },
  dotted: { color: "ink-2", opacity: 0.45 },
  spent: { color: "danger", opacity: 0.45 },
  credits: { color: "warning", opacity: 0.45 },
};

/** Held-back headroom sits between the track and a faded reading's arc. */
const HELD_BACK_OPACITY = 0.38;

/** One stretch of the ring, clockwise from the top. A full ring has no ends for caps to round. */
const Stretch = ({
  from = 0,
  to,
  color,
  opacity,
}: {
  readonly from?: number;
  readonly to: number;
  readonly color: ColorToken;
  readonly opacity: number;
}) => (
  <Circle
    cx={14}
    cy={14}
    r={RADIUS}
    stroke={useColor(color)}
    strokeLinecap="round"
    strokeOpacity={opacity}
    strokeWidth={2.25}
    {...(from <= 0 && to >= 100
      ? {}
      : {
          strokeDasharray: [(CIRCUMFERENCE * (to - from)) / 100, CIRCUMFERENCE],
          strokeDashoffset: (-CIRCUMFERENCE * from) / 100,
        })}
  />
);

const Track = ({ track }: { readonly track: UsageRingTrack }) => {
  const { color, opacity } = TRACK[track];
  return (
    <Circle
      cx={14}
      cy={14}
      r={RADIUS}
      stroke={useColor(color)}
      strokeLinecap="round"
      strokeOpacity={opacity}
      strokeWidth={2.25}
      strokeDasharray={track === "dotted" ? [0.01, 3.75] : undefined}
    />
  );
};

const HeldBack = ({ ring: { arc, heldBack } }: { readonly ring: Ring }) => {
  const reached = arc?.percent ?? 0;
  if (!heldBack || heldBack.percent <= reached) return null;
  const { percent, tone } = heldBack;
  return tone === "spent" || tone === "credits" ? (
    <Stretch from={reached} to={percent} {...TRACK[tone]} />
  ) : (
    <Stretch
      from={reached}
      to={percent}
      color={SEVERITY_COLOR[tone]}
      opacity={arc?.faded ? HELD_BACK_OPACITY * 0.6 : HELD_BACK_OPACITY}
    />
  );
};

/**
 * What is left of an account, as the desktop's rail draws it: the account's mark inside one ring.
 * Only a low level takes color. It always stands beside words that say the same.
 */
export const UsageRing = ({
  view,
  size = 30,
}: {
  readonly view: UsageView<UsageAccount>;
  readonly size?: number;
}) => {
  const ring = describeUsageRing(view);
  const { mark } = view.reading;
  const markSize = Math.round(size / 2);
  return (
    <View className="items-center justify-center" style={{ width: size, height: size }}>
      <View className="absolute inset-0">
        <Svg width={size} height={size} viewBox="0 0 28 28" fill="none">
          <G transform="rotate(-90 14 14)">
            <Track track={ring.track} />
            <HeldBack ring={ring} />
            {ring.arc && ring.arc.percent > 0 ? (
              <Stretch
                to={ring.arc.percent}
                color={SEVERITY_COLOR[ring.arc.severity]}
                opacity={ring.arc.faded ? 0.4 : 1}
              />
            ) : null}
          </G>
        </Svg>
      </View>
      <View className={ring.track === "dotted" || ring.arc?.faded ? "opacity-60" : undefined}>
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
