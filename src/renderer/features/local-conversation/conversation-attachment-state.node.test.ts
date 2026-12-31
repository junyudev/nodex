import { expect, it } from "vite-plus/test";
import { makeLocalConversationAttachmentFailure } from "./conversation-attachment-state";

it("keeps distinct reasons in order and falls back when there are none", () => {
  const failure = new Error("Connection lost", {
    cause: { message: "Connection lost", cause: "Agent execution could not start." },
  });
  expect(makeLocalConversationAttachmentFailure(failure)).toEqual({
    status: "failed",
    message: "Connection lost · Agent execution could not start.",
  });
  expect(makeLocalConversationAttachmentFailure(new Error(""))).toEqual({
    status: "failed",
    message: "The thread could not be restored.",
  });
});
