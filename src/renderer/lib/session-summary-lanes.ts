import { MAX_PROJECT_SESSION_SUMMARY_LANES } from "../../shared/schemas/session-order";
import type { ProjectSessionSummaryWindow, ProjectSessionSummaryWindowInput } from "./types";
import { invokeRendererQuery } from "./renderer-command";
import { retainProjectSessionContinuation } from "./project-session-summary-window";

interface PendingLane {
  readonly input: ProjectSessionSummaryWindowInput;
  readonly resolve: (window: ProjectSessionSummaryWindow) => void;
  readonly reject: (error: unknown) => void;
}

interface PendingScope {
  readonly projectId: string | null;
  readonly lanes: PendingLane[];
  readonly revision?: number;
}

/**
 * Lanes asked for in the current task, by scope; a renderer document reads one Space. One Core
 * read spans one scope, so the whole Library's chats never batch with the projectless ones.
 */
const pendingByScope = new Map<string, PendingScope>();
let flushScheduled = false;

function scopeKey(projectId: string | null, input: ProjectSessionSummaryWindowInput): string {
  if (input.wholeLibrary) return "library";
  return projectId === null ? "projectless" : `project:${projectId}`;
}

async function readLanes(
  projectId: string | null,
  lanes: readonly PendingLane[],
  revision?: number,
): Promise<void> {
  try {
    const fence: [number?] = revision === undefined ? [] : [revision];
    const windows =
      lanes.length === 1
        ? [await invokeRendererQuery("workspace:tasks:list", projectId, lanes[0]!.input, ...fence)]
        : await invokeRendererQuery(
            "workspace:tasks:lanes",
            projectId,
            lanes.map((lane) => lane.input),
            ...fence,
          );
    if (windows.length !== lanes.length) throw new Error("Chat list lanes are incomplete");
    lanes.forEach((lane, index) =>
      lane.resolve(retainProjectSessionContinuation(windows[index]!, lane.input.order)),
    );
  } catch (error) {
    for (const lane of lanes) lane.reject(error);
  }
}

function flush(): void {
  flushScheduled = false;
  const batches = [...pendingByScope];
  pendingByScope.clear();
  for (const [, { projectId, lanes, revision }] of batches) {
    for (let start = 0; start < lanes.length; start += MAX_PROJECT_SESSION_SUMMARY_LANES) {
      void readLanes(
        projectId,
        lanes.slice(start, start + MAX_PROJECT_SESSION_SUMMARY_LANES),
        revision,
      );
    }
  }
}

/**
 * Reads one lane of a scope's chat list. Lanes of the same scope asked for in the same task, such
 * as the chat catalog's and the sidebar's when a window first shows them, share one request and
 * one Core snapshot.
 */
export function readSessionSummaryLane(
  projectId: string | null,
  input: ProjectSessionSummaryWindowInput,
  revision?: number,
): Promise<ProjectSessionSummaryWindow> {
  return new Promise((resolve, reject) => {
    const key = `${scopeKey(projectId, input)}:${revision ?? ""}`;
    const scope = pendingByScope.get(key);
    if (scope) scope.lanes.push({ input, resolve, reject });
    else pendingByScope.set(key, { projectId, revision, lanes: [{ input, resolve, reject }] });
    if (flushScheduled) return;
    flushScheduled = true;
    queueMicrotask(flush);
  });
}
