import { renderHook } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import type { Project } from "./types";
import { useBoardsForProjects } from "./use-project-board-windows";

const mocks = vi.hoisted(() => ({
  unregisterProjection: vi.fn(),
  registry: { register: vi.fn() },
  queryClient: {},
}));
vi.mock("@tanstack/react-query", () => ({
  hashKey: JSON.stringify,
  useQueries: () => null,
  useQueryClient: () => mocks.queryClient,
}));
vi.mock("./query-options", () => ({ boardByProjectQueryOptions: () => ({}) }));
vi.mock("./projection-invalidation-context", () => ({
  useProjectionInvalidationRegistry: () => mocks.registry,
}));

test("keeps Project subscriptions across metadata renders and replaces changed authority", () => {
  mocks.registry.register.mockReturnValue(mocks.unregisterProjection);
  const project = {
    id: "project",
    libraryId: "library",
    databaseId: "database",
    name: "First",
  } as Project;
  const { rerender, unmount } = renderHook(({ projects }) => useBoardsForProjects(projects), {
    initialProps: { projects: [project] },
  });
  rerender({ projects: [{ ...project, name: "Renamed" }] });
  expect(mocks.registry.register).toHaveBeenCalledTimes(1);
  rerender({ projects: [{ ...project, databaseId: "other-database" }] });
  expect(mocks.unregisterProjection).toHaveBeenCalledTimes(1);
  expect(mocks.registry.register).toHaveBeenCalledTimes(2);
  unmount();
  expect(mocks.unregisterProjection).toHaveBeenCalledTimes(2);
});
