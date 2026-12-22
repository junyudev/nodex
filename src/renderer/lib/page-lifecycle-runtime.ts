import {
  executePageLifecycleIntentV2,
  type PageLifecycleIntentV2,
  type PageLifecycleRuntimeDependenciesV2,
} from "../../shared/page-lifecycle-v2-runtime";
import type { PageLifecycleMutationReceiptV2 } from "../../shared/page-lifecycle-v2";
import { mutatePageLifecycle, readPageLifecyclePreflight } from "./api";

const defaultDependencies: PageLifecycleRuntimeDependenciesV2 = {
  readPreflight: readPageLifecyclePreflight,
  mutate: mutatePageLifecycle,
};

export const commitPageLifecycleIntent = async (
  intent: PageLifecycleIntentV2,
  dependencies: PageLifecycleRuntimeDependenciesV2 = defaultDependencies,
): Promise<PageLifecycleMutationReceiptV2> =>
  await executePageLifecycleIntentV2(intent, dependencies);
