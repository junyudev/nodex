import { makeWorkbenchSceneKey, type WorkbenchSceneOwner } from "../../../shared/workbench-scene";
import type { SkillFileController } from "./skill-file-controller";

/** What the registry needs of any open file, a skill or an instruction file. */
type MountedFile = Pick<SkillFileController, "flush" | "dispose">;

const mounted = new Map<MountedFile, { readonly surfaceKey?: string }>();

/** Keep pending writes reachable until they finish, even as a page leaves the render tree. */
export function mountSkillFile(controller: MountedFile, surfaceKey?: string): () => void {
  const registration = { surfaceKey };
  mounted.set(controller, registration);
  return () => {
    void Promise.resolve().then(async () => {
      if (mounted.get(controller) !== registration) return;
      try {
        await controller.flush();
      } finally {
        if (mounted.get(controller) === registration) {
          mounted.delete(controller);
          controller.dispose();
        }
      }
    });
  };
}

export async function flushSkillFiles(surfaceKey?: string): Promise<boolean> {
  const results = await Promise.allSettled(
    [...mounted].flatMap(([controller, registration]) =>
      surfaceKey === undefined || registration.surfaceKey === surfaceKey
        ? [controller.flush()]
        : [],
    ),
  );
  return results.every((result) => result.status === "fulfilled" && result.value);
}

export function workbenchSkillSurfaceKey(owner: WorkbenchSceneOwner, surfaceId: string): string {
  return JSON.stringify([makeWorkbenchSceneKey(owner), surfaceId]);
}
