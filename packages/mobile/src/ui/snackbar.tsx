import { useEffect } from "react";
import { View } from "react-native";

import { Glass } from "./glass";
import { createLocalStore } from "./local-store";
import { Tap, Txt } from "./primitives";

interface Snack {
  readonly id: number;
  readonly text: string;
  readonly tone: "default" | "danger";
  readonly action?: { readonly label: string; readonly run: () => void };
}

const useSnackState = createLocalStore<{ readonly snack: Snack | null; readonly inset: number }>({
  snack: null,
  inset: 0,
});

/** Keep the newest message and its actions above a visible Undo, including larger text. */
export const useSnackbarInset = () => useSnackState((state) => (state.snack ? state.inset : 0));

let nextSnackId = 1;

export const showSnack = (
  input: Omit<Snack, "id" | "tone"> & { readonly tone?: Snack["tone"] },
): void => {
  useSnackState.setState({ snack: { tone: "default", ...input, id: nextSnackId++ } });
};

/** A one-off failure of something the person just did: what failed, then why. */
export const showFailure = (title: string, cause: unknown): void => {
  const reason = cause instanceof Error && cause.message ? cause.message : null;
  showSnack({ text: reason ? `${title}. ${reason}` : title, tone: "danger" });
};

const SNACK_MS = 6000;

/** One transient message above the Composer, measured in the same coordinates as the stream. */
export const SnackbarHost = ({ bottom }: { readonly bottom: number }) => {
  const snack = useSnackState((state) => state.snack);
  useEffect(() => {
    if (!snack) return undefined;
    const timer = setTimeout(() => useSnackState.setState({ snack: null }), SNACK_MS);
    return () => clearTimeout(timer);
  }, [snack]);
  if (!snack) return null;
  return (
    <View
      pointerEvents="box-none"
      className="absolute inset-x-4 items-center"
      style={{ bottom }}
      onLayout={({ nativeEvent }) =>
        useSnackState.setState({ inset: bottom + nativeEvent.layout.height })
      }
    >
      <Glass radius={22}>
        <View className="min-h-11 max-w-full flex-row items-center gap-3 px-4 py-2.5">
          <Txt
            accessibilityLiveRegion="polite"
            className={snack.tone === "danger" ? "shrink text-sm text-danger" : "shrink text-sm"}
            numberOfLines={3}
          >
            {snack.text}
          </Txt>
          {snack.action ? (
            <Tap
              hitSlop={10}
              onPress={() => {
                useSnackState.setState({ snack: null });
                snack.action?.run();
              }}
            >
              <Txt className="border-l-[0.5px] border-line pl-3 text-sm font-semibold text-accent">
                {snack.action.label}
              </Txt>
            </Tap>
          ) : null}
        </View>
      </Glass>
    </View>
  );
};
