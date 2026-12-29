import { act, render, waitFor } from "@testing-library/react";
import { useLayoutEffect, useRef, useState } from "react";
import { expect, test } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import "../../../../globals.css";
import { NodexTooltipProvider } from "@/components/ui/tooltip";
import { composerDraftIntents, useComposerDraftIntent } from "@/lib/composer-draft-intents";
import { newChatProjectPicker } from "@/lib/new-chat-project-picker";
import type { ThreadStageActions } from "../../thread-stage-types";
import { NewChatProjectSelector } from "./new-chat-project-selector";

const PROJECTS = ["Alpha", "Beta", "Beta tools"].map((label) => ({
  id: label.toLowerCase().replace(" ", "-"),
  label,
  appearance: {
    marker: { kind: "icon" as const, icon: "folder" as const },
    color: "black" as const,
  },
  description: null,
  primaryWorkspaceRoot: null,
  searchText: label.toLowerCase(),
}));

function Fixture({
  sessionId,
  composerReady = true,
}: {
  sessionId: string;
  composerReady?: boolean;
}) {
  const [projectId, setProjectId] = useState<string | null>("alpha");
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const [chat] = useState(() => ({ kind: "session", sessionId }) as const);
  const intent = useComposerDraftIntent(chat);
  useLayoutEffect(() => {
    const composer = composerRef.current;
    if (!composer) return;
    return composerDraftIntents.registerEditor(chat, composer, () => composer.focus());
  });
  useLayoutEffect(() => {
    if (!intent || !composerReady) return;
    composerRef.current?.focus();
    composerDraftIntents.acknowledge(chat, intent);
  }, [chat, composerReady, intent]);
  return (
    <NodexTooltipProvider>
      <div style={{ paddingTop: 420 }}>
        {composerReady ? <textarea ref={composerRef} aria-label="Message" /> : null}
        <NewChatProjectSelector
          model={{
            projects: PROJECTS,
            selectedProjectId: projectId,
            disabled: false,
            canAddProject: false,
            sessionId,
          }}
          actions={{ onNewThreadProjectChange: setProjectId } as ThreadStageActions}
        />
      </div>
    </NodexTooltipProvider>
  );
}

const press = (keys: string) => act(async () => userEvent.keyboard(keys));

/** The open menu's search field, once keys go to it. */
const focusedSearch = async (view: ReturnType<typeof render>) => {
  const search = await view.findByRole("searchbox", { name: "Search projects" });
  await waitFor(() => expect(document.activeElement).toBe(search));
  return search;
};

test.each(["a click", "the keyboard", "a request from elsewhere"])(
  "chooses a project by typing after %s opens the menu, then returns to the message",
  async (opener) => {
    const sessionId = `picker-${opener}`;
    const view = render(<Fixture sessionId={sessionId} />);
    const chip = view.getByRole("button", { name: "Select project" });
    if (opener === "a click") await act(async () => userEvent.click(chip));
    else if (opener === "the keyboard") {
      act(() => chip.focus());
      await press("{Enter}");
    } else await act(async () => newChatProjectPicker.open(sessionId));

    await focusedSearch(view);
    await press("beta");
    expect(view.getAllByRole("menuitem").map((row) => row.textContent)).toEqual([
      "Beta",
      "Beta tools",
    ]);
    await press("{ArrowDown}{Enter}");

    await waitFor(() => expect(view.queryByRole("searchbox")).toBeNull());
    expect(chip.textContent).toBe("Beta tools");
    await waitFor(() => expect(document.activeElement).toBe(view.getByLabelText("Message")));
  },
);

test("keeps the current project on a bare Enter, and gives Escape back to whatever opened it", async () => {
  const view = render(<Fixture sessionId="picker-cancel" />);
  const chip = view.getByRole("button", { name: "Select project" });
  await act(async () => newChatProjectPicker.open("picker-cancel"));
  await focusedSearch(view);
  await press("{Enter}");
  await waitFor(() => expect(document.activeElement).toBe(view.getByLabelText("Message")));
  expect(chip.textContent).toBe("Alpha");

  await act(async () => userEvent.click(chip));
  await focusedSearch(view);
  await press("tools{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(chip));
  await waitFor(() => expect(view.queryByRole("searchbox")).toBeNull());

  await press("{Enter}");
  expect(await view.findByRole("searchbox")).toHaveProperty("value", "");
  expect(view.getAllByRole("menuitem")).toHaveLength(4);
});

test("opens once a requested chat's composer arrives", async () => {
  await act(async () => newChatProjectPicker.open("picker-late"));
  const view = render(<Fixture sessionId="picker-late" composerReady={false} />);
  expect(view.queryByRole("searchbox")).toBeNull();
  view.rerender(<Fixture sessionId="picker-late" composerReady />);
  await focusedSearch(view);
});
