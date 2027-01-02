import { activateAppLocale, resetAppLocaleForTests } from "@/lib/i18n";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  FolderPluginPreview,
  FolderPluginPreviewResult,
} from "../../../../shared/codex-plugin-management";
import { usePluginManagement, type PluginManagement } from "../plugin-management";
import { ModReviewProvider, useModReview } from "./mod-review-dialog";

vi.mock("../plugin-management", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../plugin-management")>()),
  usePluginManagement: vi.fn(),
}));

vi.mock("@/lib/query-options", () => ({
  localPathPresentationContextQueryOptions: () => ({
    queryKey: ["path-context"],
    queryFn: async () => ({ homeDirectory: "/Users/me", separator: "/" }),
  }),
}));

const context = { hostId: "local", projectId: null } as const;
const folder = "/Users/me/plugins/notes";

const preview: FolderPluginPreview = {
  stagingId: "11111111-1111-4111-8111-111111111111",
  folder,
  name: "notes",
  displayName: "Field Notes",
  description: "Keeps field notes in the Project.",
  version: "1.2.0",
  developer: "Ada",
  logoUrl: null,
  skills: [{ name: "summarize-notes", description: "Summarize notes" }],
  mcpServers: [{ key: "notes", launch: "node server.mjs" }],
  hookCount: 0,
  connectedAppCount: 0,
  agentSupport: { outsideCodex: "full", limitations: [] },
  replacesPluginId: null,
  warnings: [],
};

const success = <T,>(value: T) => ({
  status: "success" as const,
  value,
  refreshFailures: [],
});

let management: {
  pickFolder: ReturnType<typeof vi.fn>;
  prepareFolder: ReturnType<typeof vi.fn>;
  prepareGit: ReturnType<typeof vi.fn>;
  installFolder: ReturnType<typeof vi.fn>;
  discardFolder: ReturnType<typeof vi.fn>;
};

function Buttons() {
  const review = useModReview();
  return (
    <>
      <button type="button" onClick={() => review({ kind: "folder" })}>
        From folder
      </button>
      <button type="button" onClick={() => review({ kind: "github" })}>
        From GitHub
      </button>
    </>
  );
}

function renderHost(onInstalled = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ModReviewProvider context={context} onInstalled={({ pluginId }) => onInstalled(pluginId)}>
        <Buttons />
      </ModReviewProvider>
    </QueryClientProvider>,
  );
  return onInstalled;
}

async function openReview(result: FolderPluginPreviewResult) {
  management.prepareFolder.mockResolvedValue(success(result));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "From folder" }));
    await Promise.resolve();
  });
}

beforeEach(() => {
  management = {
    pickFolder: vi.fn(async () => folder),
    prepareFolder: vi.fn(),
    prepareGit: vi.fn(),
    installFolder: vi.fn(async () =>
      success({
        pluginId: "notes@nodex-mods",
        selector: { marketplacePath: "/catalog.json", pluginName: "notes" },
      }),
    ),
    discardFolder: vi.fn(async () => undefined),
  };
  vi.mocked(usePluginManagement).mockReturnValue(management as unknown as PluginManagement);
});

afterEach(() => {
  cleanup();
  resetAppLocaleForTests();
  vi.clearAllMocks();
});

it("installs exactly the reviewed copy", async () => {
  const onInstalled = renderHost();
  await openReview({ status: "ready", preview });

  expect(await screen.findByText("Field Notes")).toBeTruthy();
  expect(screen.getByText("summarize-notes")).toBeTruthy();
  expect(screen.getByText("node server.mjs")).toBeTruthy();
  expect(management.prepareFolder).toHaveBeenCalledWith({ folder });

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Install" }));
    await Promise.resolve();
  });

  await waitFor(() => expect(onInstalled).toHaveBeenCalledWith("notes@nodex-mods"));
  expect(management.installFolder).toHaveBeenCalledWith({ stagingId: preview.stagingId });
  expect(management.discardFolder).not.toHaveBeenCalled();
});

it("discards the reviewed copy when the review is cancelled", async () => {
  renderHost();
  await openReview({ status: "ready", preview });
  await screen.findByText("Field Notes");

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await Promise.resolve();
  });

  expect(management.discardFolder).toHaveBeenCalledWith({ stagingId: preview.stagingId });
  expect(management.installFolder).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.queryByText("Field Notes")).toBeNull());
});

it("explains why a folder is not a plugin", async () => {
  renderHost();
  await openReview({ status: "rejected", folder, reasons: ["The folder has no plugin manifest."] });

  expect(await screen.findByText("This folder isn’t a Mod")).toBeTruthy();
  expect(screen.getByText("The folder has no plugin manifest.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Install" })).toBeNull();
});

it("keeps the review open when installing fails, so the person can try again", async () => {
  const onInstalled = renderHost();
  management.installFolder.mockResolvedValueOnce({
    status: "failed",
    error: {
      code: "service_unavailable",
      message: "Couldn’t install the Mod.",
      retryable: true,
    },
  });
  await openReview({ status: "ready", preview });
  await screen.findByText("Field Notes");

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Install" }));
    await Promise.resolve();
  });
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.getByText("Couldn’t install the Mod.")).toBeTruthy();
  expect(management.discardFolder).not.toHaveBeenCalled();

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Install" }));
    await Promise.resolve();
  });
  await waitFor(() => expect(onInstalled).toHaveBeenCalledWith("notes@nodex-mods"));
  expect(management.installFolder).toHaveBeenCalledTimes(2);
});

it("checks out a GitHub repository for review, with what it adds to Nodex", async () => {
  renderHost();
  management.prepareGit.mockResolvedValue(
    success({
      status: "ready",
      preview: {
        ...preview,
        source: {
          kind: "git",
          url: "https://github.com/acme/notes.git",
          ref: "main",
          commit: "a".repeat(40),
          subdirectory: null,
        },
        mod: {
          version: 1,
          views: [
            {
              id: "board",
              title: "Notes board",
              server: "notes",
              tool: "open_board",
              in: ["rail", "page"],
            },
          ],
          commands: [],
          systemPrompts: [
            {
              id: "editor",
              title: "Notes editor",
              text: "You tidy notes.",
              nodex: false,
              mods: false,
              instructions: false,
            },
          ],
          themes: [],
          localizations: {
            "zh-CN": {
              displayName: "笔记",
              description: "在项目中记录笔记。",
              views: { board: "笔记看板" },
            },
          },
        },
      },
    }),
  );
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "From GitHub" }));
    await Promise.resolve();
  });
  fireEvent.change(await screen.findByRole("textbox", { name: "Repository" }), {
    target: { value: "https://github.com/acme/notes/tree/main" },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await Promise.resolve();
  });

  expect(management.prepareGit).toHaveBeenCalledWith({
    url: "https://github.com/acme/notes.git",
    ref: "main",
  });
  expect(await screen.findByText("Notes board")).toBeTruthy();
  expect(screen.getByText("Rail · Beside Pages")).toBeTruthy();
  // A system prompt's words can be read in full before the Mod is installed.
  fireEvent.click(screen.getByText("Notes editor"));
  expect(screen.getByText("You tidy notes.")).toBeTruthy();

  await act(() => activateAppLocale("zh-CN"));
  expect(screen.getByText("笔记")).toBeTruthy();
  expect(screen.getByText("在项目中记录笔记。")).toBeTruthy();
  expect(screen.getByText("笔记看板")).toBeTruthy();
  expect(management.prepareGit).toHaveBeenCalledTimes(1);
  expect(management.pickFolder).not.toHaveBeenCalled();
});
