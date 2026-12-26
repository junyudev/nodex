import { parsePageWork } from "../../../src/shared/work-graph";
import type { Page } from "playwright";
import * as Y from "yjs";
import { encodeRecoveryBundle } from "../../../src/shared/block-documents/recovery-bundle";
import { buildRecoveryDraftCapture } from "../seed/recovery-draft";
import { readPageBlockOutline } from "./page-block-outline";
import { LIBRARY_INBOX, type InboxScope, type InboxWindow } from "../../../src/shared/inbox";

import type { CoreResult } from "../../../src/shared/core-result";
import type { IpcApi } from "../../../src/shared/ipc-api";
import { createBoundedOperationId } from "../../../src/shared/operation-identity";
import { compilePageLifecycleRequestV2 } from "../../../src/shared/page-lifecycle-v2-runtime";
import type {
  AutomationHistoryResponse,
  PageChatActivitySummaryResult,
  PageChatWindow,
  Project,
  ProjectCreateInput,
} from "../../../src/shared/types";
import type {
  ScenarioBoardObservation,
  ScenarioDocumentCheckpointSeed,
  ScenarioDocumentReplacement,
  ScenarioHostedDatabaseSeed,
  ScenarioLibraryFileSeed,
  ScenarioPageObservation,
  ScenarioPageFileEntrySeed,
  ScenarioPageSeed,
  ScenarioRecoveryDraftSeed,
  ScenarioRelatedChatSeed,
  ScenarioRelatedChatSeedResult,
  ScenarioInboxDispatchSeed,
  ScenarioSeedPort,
  ScenarioStandalonePageSeed,
} from "../contracts";
import { handledMessagesOf } from "../contracts";
import type {
  SidebarSectionCreateInput,
  SidebarSectionMoveItemInput,
  SidebarSectionSessionCreateInput,
} from "../../../src/shared/sidebar-sections";
import { createUuidV7 } from "../../../src/shared/uuid-v7";
import { normalizeScenarioBoardGroups } from "./normalize-board-groups";
import {
  ensurePrimaryDataSourcePropertyCount,
  readPrimaryDataSourcePropertyCount,
  type ScenarioDatabasePort,
} from "../seed/primary-data-source-properties";

type IpcChannel = keyof IpcApi;

const unwrapCoreResult = <Value>(result: CoreResult<Value>, label: string): Value => {
  if (result.ok) return result.value;
  throw new Error(`${label} failed: ${result.error.message}`);
};

const requireSuccess = <Value>(
  result:
    | { readonly ok: true; readonly value: Value }
    | {
        readonly ok: false;
        readonly error: { readonly message: string };
      },
  label: string,
): Value => {
  if (result.ok) return result.value;
  throw new Error(`${label} failed: ${result.error.message}`);
};

export class RendererIpcSeedAdapter implements ScenarioSeedPort {
  readonly #page: Page;

  constructor(page: Page) {
    this.#page = page;
  }

  async #invoke<Channel extends IpcChannel>(
    channel: Channel,
    ...args: IpcApi[Channel]["args"]
  ): Promise<IpcApi[Channel]["result"]> {
    return (await this.#page.evaluate(
      async ({ targetChannel, targetArgs }) => {
        const api = (
          window as unknown as {
            api?: { invoke(channel: string, ...args: unknown[]): Promise<unknown> };
          }
        ).api;
        if (!api) throw new Error("Nodex preload API is unavailable");
        return await api.invoke(targetChannel, ...(targetArgs as unknown[]));
      },
      { targetChannel: channel as string, targetArgs: args as unknown[] },
    )) as IpcApi[Channel]["result"];
  }

  async createProject(input: ProjectCreateInput): Promise<Project> {
    return unwrapCoreResult(
      await this.#invoke("projects:create", {
        operationId: createBoundedOperationId("scenario.project.create"),
        payload: { projectId: createUuidV7(), input },
      }),
      "Project creation",
    );
  }

  async createPage(input: ScenarioPageSeed): Promise<{ readonly documentId: string }> {
    const preflight = requireSuccess(
      await this.#invoke("pages:lifecycle:preflight", input.projectId, input.pageId),
      `Preflight ${input.title}`,
    );
    const request = compilePageLifecycleRequestV2({
      intent: {
        kind: "create",
        operationId: input.operationId,
        projectId: input.projectId,
        pageId: input.pageId,
        status: input.status,
        input: { id: input.pageId, title: input.title, description: input.markdown },
      },
      preflight,
    });
    const receipt = requireSuccess(
      await this.#invoke("pages:lifecycle:apply", input.projectId, request),
      `Create ${input.title}`,
    );
    return { documentId: receipt.documentId };
  }

  async createStandalonePage(input: ScenarioStandalonePageSeed): Promise<void> {
    const parent = input.parentPageId
      ? requireSuccess(
          await this.#invoke("block-document:owned:prepare", input.projectId, input.parentPageId),
          "Prepare parent Page",
        )
      : null;
    const metadata = requireSuccess(
      await this.#invoke(
        "library-module:read",
        { kind: "library" },
        { read: { mode: "metadata" } },
      ),
      "Read Library metadata",
    );
    requireSuccess(
      await this.#invoke(
        "library-module:apply",
        { kind: "library" },
        {
          operationId: input.operationId,
          storeEpoch: metadata.storeEpoch,
          operation: {
            kind: "create_page",
            pageId: input.pageId,
            documentId: input.documentId,
            title: input.title,
            parent:
              parent && input.parentPageId
                ? {
                    kind: "page",
                    pageId: input.parentPageId,
                    expectedDocumentGeneration: parent.generation,
                    expectedDocumentHeadSeq: parent.headSeq,
                    insertion: input.beforeBlockId
                      ? { kind: "before", anchorBlockId: input.beforeBlockId }
                      : { kind: "append" },
                  }
                : { kind: "library" },
          },
        },
      ),
      `Create standalone ${input.title}`,
    );
  }

  async createHostedDatabase({
    projectId,
    parentPageId,
    operationId,
    ...database
  }: ScenarioHostedDatabaseSeed): Promise<void> {
    const parent = requireSuccess(
      await this.#invoke("block-document:owned:prepare", projectId, parentPageId),
      "Prepare Database host Page",
    );
    requireSuccess(
      await this.#invoke(
        "library-module:apply",
        { kind: "library" },
        {
          operationId,
          storeEpoch: parent.storeEpoch,
          operation: {
            kind: "create_database",
            ...database,
            parent: {
              kind: "page",
              pageId: parentPageId,
              expectedDocumentGeneration: parent.generation,
              expectedDocumentHeadSeq: parent.headSeq,
            },
          },
        },
      ),
      `Create ${database.name}`,
    );
  }

  async createStandaloneCanvas(
    input: Parameters<ScenarioSeedPort["createStandaloneCanvas"]>[0],
  ): Promise<void> {
    const metadata = requireSuccess(
      await this.#invoke(
        "library-module:read",
        { kind: "library" },
        { read: { mode: "metadata" } },
      ),
      "Read Library metadata",
    );
    requireSuccess(
      await this.#invoke(
        "library-module:apply",
        { kind: "library" },
        {
          operationId: createUuidV7(),
          storeEpoch: metadata.storeEpoch,
          operation: {
            kind: "create_canvas",
            canvasId: input.canvasId,
            documentId: input.documentId,
            displayName: input.name,
            destination: { kind: "library" },
          },
        },
      ),
      "Create Canvas",
    );
  }

  #databasePort(): ScenarioDatabasePort {
    return {
      read: async (request) =>
        await this.#invoke("database-module:read", request.projectId, request),
      apply: async (request) =>
        await this.#invoke("database-module:apply", request.projectId, request),
    };
  }

  async ensurePrimaryDataSourcePropertyCount(
    projectId: string,
    count: number,
  ): Promise<{ readonly commitSeq: number; readonly propertyCount: number }> {
    return await ensurePrimaryDataSourcePropertyCount(this.#databasePort(), projectId, count);
  }

  async readPrimaryDataSourcePropertyCount(projectId: string): Promise<number> {
    return await readPrimaryDataSourcePropertyCount(this.#databasePort(), projectId);
  }

  async applySchedules(intent: Parameters<ScenarioSeedPort["applySchedules"]>[0]) {
    return unwrapCoreResult(
      await this.#invoke("schedule:apply", { operationId: createUuidV7(), intent }),
      "Plan Pages",
    );
  }

  async readDatabase(request: Parameters<ScenarioDatabasePort["read"]>[0]) {
    return await this.#databasePort().read(request);
  }

  async applyDatabase(request: Parameters<ScenarioDatabasePort["apply"]>[0]) {
    return await this.#databasePort().apply(request);
  }

  async replaceOwnedDocument(
    input: ScenarioDocumentReplacement,
  ): Promise<{ readonly commitSeq: number; readonly createdBlockIds: readonly string[] }> {
    const descriptor = requireSuccess(
      await this.#invoke("block-document:owned:prepare", input.projectId, input.pageId),
      `Prepare ${input.pageId}`,
    );
    const mutation = requireSuccess(
      await this.#invoke("block-documents:mutate", input.projectId, descriptor.documentId, {
        mutationId: input.mutationId,
        projectId: input.projectId,
        storeEpoch: descriptor.storeEpoch,
        clientSessionId: input.clientSessionId,
        actor: { kind: "scenario_seed" },
        documentId: descriptor.documentId,
        generation: descriptor.generation,
        expectedHeadSeq: descriptor.headSeq,
        markdown: input.markdown,
      }),
      `Replace ${input.pageId}`,
    );
    return { commitSeq: mutation.commitSeq, createdBlockIds: mutation.createdBlockIds };
  }

  async readPageBlockTree(projectId: string, pageId: string) {
    const clientSessionId = createUuidV7();
    const descriptor = requireSuccess(
      await this.#invoke("block-document:owned:prepare", projectId, pageId),
      `Prepare ${pageId}`,
    );
    const request = { projectId, documentId: descriptor.documentId, clientSessionId };
    requireSuccess(await this.#invoke("document-sync:subscribe", request), `Subscribe ${pageId}`);
    const document = new Y.Doc({ guid: descriptor.documentId });
    try {
      const synced = requireSuccess(
        await this.#invoke("document-sync:sync", {
          ...request,
          stateVector: Y.encodeStateVector(document),
        }),
        `Read ${pageId}`,
      );
      Y.applyUpdate(document, synced.update);
      return readPageBlockOutline(document);
    } finally {
      document.destroy();
      requireSuccess(await this.#invoke("document-sync:unsubscribe", request), `Close ${pageId}`);
    }
  }

  async captureRecoveryDraft(input: ScenarioRecoveryDraftSeed): Promise<void> {
    const request = {
      projectId: input.projectId,
      documentId: input.documentId,
      clientSessionId: createUuidV7(),
    };
    requireSuccess(
      await this.#invoke("document-sync:subscribe", request),
      `Subscribe ${input.documentId}`,
    );
    try {
      const canonical = requireSuccess(
        await this.#invoke("document-sync:sync", {
          ...request,
          stateVector: new Uint8Array([0]),
        }),
        `Read ${input.documentId}`,
      );
      const library = requireSuccess(
        await this.#invoke(
          "library-module:read",
          { kind: "project", projectId: input.projectId },
          { read: { mode: "metadata" } },
        ),
        "Read Library identity",
      );
      if (!("libraryId" in library)) throw new Error("Library metadata has no identity");
      const capture = buildRecoveryDraftCapture(input, canonical);
      requireSuccess(
        await this.#invoke("document-recovery:apply", {
          libraryId: library.libraryId,
          routingContext: { kind: "project", projectId: input.projectId },
          kind: "capture",
          operationId: createBoundedOperationId("document.recovery.capture"),
          storeEpoch: canonical.storeEpoch,
          bundle: await encodeRecoveryBundle(capture, capture.draft_id),
        }),
        `Capture ${input.draftId}`,
      );
    } finally {
      requireSuccess(
        await this.#invoke("document-sync:unsubscribe", request),
        `Close ${input.documentId}`,
      );
    }
  }

  async createLibraryFile(input: ScenarioLibraryFileSeed) {
    const access = { kind: "project" as const, projectId: input.projectId };
    const prepared = await this.#invoke("files:prepare", access, {
      operationId: input.operationId,
      source: {
        kind: "bytes",
        logicalPath: input.defaultName,
        mimeType: input.mimeType,
        bytes: input.bytes,
      },
    });
    const metadata = requireSuccess(
      await this.#invoke("library-module:read", access, { read: { mode: "metadata" } }),
      "Read Library metadata",
    );
    const result = requireSuccess(
      await this.#invoke("library-module:apply", access, {
        operationId: input.operationId,
        storeEpoch: metadata.storeEpoch,
        operation: {
          kind: "apply_file_change",
          change: {
            kind: "create",
            file_id: input.fileId,
            default_name: input.defaultName,
            mime_type: input.mimeType,
            prepared_blob_receipt_id: prepared.receiptId,
          },
        },
      }),
      `Create File ${input.defaultName}`,
    );
    const file = result.fileMutation?.file;
    if (!file || file.file_id !== input.fileId) {
      throw new Error(`Create File ${input.defaultName} omitted its committed File`);
    }
    return file;
  }

  async addPageFileEntry(input: ScenarioPageFileEntrySeed) {
    if (input.attachedByAgent) {
      throw new Error("The renderer cannot attach Files as an Agent; seed through Core instead");
    }
    const access = { kind: "project" as const, projectId: input.projectId };
    const metadata = requireSuccess(
      await this.#invoke("library-module:read", access, { read: { mode: "metadata" } }),
      "Read Library metadata",
    );
    const result = requireSuccess(
      await this.#invoke("library-module:apply", access, {
        operationId: input.operationId,
        storeEpoch: metadata.storeEpoch,
        operation: {
          kind: "apply_page_file_entries",
          page_id: input.pageId,
          expected_manifest_revision: input.expectedManifestRevision,
          changes: [
            {
              kind: "attach",
              file_id: input.fileId,
              logical_path: input.logicalPath,
              source: { kind: "direct" },
              collision_policy: "reject",
            },
          ],
        },
      }),
      `Add ${input.logicalPath} to Page`,
    );
    const receipt = result.pageFileEntries?.find((item) => item.page_id === input.pageId);
    if (!receipt) throw new Error(`Add ${input.logicalPath} omitted its Page receipt`);
    return receipt;
  }

  async readPageFileInventory(projectId: string, pageId: string) {
    const result = requireSuccess(
      await this.#invoke(
        "library-module:read",
        { kind: "project", projectId },
        { read: { mode: "page_file_inventory", page_id: pageId, limit: 100 } },
      ),
      `Read Page Files for ${pageId}`,
    );
    if (result.value.kind !== "page_file_inventory") {
      throw new Error(`Read Page Files for ${pageId} returned an unexpected value`);
    }
    return result.value.value;
  }

  async createDocumentCheckpoint(input: ScenarioDocumentCheckpointSeed): Promise<string> {
    const descriptor = requireSuccess(
      await this.#invoke("block-document:owned:prepare", input.projectId, input.pageId),
      `Prepare checkpoint ${input.label}`,
    );
    if (descriptor.documentId !== input.documentId) {
      throw new Error(`Checkpoint ${input.label} resolved a different Document`);
    }
    const checkpoint = requireSuccess(
      await this.#invoke("block-documents:history:checkpoint", input.projectId, input.documentId, {
        operationId: input.operationId,
        projectId: input.projectId,
        storeEpoch: descriptor.storeEpoch,
        documentId: input.documentId,
        expectedGeneration: descriptor.generation,
        expectedHeadSeq: descriptor.headSeq,
        cause: "scenario_seed",
        label: input.label,
        actor: { kind: "scenario_seed" },
        revisionKind: "manual",
      }),
      `Create checkpoint ${input.label}`,
    );
    return checkpoint.checkpoint.versionId;
  }

  async readPage(
    projectId: string,
    pageId: string,
    minimumCommitSeq?: number,
  ): Promise<ScenarioPageObservation> {
    const detail = requireSuccess(
      await this.#invoke("pages:detail:get", projectId, pageId, minimumCommitSeq),
      `Read ${pageId}`,
    );
    return {
      pageId: detail.page.pageId,
      title: detail.page.title,
      descriptionPreview: detail.page.preview,
      parent: detail.page.parent,
      parentRevision: detail.page.parentRevision,
      documentReadiness: detail.document.readiness,
      pageWork: parsePageWork(
        detail.intrinsicProperties.find((item) => item.key === "work")?.value ?? null,
      ),
      commitSeq: detail.commitSeq,
    };
  }

  async readBoard(
    projectId: string,
    databaseViewId: string,
    minimumCommitSeq?: number,
  ): Promise<ScenarioBoardObservation> {
    const snapshot = unwrapCoreResult(
      await this.#invoke("database:view-groups:get", projectId, {
        databaseViewId,
        ...(minimumCommitSeq === undefined ? {} : { minimumCommitSeq }),
      }),
      "Read Board groups",
    );
    const groups = normalizeScenarioBoardGroups(snapshot);
    return { totalRows: snapshot.totalRows, commitSeq: snapshot.commitSeq, groups };
  }

  async sendInboxMessage(
    body: string,
    scope: InboxScope = LIBRARY_INBOX,
  ): Promise<{ readonly pageId: string }> {
    const summary = await this.#invoke("inbox:summary", { scope });
    return requireSuccess(
      await this.#invoke("inbox:send", {
        scope,
        body,
        operationId: createBoundedOperationId("scenario.inbox.send"),
        pageId: createUuidV7(),
        documentId: createUuidV7(),
        issuedAt: Date.now(),
        storeEpoch: summary.storeEpoch,
      }),
      "Capture Inbox message",
    );
  }

  async recordSessionExecution(): Promise<never> {
    throw new Error("Execution observations are seeded through Core");
  }
  async readPageTurn(pageId: string) {
    return (await this.#invoke("work:turn", pageId)).turn;
  }
  async setPageWork(): Promise<never> {
    throw new Error("Agent work is seeded only through Core");
  }
  async reportPageWork(): Promise<never> {
    throw new Error("Agent reports are seeded only through Core");
  }
  async assessAutomationCheck(): Promise<never> {
    throw new Error("Automation assessment seeding requires Core");
  }
  async recordSourceProblem(): Promise<never> {
    throw new Error("Source problems are seeded through Core");
  }
  async createWorkChat(): Promise<never> {
    throw new Error("Work chats are seeded only through Core");
  }
  async pauseWork(): Promise<never> {
    throw new Error("Work holds are seeded only through Core");
  }
  async recordPageWorkspace(): Promise<never> {
    throw new Error("Page Workspaces are seeded only through Core");
  }
  async readActivity() {
    return (
      await this.#invoke("inbox:activity", { scope: { kind: "all" }, filter: "all", first: 100 })
    ).rows;
  }
  async handBackChatMessage(): Promise<never> {
    throw new Error("Handback seeding requires Core");
  }
  async answerInboxQuestion(): Promise<never> {
    throw new Error("Not supported");
  }

  async settleRoutingSuggestion(): Promise<never> {
    throw new Error("Routing suggestions are seeded only through Core");
  }
  async groupFollowUps(): Promise<never> {
    throw new Error("Follow-up batches require Core scenario seeding");
  }
  async sendFollowUp(): Promise<never> {
    throw new Error("Agent follow-ups are seeded only through Core");
  }
  async settleTurnAdvice(): Promise<never> {
    throw new Error("Turn advice requires Core scenario seeding");
  }

  async setInboxRoutingConsent(): Promise<never> {
    throw new Error("Member consent scenarios must seed through Core");
  }

  async confirmInboxRequestByNodex(): Promise<never> {
    throw new Error("Nodex confirmation is seeded only through Core");
  }

  async prepareInboxSuggestions(): Promise<void> {
    throw new Error("Automatic Inbox advice is prepared only through Core");
  }

  async dispatchInboxEntries(input: ScenarioInboxDispatchSeed): Promise<void> {
    const window = await this.readInbox(input.scope ?? LIBRARY_INBOX);
    const basis = input.pageIds.map((id) => {
      const item = window.items.find((item) => item.pageId === id);
      if (!item) throw new Error("Scenario message is missing from its Inbox");
      return item.basis;
    });
    const prepared = await this.#invoke("inbox:prepare-confirmation", {
      kind: "direct",
      basis,
      storeEpoch: window.storeEpoch,
      pageIds: input.pageIds,
      action: input.action,
    });
    if (prepared.kind !== "direct") throw new Error("Expected a direct Inbox decision");
    requireSuccess(
      await this.#invoke("inbox:dispatch", {
        storeEpoch: prepared.storeEpoch,
        operationId: prepared.operationId,
        proposalId: prepared.proposalId,
        sessionId: prepared.sessionId,
        pageIds: prepared.pageIds,
        basis: prepared.basis,
        action: prepared.action,
        executionSelection: prepared.executionSelection,
      }),
      "Dispatch Inbox messages",
    );
  }

  async keepInboxEntries(pageIds: readonly string[]): Promise<void> {
    requireSuccess(await this.#invoke("inbox:keep", { pageIds }), "Keep Inbox messages");
  }

  async setInboxSnooze(pageIds: readonly string[], until: string): Promise<void> {
    requireSuccess(
      await this.#invoke("inbox:snooze", { pageIds, until }),
      "Set Inbox messages aside",
    );
  }

  async recordInboxSuggestionFailure(): Promise<void> {
    throw new Error("Inbox suggestion failures are seeded only through Core");
  }

  async completeInboxDispatch(): Promise<void> {
    throw new Error("Inbox delivery is seeded only through Core");
  }

  async createAutomation(): Promise<never> {
    throw new Error("Automations are seeded only through Core");
  }

  async recordAutomationHistory(): Promise<never> {
    throw new Error("Automation history is seeded only through Core");
  }

  async failAutomationOccurrence(): Promise<never> {
    throw new Error("Automation failures are seeded only through Core");
  }

  async readAutomationHistory(automationId: string) {
    const items = [];
    let cursor: string | null = null;
    do {
      const page: AutomationHistoryResponse = await this.#invoke("automations:history", {
        automationId,
        limit: 100,
        cursor,
      });
      items.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor);
    return items;
  }

  async readAutomationAttention() {
    return (await this.#invoke("automations:attention")).items;
  }

  async holdAutomationNow(): Promise<never> {
    throw new Error("Scheduled firings are seeded only through Core");
  }

  async failAutomationRunNow(): Promise<void> {
    throw new Error("Scheduled failures are seeded only through Core");
  }

  async skipAutomationDecision(): Promise<void> {
    throw new Error("Scheduled firings are seeded only through Core");
  }

  async readAutomations() {
    return (await this.#invoke("automations:list")).items;
  }

  async readInboxNotesPage(scope: InboxScope) {
    return (await this.#invoke("inbox:summary", { scope })).notesPageId;
  }

  async readInbox(
    scope: InboxScope = LIBRARY_INBOX,
    filter: "inbox" | "snoozed" = "inbox",
  ): Promise<InboxWindow> {
    return await this.#invoke("inbox:window", { scope, filter, first: 200 });
  }

  async readHandledMessages(scope: InboxScope = LIBRARY_INBOX) {
    return handledMessagesOf(
      (await this.#invoke("inbox:activity", { scope, filter: "messages", first: 100 })).rows,
    );
  }

  async createRelatedChat(input: ScenarioRelatedChatSeed): Promise<ScenarioRelatedChatSeedResult> {
    const session = unwrapCoreResult(
      await this.#invoke("project-sessions:create", {
        operationId: createBoundedOperationId("scenario.session.create"),
        payload: {
          sessionId: createUuidV7(),
          input: {
            projectId: input.projectId,
            noThreadFallbackTitle: input.noThreadFallbackTitle,
            initialPageIds: [],
          },
        },
      }),
      "Session creation",
    );
    for (const pageId of input.relatedPageIds) {
      await this.#invoke(input.handOff ? "page-chats:hand-off" : "page-chats:link", session.id, {
        pageId,
      });
    }
    if (input.pinned) {
      unwrapCoreResult(
        await this.#invoke("project-sessions:set-pinned", {
          operationId: createBoundedOperationId("scenario.session.pin"),
          payload: { sessionId: session.id, pinned: true },
        }),
        "Pin Session",
      );
    }
    if (!input.thread) return { sessionId: session.id, threadId: null };
    const observedAt = Date.now();
    await this.#invoke("project-session-threads:attach", {
      sessionId: session.id,
      projectId: input.projectId,
      threadId: input.thread.threadId,
      threadSource: "user",
      threadName: input.thread.threadName,
      threadPreview: input.thread.threadPreview,
      backendBinding: { driver: "codex", instanceId: "codex" },
      statusType: input.thread.statusType,
      statusActiveFlags: [...input.thread.statusActiveFlags],
      createdAt: observedAt,
      updatedAt: observedAt,
      recencyAt: observedAt,
    });
    if (input.thread.unread) {
      const accepted = await this.#invoke(
        "codex:conversation-unread:set",
        input.thread.threadId,
        true,
      );
      if (!accepted) {
        throw new Error(
          "Current Codex identity could not persist the scenario Thread unread state",
        );
      }
    }
    return { sessionId: session.id, threadId: input.thread.threadId };
  }

  async readSession(sessionId: string) {
    return await this.#invoke("project-sessions:get", sessionId);
  }

  async setSessionSnooze(sessionId: string, snoozedUntil: string | null): Promise<void> {
    unwrapCoreResult(
      await this.#invoke("project-sessions:set-snooze", {
        operationId: createBoundedOperationId("scenario.session.snooze"),
        payload: { sessionId, snoozedUntil },
      }),
      "Session snooze",
    );
  }

  async setSessionUnread(sessionId: string, unread: boolean): Promise<void> {
    unwrapCoreResult(
      await this.#invoke("project-sessions:mark-unread", {
        operationId: createBoundedOperationId("scenario.session.mark-unread"),
        payload: { sessionId, unread },
      }),
      "Session unread state",
    );
  }

  async readPageChatActivity(pageIds: readonly string[]): Promise<PageChatActivitySummaryResult> {
    return await this.#invoke("page-chats:activity-summaries", {
      pageIds: [...pageIds],
    });
  }

  async readPageChats(pageId: string): Promise<PageChatWindow> {
    return await this.#invoke("page-chats:list", {
      pageId,
      includeArchived: false,
      first: 50,
    });
  }

  async createSidebarSection(input: SidebarSectionCreateInput) {
    return unwrapCoreResult(
      await this.#invoke("sidebar-sections:create", {
        operationId: createBoundedOperationId("scenario.sidebar-section.create"),
        payload: { sectionId: createUuidV7(), input },
      }),
      "Sidebar Section creation",
    );
  }

  async createSessionInSidebarSection(input: SidebarSectionSessionCreateInput) {
    return unwrapCoreResult(
      await this.#invoke("sidebar-sections:sessions:create", {
        operationId: createBoundedOperationId("scenario.sidebar-section.create-session"),
        payload: { sessionId: createUuidV7(), input },
      }),
      "Sidebar Section Session creation",
    );
  }

  async moveSidebarSectionItem(input: SidebarSectionMoveItemInput): Promise<void> {
    unwrapCoreResult(
      await this.#invoke("sidebar-sections:item:move", {
        operationId: createBoundedOperationId("scenario.sidebar-section.move-item"),
        payload: input,
      }),
      "Sidebar Section item move",
    );
  }

  async listSidebarSections() {
    const result = await this.#invoke("sidebar-sections:list", { first: 200 });
    return result.items;
  }

  async listSidebarSectionItems(sectionId: string) {
    return await this.#invoke("sidebar-sections:items:list", sectionId, { first: 200 });
  }
}
