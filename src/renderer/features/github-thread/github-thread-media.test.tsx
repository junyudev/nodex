import { useWorkbenchWindowState } from "@/lib/use-workbench-window-state";
import {
  createWorkbenchSceneSurface,
  materializeInitialWorkbenchScene,
} from "../../../shared/workbench-scene";
import { GitHubWrittenItemBody, useGitHubWrittenItem } from "./github-thread-comment";
import { gitHubDiffShowsLine } from "./github-thread-files";
import { GitHubReviewButton } from "./github-thread-review-submit";
import type { FileDiffMetadata } from "@pierre/diffs/react";
import type { ReactNode } from "react";
import type { GitHubPullRequestDetail } from "../../../shared/github-thread";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { NodexTooltipProvider } from "@/components/ui/tooltip";
import { MarkdownRenderer } from "@/features/local-conversation/view/shared/markdown/markdown-renderer";
import { renderWithAppMaitai } from "@/test/app-maitai";
import { TestQueryProvider } from "@/test/query";
import { buildAppGitHubMediaUrl } from "../../../shared/app-protocol";
import type { GitHubMediaResult } from "../../../shared/github-media";
import { GitHubMarkdown } from "./github-thread-parts";

const thread = { host: "github.com", owner: "acme", repo: "web", number: 1 };
const imageUrl = "https://github.com/user-attachments/assets/23c3c624-f538-4f67-a100-bed566043a1f";
const signedImageUrl =
  "https://private-user-images.githubusercontent.com/123/456-23c3c624-f538-4f67-a100-bed566043a1f.png?jwt=sample.signature";
const videoUrl = "https://github.com/user-attachments/assets/7c423fbb-8d2a-402d-aeb2-584d5bcbc23a";
const missingUrl =
  "https://github.com/user-attachments/assets/08334b27-223e-4870-8167-f87b473834bd";

afterEach(() => vi.unstubAllGlobals());

test("GitHub Markdown displays capabilities and falls back to GitHub for unavailable media", async () => {
  const read = vi.fn(
    async (channel: string, input: { url: string }): Promise<GitHubMediaResult> => {
      if (channel !== "github:thread-media") throw new Error(`Unexpected query ${channel}`);
      if (input.url === imageUrl)
        return { status: "ready", kind: "image", url: buildAppGitHubMediaUrl("image") };
      if (input.url === videoUrl)
        return { status: "ready", kind: "video", url: buildAppGitHubMediaUrl("video") };
      return { status: "unavailable", reason: "not_found", message: null, retryAt: null };
    },
  );
  vi.stubGlobal("api", { invoke: read });
  const { container } = renderWithAppMaitai(
    <NodexTooltipProvider>
      <TestQueryProvider>
        <GitHubMarkdown
          thread={thread}
          markdown={`<img alt="Screenshot" src="${signedImageUrl}">\n\n${videoUrl}\n\n![Unavailable screenshot](${missingUrl})`}
        />
        <MarkdownRenderer content={`![Ordinary Markdown](${imageUrl})`} />
      </TestQueryProvider>
    </NodexTooltipProvider>,
  );

  const screenshot = await screen.findByRole("img", { name: "Screenshot" });
  const fallback = await screen.findByRole("link", { name: "Unavailable screenshot" });
  const recording = await screen.findByLabelText("GitHub attachment video");
  expect(screenshot.getAttribute("src")).toBe(buildAppGitHubMediaUrl("image"));
  expect(fallback.getAttribute("href")).toBe(missingUrl);
  expect(recording).toBeInstanceOf(HTMLVideoElement);
  expect(recording.hasAttribute("controls")).toBe(true);
  expect(recording.getAttribute("src")).toBe(buildAppGitHubMediaUrl("video"));
  expect(screen.getByRole("img", { name: "Ordinary Markdown" }).getAttribute("src")).toBe(imageUrl);
  expect(read).toHaveBeenCalledTimes(3);

  await act(async () => {
    fireEvent.error(recording);
    await Promise.resolve();
  });
  await waitFor(() => expect(container.querySelector("video")).toBeNull());
  expect(screen.getByRole("link", { name: "Open attachment on GitHub" }).getAttribute("href")).toBe(
    videoUrl,
  );
});

const scene = { kind: "session", sessionId: "fixture" } as const;
const draftScope = (login: string) => ({
  sceneKey: "session:fixture" as const,
  surfaceId: "issue",
  thread,
  login,
});

/** A window whose open tab holds the thread that words are written for. */
function OpenThreadTab({ children }: { children: ReactNode }) {
  const { owner } = useWorkbenchWindowState();
  return (
    <>
      <button
        onClick={() =>
          owner.setScene(
            scene,
            createWorkbenchSceneSurface(materializeInitialWorkbenchScene(scene), {
              panelId: "right",
              surface: {
                id: "issue",
                kind: "github_thread",
                config: { thread, kind: "issue" },
                titleSnapshot: "Issue",
                state: null,
                stateKey: 0,
              },
            }),
          )
        }
      >
        Open
      </button>
      <input aria-label="Elsewhere" />
      {children}
    </>
  );
}

test("an unsaved GitHub edit wins over a refresh until cancelled, without moving focus", async () => {
  function Entry({ body, login }: { body: string; login: string }) {
    const state = useGitHubWrittenItem(
      {
        id: "comment",
        body,
        url: null,
        reactions: null,
        edit: { kind: "issue_comment", id: "comment" },
        remove: null,
      },
      {
        pending: false,
        run: async () => true,
        draftScope: draftScope(login),
      },
    );
    return (
      <>
        <button onClick={state.startEditing ?? undefined}>Edit</button>
        <GitHubWrittenItemBody state={state} thread={thread} />
      </>
    );
  }
  const Tab = ({ body, login = "me" }: { body?: string; login?: string }) => (
    <OpenThreadTab>{body && <Entry body={body} login={login} />}</OpenThreadTab>
  );
  const view = renderWithAppMaitai(<Tab body="Remote" />);
  await act(async () => {
    fireEvent.click(screen.getByText("Open"));
    fireEvent.click(screen.getByText("Edit"));
  });
  const edit = () => screen.getByRole("textbox", { name: "Edit comment" }) as HTMLTextAreaElement;
  await act(async () => void fireEvent.change(edit(), { target: { value: "My local words" } }));
  view.rerender(<Tab />);
  const other = screen.getByRole("textbox", { name: "Elsewhere" });
  await act(async () => other.focus());
  view.rerender(<Tab body="Updated" login="another" />);
  expect(screen.queryByRole("textbox", { name: "Edit comment" })).toBeNull();
  view.rerender(<Tab body="Updated" />);
  expect(edit().value).toBe("My local words");
  expect(document.activeElement).toBe(other);
  await act(async () => void fireEvent.keyDown(edit(), { key: "Escape" }));
  view.rerender(<Tab />);
  view.rerender(<Tab body="Updated" />);
  expect(screen.queryByRole("textbox", { name: "Edit comment" })).toBeNull();
});

test("new commits keep a review's words, and take back the verdict on the old ones", async () => {
  const run = { pending: false, run: async () => true, draftScope: draftScope("me") };
  const review = (headSha: string) => (
    <OpenThreadTab>
      <GitHubReviewButton
        run={run}
        pr={
          {
            state: "open",
            draft: false,
            headSha,
            pendingReview: null,
            viewer: { canComment: true, canApprove: true },
          } as GitHubPullRequestDetail
        }
      />
    </OpenThreadTab>
  );
  const view = renderWithAppMaitai(review("first"));
  await act(async () => void fireEvent.click(screen.getByText("Open")));
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Review" })));
  const summary = () => screen.getByRole("textbox", { name: "Review summary" });
  const chosen = () => screen.getByRole("radio", { checked: true }).textContent;
  await act(async () => void fireEvent.click(screen.getByRole("radio", { name: "Approve" })));
  await act(async () => void fireEvent.change(summary(), { target: { value: "Reads well" } }));
  expect(chosen()).toBe("Approve");
  view.rerender(review("second"));
  expect((summary() as HTMLTextAreaElement).value).toBe("Reads well");
  expect(chosen()).toBe("Comment");
});

test("a line comment knows when its line has left the diff", () => {
  const diff = {
    hunks: [{ additionStart: 10, additionCount: 3, deletionStart: 8, deletionCount: 0 }],
  } as FileDiffMetadata;
  const shown = (side: "additions" | "deletions", line: number) =>
    gitHubDiffShowsLine(diff, side, line);
  expect([9, 10, 12, 13].map((line) => shown("additions", line))).toEqual([
    false,
    true,
    true,
    false,
  ]);
  expect(shown("deletions", 8)).toBe(false);
});
