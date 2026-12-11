import { act, render } from "@testing-library/react";
import { useLayoutEffect, useRef } from "react";
import { describe, expect, test } from "vite-plus/test";
import {
  markOutgoingMessageEntrance,
  outgoingMessageEntranceRef,
  type OutgoingMessageEntrance,
} from "./outgoing-message-entrance";

function Message({
  id,
  entrance = "rise",
  reducedMotion = false,
}: {
  id: string;
  entrance?: OutgoingMessageEntrance;
  reducedMotion?: boolean;
}) {
  return (
    <div data-message={id} ref={outgoingMessageEntranceRef(id, entrance, reducedMotion)}>
      message
    </div>
  );
}

/** Following the append brings the message to `gapPx` above the composer. */
function Conversation({ rowKey, gapPx, id }: { rowKey: string; gapPx: number; id: string }) {
  const viewport = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = viewport.current!;
    element.scrollTop = element.scrollHeight;
  }, []);
  return (
    <div data-thread-user-message-navigation-portal-target="true" style={{ position: "relative" }}>
      <div ref={viewport} style={{ height: 100, overflow: "auto" }}>
        <div style={{ height: 160 }}>
          <div style={{ height: 160 - gapPx, display: "flex", alignItems: "flex-end" }}>
            <Message key={rowKey} id={id} />
          </div>
        </div>
      </div>
      <div data-thread-scroll-footer="true">
        <div data-composer-surface="true" style={{ height: 40 }} />
      </div>
    </div>
  );
}

const entranceOf = (container: HTMLElement) => {
  const node = container.querySelector<HTMLElement>("[data-message]")!;
  return { node, animations: node.getAnimations() };
};

describe("outgoing message entrance", () => {
  test("measures clearance after the append scroll and continues through its row's replacement", async () => {
    markOutgoingMessageEntrance("sent");
    const view = render(<Conversation rowKey="pending" gapPx={20} id="sent" />);
    await act(async () => {
      await Promise.resolve();
    });
    const pending = entranceOf(view.container);
    expect(pending.animations).toHaveLength(1);
    const [animation] = pending.animations;
    const [from] = (animation!.effect as KeyframeEffect).getKeyframes();
    expect(from).toMatchObject({ opacity: "0", transform: "translateY(12px)" });
    animation!.pause();
    animation!.currentTime = 60;

    // The chat's own row for the message replaces the pending one under a new key.
    view.rerender(<Conversation rowKey="canonical" gapPx={20} id="sent" />);
    await act(async () => {
      await Promise.resolve();
    });
    const canonical = entranceOf(view.container);
    expect(canonical.node).not.toBe(pending.node);
    expect(pending.node.isConnected).toBe(false);
    expect(canonical.animations).toEqual([animation]);
    expect(animation!.currentTime).toBe(60);
    expect(animation!.playState).toBe("paused");
  });

  test("runs only for a message just sent, and stops when its row leaves", async () => {
    const unmarked = render(<Message id="history" />);
    expect(entranceOf(unmarked.container).animations).toHaveLength(0);

    markOutgoingMessageEntrance("reduced");
    const reduced = render(<Message id="reduced" reducedMotion />);
    expect(entranceOf(reduced.container).animations).toHaveLength(0);

    markOutgoingMessageEntrance("steer");
    const steer = render(<Message id="steer" entrance="fade" />);
    const [fade] = entranceOf(steer.container).animations;
    expect((fade!.effect as KeyframeEffect).getKeyframes()[0]).not.toHaveProperty("transform");
    steer.unmount();
    await act(async () => {
      await Promise.resolve();
    });
    expect(fade!.playState).toBe("idle");
  });
});
