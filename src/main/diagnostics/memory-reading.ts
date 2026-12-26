import type { RendererProcess } from "../platform/electron/ElectronProcesses";
import type {
  ExecutableReading,
  ProcessGroupReading,
  ProcessGroupRequest,
} from "../process-telemetry/process-table";
import { processGroupsFor, type ProcessFamily } from "./runtime-health";

const LARGEST_RENDERERS = 5;
const LARGEST_EXECUTABLES = 8;

const megabytes = (kilobytes: number) => Math.round(kilobytes / 1024);
const megabytesOf = (bytes: number) => megabytes(bytes / 1024);

/** The health groups, with `work` naming the executables that hold the most memory. */
export const memoryGroupsFor = (family: ProcessFamily): ProcessGroupRequest[] =>
  processGroupsFor(family).map((group) =>
    group.key === "work" ? { ...group, largest: LARGEST_EXECUTABLES } : group,
  );

/** Resident memory in MB. It counts neither compressed memory nor graphics buffers. */
export const memoryReading = (input: {
  readonly uptimeSeconds: number;
  readonly main: NodeJS.MemoryUsage;
  readonly system: { readonly freeBytes: number; readonly totalBytes: number };
  readonly groups: readonly ProcessGroupReading[] | null;
  readonly renderers: readonly RendererProcess[];
}) => ({
  uptimeMinutes: Math.round(input.uptimeSeconds / 60),
  system: {
    freeMb: megabytesOf(input.system.freeBytes),
    totalMb: megabytesOf(input.system.totalBytes),
  },
  mainMemory: {
    rssMb: megabytesOf(input.main.rss),
    heapUsedMb: megabytesOf(input.main.heapUsed),
    heapTotalMb: megabytesOf(input.main.heapTotal),
    externalMb: megabytesOf(input.main.external),
    arrayBuffersMb: megabytesOf(input.main.arrayBuffers),
  },
  processes: input.groups
    ? Object.fromEntries(
        input.groups
          .filter((group) => group.processes > 0)
          .map((group) => [
            group.key,
            {
              processes: group.processes,
              rssMb: group.rssKb === null ? null : megabytes(group.rssKb),
            },
          ]),
      )
    : null,
  largestRenderers: input.renderers
    .toSorted((left, right) => right.rssKb - left.rssKb)
    .slice(0, LARGEST_RENDERERS)
    .map(({ content, pages, rssKb }) => ({ content, pages, rssMb: megabytes(rssKb) })),
  largestWork: (input.groups?.find((group) => group.key === "work")?.largest ?? []).map(
    ({ name, processes, rssKb }: ExecutableReading) => ({
      name,
      processes,
      rssMb: megabytes(rssKb),
    }),
  ),
});
