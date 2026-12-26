import { act } from "react";
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { RenderBoundary } from "./render-boundary";

const broken = new Set<string>();

function Content({ name }: { readonly name: string }) {
  if (broken.has(name)) throw new Error(`${name} failed`);
  return <p>{name}</p>;
}

function Contained({ name }: { readonly name: string }) {
  return (
    <RenderBoundary
      resetKey={name}
      renderFailure={({ repeated, retry }) => (
        <button onClick={retry}>{repeated ? "Failed again" : "Failed"}</button>
      )}
    >
      <Content name={name} />
    </RenderBoundary>
  );
}

const retry = (name: string) =>
  act(async () => {
    screen.getByRole("button", { name }).click();
    await Promise.resolve();
  });

describe("RenderBoundary", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => {
    broken.clear();
    vi.restoreAllMocks();
  });

  test("tries the same content again and says when that failed too", async () => {
    broken.add("chat");
    render(<Contained name="chat" />);
    await retry("Failed");
    expect(screen.getByRole("button", { name: "Failed again" })).toBeTruthy();

    broken.clear();
    await retry("Failed again");
    expect(screen.getByText("chat")).toBeTruthy();
  });

  test("opens other content normally, and contains a failure of that content too", async () => {
    broken.add("first").add("third");
    const view = render(<Contained name="first" />);
    await retry("Failed");
    expect(screen.getByRole("button", { name: "Failed again" })).toBeTruthy();

    view.rerender(<Contained name="second" />);
    expect(screen.getByText("second")).toBeTruthy();

    // The switch that resets the boundary is also the render that fails.
    view.rerender(<Contained name="third" />);
    expect(screen.getByRole("button", { name: "Failed" })).toBeTruthy();
  });
});
