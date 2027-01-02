import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { renderWithAppMaitai } from "@/test/app-maitai";
import { openNodexMenu } from "@/test/dom";
import { TestQueryProvider } from "@/test/query";
import { InboxTurnRow } from "./inbox-turn-row";
import { turnRow as row, turnRowHandlers as props } from "./inbox-turn-row.test-support";
vi.mock("@/lib/space-host-runtime", () => ({ useSpaceHostAvailable: () => true }));
vi.mock("@/lib/use-library-navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/use-library-navigation")>()),
  useLibraryFileReadAuthority: () => null,
}));
afterEach(cleanup);
test.each([
  ["approval", "Open chat"],
  ["review", "Accept"],
  ["reply", "Open chat"],
  ["blocked", "Open chat"],
  ["failed", "Open chat"],
  ["stalled", "Open chat"],
  ["ready_to_start", "Start"],
] as const)("offers the typed action for %s", async (reason, action) => {
  const handlers = props();
  renderWithAppMaitai(<InboxTurnRow item={row(reason)} {...handlers} />);
  expect(screen.getByRole("button", { name: "Ship the change" })).toBeTruthy();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: action }));
    await Promise.resolve();
  });
  await waitFor(() =>
    action === "Accept"
      ? expect(handlers.onDecide).toHaveBeenCalledWith({ type: "accept" }, null)
      : action === "Start"
        ? expect(handlers.onDecide).toHaveBeenCalledWith({ type: "start" }, null)
        : expect(handlers.onOpenChat).toHaveBeenCalledOnce(),
  );
});
test.each([
  ["reply", true, true],
  ["failed", true, false],
  ["review", false, false],
  ["question", false, false],
  ["stalled", false, false],
] as const)(
  "a %s turn offers Settle chat: %s, Mark done: %s",
  async (reason, settles, marksDone) => {
    const handlers = props();
    renderWithAppMaitai(<InboxTurnRow item={row(reason)} {...handlers} />);
    const settle = screen.queryByRole("button", { name: "Settle chat" });
    const done = screen.queryByRole("button", { name: "Mark done" });
    expect(settle !== null).toBe(settles);
    expect(done !== null).toBe(marksDone);
    for (const [button, decision] of [
      [settle, { type: "settle" }],
      [done, { type: "accept" }],
    ] as const) {
      if (!button) continue;
      await act(async () => {
        fireEvent.click(button);
        await Promise.resolve();
      });
      await waitFor(() => expect(handlers.onDecide).toHaveBeenCalledWith(decision, null));
    }
  },
);
test("answers exact labels and puts only extra options in More", async () => {
  const handlers = props();
  renderWithAppMaitai(
    <InboxTurnRow
      item={row("question", ["First", "Second", "Third", "Fourth", "Fifth"])}
      {...handlers}
    />,
  );
  expect(screen.getByText("The exact question or report")).toBeTruthy();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Second" }));
    await Promise.resolve();
  });
  await waitFor(() =>
    expect(handlers.onDecide).toHaveBeenCalledWith({ type: "reply", body: "Second" }, null),
  );
  await openNodexMenu(screen.getByRole("button", { name: "More…" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("menuitem", { name: "Fifth" }));
    await Promise.resolve();
  });
  await waitFor(() =>
    expect(handlers.onDecide).toHaveBeenCalledWith({ type: "reply", body: "Fifth" }, null),
  );
});
test.each(["review", "failed", "reply"] as const)(
  "explains undeliverable %s replies beside the fact",
  (reason) => {
    const item = row(reason);
    renderWithAppMaitai(
      <InboxTurnRow item={{ ...item, turn: { ...item.turn!, active_chat: null } }} {...props()} />,
    );
    expect(screen.getByText("The exact question or report")).toBeTruthy();
    expect(screen.getByRole("status")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Reply" })).toBeNull();
    expect(screen.getByRole("button", { name: "Open chat" })).toBeTruthy();
  },
);
test("a question that offers options still opens its chat", async () => {
  const handlers = props();
  renderWithAppMaitai(<InboxTurnRow item={row("question", ["Yes", "No"])} {...handlers} />);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Open chat" }));
    await Promise.resolve();
  });
  expect(handlers.onOpenChat).toHaveBeenCalledOnce();
});
test("a review offers a labeled Open chat button between Reply and Accept", async () => {
  const handlers = props();
  renderWithAppMaitai(<InboxTurnRow item={row("review")} {...handlers} />);
  const card = within(screen.getByRole("article"));
  const openChat = card.getByRole("button", { name: "Open chat" });
  expect(within(openChat).getByText("Open chat")).toBeTruthy();
  expect(card.getAllByRole("button").slice(-3)).toEqual([
    card.getByRole("button", { name: "Reply" }),
    openChat,
    card.getByRole("button", { name: "Accept" }),
  ]);
  await act(async () => {
    fireEvent.click(openChat);
    await Promise.resolve();
  });
  expect(handlers.onOpenChat).toHaveBeenCalledOnce();
});
test("work that has not started has no chat to open", () => {
  renderWithAppMaitai(<InboxTurnRow item={row("ready_to_start")} {...props()} />);
  expect(screen.queryByRole("button", { name: "Open chat" })).toBeNull();
});
test.each([
  ["question", "Needs your answer"],
  ["approval", "Needs your approval"],
  ["review", "Ready for your review"],
  ["reply", "Needs your reply"],
  ["failed", "Failed · needs you"],
  ["ready_to_start", "Ready to start"],
] as const)("words a %s turn as the reader's own", (reason, phrase) => {
  renderWithAppMaitai(<InboxTurnRow item={row(reason)} {...props()} />);
  expect(screen.getByText(phrase)).toBeTruthy();
});
test("a reply turn quotes the chat and answers it from the Inbox", async () => {
  const handlers = props();
  renderWithAppMaitai(<InboxTurnRow item={row("reply")} {...handlers} />);
  expect(screen.getByText("The exact question or report")).toBeTruthy();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    await Promise.resolve();
  });
  expect(handlers.onReply).toHaveBeenCalledOnce();
});
test("a move that can wait is set aside until a chosen time", async () => {
  const handlers = props();
  renderWithAppMaitai(
    <TestQueryProvider>
      <InboxTurnRow item={row("review")} {...handlers} />
    </TestQueryProvider>,
  );
  await openNodexMenu(screen.getByRole("button", { name: "Snooze" }));
  const option = await screen.findByRole("menuitem", { name: /^In 1 hour/ });
  await act(async () => {
    fireEvent.click(option);
    await Promise.resolve();
  });
  const [decision] = handlers.onDecide.mock.calls[0]!;
  expect(decision.type).toBe("snooze");
  expect(Date.parse(decision.until)).toBeGreaterThan(Date.now());
});
test("a move that came back from Snooze says when it was set aside", () => {
  const past = new Date(Date.now() - 60_000).toISOString();
  renderWithAppMaitai(
    <InboxTurnRow item={{ ...row("review"), snooze: { setAt: past, until: past } }} {...props()} />,
  );
  expect(screen.getByTestId("inbox-back-from-snooze").textContent).toMatch(/^Back from snooze/u);
});

const advised = (
  item: ReturnType<typeof row>,
  action: NonNullable<NonNullable<ReturnType<typeof row>["turn"]>["advice"]>["action"],
  summary = "What Nodex makes of it",
): ReturnType<typeof row> => ({
  ...item,
  suggestionState: "settled",
  turn: {
    ...item.turn!,
    advice: {
      advice_id: "advice",
      episode: item.turn!.turn.episode,
      action,
      summary,
      rationale: null,
      produced_by: null,
      decision_session_id: null,
      created_at: "2026-11-05T00:00:00Z",
    },
  },
});

test("advice to reply shows the words it sends and ends the row with sending them", async () => {
  const handlers = props();
  renderWithAppMaitai(
    <InboxTurnRow
      item={advised(row("review"), { type: "reply", body: "Please also update the docs." })}
      {...handlers}
    />,
  );
  const card = within(screen.getByRole("article"));
  expect(card.getByText("Please also update the docs.")).toBeTruthy();
  const send = card.getByRole("button", { name: "Send reply" });
  // The advised step ends the row; Accept steps back beside it.
  expect(card.getAllByRole("button").at(-1)).toBe(send);
  await act(async () => {
    fireEvent.click(send);
    await Promise.resolve();
  });
  await waitFor(() =>
    expect(handlers.onDecide).toHaveBeenCalledWith(
      { type: "reply", body: "Please also update the docs." },
      "advice",
    ),
  );
  // Replying by hand starts from the advised words.
  await act(async () => {
    fireEvent.click(card.getByRole("button", { name: "Reply" }));
    await Promise.resolve();
  });
  expect(handlers.onReply).toHaveBeenCalledWith("Please also update the docs.");
});

test("an advised answer is the question's own option, moved to the end", async () => {
  const handlers = props();
  renderWithAppMaitai(
    <InboxTurnRow
      item={advised(row("question", ["Yes", "No"]), { type: "reply", body: "no" })}
      {...handlers}
    />,
  );
  const card = within(screen.getByRole("article"));
  expect(card.getAllByRole("button").at(-1)).toBe(card.getByRole("button", { name: "No" }));
  await act(async () => {
    fireEvent.click(card.getByRole("button", { name: "No" }));
    await Promise.resolve();
  });
  await waitFor(() =>
    expect(handlers.onDecide).toHaveBeenCalledWith({ type: "reply", body: "No" }, "advice"),
  );
});

test("advice that just landed is not sent by a click meant for what it replaced", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const handlers = props();
    const asked = row("review");
    const view = (item: typeof asked) => <InboxTurnRow item={item} {...handlers} />;
    const rendered = renderWithAppMaitai(view({ ...asked, suggestionState: "pending" }));
    rendered.rerender(view(advised(asked, { type: "reply", body: "Update the docs." })));
    const send = async () =>
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Send reply" }));
        await Promise.resolve();
      });
    await send();
    expect(handlers.onDecide).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    await send();
    expect(handlers.onDecide).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

test("advice to settle ends the row with Settle chat and confirms the advice", async () => {
  const handlers = props();
  renderWithAppMaitai(
    <InboxTurnRow
      item={advised(row("reply"), { type: "settle" }, "It only reported progress")}
      {...handlers}
    />,
  );
  const card = within(screen.getByRole("article"));
  // The advised settlement is the row's one Settle chat, at its end.
  const [settle, ...others] = card.getAllByRole("button", { name: "Settle chat" });
  expect(others).toEqual([]);
  expect(card.getAllByRole("button").at(-1)).toBe(settle);
  await act(async () => {
    fireEvent.click(settle!);
    await Promise.resolve();
  });
  await waitFor(() => expect(handlers.onDecide).toHaveBeenCalledWith({ type: "settle" }, "advice"));
});

test("advice the reader must act on says what to decide and adds no step", () => {
  renderWithAppMaitai(
    <InboxTurnRow
      item={advised(row("review"), null, "Check the new spacing before merging")}
      {...props()}
    />,
  );
  const card = within(screen.getByRole("article"));
  expect(card.getByText("Check the new spacing before merging")).toBeTruthy();
  expect(card.getAllByRole("button").at(-1)).toBe(card.getByRole("button", { name: "Accept" }));
});

test("advice for an earlier episode is not shown", () => {
  const item = advised(row("review"), { type: "accept" });
  renderWithAppMaitai(
    <InboxTurnRow
      item={{ ...item, turn: { ...item.turn!, turn: { ...item.turn!.turn, episode: "next" } } }}
      {...props()}
    />,
  );
  expect(screen.queryByText("What Nodex makes of it")).toBeNull();
});
