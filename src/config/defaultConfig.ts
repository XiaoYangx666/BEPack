import type {
    ResolvedConfig,
    UserConfig,
    BpCompileResolved,
    CacheResolved,
    PackOptimizeResolved,
} from "./configTypes.js";

export const DEFAULT_CONFIG: Omit<ResolvedConfig, "packs"> = {
    root: ".",
    configured: {
        root: false,
        packOutDir: false,
    },
    name: "minecraft-addon",
    version: "1.0.0",
    description: "",
    replace: {
        values: {},
        builtins: {
            VERSION: false,
            NAME: false,
            UUID: false,
            DESCRIPTION: false,
        },
    },
    target: "latest",
    plugins: [],
    install: {
        registry: "https://registry.npmjs.org/",
        saveTo: "dependencies",
        packageManager: "auto",
        runPackageManager: true,
        updatePackageJson: true,
        updateManifest: true,
        dependencyCatalog: {},
        dependencyResolvers: [],
    },
    build: {
        copy: false,
        timing: false,
    },
    dev: {
        copy: false,
    },
    copy: {
        defaultTarget: "",
        targets: {},
    },
    pack: {
        name: "{name}-{version}",
        outDir: "dist",
    },
    hooks: {},
};

/** Default cache settings. */
export const CACHE_DEFAULTS: CacheResolved = {
    dev: true,
    build: false,
    file: "node_modules/.cache/bepack/tsconfig.tsbuildinfo",
};

/** Defaults for `pack.optimize` once it is enabled. */
export const PACK_OPTIMIZE_DEFAULTS: PackOptimizeResolved = {
    keepLooseFiles: false,
    keepLoose: [],
    exclude: [],
    minifyJson: true,
    brarchive: true,
    packOptimizationVersion: "0.1.0",
    allowUnsupportedTarget: false,
};

/** Defaults applied when packs.bp.compile is configured but a field is omitted. */
export const BP_COMPILE_DEFAULTS: BpCompileResolved = {
    entry: "src/main.ts",
    define: {},
    tsconfig: "tsconfig.json",
    typecheck: true,
    typecheckArgs: [],
    preserveModules: true,
    external: [/^@minecraft\/server.*/],
    useNpx: false,
    minify: false,
    cache: CACHE_DEFAULTS,
    scriptOutputDir: "scripts",
};

export function defineConfig(config: UserConfig): UserConfig {
    return config;
}
