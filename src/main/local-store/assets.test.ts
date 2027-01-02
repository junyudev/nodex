import { describe, expect, test } from "vite-plus/test";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "nodex-assets-"));

import { makeTemporaryAssets } from "./assets";

const assetService = makeTemporaryAssets({ assetsRootPath: path.join(fixtureRoot, "assets") });

function resetFixture(): void {
  fs.rmSync(fixtureRoot, { recursive: true, force: true });
  fs.mkdirSync(fixtureRoot, { recursive: true });
}

async function withFixture<T>(run: () => Promise<T> | T): Promise<T> {
  resetFixture();
  return await run();
}

describe("asset service", () => {
  test("saveUploadedImage stores files in the flat assets root", async () => {
    await withFixture(async () => {
      const result = await assetService.saveUploadedImage({
        name: "diagram.png",
        mimeType: "image/png",
        bytes: new TextEncoder().encode("png"),
      });
      const absolutePath = path.join(fixtureRoot, "assets", result.fileName);

      expect(result.source).toBe(`nodex://assets/${result.fileName}`);
      expect(fs.existsSync(absolutePath)).toBe(true);
      expect(fs.readdirSync(path.join(fixtureRoot, "assets.staging"))).toEqual([]);
    });
  });

  test("materializes Canvas images by content identity", async () => {
    await withFixture(async () => {
      const input = {
        name: "diagram.png",
        mimeType: "image/png",
        bytes: new TextEncoder().encode("same-canvas-image"),
      };

      const first = assetService.materializeCanvasImage(input);
      const second = assetService.materializeCanvasImage({
        ...input,
        name: "renamed.png",
      });

      expect(second).toEqual(first);
      expect(first.fileName).toBe(`canvas-${first.contentHash}.png`);
      expect(first.byteLength).toBe(input.bytes.byteLength);
      expect(fs.readdirSync(path.join(fixtureRoot, "assets"))).toEqual([first.fileName]);
    });
  });

  test("release deletes one draft's upload and nothing it does not own", async () => {
    await withFixture(async () => {
      const upload = { name: "a.png", mimeType: "image/png", bytes: new TextEncoder().encode("a") };
      const first = await assetService.saveUploadedImage(upload);
      const second = await assetService.saveUploadedImage(upload);
      const shared = assetService.materializeCanvasImage(upload);
      const own = path.join(fixtureRoot, second.fileName);
      fs.writeFileSync(own, "the person's file");

      await assetService.release(first.source);
      for (const kept of [shared.source, own, `nodex://assets/..%2F${second.fileName}`, ""])
        await assetService.release(kept);
      expect(fs.readdirSync(path.join(fixtureRoot, "assets")).toSorted()).toEqual(
        [second.fileName, shared.fileName].toSorted(),
      );
      expect(fs.existsSync(own)).toBe(true);

      await assetService.release(path.join(fixtureRoot, "assets", second.fileName));
      expect(fs.readdirSync(path.join(fixtureRoot, "assets"))).toEqual([shared.fileName]);
    });
  });

  test("saveUploadedImage rejects resources outside the raster allowlist", async () => {
    await withFixture(async () => {
      await expect(
        assetService.saveUploadedImage({
          name: "vector.svg",
          mimeType: "image/svg+xml",
          bytes: new TextEncoder().encode("<svg />"),
        }),
      ).rejects.toThrow("Unsupported image type");
    });
  });

  test("saveUploadedResource stores text assets with stable metadata", async () => {
    await withFixture(async () => {
      const result = await assetService.saveUploadedResource({
        name: "notes.txt",
        mimeType: "text/plain",
        bytes: new TextEncoder().encode("hello world"),
      });
      const absolutePath = path.join(fixtureRoot, "assets", result.fileName);

      expect(result.source).toBe(`nodex://assets/${result.fileName}`);
      expect(result.name).toBe("notes.txt");
      expect(result.mimeType).toBe("text/plain");
      expect(result.bytes).toBe(11);
      expect(fs.readFileSync(absolutePath, "utf8")).toBe("hello world");
    });
  });

  test("materializeLocalResource copies a local file into managed assets", async () => {
    await withFixture(async () => {
      const localFilePath = path.join(fixtureRoot, "fixture.md");
      fs.writeFileSync(localFilePath, "# title\n");

      const result = await assetService.materializeLocalResource(localFilePath);
      const absolutePath = path.join(fixtureRoot, "assets", result.fileName);

      expect(result.source).toBe(`nodex://assets/${result.fileName}`);
      expect(result.name).toBe("fixture.md");
      expect(result.mimeType).toBe("text/markdown");
      expect(result.bytes).toBe(fs.statSync(localFilePath).size);
      expect(fs.readFileSync(absolutePath, "utf8")).toBe("# title\n");
    });
  });

  test("materializeLocalResource stores truncated folder manifests for directories", async () => {
    await withFixture(async () => {
      const folderPath = path.join(fixtureRoot, "folder");
      const nestedLevelOne = path.join(folderPath, "a");
      const nestedLevelTwo = path.join(nestedLevelOne, "b");
      const nestedLevelThree = path.join(nestedLevelTwo, "c");
      const nestedLevelFour = path.join(nestedLevelThree, "d");

      fs.mkdirSync(nestedLevelFour, { recursive: true });
      fs.writeFileSync(path.join(folderPath, "root.txt"), "root");
      fs.writeFileSync(path.join(nestedLevelFour, "too-deep.txt"), "deep");

      const result = await assetService.materializeLocalResource(folderPath);
      const manifestPath = path.join(fixtureRoot, "assets", result.fileName);
      const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
        rootName: string;
        truncated: boolean;
        maxDepth: number;
        maxEntries: number;
        entries: Array<{ path: string; kind: string }>;
      };

      expect(result.source).toBe(`nodex://assets/${result.fileName}`);
      expect(result.name).toBe("folder");
      expect(result.mimeType).toBe("application/json");
      expect(manifest.rootName).toBe("folder");
      expect(manifest.truncated).toBe(true);
      expect(manifest.maxDepth).toBe(3);
      expect(manifest.maxEntries).toBe(100);
      expect(manifest.entries.some((entry) => entry.path === "a" && entry.kind === "folder")).toBe(
        true,
      );
      expect(
        manifest.entries.some((entry) => entry.path === "root.txt" && entry.kind === "file"),
      ).toBe(true);
      expect(manifest.entries.some((entry) => entry.path === "a/b/c/d")).toBe(false);
    });
  });

  test("bounds a wide folder manifest to its entry budget", async () => {
    await withFixture(async () => {
      const folder = path.join(fixtureRoot, "wide");
      fs.mkdirSync(folder);
      for (let index = 0; index < 150; index++)
        fs.writeFileSync(path.join(folder, `${index}.txt`), "");
      const result = await assetService.materializeLocalResource(folder);
      const manifest = JSON.parse(
        fs.readFileSync(path.join(fixtureRoot, "assets", result.fileName), "utf8"),
      );
      expect(manifest.entries).toHaveLength(100);
      expect(manifest.truncated).toBe(true);
      expect(new Set(manifest.entries.map((entry: { path: string }) => entry.path)).size).toBe(100);
    });
  });

  test("managed image reads reject non-images and symlinks", async () => {
    await withFixture(async () => {
      const textAsset = await assetService.saveUploadedResource({
        name: "notes.txt",
        mimeType: "text/plain",
        bytes: new TextEncoder().encode("hello"),
      });
      expect(() => assetService.readManagedAssetImage(textAsset.source)).toThrow(
        "not a supported image",
      );

      const assetsRoot = path.join(fixtureRoot, "assets");
      const outsidePath = path.join(fixtureRoot, "outside.png");
      const linkedFileName = "linked.png";
      fs.writeFileSync(outsidePath, "outside");
      fs.symlinkSync(outsidePath, path.join(assetsRoot, linkedFileName));
      expect(() => assetService.readManagedAssetImage(`nodex://assets/${linkedFileName}`)).toThrow(
        "regular file",
      );
    });
  });
});
