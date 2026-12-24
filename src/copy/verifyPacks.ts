import crypto from "node:crypto";
import path from "node:path";
import { promises as fs } from "node:fs";
import type { PackType, ResolvedConfig } from "../config/configTypes.js";
import { getConfiguredPacks } from "../config/configTypes.js";
import { pathExists } from "../utils/fs.js";
import { packRoot, projectRoot } from "../utils/path.js";
import { resolveCopyTarget } from "./resolveCopyTarget.js";
import { resolveSafeCopyDestination } from "./copyPacks.js";

export interface VerifyPackResult {
    packType: PackType;
    source: string;
    target: string;
    ok: boolean;
    total: number;
    matched: number;
    missing: string[];
    different: string[];
    extra: string[];
}

export interface VerifyPacksResult {
    targetName: string;
    ok: boolean;
    packs: VerifyPackResult[];
}

async function collectFiles(root: string, base = root): Promise<string[]> {
    const out: string[] = [];
    if (!(await pathExists(root))) return out;
    const entries = await fs.readdir(root, { withFileTypes: true });
    for (const entry of entries) {
        const full = path.join(root, entry.name);
        if (entry.isDirectory()) {
            out.push(...(await collectFiles(full, base)));
        } else if (entry.isFile()) {
            out.push(path.relative(base, full).replaceAll("\\", "/"));
        }
    }
    return out.sort();
}

async function sha256File(filePath: string): Promise<string> {
    const data = await fs.readFile(filePath);
    return crypto.createHash("sha256").update(data).digest("hex");
}

async function sameFile(source: string, target: string): Promise<boolean> {
    const [srcStat, dstStat] = await Promise.all([
        fs.stat(source),
        fs.stat(target).catch(() => null),
    ]);
    if (!dstStat || !dstStat.isFile() || srcStat.size !== dstStat.size) return false;
    const [srcHash, dstHash] = await Promise.all([sha256File(source), sha256File(target)]);
    return srcHash === dstHash;
}

/**
 * Compare one local source directory against one deployed target directory
 * file-by-file using size and SHA-256 hash.
 */
export async function verifyPackDirectory(
    packType: PackType,
    source: string,
    target: string
): Promise<VerifyPackResult> {
    const sourceFiles = await collectFiles(source);
    const targetFiles = await collectFiles(target);
    const expected = new Set(sourceFiles);
    const missing: string[] = [];
    const different: string[] = [];

    for (const rel of sourceFiles) {
        const src = path.join(source, rel);
        const dst = path.join(target, rel);
        if (!(await pathExists(dst))) {
            missing.push(rel);
        } else if (!(await sameFile(src, dst))) {
            different.push(rel);
        }
    }

    const extra = targetFiles.filter((rel) => !expected.has(rel));
    const matched = sourceFiles.length - missing.length - different.length;
    const ok = sourceFiles.length > 0 && missing.length === 0 && different.length === 0 && extra.length === 0;

    return { packType, source, target, ok, total: sourceFiles.length, matched, missing, different, extra };
}

/**
 * Verify all configured packs in a project against a resolved copy target.
 */
export async function verifyPacks(
    cwd: string,
    config: ResolvedConfig,
    targetName?: string
): Promise<VerifyPacksResult> {
    const { name, target, names } = resolveCopyTarget(config, targetName);
    const packs: VerifyPackResult[] = [];

    const root = projectRoot(cwd, config);
    for (const p of getConfiguredPacks(config)) {
        const targetDir = p.type === "bp" ? target.bp : target.rp;
        if (!targetDir) continue;
        const source = packRoot(root, config, p.type);
        if (!source) continue;
        const folderName = names[p.type] ?? p.name;
        const destination = resolveSafeCopyDestination(targetDir, folderName);
        packs.push(await verifyPackDirectory(p.type, source, destination));
    }

    return {
        targetName: name,
        ok: packs.length > 0 && packs.every((p) => p.ok),
        packs,
    };
}
