import path from "node:path";
import os from "node:os";
import { promises as fs } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { verifyPackDirectory } from "../verifyPacks.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bepack-verify-"));
    tempDirs.push(dir);
    return dir;
}

afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
        await fs.rm(dir, { recursive: true, force: true });
    }
});

describe("verifyPackDirectory", () => {
    it("reports matching directories as ok", async () => {
        const root = await makeTempDir();
        const src = path.join(root, "src");
        const dst = path.join(root, "dst");
        await fs.mkdir(path.join(src, "textures"), { recursive: true });
        await fs.mkdir(path.join(dst, "textures"), { recursive: true });
        await fs.writeFile(path.join(src, "manifest.json"), '{"format_version":2}\n');
        await fs.writeFile(path.join(dst, "manifest.json"), '{"format_version":2}\n');
        await fs.writeFile(path.join(src, "textures/a.png"), Buffer.from([1, 2, 3]));
        await fs.writeFile(path.join(dst, "textures/a.png"), Buffer.from([1, 2, 3]));

        const result = await verifyPackDirectory("rp", src, dst);
        expect(result.ok).toBe(true);
        expect(result.total).toBe(2);
        expect(result.matched).toBe(2);
        expect(result.missing).toEqual([]);
        expect(result.different).toEqual([]);
        expect(result.extra).toEqual([]);
    });

    it("detects missing, different, and extra files", async () => {
        const root = await makeTempDir();
        const src = path.join(root, "src");
        const dst = path.join(root, "dst");
        await fs.mkdir(src, { recursive: true });
        await fs.mkdir(dst, { recursive: true });
        await fs.writeFile(path.join(src, "same.txt"), "same");
        await fs.writeFile(path.join(dst, "same.txt"), "same");
        await fs.writeFile(path.join(src, "diff.txt"), "v1");
        await fs.writeFile(path.join(dst, "diff.txt"), "v2");
        await fs.writeFile(path.join(src, "missing.txt"), "gone");
        await fs.writeFile(path.join(dst, "extra.txt"), "stale");

        const result = await verifyPackDirectory("bp", src, dst);
        expect(result.ok).toBe(false);
        expect(result.total).toBe(3);
        expect(result.matched).toBe(1);
        expect(result.missing).toEqual(["missing.txt"]);
        expect(result.different).toEqual(["diff.txt"]);
        expect(result.extra).toEqual(["extra.txt"]);
    });
});
