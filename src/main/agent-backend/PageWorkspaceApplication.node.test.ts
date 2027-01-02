import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, writeFile, rm, realpath, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { HostInvocation } from "../../host/HostInvocation";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { acquireAgentRuntimeProcess } from "../platform/node/AgentRuntimeProcess";
import { expect, vi, test } from "vite-plus/test";
import { it } from "@effect/vitest";
import type { components } from "@nodex/core-protocol";
import type { AgentRuntimeLaunch } from "../../shared/agent-runtime-api";
import { readActionableErrorMessage } from "../actionable-error-message";
import { CoreModules } from "../core-runtime/CoreModules";
import { CodexGitProbe, make as makeGitProbe } from "../codex-application/CodexGitProbe";
import { ExecutionHostRuntime } from "../codex-application/ExecutionHostRuntime";
import { ManagedWorktreeRuntime } from "../codex-application/ManagedWorktreeRuntime";
import { createManagedWorktree, removeManagedWorktree } from "../codex/git-worktree-service";
import { NativeSessionWorkspace } from "./NativeSessionWorkspace";
import { make, pageWorkspaceBranch, canonicalRepositoryUrl } from "./PageWorkspaceApplication";
import type { AgentRuntimeApplicationConnection } from "../agent-runtime/AgentRuntimeApplication";
import { agentRuntimeSourceLaunch } from "../platform/node/agent-runtime-source.test-support";
const forge = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("../github-pr-service", () => ({ readGhPrStatus: forge.read }));
const exec = promisify(execFile);
const launch: AgentRuntimeLaunch = {
  launchId: "launch",
  acceptedAt: 1,
  projectId: "project",
  sessionId: "one",
  title: "Task",
  modelSelection: { instanceId: "codex", model: "test" },
  interactionMode: "default",
  workPage: { pageId: "page" },
  message: { messageId: "message", text: "Work" },
};

async function fixture(gitRepository = true, symlinkedRoot = false) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "nodex-page-workspace-")));
  const repository = join(home, "repo");
  await mkdir(repository);
  const managedRoot = join(home, "trees");
  if (symlinkedRoot) {
    const target = join(home, "trees-target");
    await mkdir(target);
    await symlink(target, managedRoot, process.platform === "win32" ? "junction" : "dir");
  }
  const writeGit = (args: string[]) => exec("git", args, { cwd: repository });
  if (gitRepository) {
    await writeGit(["init", "-b", "main"]);
    await writeGit(["config", "user.name", "Test"]);
    await writeGit(["config", "user.email", "test@example.test"]);
    await writeFile(join(repository, "readme"), "base");
    await writeGit(["add", "."]);
    await writeGit(["commit", "-m", "base"]);
    await writeGit(["remote", "add", "origin", "https://github.com/acme/repo.git"]);
    await writeGit(["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
    await writeGit(["update-ref", "refs/remotes/origin/main", "HEAD"]);
  }
  let workspace: components["schemas"]["PageWorkspace"] | null = null;
  let pullRequest: unknown = null;
  const consumers = new Set<string>();
  const events: string[] = [];
  const pageReaders: (string | null)[] = [];
  const busy = new Set<string>();
  const held = new Set<string>();
  let afterHold = false;
  let creations = 0;
  let loseReady = false;
  let failCreation = false;
  let failRemoval = false;
  let holdRequests = 0;
  let hasAgentAssignee = true;
  let pagePaused = false;
  const core = {
    workspace: {
      read: (input: { kind: string; page_id?: string; session_id?: string }) =>
        Effect.gen(function* () {
          if (input.kind === "page_workspace") pageReaders.push(yield* HostInvocation);
          if (input.kind === "effective_execution_hold") {
            return {
              value: {
                kind: input.kind,
                holds: pagePaused
                  ? [{ scope: { kind: "page", page_id: "page" }, actor: "member", revision: 1 }]
                  : [],
              },
            };
          }
          return {
            value:
              input.kind === "page_workspace_window"
                ? { kind: input.kind, workspaces: workspace ? [workspace] : [] }
                : input.kind === "page_workspace_consumers"
                  ? { kind: input.kind, session_ids: [...consumers] }
                  : input.kind === "agent_runtime_session_binding"
                    ? {
                        kind: input.kind,
                        binding: { runtime_id: "runtime", runtime_thread_id: input.session_id },
                      }
                    : input.kind === "session_workspace"
                      ? {
                          kind: input.kind,
                          workspace: consumers.has(input.session_id!) ? workspace : null,
                        }
                      : {
                          kind: "page_workspace",
                          workspace,
                          pull_request: pullRequest,
                          page: {
                            page_id: "page",
                            page_key: "NODEX-12",
                            title: "Fix login",
                            status: "doing",
                          },
                          has_agent_work: hasAgentAssignee,
                        },
          };
        }),
      apply: (input: { operationId: string; intent: Record<string, unknown> }) =>
        Effect.gen(function* () {
          const intent = input.intent;
          events.push(String(intent.kind));
          if (intent.kind === "claim_page_workspace") {
            // Core keeps a Workspace's first allocation identity when its checkout is claimed again.
            workspace = {
              ...intent,
              allocation_operation_id: workspace?.allocation_operation_id ?? input.operationId,
              lifecycle: "preparing",
              revision: (workspace?.revision ?? 0) + 1,
              failure: null,
            } as unknown as components["schemas"]["PageWorkspace"];
            consumers.add(String(intent.session_id));
          }
          if (intent.kind === "record_page_workspace_failed" && workspace)
            workspace = {
              ...workspace,
              lifecycle: "failed",
              failure: String(intent.failure),
              revision: workspace.revision + 1,
            };
          if (intent.kind === "bind_page_workspace") consumers.add(String(intent.session_id));
          if (intent.kind === "record_page_workspace_ready" && loseReady) {
            loseReady = false;
            throw new Error("Main ended before ready committed");
          }
          if (intent.kind === "record_page_workspace_ready" && workspace)
            workspace = {
              ...workspace,
              lifecycle: "ready",
              branch_name: String(intent.branch_name),
              worktree_path: String(intent.worktree_path),
              revision: workspace.revision + 1,
            };
          if (intent.kind === "mark_page_workspace_removed" && workspace)
            workspace = {
              ...workspace,
              lifecycle: "removed",
              worktree_path: null,
              revision: workspace.revision + 1,
            };
          if (intent.kind === "upsert_page_pull_request") {
            expect(yield* HostInvocation).toBeNull();
            pullRequest = intent;
          }
          return {};
        }),
    },
  };
  const git = makeGitProbe({ environment: process.env });
  const owner = make.pipe(
    Effect.provideService(CoreModules, core as never),
    Effect.provideService(CodexGitProbe, git),
    Effect.provideService(ExecutionHostRuntime, {
      resolve: () => Effect.succeed({ descriptor: { managedRoot } }),
    } as never),
    Effect.provideService(NativeSessionWorkspace, {
      prepare: (input) =>
        Effect.tryPromise(async () => {
          if (input.reusePageWorkspace)
            return {
              branchName: input.reusePageWorkspace.branchName,
              location: {
                cwd: input.reusePageWorkspace.worktreeGitRoot,
                workspaceRoots: [input.reusePageWorkspace.worktreeGitRoot],
                managedWorktreePath: input.reusePageWorkspace.worktreeGitRoot,
                projectlessOutputDirectory: null,
                projectlessWorkspaceBrowserRoot: null,
              },
              retain: Effect.void,
              attach: () => Effect.void,
            };
          expect(workspace?.lifecycle).toBe("preparing");
          expect(input.pageWorkspace?.worktreePath).toBe(workspace?.worktree_path);
          if (failCreation) {
            failCreation = false;
            throw new Error("Branch is checked out elsewhere");
          }
          creations++;
          const result = await createManagedWorktree({
            repositoryPath: repository,
            nodexHome: home,
            managedRoot,
            projectId: "project",
            targetId: input.targetId,
            threadTitle: input.title,
            mode: "detachedHead",
            pageWorkspace: input.pageWorkspace,
          });
          return {
            branchName: result.branchName,
            location: {
              cwd: result.worktreeGitRoot,
              workspaceRoots: [result.worktreeGitRoot],
              managedWorktreePath: result.worktreeGitRoot,
              projectlessOutputDirectory: null,
              projectlessWorkspaceBrowserRoot: null,
            },
            retain: Effect.void,
            attach: () => Effect.void,
          };
        }) as never,
      reconcile: () => Effect.void,
      environment: () => Effect.succeed(null),
    }),
    Effect.provideService(ManagedWorktreeRuntime, {
      releaseNewborn: () => Effect.void,
      remove: (
        input: import("../codex-application/ManagedWorktreeRuntime").ManagedWorktreeRemoveInput,
      ) =>
        Effect.tryPromise(async () => {
          expect([...consumers].every((id) => held.has(id))).toBe(true);
          expect(input.reason).toBe("page-completed");
          if (failRemoval) throw new Error("Worktree has too many untracked files");
          events.push("remove");
          await removeManagedWorktree(input.worktreeGitRoot);
          return {};
        }),
    } as never),
  );
  const connection = {
    identity: { runtimeId: "runtime" },
    request: (
      method: string,
      input: { threadId?: string; action?: string; rootThreadIds?: string[] },
    ) =>
      Effect.sync(() => {
        if (method === "execution.activity")
          return {
            items: (input.rootThreadIds ?? [])
              .filter((id) => busy.has(id))
              .map((rootThreadId) => ({ rootThreadId })),
            nextCursor: null,
          };
        if (method === "thread.read")
          return {
            id: input.threadId,
            worktreePath: workspace?.worktree_path ?? repository,
            latestRunId: `run:${input.threadId}`,
            activeRunId: busy.has(input.threadId!) ? "run" : null,
            pendingBackgroundTasks: [],
          };
        if (method === "execution.handoff.hold") {
          holdRequests++;
          if (input.action === "acquire") {
            held.add(input.threadId!);
            if (afterHold) busy.add("two");
          } else held.delete(input.threadId!);
        }
        return null;
      }),
  } as unknown as AgentRuntimeApplicationConnection;
  forge.read.mockResolvedValue({ status: "disabled" });
  return {
    home,
    repository,
    owner,
    events,
    pageReaders,
    busy,
    connection,
    pausePage: (paused: boolean) => {
      pagePaused = paused;
    },
    get workspace() {
      return workspace;
    },
    get pr() {
      return pullRequest;
    },
    get creations() {
      return creations;
    },
    get holdRequests() {
      return holdRequests;
    },
    failRemoval: (failing: boolean) => {
      failRemoval = failing;
    },
    consumer: (sessionId = "one") => ({
      sessionId,
      projectId: "project",
      sourceCwd: repository,
      sourceRoots: [repository],
    }),
    claim: (application: Effect.Success<typeof make>, sessionId = "one", onlyIfAgentWork = false) =>
      application.claim({
        sessionId,
        projectId: "project",
        sourceCwd: repository,
        sourceRoots: [repository],
        workPage: { pageId: "page", onlyIfAgentWork },
        launch,
      }),
    /** What a launch does end to end: join the Workspace, then lease or create its checkout. */
    ensure: (
      application: Effect.Success<typeof make>,
      sessionId = "one",
      onlyIfAgentWork = false,
    ) =>
      application
        .claim({
          sessionId,
          projectId: "project",
          sourceCwd: repository,
          sourceRoots: [repository],
          workPage: { pageId: "page", onlyIfAgentWork },
          launch,
        })
        .pipe(
          Effect.flatMap((claimed) =>
            claimed === null
              ? Effect.succeed(null)
              : claimed.lease
                ? Effect.succeed(claimed.lease)
                : application.prepare({
                    sessionId,
                    projectId: "project",
                    sourceCwd: repository,
                    sourceRoots: [repository],
                  }),
          ),
        ),
    failCreation: () => {
      failCreation = true;
    },
    assignAgent: (assigned: boolean) => {
      hasAgentAssignee = assigned;
    },
    loseReady: () => {
      loseReady = true;
    },
    cleanup: () => {
      workspace = {
        ...workspace!,
        lifecycle: "cleanup_requested",
        revision: workspace!.revision + 1,
      };
    },
    race: () => {
      afterHold = true;
    },
    dispose: () => rm(home, { recursive: true, force: true }),
  };
}

const acquireFixture = (gitRepository = true, symlinkedRoot = false) =>
  Effect.acquireRelease(
    Effect.tryPromise(() => fixture(gitRepository, symlinkedRoot)),
    (f) => Effect.promise(f.dispose),
  );

// Include the Runtime's 45s startup bound as well as real Git setup and cleanup.
it.live.each(["checkout", "nested", "base"] as const)(
  "removes a Done checkout once with its idle Runtime consumer at %s",
  (location) =>
    Effect.scoped(
      Effect.gen(function* () {
        const f = yield* acquireFixture();
        const owner = yield* f.owner;
        const lease = yield* f.ensure(owner);
        const cwd = lease!.location.cwd;
        const executionCwd =
          location === "base" ? f.repository : location === "nested" ? join(cwd, "packages") : cwd;
        if (location === "nested") yield* Effect.promise(() => mkdir(executionCwd));
        const runtime = yield* acquireAgentRuntimeProcess({
          ...agentRuntimeSourceLaunch,
          environment: process.env,
          configuration: { home: f.home, cwd: f.repository, providers: {} },
          host: () => Effect.die("Cleanup must not start native work"),
        });
        yield* runtime.request("command.dispatch", {
          command: {
            type: "thread.create",
            commandId: "create:cleanup",
            threadId: "one",
            projectId: "project",
            title: "Finished Page",
            modelSelection: { instanceId: "codex", model: "test" },
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: f.workspace!.branch_name,
            worktreePath: executionCwd,
            createdBy: "user",
            creationSource: "web",
          },
        });
        const connection = {
          ...f.connection,
          request: (...args: Parameters<typeof runtime.request>) =>
            runtime
              .request(...args)
              .pipe(
                Effect.tap(() =>
                  args[0] === "execution.handoff.hold"
                    ? f.connection.request("execution.handoff.hold", args[1] as never)
                    : Effect.void,
                ),
              ),
        } as AgentRuntimeApplicationConnection;
        f.cleanup();
        yield* owner.reconcile(connection);
        yield* owner.reconcile(connection);
        expect(f.workspace?.lifecycle).toBe("removed");
        expect(f.events.filter((event) => event === "remove")).toHaveLength(1);
        expect(
          (yield* runtime.request("thread.read", { threadId: "one" }))?.executionHandoff,
        ).toBeNull();
        const trees = yield* Effect.promise(() =>
          exec("git", ["worktree", "list", "--porcelain"], { cwd: f.repository }),
        );
        expect(trees.stdout).not.toContain(cwd);
        yield* Effect.promise(() =>
          exec("git", ["show-ref", "--verify", `refs/heads/${f.workspace!.branch_name}`], {
            cwd: f.repository,
          }),
        );
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);
it.effect(
  "allocates once for a Page, binds a second chat, and protects every active consumer",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const f = yield* acquireFixture();
        const owner = yield* f.owner;
        const first = yield* f.ensure(owner);
        const second = yield* f.ensure(owner, "two");
        expect(second?.location.cwd).toBe(first?.location.cwd);
        expect(f.creations).toBe(1);
        f.cleanup();
        f.busy.add("two");
        yield* owner.reconcile(f.connection);
        expect(f.events).not.toContain("remove");
        // Waiting for a busy chat seals nothing.
        expect(f.holdRequests).toBe(0);
        f.busy.clear();
        yield* owner.reconcile(f.connection);
        expect(f.events).toContain("remove");
        expect(f.workspace?.lifecycle).toBe("removed");
      }),
    ),
);
it.effect("joins chats at launch without creating anything, then prepares one checkout", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const f = yield* acquireFixture();
      const owner = yield* f.owner;
      // Admission records the intended checkout and returns: nothing waits on Git.
      const claimed = yield* f.claim(owner);
      expect(claimed?.lease).toBeNull();
      const { workspace_id, worktree_path } = claimed!.workspace!;
      const id = createHash("sha256").update(workspace_id).digest("hex").slice(0, 12);
      expect(worktree_path).toBe(join(dirname(f.repository), "trees", id, basename(f.repository)));
      const joined = yield* f.claim(owner, "two");
      expect(joined?.lease).toBeNull();
      expect(joined?.workspace?.worktree_path).toBe(worktree_path);
      expect(f.workspace?.lifecycle).toBe("preparing");
      expect(f.creations).toBe(0);
      const first = yield* owner.prepare(f.consumer());
      const second = yield* owner.prepare(f.consumer("two"));
      expect(f.workspace?.lifecycle).toBe("ready");
      expect(first?.location.cwd).toBe(worktree_path);
      expect(second?.location.cwd).toBe(worktree_path);
      expect(f.creations).toBe(1);
      // A later chat finds the checkout at admission.
      expect((yield* f.claim(owner, "three"))?.lease?.location.cwd).toBe(first?.location.cwd);
      expect(yield* owner.prepare(f.consumer("stranger"))).toBeNull();
    }),
  ),
);
it.effect("a chat whose Page cannot have a checkout yet learns why, then joins once it can", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const f = yield* acquireFixture();
      const owner = yield* f.owner;
      const moved = { ...f.consumer(), sourceCwd: join(f.home, "moved-away") };
      const workPage = { pageId: "page" };
      // The launch is admitted, so the chat keeps its prompt while its folder is missing.
      expect(yield* owner.claim({ ...moved, workPage, launch })).toEqual({
        workspace: null,
        lease: null,
      });
      const refusal = yield* Effect.flip(owner.prepare({ ...moved, workPage }));
      expect(readActionableErrorMessage(refusal, { fallback: "" })).toBe(
        `Folder not found: ${moved.sourceCwd}`,
      );
      expect(f.workspace).toBeNull();
      const lease = yield* owner.prepare({ ...f.consumer(), workPage });
      expect(f.workspace?.lifecycle).toBe("ready");
      expect(lease?.location.cwd).toBe(f.workspace?.worktree_path);
    }),
  ),
);
it.effect("a failed checkout is claimed and created again by the next preparation", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const f = yield* acquireFixture();
      const owner = yield* f.owner;
      yield* f.claim(owner);
      const allocation = f.workspace!.allocation_operation_id;
      f.failCreation();
      expect((yield* Effect.exit(owner.prepare(f.consumer())))._tag).toBe("Failure");
      expect(f.workspace?.lifecycle).toBe("failed");
      expect(f.workspace?.failure).toContain("checked out elsewhere");
      const retried = yield* owner.prepare(f.consumer());
      expect(f.workspace?.lifecycle).toBe("ready");
      expect(f.workspace?.allocation_operation_id).toBe(allocation);
      expect(retried?.location.cwd).toBe(f.workspace?.worktree_path);
      expect(f.creations).toBe(1);
    }),
  ),
);
it.effect("creates the checkout under a managed root configured through a symlink", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const f = yield* acquireFixture(true, true);
      const owner = yield* f.owner;
      const lease = yield* f.ensure(owner);
      expect(f.workspace?.lifecycle).toBe("ready");
      expect(lease?.location.cwd).toBe(f.workspace?.worktree_path);
      const branch = yield* Effect.promise(() =>
        exec("git", ["branch", "--show-current"], { cwd: lease!.location.cwd }),
      );
      expect(branch.stdout.trim()).toBe(f.workspace?.branch_name);
    }),
  ),
);
it.effect("rechecks all consumers after sealing execution", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const f = yield* acquireFixture();
      const owner = yield* f.owner;
      yield* f.ensure(owner);
      yield* f.ensure(owner, "two");
      f.cleanup();
      f.race();
      yield* owner.reconcile(f.connection);
      expect(f.events).not.toContain("remove");
    }),
  ),
);
it.effect("backs off a cleanup that keeps failing instead of sealing its chats every pass", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const f = yield* acquireFixture();
      const owner = yield* f.owner;
      yield* f.ensure(owner);
      f.cleanup();
      f.failRemoval(true);
      yield* owner.reconcile(f.connection);
      // One attempt sealed the chat and released it again.
      expect(f.holdRequests).toBe(2);
      for (let pass = 0; pass < 3; pass++) yield* owner.reconcile(f.connection);
      yield* TestClock.adjust("59 seconds");
      yield* owner.reconcile(f.connection);
      expect(f.holdRequests).toBe(2);
      yield* TestClock.adjust("1 second");
      yield* owner.reconcile(f.connection);
      yield* owner.reconcile(f.connection);
      expect(f.holdRequests).toBe(4);
      // The next wait doubles.
      yield* TestClock.adjust("1 minute");
      yield* owner.reconcile(f.connection);
      expect(f.holdRequests).toBe(4);
      f.failRemoval(false);
      yield* TestClock.adjust("1 minute");
      yield* owner.reconcile(f.connection);
      expect(f.workspace?.lifecycle).toBe("removed");
      expect(f.events.filter((event) => event === "remove")).toHaveLength(1);
    }),
  ),
);
it.effect("keeps non-git Projects local", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const f = yield* acquireFixture(false);
      const owner = yield* f.owner;
      expect(yield* f.ensure(owner)).toBeNull();
      expect(f.creations).toBe(0);
      expect(f.workspace).toBeNull();
    }),
  ),
);
it.effect(
  "links only a PR from the Workspace head repository and branch, retaining it through failures",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const f = yield* acquireFixture();
        const owner = yield* f.owner;
        yield* f.ensure(owner);
        const pr = {
          status: "ready",
          prNumber: 42,
          url: "https://github.com/acme/repo/pull/42",
          state: "OPEN",
          headBranch: f.workspace!.branch_name,
          headRepositoryUrl: "https://github.com/acme/repo",
        };
        forge.read.mockResolvedValue({ ...pr, headBranch: "another" });
        yield* owner.refresh("page");
        expect(f.pr).toBeNull();
        forge.read.mockResolvedValue({ ...pr, headRepositoryUrl: "https://github.com/other/repo" });
        yield* owner.refresh("page");
        expect(f.pr).toBeNull();
        forge.read.mockResolvedValue(pr);
        yield* owner.refresh("page").pipe(Effect.provideService(HostInvocation, "member-proof"));
        expect(f.pageReaders.at(-1)).toBe("member-proof");
        expect(f.pr).toMatchObject({ number: 42 });
        forge.read.mockResolvedValue({ status: "error" });
        yield* owner.refresh("page");
        expect(f.pr).toMatchObject({ number: 42 });
      }),
    ),
);
test("uses a bounded readable branch stem and canonical forge identity", () => {
  expect(canonicalRepositoryUrl("file:///repositories/repo.git")).toBe(
    "file:///repositories/repo.git",
  );
  expect(canonicalRepositoryUrl("git://github.com/acme/repo.git")).toBe(
    "https://github.com/acme/repo",
  );
  expect(pageWorkspaceBranch({ pageId: "page", pageKey: "NODEX-12", title: "Fix Login!" })).toBe(
    "nodex-12-fix-login",
  );
  expect(pageWorkspaceBranch({ pageId: "019d0000-abcd", pageKey: null, title: "" })).toMatch(
    /^[a-z0-9]{8}$/,
  );
  expect(canonicalRepositoryUrl("git@github.com:acme/repo.git")).toBe(
    "https://github.com/acme/repo",
  );
});

it.effect("reconciles interrupted preparation with the retained allocation after restart", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const f = yield* acquireFixture();
      const owner = yield* f.owner;
      f.loseReady();
      const interrupted = yield* Effect.exit(f.ensure(owner));
      expect(interrupted._tag).toBe("Failure");
      const retained = f.workspace!;
      expect(retained.lifecycle).toBe("preparing");
      const restarted = yield* f.owner;
      yield* restarted.reconcile(null);
      expect(f.workspace?.lifecycle).toBe("ready");
      expect(f.workspace?.allocation_operation_id).toBe(retained.allocation_operation_id);
      expect(f.workspace?.worktree_path).toBe(retained.worktree_path);
      const next = yield* f.ensure(restarted, "two");
      expect(next?.location.cwd).toBe(retained.worktree_path);
    }),
  ),
);

it.effect("records repository identity when the primary remote is not named origin", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const f = yield* acquireFixture();
      yield* Effect.tryPromise(() =>
        exec("git", ["remote", "rename", "origin", "upstream"], { cwd: f.repository }),
      );
      const owner = yield* f.owner;
      yield* f.ensure(owner);
      expect(f.workspace?.repository_url).toBe("https://github.com/acme/repo");
    }),
  ),
);

it.effect("observes a completed Run's PR once its Page resumes, even with a busy consumer", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const f = yield* acquireFixture();
      const owner = yield* f.owner;
      yield* f.ensure(owner);
      yield* f.ensure(owner, "two");
      f.busy.add("two");
      forge.read.mockClear();
      forge.read.mockResolvedValue({
        status: "ready",
        prNumber: 42,
        url: "https://github.com/acme/repo/pull/42",
        state: "OPEN",
        headBranch: f.workspace!.branch_name,
        headRepositoryUrl: "https://github.com/acme/repo",
      });
      f.pausePage(true);
      yield* owner.reconcile(f.connection);
      expect(forge.read).not.toHaveBeenCalled();

      f.pausePage(false);
      yield* owner.reconcile(f.connection);
      expect(f.pr).toMatchObject({ number: 42 });
    }),
  ),
);

it.effect("opens Pages in a chat Workspace only while they have an Agent Assignee", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const f = yield* acquireFixture();
      const owner = yield* f.owner;
      f.assignAgent(false);
      expect(yield* f.ensure(owner, "one", true)).toBeNull();
      expect(f.creations).toBe(0);
      expect(f.workspace).toBeNull();
      f.assignAgent(true);
      expect(yield* f.ensure(owner, "one", true)).not.toBeNull();
      expect(f.creations).toBe(1);
    }),
  ),
);
