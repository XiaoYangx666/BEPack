import { loadConfig } from "../config/loadConfig.js";
import { verifyPacks } from "../copy/verifyPacks.js";
import { Logger } from "../logger/logger.js";

export async function commandVerify(options: any) {
    const logger = new Logger({ ...options, silent: options.silent || options.json });
    const { cwd, config } = await loadConfig({
        cwd: options.cwd ?? process.cwd(),
        configPath: options.config,
    });
    const result = await verifyPacks(cwd, config, options.target);

    if (!options.json && !options.silent) {
        for (const pack of result.packs) {
            console.log(
                `${pack.packType}: ${pack.matched}/${pack.total} match, ${pack.extra.length} extra`
            );
            for (const rel of pack.missing) console.log(`  missing: ${rel}`);
            for (const rel of pack.different) console.log(`  different: ${rel}`);
            for (const rel of pack.extra) console.log(`  extra: ${rel}`);
        }
    }

    if (!result.ok) {
        process.exitCode = 1;
        logger.warn("verify", `deployed packs differ from local source (target: ${result.targetName})`);
    }
    return { ok: result.ok, command: "verify", ...result };
}
