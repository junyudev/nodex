import { lazy, Suspense } from "react";
import { useQuery } from "@tanstack/react-query";
import { isRemoteSpace } from "@/lib/renderer-space";
import { pluginQueryOptions } from "@/lib/plugin-management-query-options";
import { usePluginManagement, type PluginContext } from "../plugin-management";

const ModDevelopReviewDialog = lazy(async () => ({
  default: (await import("./mod-develop-review-dialog")).ModDevelopReviewDialog,
}));

const LOCAL_MODS: PluginContext = { hostId: "local", projectId: null };

/**
 * Shows the Mods that Agents wait to load, one at a time, wherever the person is. Every window
 * shows the same question and the first answer closes it in all of them.
 */
export function ModDevelopReviews() {
  const { answerDevelop } = usePluginManagement(LOCAL_MODS);
  const review = useQuery({
    ...pluginQueryOptions(LOCAL_MODS, "develop-reviews", {}),
    enabled: Boolean(window.api) && !isRemoteSpace(),
  }).data?.[0];
  return review ? (
    <Suspense fallback={null}>
      <ModDevelopReviewDialog key={review.id} review={review} onAnswer={answerDevelop} />
    </Suspense>
  ) : null;
}
