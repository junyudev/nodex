import { buildCodexUserAttachmentsFromContent } from "../../../../../shared/codex-user-attachment-projection";
import { buildAgentHistoryImageSource } from "../../../../../shared/agent-history-images";
import { buildAgentRuntimeAttachmentSource } from "../../../../../shared/agent-runtime-attachments";
import { act } from "react";
import { fireEvent, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { render, settleAsyncRender } from "../../../../test/dom";
import { installWindowApi } from "../../../../test/browser-globals";
import { createTestQueryClient, TestQueryProvider } from "../../../../test/query";
import * as imageAssets from "@/lib/content-image";
import {
  ContentImageScopeProvider,
  THIS_COMPUTER_IMAGE_SCOPE,
  registerUserAttachmentImagePreviewOpener,
  type OpenUserAttachmentImagePreviewOptions,
} from "@/lib/content-image";
import { conversationImageScope } from "../conversation-markdown-source";
import {
  UserAttachmentStrip,
  UserMessageImageGallery,
  UserMessageImageReference,
} from "./user-message-attachments";

afterEach(() => {
  vi.restoreAllMocks();
});

/** What reached the file system; opening a preview also reports its use. */
const imageReads = (invoke: { readonly mock: { readonly calls: readonly unknown[][] } }) =>
  invoke.mock.calls.filter(([channel]) => channel === "read-file-binary");

describe("UserAttachmentStrip", () => {
  test("waits, without reading, until the chat holds the attachment's source", async () => {
    const invoke = vi.fn(async () => ({ contentsBase64: "aW1hZ2U=", mimeType: "image/png" }));
    const resolveRuntimeAttachment = vi.fn(async () => "/managed/image.png");
    installWindowApi({ invoke, on: () => () => {} });
    const scope = (held: boolean) =>
      conversationImageScope(
        {
          projectId: null,
          hostId: "local",
          threadId: "thread",
          cwd: "/workspace",
          workspaceRoot: "/workspace",
          sourceIdentity: "loading-item",
          authority: {},
          nativeConnection: { sourceEpoch: "epoch", transportKind: "stdio", generation: 1 },
          sourceRoot: { hostId: "local", threadId: "thread" },
          isCurrent: () => true,
          isResourceCurrent: () => true,
        },
        { resolveRuntimeAttachment },
        held,
      );
    const attachments = buildCodexUserAttachmentsFromContent(
      [
        {
          type: "image",
          url: buildAgentRuntimeAttachmentSource({
            sourceThreadId: "source",
            itemId: "item",
            attachmentId: "attachment",
          }),
        },
      ],
      "user-message",
    );
    const strip = (held: boolean) => (
      <TestQueryProvider client={client}>
        <ContentImageScopeProvider scope={scope(held)}>
          <UserAttachmentStrip attachments={attachments} />
        </ContentImageScopeProvider>
      </TestQueryProvider>
    );
    const client = createTestQueryClient();
    const view = render(strip(false));
    await view.findByRole("status", { name: "Loading user attachment" });
    expect(resolveRuntimeAttachment).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();

    // The chat's transcript arrives: its scope now holds the source.
    view.rerender(strip(true));
    await view.findByRole("button", { name: "Open image preview" });
    expect(resolveRuntimeAttachment).toHaveBeenCalledTimes(1);
    expect(view.container.querySelector("img")?.getAttribute("src")).toBe(
      "data:image/png;base64,aW1hZ2U=",
    );
    view.unmount();
  });

  test("opens a Runtime image without a separate original using its single copy read", async () => {
    const invoke = vi.fn(async () => ({
      contentsBase64: "aW1hZ2U=",
      mimeType: "image/png",
    }));
    installWindowApi({ invoke, on: () => () => {} });
    const reference = {
      sourceThreadId: "fork-source",
      itemId: "original-user-item",
      attachmentId: "image-asset",
    };
    const resolveRuntimeAttachment = vi.fn(async () => "/managed/runtime/attachments/image.png");
    const view = render(
      <TestQueryProvider>
        <ContentImageScopeProvider
          scope={{
            ...THIS_COMPUTER_IMAGE_SCOPE,
            conversationId: "selected-child",
            hostId: "local",
            resolveRuntimeAttachment: resolveRuntimeAttachment,
          }}
        >
          <UserAttachmentStrip
            attachments={buildCodexUserAttachmentsFromContent(
              [{ type: "image", url: buildAgentRuntimeAttachmentSource(reference) }],
              reference.itemId,
            )}
          />
        </ContentImageScopeProvider>
      </TestQueryProvider>,
    );
    const thumbnail = await view.findByRole("button", { name: "Open image preview" });
    await act(async () => fireEvent.click(thumbnail));
    expect(view.getByRole("dialog", { name: "Image preview" }).querySelector("img")?.src).toBe(
      "data:image/png;base64,aW1hZ2U=",
    );
    expect(resolveRuntimeAttachment).toHaveBeenCalledExactlyOnceWith(reference);
    expect(imageReads(invoke)).toEqual([
      ["read-file-binary", { hostId: "local", path: "/managed/runtime/attachments/image.png" }],
    ]);
    expect(view.container.querySelector("img")?.getAttribute("src")).toBe(
      "data:image/png;base64,aW1hZ2U=",
    );
    view.unmount();
  });

  test.each(["available", "removed"] as const)(
    "reads a sent image once for its thumbnail and inline reference with its original %s",
    async (availability) => {
      const reference = { sourceThreadId: "fork-source", itemId: "message", attachmentId: "photo" };
      const copySource = buildAgentRuntimeAttachmentSource(reference);
      const originalSource = buildAgentRuntimeAttachmentSource({
        ...reference,
        variant: "original",
      });
      const copy = "data:image/jpeg;base64,Y29weQ==";
      const original = "data:image/png;base64,b3JpZ2luYWw=";
      const save = vi.spyOn(imageAssets, "downloadImageDataUrl").mockResolvedValue(undefined);
      let finishOriginalRead!: (value: string) => void;
      let failOriginalRead!: (error: Error) => void;
      const originalRead = new Promise<string>((resolve, reject) => {
        finishOriginalRead = resolve;
        failOriginalRead = reject;
      });
      let finishDecoding!: () => void;
      const decoded = new Promise<void>((resolve) => (finishDecoding = resolve));
      vi.spyOn(globalThis, "Image").mockImplementation(function Image() {
        return Object.assign(document.createElement("img"), { decode: () => decoded });
      });
      const resolveRuntimeAttachment = vi.fn(async ({ variant }: { variant?: string }) =>
        variant === "original" ? originalRead : copy,
      );
      const attachments = buildCodexUserAttachmentsFromContent(
        [{ type: "image", url: copySource }],
        reference.itemId,
        { [copySource]: originalSource },
      );
      const view = render(
        <TestQueryProvider>
          <ContentImageScopeProvider
            scope={{ ...THIS_COMPUTER_IMAGE_SCOPE, resolveRuntimeAttachment }}
          >
            <UserMessageImageGallery attachments={attachments} text="[Image #1]">
              <UserAttachmentStrip attachments={attachments} />
              <UserMessageImageReference reference={{ number: 1, caption: "", path: null }} />
            </UserMessageImageGallery>
          </ContentImageScopeProvider>
        </TestQueryProvider>,
      );
      const thumbnail = await view.findByRole("button", { name: "Open image preview" });
      const inline = await view.findByRole("button", { name: "Open Image #1" });
      expect(thumbnail.querySelector("img")?.getAttribute("src")).toBe(copy);
      expect(inline.querySelector("img")?.getAttribute("src")).toBe(copy);
      expect(resolveRuntimeAttachment).toHaveBeenCalledExactlyOnceWith(reference);

      await act(async () => fireEvent.click(inline));
      const dialog = view.getByRole("dialog", { name: "Image preview" });
      const image = dialog.querySelector("img");
      expect(image?.getAttribute("src")).toBe(copy);
      expect(resolveRuntimeAttachment).toHaveBeenNthCalledWith(2, {
        ...reference,
        variant: "original",
      });

      await act(async () => fireEvent.click(view.getByRole("button", { name: "Download image" })));
      expect(save).not.toHaveBeenCalled();
      await act(async () => {
        if (availability === "available") finishOriginalRead(original);
        else failOriginalRead(new Error("Original file disappeared during the read"));
      });
      if (availability === "available") {
        expect(save).toHaveBeenCalledExactlyOnceWith(original, expect.stringMatching(/\.png$/u));
      } else {
        expect(save).toHaveBeenCalledExactlyOnceWith(copy, expect.stringMatching(/\.jpg$/u));
      }
      expect(resolveRuntimeAttachment).toHaveBeenCalledTimes(2);
      expect(image?.getAttribute("src")).toBe(copy);
      await act(async () => finishDecoding());
      expect(dialog.querySelector("img")).toBe(image);
      expect(image?.getAttribute("src")).toBe(availability === "available" ? original : copy);
      expect(thumbnail.querySelector("img")?.getAttribute("src")).toBe(copy);
      view.unmount();
    },
  );

  test("resolves native file-ID images through the hosted-image boundary", async () => {
    const invoke = vi.fn(async () => ({
      ok: true,
      dataBase64: "aW1hZ2U=",
      mimeType: "image/png",
    }));
    installWindowApi({ invoke, on: () => () => {} });
    const view = render(
      <TestQueryProvider>
        <ContentImageScopeProvider
          scope={{ ...THIS_COMPUTER_IMAGE_SCOPE, conversationId: "thread", hostId: "local" }}
        >
          <UserAttachmentStrip
            attachments={buildCodexUserAttachmentsFromContent(
              [{ type: "image", fileId: "asset-native" }],
              "native-user-message",
            )}
          />
        </ContentImageScopeProvider>
      </TestQueryProvider>,
    );

    await view.findByRole("button", { name: "Open image preview" });
    expect(invoke).toHaveBeenCalledExactlyOnceWith("codex:conversation-image-asset:resolve", {
      hostId: "local",
      pointer: "file-service://asset-native",
    });
  });

  test("resolves native history image descriptors through their owning session without arbitrary file reads", async () => {
    const invoke = vi.fn(async () => ({
      bytes: new TextEncoder().encode("image"),
      mimeType: "image/png",
    }));
    installWindowApi({
      invoke,
      on: () => () => {},
      resolveManagedAssetPath: () => "/tmp/native-image.png",
    });
    const reference = { sessionId: "native-session", nativeMessageId: "native-message", index: 2 };
    const resolveHistoryImage = vi.fn(async () => "nodex://assets/native-image.png");
    const view = render(
      <TestQueryProvider>
        <ContentImageScopeProvider
          scope={{
            ...THIS_COMPUTER_IMAGE_SCOPE,
            conversationId: "thread",
            hostId: "local",
            resolveHistoryImage: resolveHistoryImage,
          }}
        >
          <UserAttachmentStrip
            attachments={[
              {
                type: "image",
                id: "native",
                source: buildAgentHistoryImageSource(reference),
                sourceKind: "remote-pointer",
              },
            ]}
          />
        </ContentImageScopeProvider>
      </TestQueryProvider>,
    );
    await view.findByRole("button", { name: "Open image preview" });
    expect(resolveHistoryImage).toHaveBeenCalledExactlyOnceWith(reference);
    expect(invoke).toHaveBeenCalledExactlyOnceWith(
      "asset:image:read",
      "nodex://assets/native-image.png",
    );
    expect(view.container.querySelector("img")?.getAttribute("src")).toBe(
      "data:image/png;base64,aW1hZ2U=",
    );
  });
  test("rejects a native image resolver result that is not an owned asset", async () => {
    const invoke = vi.fn(async () => {
      throw new Error("Unexpected file read");
    });
    installWindowApi({ invoke, on: () => () => {} });
    const view = render(
      <TestQueryProvider>
        <ContentImageScopeProvider
          scope={{
            ...THIS_COMPUTER_IMAGE_SCOPE,
            conversationId: "thread",
            hostId: "local",
            resolveHistoryImage: async () => "/private/secret.png",
          }}
        >
          <UserAttachmentStrip
            attachments={[
              {
                type: "image",
                id: "native",
                source: buildAgentHistoryImageSource({
                  sessionId: "session",
                  nativeMessageId: "message",
                  index: 0,
                }),
                sourceKind: "remote-pointer",
              },
            ]}
          />
        </ContentImageScopeProvider>
      </TestQueryProvider>,
    );
    await view.findByRole("img", { name: "Image failed to load" });
    expect(invoke).not.toHaveBeenCalled();
    expect(view.queryByRole("button", { name: "Open image preview" })).toBeNull();
  });

  test("renders remote thumbnails with preview action", async () => {
    const view = render(
      <TestQueryProvider>
        <UserAttachmentStrip
          attachments={[
            {
              type: "image",
              id: "remote-image",
              source: "data:image/png;base64,aW1hZ2U=",
              sourceKind: "inline-image",
            },
          ]}
        />
      </TestQueryProvider>,
    );

    const image = view.container.querySelector("img");
    expect(image?.getAttribute("src")).toBe("data:image/png;base64,aW1hZ2U=");
    expect(Boolean(view.container.querySelector('[aria-label="Open image preview"]'))).toBe(true);
  });

  test("navigates all resolved message images inside one preview session", async () => {
    const firstSource = "data:image/png;base64,Zmlyc3Q=";
    const secondSource = "data:image/png;base64,c2Vjb25k";
    const view = render(
      <TestQueryProvider>
        <UserAttachmentStrip
          attachments={[
            {
              type: "image",
              id: "first-image",
              source: firstSource,
              sourceKind: "inline-image",
            },
            {
              type: "image",
              id: "second-image",
              source: secondSource,
              sourceKind: "inline-image",
            },
          ]}
        />
      </TestQueryProvider>,
    );

    const triggers = await view.findAllByRole("button", { name: "Open image preview" });
    await act(async () => {
      fireEvent.click(triggers[0]);
    });

    const dialog = await view.findByRole("dialog", { name: "Image preview" });
    expect(dialog.querySelector("img")?.getAttribute("src")).toBe(firstSource);
    expect(view.queryByRole("button", { name: "Previous image" })).toBeNull();

    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: "Next image" }));
    });

    await waitFor(() => {
      expect(dialog.querySelector("img")?.getAttribute("src")).toBe(secondSource);
    });
    expect(view.getByRole("button", { name: "Previous image" })).not.toBeNull();
    expect(view.queryByRole("button", { name: "Next image" })).toBeNull();

    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: "Close image preview" }));
    });
    await waitFor(() => expect(document.activeElement).toBe(triggers[0]));
  });

  test("keeps thread clicks in the lightbox and routes only Edit to its Composer", async () => {
    const opened: OpenUserAttachmentImagePreviewOptions[] = [];
    const unregister = registerUserAttachmentImagePreviewOpener(async (options) => {
      opened.push(options);
      return true;
    });
    const source = "data:image/png;base64,dGhyZWFk";
    const view = render(
      <TestQueryProvider>
        <ContentImageScopeProvider
          scope={{
            ...THIS_COMPUTER_IMAGE_SCOPE,
            composerTarget: {
              channelId: "AppScope:app/ThreadScope:session:task::root",
              placement: "root",
            },
            conversationId: "thread-1",
            hostId: "local",
          }}
        >
          <UserAttachmentStrip
            attachments={[
              {
                type: "image",
                id: "thread-image",
                source,
                sourceKind: "inline-image",
              },
            ]}
          />
        </ContentImageScopeProvider>
      </TestQueryProvider>,
    );

    try {
      const preview = await view.findByRole("button", { name: "Open image preview" });
      await act(async () => {
        fireEvent.click(preview);
      });
      expect(view.getByRole("dialog", { name: "Image preview" })).toBeTruthy();
      expect(opened).toEqual([]);

      await act(async () => {
        fireEvent.click(view.getByRole("button", { name: "Edit image" }));
        await Promise.resolve();
      });

      expect(opened).toHaveLength(1);
      expect(opened[0]).toMatchObject({
        composerTarget: {
          channelId: "AppScope:app/ThreadScope:session:task::root",
          placement: "root",
        },
        entrypoint: "lightbox_edit_button",
        openInEditor: true,
        threadId: "thread-1",
      });
    } finally {
      unregister();
      view.unmount();
      vi.restoreAllMocks();
    }
  });

  test("shows failed remote thumbnails without an automatic retry or preview action", async () => {
    const invoke = vi.fn(async () => ({
      ok: false,
      status: 404,
      message: "Image not found",
    }));
    installWindowApi({
      invoke,
      on: () => () => {},
    });
    const view = render(
      <TestQueryProvider>
        <UserAttachmentStrip
          attachments={[
            {
              type: "image",
              id: "remote-image",
              source: "file-service://missing",
              sourceKind: "remote-pointer",
            },
          ]}
        />
      </TestQueryProvider>,
    );

    expect(view.queryByLabelText("Loading user attachment")).not.toBeNull();
    await waitFor(() => {
      expect(view.queryByLabelText("Loading user attachment")).toBeNull();
    });
    expect(view.getByRole("img", { name: "Image failed to load" }).textContent).toBe("Failed");
    expect(view.queryByRole("button", { name: "Retry image" })).toBeNull();
    expect(view.queryByRole("button", { name: "Open image preview" })).toBeNull();
    await settleAsyncRender();
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  test("materializes a protocol localImage on its trusted local host", async () => {
    const invokeCalls: string[] = [];
    installWindowApi({
      invoke: async (channel: string) => {
        invokeCalls.push(channel);
        return {
          contentsBase64: "aW1hZ2U=",
          mimeType: "image/png",
        };
      },
      on: () => () => {},
    });

    const view = render(
      <TestQueryProvider>
        <UserAttachmentStrip
          attachments={[
            {
              type: "image",
              id: "local-image",
              source: "/Users/example/secret.png",
              sourceKind: "local-image",
            },
          ]}
        />
      </TestQueryProvider>,
    );

    await waitFor(() => {
      expect(view.container.querySelector("img")?.getAttribute("src")).toBe(
        "data:image/png;base64,aW1hZ2U=",
      );
    });

    expect(invokeCalls).toEqual(["read-file-binary"]);
    expect(Boolean(view.container.querySelector('[aria-label="Open image preview"]'))).toBe(true);
  });

  test("keeps an unreadable local image's place in the message's viewer", async () => {
    const invoke = vi.fn(async (_channel: string, input: unknown) => {
      const path = (input as { path: string }).path;
      if (path === "/images/missing.png") throw new Error("ENOENT");
      return {
        contentsBase64: path === "/images/first.png" ? "Zmlyc3Q=" : "bGFzdA==",
        mimeType: "image/png",
      };
    });
    installWindowApi({ invoke, on: () => () => {} });
    const view = render(
      <TestQueryProvider>
        <UserAttachmentStrip
          attachments={["first", "missing", "last"].map((id) => ({
            type: "image",
            id,
            source: `/images/${id}.png`,
            sourceKind: "local-image",
          }))}
        />
      </TestQueryProvider>,
    );

    await view.findByRole("img", { name: "Image failed to load" });
    await waitFor(() => {
      expect(view.getAllByRole("button", { name: "Open image preview" })).toHaveLength(2);
    });
    const triggers = view.getAllByRole("button", { name: "Open image preview" });
    await act(async () => {
      fireEvent.click(triggers[0]);
      await Promise.resolve();
    });
    const dialog = await view.findByRole("dialog", { name: "Image preview" });
    expect(dialog.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,Zmlyc3Q=");
    const next = () =>
      act(async () => {
        fireEvent.click(within(dialog).getByRole("button", { name: "Next image" }));
        await Promise.resolve();
      });
    // The message was sent with three images, so its viewer counts three.
    await next();
    expect(within(dialog).getByText("Image 2 of 3")).toBeDefined();
    expect(await within(dialog).findByText("Image unavailable")).toBeDefined();
    expect(within(dialog).queryByRole("button", { name: "Edit image" })).toBeNull();
    await next();
    await waitFor(() => {
      expect(within(dialog).getByRole("img", { name: "User attachment" }).getAttribute("src")).toBe(
        "data:image/png;base64,bGFzdA==",
      );
    });
    expect(within(dialog).queryByRole("button", { name: "Next image" })).toBeNull();
    expect(view.queryByRole("button", { name: "Retry image" })).toBeNull();
    // Each picture was read once; only the missing one is asked for again.
    expect(
      imageReads(invoke).filter(
        ([, input]) => (input as { path: string }).path !== "/images/missing.png",
      ),
    ).toHaveLength(2);
  });

  test("opens a loaded local image from the same bytes after its source disappears", async () => {
    const invoke = vi
      .fn()
      .mockResolvedValueOnce({ contentsBase64: "aW1hZ2U=", mimeType: "image/png" })
      .mockRejectedValue(new Error("ENOENT"));
    installWindowApi({ invoke, on: () => () => {} });
    const view = render(
      <TestQueryProvider>
        <UserAttachmentStrip
          attachments={[
            {
              type: "image",
              id: "loaded-local",
              source: "/images/loaded.png",
              sourceKind: "local-image",
            },
          ]}
        />
      </TestQueryProvider>,
    );

    const trigger = await view.findByRole("button", { name: "Open image preview" });
    await act(async () => {
      fireEvent.click(trigger);
      await Promise.resolve();
    });
    const dialog = await view.findByRole("dialog", { name: "Image preview" });
    expect(dialog.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,aW1hZ2U=");
    await settleAsyncRender();
    expect(imageReads(invoke)).toHaveLength(1);
  });

  test("reads a protocol localImage on its recorded execution host", async () => {
    const invoke = vi.fn(async () => ({ contentsBase64: "aW1hZ2U=", mimeType: "image/png" }));
    installWindowApi({
      invoke,
      on: () => () => {},
    });

    const view = render(
      <TestQueryProvider>
        <ContentImageScopeProvider
          scope={{
            ...THIS_COMPUTER_IMAGE_SCOPE,
            conversationId: "remote-conversation",
            hostId: "ssh:remote",
          }}
        >
          <UserAttachmentStrip
            attachments={[
              {
                type: "image",
                id: "remote-host-local-image",
                source: "/Users/example/secret.png",
                sourceKind: "local-image",
              },
            ]}
          />
        </ContentImageScopeProvider>
      </TestQueryProvider>,
    );

    await view.findByRole("button", { name: "Open image preview" });
    expect(invoke).toHaveBeenCalledExactlyOnceWith("read-file-binary", {
      hostId: "ssh:remote",
      path: "/Users/example/secret.png",
    });
    expect(view.getByRole("img", { name: "User attachment" }).getAttribute("src")).toBe(
      "data:image/png;base64,aW1hZ2U=",
    );
  });
});
