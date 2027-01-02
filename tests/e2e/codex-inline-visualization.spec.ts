import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  ElectronScenarioHarness,
  readBoundedElectronRuntimeLogs,
  openNodexWindow,
} from "../../scripts/scenarios/harness/electron-e2e-harness";
import { prepareScenarioCodexAppServerRuntimeSync } from "../../scripts/scenarios/runtime/agent-runtime-fixture";
import { resolveCodexThreadVisualizationDirectory } from "../../src/main/codex/codex-dynamic-first-turn-context";
import { createUuidV7 } from "../../src/shared/uuid-v7";
import {
  parseMcpAppSandboxPartition,
  parseMcpAppSandboxSourceUrl,
} from "../../src/shared/mcp-app/mcp-app-sandbox-contract";
import {
  createAgentSmokeDraft,
  invokeIpc,
  sendAgentFollowUp,
  sendAgentPrompt,
} from "./support/agent-smoke-harness";
import { selectNativeContextMenuItem } from "./support/native-context-menu";

/** What an Agent writes to draw: content only, with the view's own styles and controls around it. */
const widgetFragment = (id: string) =>
  `<style>*{box-sizing:border-box}body{margin:0;font:16px sans-serif;background:white;color:#222}.content{padding:20px;min-height:140px}button{font:inherit}section{height:540px;background:#eef2f6;margin-top:16px}</style><main class="content" id="fixture-${id}"><button id="toggle-${id}">Show details</button><button id="increment-${id}">Increment</button><button id="tool-${id}">Try tool</button><output id="counter-${id}" aria-label="Interaction count">0</output><div role="status" id="tool-result-${id}" aria-label="Tool result">Pending</div><section id="details-${id}" hidden>Expanded content</section></main><script>let count=0;document.getElementById('increment-${id}').addEventListener('click',()=>{document.getElementById('counter-${id}').textContent=String(++count)});document.getElementById('toggle-${id}').addEventListener('click',()=>{const detail=document.getElementById('details-${id}');detail.hidden=!detail.hidden});document.getElementById('tool-${id}').addEventListener('click',async()=>{const result=document.getElementById('tool-result-${id}');if(typeof window.openai?.callTool!=='function'){result.textContent='API unavailable';return}try{await window.openai.callTool('ungranted_tool',{});result.textContent='Tool accepted'}catch(error){result.textContent=String(error?.message??error)}});</script>`;
/** A page an Agent was asked to preview, which keeps its own look. */
const widgetDocument = (id: string) =>
  `<!doctype html><html><head><meta charset="utf-8"></head><body>${widgetFragment(id)}</body></html>`;

function interactiveWidgetFragment(id: string): string {
  return widgetFragment(id)
    .replace(
      "</main>",
      `
    <button id="helpers-${id}">Show interactive content</button>
    <button id="state-${id}">Save selection</button><output id="state-result-${id}"></output>
    <a id="download-${id}" href="data:text/plain,widget%20download%20bytes" download="widget-data.txt">Download</a>
    <div id="helpers-content-${id}" hidden>
      <div class="nav" role="tablist"><button role="tab" id="tab-first-${id}" aria-controls="panel-first-${id}">First</button><button role="tab" disabled>Disabled</button><button role="tab" id="tab-second-${id}" aria-controls="panel-second-${id}">Second</button></div>
      <div id="panel-first-${id}" role="tabpanel">First panel</div><div id="panel-second-${id}" role="tabpanel">Second panel</div>
      <div class="viz-carousel" id="carousel-${id}"><div data-variant="One">First variant</div><div data-variant="Two">Second variant</div></div>
      <button id="tooltip-${id}" data-tooltip="Helpful detail">Tooltip</button><i data-lucide="circle-check" id="icon-${id}"></i>
      <viz-calendar id="calendar-${id}" interactive date="2026-10-12" start="09:00" end="11:00" events='[{"title":"First event","start":"09:00","end":"10:00"},{"title":"Overlap event","start":"09:30","end":"10:30"}]'></viz-calendar><output id="calendar-result-${id}"></output>
    </div></main>`,
    )
    .replace(
      "</script>",
      `
      document.getElementById('state-result-${id}').textContent=JSON.stringify(window.openai.widgetState);
      document.getElementById('state-${id}').addEventListener('click',async()=>{await window.openai.setWidgetState({selected:2,modelContent:{selected:2},privateContent:{privateSentinel:'excluded-from-model'}});document.getElementById('state-result-${id}').textContent=JSON.stringify(window.openai.widgetState)});
      document.getElementById('helpers-${id}').addEventListener('click',()=>{document.getElementById('helpers-content-${id}').hidden=false});
      document.getElementById('calendar-${id}').addEventListener('eventselect',event=>{document.getElementById('calendar-result-${id}').textContent=String(event.detail.index)});
    </script>`,
    );
}

const guestIds = async (page: Page): Promise<number[]> =>
  await page
    .locator('[data-inline-visualization="true"] webview[title="Interactive response"]')
    .evaluateAll((elements) =>
      elements.map((element) =>
        (element as unknown as { getWebContentsId(): number }).getWebContentsId(),
      ),
    );

/** Inspect only the owned native guest's actual document; no host RPC or renderer atom is synthesized. */
async function readGuest<T>(
  application: ElectronApplication,
  guestId: number,
  fixtureId: string,
  expression: string,
): Promise<T> {
  return (await application.evaluate(
    async ({ webContents }, input) => {
      const guest = webContents.fromId(input.guestId);
      if (!guest || guest.isDestroyed()) throw new Error("Interactive response guest was released");
      for (const frame of guest.mainFrame.framesInSubtree) {
        const belongs = await frame
          .executeJavaScript(
            `Boolean(document.getElementById(${JSON.stringify(`fixture-${input.fixtureId}`)}))`,
          )
          .catch(() => false);
        if (!belongs) continue;
        return await frame.executeJavaScript(input.expression);
      }
      throw new Error("Owned widget document is not ready");
    },
    { guestId, fixtureId, expression },
  )) as T;
}

async function findReadyGuest(
  application: ElectronApplication,
  page: Page,
  fixtureId: string,
): Promise<number> {
  let found: number | null = null;
  await expect
    .poll(
      async () => {
        const ids = await page
          .locator('[data-visualization-status="ready"] webview[title="Interactive response"]')
          .evaluateAll((elements) =>
            elements.flatMap((element) => {
              // A crashed webview can detach before React commits its replacement.
              try {
                return [(element as unknown as { getWebContentsId(): number }).getWebContentsId()];
              } catch {
                return [];
              }
            }),
          );
        for (const id of ids) {
          const hasDocument = await readGuest<boolean>(
            application,
            id,
            fixtureId,
            "typeof window.openai?.callTool === 'function'",
          ).catch(() => false);
          if (!hasDocument) continue;
          found = id;
          return true;
        }
        return false;
      },
      { timeout: 60_000 },
    )
    .toBe(true);
  if (found === null) throw new Error("Interactive response has no owned guest");
  return found;
}

/** Native input reaches the owned guest document, including its normal user-gesture boundary. */
async function clickGuestButton(
  application: ElectronApplication,
  page: Page,
  guestId: number,
  fixtureId: string,
  button: string,
  options: { click?: boolean; selector?: string; shadowSelector?: string } = {},
) {
  const position = await application.evaluate(
    async ({ webContents }, input) => {
      const guest = webContents.fromId(input.guestId);
      if (!guest || guest.isDestroyed()) throw new Error("Interactive response guest was released");
      for (const frame of guest.mainFrame.framesInSubtree) {
        const point = (await frame
          .executeJavaScript(
            `(async () => { const marker = document.getElementById(${JSON.stringify(`fixture-${input.fixtureId}`)}); let button = ${input.options.selector ? `document.querySelector(${JSON.stringify(input.options.selector)})` : `document.getElementById(${JSON.stringify(`${input.button}-${input.fixtureId}`)})`}; ${input.options.shadowSelector ? `button = button?.shadowRoot?.querySelector(${JSON.stringify(input.options.shadowSelector)});` : ""} if (!marker || !button) return null; await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); const box = button.getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 }; })()`,
          )
          .catch(() => null)) as { x: number; y: number } | null;
        if (!point) continue;
        let current = frame;
        while (current.parent) {
          const parent = current.parent;
          const owners = (await parent.executeJavaScript(
            `Array.from(document.querySelectorAll('iframe,frame')).map(element => { const box = element.getBoundingClientRect(); return { src: element.src, name: element.name, x: box.left + element.clientLeft, y: box.top + element.clientTop }; })`,
          )) as Array<{ src: string; name: string; x: number; y: number }>;
          const owner =
            owners.find((candidate) => current.name && candidate.name === current.name) ??
            owners.find((candidate) => candidate.src === current.url) ??
            (owners.length === 1 && parent.frames.length === 1 ? owners[0] : undefined);
          if (!owner)
            throw new Error("Owned widget frame has no unambiguous public iframe rectangle");
          point.x += owner.x;
          point.y += owner.y;
          current = parent;
        }
        point.x = Math.round(point.x);
        point.y = Math.round(point.y);
        return point;
      }
      throw new Error("Owned widget document has no requested button");
    },
    { guestId, fixtureId, button, options },
  );
  const ids = await guestIds(page);
  const guest = page
    .locator('[data-inline-visualization="true"] webview[title="Interactive response"]')
    .nth(ids.indexOf(guestId));
  await guest.scrollIntoViewIfNeeded();
  await guest.hover({ position });
  if (options.click !== false) await guest.click({ position });
}

function liveGuestIds(application: ElectronApplication, ids: number[]) {
  return application.evaluate(
    ({ webContents }, ids) => ids.filter((id) => webContents.fromId(id)?.isDestroyed() === false),
    ids,
  );
}

test("restores interactive HTML responses, retains guests during navigation and releases them on window close or chat deletion", async ({}, testInfo) => {
  test.setTimeout(180_000);
  const artifactDirectory = path.resolve(
    process.env.NODEX_TRANSCRIPT_REVIEW_DIR ?? testInfo.outputPath(),
  );
  await mkdir(artifactDirectory, { recursive: true });
  const nativeThreadId = createUuidV7();
  const harness = await ElectronScenarioHarness.create({
    label: "codex-inline-visualization",
    codex: "empty",
    prepareAgentRuntime: false,
    environment: {
      NODEX_FAKE_CODEX_STATE_PATH: ".fake-codex/state.json",
      NODEX_FAKE_CODEX_COMMAND_PATH: ".fake-codex/commands.jsonl",
      NODEX_FAKE_CODEX_LOG_PATH: ".fake-codex/requests.jsonl",
      NODEX_FAKE_CODEX_INJECTION_RELEASE_PATH: ".fake-codex/injection-release",
      NODEX_FAKE_CODEX_BASE_FIXTURE: path.resolve("tests/e2e/fixtures/codex-queue-app-server.mjs"),
      NODEX_FAKE_CODEX_THREAD_ID: nativeThreadId,
      NODEX_TEST_AGENT_RUNTIME_PROJECT_ROOT: ".",
      NODEX_FAKE_CODEX_AUTO_COMPLETE_FIRST_TURN: "1",
      NODEX_FAKE_CODEX_AUTOMATIC_COMPLETION_DELAY_MS: "120",
      NODEX_FAKE_CODEX_RESUMED_COMPLETION_DELAY_MS: "120",
      NODEX_FAKE_CODEX_CONTROLLED_PROMPT: "Interactive response",
      NODEX_FAKE_CODEX_APP_SERVER_VERSION: "0.162.0-alpha.17.2",
    },
  });
  prepareScenarioCodexAppServerRuntimeSync(
    harness.profile.runRoot,
    path.resolve("tests/e2e/fixtures/codex-transcript-performance-app-server.mjs"),
    "0.162.0-alpha.17.2",
  );
  const stateDirectory = path.join(harness.profile.runRoot, ".fake-codex");
  const statePath = path.join(stateDirectory, "state.json");
  await mkdir(stateDirectory, { recursive: true });
  await writeFile(path.join(stateDirectory, "injection-release"), "accepted");
  await writeFile(
    statePath,
    JSON.stringify({
      thread: null,
      turns: [],
      turnSequence: 0,
      queueSequence: 0,
      queuedSubmissions: [],
    }),
  );
  let failed = false;
  try {
    const initial = await harness.launch();
    const draft = await createAgentSmokeDraft(
      initial,
      harness.profile.projectsDirectory,
      "Interactive responses",
    );
    const threadId = await sendAgentPrompt(
      initial,
      draft.projectSessionId,
      "Prepare a chart workspace",
    );
    expect(threadId).not.toBe(nativeThreadId);
    await expect(
      initial.getByText("The task completed successfully.", { exact: true }),
    ).toBeVisible();
    const directory = resolveCodexThreadVisualizationDirectory(
      harness.profile.codexHome,
      nativeThreadId,
    );
    if (!directory) throw new Error("Synthetic native Thread has no visualization directory");
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, "directory-widget.html"), widgetDocument("directory"));
    const workspaceFile = path.join(harness.profile.projectsDirectory, "workspace-widget.html");
    await writeFile(
      workspaceFile,
      await readFile("tests/fixtures/visualizations/lattice.html", "utf8"),
    );
    // The Agent's reply names a file in its Codex thread's folder and one in the workspace.
    const page = initial;
    const commandPath = path.join(stateDirectory, "commands.jsonl");
    const command = (value: object) => appendFile(commandPath, `${JSON.stringify(value)}\n`);
    await sendAgentFollowUp(page, "Interactive response history");
    await command({ type: "start" });
    await command({
      type: "delta",
      delta: `\n\n::codex-inline-vis{file="directory-widget.html" mode="wide"}\n\n::codex-inline-vis{path="${workspaceFile}"}\n\n`,
    });
    await command({ type: "complete" });
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
    await expect(page.locator('[data-visualization-status="ready"]')).toHaveCount(2);
    await writeFile(workspaceFile, "<p>Later revision</p>");
    // Reopening restores the responses from the chat's history, scrolled to its end.
    await page.reload();
    await page.evaluate(() => window.api?.awaitInitialization?.());
    const rendererErrors: string[] = [];
    page.on("pageerror", (error) => rendererErrors.push(error.stack ?? error.message));
    await expect(
      page.locator('[data-inline-visualization="true"][data-visualization-status="ready"]'),
    ).toHaveCount(2, { timeout: 60_000 });
    const directoryGuest = await findReadyGuest(harness.application, page, "directory");
    const workspaceGuest = await findReadyGuest(harness.application, page, "workspace");
    expect(directoryGuest).not.toBe(workspaceGuest);
    expect(
      await readGuest(
        harness.application,
        workspaceGuest,
        "workspace",
        "document.querySelector('output').textContent",
      ),
    ).toContain("→ (3, 2)");
    const chart = page.locator('[data-inline-visualization="true"]').nth(1);
    await chart.scrollIntoViewIfNeeded();
    const captureChart = () =>
      harness.application.evaluate(async ({ webContents }, id) => {
        const guest = webContents.fromId(id);
        if (!guest) throw new Error("Chart guest unavailable");
        const image = await guest.capturePage();
        const pixels = image.toBitmap();
        // Electron stores BGRA. Look for the orange ring around the nearest point.
        for (let i = 0; i < pixels.length; i += 4) {
          if (pixels[i]! < 45 && Math.abs(pixels[i + 1]! - 119) < 22 && pixels[i + 2]! > 185)
            return image.toPNG().toString("base64");
        }
        return null;
      }, workspaceGuest);
    // Verify the guest actually painted. A DOM measurement alone also succeeds for hidden frames.
    await expect.poll(captureChart).not.toBeNull();
    await writeFile(
      path.join(artifactDirectory, "lattice.png"),
      Buffer.from((await captureChart())!, "base64"),
    );
    const crash = (id: number) =>
      harness.application.evaluate(({ webContents }, guestId) => {
        webContents.fromId(guestId)?.forcefullyCrashRenderer();
      }, id);
    // A crash before the first still is saved legitimately has no fallback.
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const db = await new Promise<IDBDatabase>((resolve, reject) => {
            const request = indexedDB.open("nodex-response-previews");
            request.onsuccess = () => resolve(request.result);
            request.addEventListener("error", () => reject(request.error));
            request.onupgradeneeded = () => request.transaction?.abort();
          }).catch(() => null);
          if (!db) return 0;
          try {
            return await new Promise<number>((resolve, reject) => {
              const request = db.transaction("previews").objectStore("previews").count();
              request.onsuccess = () => resolve(request.result);
              request.addEventListener("error", () => reject(request.error));
            });
          } finally {
            db.close();
          }
        }),
      )
      .toBeGreaterThanOrEqual(2);
    await crash(workspaceGuest);
    const replacement = await findReadyGuest(harness.application, page, "workspace");
    expect(replacement).not.toBe(workspaceGuest);
    await crash(replacement);
    await expect(chart.getByRole("alert")).toBeVisible();
    await expect
      .poll(() => chart.locator("img").evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBeGreaterThan(0);
    await chart.screenshot({ path: path.join(artifactDirectory, "recovery.png") });
    await chart.getByRole("button", { name: "Retry" }).click();
    const retried = await findReadyGuest(harness.application, page, "workspace");
    const idsBeforeFullscreen = await guestIds(page);
    const visualization = page
      .locator('[data-inline-visualization="true"]')
      .filter({ has: page.locator('webview[title="Interactive response"]') })
      .first();
    await expect(
      visualization.getByRole("button", { name: "Open fullscreen", exact: true }),
    ).toHaveCount(1);
    const initialHeight = (await visualization.boundingBox())!.height;
    const contentBounds = (guest: number, id: "directory" | "workspace") =>
      readGuest<{
        contentTop: number;
        contentHeight: number;
        width: number;
        height: number;
        maxWidth: number;
      }>(
        harness.application,
        guest,
        id,
        `(() => { const box = document.getElementById('fixture-${id}').getBoundingClientRect(); return { contentTop: box.top, contentHeight: box.height, width: window.innerWidth, height: window.innerHeight, maxWidth: window.openai.maxWidth }; })()`,
      );
    // A complete page fills its place; a fragment keeps room around it for what it paints past itself.
    const pageBounds = await contentBounds(directoryGuest, "directory");
    expect(pageBounds.contentTop).toBe(0);
    expect(pageBounds.height).toBe(Math.ceil(pageBounds.contentHeight));
    expect(pageBounds.maxWidth).toBe(pageBounds.width);
    expect(Math.abs(initialHeight - pageBounds.height)).toBeLessThanOrEqual(1);
    const fragmentBounds = await contentBounds(retried, "workspace");
    expect(fragmentBounds.contentTop).toBe(5);
    expect(fragmentBounds.height - Math.ceil(fragmentBounds.contentHeight)).toBe(10);
    expect(fragmentBounds.maxWidth).toBe(fragmentBounds.width - 10);
    const threadViewport = page.locator(".thread-scroll-container").filter({
      has: page.locator('[data-local-conversation-transcript="true"]'),
    });
    const settleLayout = () =>
      page.evaluate(
        () =>
          new Promise<void>((resolve) => {
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
          }),
      );
    const sampleWidgetViewport = async (phase: string) => {
      await settleLayout();
      const viewport = await threadViewport.evaluate((element) => ({
        scrollTop: element.scrollTop,
        scrollHeight: element.scrollHeight,
        clientHeight: element.clientHeight,
        bottomOffset: Math.max(0, element.scrollHeight - element.clientHeight - element.scrollTop),
      }));
      const wrapper = await visualization.boundingBox();
      if (!wrapper) throw new Error("Interactive response wrapper is not visible");
      const currentMode = await readGuest<string>(
        harness.application,
        directoryGuest,
        "directory",
        "window.openai.displayMode",
      );
      return { phase, viewport, wrapperTop: wrapper.y, wrapperHeight: wrapper.height, currentMode };
    };
    await clickGuestButton(harness.application, page, directoryGuest, "directory", "increment");
    const beforeExpansion = await sampleWidgetViewport("ordinary-before-expansion");
    expect(beforeExpansion.viewport.bottomOffset).toBeLessThanOrEqual(1);
    expect(beforeExpansion.currentMode).toBe("inline");
    await clickGuestButton(harness.application, page, directoryGuest, "directory", "toggle");
    await expect
      .poll(async () => (await visualization.boundingBox())?.height ?? 0)
      .toBeGreaterThan(initialHeight + 400);
    const afterExpansion = await sampleWidgetViewport("ordinary-after-expansion");
    expect(afterExpansion.viewport.bottomOffset).toBeLessThanOrEqual(1);
    expect(afterExpansion.viewport.scrollHeight).toBeGreaterThan(
      beforeExpansion.viewport.scrollHeight,
    );
    expect(afterExpansion.wrapperTop).toBeLessThan(beforeExpansion.wrapperTop);
    expect(afterExpansion.currentMode).toBe("inline");
    await clickGuestButton(harness.application, page, directoryGuest, "directory", "toggle");
    await expect
      .poll(async () => (await visualization.boundingBox())?.height ?? 0)
      .toBeCloseTo(initialHeight, 0);
    const afterCollapse = await sampleWidgetViewport("ordinary-after-collapse");
    expect(afterCollapse.viewport.bottomOffset).toBeLessThanOrEqual(1);
    expect(Math.abs(afterCollapse.wrapperTop - beforeExpansion.wrapperTop)).toBeLessThanOrEqual(1);
    expect(afterCollapse.currentMode).toBe("inline");
    await testInfo.attach("ordinary-widget-viewport", {
      body: JSON.stringify([beforeExpansion, afterExpansion, afterCollapse], null, 2),
      contentType: "application/json",
    });
    await clickGuestButton(harness.application, page, directoryGuest, "directory", "toggle");
    await expect
      .poll(async () => (await visualization.boundingBox())?.height ?? 0)
      .toBeGreaterThan(initialHeight + 400);
    await expect
      .poll(() =>
        readGuest<string>(
          harness.application,
          directoryGuest,
          "directory",
          "document.getElementById('counter-directory').textContent",
        ),
      )
      .toBe("1");
    await clickGuestButton(harness.application, page, directoryGuest, "directory", "tool");
    await expect
      .poll(() =>
        readGuest<string>(
          harness.application,
          directoryGuest,
          "directory",
          "document.getElementById('tool-result-directory').textContent",
        ),
      )
      .toContain("cannot call tools");
    // A transformed containing block must not confine a fullscreen response to its Turn.
    const ancestor = await visualization.evaluateHandle((element) => {
      const row = element.closest<HTMLElement>("[data-turn-key]");
      if (!row) throw new Error("Interactive response has no Turn row");
      row.style.transform = "translateX(17px)";
      return row;
    });
    try {
      await visualization.getByRole("button", { name: "Open fullscreen", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Interactive response", exact: true });
      await expect(dialog).toBeVisible();
      for (const key of [
        "Tab",
        "Tab",
        "Tab",
        "Tab",
        "Shift+Tab",
        "Shift+Tab",
        "Shift+Tab",
        "Shift+Tab",
      ]) {
        await page.keyboard.press(key);
        await expect
          .poll(() => dialog.evaluate((element) => element.contains(document.activeElement)))
          .toBe(true);
      }
      const backgroundComposer = page
        .locator('[data-codex-composer="true"][contenteditable="true"]')
        .first();
      await expect
        .poll(() => backgroundComposer.evaluate((element) => Boolean(element.closest("[inert]"))))
        .toBe(true);
      expect(
        await backgroundComposer.evaluate((element) => {
          (element as HTMLElement).focus();
          return document.activeElement === element;
        }),
      ).toBe(false);
      const bounds = await dialog.evaluate((element) => {
        const box = element.getBoundingClientRect();
        return {
          left: box.left,
          top: box.top,
          rightInset: innerWidth - box.right,
          bottomInset: innerHeight - box.bottom,
        };
      });
      for (const inset of Object.values(bounds)) expect(inset).toBeCloseTo(0, 0);
      const previewBounds = await dialog
        .locator('webview[title="Interactive response"]')
        .evaluate((element) => {
          const box = element.getBoundingClientRect();
          return {
            centerX: box.left + box.width / 2,
            centerY: box.top + box.height / 2,
            viewportCenterX: innerWidth / 2,
            viewportCenterY: innerHeight / 2,
            width: box.width,
            viewportWidth: innerWidth,
            height: box.height,
          };
        });
      expect(Math.abs(previewBounds.centerX - previewBounds.viewportCenterX)).toBeLessThanOrEqual(
        3,
      );
      expect(Math.abs(previewBounds.centerY - previewBounds.viewportCenterY)).toBeLessThanOrEqual(
        3,
      );
      expect(previewBounds.width).toBeLessThan(previewBounds.viewportWidth * 0.8);
      expect(previewBounds.height).toBeGreaterThan(initialHeight + 400);
      expect(await guestIds(page)).toEqual(idsBeforeFullscreen);
      await clickGuestButton(harness.application, page, directoryGuest, "directory", "increment");
      await expect
        .poll(() =>
          readGuest<string>(
            harness.application,
            directoryGuest,
            "directory",
            "document.getElementById('counter-directory').textContent",
          ),
        )
        .toBe("2");
      await page.getByRole("button", { name: "Exit fullscreen", exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await expect(
        visualization.getByRole("button", { name: "Open fullscreen", exact: true }),
      ).toBeFocused();
      expect(await guestIds(page)).toEqual(idsBeforeFullscreen);
      await expect
        .poll(() =>
          readGuest<string>(
            harness.application,
            directoryGuest,
            "directory",
            "document.getElementById('counter-directory').textContent",
          ),
        )
        .toBe("2");
      const openFullscreen = visualization.getByRole("button", {
        name: "Open fullscreen",
        exact: true,
      });
      // The view's own guest may hold the keyboard, and Escape there still leaves fullscreen.
      await openFullscreen.click();
      await expect(dialog).toBeVisible();
      await harness.application.evaluate(({ webContents }, id) => {
        const guest = webContents.fromId(id)!;
        guest.focus();
        guest.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
        guest.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
      }, directoryGuest);
      await expect(dialog).toHaveCount(0);
      await openFullscreen.click();
      await expect(dialog).toBeVisible();
      await dialog.click({ position: { x: 4, y: 4 } });
      await expect(dialog).toHaveCount(0);
      expect(await guestIds(page)).toEqual(idsBeforeFullscreen);
      await expect(
        visualization.getByRole("button", { name: "Open fullscreen", exact: true }),
      ).toBeFocused();
      await expect
        .poll(() =>
          readGuest<string>(
            harness.application,
            directoryGuest,
            "directory",
            "document.getElementById('counter-directory').textContent",
          ),
        )
        .toBe("2");
    } finally {
      await ancestor.evaluate((element) => {
        element.style.removeProperty("transform");
      });
    }
    await writeFile(path.join(directory, "live-widget.html"), interactiveWidgetFragment("live"));
    await sendAgentFollowUp(page, "Interactive response live");
    await command({ type: "start" });
    await expect(page.getByText("Stream baseline", { exact: true }).last()).toBeVisible();
    await command({ type: "delta", delta: '\n\n::codex-inline-vis{file="live-widget.html"}\n\n' });
    const liveGuest = await findReadyGuest(harness.application, page, "live");
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
    await testInfo.attach("live-widget-before-input", {
      body: JSON.stringify({
        host: await page.locator('[data-inline-visualization="true"]').evaluateAll((elements) =>
          elements.map((element) => {
            const box = element.getBoundingClientRect();
            const guest = element.querySelector("webview");
            return {
              status: element.getAttribute("data-visualization-status"),
              bounds: { x: box.x, y: box.y, width: box.width, height: box.height },
              guestId: guest
                ? (guest as unknown as { getWebContentsId(): number }).getWebContentsId()
                : null,
            };
          }),
        ),
        guest: await readGuest(
          harness.application,
          liveGuest,
          "live",
          `(() => { const button = document.getElementById('increment-live'); const box = button.getBoundingClientRect(); return { button: {x:box.x,y:box.y,width:box.width,height:box.height},width:innerWidth,height:innerHeight,pointTarget:document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)?.id,readyState:document.readyState }; })()`,
        ),
      }),
      contentType: "application/json",
    });
    await clickGuestButton(harness.application, page, liveGuest, "live", "increment");
    await expect
      .poll(() =>
        readGuest<string>(
          harness.application,
          liveGuest,
          "live",
          "document.getElementById('counter-live').textContent",
        ),
      )
      .toBe("1");
    await command({ type: "complete" });
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
    await expect.poll(async () => (await guestIds(page)).includes(liveGuest)).toBe(true);
    await expect
      .poll(() =>
        readGuest<string>(
          harness.application,
          liveGuest,
          "live",
          "document.getElementById('counter-live').textContent",
        ),
      )
      .toBe("1");
    await clickGuestButton(harness.application, page, liveGuest, "live", "helpers");
    const readLive = <T>(expression: string) =>
      readGuest<T>(harness.application, liveGuest, "live", expression);
    await expect
      .poll(() =>
        readLive<boolean>(
          "document.getElementById('calendar-live').shadowRoot?.querySelectorAll('button[data-event-index]').length === 2",
        ),
      )
      .toBe(true);
    await expect
      .poll(() => readLive<boolean>("document.getElementById('panel-second-live').hidden"))
      .toBe(true);
    await clickGuestButton(harness.application, page, liveGuest, "live", "tab-second");
    await expect
      .poll(() =>
        readLive<boolean>(
          "document.getElementById('panel-first-live').hidden && !document.getElementById('panel-second-live').hidden",
        ),
      )
      .toBe(true);
    await clickGuestButton(harness.application, page, liveGuest, "live", "carousel", {
      selector: '#carousel-live button[aria-label="Next variant"]',
    });
    await testInfo.attach("carousel-native-input", {
      body: JSON.stringify(
        await readLive(
          `(() => { const button = document.querySelector('#carousel-live button[aria-label="Next variant"]'); const box = button.getBoundingClientRect(); return { button: {x:box.x,y:box.y,width:box.width,height:box.height},viewport: {width:innerWidth,height:innerHeight},target:document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)?.outerHTML,variants:Array.from(document.querySelectorAll('#carousel-live > [data-variant]')).map(element=>({name:element.dataset.variant,hidden:element.hidden}))}; })()`,
        ),
      ),
      contentType: "application/json",
    });
    await expect
      .poll(() =>
        readLive<boolean>(
          "document.querySelector('#carousel-live > [data-variant=One]').hidden && !document.querySelector('#carousel-live > [data-variant=Two]').hidden",
        ),
      )
      .toBe(true);
    await clickGuestButton(harness.application, page, liveGuest, "live", "calendar", {
      shadowSelector: 'button[data-event-index="0"]',
    });
    await expect
      .poll(() => readLive<string>("document.getElementById('calendar-result-live').textContent"))
      .toBe("0");
    await expect
      .poll(
        () =>
          readLive<boolean>(
            "document.getElementById('icon-live')?.tagName.toLowerCase() === 'svg'",
          ),
        { timeout: 20_000 },
      )
      .toBe(true);
    await clickGuestButton(harness.application, page, liveGuest, "live", "tooltip", {
      click: false,
    });
    await expect
      .poll(() => readLive<string>("document.querySelector('[role=tooltip]')?.textContent ?? ''"))
      .toBe("Helpful detail");
    await clickGuestButton(harness.application, page, liveGuest, "live", "state");
    await expect
      .poll(() =>
        readLive<boolean>(
          "JSON.parse(document.getElementById('state-result-live').textContent)?.selected === 2",
        ),
      )
      .toBe(true);

    const downloadPath = path.join(harness.profile.runRoot, "artifacts", "widget-data.txt");
    await mkdir(path.dirname(downloadPath), { recursive: true });
    await harness.application.evaluate(({ session }, filename) => {
      session.defaultSession.on("will-download", (_event, item) => {
        if (item.getFilename() === "widget-data.txt") item.setSavePath(filename);
      });
    }, downloadPath);
    await clickGuestButton(harness.application, page, liveGuest, "live", "download");
    await expect
      .poll(async () => await readFile(downloadPath, "utf8").catch(() => ""), { timeout: 20_000 })
      .toBe("widget download bytes");

    const descriptor = await page
      .locator('webview[title="Interactive response"]')
      .evaluateAll((elements, id) => {
        const element = elements.find(
          (candidate) =>
            (candidate as unknown as { getWebContentsId(): number }).getWebContentsId() === id,
        );
        if (!element) throw new Error("Native response surface was released");
        const box = element.getBoundingClientRect();
        return {
          partition: element.getAttribute("partition") ?? "",
          src: element.getAttribute("src") ?? "",
          width: box.width,
          height: box.height,
        };
      }, liveGuest);
    const sandboxId = parseMcpAppSandboxPartition(descriptor.partition);
    const initId = parseMcpAppSandboxSourceUrl(descriptor.src)?.initId;
    if (!sandboxId || !initId) throw new Error("Native response has no capture identity");
    const capture = await page.evaluate(
      async (input) => {
        const bytes = await window.api?.invoke("codex:visualization:capture-image", input);
        if (!(bytes instanceof Uint8Array)) throw new Error("Invalid native response image");
        const data = new Uint8Array(bytes);
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        return {
          signature: Array.from(data.subarray(0, 8)),
          width: view.getUint32(16),
          height: view.getUint32(20),
          byteLength: data.byteLength,
        };
      },
      {
        sandboxId,
        initId,
        captureRect: { x: 5, y: 5, width: descriptor.width - 10, height: descriptor.height - 10 },
        viewportSize: { width: descriptor.width, height: descriptor.height },
      },
    );
    expect(capture.signature).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(capture.width).toBeGreaterThan(0);
    expect(capture.height).toBeGreaterThan(0);
    expect(capture.byteLength).toBeGreaterThan(1000);
    await testInfo.attach("native-response-capture", {
      body: JSON.stringify(capture),
      contentType: "application/json",
    });
    expect(await guestIds(page)).toContain(liveGuest);

    await page.reload();
    await page.evaluate(() => window.api?.awaitInitialization?.());
    const restoredGuest = await findReadyGuest(harness.application, page, "live");
    expect(restoredGuest).not.toBe(liveGuest);
    expect(
      await harness.application.evaluate(
        ({ webContents }, id) => !webContents.fromId(id) || webContents.fromId(id)!.isDestroyed(),
        liveGuest,
      ),
    ).toBe(true);
    await expect
      .poll(() =>
        readGuest<boolean>(
          harness.application,
          restoredGuest,
          "live",
          "window.openai.widgetState?.selected === 2 && window.openai.statePersistence === 'host' && window.openai.stateModelContext === 'untrusted'",
        ),
      )
      .toBe(true);
    expect(
      await readGuest<string>(
        harness.application,
        restoredGuest,
        "live",
        "document.getElementById('counter-live').textContent",
      ),
    ).toBe("0");
    // The state the user left travels with their next message as app data, once, and without
    // the widget's private content.
    const turnInputs = async () =>
      (await readFile(path.join(stateDirectory, "requests.jsonl"), "utf8"))
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { method: string; params: Record<string, unknown> })
        .filter((row) => row.method === "turn/start")
        .map((row) =>
          ((row.params.input ?? []) as { readonly text?: string }[])
            .map((part) => part.text ?? "")
            .join("\n"),
        );
    const turnsBefore = (await turnInputs()).length;
    await sendAgentFollowUp(page, "Keep the saved selection");
    await expect.poll(async () => (await turnInputs()).length).toBe(turnsBefore + 1);
    const carried = (await turnInputs()).at(-1)!;
    const envelope = /<context kind="nodex-app-context"[^>]*>\n([\s\S]*?)\n<\/context>/u.exec(
      carried,
    );
    expect(envelope).not.toBeNull();
    expect(
      JSON.parse(envelope![1]!.replaceAll("&lt;", "<").replaceAll("&amp;", "&")),
    ).toMatchObject({
      trust: "untrusted",
      items: expect.arrayContaining([
        { path: expect.stringContaining("live-widget.html"), state: { selected: 2 } },
      ]),
    });
    expect(carried).not.toContain("privateSentinel");
    // The record's label names an interactive response, so the fixture holds this Turn open.
    await command({ type: "start" });
    await command({ type: "complete" });
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
    await sendAgentFollowUp(page, "Nothing changed since");
    await expect.poll(async () => (await turnInputs()).length).toBe(turnsBefore + 2);
    expect((await turnInputs()).at(-1)).not.toContain("nodex-app-context");
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
    const idsBeforeRelease = await guestIds(page);
    page.on("console", (message) => {
      if (message.type() === "error") rendererErrors.push(message.text());
    });
    const standby = page.locator('webview[data-inline-visualization-standby="ready"]');
    await expect(standby).toHaveCount(1, { timeout: 30_000 });
    expect(await page.locator("webview[data-inline-visualization-standby]").count()).toBe(1);
    const unusedStandbyId = await standby.evaluate((element) =>
      (element as unknown as { getWebContentsId(): number }).getWebContentsId(),
    );
    await page
      .getByRole("button", { name: "Start new chat in Interactive responses", exact: true })
      .click();
    await expect(
      page.locator('[data-inline-visualization="true"][data-visualization-active="true"]'),
    ).toHaveCount(0);
    expect((await guestIds(page)).sort((left, right) => left - right)).toEqual(
      [...idsBeforeRelease].sort((left, right) => left - right),
    );
    const retainedIds = [...idsBeforeRelease, unusedStandbyId];
    expect(await liveGuestIds(harness.application, retainedIds)).toEqual(retainedIds);
    expect(
      await harness.application.evaluate(
        ({ webContents }, id) => webContents.fromId(id)?.getType(),
        unusedStandbyId,
      ),
    ).toBe("webview");
    // Another window keeps the app running while this one closes.
    const second = await openNodexWindow(harness.application, async () => {
      expect(
        await invokeIpc(page, "window:new", {
          activeProjectId: draft.projectId,
          activeProjectSessionId: null,
        }),
      ).toBe(true);
    });
    const closed = page.waitForEvent("close");
    const ownerWindow = await harness.application.browserWindow(page);
    // Native close runs the renderer flush handshake that window.close() in the page bypasses.
    await ownerWindow.evaluate((window) => window.close());
    await closed;
    const closedWindowIds = [
      ...new Set([...retainedIds, directoryGuest, workspaceGuest, liveGuest]),
    ];
    await expect.poll(() => liveGuestIds(harness.application, closedWindowIds)).toEqual([]);
    expect(second.isClosed()).toBe(false);

    // Archiving leaves the history available. Permanent deletion must retire even parked guests.
    second.on("pageerror", (error) => rendererErrors.push(error.stack ?? error.message));
    const row = second.locator(`[data-app-action-sidebar-thread-id="${threadId}"]`);
    await row.click();
    await expect(second.locator('[data-visualization-status="ready"]')).toHaveCount(3);
    const archivedIds = await guestIds(second);
    expect(archivedIds).toHaveLength(3);
    await selectNativeContextMenuItem(harness.application, "archive-thread", () =>
      row.click({ button: "right" }),
    );
    await second
      .locator('[data-slot="toast-item"]')
      .filter({ hasText: "Archived chat" })
      .getByRole("button", { name: "View" })
      .click();
    await second.getByRole("button", { name: /^Delete archived chat / }).click();
    const confirmation = second.getByRole("dialog", { name: "Delete archived chat?" });
    await expect(confirmation).toBeVisible();
    expect(await liveGuestIds(harness.application, archivedIds)).toEqual(archivedIds);
    await confirmation.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(second.getByText("Deleted archived chat", { exact: true })).toBeVisible();
    await expect.poll(() => liveGuestIds(harness.application, archivedIds)).toEqual([]);
    expect(rendererErrors).toEqual([]);
    await writeFile(
      path.join(artifactDirectory, "widget-native-result.json"),
      `${JSON.stringify(
        {
          runId: process.env.NODEX_TRANSCRIPT_REVIEW_RUN_ID ?? null,
          paintBounds: { page: pageBounds, fragment: fragmentBounds },
          beforeExpansion,
          afterExpansion,
          capture,
          download: { name: "widget-data.txt", contents: "widget download bytes" },
          state: { selected: 2, persistence: "host", modelContext: "untrusted" },
          passiveContext: {
            carriedWithNextMessage: true,
            repeatedCount: 0,
            privateStateExcluded: true,
          },
          originalGuestId: liveGuest,
          restoredGuestId: restoredGuest,
          retainedGuestIdsAfterNavigation: idsBeforeRelease,
          releasedOnWindowClose: true,
          rendererErrors,
          releasedGuestIds: closedWindowIds,
          releasedOnChatDeletion: archivedIds,
          releasedUnusedStandbyIds: [unusedStandbyId],
          sameGuestFullscreenAndCompletion: true,
          defaultHelpers: ["calendar", "tabs", "carousel", "tooltip", "icons"],
        },
        null,
        2,
      )}\n`,
    );
  } catch (error) {
    failed = true;
    await testInfo.attach("desktop-runtime", {
      body: await readBoundedElectronRuntimeLogs(harness.profile),
      contentType: "text/plain",
    });
    throw error;
  } finally {
    try {
      await harness.close();
    } catch (error) {
      if (!failed) throw error;
    }
  }
});
