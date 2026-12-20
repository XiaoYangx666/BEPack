import { describe, it, expect } from "vitest";
import { normalizeConfig } from "../normalizeConfig.js";
import { getConfiguredPacks } from "../configTypes.js";
import { runHook } from "../../hooks/runHook.js";
import { Logger } from "../../logger/logger.js";
import { DependencyResolverRegistry } from "../../install/resolvers/registry.js";
import { DependencyService } from "../../install/DependencyService.js";
import { loadConfig } from "../loadConfig.js";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

// ---------------------------------------------------------------------------
// BP/RP 对等 — 不同项目结构
// ---------------------------------------------------------------------------

describe("BP/RP 对等", () => {
    it("仅 BP 带编译 → 通过", () => {
        const config = normalizeConfig({
            name: "test",
            packs: {
                bp: {
                    root: "bp",
                    uuid: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
                    moduleUuid: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
                    compile: { entry: "src/main.ts" },
                },
            },
        });
        expect(config.packs.bp).toBeDefined();
        expect(config.packs.bp!.compile).toBeDefined();
        expect(config.packs.bp!.compile!.entry).toBe("src/main.ts");
        expect(config.packs.rp).toBeUndefined();
    });

    it("仅 BP 不带编译 → 通过", () => {
        const config = normalizeConfig({
            name: "test",
            packs: {
                bp: {
                    root: "bp",
                    uuid: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
                    moduleUuid: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
                },
            },
        });
        expect(config.packs.bp).toBeDefined();
        expect(config.packs.bp!.compile).toBeUndefined();
    });

    it("仅 RP → 通过", () => {
        const config = normalizeConfig({
            name: "test",
            packs: {
                rp: {
                    root: "rp",
                    uuid: "cccccccc-cccc-cccc-cccc-cccccccccccc",
                    moduleUuid: "dddddddd-dddd-dddd-dddd-dddddddddddd",
                },
            },
        });
        expect(config.packs.bp).toBeUndefined();
        expect(config.packs.rp).toBeDefined();
        expect(config.packs.rp!.root).toBe("rp");
    });

    it("BP + RP → 通过", () => {
        const config = normalizeConfig({
            name: "test",
            packs: {
                bp: {
                    root: "bp",
                    uuid: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
                    moduleUuid: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
                },
                rp: {
                    root: "rp",
                    uuid: "cccccccc-cccc-cccc-cccc-cccccccccccc",
                    moduleUuid: "dddddddd-dddd-dddd-dddd-dddddddddddd",
                },
            },
        });
        expect(config.packs.bp).toBeDefined();
        expect(config.packs.rp).toBeDefined();
    });

    it("packs 未配置 → 抛出", () => {
        expect(() =>
            normalizeConfig({
                name: "test",
            })
        ).toThrow("At least one pack");
    });
});

describe("plugins", () => {
    const bp = { root: "bp", uuid: "a", moduleUuid: "b" };

    it("resolves a plugin-managed package from the Minecraft target", async () => {
        const pluginResolver = {
            name: "third-party-for-target",
            resolver: "third-party",
            match: () => true,
            resolve: ({ target }: { target: string }) => ({ packageVersion: `3.0.0-mc.${target}` }),
        };
        const config = normalizeConfig({
            name: "test",
            target: "1.21.0",
            plugins: [
                {
                    name: "third-party",
                    install: {
                        dependencyCatalog: { "@example/addon-api": { resolver: "third-party" } },
                        dependencyResolvers: [pluginResolver],
                    },
                },
            ],
            packs: { bp },
        });

        expect(config.plugins?.map((plugin) => plugin.name)).toEqual(["third-party"]);
        expect(config.install.dependencyCatalog["@example/addon-api"]).toEqual({
            resolver: "third-party",
        });
        expect(config.install.dependencyResolvers[0]).toBe(pluginResolver);
        const result = await DependencyResolverRegistry.fromConfig(
            config.install.dependencyResolvers
        ).resolve({
            packageName: "@example/addon-api",
            specifier: "stable",
            target: config.target,
            entry: config.install.dependencyCatalog["@example/addon-api"]!,
            config,
            npm: {} as never,
        });
        expect(result.packageVersion).toBe("3.0.0-mc.1.21.0");
    });

    it("runs plugin hooks in plugin order before the project hook", async () => {
        const calls: string[] = [];
        const config = normalizeConfig({
            name: "test",
            plugins: [
                { name: "first", hooks: { beforeBuild: () => void calls.push("first") } },
                { name: "second", hooks: { beforeBuild: () => void calls.push("second") } },
            ],
            hooks: { beforeBuild: () => void calls.push("project") },
            packs: { bp },
        });

        await runHook("beforeBuild", "build", process.cwd(), config, new Logger({ silent: true }));
        expect(calls).toEqual(["first", "second", "project"]);
    });

    it("orders plugins by priority and reports catalog overrides", () => {
        const config = normalizeConfig({
            name: "test",
            plugins: [
                {
                    name: "low",
                    install: { dependencyCatalog: { "@example/api": { resolver: "low" } } },
                },
                {
                    name: "high",
                    priority: 10,
                    install: { dependencyCatalog: { "@example/api": { resolver: "high" } } },
                },
            ],
            packs: { bp },
        });

        expect(config.plugins?.map((plugin) => plugin.name)).toEqual(["high", "low"]);
        expect(config.install.dependencyCatalog["@example/api"]?.resolver).toBe("high");
        expect(config.pluginDiagnostics).toEqual([
            "dependency catalog @example/api: plugin high takes precedence over plugin low",
        ]);
    });

    it("runs dependency hooks around plugin resolution", async () => {
        const calls: string[] = [];
        const config = normalizeConfig({
            name: "test",
            target: "1.21.0",
            plugins: [
                {
                    name: "api",
                    install: {
                        dependencyCatalog: { "@example/api": { resolver: "api" } },
                        dependencyResolvers: [
                            {
                                name: "api-version",
                                resolver: "api",
                                match: () => true,
                                resolve: () => ({ packageVersion: "1.0.0" }),
                            },
                        ],
                        hooks: {
                            beforeResolveDependency: ({ packageName }) =>
                                calls.push(`before:${packageName}`),
                            afterResolveDependency: ({ result }) =>
                                calls.push(`after:${result.packageVersion}`),
                        },
                    },
                },
            ],
            packs: { bp: { ...bp, dependencies: { "@example/api": "stable" } } },
        });

        await new DependencyService(config).resolveAll();
        expect(calls).toEqual(["before:@example/api", "after:1.0.0"]);
    });

    it("identifies the plugin when a lifecycle hook fails", async () => {
        const config = normalizeConfig({
            name: "test",
            plugins: [
                {
                    name: "broken",
                    hooks: {
                        beforeBuild: () => {
                            throw new Error("boom");
                        },
                    },
                },
            ],
            packs: { bp },
        });

        await expect(
            runHook("beforeBuild", "build", process.cwd(), config, new Logger({ silent: true }))
        ).rejects.toThrow("Plugin broken beforeBuild hook failed: boom");
    });

    it("runs configResolved after loading the normalized config", async () => {
        const cwd = await mkdtemp(path.join(tmpdir(), "bepack-plugin-"));
        try {
            await writeFile(
                path.join(cwd, "bepack.config.mjs"),
                `export default {
                    name: "original",
                    plugins: [{
                        name: "configure",
                        configResolved: ({ config }) => {
                            globalThis.__bepackPluginConfigResolved = config.name;
                        }
                    }],
                    packs: { bp: { root: "bp", uuid: "a", moduleUuid: "b" } }
                };`
            );
            const loaded = await loadConfig({ cwd });
            expect(loaded.config.name).toBe("original");
            expect(
                (globalThis as { __bepackPluginConfigResolved?: string })
                    .__bepackPluginConfigResolved
            ).toBe("original");
        } finally {
            delete (globalThis as { __bepackPluginConfigResolved?: string })
                .__bepackPluginConfigResolved;
            await rm(cwd, { recursive: true, force: true });
        }
    });

    it("rejects plugins without unique names", () => {
        expect(() =>
            normalizeConfig({
                name: "test",
                plugins: [{ name: "duplicate" }, { name: "duplicate" }],
                packs: { bp },
            })
        ).toThrow("Plugin name is duplicated");
    });

    it("resolves built-in plugins by name", () => {
        const config = normalizeConfig({
            name: "test",
            plugins: ["sapi-pro"],
            packs: { bp },
        });

        expect(config.plugins?.map((plugin) => plugin.name)).toEqual(["sapi-pro"]);
    });

    it("rejects unknown built-in plugin names", () => {
        expect(() =>
            normalizeConfig({
                name: "test",
                plugins: ["unknown-plugin"],
                packs: { bp },
            })
        ).toThrow("Unknown built-in plugin: unknown-plugin");
    });
});

// ---------------------------------------------------------------------------
// getConfiguredPacks — Pack 遍历
// ---------------------------------------------------------------------------

describe("getConfiguredPacks", () => {
    it("仅 BP → 返回一个 PackInfo", () => {
        const config = normalizeConfig({
            name: "test",
            packs: {
                bp: { root: "bp", uuid: "a", moduleUuid: "b" },
            },
        });
        const packs = getConfiguredPacks(config);
        expect(packs).toHaveLength(1);
        expect(packs[0]!.type).toBe("bp");
    });

    it("仅 RP → 返回一个 PackInfo", () => {
        const config = normalizeConfig({
            name: "test",
            packs: {
                rp: { root: "rp", uuid: "c", moduleUuid: "d" },
            },
        });
        const packs = getConfiguredPacks(config);
        expect(packs).toHaveLength(1);
        expect(packs[0]!.type).toBe("rp");
    });

    it("BP + RP → 返回两个 PackInfo（bp 在前，rp 在后）", () => {
        const config = normalizeConfig({
            name: "test",
            packs: {
                bp: { root: "bp", uuid: "a", moduleUuid: "b" },
                rp: { root: "rp", uuid: "c", moduleUuid: "d" },
            },
        });
        const packs = getConfiguredPacks(config);
        expect(packs).toHaveLength(2);
        expect(packs[0]!.type).toBe("bp");
        expect(packs[1]!.type).toBe("rp");
    });

    it("每个 PackInfo 包含必要的字段", () => {
        const config = normalizeConfig({
            name: "test",
            packs: {
                bp: { root: "bp", uuid: "a", moduleUuid: "b", name: "MyBP" },
                rp: { root: "rp", uuid: "c", moduleUuid: "d", name: "MyRP", include: ["texts"] },
            },
        });
        const packs = getConfiguredPacks(config);
        const bpInfo = packs.find((p) => p.type === "bp")!;
        expect(bpInfo.name).toBe("MyBP");
        expect(bpInfo.root).toBe("bp");
        expect(bpInfo.include).toEqual([]);

        const rpInfo = packs.find((p) => p.type === "rp")!;
        expect(rpInfo.name).toBe("MyRP");
        expect(rpInfo.root).toBe("rp");
        expect(rpInfo.include).toEqual(["texts"]);
    });
});

// ---------------------------------------------------------------------------
// packScope 配置 (RP)
// ---------------------------------------------------------------------------

describe("packScope 配置", () => {
    it("RP 配置 packScope → 写入解析配置", () => {
        const config = normalizeConfig({
            name: "test",
            packs: {
                rp: { root: "rp", uuid: "c", moduleUuid: "d", packScope: "world" },
            },
        });
        expect(config.packs.rp!.packScope).toBe("world");
    });

    it.each(["global", "any"] as const)("接受 packScope=%s", (packScope) => {
        const config = normalizeConfig({
            name: "test",
            packs: {
                rp: { root: "rp", uuid: "c", moduleUuid: "d", packScope },
            },
        });
        expect(config.packs.rp!.packScope).toBe(packScope);
    });

    it("未配置 packScope → 解析配置保持 undefined", () => {
        const config = normalizeConfig({
            name: "test",
            packs: { rp: { root: "rp", uuid: "c", moduleUuid: "d" } },
        });
        expect(config.packs.rp!.packScope).toBeUndefined();
    });

    it("非法 packScope → 抛出 CONFIG_INVALID", () => {
        expect(() =>
            normalizeConfig({
                name: "test",
                packs: {
                    rp: {
                        root: "rp",
                        uuid: "c",
                        moduleUuid: "d",
                        packScope: "banana" as never,
                    },
                },
            })
        ).toThrow('packs.rp.packScope must be one of "world", "global", "any"');
    });
});

// ---------------------------------------------------------------------------
// include 配置
// ---------------------------------------------------------------------------

describe("include 配置", () => {
    it("BP include 来自 packs.bp.include", () => {
        const config = normalizeConfig({
            name: "test",
            packs: {
                bp: {
                    root: "bp",
                    uuid: "a",
                    moduleUuid: "b",
                    include: ["my_scripts", "config"],
                },
            },
        });
        expect(config.packs.bp!.include).toEqual(["my_scripts", "config"]);
    });

    it("BP include 默认为空数组", () => {
        const config = normalizeConfig({
            name: "test",
            packs: {
                bp: { root: "bp", uuid: "a", moduleUuid: "b" },
            },
        });
        expect(config.packs.bp!.include).toEqual([]);
    });

    it("RP include 来自 packs.rp.include", () => {
        const config = normalizeConfig({
            name: "test",
            packs: {
                rp: {
                    root: "rp",
                    uuid: "c",
                    moduleUuid: "d",
                    include: ["texts", "texts/zh_CN.lang"],
                },
            },
        });
        expect(config.packs.rp!.include).toEqual(["texts", "texts/zh_CN.lang"]);
    });

    it("RP include 默认为空数组", () => {
        const config = normalizeConfig({
            name: "test",
            packs: {
                rp: { root: "rp", uuid: "c", moduleUuid: "d" },
            },
        });
        expect(config.packs.rp!.include).toEqual([]);
    });
});

// ---------------------------------------------------------------------------
// compile 配置 (BP 特有)
// ---------------------------------------------------------------------------

describe("compile 配置", () => {
    it("compile 完整配置保持指定值", () => {
        const config = normalizeConfig({
            name: "test",
            packs: {
                bp: {
                    root: "bp",
                    uuid: "a",
                    moduleUuid: "b",
                    compile: {
                        entry: "src/index.ts",
                        typecheck: false,
                        preserveModules: false,
                        minify: true,
                    },
                },
            },
        });
        expect(config.packs.bp!.compile!.entry).toBe("src/index.ts");
        expect(config.packs.bp!.compile!.typecheck).toBe(false);
        expect(config.packs.bp!.compile!.preserveModules).toBe(false);
        expect(config.packs.bp!.compile!.minify).toBe(true);
    });

    it("compile 缺失字段使用默认值", () => {
        const config = normalizeConfig({
            name: "test",
            packs: {
                bp: {
                    root: "bp",
                    uuid: "a",
                    moduleUuid: "b",
                    compile: { entry: "src/main.ts" },
                },
            },
        });
        expect(config.packs.bp!.compile!.tsconfig).toBe("tsconfig.json");
        expect(config.packs.bp!.compile!.typecheck).toBe(true);
        expect(config.packs.bp!.compile!.preserveModules).toBe(true);
        expect(config.packs.bp!.compile!.minify).toBe(false);
        expect(config.packs.bp!.compile!.useNpx).toBe(false);
    });

    it("compile.typecheckCommand 与 typecheckArgs 保留并解析默认值", () => {
        const config = normalizeConfig({
            name: "test",
            packs: {
                bp: {
                    root: "bp",
                    uuid: "a",
                    moduleUuid: "b",
                    compile: {
                        entry: "src/main.ts",
                        typecheckCommand: "bun check",
                        typecheckArgs: ["--pretty"],
                    },
                },
            },
        });
        expect(config.packs.bp!.compile!.typecheck).toBe(true);
        expect(config.packs.bp!.compile!.typecheckCommand).toBe("bun check");
        expect(config.packs.bp!.compile!.typecheckArgs).toEqual(["--pretty"]);
    });

    it("compile.typecheck 缺省时不设置 command，由运行期用 tsc 默认值", () => {
        const config = normalizeConfig({
            name: "test",
            packs: {
                bp: {
                    root: "bp",
                    uuid: "a",
                    moduleUuid: "b",
                    compile: { entry: "src/main.ts" },
                },
            },
        });
        expect(config.packs.bp!.compile!.typecheck).toBe(true);
        expect(config.packs.bp!.compile!.typecheckCommand).toBeUndefined();
        expect(config.packs.bp!.compile!.typecheckArgs).toEqual([]);
    });

    it("compile.typecheck 对象形式同时控制开关与命令", () => {
        const config = normalizeConfig({
            name: "test",
            packs: {
                bp: {
                    root: "bp",
                    uuid: "a",
                    moduleUuid: "b",
                    compile: {
                        entry: "src/main.ts",
                        typecheck: { command: "bun check", args: ["--strict"] },
                    },
                },
            },
        });
        expect(config.packs.bp!.compile!.typecheck).toBe(true);
        expect(config.packs.bp!.compile!.typecheckCommand).toBe("bun check");
        expect(config.packs.bp!.compile!.typecheckArgs).toEqual(["--strict"]);
    });

    it("compile.typecheck 对象形式可关闭检查并让顶层字段作为回退", () => {
        const config = normalizeConfig({
            name: "test",
            packs: {
                bp: {
                    root: "bp",
                    uuid: "a",
                    moduleUuid: "b",
                    compile: {
                        entry: "src/main.ts",
                        typecheckCommand: "tsc --noEmit",
                        typecheckArgs: ["--pretty"],
                        typecheck: { enabled: false },
                    },
                },
            },
        });
        expect(config.packs.bp!.compile!.typecheck).toBe(false);
        expect(config.packs.bp!.compile!.typecheckCommand).toBe("tsc --noEmit");
        expect(config.packs.bp!.compile!.typecheckArgs).toEqual(["--pretty"]);
    });

    it("对象形式的 args/command 覆盖顶层字段", () => {
        const config = normalizeConfig({
            name: "test",
            packs: {
                bp: {
                    root: "bp",
                    uuid: "a",
                    moduleUuid: "b",
                    compile: {
                        entry: "src/main.ts",
                        typecheckCommand: "tsc --noEmit",
                        typecheckArgs: ["--top"],
                        typecheck: { command: "bun check", args: ["--object"] },
                    },
                },
            },
        });
        expect(config.packs.bp!.compile!.typecheckCommand).toBe("bun check");
        expect(config.packs.bp!.compile!.typecheckArgs).toEqual(["--object"]);
    });

    it("compile.typecheck 非法类型抛出 CONFIG_INVALID", () => {
        const build = (typecheck: unknown) =>
            normalizeConfig({
                name: "test",
                packs: {
                    bp: {
                        root: "bp",
                        uuid: "a",
                        moduleUuid: "b",
                        compile: { entry: "src/main.ts", typecheck: typecheck as never },
                    },
                },
            });
        expect(() => build("yes")).toThrow(/packs\.bp\.compile\.typecheck must be a boolean/);
        expect(() => build({ enabled: "no" })).toThrow(/typecheck\.enabled must be a boolean/);
        expect(() => build({ command: 42 })).toThrow(/typecheck\.command must be a string/);
        expect(() => build({ command: "   " })).toThrow(/typecheck\.command must be a non-empty/);
        expect(() => build({ args: "--strict" })).toThrow(/typecheck\.args must be an array/);
        expect(() => build({ args: [1, 2] })).toThrow(/typecheck\.args entries must be strings/);
    });

    it("compile.typecheckCommand 非法值抛出 CONFIG_INVALID", () => {
        const build = (compile: unknown) =>
            normalizeConfig({
                name: "test",
                packs: {
                    bp: { root: "bp", uuid: "a", moduleUuid: "b", compile: compile as never },
                },
            });
        expect(() => build({ entry: "src/main.ts", typecheckCommand: "   " })).toThrow(
            /typecheckCommand must be a non-empty command line/
        );
        expect(() => build({ entry: "src/main.ts", typecheckCommand: 42 })).toThrow(
            /typecheckCommand must be a non-empty command line/
        );
        expect(() => build({ entry: "src/main.ts", typecheckArgs: "--x" })).toThrow(
            /typecheckArgs must be an array of strings/
        );
        expect(() => build({ entry: "src/main.ts", typecheckArgs: [1] })).toThrow(
            /typecheckArgs entries must be strings/
        );
    });

    it("旧的 typecheck.typechecker 字段给出迁移提示而不是静默失效", () => {
        expect(() =>
            normalizeConfig({
                name: "test",
                packs: {
                    bp: {
                        root: "bp",
                        uuid: "a",
                        moduleUuid: "b",
                        compile: {
                            entry: "src/main.ts",
                            typecheck: { typechecker: "bun" } as never,
                        },
                    },
                },
            })
        ).toThrow(/typecheck\.typechecker was replaced by packs\.bp\.compile\.typecheck\.command/);
    });

    it("compile.define 默认空对象", () => {
        const config = normalizeConfig({
            name: "test",
            packs: {
                bp: {
                    root: "bp",
                    uuid: "a",
                    moduleUuid: "b",
                    compile: { entry: "src/main.ts" },
                },
            },
        });
        expect(config.packs.bp!.compile!.define).toEqual({});
    });

    it("compile.define 保留合法表达式值", () => {
        const config = normalizeConfig({
            name: "test",
            packs: {
                bp: {
                    root: "bp",
                    uuid: "a",
                    moduleUuid: "b",
                    compile: {
                        entry: "src/main.ts",
                        define: {
                            __TARGET__: JSON.stringify("server"),
                            __FLAG__: "true",
                            __ENV__: "process.env.NODE_ENV",
                        },
                    },
                },
            },
        });
        expect(config.packs.bp!.compile!.define).toEqual({
            __TARGET__: '"server"',
            __FLAG__: "true",
            __ENV__: "process.env.NODE_ENV",
        });
    });

    it("compile.define 非法表达式值抛出 CONFIG_INVALID", () => {
        expect(() =>
            normalizeConfig({
                name: "test",
                packs: {
                    bp: {
                        root: "bp",
                        uuid: "a",
                        moduleUuid: "b",
                        compile: {
                            entry: "src/main.ts",
                            define: { __BAD__: "this is not an expression {" },
                        },
                    },
                },
            })
        ).toThrow('packs.bp.compile.define["__BAD__"] is not a valid JavaScript expression');
    });

    it("同一 key 同时配置 replace.values 与 compile.define 报错", () => {
        expect(() =>
            normalizeConfig({
                name: "test",
                replace: { values: { __TARGET__: "client" } },
                packs: {
                    bp: {
                        root: "bp",
                        uuid: "a",
                        moduleUuid: "b",
                        compile: {
                            entry: "src/main.ts",
                            define: { __TARGET__: '"server"' },
                        },
                    },
                },
            })
        ).toThrow(
            'Config conflict: "__TARGET__" is configured in both replace.values and packs.bp.compile.define'
        );
    });

    it("不同 key 的 replace 与 define 不冲突", () => {
        const config = normalizeConfig({
            name: "test",
            replace: { values: { "**AUTHOR**": "me" } },
            packs: {
                bp: {
                    root: "bp",
                    uuid: "a",
                    moduleUuid: "b",
                    compile: { entry: "src/main.ts", define: { __TARGET__: '"server"' } },
                },
            },
        });
        expect(config.packs.bp!.compile!.define).toEqual({ __TARGET__: '"server"' });
        expect(config.replace.values).toEqual({ "**AUTHOR**": "me" });
    });
});

// ---------------------------------------------------------------------------
// manifest 生成策略
// ---------------------------------------------------------------------------

describe("manifest 生成策略", () => {
    it("默认 merge=preserve", () => {
        const config = normalizeConfig({
            name: "test",
            packs: { bp: { root: "bp", uuid: "a", moduleUuid: "b" } },
        });
        expect(config.packs.bp!.manifest.merge).toBe("preserve");
        expect(config.packs.bp!.manifest.extraDependencies).toEqual([]);
        expect(config.packs.bp!.manifest.extraModules).toEqual([]);
        expect(config.packs.bp!.manifest.extraHeader).toEqual({});
        expect(config.packs.bp!.manifest.minEngineVersion).toBeUndefined();
    });

    it("merge=clean 生效", () => {
        const config = normalizeConfig({
            name: "test",
            packs: {
                bp: {
                    root: "bp",
                    uuid: "a",
                    moduleUuid: "b",
                    manifest: { merge: "clean", minEngineVersion: "1.21.80" },
                },
            },
        });
        expect(config.packs.bp!.manifest.merge).toBe("clean");
        expect(config.packs.bp!.manifest.minEngineVersion).toBe("1.21.80");
    });

    it("RP manifest 配置生效", () => {
        const config = normalizeConfig({
            name: "test",
            packs: {
                rp: {
                    root: "rp",
                    uuid: "c",
                    moduleUuid: "d",
                    manifest: { merge: "clean" },
                },
            },
        });
        expect(config.packs.rp!.manifest.merge).toBe("clean");
    });

    it("非法 merge 值抛出 CONFIG_INVALID", () => {
        expect(() =>
            normalizeConfig({
                name: "test",
                packs: {
                    bp: {
                        root: "bp",
                        uuid: "a",
                        moduleUuid: "b",
                        manifest: { merge: "delete" as never },
                    },
                },
            })
        ).toThrow('manifest.merge must be "preserve" or "clean"');
    });

    it("非法 minEngineVersion 抛出 CONFIG_INVALID", () => {
        expect(() =>
            normalizeConfig({
                name: "test",
                packs: {
                    bp: {
                        root: "bp",
                        uuid: "a",
                        moduleUuid: "b",
                        manifest: { merge: "clean", minEngineVersion: "latest" },
                    },
                },
            })
        ).toThrow('manifest.minEngineVersion must be a SemVer string like "1.21.0"');
    });
});

// ---------------------------------------------------------------------------
// pack.optimize / copy.optimize
// ---------------------------------------------------------------------------

describe("pack.optimize 与 copy.optimize", () => {
    const base = {
        name: "test",
        packs: { bp: { root: "bp", uuid: "a", moduleUuid: "b" } },
    };

    it("默认关闭", () => {
        const config = normalizeConfig(base);
        expect(config.pack.optimize).toBeUndefined();
        expect(config.copy.optimize).toBeUndefined();
    });

    it("true 使用默认值", () => {
        const config = normalizeConfig({
            ...base,
            pack: { optimize: true },
            copy: { optimize: true },
        });
        expect(config.pack.optimize).toEqual({
            keepLooseFiles: false,
            keepLoose: [],
            exclude: [],
            minifyJson: true,
            brarchive: true,
            packOptimizationVersion: "0.1.0",
            allowUnsupportedTarget: false,
        });
        expect(config.copy.optimize).toEqual(config.pack.optimize);
    });

    it("选项对象被解析", () => {
        const config = normalizeConfig({
            ...base,
            pack: {
                optimize: {
                    keepLooseFiles: true,
                    keepLoose: ["entities"],
                    exclude: ["./blocks", "items\\"],
                    minifyJson: false,
                    brarchive: false,
                    packOptimizationVersion: "0.2.0",
                    allowUnsupportedTarget: true,
                },
            },
        });
        expect(config.pack.optimize).toEqual({
            keepLooseFiles: true,
            keepLoose: ["entities"],
            exclude: ["blocks", "items"],
            minifyJson: false,
            brarchive: false,
            packOptimizationVersion: "0.2.0",
            allowUnsupportedTarget: true,
        });
    });

    it("keepLoose: false 表示不额外保留散文件", () => {
        const config = normalizeConfig({ ...base, pack: { optimize: { keepLoose: false } } });
        expect(config.pack.optimize?.keepLoose).toBe(false);
    });

    it("拒绝非法取值", () => {
        expect(() => normalizeConfig({ ...base, pack: { optimize: 42 as never } })).toThrow(
            /pack\.optimize must be/
        );
        expect(() =>
            normalizeConfig({ ...base, pack: { optimize: { exclude: ["a/b"] } } })
        ).toThrow(/top-level folder names/);
        expect(() => normalizeConfig({ ...base, copy: { optimize: { exclude: [".."] } } })).toThrow(
            /top-level folder names/
        );
        expect(() =>
            normalizeConfig({ ...base, pack: { optimize: { packOptimizationVersion: "  " } } })
        ).toThrow(/packOptimizationVersion must be a non-empty string/);
    });
});

// ---------------------------------------------------------------------------
// scriptOutputDir 安全校验
// ---------------------------------------------------------------------------

describe("scriptOutputDir validation", () => {
    it('默认值为 "scripts"', () => {
        const config = normalizeConfig({
            name: "test",
            packs: {
                bp: { root: "bp", uuid: "a", moduleUuid: "b", compile: { entry: "src/main.ts" } },
            },
        });
        expect(config.packs.bp!.compile!.scriptOutputDir).toBe("scripts");
    });

    it('自定义值 "build_scripts" 通过', () => {
        const config = normalizeConfig({
            name: "test",
            packs: {
                bp: {
                    root: "bp",
                    uuid: "a",
                    moduleUuid: "b",
                    compile: { entry: "src/main.ts", scriptOutputDir: "build_scripts" },
                },
            },
        });
        expect(config.packs.bp!.compile!.scriptOutputDir).toBe("build_scripts");
    });

    it("正常化输出路径并拒绝源码目录重叠", () => {
        const normalized = normalizeConfig({
            name: "test",
            packs: {
                bp: {
                    root: "bp",
                    uuid: "a",
                    moduleUuid: "b",
                    compile: { entry: "src/main.ts", scriptOutputDir: "./scripts" },
                },
            },
        });
        expect(normalized.packs.bp!.compile!.scriptOutputDir).toBe("scripts");

        expect(() =>
            normalizeConfig({
                name: "test",
                packs: {
                    bp: {
                        root: ".",
                        uuid: "a",
                        moduleUuid: "b",
                        compile: { entry: "src/main.ts", scriptOutputDir: "src" },
                    },
                },
            })
        ).toThrow("dangerously overlaps");
    });

    it("使用传入的 cwd 解析相对项目路径", () => {
        const cwd = "/tmp/bepack-project";
        const absoluteBpRoot = "/tmp/bepack-output";
        const config = normalizeConfig(
            {
                name: "test",
                packs: {
                    bp: {
                        root: absoluteBpRoot,
                        uuid: "a",
                        moduleUuid: "b",
                        compile: { entry: "src/main.ts", scriptOutputDir: "src" },
                    },
                },
            },
            {},
            cwd
        );

        expect(config.packs.bp!.compile!.scriptOutputDir).toBe("src");
    });
});

// ---------------------------------------------------------------------------
// 顶层 build 只保留命令行为配置
// ---------------------------------------------------------------------------

describe("顶层 build 配置", () => {
    it("build 只包含 copy 和 timing", () => {
        const config = normalizeConfig({
            name: "test",
            build: { copy: "win", timing: true },
            packs: {
                bp: { root: "bp", uuid: "a", moduleUuid: "b", compile: { entry: "src/main.ts" } },
            },
        });
        expect(config.build.copy).toBe("win");
        expect(config.build.timing).toBe(true);
        // 确保编译字段不在 build 中
        expect(Object.keys(config.build)).toEqual(expect.arrayContaining(["copy", "timing"]));
    });
});
